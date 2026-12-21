"""Off-topic allowance for the tutor.

The tutor is a study tool, not a chat app. A question that the curriculum can answer
is never counted and never refused. Anything else uses a small allowance; when it
runs out the tutor says so kindly and points back at the lesson. The rule is
visible: the same numbers are reported in the health payload and the dashboard.
"""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field

DEFAULT_PER_SESSION = 5
DEFAULT_PER_DAY = 15

# A retrieval hit this good means the curriculum covers the question.
STRONG_MATCH_SCORE = 0.55

OFF_TOPIC_PROMPT = (
    "صنّف سؤال الطالب: هل هو سؤال عن مادة دراسية (تاريخ، عربي، إنجليزي، برمجة، رياضيات، "
    "علوم) ولا كلام تاني (ترفيه، ألعاب، رياضة، دردشة، أخبار، طبخ، موبايلات)؟ "
    'ردّ بـ JSON فقط: {"on_topic": true|false}'
)

ALLOWANCE_MESSAGE_AR = (
    "خلصت مساحة الكلام اللي مش عن المذاكرة للجلسة دي. يلا نرجع للدرس، وأنا معاك في أي سؤال "
    "عن المنهج."
)


@dataclass
class Allowance:
    """Counts off-topic turns. Curriculum questions never touch it."""

    per_session: int = DEFAULT_PER_SESSION
    per_day: int = DEFAULT_PER_DAY
    session_id: str = ""
    day: str = ""
    used_session: int = 0
    used_day: int = 0
    streak: int = 0

    def _roll(self, session_id: str, now: float | None = None) -> None:
        day = time.strftime("%Y-%m-%d", time.localtime(now))
        if session_id != self.session_id:
            self.session_id = session_id
            self.used_session = 0
        if day != self.day:
            self.day = day
            self.used_day = 0

    def state(self) -> dict:
        return {
            "perSession": self.per_session,
            "perDay": self.per_day,
            "usedSession": self.used_session,
            "usedDay": self.used_day,
            "remainingSession": max(0, self.per_session - self.used_session),
            "remainingDay": max(0, self.per_day - self.used_day),
        }

    def exhausted(self) -> bool:
        return self.used_session >= self.per_session or self.used_day >= self.per_day

    def charge(self, session_id: str, now: float | None = None) -> dict:
        self._roll(session_id, now)
        self.used_session += 1
        self.used_day += 1
        self.streak += 1
        return self.state()

    def reset_streak(self) -> None:
        """Called when he makes progress on a task: the avoidance evidence is gone."""
        self.streak = 0

    def streak_count(self) -> int:
        return self.streak


def looks_like_curriculum(question: str, chunks: list, threshold: float = STRONG_MATCH_SCORE) -> bool:
    """A strong retrieval hit is proof enough: the question is about the material."""
    for chunk in chunks:
        score = getattr(chunk, "score", None)
        if score is not None and float(score) >= threshold:
            return True
    return False


def classify_with_model(ollama, question: str) -> bool | None:
    """Asks the local model whether the question is study-related. None means unknown."""
    try:
        if not ollama.available():
            return None
        reply = "".join(ollama.chat([
            {"role": "system", "content": OFF_TOPIC_PROMPT},
            {"role": "user", "content": question[:500]},
        ]))
    except Exception:  # noqa: BLE001 - a classifier failure must not block study questions
        return None
    match = re.search(r"\{.*\}", reply, re.S)
    if not match:
        return None
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    value = data.get("on_topic")
    return value if isinstance(value, bool) else None
