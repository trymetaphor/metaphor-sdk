# The client against a local fake of the API: what it sends, how it reads each answer, when it
# sends a call again, and that the API key never leaves the Authorization header.

from __future__ import annotations

import json
import pickle
import re
import time
import traceback
from datetime import UTC, datetime
from email.utils import format_datetime
from typing import Any

import httpx
import pytest
from fake_server import Answer, FakeServer, refusal

from metaphor_sdk import (
    DEFAULT_BASE_URL,
    Forget,
    Memory,
    Metaphor,
    MetaphorApiError,
    MetaphorConnectionError,
    MetaphorError,
    MetaphorResponseError,
    Source,
    WriteMemory,
)
from metaphor_sdk._client import Waits

KEY = "mk_test_0123456789abcdefTESTONLY"
MEMORY_ID = "4f1c9a7e2b8d06c3a5e9f17b20d4c8e6"
FORGET_ID = "b7e04c2a9d3f18e6c5a0f29d4b81e7c3"
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

MEMORY = {
    "id": MEMORY_ID,
    "content": "Prefers small pull requests",
    "source": {"name": "api", "id": "ticket-1042", "url": None},
    "author": {"user_id": "customer-4821", "agent": None},
    "audience": ["user:customer-4821"],
    "audience_omitted": 0,
    "occurred_at": "2027-01-31T09:30:00Z",
    "received_at": "2027-01-31T09:30:00Z",
    "status": "stored",
    "last_recalled_at": None,
}

FORGET = {
    "id": FORGET_ID,
    "state": "open",
    "undo_until": "2027-03-02T09:30:00Z",
    "erased_at": None,
}

STARTING = refusal("unavailable", "This space is starting. Nothing was done: try again in 30 seconds")


class FakeWaits:
    """Records every wait the client asks for, in seconds. None really passes."""

    def __init__(self) -> None:
        self.waited: list[float] = []
        self.clock = 0.0

    def sleep(self, seconds: float) -> None:
        self.waited.append(seconds)

    def waits(self, *, advance: bool = False) -> Waits:
        def sleep(seconds: float) -> None:
            self.waited.append(seconds)
            if advance:
                self.clock += seconds

        return Waits(
            sleep=sleep,
            random=lambda: 0.5,
            now=(lambda: self.clock) if advance else time.monotonic,
        )


@pytest.fixture
def waits() -> FakeWaits:
    return FakeWaits()


@pytest.fixture
def client(server: FakeServer, waits: FakeWaits):
    def make(*, advance: bool = False, **options: Any) -> Metaphor:
        made = Metaphor(
            **{"api_key": KEY, "base_url": server.url, "user": "customer-4821", **options}
        )
        made._waits = waits.waits(advance=advance)
        return made

    return make


def raised(call) -> BaseException:
    """The error a call raises, so a test can read its fields."""
    try:
        call()
    except BaseException as error:
        return error
    raise AssertionError("The call did not raise")


def shown(error: BaseException) -> str:
    """Everything a log could hold of an error: its text, its causes and its traceback."""
    parts = [str(error), repr(error), "".join(traceback.format_exception(error))]
    seen: BaseException | None = error
    while seen is not None:
        parts.append(repr(vars(seen)))
        parts.append(repr(seen.args))
        seen = seen.__cause__ or seen.__context__
    return "\n".join(parts)


