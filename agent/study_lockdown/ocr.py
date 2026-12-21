"""OCR for scanned uploads, using the free tesseract engine on the laptop.

The installer bundles tesseract with English and Arabic data. Nothing here needs
a vision model: an image or an image-only PDF is turned into text first, and the
ordinary content check then judges that text. If OCR produces nothing usable the
file is held for a human, never passed.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

DEFAULT_LANGS = "eng+ara"
MAX_PAGES = 12
TIMEOUT = 180


class OcrUnavailable(Exception):
    pass


def tesseract_path() -> str | None:
    """Finds tesseract: an explicit override, the bundled copy, or the PATH."""
    override = os.environ.get("STUDY_LOCKDOWN_TESSERACT")
    if override and Path(override).exists():
        return override
    if sys.platform == "win32":
        for candidate in (
            Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Tesseract-OCR" / "tesseract.exe",
            Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Tesseract-OCR" / "tesseract.exe",
        ):
            if candidate.exists():
                return str(candidate)
    return shutil.which("tesseract")


def pdftoppm_path() -> str | None:
    override = os.environ.get("STUDY_LOCKDOWN_PDFTOPPM")
    if override and Path(override).exists():
        return override
    return shutil.which("pdftoppm")


def available() -> bool:
    return tesseract_path() is not None


def languages() -> str:
    binary = tesseract_path()
    if not binary:
        return ""
    try:
        result = subprocess.run([binary, "--list-langs"], capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=30)
    except (OSError, subprocess.SubprocessError):
        return ""
    return " ".join(result.stdout.split())


def ocr_image(path: Path, langs: str = DEFAULT_LANGS) -> str:
    binary = tesseract_path()
    if not binary:
        raise OcrUnavailable("tesseract_missing")
    try:
        result = subprocess.run(
            [binary, str(path), "stdout", "-l", langs],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=TIMEOUT,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise OcrUnavailable(f"tesseract_failed:{error}") from error
    return result.stdout or ""


def ocr_pdf(path: Path, langs: str = DEFAULT_LANGS, max_pages: int = MAX_PAGES) -> str:
    """Rasterises the first pages of a scanned PDF and OCRs each one."""
    renderer = pdftoppm_path()
    binary = tesseract_path()
    if not binary:
        raise OcrUnavailable("tesseract_missing")
    if not renderer:
        raise OcrUnavailable("pdftoppm_missing")
    import tempfile

    with tempfile.TemporaryDirectory(prefix="sl-ocr-") as directory:
        prefix = str(Path(directory) / "page")
        subprocess.run(
            [renderer, "-r", "200", "-png", "-f", "1", "-l", str(max_pages), str(path), prefix],
            capture_output=True, timeout=TIMEOUT,
        )
        chunks: list[str] = []
        for image in sorted(Path(directory).glob("page-*.png")):
            chunks.append(ocr_image(image, langs))
        return "\n".join(chunks)


def usable_text(text: str, minimum: int = 80) -> bool:
    """Letters only, so a page of scanner noise does not count as content."""
    letters = sum(1 for char in text if char.isalpha())
    return letters >= minimum
