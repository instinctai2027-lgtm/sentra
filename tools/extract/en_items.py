"""Parse an English assessments book into question items.

The English books print the question, then the options inside brackets separated by
slashes. That reads cleanly from OCR, so the rule is simple: a numbered line, its
options if it has any, and the page it came from. An item with a damaged token, a digit
run or no page is left out, exactly like the Arabic side.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path

PAGE_MARKER = re.compile(r"^===PAGE\s+(\d+)\s*===$")
NUMBERED = re.compile(r"^(\d{1,2})\s*[-.)]\s*(.+)$")
OPTIONS = re.compile(r"\(([^()]{6,300})\)")
LETTERED = re.compile(r"^([A-Da-d])\s*[.)]\s*(.{2,})$")
HEADER_NOISE = re.compile(r"^(En|Group\s+[A-Z]|Group|Unit|Assessment|Name|Class|Date|Score)\b", re.I)
OPEN_START = re.compile(
    r"^(Explain|Why|How|What|Which|Who|When|Where|Describe|Compare|Discuss|State|Mention|Write|Give|"
    r"Suggest|Justify|Do you|In your opinion|Read|Complete|Choose|Fill|Underline|Rewrite|Correct|"
    r"Answer|Name|List|Identify|Comment|Analyse|Analyze|Evaluate|Illustrate|Define)\b", re.I)
DAMAGED_TOKEN = re.compile(r"(?:^|\s)(?:\d[sS]|l[sS]|0[fF]|[A-Za-z]*[^\x00-\x7f][A-Za-z]*)(?:\s|$)")


def clean(line: str) -> str:
    line = line.replace("\u2019", "'").replace("\u201c", '"').replace("\u201d", '"')
    line = re.sub(r"[ \t]+", " ", line).strip()
    return line


def split_options(blob: str) -> list[str]:
    options = [part.strip(" .") for part in re.split(r"\s*/\s*", blob) if part.strip(" .")]
    return options


def damaged(text: str) -> bool:
    if DAMAGED_TOKEN.search(text):
        return True
    if re.search(r"\d{2,}", text):
        return True
    return False


def parse(text: str) -> list[dict]:
    lines = [clean(line) for line in text.split("\n")]
    items: list[dict] = []
    seen: set[str] = set()
    page = 0
    index = 0
    while index < len(lines):
        line = lines[index]
        index += 1
        if not line:
            continue
        marker = PAGE_MARKER.match(line)
        if marker:
            page = int(marker.group(1))
            continue
        if HEADER_NOISE.match(line) or re.fullmatch(r"\d{1,3}", line):
            continue
        numbered = NUMBERED.match(line)
        if not numbered:
            continue
        stem = numbered.group(2).strip()
        # A question can run onto the next line before its options open.
        while index < len(lines) and stem.count("(") > stem.count(")") and len(stem) < 400:
            stem = f"{stem} {lines[index].strip()}".strip()
            index += 1
        options: list[str] = []
        # Options printed one per line ("A. ...", "B. ...") under a multiple-choice heading.
        lettered: list[str] = []
        scan = index
        while scan < len(lines) and scan < index + 8:
            option_line = LETTERED.match(lines[scan])
            if not option_line:
                if not lines[scan].strip():
                    scan += 1
                    continue
                break
            lettered.append(option_line.group(2).strip())
            scan += 1
        if len(lettered) >= 2:
            options = lettered
            index = scan
        opened = OPTIONS.search(stem)
        if opened:
            options = split_options(opened.group(1))
            stem = (stem[: opened.start()] + stem[opened.end():]).strip(" .:-")
        if len(stem) < 15:
            continue
        if damaged(stem) or any(damaged(option) for option in options):
            continue
        kind = "mcq" if len(options) >= 2 else "open"
        if kind == "open":
            # A fill-in item whose blank the OCR dropped reads as a broken sentence, and a
            # stem cut in half is worse than no question: only a real question survives.
            complete = stem.rstrip().endswith("?") or bool(OPEN_START.match(stem))
            if not complete or stem.rstrip().endswith((".", " .", "-", ":")):
                continue
        key = hashlib.sha256(re.sub(r"\W+", "", stem.lower()).encode()).hexdigest()
        if key in seen:
            continue
        seen.add(key)
        items.append({"kind": kind, "prompt": stem[:1200], "choices": options[:5],
                      "page": page or None})
    return [item for item in items if item["page"]]


def main(source: Path, subject: str, out: Path) -> None:
    text = source.read_text(encoding="utf-8")
    items = parse(text)
    payload = {
        "subject": subject,
        "sourceFilename": source.name,
        "sourceKind": "tesseract-eng-ocr-of-ministry-assessments-book",
        "answerKeyInSource": False,
        "items": items,
    }
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    mcq = sum(1 for item in items if item["kind"] == "mcq")
    print(json.dumps({"kept": len(items), "mcq": mcq, "open": len(items) - mcq}))


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
