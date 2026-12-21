"""Is he on track, or is the chat a way of not studying?

The judgement comes only from the system's own records - today's tasks, minutes in
the session, progress on the current lesson, the last exam - and it is always stated
with its reason so he can see why. It can never say "avoiding" when the ledger says
the day's tasks are done.
"""

from __future__ import annotations

from dataclasses import dataclass

ON_TRACK = "on_track"
AVOIDING = "avoiding"

MINUTES_WITHOUT_PROGRESS = 40
BURST_TURNS = 3
STREAK_TURNS = 4


@dataclass
class Signals:
    """Everything here comes from recorded facts, never from the conversation's tone."""

    tasks_total: int = 0
    tasks_done: int = 0
    session_minutes: int = 0
    lesson_progress: bool = False
    off_topic_streak: int = 0
    off_topic_turns: int = 0
    last_exam_score: float | None = None


@dataclass
class Decision:
    status: str
    reason_ar: str
    allow_off_topic: bool
    basis: dict


def _ar_digits(value: int) -> str:
    return str(value).translate(str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩"))


def assess(signals: Signals) -> Decision:
    """Returns the state plus the one line he sees, and the facts behind it."""
    basis = {
        "tasksTotal": signals.tasks_total,
        "tasksDone": signals.tasks_done,
        "sessionMinutes": signals.session_minutes,
        "lessonProgress": signals.lesson_progress,
        "offTopicStreak": signals.off_topic_streak,
        "offTopicTurns": signals.off_topic_turns,
        "lastExamScore": signals.last_exam_score,
    }

    # The ledger wins. Finished work is never called avoidance.
    if signals.tasks_total > 0 and signals.tasks_done >= signals.tasks_total:
        return Decision(
            ON_TRACK,
            f"خلصت {_ar_digits(signals.tasks_done)} من {_ar_digits(signals.tasks_total)} — ماشي.",
            True,
            basis,
        )

    if (
        signals.session_minutes >= MINUTES_WITHOUT_PROGRESS
        and not signals.lesson_progress
        and signals.off_topic_streak >= STREAK_TURNS
    ):
        return Decision(
            AVOIDING,
            f"من {_ar_digits(signals.session_minutes)} دقيقة مفيش تقدم في الدرس — ده هروب.",
            False,
            basis,
        )

    if (
        signals.off_topic_turns >= BURST_TURNS
        and signals.tasks_done == 0
        and signals.session_minutes < 15
        and not signals.lesson_progress
    ):
        return Decision(
            AVOIDING,
            "لسه بدأت الجلسة ومفيش أي مهمة اتعملت — يلا نبدأ بالدرس.",
            False,
            basis,
        )

    if signals.tasks_done > 0:
        return Decision(
            ON_TRACK,
            f"خلصت {_ar_digits(signals.tasks_done)} من {_ar_digits(signals.tasks_total)} — ماشي.",
            True,
            basis,
        )

    return Decision(ON_TRACK, "مفيش دليل على هروب لحد دلوقتي.", True, basis)
