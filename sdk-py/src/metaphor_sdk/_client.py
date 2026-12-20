# The client: one typed method for each public route of the Metaphor API, each sent through one
# loop that waits out what the API asks and sends a call again only when that is safe.
#
# The API key is checked once, kept in a wrapper that never prints it, and sent only in the
# Authorization header. It is never in an error, never read from the environment, and never
# logged: nothing here logs.

from __future__ import annotations

import json
import math
import random as _random
import re
import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal, NoReturn, TypeVar
from urllib.parse import quote, urlencode, urlsplit

import httpx
from pydantic import BaseModel, RootModel, ValidationError
from pydantic_core import PydanticSerializationError, to_jsonable_python

from ._errors import (
    MetaphorApiError,
    MetaphorConnectionError,
    MetaphorResponseError,
    TransportFailure,
)
from ._models import (
    ApiKeyList,
    CreateApiKey,
    Error,
    Forget,
    ForgetRequest,
    ForgetsPerHourError,
    ForgetUndoneError,
    Health,
    Memory,
    MemoryList,
    NewApiKey,
    OpenForgetsError,
    Recall,
    RecallRequest,
    WriteMemory,
    WrittenMemory,
)
from ._retry import backoff, next_after, retry_after_of

DEFAULT_BASE_URL = "https://api.metaphorlabs.io"
"""The production API."""

_DEFAULT_MAX_RETRIES = 3
_DEFAULT_TIMEOUT = 60.0
_DEFAULT_WAIT_TIMEOUT = 60.0
_DEFAULT_WAIT_INTERVAL = 1.0

_ACTING_USER_HEADER = "metaphor-user"
_IDEMPOTENCY_KEY_HEADER = "idempotency-key"

# What an API key and an idempotency key may hold: visible ASCII, as a header carries it.
_VISIBLE = re.compile(r"[\x21-\x7e]+")
_KEY_MAX = 1024
_IDEMPOTENCY_KEY = re.compile(r"[\x21-\x7e]{1,255}")
# The contract's SpaceId and UserId.
_SPACE = re.compile(r"[a-z0-9][a-z0-9-]{0,62}")
_USER = re.compile(r"[!#-\[\]-~]{1,256}")

# The longest API message an error keeps, so a broken proxy cannot fill a log.
_MESSAGE_MAX = 1000
_CODE_MAX = 64

_LOOPBACK = frozenset({"localhost", "127.0.0.1", "::1"})

T = TypeVar("T", bound=BaseModel)


@dataclass(frozen=True)
class Waits:
    """The clocks the client waits on. Tests swap them; nothing else should."""

    sleep: Callable[[float], None]
    random: Callable[[], float]
    now: Callable[[], float]
    """Seconds on a clock that only goes forward, for deadlines."""


_REAL_WAITS = Waits(sleep=time.sleep, random=_random.random, now=time.monotonic)


class _Secret:
    """Holds the API key so that no repr, str or pickle of the client shows it."""

    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        self._value = value

    def reveal(self) -> str:
        return self._value

    def __repr__(self) -> str:
        return "<redacted>"

    __str__ = __repr__

    def __reduce_ex__(self, protocol: object) -> NoReturn:
        raise TypeError("The API key cannot be pickled.")


def _scrubbed(text: str, secret: str, limit: int) -> str:
    """`text` with every copy of `secret` taken out, cut to `limit` characters."""
    return text.replace(secret, "[redacted]")[:limit]


def _checked_key(value: object) -> _Secret:
    if not isinstance(value, str):
        raise TypeError("api_key must be a string.")
    # The message never repeats the key, whatever is wrong with it.
    if not _VISIBLE.fullmatch(value) or len(value) > _KEY_MAX:
        raise ValueError(f"api_key must be 1 to {_KEY_MAX} visible ASCII characters.")
    return _Secret(value)