class TestRemember:
    def test_gives_a_write_the_server_keeps_waiting_as_accepted_with_its_wait_sent_once(
        self, server, client
    ):
        held = {"reason": "monthly-limit", "until": "2027-01-01T00:00:00Z"}
        server.answer(Answer(status=202, body={"id": MEMORY_ID, "status": "accepted", "held": held}))
        written = client().remember("x")
        assert written.status == "accepted"
        assert written.held is not None
        assert written.held.reason == "monthly-limit"
        assert written.held.until is not None and written.held.until.year == 2027
        assert len(server.seen) == 1

    def test_writes_text_to_the_personal_space_as_the_acting_user(self, server, client):
        server.answer(Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}))
        written = client().remember("Prefers small pull requests")
        assert written.id == MEMORY_ID
        assert written.status == "accepted"

        [sent] = server.seen
        assert sent.method == "POST"
        assert sent.path == "/v1/spaces/personal/memories"
        assert sent.headers["authorization"] == f"Bearer {KEY}"
        assert sent.headers["metaphor-user"] == "customer-4821"
        assert sent.headers["content-type"] == "application/json"
        assert sent.body["content"] == "Prefers small pull requests"
        assert sent.body["source"]["name"] == "api"
        assert UUID.match(sent.body["source"]["id"])
        assert set(sent.body) == {"content", "source"}

    def test_sends_the_callers_source_audience_and_space_as_given(self, server, client):
        server.answer(Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}))
        client().remember(
            {
                "content": "Quarterly close is on the 5th",
                "source": {"name": "slack", "id": "C01-1712"},
                "audience": ["group:api:finance"],
            },
            space="support",
            user="metaphor:u1",
        )
        [sent] = server.seen
        assert sent.path == "/v1/spaces/support/memories"
        assert sent.headers["metaphor-user"] == "metaphor:u1"
        assert sent.body == {
            "content": "Quarterly close is on the 5th",
            "source": {"name": "slack", "id": "C01-1712"},
            "audience": ["group:api:finance"],
        }

    def test_takes_a_model_and_sends_only_what_was_set(self, server, client):
        server.answer(Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}))
        client().remember(
            WriteMemory(content="Likes tea", source=Source(name="crm", id="note-7"))
        )
        assert server.seen[0].body == {
            "content": "Likes tea",
            "source": {"name": "crm", "id": "note-7"},
        }

    def test_sends_a_write_again_with_the_same_source_id(self, server, client, waits):
        server.answer(
            Answer(
                status=429,
                body=refusal("inbox-full", "The inbox is full"),
                headers={"retry-after": "2"},
            ),
            Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}),
        )
        client().remember("Moved to Lisbon")
        assert waits.waited == [2]
        first, second = (seen.body for seen in server.seen)
        assert second == first

    def test_waits_out_a_free_business_write_rate_and_sends_the_same_write_again(
        self, server, client, waits
    ):
        def past_rate(seconds: str) -> Answer:
            return Answer(
                status=429,
                body=refusal(
                    "rate-limited", "Faster than the per-minute rate", limit="writes-per-minute"
                ),
                headers={"retry-after": seconds},
            )

        server.answer(
            past_rate("40"),
            past_rate("12"),
            Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}),
        )
        written = client().remember(
            {"content": "Moved to Lisbon", "source": {"name": "notes", "id": "lisbon"}}
        )
        assert written.id == MEMORY_ID
        assert waits.waited == [40, 12]
        first, *again = (seen.body for seen in server.seen)
        assert all(body == first for body in again)

    def test_leaves_the_acting_user_out_when_none_is_set(self, server, client):
        server.answer(Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}))
        client(user=None).remember("Likes tea")
        assert "metaphor-user" not in server.seen[0].headers


class TestRecall:
    def test_asks_a_question_and_reads_the_lines(self, server, client):
        items = [
            {
                "text": "Prefers small pull requests",
                "heading": "Code review",
                "occurred_at": None,
                "memory_ids": [MEMORY_ID],
                "relevance": 0.82,
            }
        ]
        server.answer(Answer(body={"items": items}))
        recalled = client().recall("How do they like reviews?")
        assert recalled.model_dump(mode="json") == {"items": [{**items[0], "kind": None}]}
        assert server.seen[0].path == "/v1/spaces/personal/recall"
        assert server.seen[0].body == {"question": "How do they like reviews?"}

    def test_passes_the_budget_and_limits_through(self, server, client):
        server.answer(Answer(body={"items": []}))
        client().recall({"question": "Where do they live?", "budget": 500, "limit": 3})
        assert server.seen[0].body == {"question": "Where do they live?", "budget": 500, "limit": 3}


