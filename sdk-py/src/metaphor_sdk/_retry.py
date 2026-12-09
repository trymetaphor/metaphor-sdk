# When the client sends a call again, and how long it waits first. The same rules as the
# TypeScript SDK's, with waits in seconds.

from __future__ import annotations

import math
import re
from collections.abc import Callable
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from typing import Literal

MAX_RETRY_AFTER_SECONDS = 60
"""
The longest the client sleeps on a `Retry-After`, as the contract's `ErrorCode` asks of an SDK.
Past it, the call raises its error with the wait, so the caller decides.
"""

# The first wait after a failure that names none, and the longest such wait, in milliseconds.
_BACKOFF_FIRST_MS = 500
_BACKOFF_MAX_MS = 8000

# The most seconds a `Retry-After` is read as: JavaScript's largest safe integer, as in the
# TypeScript SDK, so both SDKs report the same wait.
MAX_SAFE_SECONDS = 2**53 - 1

_DIGITS = re.compile(r"[0-9]+")
_IMF_FIXDATE = re.compile(
    r"(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} "
    r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT"
)


def retry_after_of(header: str | None, now: float) -> int | None:
    """
    The seconds a `Retry-After` header asks for: whole seconds, or an HTTP date counted from
    `now` (seconds since the epoch). None for no header or one that is neither, so a broken
    header never means "now".
    """
    if header is None:
        return None
    text = header.strip(" \t")
    if _DIGITS.fullmatch(text):
        # Past what the TypeScript SDK's number holds is still a wait, and longer than any the
        # client sleeps on. Reading the length first also keeps a header of thousands of digits
        # from reaching int(), which refuses one.
        digits = text.lstrip("0") or "0"
        if len(digits) > len(str(MAX_SAFE_SECONDS)):
            return MAX_SAFE_SECONDS
        return min(int(digits), MAX_SAFE_SECONDS)
    # Only the one date form HTTP sends (IMF-fixdate, always GMT). A looser parser takes much
    # else, such as "Fri, 1", and reads it as a time already past: "send now".
    if not _IMF_FIXDATE.fullmatch(text):
        return None
    try:
        at = parsedate_to_datetime(text).timestamp()
    except (TypeError, ValueError, OverflowError):
        return None
    return max(0, math.ceil(at - now))


def backoff(attempt: int, random: Callable[[], float]) -> float:
    """
    The wait in seconds before send `attempt + 1` when the answer named none: it doubles from
    half a second to 8, and each wait falls at random in the upper half of its step, so clients
    that failed together do not all come back at once.
    """
    step = min(_BACKOFF_MAX_MS, _BACKOFF_FIRST_MS * 2**attempt)
    return math.floor(step / 2 + random() * (step / 2)) / 1000


# Statuses a gateway in front of the API can answer with when the API was not reached.
_GATEWAY = frozenset({502, 504})


@dataclass(frozen=True)
class Next:
    """How the client treats one answer that is not a success. `seconds` is set for `wait`."""

    kind: Literal["stop", "wait", "back-off"]
    seconds: float = 0


def next_after(status: int, retry_after: int | None, idempotent: bool) -> Next:
    """
    What to do after a refusal. A call is sent again only when it is safe to send twice: a read,
    or a write the API knows again by its source ID or idempotency key (`idempotent`).

    - A 429 or 503 with `Retry-After` did nothing: wait that long, unless it is over 60 seconds.
    - A 429 with no `Retry-After`, as `open-forgets`, will not clear soon: stop.
    - A 500, a 503 with no wait, or a gateway's 502 or 504: back off and send again.
    - Anything else will answer the same: stop.
    """
    if not idempotent:
        return Next("stop")
    if status in (429, 503) and retry_after is not None:
        if retry_after > MAX_RETRY_AFTER_SECONDS:
            return Next("stop")
        return Next("wait", retry_after)
    if status in (500, 503) or status in _GATEWAY:
        return Next("back-off")
    return Next("stop")