def _checked_base(value: object) -> str:
    if not isinstance(value, str):
        raise TypeError("base_url must be a string.")
    # urlsplit drops a tab or a newline without a word, so the URL it checks would not be the one
    # sent. A space or a control character has no place in the address at all.
    if any(character <= " " or character == "\x7f" for character in value):
        raise ValueError("base_url must not hold a space or a control character.")
    try:
        url = urlsplit(value)
        host = url.hostname
        url.port  # noqa: B018 - reading it checks it.
    except ValueError:
        raise ValueError("base_url must be an https URL.") from None
    if not host or url.scheme not in ("https", "http"):
        raise ValueError("base_url must be an https URL.")
    if url.scheme == "http" and host not in _LOOPBACK:
        raise ValueError("base_url must use https, apart from localhost.")
    if url.username is not None or url.password is not None:
        raise ValueError("base_url must not hold a user name or password.")
    if url.query or url.fragment or "?" in value or "#" in value:
        raise ValueError("base_url must not hold a query or a fragment.")
    return value.rstrip("/")


def _checked_space(value: object) -> str:
    if not isinstance(value, str) or not _SPACE.fullmatch(value):
        raise ValueError(
            "space must be 1 to 63 lowercase letters, digits and hyphens, "
            "starting with a letter or digit."
        )
    return value


def _checked_user(value: object) -> str:
    # The message never repeats the user's ID: it may be an email or a name.
    if not isinstance(value, str) or not _USER.fullmatch(value) or value == "metaphor:":
        raise ValueError('user must be 1 to 256 visible ASCII characters but " and \\.')
    return value


