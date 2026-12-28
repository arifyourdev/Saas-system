"""Cuts text into pieces that are small enough to be found and large enough to be understood."""

import re

MAX_LENGTH = 1_500
# About 600 KB of text. What comes after that in a file is not searched.
MAX_PIECES = 400

# Where to cut, best first: between paragraphs, lines, sentences, words.
_BOUNDARIES = (r"\n\s*\n", r"\n", r"(?<=[.!?])\s+", r"\s+")


def pieces_of(title: str, text: str) -> list[str]:
    """
    Every piece begins with the title, because a paragraph alone rarely says what it is about. Without text there is
    still one piece, so that the title can be found.
    """
    parts = _merge(_split(text.strip(), _BOUNDARIES))[:MAX_PIECES]
    return [f"{title}\n\n{part}" for part in parts] or [title]


def without_title(piece: str) -> str:
    """Empty if there is nothing but the title."""
    return piece.partition("\n\n")[2]


def _split(text: str, boundaries: tuple[str, ...]) -> list[str]:
    if len(text) <= MAX_LENGTH:
        return [text] if text else []
    if not boundaries:
        return [text[start : start + MAX_LENGTH] for start in range(0, len(text), MAX_LENGTH)]
    first, *rest = boundaries
    return [piece for part in re.split(first, text) for piece in _split(part.strip(), tuple(rest))]


def _merge(parts: list[str]) -> list[str]:
    merged: list[str] = []
    for part in parts:
        if merged and len(merged[-1]) + len(part) + 2 <= MAX_LENGTH:
            merged[-1] += f"\n\n{part}"
        else:
            merged.append(part)
    return merged
