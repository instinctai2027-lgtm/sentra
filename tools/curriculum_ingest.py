#!/usr/bin/env python3
"""Turn an official curriculum PDF into a reviewable outline.

Stage 1 of curriculum ingestion. It never invents content: every unit is a
verbatim slice of the source text, objectives are only captured when the source
has an explicit objectives block, and every unit starts as needs_review=true.

Usage:
    python3 tools/curriculum_ingest.py book.pdf --subject "Programming and AI" \
        --year 2026-2027 --out outline.json
    python3 tools/curriculum_ingest.py book.pdf --dry-run
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

HEADING_PATTERNS = [
    re.compile(r"^(?P<kind>chapter|unit|lesson|section|topic|module)\s+(?P<num>\d+(?:\.\d+)*)\b[:.\s-]*(?P<title>.*)$", re.I),
    re.compile(r"^(?P<kind>الفصل|الوحدة|الدرس|الموضوع|المحور)\s+(?P<num>\d+(?:\.\d+)*)\b[:.\s-]*(?P<title>.*)$"),
    re.compile(r"^(?P<num>\d+(?:\.\d+)*)\.?\s+(?P<title>[A-Za-z\u0600-\u06FF][^.]{3,90})$"),
]

ARABIC_ORDINALS = {
    "الأول": 1, "الاول": 1, "الأولى": 1, "الاولى": 1,
    "الثاني": 2, "الثانية": 2, "الثانى": 2, "الثانيه": 2,
    "الثالث": 3, "الثالثة": 3, "الرابع": 4, "الرابعة": 4,
    "الخامس": 5, "الخامسة": 5, "السادس": 6, "السادسة": 6,
    "السابع": 7, "السابعة": 7, "الثامن": 8, "الثامنة": 8,
}

# Presentation forms (U+FB50-U+FEFF) come out of some PDFs instead of plain Arabic.
PRESENTATION = {0xFB50 + i: None for i in range(0)}

OBJECTIVE_MARKERS = re.compile(
    r"^(learning objectives|objectives|by the end of this (lesson|chapter|unit)|you will be able to|أهداف الدرس|الأهداف|في نهاية الدرس)\b",
    re.I,
)


@dataclass
class Unit:
    kind: str
    title: str
    level: int
    ordinal: int
    page_start: int
    page_end: int
    body: str = ""
    objectives: list[str] = field(default_factory=list)
    confidence: float = 0.5
    needs_review: bool = True


def extract_text(path: Path) -> list[str]:
    """Returns one string per page."""
    if path.suffix.lower() in {".txt", ".md"}:
        return path.read_text(encoding="utf-8", errors="replace").split("\f")
    if not shutil.which("pdftotext"):
        raise SystemExit("pdftotext is not installed; install poppler-utils or pass a .txt export.")
    result = subprocess.run(
        ["pdftotext", "-layout", str(path), "-"], capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise SystemExit(f"pdftotext failed: {result.stderr[:300]}")
    return result.stdout.split("\f")


ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
CONTROL = re.compile(r"[\x00-\x08\x0b\x0e-\x1f\u200e\u200f\u202a-\u202e\u2066-\u2069]")
LEADER = re.compile(r"[.\u2026\u00b7\u066b]{4,}[\s\x08]*\d{1,4}[\s\x08]*$")


ARABIC_FOLD = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ة": "ه", "ؤ": "و", "ئ": "ي"})


def fold_arabic(text: str) -> str:
    """Detection only: 1:1 folding so match offsets still index the original line."""
    return text.translate(ARABIC_FOLD)


DIGIT_RUN = re.compile(r"\d+")


def unreverse_digits(text: str) -> str:
    """RTL text layers sometimes emit digit runs back-to-front: 2591 is 1952."""
    if not re.search(r"[\u0600-\u06FF]", text):
        return text
    return DIGIT_RUN.sub(lambda m: m.group(0)[::-1], text)


def fold_digits(text: str) -> str:
    """Detection only: Arabic-Indic digits become ASCII so numbering can be read."""
    return text.translate(ARABIC_DIGITS)


def normalize_arabic(text: str) -> str:
    """Folds Arabic presentation forms and tatweel to plain letters."""
    import unicodedata

    text = CONTROL.sub("", text)
    text = unicodedata.normalize("NFKC", text)
    return text.replace("\u0640", "")


QUESTION_MARKERS = re.compile(
    r"(\?$|\b(the|a|an|of|to|and|in|for|with|that|which)$|^is\b|^are\b|^was\b|^were\b|^do\b|^does\b|^did\b|^should\b|^could\b|^would\b|^has\b|^have\b|^what\b|^which\b|^how\b|^why\b|^when\b|^who\b|^true or false|^choose\b|^select\b|^fill in"
    r"|^explain\b|^describe\b|^analy[sz]e\b|^compare\b|^discuss\b|^identify\b|^evaluate\b|^suggest\b"
    r"|^state\b|^list\b|^define\b|^outline\b|^give\b|^name\b|^calculate\b|^predict\b|^justify\b|^can\b|^do you\b)",
    re.I,
)


MALFORMED_ARABIC = re.compile(r"[اأإآ][أإآ]")


def looks_like_prose(title: str) -> bool:
    # Two alef forms in a row ("اأ") never occur in real Arabic: it is a text-layer artifact.
    if MALFORMED_ARABIC.search(title):
        return True
    """Rejects question lines and running text that the numeric pattern would catch."""
    if len(title) > 80:
        return True
    if QUESTION_MARKERS.search(title.strip()):
        return True
    if title.count(" ") > 11:
        return True
    return False


LETTERS = re.compile(r"[^\w\u0600-\u06FF]+")


def shape_key(title: str) -> str:
    """Character multiset of a heading: survives the letter-swapping some RTL text layers do."""
    return "".join(sorted(LETTERS.sub("", fold_arabic(title)).lower()))


def same_heading(a: str, b: str) -> bool:
    from difflib import SequenceMatcher

    ka, kb = shape_key(a), shape_key(b)
    if not ka or not kb:
        return False
    return SequenceMatcher(None, ka, kb).ratio() >= 0.9


def is_contents_page(lines: list[str]) -> bool:
    """A page of dot-leader entries is a table of contents, not the body."""
    leaders = sum(1 for line in lines if LEADER.search(fold_digits(line)))
    return leaders >= 3


def classify(line: str, following: list[str] | None = None) -> tuple[str, str, int] | None:
    stripped = line.strip()
    if not stripped or len(stripped) > 120:
        return None
    stripped = fold_digits(stripped)
    # Table-of-contents lines: title followed by dot leaders and a page number.
    if LEADER.search(stripped):
        return None
    # "CHAPTER" on one line, the number on the next, the title on the one after.
    if re.fullmatch(r"(chapter|unit|lesson|section|part)", stripped, re.I) and following:
        number_line = following[0].strip() if len(following) > 0 else ""
        title_line = following[1].strip() if len(following) > 1 else ""
        if re.fullmatch(r"\d{1,2}", number_line) and title_line:
            return stripped.lower(), title_line, 1

    # Arabic "الوحدة الثانية: ..." / "الدرس الأول: ..." with a word ordinal.
    folded = fold_arabic(stripped)
    arabic = re.match(
        r"^(?:تابع\s+)?(الوحده|الدرس|الفصل|المحور)\s+([^\s:：]+)\s*[:：]?\s*(.*)$", folded
    )
    if arabic:
        kind = {"الوحده": "chapter", "الفصل": "chapter", "المحور": "chapter", "الدرس": "lesson"}[arabic.group(1)]
        ordinal_word = arabic.group(2).strip(":،,")
        number = ARABIC_ORDINALS.get(ordinal_word, 0)
        if number == 0:
            number = ARABIC_ORDINALS.get(ordinal_word.replace("ال", "", 1), 0)
        # Title comes from the original line, so hamza and ta-marbuta are preserved verbatim.
        title = unreverse_digits(stripped[arabic.start(3):].strip(" :،,"))
        if title and not looks_like_prose(title):
            return kind, title, 1 if kind == "chapter" else 2

    for pattern in HEADING_PATTERNS:
        match = pattern.match(stripped)
        if not match:
            continue
        groups = match.groupdict()
        number = groups.get("num", "") or ""
        title = (groups.get("title") or "").strip()
        kind = (groups.get("kind") or "").lower() or ("chapter" if "." not in number else "lesson")
        if kind in {"الفصل", "الوحدة", "المحور"}:
            kind = "chapter"
        elif kind in {"الدرس", "الموضوع"}:
            kind = "lesson"
        if not title or looks_like_prose(title):
            continue
        level = number.count(".") + 1 if number else 1
        return kind, title, level
    return None


def running_heads(pages: list[str]) -> set[str]:
    """Lines repeated on most pages are headers/footers, never headings."""
    from collections import Counter

    counts: Counter[str] = Counter()
    for page in pages:
        seen = {line.strip() for line in page.splitlines() if line.strip()}
        counts.update(seen)
    threshold = max(3, len(pages) // 4)
    return {line for line, count in counts.items() if count >= threshold}


def parse_pages(pages: list[str]) -> list[Unit]:
    units: list[Unit] = []
    current: Unit | None = None
    ordinal = 0
    heads = {normalize_arabic(h).strip().lower() for h in running_heads(pages)}
    from collections import Counter as _Counter

    page_hits: _Counter[str] = _Counter()
    for page in pages:
        text = fold_arabic(normalize_arabic(page)).lower()
        for line in text.splitlines():
            page_hits[line.strip()] += 1
    all_lines = [fold_arabic(normalize_arabic(raw)).lower() for page in pages for raw in page.splitlines()]

    def substring_hits(needle: str) -> int:
        return sum(1 for line in all_lines if needle and needle in line)

    line_counts: _Counter[str] = _Counter(
        normalize_arabic(raw).strip().lower() for page in pages for raw in page.splitlines()
        if raw.strip()
    )
    seen: set[tuple[str, str]] = set()
    for page_index, page in enumerate(pages, start=1):
        lines = [normalize_arabic(raw) for raw in page.splitlines()]
        contents_page = is_contents_page(lines)
        for index, line in enumerate(lines):
            if contents_page or line.strip().lower() in heads:
                continue
            repeats = line_counts[line.strip().lower()]
            bare_marker = bool(re.fullmatch(r"(chapter|unit|lesson|section|part|contents)", line.strip(), re.I))
            if not bare_marker and (repeats >= 10 or (
                repeats >= 3
                and re.match(r"^(الوحده|الدرس|الفصل|المحور|chapter|unit|lesson)\b", fold_arabic(line.strip().lower()))
            )):
                # Printed again and again on later pages: a running header, not a heading.
                continue
            heading = classify(line, lines[index + 1 : index + 3])
            if heading:
                kind, title, level = heading
                duplicate = next(
                    (u for u in units if u.kind == kind and same_heading(u.title, title)), None
                )
                if duplicate is not None:
                    # A running header repeating on a later page: ignore it, keep the first unit.
                    continue
                if page_hits.get(fold_arabic(title).strip().lower(), 0) >= 10:
                    continue  # the same words run as a header on ten or more pages
                if substring_hits(fold_arabic(title).strip().lower()) >= 10:
                    continue  # the same words keep appearing inside longer header lines
                if kind == "chapter" and re.match(r"^(الوحده|الفصل|المحور)\b", fold_arabic(title)):
                    earlier = [u for u in units if u.kind == "chapter" and page_index - u.page_start < 6]
                    if earlier:
                        continue  # a prefixed unit label repeating inside a unit already opened
                last_chapter = next((u for u in reversed(units) if u.kind == "chapter"), None)
                if kind == "chapter" and last_chapter is not None and page_index - last_chapter.page_start < 2:
                    # Two unit openers cannot start within two pages: the later one is a repeated header.
                    continue
                ordinal += 1
                if current:
                    current.page_end = page_index
                current = Unit(kind=kind, title=title, level=level, ordinal=ordinal,
                               page_start=page_index, page_end=page_index,
                               confidence=0.6 if level == 1 else 0.45)
                units.append(current)
                continue
            if current is None:
                continue
            current.body += line + "\n"
            if OBJECTIVE_MARKERS.match(line.strip()):
                for follow in lines[index + 1 : index + 8]:
                    bullet = follow.strip(" \t-•*")
                    if not bullet:
                        break
                    if classify(follow):
                        break
                    current.objectives.append(bullet)
                    current.confidence = max(current.confidence, 0.7)
    for unit in units:
        unit.body = unit.body.strip()
        if not unit.body:
            unit.confidence = min(unit.confidence, 0.35)
    return units


ARABIC_WORD = re.compile(r"[\u0600-\u06FF]{4,}")
SWAP_PAIRS = {("ا", "ل"), ("ل", "ا"), ("ا", "م"), ("م", "ا"), ("ا", "ي"), ("ي", "ا")}


def document_vocabulary(pages: list[str]) -> dict[str, int]:
    """Every Arabic word the book itself prints, so a repair can be checked against it."""
    from collections import Counter

    counts: Counter[str] = Counter()
    for page in pages:
        for word in ARABIC_WORD.findall(normalize_arabic(page)):
            counts[word] += 1
    return dict(counts)


def repair_word(word: str, vocab: dict[str, int]) -> tuple[str, bool]:
    """Undoes the text layer's swapped letter pairs, but only when the book prints the fix."""
    if word in vocab:
        return word, True
    best: tuple[str, int] | None = None
    for index in range(len(word) - 1):
        if (word[index], word[index + 1]) not in SWAP_PAIRS:
            continue
        candidate = word[:index] + word[index + 1] + word[index] + word[index + 2 :]
        if candidate in vocab and (best is None or vocab[candidate] > best[1]):
            best = (candidate, vocab[candidate])
    if best is None:
        return word, False
    return best[0], True


