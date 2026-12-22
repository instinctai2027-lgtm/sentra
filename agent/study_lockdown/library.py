"""The curriculum, on the laptop.

The outlines that were extracted from the ministry books live in the installer as
JSON, and this module loads them into the same SQLite file the agent already uses. No
website, no network: the app reads its own copy. Every unit arrives marked for review,
exactly like the web import, because the extraction is never taken on trust.
"""

from __future__ import annotations

import json
import sqlite3

import threading
from pathlib import Path
from .sqlite_util import connect

SCHEMA = """
CREATE TABLE IF NOT EXISTS curriculum_documents (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  source_filename TEXT NOT NULL,
  page_count INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS curriculum_units (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES curriculum_documents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  ordinal INTEGER NOT NULL DEFAULT 0,
  page_start INTEGER,
  page_end INTEGER,
  needs_review INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS curriculum_units_doc ON curriculum_units (document_id, ordinal);
"""


class CurriculumLibrary:
    def __init__(self, directory: Path):
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / "curriculum.db"
        self._lock = threading.Lock()
        self._conn = connect(self.path)
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    def chunks_for_index(self) -> list:
        """The units as tutor chunks, so Senna can cite a page without the website.

        Units carry a title and a page range, not a body of text: the excerpt is built
        from what the outline actually has, and the page is where the unit starts.
        """
        from .tutor import Chunk

        rows = self._conn.execute(
            "SELECT u.id, u.title, u.page_start, u.page_end, d.subject, d.source_filename "
            "FROM curriculum_units u JOIN curriculum_documents d ON d.id = u.document_id "
            "ORDER BY d.subject, u.ordinal"
        ).fetchall()
        chunks = []
        for row in rows:
            pages = row["page_start"]
            span = ""
            if row["page_end"] and row["page_end"] != row["page_start"]:
                span = f" (pages {row['page_start']}-{row['page_end']})"
            elif pages:
                span = f" (page {pages})"
            body = f"{row['title']}{span} — {row['subject']}, from {row['source_filename']}"
            chunks.append(Chunk(unit_id=row["id"], title=row["title"],
                                page=int(row["page_start"] or 0), body=body))
        return chunks

    # ------------------------------------------------------------------ import
    def import_outline(self, outline: dict) -> dict:
        """Imports one outline. A repeat import of the same file is a no-op."""
        document_id = str(outline.get("documentId") or outline.get("sourceSha256") or outline.get("sourceFilename"))
        with self._lock:
            existing = self._conn.execute(
                "SELECT id FROM curriculum_documents WHERE id = ?", (document_id,)
            ).fetchone()
            if existing:
                return {"documentId": document_id, "unitsCreated": 0, "duplicate": True}
            self._conn.execute(
                "INSERT INTO curriculum_documents (id, subject, academic_year, source_filename, page_count, imported_at)"
                " VALUES (?, ?, ?, ?, ?, datetime('now'))",
                (
                    document_id,
                    str(outline.get("subject") or "unassigned"),
                    str(outline.get("academicYear") or "2026-2027"),
                    str(outline.get("sourceFilename") or "book.pdf"),
                    int(outline.get("pageCount") or 0),
                ),
            )
            created = 0
            for index, unit in enumerate(outline.get("units") or []):
                self._conn.execute(
                    "INSERT INTO curriculum_units (id, document_id, kind, title, ordinal, page_start, page_end)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        f"{document_id}:{index}",
                        document_id,
                        str(unit.get("kind") or "lesson"),
                        str(unit.get("title") or "").strip()[:300] or f"Unit {index + 1}",
                        int(unit.get("ordinal") or index + 1),
                        unit.get("pageStart"),
                        unit.get("pageEnd"),
                    ),
                )
                created += 1
            self._conn.commit()
        return {"documentId": document_id, "unitsCreated": created, "duplicate": False}

    def import_directory(self, directory: Path) -> list[dict]:
        results = []
        for path in sorted(directory.glob("*.json")):
            if "teacher-handout" in path.name:
                # Unofficial handout: never merged into his curriculum.
                continue
            try:
                results.append(self.import_outline(json.loads(path.read_text(encoding="utf-8"))))
            except (OSError, json.JSONDecodeError, ValueError) as error:
                results.append({"source": path.name, "error": str(error)[:200]})
        return results

    # ------------------------------------------------------------------- read
    def subjects(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT d.subject, d.academic_year, count(u.id) AS units"
                " FROM curriculum_documents d LEFT JOIN curriculum_units u ON u.document_id = d.id"
                " GROUP BY d.subject, d.academic_year ORDER BY d.subject"
            ).fetchall()
        return [dict(row) for row in rows]

    def documents(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT d.id, d.subject, d.academic_year, d.source_filename, d.page_count,"
                " (SELECT count(*) FROM curriculum_units u WHERE u.document_id = d.id) AS units"
                " FROM curriculum_documents d ORDER BY d.subject, d.source_filename"
            ).fetchall()
        return [dict(row) for row in rows]

    def units(self, subject: str | None = None, document_id: str | None = None) -> list[dict]:
        query = (
            "SELECT u.id, u.document_id, d.subject, u.kind, u.title, u.ordinal, u.page_start, u.page_end,"
            " u.needs_review FROM curriculum_units u JOIN curriculum_documents d ON d.id = u.document_id"
        )
        clauses: list[str] = []
        params: list[object] = []
        if subject:
            clauses.append("d.subject = ?")
            params.append(subject)
        if document_id:
            clauses.append("u.document_id = ?")
            params.append(document_id)
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += " ORDER BY d.subject, u.ordinal"
        with self._lock:
            rows = self._conn.execute(query, params).fetchall()
        return [dict(row) for row in rows]

    def count(self) -> dict:
        with self._lock:
            documents = self._conn.execute("SELECT count(*) AS n FROM curriculum_documents").fetchone()["n"]
            units = self._conn.execute("SELECT count(*) AS n FROM curriculum_units").fetchone()["n"]
        return {"documents": documents, "units": units}
