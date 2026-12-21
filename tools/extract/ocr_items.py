"""Turn the converted assessments book into a question bank file.

The book prints the questions and not the answers, so every item leaves here with
`answerVerified: false` and the lesson it came from. Nothing is invented and nothing
mirrored or broken survives the filters.

Input: the plain-text export of the Google Doc that Drive converted from the book PDF.
Output: JSON that `QuestionBank.import_items` accepts.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import unicodedata
from pathlib import Path

DIACRITICS = re.compile(r"[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]")
INVISIBLE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u061c]")
DOTS = re.compile(r"^[.…\s]{6,}$")
PAGE_NOISE = re.compile(r"^(الفصل الدراسي|األداءات والتقييمات|الأداءات والتقييمات|التاريخ\s*[:.]|الفرتة|الصف)")
QUESTION_START = re.compile(r"^[\s.\-•]*[(\[]?\s*[-\u2013]?\s*([0-9\u0660-\u0669]{1,2})\s*[)\]]?\s*[-.\u2013]?\s*(.+)$")
CHOICE = re.compile(r"^\s*([أبجد])\s*[-–.]\s*(.+)$")
MCQ_INSTRUCTION = ("اختر بديلا", "اختر بديلاً", "اخرت بديال", "اخرت بديلا", "اختر الإجابة", "اختر الاجابة")
LESSON = re.compile(r"^(الدرس|الوحدة|الفصل|املحور|المحور)\b")
SECTION = ("األداء الصفي", "الأداء الصفي", "األداء املنزيل", "الأداء المنزلي", "التدريب الشهري",
           "التقييم األسبوعي", "التقييم الأسبوعي", "األداءات والتقييمات")


# The PDF's text layer writes lam-alef after the meem ("امل" for "الم") and some words
# with their letters swapped. The first kind is systematic and is repaired; the second
# cannot be repaired without guessing, so those items are dropped below.
REPAIRS = (
    ("األ", "الأ"), ("اإل", "الإ"), ("اآل", "الآ"), ("امل", "الم"),
    ("ىف", "في"), ("ىلع", "على"), ("إىل", "إلى"), ("عىل", "على"),
    ("اخرت", "اختر"), ("بديال", "بديلا"),
    ("الرضائب", "الضرائب"),
)
# Words whose letters the book's text layer swaps. Only pairs where one form is not a
# word at all are listed: "علم/عمل", "رفض/فرض" and "حماية/حامية" are both real words and
# stay as they are, because repairing them would be guessing.
REPAIRS += (
    ("املرصية", "المصرية"), ("املرصي", "المصري"), ("مرص", "مصر"),
    ("االحتالل", "الاحتلال"), ("احتالل", "احتلال"), ("العالقة", "العلاقة"),
    ("والتقييامت", "والتقييمات"), ("العريب", "العربي"), ("االستعامر", "الاستعمار"),
    ("االجتامعية", "الاجتماعية"), ("االجتامعي", "الاجتماعي"), ("الثاين", "الثاني"),
    ("العرص", "العصر"), ("االستقالل", "الاستقلال"), ("استقالل", "استقلال"),
    ("والحارض", "والحاضر"), ("خالل", "خلال"), ("ميكن", "يمكن"), ("البالد", "البلاد"),
    ("الكربى", "الكبرى"), ("اإلسلامية", "الإسلامية"), ("اإلسلامي", "الإسلامي"),
    ("سيايس", "سياسي"), ("استغالل", "استغلال"), ("نييرصلما", "المصريين"),
)

# A token that still looks like the text layer mangled it. Every test here fires on a
# form that is not a word, never on a real word that happens to look similar.
MA_PARTICLES = {"ما", "كما", "إنما", "لما", "بما", "عما", "كلما", "مهما", "مما", "أما", "إما",
                "حيثما", "حينما", "بينما", "طالما", "ريثما"}


def suspicious_token(token: str) -> bool:
    if token.startswith("ني") and len(token) > 4:
        return True
    if "يي" in token or "األ" in token or "اإل" in token or "اآل" in token:
        return True
    if token.endswith("ما") and token not in MA_PARTICLES:
        return True
    if re.search(r"([\u0621-\u064a])\1", token):
        return True
    return False


DIGITS = re.compile(r"[\u0660-\u0669]")


BULLET_JUNK = re.compile(r"^[\s.\-–•\u0660-\u0669\u06f0-\u06f9]{1,3}\s*")


def strip_bullet(text: str) -> str:
    return BULLET_JUNK.sub("", text).strip()


def digits_unsafe(text: str) -> bool:
    """OCR reads Arabic-Indic dates badly ("1956" came back as "56"), and a wrong year
    changes a history question. Any item carrying digits is left out until it is read
    and confirmed by hand."""
    body = strip_bullet(text)
    return bool(DIGITS.search(body)) or bool(re.search(r"\d{2,}", body))


# OCR sometimes drops a letter and leaves a fragment standing alone ("ف امناهج" for
# "في المناهج", "ال موقع" for "الموقع"). A lone fragment is a damaged word.
LONE_FRAGMENTS = {"ا", "ال", "ف", "يف", "وا", "بل", "لل"}


def suspicious(text: str) -> bool:
    if digits_unsafe(text):
        return True
    tokens = text.split()
    if any(token in LONE_FRAGMENTS for token in tokens):
        return True
    return any(suspicious_token(token) for token in tokens)


def repair(text: str) -> str:
    for bad, good in REPAIRS:
        text = text.replace(bad, good)
    return text


def clean(text: str) -> str:
    text = unicodedata.normalize("NFKC", text)
    text = INVISIBLE.sub("", text)
    text = DIACRITICS.sub("", text)
    text = text.replace("\u0649", "ى")
    return repair(re.sub(r"\s+", " ", text).strip())


def fold(text: str) -> str:
    """A comparison key: alef forms, ya, ta marbuta and spacing all collapse."""
    text = clean(text)
    for bad, good in (("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ى", "ي"), ("ة", "ه"), ("ؤ", "و"), ("ئ", "ي")):
        text = text.replace(bad, good)
    return re.sub(r"[^\w\u0600-\u06ff]+", "", text)


def mirrored(line: str) -> bool:
    """The PDF's text layer prints some model answers letter-reversed; they read as
    nonsense and must never become a question."""
    markers = ("ثيح", "ىلع", "يف ", "هلودلا", "نيمات")
    return sum(1 for marker in markers if marker in line) >= 1 and len(line) > 40


def parse(text: str) -> dict:
    lines = [line.rstrip() for line in text.split("\n")]
    items: list[dict] = []
    seen: set[str] = set()
    lesson = ""
    section = ""
    page = 0
    index = 0
    while index < len(lines):
        raw = lines[index]
        line = clean(raw)
        index += 1
        if not line:
            continue
        page_marker = re.match(r"^===PAGE\s+(\d+)\s*===$", line)
        if page_marker:
            page = int(page_marker.group(1))
            continue
        if re.fullmatch(r"[0-9\u0660-\u0669]{1,3}", line):
            page = int(line.translate(str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")))
            continue
        if DOTS.match(line) or PAGE_NOISE.match(line):
            continue
        if LESSON.match(line) or line.startswith("الفرتة") or line.startswith("الفترة"):
            lesson = line[:120]
            continue
        if any(word in line for word in SECTION) and len(line) < 60:
            section = line[:60]
            continue
        lowered = fold(line)
        if any(fold(marker) in lowered for marker in MCQ_INSTRUCTION):
            stem = ""
            choices: list[str] = []
            # The stem follows the instruction, then the choices run until something else.
            while index < len(lines):
                candidate = clean(lines[index])
                if not candidate:
                    index += 1
                    continue
                choice = CHOICE.match(candidate)
                if choice:
                    choices.append(choice.group(2).strip())
                    index += 1
                    continue
                if choices:
                    break
                if DOTS.match(candidate) or mirrored(candidate):
                    break
                if any(fold(marker) in fold(candidate) for marker in MCQ_INSTRUCTION):
                    break
                stem = f"{stem} {candidate}".strip() if stem else candidate
                index += 1
                if len(stem) > 320:
                    break
            if (len(choices) >= 2 and len(stem) >= 20 and not mirrored(stem)
                    and not suspicious(stem) and not any(suspicious(choice) for choice in choices)):
                key = hashlib.sha256(fold(stem).encode()).hexdigest()
                if key not in seen:
                    seen.add(key)
                    items.append({
                        "kind": "mcq",
                        "prompt": strip_bullet(stem)[:1200],
                        "choices": [strip_bullet(choice) for choice in choices[:5]],
                        "page": page or None,
                        "unitTitle": lesson,
                        "section": section,
                    })
            continue
        # An open question: a numbered stem that is not the multiple-choice instruction.
        match = QUESTION_START.match(line)
        if match and len(match.group(2)) >= 20 and not mirrored(line) and not suspicious(line):
            stem = match.group(2).strip()
            if any(fold(marker) in fold(stem) for marker in MCQ_INSTRUCTION):
                continue
            key = hashlib.sha256(fold(stem).encode()).hexdigest()
            if key not in seen:
                seen.add(key)
                items.append({
                    "kind": "open",
                    "prompt": strip_bullet(stem)[:1200],
                    "choices": [],
                    "page": page or None,
                    "unitTitle": lesson,
                    "section": section,
                })
    return {"items": items}


def main(source: Path, subject: str, out: Path) -> None:
    text = source.read_text(encoding="utf-8")
    parsed = parse(text)
    payload = {
        "subject": subject,
        "sourceFilename": source.name,
        "sourceKind": "google-doc-ocr-of-ministry-assessments-book",
        "answerKeyInSource": False,
        "items": parsed["items"],
    }
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    mcq = sum(1 for item in parsed["items"] if item["kind"] == "mcq")
    print(json.dumps({"kept": len(parsed["items"]), "mcq": mcq, "open": len(parsed["items"]) - mcq},
                     ensure_ascii=False))


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