class TestForget:
    def test_sends_one_new_idempotency_key_with_every_send(self, server, client):
        server.answer(
            Answer(status=503, body=STARTING, headers={"retry-after": "30"}),
            Answer(status=202, body=FORGET),
        )
        forget = client().forget({"memory_ids": [MEMORY_ID]})
        assert forget == Forget.model_validate(FORGET)
        first, second = server.seen
        assert UUID.match(first.headers["idempotency-key"])
        assert second.headers["idempotency-key"] == first.headers["idempotency-key"]
        assert first.path == "/v1/spaces/personal/forget"

    def test_uses_the_callers_idempotency_key(self, server, client):
        server.answer(Answer(status=202, body=FORGET))
        client().forget({"source": {"name": "api", "id": "ticket-1042"}}, idempotency_key="k-1")
        assert server.seen[0].headers["idempotency-key"] == "k-1"

    def test_refuses_an_idempotency_key_the_api_would_refuse(self, server, client):
        with pytest.raises(ValueError):
            client().forget({"memory_ids": [MEMORY_ID]}, idempotency_key="has space")
        assert server.seen == []

    def test_reads_a_forget_sent_again_after_it_was_undone(self, server, client):
        undone = {**FORGET, "state": "undone"}
        server.answer(
            Answer(
                status=409,
                body=refusal("forget-undone", "That forget was undone", forget=undone),
            )
        )
        error = raised(lambda: client().forget({"memory_ids": [MEMORY_ID]}))
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code) == (409, "forget-undone")
        assert error.forget == Forget.model_validate(undone)

    def test_does_not_wait_on_too_many_open_forgets_and_says_when_one_frees(
        self, server, client
    ):
        server.answer(
            Answer(
                status=429,
                body=refusal(
                    "open-forgets", "Too many forgets are open", frees_at="2027-02-14T00:00:00Z"
                ),
            )
        )
        error = raised(lambda: client().forget({"memory_ids": [MEMORY_ID]}))
        assert isinstance(error, MetaphorApiError)
        assert error.code == "open-forgets"
        assert error.frees_at == datetime(2027, 2, 14, tzinfo=UTC)
        assert error.retry_after is None
        assert len(server.seen) == 1

    def test_names_the_hourly_forget_limit(self, server, client):
        server.answer(
            Answer(
                status=429,
                body=refusal(
                    "rate-limited", "This space made 200 forgets this hour", limit="forgets-per-hour"
                ),
                headers={"retry-after": "1800"},
            )
        )
        error = raised(lambda: client().forget({"memory_ids": [MEMORY_ID]}))
        assert isinstance(error, MetaphorApiError)
        assert (error.code, error.limit, error.retry_after) == (
            "rate-limited",
            "forgets-per-hour",
            1800,
        )
        assert len(server.seen) == 1

    def test_reads_and_undoes_a_forget(self, server, client):
        server.answer(Answer(body=FORGET), Answer(body={**FORGET, "state": "undone"}))
        assert client().forgets.get(FORGET_ID) == Forget.model_validate(FORGET)
        assert client().forgets.undo(FORGET_ID).state == "undone"
        assert [f"{seen.method} {seen.path}" for seen in server.seen] == [
            f"GET /v1/spaces/personal/forgets/{FORGET_ID}",
            f"POST /v1/spaces/personal/forgets/{FORGET_ID}/undo",
        ]