def repair_titles(units: list["Unit"], vocab: dict[str, int]) -> list[str]:
    """Repairs heading words against the document's own vocabulary and reports what stayed doubtful."""
    doubtful: list[str] = []
    for unit in units:
        if not re.search(r"[\u0600-\u06FF]", unit.title):
            continue
        words: list[str] = []
        unresolved: list[str] = []
        for token in unit.title.split(" "):
            core = re.sub(r"[^\u0600-\u06FF]", "", token)
            if len(core) < 4:
                words.append(token)
                continue
            fixed, ok = repair_word(core, vocab)
            if not ok:
                unresolved.append(core)
            words.append(token.replace(core, fixed) if core in token else token)
        unit.title = " ".join(words).strip()
        if unresolved:
            unit.confidence = min(unit.confidence, 0.35)
            doubtful.append(f"{unit.title} (unverified words: {', '.join(unresolved)})")
    return doubtful


def build_document(path: Path, subject: str, year: str, edition: str | None) -> dict:
    pages = extract_text(path)
    units = parse_pages(pages)
    doubtful = repair_titles(units, document_vocabulary(pages))
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return {
        "subject": subject,
        "academicYear": year,
        "edition": edition,
        "sourceFilename": path.name,
        "sourceSha256": digest,
        "pageCount": len(pages),
        "status": "draft",
        "units": [asdict(unit) for unit in units],
        "doubtfulTitles": doubtful,
        "warnings": [
            "Every unit starts needs_review=true: a human must confirm titles, page ranges and objectives.",
            "Objectives are only captured where the source has an explicit objectives block; nothing is invented.",
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Extract a curriculum outline from the official PDF")
    parser.add_argument("source", type=Path)
    parser.add_argument("--subject", default="")
    parser.add_argument("--year", default="")
    parser.add_argument("--edition", default=None)
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)

    if not args.source.exists():
        print(f"not found: {args.source}", file=sys.stderr)
        return 2
    if not args.subject or not args.year:
        print("--subject and --year are required (they are stored with the document)", file=sys.stderr)
        return 2

    document = build_document(args.source, args.subject, args.year, args.edition)
    if args.dry_run:
        print(f"{document['pageCount']} pages, {len(document['units'])} units detected")
        for unit in document["units"]:
            indent = "  " * (unit["level"] - 1)
            print(f"{indent}[{unit['kind']}] p{unit['page_start']}-{unit['page_end']} {unit['title']} "
                  f"(confidence {unit['confidence']})")
        return 0

    target = args.out or args.source.with_suffix(".outline.json")
    target.write_text(json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {target} ({len(document['units'])} units)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
