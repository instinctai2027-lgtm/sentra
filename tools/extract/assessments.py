"""Pull assessment items out of a ministry assessments PDF.

The book prints no answer key, so every item leaves here with answerVerified=false
and the page it came from. Nothing is invented: an item the parser cannot read
cleanly is dropped and counted, not guessed at.
"""
from __future__ import annotations
import json, re, subprocess, sys, unicodedata
from pathlib import Path

CORRECTIONS = {
    "عىل": "على", "إىل": "إلى", "التى": "التي", "الذى": "الذي", "الثاىن": "الثاني",
    "اليت": "التي", "اذلي": "الذي", "يف": "في", "ىف": "في", "مرص": "مصر", "الربيطاين": "البريطاني",
}

def fold(text: str) -> str:
    out = []
    for ch in text:
        o = ord(ch)
        if 0xFB50 <= o <= 0xFEFF:
            out.append(unicodedata.normalize("NFKC", ch))
        elif o in (0x200B, 0x200C, 0x200D, 0x200E, 0x200F, 0xFEFF, 0x061C) or 0x0600 <= o <= 0x0605:
            continue
        elif o == 0x0640:
            continue
        else:
            out.append(ch)
    s = "".join(out)
    s = re.sub(r"[\u202a-\u202e\u2066-\u2069]", "", s)
    # Word-initial lam-alef arrives after the meem in these PDFs: "املواجهة" -> "المواجهة".
    s = re.sub(r"(?<![\u0621-\u064a])امل", "الم", s)
    s = re.sub(r"(?<![\u0621-\u064a])األ", "الأ", s)
    s = re.sub(r"(?<![\u0621-\u064a])اإل", "الإ", s)
    for bad, good in CORRECTIONS.items():
        s = s.replace(bad, good)
    s = re.sub(r"[\u061b\u061f]", lambda m: "؟" if m.group() == "\u061f" else "؛", s)
    return s

def lines_of(page: str) -> list[str]:
    rows = []
    for raw in page.split("\n"):
        line = re.sub(r"\s+", " ", raw).strip()
        if not line:
            continue
        if line.startswith(("الصف", "األداءات", "الأداءات", "منوذج", "نموذج", "الدرجات", "وزارة")):
            continue
        rows.append(line)
    return rows

def main(pdf: Path, subject: str, out: Path) -> None:
    raw = subprocess.run(["pdftotext", "-layout", str(pdf), "-"], capture_output=True, text=True, check=True).stdout
    pages = raw.split("\f")
    items = []
    dropped = 0
    for number, page in enumerate(pages, start=1):
        rows = lines_of(fold(page))
        current = None
        for line in rows:
            q = re.match(r"^(?:[•\u2022]\s*)?(?:السؤال\s+[^:]{1,20}:)?\s*[-–]?\s*(\d{1,2})\s*[.\-–]\s*(.+)$", line)
            if q and len(q.group(2)) > 12:
                if current:
                    items.append(current)
                current = {"prompt": q.group(2).strip(), "choices": [], "page": number}
                continue
            c = re.match(r"^([أبجد])\s*[-–]\s*(.+)$", line)
            if c and current is not None:
                current["choices"].append(c.group(2).strip())
                continue
            if current is not None and not current["choices"] and line and not line.startswith("..."):
                if len(current["prompt"]) < 400:
                    current["prompt"] += " " + line
        if current:
            items.append(current)
    cleaned = []
    for item in items:
        prompt = re.sub(r"\.{3,}", " ", item["prompt"]).strip()
        choices = [re.sub(r"\.{3,}", " ", c).strip() for c in item["choices"]]
        if len(prompt) < 25 or len(choices) < 2:
            dropped += 1
            continue
        cleaned.append({
            "subject": subject,
            "kind": "mcq" if len(choices) >= 2 else "open",
            "prompt": prompt[:1200],
            "choices": choices[:6],
            "page": item["page"],
            "source": pdf.name,
            "answerVerified": False,
        })
    payload = {
        "subject": subject,
        "sourceFilename": pdf.name,
        "answerKeyInSource": False,
        "items": cleaned,
        "dropped": dropped,
        "pages": len(pages),
    }
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"kept": len(cleaned), "dropped": dropped, "pages": len(pages)}, ensure_ascii=False))

if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