class TestTheWriteInbox:
    def test_reads_a_memory_still_waiting_to_be_written_as_not_ready(self, server, client):
        server.answer(
            Answer(status=404, body=refusal("not-ready", "The memory is waiting to be written"))
        )
        error = raised(lambda: client().memories.get(MEMORY_ID))
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code) == (404, "not-ready")
        assert len(server.seen) == 1

    def test_waits_until_a_memory_is_written(self, server, client, waits):
        not_ready = Answer(status=404, body=refusal("not-ready", "Waiting"))
        server.answer(not_ready, not_ready, Answer(body=MEMORY))
        memory = client().memories.wait_until_written(MEMORY_ID, interval=0.25)
        assert memory == Memory.model_validate(MEMORY)
        assert waits.waited == [0.25, 0.25]

    def test_stops_waiting_on_a_memory_that_could_not_be_saved(self, server, client):
        server.answer(
            Answer(status=404, body=refusal("not-saved", "It was dropped. Write it again"))
        )
        error = raised(lambda: client().memories.wait_until_written(MEMORY_ID))
        assert isinstance(error, MetaphorApiError)
        assert error.code == "not-saved"
        assert len(server.seen) == 1

    def test_gives_up_at_its_deadline_with_the_last_not_ready(self, server, client):
        not_ready = Answer(status=404, body=refusal("not-ready", "Waiting"))
        server.answer(not_ready, not_ready, not_ready)
        error = raised(
            lambda: client(advance=True).memories.wait_until_written(
                MEMORY_ID, timeout=2, interval=1
            )
        )
        assert isinstance(error, MetaphorApiError)
        assert error.code == "not-ready"
        # A third read would start at the deadline, with no time left to answer.
        assert len(server.seen) == 2

    def test_does_not_wait_out_a_retry_after_that_ends_past_its_deadline(
        self, server, client, waits
    ):
        server.answer(Answer(status=503, body=STARTING, headers={"retry-after": "2"}))
        error = raised(lambda: client().memories.wait_until_written(MEMORY_ID, timeout=0.1))
        assert isinstance(error, MetaphorApiError)
        assert (error.code, error.retry_after) == ("unavailable", 2)
        assert waits.waited == []
        assert len(server.seen) == 1

    def test_cuts_a_send_that_would_run_past_its_deadline(self, server, client):
        server.answer(Answer(status=404, body=refusal("not-ready", "Waiting"), delay=1.5))
        started = time.monotonic()
        error = raised(lambda: client().memories.wait_until_written(MEMORY_ID, timeout=0.1))
        assert isinstance(error, MetaphorConnectionError)
        assert error.timed_out
        assert time.monotonic() - started < 1

    def test_lists_memories_a_page_at_a_time(self, server, client):
        server.answer(Answer(body={"data": [MEMORY], "next": "c2"}))
        page = client().memories.list(limit=10, after="c1", agent="claude-code")
        assert page.data == [Memory.model_validate(MEMORY)]
        assert page.next == "c2"
        assert server.seen[0].path == (
            "/v1/spaces/personal/memories?after=c1&limit=10&agent=claude-code"
        )

    def test_lists_forgotten_memories_with_the_forget_to_undo_when_asked(self, server, client):
        taken = {"forget_id": FORGET_ID, "undo_until": "2027-03-02T09:30:00Z"}
        neither = {"forget_id": None, "undo_until": None}
        server.answer(
            Answer(
                body={
                    "data": [
                        {**MEMORY, "status": "forgotten", **taken},
                        # A forget the user did not make, such as the retention period's.
                        {**MEMORY, "status": "forgotten", **neither},
                        {**MEMORY, **neither},
                    ],
                    "next": "c2",
                }
            )
        )
        page = client().memories.list(include="forgotten", after="c1")
        assert [(item.status, item.forget_id, item.undo_until) for item in page.data] == [
            ("forgotten", FORGET_ID, datetime(2027, 3, 2, 9, 30, tzinfo=UTC)),
            ("forgotten", None, None),
            ("stored", None, None),
        ]
        assert page.next == "c2"
        assert server.seen[0].path == (
            "/v1/spaces/personal/memories?after=c1&include=forgotten"
        )

    def test_lists_the_conversation_log_each_turn_with_kind_log(self, server, client):
        server.answer(Answer(body={"data": [{**MEMORY, "kind": "log"}], "next": None}))
        page = client().memories.list(include="log")
        assert [item.kind for item in page.data] == ["log"]
        assert server.seen[0].path == "/v1/spaces/personal/memories?include=log"

    def test_raises_the_apis_refusal_when_the_team_list_is_asked_for_forgotten_memories(
        self, server, client
    ):
        server.answer(
            Answer(status=400, body=refusal("invalid-request", "include: not served here"))
        )
        error = raised(lambda: client().memories.list(include="forgotten", space="team"))
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code) == (400, "invalid-request")
        assert [seen.path for seen in server.seen] == [
            "/v1/spaces/team/memories?include=forgotten"
        ]

    def test_lists_a_memorys_versions_a_page_at_a_time(self, server, client):
        server.answer(Answer(body={"data": [MEMORY], "next": "c2"}))
        page = client().memories.versions(MEMORY_ID, limit=10, after="c1")
        assert page.data == [Memory.model_validate(MEMORY)]
        assert page.next == "c2"
        assert server.seen[0].method == "GET"
        assert server.seen[0].path == (
            f"/v1/spaces/personal/memories/{MEMORY_ID}/versions?after=c1&limit=10"
        )
        assert server.seen[0].headers["metaphor-user"] == "customer-4821"

    def test_raises_for_a_memorys_versions_as_a_read_does_while_it_waits_to_be_written(
        self, server, client
    ):
        server.answer(Answer(status=404, body=refusal("not-ready", "The memory is waiting")))
        error = raised(
            lambda: client().memories.versions(MEMORY_ID, space="team", user="customer-7")
        )
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code) == (404, "not-ready")
        assert server.seen[0].path == f"/v1/spaces/team/memories/{MEMORY_ID}/versions"
        assert server.seen[0].headers["metaphor-user"] == "customer-7"

    @pytest.mark.parametrize(
        "call",
        [
            lambda made, space: made.memories.list(include="forgotten", space=space),
            lambda made, space: made.memories.versions(MEMORY_ID, space=space),
        ],
        ids=["list", "versions"],
    )
    def test_raises_the_same_for_a_space_the_caller_cannot_see_as_for_one_that_does_not_exist(
        self, server, client, call
    ):
        absent = Answer(status=404, body=refusal("not-found", "No such space"))
        server.answer(absent, absent)
        hidden = raised(lambda: call(client(), "project-hidden"))
        missing = raised(lambda: call(client(), "project-missing"))
        assert isinstance(hidden, MetaphorApiError)
        assert (hidden.status, hidden.code) == (404, "not-found")
        assert (str(hidden), vars(hidden)) == (str(missing), vars(missing))
        # Neither refusal is sent again, so the number of sends tells nothing either.
        assert len(server.seen) == 2


