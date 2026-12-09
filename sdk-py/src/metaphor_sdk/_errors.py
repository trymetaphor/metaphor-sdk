# The errors a call can raise. Each is a class, so a caller can tell them apart with `except`
# and read typed fields instead of parsing a message.
#
# No error holds the API key, the acting user's ID, or a request or answer body: errors are
# logged, and what they hold is then out of the caller's hands.

from __future__ import annotations

from datetime import datetime

from ._models import Forget


class MetaphorError(Exception):
    """Every error a call made through the client raises, apart from a bad argument."""


class MetaphorApiError(MetaphorError):
    """
    The API answered and refused the call. `code` is one of the contract's error codes, a code
    added since, or `unknown` when the answer was not the API's own (as from a proxy in front of
    it). Branch on `code` where you know it, and on `status` where you do not.
    """

    status: int
    code: str
    message: str
    retry_after: int | None
    """
    The seconds the API asked to wait before sending the call again, from `Retry-After`. The
    client has already waited it out where it could; a wait it returns is over 60 seconds, or
    came with the last of its retries.
    """
    frees_at: datetime | None
    """`open-forgets`: when the earliest open forget's undo window ends."""
    limit: str | None
    """`rate-limited`: which limit was met, such as `forgets-per-hour`. None for the per-minute ones."""
    forget: Forget | None
    """`forget-undone`: the forget its idempotency key was first sent with, which was undone."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        retry_after: int | None = None,
        frees_at: datetime | None = None,
        limit: str | None = None,
        forget: Forget | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after
        self.frees_at = frees_at
        self.limit = limit
        self.forget = forget


class MetaphorConnectionError(MetaphorError):
    """
    No answer came: the network failed, the connection dropped, or the API did not answer in
    time. A write may still have been kept. The client sends a write again with its source ID,
    and a forget with its idempotency key, so sending it again yourself the same way is safe.

    `__cause__` says what the HTTP library reported: each error's name and message, with the key
    taken out. It is never the library's own error, which holds the request and its headers.
    """

    timed_out: bool

    def __init__(self, message: str, *, timed_out: bool) -> None:
        super().__init__(message)
        self.timed_out = timed_out


class MetaphorResponseError(MetaphorError):
    """
    The API answered with success, but the answer was not the shape the contract gives. Nothing
    of the answer is kept on the error.
    """

    status: int

    def __init__(self, status: int) -> None:
        super().__init__(f"The API answered {status}, but not in the shape the contract gives.")
        self.status = status


class TransportFailure(Exception):
    """One link of a connection error's cause: an error's name and message, with the key taken out."""
