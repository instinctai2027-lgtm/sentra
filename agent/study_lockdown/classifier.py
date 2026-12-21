"""Content check for incoming study files.

Nothing is accepted because of its name or its extension. The laptop extracts the
text, asks the local model whether the content is study material, and returns a
verdict with a reason the student can read in Arabic. If the model is not running
the file is held as pending instead of being let through.
"""

from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path

from . import ocr

TEXT_SUFFIXES = {".txt", ".md"}
OFFICE_SUFFIXES = {".docx", ".pptx", ".xlsx"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".heic"}

MAX_EXCERPT = 6000

SYSTEM_PROMPT = (
    "أنت بواب محتوى لتطبيق مذاكرة. بتقرأ نص مستخرج من ملف الطالب وتحكم إذا كان "
    "المحتوى مادة دراسية حقيقية (كتاب، ملزمة، ورقة عمل، ملاحظات دراسية، أسئلة مراجعة) "
    "ولا لأ. الترفيه والألعاب والأفلام والأغاني والصور العشوائية والفيديوهات والقوائم "
    "والإعلانات مش مادة دراسية. ردّ بـ JSON فقط بالشكل ده: "
    '{"study": true|false, "kind": "textbook|worksheet|notes|questions|other|entertainment", '
    '"reason_ar": "سبب قصير بالمصري"}'
)


class ExtractionError(Exception):
    pass


def extract_text(path: Path) -> str:
    """Best-effort plain text. A format we cannot read is a refusal, not a pass."""
    suffix = path.suffix.lower()
    if suffix in TEXT_SUFFIXES:
        return path.read_text(encoding="utf-8", errors="replace")[: MAX_EXCERPT * 4]
    if suffix == ".pdf":
        return _extract_pdf(path)
    if suffix in OFFICE_SUFFIXES:
        return _extract_office(path)
    if suffix in IMAGE_SUFFIXES:
        return _extract_image(path)
    raise ExtractionError(f"unsupported_type:{suffix}")


def _extract_image(path: Path) -> str:
    """A scan is OCR'd first; if that yields nothing usable the file is held, not passed."""
    if not ocr.available():
        raise ExtractionError("ocr_missing")
    text = ocr.ocr_image(path)
    if not ocr.usable_text(text):
        raise ExtractionError("ocr_empty")
    return text


def _extract_pdf(path: Path) -> str:
    try:
        from pypdf import PdfReader  # optional dependency, installed with the local AI stack
    except ImportError as error:  # pragma: no cover - depends on the machine
        raise ExtractionError("pdf_reader_missing") from error
    reader = PdfReader(str(path))
    # An image-only PDF has no text layer: rasterise and OCR it instead of refusing it.
    try:
        first_text = (reader.pages[0].extract_text() or "").strip() if reader.pages else ""
    except Exception:  # noqa: BLE001
        first_text = ""
    if len(first_text) < 20 and ocr.available() and ocr.pdftoppm_path():
        text = ocr.ocr_pdf(path)
        if not ocr.usable_text(text):
            raise ExtractionError("ocr_empty")
        return text
    chunks: list[str] = []
    total = 0
    for page in reader.pages[:20]:
        try:
            text = page.extract_text() or ""
        except Exception:  # noqa: BLE001 - a broken page must not pass as empty content
            continue
        chunks.append(text)
        total += len(text)
        if total >= MAX_EXCERPT * 2:
            break
    return "\n".join(chunks)


def _extract_office(path: Path) -> str:
    """Reads the XML text inside a modern Office file without extra dependencies."""
    target = "word/document.xml" if path.suffix.lower() == ".docx" else "ppt/slides/slide1.xml"
    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            if path.suffix.lower() == ".docx":
                candidates = [name for name in names if name.startswith("word/document")]
            elif path.suffix.lower() == ".pptx":
                candidates = sorted(name for name in names if re.match(r"ppt/slides/slide\d+\.xml", name))[:10]
            else:
                candidates = [name for name in names if name.startswith("xl/sharedStrings")]
            text = []
            for name in candidates:
                raw = archive.read(name).decode("utf-8", errors="replace")
                text.append(re.sub(r"<[^>]+>", " ", raw))
            joined = " ".join(text)
            return re.sub(r"\s+", " ", joined)[: MAX_EXCERPT * 2]
    except (zipfile.BadZipFile, KeyError) as error:
        raise ExtractionError("office_read_failed") from error
    finally:
        del target


def parse_verdict(reply: str) -> dict:
    """Pulls the JSON verdict out of a model reply, tolerating prose around it."""
    match = re.search(r"\{.*\}", reply, re.S)
    if not match:
        raise ValueError("no_json_in_reply")
    data = json.loads(match.group(0))
    study = data.get("study")
    if not isinstance(study, bool):
        raise ValueError("missing_study_flag")
    kind = str(data.get("kind", "other"))[:40]
    reason = str(data.get("reason_ar", "")).strip()[:300]
    return {"study": study, "kind": kind, "reasonAr": reason}


class ContentClassifier:
    def __init__(self, ollama, max_excerpt: int = MAX_EXCERPT):
        self.ollama = ollama
        self.max_excerpt = max_excerpt

    def classify_file(self, path: Path) -> dict:
        """Returns the verdict the server stores, or a pending verdict when it cannot judge."""
        if not self.ollama.available():
            return {"study": False, "modelOffline": True,
                    "reasonAr": "الملف محتجز لحد ما يتأكد: مفيش موديل محلي شغّال على اللابتوب."}
        try:
            text = extract_text(path)
        except ExtractionError as error:
            reason = str(error)
            if reason == "ocr_missing":
                return {"study": False, "modelOffline": True,
                        "reasonAr": "الملف محتجز: محتاج OCR على اللابتوب ولسه مش متثبت."}
            if reason == "ocr_empty":
                return {"study": False, "modelOffline": True,
                        "reasonAr": "الملف محتجز: مفيش نص مقروء بعد الـ OCR، محتاج مراجعة يدوية."}
            return {"study": False, "reasonAr": f"الملف مقروش: {reason}",
                    "reasonEn": f"could not read the file: {reason}"}

        excerpt = text.strip()[: self.max_excerpt]
        if len(excerpt) < 80:
            return {"study": False,
                    "reasonAr": "الملف مرفوض: مفيش نص كفاية فيه علشان يتأكد إنه مادة دراسية.",
                    "reasonEn": "Rejected: not enough readable text to confirm it is study material."}

        messages = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": f"اسم الملف: {path.name}\n\nالنص:\n{excerpt}"},
        ]
        reply = "".join(self.ollama.chat(messages))
        try:
            verdict = parse_verdict(reply)
        except (ValueError, json.JSONDecodeError):
            return {"study": False, "modelOffline": True,
                    "reasonAr": "الملف محتجز: الموديل المحلي مردّش بشكل واضح.",
                    "reasonEn": "Held: the local model did not answer clearly."}
        verdict["excerpt"] = excerpt[:500]
        return verdict