class TestWaitingAndSendingAgain:
    def test_waits_out_a_starting_space_as_often_as_it_allows(self, server, client, waits):
        starting = Answer(status=503, body=STARTING, headers={"retry-after": "30"})
        server.answer(starting, starting, starting, starting)
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code, error.retry_after) == (503, "unavailable", 30)
        assert len(server.seen) == 4
        assert waits.waited == [30, 30, 30]

    def test_never_sleeps_past_60_seconds_and_returns_the_wait(self, server, client, waits):
        server.answer(
            Answer(
                status=429,
                body=refusal("rate-limited", "Too many requests"),
                headers={"retry-after": "61"},
            )
        )
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert (error.code, error.retry_after) == ("rate-limited", 61)
        assert waits.waited == []

    def test_does_not_send_again_on_a_huge_retry_after(self, server, client, waits):
        server.answer(
            Answer(status=503, body=STARTING, headers={"retry-after": "99999999999999999999"})
        )
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert error.retry_after == 2**53 - 1
        assert len(server.seen) == 1
        assert waits.waited == []

    def test_does_not_send_again_on_a_retry_after_too_long_to_read(self, server, client, waits):
        server.answer(
            Answer(status=429, body=refusal("rate-limited", "Slow down"), headers={"retry-after": "9" * 5000})
        )
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert error.retry_after == 2**53 - 1
        assert len(server.seen) == 1
        assert waits.waited == []

    def test_reads_retry_after_as_a_date(self, server, client, waits):
        at = format_datetime(datetime.fromtimestamp(time.time() + 5, UTC), usegmt=True)
        server.answer(
            Answer(
                status=429, body=refusal("rate-limited", "Slow down"), headers={"retry-after": at}
            ),
            Answer(body={"items": []}),
        )
        client().recall("Anything?")
        [wait] = waits.waited
        assert 3 < wait <= 6

    @pytest.mark.parametrize("header", ["Fri, 1", "soon", "-1", "1.5", ""])
    def test_does_not_read_a_broken_retry_after_as_now(self, server, client, waits, header):
        server.answer(
            Answer(status=429, body=refusal("rate-limited", "Slow down"), headers={"retry-after": header})
        )
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert error.retry_after is None
        assert len(server.seen) == 1

    def test_sends_a_read_again_after_a_server_error_waiting_longer_each_time(
        self, server, client, waits
    ):
        failed = Answer(status=500, body=refusal("internal", "Something went wrong"))
        server.answer(failed, failed, Answer(status=502, raw="Bad gateway"), Answer(body={"items": []}))
        client().recall("Anything?")
        assert len(server.seen) == 4
        assert waits.waited == [0.375, 0.75, 1.5]

    def test_sends_a_read_again_when_the_connection_drops(self, server, client):
        server.answer(Answer(drop=True), Answer(body=MEMORY))
        assert client().memories.get(MEMORY_ID) == Memory.model_validate(MEMORY)
        assert len(server.seen) == 2

    def test_returns_a_connection_error_once_the_sends_run_out(self, server, client):
        server.answer(Answer(drop=True), Answer(drop=True))
        error = raised(lambda: client(max_retries=1).memories.get(MEMORY_ID))
        assert isinstance(error, MetaphorConnectionError)
        assert not error.timed_out

    def test_sends_nothing_again_with_max_retries_0(self, server, client):
        server.answer(Answer(status=503, body=STARTING, headers={"retry-after": "30"}))
        with pytest.raises(MetaphorApiError):
            client(max_retries=0).recall("Anything?")
        assert len(server.seen) == 1

    def test_does_not_send_a_refusal_that_will_not_change_again(self, server, client):
        server.answer(Answer(status=400, body=refusal("invalid-request", "question is required")))
        error = raised(lambda: client().recall("x"))
        assert isinstance(error, MetaphorApiError)
        assert error.code == "invalid-request"
        assert len(server.seen) == 1

    def test_never_sends_a_new_key_twice_whatever_the_answer(self, server, client, waits):
        for answer in [
            Answer(status=429, body=refusal("rate-limited", "Slow down"), headers={"retry-after": "1"}),
            Answer(status=503, body=STARTING, headers={"retry-after": "1"}),
            Answer(status=500, body=refusal("internal", "Something went wrong")),
            Answer(drop=True),
        ]:
            server.answer(answer)
            with pytest.raises((MetaphorApiError, MetaphorConnectionError)):
                client().keys.create({"name": "ci", "scopes": ["memories:read"]})
        assert len(server.seen) == 4
        assert waits.waited == []

    def test_times_out_a_send_that_gets_no_answer(self, server, client):
        server.answer(Answer(body=MEMORY, delay=0.5))
        error = raised(lambda: client(timeout=0.05, max_retries=0).memories.get(MEMORY_ID))
        assert isinstance(error, MetaphorConnectionError)
        assert error.timed_out

    def test_times_out_an_answer_that_comes_too_slowly(self, server, client):
        # Each byte comes well within the timeout, but the whole answer does not.
        server.answer(Answer(body=MEMORY, drip=0.02))
        started = time.monotonic()
        error = raised(lambda: client(timeout=0.3, max_retries=0).memories.get(MEMORY_ID))
        assert isinstance(error, MetaphorConnectionError)
        assert error.timed_out
        assert error.__context__ is None
        assert time.monotonic() - started < 1.5

    def test_waits_for_a_written_memory_no_longer_than_asked_when_answers_drip(
        self, server, client
    ):
        server.answer(Answer(body=MEMORY, drip=0.02))
        started = time.monotonic()
        made = Metaphor(api_key=KEY, base_url=server.url, max_retries=0)
        error = raised(lambda: made.memories.wait_until_written(MEMORY_ID, timeout=0.3))
        assert isinstance(error, MetaphorConnectionError)
        assert error.timed_out
        assert time.monotonic() - started < 1.5