def _checked_count(value: object, name: str, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise TypeError(f"{name} must be a whole number.")
    if not low <= value <= high:
        raise ValueError(f"{name} must be {low} to {high}.")
    return value


def _checked_seconds(value: object, name: str, low: float, high: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or math.isnan(value):
        raise TypeError(f"{name} must be a number of seconds.")
    if not low <= value <= high:
        raise ValueError(f"{name} must be {low:g} to {high:g} seconds.")
    return float(value)


def _segment(value: object, name: str) -> str:
    """
    An ID as one part of a path. The URL reads "." and ".." as steps, and "" as no part: each
    would send the call to another route.
    """
    if not isinstance(value, str):
        raise TypeError(f"{name} must be a string.")
    if value in ("", ".", ".."):
        raise ValueError(f'{name} must not be empty, "." or "..".')
    return quote(value, safe="")


def _jsonable(value: object) -> Any:
    """A request body as JSON values. A model sends only the fields that were set."""
    try:
        if isinstance(value, (BaseModel, RootModel)):
            return value.model_dump(mode="json", exclude_unset=True, by_alias=True)
        return to_jsonable_python(value)
    except PydanticSerializationError:
        # The library's message can quote the body, which may hold what a user said.
        raise TypeError("The request body holds a value that is not JSON.") from None


def _cause_of(error: BaseException | None, secret: str, depth: int = 0) -> TransportFailure | None:
    """
    What a failed send said, down a short chain of causes: each error's name and message, with
    the key taken out. Never the error itself, since it holds the request and its headers.
    """
    if error is None or depth > 3:
        return None
    text = _scrubbed(f"{type(error).__name__}: {error}", secret, _MESSAGE_MAX)
    failure = TransportFailure(text)
    following = error.__cause__ or (None if error.__suppress_context__ else error.__context__)
    failure.__cause__ = _cause_of(following, secret, depth + 1)
    return failure


def _holds(value: Any, secret: str) -> bool:
    """Whether any key or text in parsed JSON holds `secret`. JSON's own text would escape it."""
    if isinstance(value, str):
        return secret in value
    if isinstance(value, dict):
        return any(_holds(key, secret) or _holds(item, secret) for key, item in value.items())
    if isinstance(value, list):
        return any(_holds(item, secret) for item in value)
    return False


def _parsed(text: str) -> tuple[bool, Any]:
    try:
        return True, json.loads(text)
    # JSON nested deeper than Python's stack is not an answer the API gives.
    except (ValueError, RecursionError):
        return False, None


@dataclass(frozen=True)
class _Call:
    method: str
    path: str
    keyed: bool
    idempotent: bool
    headers: Mapping[str, str] | None = None
    query: Mapping[str, str] | None = None
    body: Any = None
    deadline: float | None = None


class Metaphor:
    """
    A client for the Metaphor API. It checks its options at once and raises `ValueError` or
    `TypeError` for one it cannot use, without repeating the API key.

    Use it as a context manager, or call `close()`, to free its connections.
    """

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        user: str | None = None,
        space: str = "personal",
        max_retries: int = _DEFAULT_MAX_RETRIES,
        timeout: float = _DEFAULT_TIMEOUT,
        http_client: httpx.Client | None = None,
    ) -> None:
        """
        - `api_key`: your API key. It is sent only as `Authorization: Bearer <key>` and is never
          read from the environment.
        - `base_url`: the API's address. Plain `http` is taken only on this machine.
        - `user`: the user each space call acts for, sent as the `metaphor-user` header. A key of
          your own server must name one; a key held to a user may leave it out. A call can name
          another.
        - `space`: the space each space call reaches. A call can name another.
        - `max_retries`: how many times a call is sent again after the first, where that is
          safe. 0 to 10.
        - `timeout`: how many seconds one send may take, its whole answer included. Up to 600.
        - `http_client`: an `httpx.Client` to send with, such as one with your proxy. The client
          never follows a redirect, whatever it is set to, and leaves it open on `close()`.
        """
        self._key = _checked_key(api_key)
        self._base = _checked_base(base_url)
        self._user = None if user is None else _checked_user(user)
        self._space = _checked_space(space)
        self._max_retries = _checked_count(max_retries, "max_retries", 0, 10)
        self._timeout = _checked_seconds(timeout, "timeout", 0.001, 600)
        if http_client is not None and not isinstance(http_client, httpx.Client):
            raise TypeError("http_client must be an httpx.Client.")
        self._owns_http = http_client is None
        self._http = httpx.Client() if http_client is None else http_client
        self._waits = _REAL_WAITS
        self.memories = Memories(self)
        self.forgets = Forgets(self)
        self.keys = Keys(self)

    def __enter__(self) -> Metaphor:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def close(self) -> None:
        """Frees the client's connections. A client you passed in is left open."""
        if self._owns_http:
            self._http.close()

    def __reduce_ex__(self, protocol: object) -> NoReturn:
        raise TypeError("A Metaphor client cannot be pickled, since it holds the API key.")

    # The calls.

    def health(self) -> Health:
        """Whether the API is up. Sends no key."""
        return self._request(
            _Call(method="GET", path="/health", keyed=False, idempotent=True), Health
        )

    def remember(
        self,
        input: str | WriteMemory | Mapping[str, Any],
        *,
        space: str | None = None,
        user: str | None = None,
    ) -> WrittenMemory:
        """
        Keeps a memory. The API answers once it holds it, before it is written: read it with
        `memories.get` or `memories.wait_until_written` to know it was. Without a `source`, the
        client names one: `api`, with a new UUID.
        """
        body = _jsonable({"content": input} if isinstance(input, str) else input)
        if not isinstance(body, dict):
            raise TypeError("A memory must be text or an object.")
        if body.get("source") is None:
            # The source ID is fixed before the first send, so every retry names the same memory
            # and the API keeps one.
            body = {**body, "source": {"name": "api", "id": str(uuid.uuid4())}}
        return self._request(
            self._in_space("POST", "/memories", space, user, body=body), WrittenMemory
        )

    def recall(
        self,
        input: str | RecallRequest | Mapping[str, Any],
        *,
        space: str | None = None,
        user: str | None = None,
    ) -> Recall:
        """The lines of context a question gets from the space."""
        body = _jsonable({"question": input} if isinstance(input, str) else input)
        return self._request(self._in_space("POST", "/recall", space, user, body=body), Recall)

    def forget(
        self,
        input: ForgetRequest | Mapping[str, Any],
        *,
        idempotency_key: str | None = None,
        space: str | None = None,
        user: str | None = None,
    ) -> Forget:
        """
        Forgets memories, by ID or by source. It can be undone until the forget's `undo_until`.

        `idempotency_key` makes the forget the same forget however often it is sent. Left out,
        the client makes a new UUID for the call and sends it with every retry of that call.
        """
        key = str(uuid.uuid4()) if idempotency_key is None else idempotency_key
        if not isinstance(key, str) or not _IDEMPOTENCY_KEY.fullmatch(key):
            raise ValueError("idempotency_key must be 1 to 255 visible ASCII characters.")
        body = _jsonable(input)
        call = self._in_space("POST", "/forget", space, user, body=body)
        headers = {**(call.headers or {}), _IDEMPOTENCY_KEY_HEADER: key}
        return self._request(_with(call, headers=headers), Forget)

    # The loop every call goes through.

    def _in_space(
        self,
        method: str,
        rest: str,
        space: str | None,
        user: str | None,
        *,
        body: Any = None,
        query: Mapping[str, str] | None = None,
        deadline: float | None = None,
    ) -> _Call:
        chosen_space = self._space if space is None else _checked_space(space)
        acting = self._user if user is None else _checked_user(user)
        return _Call(
            method=method,
            path=f"/v1/spaces/{_segment(chosen_space, 'space')}{rest}",
            keyed=True,
            idempotent=True,
            headers=None if acting is None else {_ACTING_USER_HEADER: acting},
            query=query,
            body=body,
            deadline=deadline,
        )

    def _exchange(self, call: _Call) -> tuple[int, str]:
        """Sends `call` until it succeeds or may not be sent again, and returns the answer's text."""
        secret = self._key.reveal()
        url = f"{self._base}{call.path}"
        if call.query:
            url = f"{url}?{urlencode(call.query)}"
        headers = {"accept": "application/json", **(call.headers or {})}
        if call.keyed:
            headers["authorization"] = f"Bearer {secret}"
        content: bytes | None = None
        if call.body is not None:
            headers["content-type"] = "application/json"
            content = json.dumps(call.body, ensure_ascii=False, separators=(",", ":")).encode()
        waits = self._waits

        def past_deadline(seconds: float) -> bool:
            return call.deadline is not None and waits.now() + seconds > call.deadline

        attempt = 0
        while True:
            send_seconds = self._timeout
            if call.deadline is not None:
                send_seconds = max(0.001, min(send_seconds, call.deadline - waits.now()))
            # httpx applies its timeout to each step on its own, so an answer that comes a byte at
            # a time would never time out. This deadline holds the whole send, answer included.
            send_ends = time.monotonic() + send_seconds
            failure: MetaphorConnectionError | None = None
            status: int | None = None
            try:
                with self._http.stream(
                    call.method,
                    url,
                    headers=headers,
                    content=content,
                    timeout=send_seconds,
                    # The API never redirects. A redirect is someone else's answer, and must not
                    # get the key.
                    follow_redirects=False,
                ) as response:
                    status = response.status_code
                    retry_after_header = response.headers.get("retry-after")
                    chunks: list[bytes] = []
                    for chunk in response.iter_bytes():
                        chunks.append(chunk)
                        if time.monotonic() > send_ends:
                            raise httpx.ReadTimeout("The whole answer took too long.")
                # JSON is UTF-8 (RFC 8259). A byte that isn't fails the shape check below.
                text = b"".join(chunks).decode("utf-8", errors="replace")
            except httpx.HTTPError as error:
                if status is not None and isinstance(error, httpx.DecodingError):
                    # An answer came, but its encoding could not be undone. It is read by its
                    # status alone, as a body in no shape the contract gives.
                    text = ""
                else:
                    # Every other error of the library holds the request and its headers, the key
                    # among them, so none is raised as it is: not a network failure, nor one an
                    # `http_client` of the caller's own raises from a hook.
                    timed_out = isinstance(error, httpx.TimeoutException)
                    failure = MetaphorConnectionError(
                        f"The Metaphor API did not answer within {send_seconds:g} seconds."
                        if timed_out
                        else "Could not reach the Metaphor API.",
                        timed_out=timed_out,
                    )
                    cause = _cause_of(error, secret)
                    # Only a failure of the network is worth sending again.
                    resend = isinstance(error, httpx.TransportError)
                del error
            # Raised outside the `except`, so the library's error, which holds the request and
            # its headers, is not kept as the context.
            if failure is not None:
                failure.__cause__ = cause
                wait = backoff(attempt, waits.random)
                if (
                    not resend
                    or not call.idempotent
                    or attempt >= self._max_retries
                    or past_deadline(wait)
                ):
                    raise failure
                waits.sleep(wait)
                attempt += 1
                continue

            if 200 <= status < 300:
                return status, text

            retry_after = retry_after_of(retry_after_header, time.time())
            refusal = self._refusal(status, text, retry_after)
            following = next_after(status, retry_after, call.idempotent)
            if following.kind == "stop" or attempt >= self._max_retries:
                raise refusal
            wait = following.seconds if following.kind == "wait" else backoff(attempt, waits.random)
            if past_deadline(wait):
                raise refusal
            waits.sleep(wait)
            attempt += 1

    def _refusal(self, status: int, text: str, retry_after: int | None) -> MetaphorApiError:
        secret = self._key.reveal()
        _, body = _parsed(text)
        known = _valid(Error, body)
        opened = _valid(OpenForgetsError, body)
        hourly = _valid(ForgetsPerHourError, body)
        undone = _valid(ForgetUndoneError, body)
        # The forget is the API's own record, so one that holds the key is not the API's.
        forget = None
        if undone is not None and not _holds(undone.forget.model_dump(mode="json"), secret):
            forget = undone.forget
        return MetaphorApiError(
            status,
            _scrubbed(known.error.code, secret, _CODE_MAX) if known else "unknown",
            _scrubbed(known.error.message, secret, _MESSAGE_MAX)
            if known
            else f"The API answered {status}.",
            retry_after=retry_after,
            frees_at=opened.frees_at if opened else None,
            limit=_scrubbed(hourly.limit, secret, _CODE_MAX) if hourly else None,
            forget=forget,
        )

    def _request(self, call: _Call, model: type[T]) -> T:
        status, text = self._exchange(call)
        ok, body = _parsed(text)
        answer = _valid(model, body) if ok else None
        if answer is None:
            raise MetaphorResponseError(status)
        return answer

    def _get_memory(
        self,
        memory_id: str,
        space: str | None,
        user: str | None,
        deadline: float | None = None,
    ) -> Memory:
        path = f"/memories/{_segment(memory_id, 'memory_id')}"
        return self._request(self._in_space("GET", path, space, user, deadline=deadline), Memory)


def _valid(model: type[T], body: object) -> T | None:
    """`body` read as `model`, or None when it is not that shape."""
    try:
        return model.model_validate(body)
    except ValidationError:
        return None


def _with(call: _Call, **changes: Any) -> _Call:
    return _Call(**{**call.__dict__, **changes})


class Memories:
    """The memories in a space."""

    def __init__(self, client: Metaphor) -> None:
        self._client = client

    def list(
        self,
        *,
        after: str | None = None,
        limit: int | None = None,
        agent: str | None = None,
        include: Literal["forgotten", "log"] | None = None,
        space: str | None = None,
        user: str | None = None,
    ) -> MemoryList:
        """
        A page of the space's memories, newest first. `after` is the `next` of the page before;
        `limit` is 1 to 100, and the API's default is 50; `agent` keeps only that agent's.

        `include="forgotten"` also lists the memories a forget took that can still be undone, in
        the same order, with `status` `forgotten`. Each gives its forget's `forget_id`, to undo,
        and `undo_until`. Both are None for a memory no forget took, and for one a forget the
        user did not make took, such as the business's retention period. An `after` goes with
        the `include` it was given for.

        `include="log"` lists the conversation log instead: the turns automatic capture kept that
        have not been kept as memories, each with `kind` `log`. A space that doesn't tell them
        apart refuses it with `invalid-request`.

        Only the `personal` space serves either: `team` refuses them with `invalid-request`.
        """
        query: dict[str, str] = {}
        if after is not None:
            query["after"] = after
        if limit is not None:
            query["limit"] = str(limit)
        if agent is not None:
            query["agent"] = agent
        if include is not None:
            query["include"] = include
        call = self._client._in_space("GET", "/memories", space, user, query=query)
        return self._client._request(call, MemoryList)

    def get(self, memory_id: str, *, space: str | None = None, user: str | None = None) -> Memory:
        """
        Reads one memory. One the space has not written yet raises with code `not-ready`; one it
        could not write in 24 hours raises with `not-saved`, and should be written again.
        """
        return self._client._get_memory(memory_id, space, user)

    def versions(
        self,
        memory_id: str,
        *,
        after: str | None = None,
        limit: int | None = None,
        space: str | None = None,
        user: str | None = None,
    ) -> MemoryList:
        """
        A page of the versions of the fact a memory states, newest first: the current one and
        each earlier one it replaced. `memory_id` may name an earlier version. `after` is the
        `next` of the page before; `limit` is 1 to 100, and the API's default is 50. Raises as
        `get` does for a memory not written yet or not saved.
        """
        query: dict[str, str] = {}
        if after is not None:
            query["after"] = after
        if limit is not None:
            query["limit"] = str(limit)
        path = f"/memories/{_segment(memory_id, 'memory_id')}/versions"
        call = self._client._in_space("GET", path, space, user, query=query)
        return self._client._request(call, MemoryList)

    def wait_until_written(
        self,
        memory_id: str,
        *,
        timeout: float = _DEFAULT_WAIT_TIMEOUT,
        interval: float = _DEFAULT_WAIT_INTERVAL,
        space: str | None = None,
        user: str | None = None,
    ) -> Memory:
        """
        Reads a memory until it is written, for up to `timeout` seconds, every `interval`
        seconds. Raises with `not-saved` at once for a memory that will never be written. Nothing
        runs past the deadline: no send, and no wait the API asks for. At the deadline it raises
        the last refusal, or a timed-out `MetaphorConnectionError`.
        """
        _checked_seconds(timeout, "timeout", 0, 86_400)
        _checked_seconds(interval, "interval", 0.001, 600)
        waits = self._client._waits
        deadline = waits.now() + timeout
        while True:
            try:
                return self._client._get_memory(memory_id, space, user, deadline)
            except MetaphorApiError as error:
                if error.code != "not-ready" or waits.now() + interval >= deadline:
                    raise
            waits.sleep(interval)


class Forgets:
    """The forgets made in a space."""

    def __init__(self, client: Metaphor) -> None:
        self._client = client

    def get(self, forget_id: str, *, space: str | None = None, user: str | None = None) -> Forget:
        """Where a forget stands."""
        path = f"/forgets/{_segment(forget_id, 'forget_id')}"
        return self._client._request(self._client._in_space("GET", path, space, user), Forget)

    def undo(self, forget_id: str, *, space: str | None = None, user: str | None = None) -> Forget:
        """Brings back what a forget took, while its undo window is open."""
        # An undo sent again changes nothing and answers where the forget stands.
        path = f"/forgets/{_segment(forget_id, 'forget_id')}/undo"
        return self._client._request(self._client._in_space("POST", path, space, user), Forget)


class Keys:
    """The API keys of the key's tenant. Each call needs the `keys:manage` scope."""

    def __init__(self, client: Metaphor) -> None:
        self._client = client

    def create(self, input: CreateApiKey | Mapping[str, Any]) -> NewApiKey:
        """
        Makes a key. The answer's `key` is shown once. It is never sent again, whatever the
        answer, since a second send could make a second key.
        """
        call = _Call(
            method="POST", path="/v1/keys", keyed=True, idempotent=False, body=_jsonable(input)
        )
        return self._client._request(call, NewApiKey)

    def list(self) -> ApiKeyList:
        """Every key, revoked and expired ones too."""
        call = _Call(method="GET", path="/v1/keys", keyed=True, idempotent=True)
        return self._client._request(call, ApiKeyList)

    def revoke(self, key_id: str) -> None:
        """Revokes a key. The keys it made keep working."""
        # Revoking a revoked key changes nothing, so a revoke may be sent again.
        path = f"/v1/keys/{_segment(key_id, 'key_id')}"
        self._client._exchange(_Call(method="DELETE", path=path, keyed=True, idempotent=True))
