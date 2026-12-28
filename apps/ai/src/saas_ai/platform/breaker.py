"""Stops calling something that keeps failing, so that it can recover and nobody waits in vain."""

import time
from collections.abc import Callable


class Breaker:
    def __init__(
        self, *, failures: int = 5, seconds: float = 30, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._limit = failures
        self._seconds = seconds
        self._clock = clock
        self._failures = 0
        self._open_until = 0.0

    @property
    def is_open(self) -> bool:
        return self._clock() < self._open_until

    def succeeded(self) -> None:
        self._failures = 0

    def failed(self) -> None:
        self._failures += 1
        if self._failures >= self._limit:
            # One more failure after the pause is enough to pause again.
            self._failures = self._limit - 1
            self._open_until = self._clock() + self._seconds