class TestReadingAnswers:
    @pytest.mark.parametrize("charset", ["rot13", "hex", "zlib", "base64"])
    def test_reads_every_answer_as_utf8_whatever_charset_it_names(self, server, client, charset):
        server.answer(
            Answer(raw="{}", headers={"content-type": f"application/json; charset={charset}"})
        )
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorResponseError)

    def test_reads_an_answer_it_cannot_decode_as_not_the_contract(self, server, client):
        server.answer(Answer(raw="not gzip", headers={"content-encoding": "gzip"}))
        error = raised(lambda: client().health())
        assert isinstance(error, MetaphorResponseError)
        assert error.status == 200
        assert error.__context__ is None and error.__cause__ is None

    def test_reads_a_refusal_it_cannot_decode_by_its_status(self, server, client, waits):
        gzip = {"content-encoding": "gzip"}
        server.answer(
            Answer(status=503, raw="not gzip", headers=gzip),
            Answer(status=400, raw="not gzip", headers=gzip),
        )
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code) == (400, "unknown")
        assert len(server.seen) == 2

    @pytest.mark.parametrize("status", [200, 400])
    def test_reads_json_nested_too_deep_to_parse_as_not_the_contract(self, server, client, status):
        server.answer(Answer(status=status, raw="[" * 100_000 + "]" * 100_000))
        error = raised(lambda: client().recall("Anything?"))
        if status == 200:
            assert isinstance(error, MetaphorResponseError)
        else:
            assert isinstance(error, MetaphorApiError)
            assert error.code == "unknown"
        assert error.__context__ is None

    def test_reads_a_code_it_does_not_know_by_its_status(self, server, client):
        server.answer(Answer(status=409, body=refusal("some-new-code", "Something new")))
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code, str(error)) == (409, "some-new-code", "Something new")

    def test_reads_a_refusal_that_is_not_the_apis_own_shape(self, server, client):
        server.answer(Answer(status=403, raw="<html>Forbidden</html>"))
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorApiError)
        assert (error.status, error.code) == (403, "unknown")

    @pytest.mark.parametrize("raw", ['{"items": "not a list"}', "not json", ""])
    def test_refuses_an_answer_that_is_not_the_shape_the_contract_gives(self, server, client, raw):
        server.answer(Answer(raw=raw))
        error = raised(lambda: client().recall("Anything?"))
        assert isinstance(error, MetaphorResponseError)
        assert error.status == 200
        # Nothing of the answer is kept, so it cannot reach a log.
        assert error.__cause__ is None and error.__context__ is None

    def test_keeps_a_field_the_contract_does_not_name_yet_out_of_the_way(self, server, client):
        server.answer(Answer(status=202, body={"id": MEMORY_ID, "status": "accepted", "extra": 1}))
        written = client().remember("x")
        assert written.model_dump() == {"id": MEMORY_ID, "status": "accepted", "held": None}


class TestKeys:
    def test_makes_lists_and_revokes_keys_with_no_acting_user(self, server, client):
        key = {
            "id": "9f2c4e6a8b0d1f35",
            "name": "ci",
            "scopes": ["memories:read"],
            "user_id": None,
            "held_to_user": False,
            "created_at": "2027-01-31T09:30:00Z",
            "expires_at": None,
            "revoked_at": None,
            "last_used_at": None,
            "made_by": None,
        }
        server.answer(
            Answer(status=201, body={**key, "key": "mk_new_TESTONLY"}),
            Answer(body={"data": [key]}),
            Answer(status=204),
        )
        made = client().keys.create(
            {"name": "ci", "scopes": ["memories:read"], "expires_at": datetime(2027, 2, 1, tzinfo=UTC)}
        )
        assert made.key == "mk_new_TESTONLY"
        assert [listed.id for listed in client().keys.list().data] == [key["id"]]
        assert client().keys.revoke(key["id"]) is None
        assert [f"{seen.method} {seen.path}" for seen in server.seen] == [
            "POST /v1/keys",
            "GET /v1/keys",
            f"DELETE /v1/keys/{key['id']}",
        ]
        assert server.seen[0].body["expires_at"] == "2027-02-01T00:00:00Z"
        for seen in server.seen:
            assert "metaphor-user" not in seen.headers


