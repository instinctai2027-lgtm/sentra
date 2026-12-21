"""Render a book's pages, OCR them, and parse the assessment items.

The Arabic editions carry a broken text layer: the letters arrive swapped and Google
Docs converts that same layer, so the only honest read is a real OCR of the page
images. This script renders at 300 dpi, OCRs with tesseract's Arabic model, and hands
the text to `ocr_items.parse`.

    python3 tools/extract/book_ocr.py book.pdf history out.json [--dpi 300]

Arabic language data: fetch `ara.traineddata` from
https://github.com/tesseract-ocr/tessdata_fast and point TESSDATA_PREFIX at its folder.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from ocr_items import main as parse_main  # noqa: E402


def render_and_ocr(pdf: Path, work: Path, language: str, dpi: int) -> Path:
    pages = work / "pages"
    pages.mkdir(parents=True, exist_ok=True)
    subprocess.run(["pdftoppm", "-r", str(dpi), "-png", str(pdf), str(pages / "page")], check=True)
    text_dir = work / "txt"
    text_dir.mkdir(exist_ok=True)
    images = sorted(pages.glob("page-*.png"))
    for image in images:
        target = text_dir / f"{image.stem}.txt"
        if target.exists():
            continue
        subprocess.run(
            ["tesseract", str(image), str(target.with_suffix("")), "-l", language, "--psm", "6"],
            check=False, capture_output=True,
        )
    combined = work / "ocr.txt"
    chunks = []
    for image in images:
        number = int(re.search(r"page-(\d+)", image.stem).group(1))
        text = (text_dir / f"{image.stem}.txt")
        chunks.append(f"===PAGE {number}===\n" + (text.read_text(encoding="utf-8") if text.exists() else ""))
    combined.write_text("\n".join(chunks), encoding="utf-8")
    return combined


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="OCR a book and extract its assessment items")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("subject")
    parser.add_argument("out", type=Path)
    parser.add_argument("--language", default="ara")
    parser.add_argument("--dpi", type=int, default=300)
    parser.add_argument("--work", type=Path, default=None)
    args = parser.parse_args(argv)
    work = args.work or Path(tempfile.mkdtemp(prefix="sentra-ocr-"))
    combined = render_and_ocr(args.pdf, work, args.language, args.dpi)
    parse_main(combined, args.subject, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
