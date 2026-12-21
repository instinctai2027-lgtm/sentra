"""The question bank, on the laptop.

Exams are built from two sources, and every item keeps the source it came from:

* official items, extracted from the ministry assessments book, page-referenced;
* items he writes himself (or his teacher dictates in class), with his own answer.

An official book that prints no answer key leaves an item unanswerable, so those
items are held: they are shown with their page and marked by hand, and they are
never given an answer the book did not print. Nothing here invents a question or
an answer.

A paper takes official items first (the exam is the school's paper before it is
ours), then fills from the rest, and it does not repeat an item until the pool for
that subject is exhausted.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

# The school paper is the reference: at least this share of a paper comes from the
# official assessments when enough official items exist for the subject.
OFFICIAL_SHARE = 0.7

SCHEMA = """
CREATE TABLE IF NOT EXISTS question_items (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  source TEXT NOT NULL,              -- official | manual
  kind TEXT NOT NULL,                -- mcq | open
  prompt TEXT NOT NULL,
  choices TEXT NOT NULL DEFAULT '[]',
  answer TEXT,
  answer_source TEXT NOT NULL DEFAULT 'none',  -- book_key | verified | none
  document_id TEXT,
  unit_id TEXT,
  page INTEGER,
  needs_review INTEGER NOT NULL DEFAULT 1,
  fingerprint TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  served_count INTEGER NOT NULL DEFAULT 0,
  last_served_at TEXT,
  correct_count INTEGER NOT NULL DEFAULT 0,
  marked_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS question_items_subject ON question_items (subject, served_count);
CREATE TABLE IF NOT EXISTS exam_attempts (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  session_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  planned_minutes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  item_ids TEXT NOT NULL,
  auto_score INTEGER NOT NULL DEFAULT 0,
  self_score INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  integrity TEXT
);
CREATE TABLE IF NOT EXISTS exam_answers (
  attempt_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  given TEXT,
  correct INTEGER,
  graded_by TEXT NOT NULL DEFAULT 'auto',   -- auto | self | pending
  PRIMARY KEY (attempt_id, item_id)
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _fingerprint(subject: str, prompt: str) -> str:
    return hashlib.sha256(f"{subject}|{' '.join(prompt.split())}".encode()).hexdigest()


class QuestionBank:
    def __init__(self, directory: Path):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "questions.db"
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    # ------------------------------------------------------------------ write
    def add_item(self, subject: str, prompt: str, *, kind: str = "mcq", choices: list[str] | None = None,
                 answer: str | None = None, source: str = "manual", document_id: str | None = None,
                 unit_id: str | None = None, page: int | None = None,
                 answer_source: str | None = None) -> dict:
        prompt = (prompt or "").strip()
        if not prompt:
            raise ValueError("empty prompt")
        subject = (subject or "").strip() or "unassigned"
        kind = "open" if kind == "open" else "mcq"
        choices = [str(choice).strip() for choice in (choices or []) if str(choice).strip()]
        if kind == "mcq" and len(choices) < 2:
            raise ValueError("a multiple-choice item needs at least two choices")
        answer = (str(answer).strip() if answer not in (None, "") else None)
        if answer_source is None:
            answer_source = "none" if answer is None else ("book_key" if source == "official" else "verified")
        if answer_source not in ("book_key", "verified", "none"):
            raise ValueError("unknown answer source")
        if answer is None:
            answer_source = "none"
        item_id = f"q-{uuid.uuid4().hex[:16]}"
        fingerprint = _fingerprint(subject, prompt)
        with self._lock:
            try:
                self._conn.execute(
                    "INSERT INTO question_items (id, subject, source, kind, prompt, choices, answer,"
                    " answer_source, document_id, unit_id, page, needs_review, fingerprint, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                    (item_id, subject, "official" if source == "official" else "manual", kind, prompt,
                     json.dumps(choices, ensure_ascii=False), answer, answer_source, document_id, unit_id,
                     page, fingerprint, _now()),
                )
                self._conn.commit()
            except sqlite3.IntegrityError:
                row = self._conn.execute(
                    "SELECT id FROM question_items WHERE fingerprint = ?", (fingerprint,)
                ).fetchone()
                return {"id": row["id"], "duplicate": True}
        return {"id": item_id, "duplicate": False}

    def import_items(self, payload: dict) -> dict:
        """Imports an extracted assessment file. Items keep their page reference and
        arrive without an answer unless the source printed one."""
        subject = str(payload.get("subject") or "unassigned")
        document_id = str(payload.get("documentId") or payload.get("sourceFilename") or "assessment")
        created = duplicates = rejected = 0
        for item in payload.get("items") or []:
            try:
                result = self.add_item(
                    subject,
                    item.get("prompt") or "",
                    kind=item.get("kind") or "mcq",
                    choices=item.get("choices") or [],
                    answer=item.get("answer"),
                    source="official",
                    document_id=document_id,
                    unit_id=item.get("unitId"),
                    page=item.get("page"),
                    answer_source="book_key" if item.get("answer") not in (None, "") else "none",
                )
            except ValueError:
                rejected += 1
                continue
            if result["duplicate"]:
                duplicates += 1
            else:
                created += 1
        return {"subject": subject, "created": created, "duplicates": duplicates, "rejected": rejected}

    def verify_answer(self, item_id: str, answer: str, *, source: str = "verified") -> dict:
        """An answer someone confirmed. Until this runs, an item the book left open
        stays marked by hand."""
        answer = (answer or "").strip()
        if not answer:
            raise ValueError("empty answer")
        with self._lock:
            row = self._conn.execute("SELECT kind, choices FROM question_items WHERE id = ?", (item_id,)).fetchone()
            if not row:
                raise ValueError("unknown item")
            if row["kind"] == "mcq":
                choices = json.loads(row["choices"])
                if answer.isdigit() and int(answer) < len(choices):
                    answer = str(int(answer))
                elif answer in choices:
                    answer = str(choices.index(answer))
                else:
                    raise ValueError("the answer is not one of the choices")
            self._conn.execute(
                "UPDATE question_items SET answer = ?, answer_source = ? WHERE id = ?", (answer, source, item_id)
            )
            self._conn.commit()
        return {"id": item_id, "answerSource": source}

    # ------------------------------------------------------------------- read
    def summary(self) -> dict:
        with self._lock:
            rows = self._conn.execute(
                "SELECT subject, count(*) AS items,"
                " sum(source = 'official') AS official, sum(source = 'manual') AS manual,"
                " sum(answer_source != 'none') AS answered, sum(answer_source = 'none') AS held,"
                " sum(kind = 'mcq') AS mcq, sum(kind = 'open') AS open"
                " FROM question_items GROUP BY subject ORDER BY subject"
            ).fetchall()
            total = self._conn.execute("SELECT count(*) AS n FROM question_items").fetchone()["n"]
        subjects = [{**dict(row), "servable": row["answered"] + row["held"]} for row in rows]
        return {"total": total, "subjects": subjects}

    def items(self, subject: str | None = None, limit: int = 200) -> list[dict]:
        query = ("SELECT id, subject, source, kind, prompt, choices, answer, answer_source, page, needs_review,"
                 " served_count, correct_count, marked_count FROM question_items")
        params: list[object] = []
        if subject:
            query += " WHERE subject = ?"
            params.append(subject)
        query += " ORDER BY subject, created_at DESC LIMIT ?"
        params.append(int(limit))
        with self._lock:
            rows = self._conn.execute(query, params).fetchall()
        out = []
        for row in rows:
            item = dict(row)
            item["choices"] = json.loads(item["choices"])
            out.append(item)
        return out

    # ------------------------------------------------------------- composition
    def compose(self, subject: str, count: int) -> list[dict]:
        """Official items first, then the rest, never repeating until the pool runs out."""
        count = max(1, min(int(count), 50))
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM question_items WHERE subject = ?"
                " ORDER BY served_count ASC, COALESCE(last_served_at, '') ASC, RANDOM()",
                (subject,),
            ).fetchall()
        official = [dict(row) for row in rows if row["source"] == "official"]
        other = [dict(row) for row in rows if row["source"] != "official"]
        want_official = min(len(official), max(1, int(round(count * OFFICIAL_SHARE)))) if official else 0
        chosen = official[:want_official]
        chosen_ids = {item["id"] for item in chosen}
        for item in other:
            if len(chosen) >= count:
                break
            if item["id"] not in chosen_ids:
                chosen.append(item)
        for item in official:
            if len(chosen) >= count:
                break
            if item["id"] not in chosen_ids:
                chosen.append(item)
                chosen_ids.add(item["id"])
        return chosen

    def start_attempt(self, subject: str, count: int, *, minutes: int = 0, session_id: str | None = None) -> dict:
        paper = self.compose(subject, count)
        if not paper:
            raise ValueError("no items for this subject")
        attempt_id = f"exam-{uuid.uuid4().hex[:16]}"
        item_ids = [item["id"] for item in paper]
        with self._lock:
            self._conn.execute(
                "INSERT INTO exam_attempts (id, subject, session_id, started_at, planned_minutes, status,"
                " item_ids, total) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)",
                (attempt_id, subject, session_id, _now(), int(minutes), json.dumps(item_ids), len(item_ids)),
            )
            self._conn.executemany(
                "UPDATE question_items SET served_count = served_count + 1, last_served_at = ? WHERE id = ?",
                [(_now(), item_id) for item_id in item_ids],
            )
            self._conn.commit()
        return self.paper(attempt_id)

    def paper(self, attempt_id: str) -> dict:
        """The paper as the exam screen sees it: no answers, no keys."""
        attempt = self._attempt(attempt_id)
        if not attempt:
            raise ValueError("unknown attempt")
        with self._lock:
            answers = {row["item_id"]: dict(row) for row in self._conn.execute(
                "SELECT item_id, given, correct, graded_by FROM exam_answers WHERE attempt_id = ?", (attempt_id,)
            ).fetchall()}
            items = []
            for item_id in json.loads(attempt["item_ids"]):
                row = self._conn.execute("SELECT * FROM question_items WHERE id = ?", (item_id,)).fetchone()
                if not row:
                    continue
                given = answers.get(item_id, {})
                items.append({
                    "id": row["id"],
                    "kind": row["kind"],
                    "prompt": row["prompt"],
                    "choices": json.loads(row["choices"]),
                    "page": row["page"],
                    "source": row["source"],
                    "graded": row["answer_source"] != "none",
                    "given": given.get("given"),
                    "correct": None if given.get("correct") is None else bool(given["correct"]),
                    "gradedBy": given.get("graded_by"),
                })
        return {
            "attemptId": attempt["id"],
            "subject": attempt["subject"],
            "startedAt": attempt["started_at"],
            "plannedMinutes": attempt["planned_minutes"],
            "status": attempt["status"],
            "total": attempt["total"],
            "items": items,
        }

    def open_attempt(self) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT id FROM exam_attempts WHERE status = 'open' ORDER BY started_at DESC LIMIT 1"
            ).fetchone()
        return self.paper(row["id"]) if row else None

    # --------------------------------------------------------------- submit
    def submit(self, attempt_id: str, answers: list[dict], *, integrity: dict | None = None) -> dict:
        attempt = self._attempt(attempt_id)
        if not attempt:
            raise ValueError("unknown attempt")
        if attempt["status"] != "open":
            raise ValueError("this exam was already submitted")
        given_by_item = {str(answer.get("itemId")): answer for answer in (answers or []) if answer.get("itemId")}
        auto = self_score = pending = 0
        with self._lock:
            for ordinal, item_id in enumerate(json.loads(attempt["item_ids"])):
                row = self._conn.execute("SELECT * FROM question_items WHERE id = ?", (item_id,)).fetchone()
                if not row:
                    continue
                answer = given_by_item.get(item_id, {})
                if row["kind"] == "mcq":
                    choice = answer.get("choice")
                    given = None if choice in (None, "") else str(int(choice)) if str(choice).isdigit() else str(choice)
                else:
                    given = (answer.get("text") or "").strip() or None
                correct: bool | None = None
                graded_by = "pending"
                if given is not None and row["answer_source"] != "none" and row["answer"] is not None:
                    if row["kind"] == "mcq":
                        correct = given == str(row["answer"]).strip()
                    else:
                        correct = " ".join(given.split()).casefold() == " ".join(row["answer"].split()).casefold()
                    graded_by = "auto"
                    if correct:
                        auto += 1
                if given is not None and graded_by == "pending":
                    pending += 1
                self._conn.execute(
                    "INSERT OR REPLACE INTO exam_answers (attempt_id, item_id, ordinal, given, correct, graded_by)"
                    " VALUES (?, ?, ?, ?, ?, ?)",
                    (attempt_id, item_id, ordinal, given, None if correct is None else int(correct), graded_by),
                )
            self._conn.execute(
                "UPDATE exam_attempts SET status = 'submitted', ended_at = ?, auto_score = ?, self_score = ?,"
                " integrity = ? WHERE id = ?",
                (_now(), auto, self_score, json.dumps(integrity or {}, ensure_ascii=False), attempt_id),
            )
            self._conn.commit()
        return self.review(attempt_id)

    def mark(self, attempt_id: str, item_id: str, correct: bool) -> dict:
        """A hand-marked item: the book printed no key, so the only honest marker is him,
        with the page in front of him."""
        attempt = self._attempt(attempt_id)
        if not attempt:
            raise ValueError("unknown attempt")
        with self._lock:
            row = self._conn.execute(
                "SELECT correct, graded_by FROM exam_answers WHERE attempt_id = ? AND item_id = ?",
                (attempt_id, item_id),
            ).fetchone()
            if not row:
                raise ValueError("no answer recorded for that item")
            self._conn.execute(
                "UPDATE exam_answers SET correct = ?, graded_by = 'self' WHERE attempt_id = ? AND item_id = ?",
                (1 if correct else 0, attempt_id, item_id),
            )
            self._conn.execute(
                "UPDATE question_items SET marked_count = marked_count + 1, correct_count = correct_count + ?"
                " WHERE id = ?", (1 if correct else 0, item_id),
            )
            self._conn.commit()
        return self.review(attempt_id)

    def review(self, attempt_id: str) -> dict:
        attempt = self._attempt(attempt_id)
        if not attempt:
            raise ValueError("unknown attempt")
        with self._lock:
            rows = self._conn.execute(
                "SELECT a.item_id, a.given, a.correct, a.graded_by, q.prompt, q.kind, q.choices, q.answer,"
                " q.answer_source, q.page, q.source FROM exam_answers a JOIN question_items q ON q.id = a.item_id"
                " WHERE a.attempt_id = ? ORDER BY a.ordinal", (attempt_id,)
            ).fetchall()
        items = []
        auto_correct = self_correct = self_marked = pending = 0
        for row in rows:
            correct = None if row["correct"] is None else bool(row["correct"])
            if row["graded_by"] == "auto":
                auto_correct += 1 if correct else 0
            elif row["graded_by"] == "self":
                self_marked += 1
                self_correct += 1 if correct else 0
            elif row["given"] is not None:
                pending += 1
            items.append({
                "itemId": row["item_id"],
                "prompt": row["prompt"],
                "kind": row["kind"],
                "choices": json.loads(row["choices"]),
                "given": row["given"],
                "correct": correct,
                "gradedBy": row["graded_by"],
                "answer": row["answer"] if row["answer_source"] != "none" else None,
                "page": row["page"],
                "source": row["source"],
            })
        with self._lock:
            self._conn.execute(
                "UPDATE exam_attempts SET auto_score = ?, self_score = ? WHERE id = ?",
                (auto_correct, self_correct, attempt_id),
            )
            self._conn.commit()
        return {
            "attemptId": attempt_id,
            "subject": attempt["subject"],
            "status": attempt["status"],
            "startedAt": attempt["started_at"],
            "endedAt": attempt["ended_at"],
            "total": attempt["total"],
            "autoScore": auto_correct,
            "selfScore": self_correct,
            "selfMarked": self_marked,
            "pendingMarking": pending,
            "items": items,
        }

    # ---------------------------------------------------------------- report
    def attempts(self, limit: int = 30) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, subject, started_at, ended_at, planned_minutes, status, auto_score, self_score, total"
                " FROM exam_attempts ORDER BY started_at DESC LIMIT ?", (int(limit),)
            ).fetchall()
        return [dict(row) for row in rows]

    def report(self) -> dict:
        attempts = self.attempts()
        by_subject: dict[str, dict] = {}
        for attempt in attempts:
            if attempt["status"] != "submitted":
                continue
            entry = by_subject.setdefault(attempt["subject"], {
                "subject": attempt["subject"], "attempts": 0, "auto": 0, "self": 0, "total": 0, "last": None,
            })
            entry["attempts"] += 1
            entry["auto"] += attempt["auto_score"]
            entry["self"] += attempt["self_score"]
            entry["total"] += attempt["total"]
            entry["last"] = entry["last"] or attempt["started_at"]
        subjects = []
        for entry in by_subject.values():
            entry["scorePercent"] = round(100.0 * (entry["auto"] + entry["self"]) / entry["total"], 1) if entry["total"] else 0.0
            entry["autoPercent"] = round(100.0 * entry["auto"] / entry["total"], 1) if entry["total"] else 0.0
            subjects.append(entry)
        subjects.sort(key=lambda row: row["subject"])
        return {"attempts": attempts, "subjects": subjects, "bank": self.summary()}

    # ---------------------------------------------------------------- helpers
    def _attempt(self, attempt_id: str) -> dict | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM exam_attempts WHERE id = ?", (attempt_id,)).fetchone()
        return dict(row) if row else None


def import_bundled(bank: QuestionBank, directory: Path) -> dict:
    """Imports the assessment files that ship with the app. A repeat run adds nothing:
    the fingerprint of each question is unique in the bank."""
    directory = Path(directory)
    created = duplicates = 0
    files = 0
    for path in sorted(directory.glob("*.json")):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        result = bank.import_items(payload)
        created += result["created"]
        duplicates += result["duplicates"]
        files += 1
    return {"files": files, "created": created, "duplicates": duplicates}