class TestAddresses:
    def test_keeps_a_path_the_base_url_holds_and_escapes_each_part(self, server, client):
        server.answer(Answer(status=404, body=refusal("not-found", "No such memory")))
        raised(lambda: client(base_url=f"{server.url}/proxy/").memories.get("a/b?c"))
        assert server.seen[0].path == "/proxy/v1/spaces/personal/memories/a%2Fb%3Fc"

    @pytest.mark.parametrize("bad_id", ["", ".", ".."])
    def test_refuses_an_id_the_address_would_read_as_another_route(self, server, client, bad_id):
        made = client()
        calls = [
            lambda: made.memories.get(bad_id),
            lambda: made.memories.wait_until_written(bad_id),
            lambda: made.memories.versions(bad_id),
            lambda: made.forgets.get(bad_id),
            lambda: made.forgets.undo(bad_id),
            lambda: made.keys.revoke(bad_id),
        ]
        for call in calls:
            assert isinstance(raised(call), ValueError)
        assert server.seen == []

    def test_checks_health_without_sending_the_key(self, server, client):
        server.answer(Answer(body={"status": "ok"}))
        assert client().health().status == "ok"
        assert "authorization" not in server.seen[0].headers

    def test_defaults_to_the_production_api(self):
        assert DEFAULT_BASE_URL == "https://api.metaphorlabs.io"
        Metaphor(api_key=KEY).close()

    @pytest.mark.parametrize(
        "base_url",
        [
            "http://api.example.com",
            "ftp://127.0.0.1",
            "https://user:pass@api.example.com",
            "https://api.example.com/?q=1",
            "https://api.example.com/#top",
            "not a url",
            "https://",
            "http://local\nhost:8787",
            "https://api.example.com\t",
            " https://api.example.com",
            "https://api.exa\x7fmple.com",
        ],
    )
    def test_refuses_the_base_url(self, base_url):
        with pytest.raises(ValueError):
            Metaphor(api_key=KEY, base_url=base_url)

    @pytest.mark.parametrize(
        "base_url", ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"]
    )
    def test_takes_plain_http_on_this_machine(self, base_url):
        Metaphor(api_key=KEY, base_url=base_url).close()

    @pytest.mark.parametrize(
        "options",
        [
            {"max_retries": 11},
            {"max_retries": -1},
            {"max_retries": True},
            {"timeout": 0},
            {"timeout": 601},
            {"space": "Has Caps"},
        ],
    )
    def test_refuses_an_option_it_cannot_use(self, options):
        with pytest.raises((ValueError, TypeError)):
            Metaphor(api_key=KEY, **options)


class TestTheHttpClient:
    def test_sends_through_the_callers_client_and_leaves_it_open(self, server):
        sent: list[httpx.Request] = []
        own = httpx.Client(event_hooks={"request": [sent.append]})
        with Metaphor(api_key=KEY, base_url=server.url, http_client=own) as made:
            server.answer(Answer(body={"status": "ok"}))
            made.health()
        assert len(sent) == 1
        assert not own.is_closed
        own.close()

    def test_closes_its_own_client(self):
        made = Metaphor(api_key=KEY)
        made.close()
        made.close()


