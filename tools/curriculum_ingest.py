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


def normalize_arabic(text: str) -> str:
    """Folds Arabic presentation forms and tatweel to plain letters."""
    import unicodedata

    text = unicodedata.normalize("NFKC", text)
    return text.replace("\u0640", "")


QUESTION_MARKERS = re.compile(
    r"(\?$|^what\b|^which\b|^how\b|^why\b|^when\b|^who\b|^true or false|^choose\b|^select\b|^fill in)",
    re.I,
)


def looks_like_prose(title: str) -> bool:
    """Rejects question lines and running text that the numeric pattern would catch."""
    if len(title) > 80:
        return True
    if QUESTION_MARKERS.search(title.strip()):
        return True
    if title.count(" ") > 11:
        return True
    return False


def classify(line: str, following: list[str] | None = None) -> tuple[str, str, int] | None:
    stripped = line.strip()
    if not stripped or len(stripped) > 120:
        return None
    # Table-of-contents lines: title followed by dot leaders and a page number.
    if re.search(r"\.{4,}\s*\d+\s*$", stripped):
        return None
    # "CHAPTER" on one line, the number on the next, the title on the one after.
    if re.fullmatch(r"(chapter|unit|lesson|section|part)", stripped, re.I) and following:
        number_line = following[0].strip() if len(following) > 0 else ""
        title_line = following[1].strip() if len(following) > 1 else ""
        if re.fullmatch(r"\d{1,2}", number_line) and title_line:
            return stripped.lower(), title_line, 1

    # Arabic "الوحدة الثانية: ..." / "الدرس الأول: ..." with a word ordinal.
    arabic = re.match(r"^(الوحدة|الدرس|الفصل|المحور)\s+(\S+)\s*[:：]?\s*(.*)$", stripped)
    if arabic:
        kind = {"الوحدة": "chapter", "الفصل": "chapter", "المحور": "chapter", "الدرس": "lesson"}[arabic.group(1)]
        ordinal_word = normalize_arabic(arabic.group(2)).strip(":،,")
        number = ARABIC_ORDINALS.get(ordinal_word, 0)
        title = arabic.group(3).strip(" :،,")
        if title:
            return kind, title, 1 if number == 0 else (1 if kind == "chapter" else 2)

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


def parse_pages(pages: list[str]) -> list[Unit]:
    units: list[Unit] = []
    current: Unit | None = None
    ordinal = 0
    for page_index, page in enumerate(pages, start=1):
        lines = [normalize_arabic(raw) for raw in page.splitlines()]
        for index, line in enumerate(lines):
            heading = classify(line, lines[index + 1 : index + 3])
            if heading:
                kind, title, level = heading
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


def build_document(path: Path, subject: str, year: str, edition: str | None) -> dict:
    pages = extract_text(path)
    units = parse_pages(pages)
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
