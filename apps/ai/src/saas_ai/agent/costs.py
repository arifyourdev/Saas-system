"""What a call costs, and how much one may still cost. In millionths of a dollar."""

import math
from collections.abc import Mapping
from dataclasses import dataclass

# Letters for each token, on the low side, so that an estimate is rather too high than too low.
CHARACTERS_PER_TOKEN = 2.5
# With less than this, an answer would be cut off.
MIN_OUTPUT_TOKENS = 1_024
_PER = 1_000_000


@dataclass(frozen=True)
class Price:
    """For a million tokens."""

    input: int
    output: int
    cache_read: int
    cache_write: int


@dataclass(frozen=True)
class Usage:
    """Tokens of one call, as one model counted them."""

    model: str
    input: int = 0
    output: int = 0
    cache_read: int = 0
    cache_write: int = 0

    @property
    def context(self) -> int:
        """How long the conversation is after this call."""
        return self.input + self.output + self.cache_read + self.cache_write


def cost_of(usage: Usage, prices: Mapping[str, Price]) -> int:
    # A model without a price is as dear as the dearest, so that a missing row is noticed and not given away.
    price = prices.get(usage.model) or max(prices.values(), key=lambda one: one.output)
    return math.ceil(
        (
            usage.input * price.input
            + usage.output * price.output
            + usage.cache_read * price.cache_read
            + usage.cache_write * price.cache_write
        )
        / _PER
    )


def estimate_tokens(characters: int) -> int:
    return math.ceil(characters / CHARACTERS_PER_TOKEN)


def affordable_output(price: Price, *, left: int, input_tokens: int, wanted: int) -> int:
    """
    The longest answer that cannot cost more than what is left, even if nothing comes from the cache. 0 if there is
    not enough for a useful one.
    """
    for_output = left - math.ceil(input_tokens * price.cache_write / _PER)
    tokens = min(wanted, for_output * _PER // price.output)
    return tokens if tokens >= MIN_OUTPUT_TOKENS else 0