class TestTheApiKey:
    def test_is_never_followed_through_a_redirect(self, server, client):
        elsewhere = FakeServer()
        try:
            server.answer(Answer(status=307, headers={"location": f"{elsewhere.url}/v1/keys"}))
            own = httpx.Client(follow_redirects=True)
            made = client(max_retries=0, http_client=own)
            error = raised(made.keys.list)
            assert isinstance(error, MetaphorApiError)
            assert error.status == 307
            assert elsewhere.seen == []
            own.close()
        finally:
            elsewhere.close()

    def test_is_taken_out_of_an_api_message_that_repeats_it(self, server, client):
        server.answer(Answer(status=401, body=refusal("unauthenticated", f"Bad key {KEY} sent")))
        error = raised(lambda: client().recall("Anything?"))
        assert KEY not in shown(error)
        assert str(error) == "Bad key [redacted] sent"

    def test_is_in_no_error_and_not_on_the_client(self, server, client):
        for answer in [
            Answer(status=401, body=refusal("unauthenticated", "A valid API key is required")),
            Answer(status=200, body={"nope": True}),
            Answer(drop=True),
        ]:
            server.answer(answer)
            error = raised(lambda: client(max_retries=0).recall("Anything?"))
            assert KEY not in shown(error)
        made = client()
        assert KEY not in repr(made)
        assert KEY not in repr(vars(made))
        with pytest.raises(TypeError):
            pickle.dumps(made)

    @pytest.mark.parametrize("api_key", ["", "has space", "line\nbreak", "ключ", "x" * 1025])
    def test_is_checked_before_anything_is_sent_and_not_repeated(self, server, api_key):
        error = raised(lambda: Metaphor(api_key=api_key, base_url=server.url))
        assert isinstance(error, ValueError)
        if api_key:
            assert api_key not in str(error)
        assert server.seen == []

    def test_must_be_text(self):
        with pytest.raises(TypeError):
            Metaphor(api_key=None)  # type: ignore[arg-type]

    def test_is_not_in_a_connection_errors_cause_whatever_the_transport_put_there(self, client):
        def echoing(request: httpx.Request) -> httpx.Response:
            inner = OSError(f"connect refused for {request.headers['authorization']}")
            raise httpx.ConnectError(f"failed for {KEY}", request=request) from inner

        own = httpx.Client(transport=httpx.MockTransport(echoing))
        error = raised(lambda: client(http_client=own, max_retries=0).recall("Anything?"))
        assert isinstance(error, MetaphorConnectionError)
        text = shown(error)
        assert KEY not in text
        assert "customer-4821" not in text
        assert "ConnectError: failed for [redacted]" in text
        assert "OSError: connect refused for Bearer [redacted]" in text
        # The transport's own error, which holds the request and its headers, is not kept.
        assert error.__context__ is None
        own.close()

    def test_is_not_kept_from_a_forget_an_answer_names(self, server, client):
        server.answer(
            Answer(
                status=409,
                body=refusal(
                    "forget-undone", "That forget was undone", forget={**FORGET, "state": f"echo {KEY}"}
                ),
            )
        )
        error = raised(lambda: client().forget({"memory_ids": [MEMORY_ID]}))
        assert isinstance(error, MetaphorApiError)
        assert error.code == "forget-undone"
        assert error.forget is None
        assert KEY not in shown(error)

    @pytest.mark.parametrize("key", ['mk_test_"quoted"', "mk_test_back\\slash"])
    def test_is_not_kept_from_a_forget_an_answer_names_when_json_escapes_it(self, server, key):
        server.answer(
            Answer(
                status=409,
                body=refusal("forget-undone", "That forget was undone", forget={**FORGET, "state": key}),
            )
        )
        made = Metaphor(api_key=key, base_url=server.url, max_retries=0)
        error = raised(lambda: made.forget({"memory_ids": [MEMORY_ID]}))
        assert isinstance(error, MetaphorApiError)
        assert error.forget is None
        assert key not in shown(error)

    def test_is_not_on_an_error_the_callers_own_http_client_raises(self, server):
        server.answer(Answer(status=401, body=refusal("unauthorized", "Bad key")))
        own = httpx.Client(event_hooks={"response": [lambda response: response.raise_for_status()]})
        made = Metaphor(api_key=KEY, base_url=server.url, http_client=own)
        error = raised(lambda: made.recall("Anything?"))
        assert isinstance(error, MetaphorConnectionError)
        assert not error.timed_out
        assert error.__context__ is None
        assert KEY not in shown(error)
        # It is the caller's own refusal, not the network's, so it is not sent again.
        assert len(server.seen) == 1
        own.close()

    def test_is_not_on_an_answer_the_transport_cannot_decode(self):
        def answer(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, content=b"not gzip", headers={"content-encoding": "gzip"})

        own = httpx.Client(transport=httpx.MockTransport(answer))
        made = Metaphor(api_key=KEY, base_url="https://api.example.com", http_client=own)
        error = raised(lambda: made.health())
        assert isinstance(error, MetaphorError)
        assert error.__context__ is None
        assert KEY not in shown(error)
        own.close()

    def test_is_not_read_from_the_environment(self, monkeypatch):
        monkeypatch.setenv("METAPHOR_API_KEY", KEY)
        with pytest.raises(TypeError):
            Metaphor()  # type: ignore[call-arg]

    def test_an_acting_user_the_api_would_refuse_is_not_repeated(self, server, client):
        user = "Jane Doe <jane@example.com>"
        error = raised(lambda: client().recall("Anything?", user=user))
        assert isinstance(error, ValueError)
        assert "jane" not in str(error)
        assert server.seen == []

    def test_metaphor_alone_is_not_a_user(self, client):
        assert isinstance(raised(lambda: client(user="metaphor:")), ValueError)


class TestRequestBodies:
    def test_a_body_that_is_not_json_is_refused_without_repeating_it(self, server, client):
        error = raised(lambda: client().recall({"question": "secret words", "budget": object()}))
        assert isinstance(error, (TypeError, ValueError))
        # The traceback quotes this test's own line, so read the error and its causes alone.
        assert "secret words" not in f"{error!s} {error!r} {vars(error)!r} {error.__cause__!r}"
        assert error.__cause__ is None
        assert server.seen == []

    def test_sends_json_as_utf8(self, server, client):
        server.answer(Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}))
        client().remember("Lives in Zürich ☕")
        assert server.seen[0].body["content"] == "Lives in Zürich ☕"
        assert json.dumps(server.seen[0].body)
