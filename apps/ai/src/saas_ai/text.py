"""Text from outside."""

from typing import Annotated

from pydantic import AfterValidator


def clean(text: str) -> str:
    """Without characters that PostgreSQL cannot store, or that are half of a pair and no UTF-8."""
    return text.replace("\x00", "").encode("utf-8", "replace").decode()


type Text = Annotated[str, AfterValidator(clean)]
