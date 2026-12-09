# The docs site's Python page (apps/docs/src/content/docs/python.md) runs as written. Each
# ```python block on it is run here against the local fake of the API, so a page that calls
# the SDK in a way it no longer works fails this test rather than a reader.

from __future__ import annotations

import contextlib
import functools
import io
import re
from pathlib import Path

import metaphor_sdk
import pytest
from fake_server import Answer, refusal
from metaphor_sdk import Metaphor

PAGE = Path(__file__).resolve().parents[3] / "apps/docs/src/content/docs/python.md"
KEY = "mk_test_0123456789abcdefTESTONLY"
MEMORY_ID = "4f1c9a7e2b8d06c3a5e9f17b20d4c8e6"
FORGET_ID = "b7e04c2a9d3f18e6c5a0f29d4b81e7c3"
CONTENT = "Maya prefers code review comments as a numbered list."

MEMORY = {
    "id": MEMORY_ID,
    "content": CONTENT,
    "source": {"name": "api", "id": "8d1f6c2e-3b4a-4f5e-9a7b-0c1d2e3f4a5b", "url": None},
    "author": {"user_id": "maya", "agent": None},
    "audience": ["user:maya"],
    "audience_omitted": 0,
    "occurred_at": "2027-01-31T09:30:00Z",
    "received_at": "2027-01-31T09:30:00Z",
    "status": "stored",
    "last_recalled_at": None,
}
RECALLED = {
    "items": [
        {
            "text": CONTENT,
            "heading": None,
            "occurred_at": None,
            "memory_ids": [MEMORY_ID],
            "relevance": 0.91,
        }
    ]
}
FORGET = {
    "id": FORGET_ID,
    "state": "open",
    "undo_until": "2027-03-02T09:30:00Z",
    "erased_at": None,
}


def page() -> str:
    return PAGE.read_text(encoding="utf-8")


def blocks(language: str) -> list[str]:
    return re.findall(rf"^```{language}\n(.*?)^```$", page(), flags=re.DOTALL | re.MULTILINE)


def run(block: str, server, monkeypatch, **names) -> list[str]:
    """Runs one block as a reader would, sent to the fake, and returns what it printed."""
    monkeypatch.setenv("METAPHOR_API_KEY", KEY)
    # The page uses the SDK's own address. Send it to the fake instead.
    monkeypatch.setattr(metaphor_sdk, "Metaphor", functools.partial(Metaphor, base_url=server.url))
    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        exec(compile(block, str(PAGE), "exec"), {"__name__": "__docs__", **names})
    return printed.getvalue().splitlines()


def test_has_the_quick_start_and_the_error_example():
    assert len(blocks("python")) == 2


class TestQuickStart:
    @pytest.fixture
    def printed(self, server, monkeypatch) -> list[str]:
        server.answer(
            Answer(status=202, body={"id": MEMORY_ID, "status": "accepted"}),
            Answer(body=MEMORY),
            Answer(body=RECALLED),
            Answer(status=202, body=FORGET),
        )
        return run(blocks("python")[0], server, monkeypatch)

    def test_remembers_waits_until_written_recalls_and_forgets_in_that_order(
        self, server, printed
    ):
        assert [f"{seen.method} {seen.path}" for seen in server.seen] == [
            "POST /v1/spaces/personal/memories",
            f"GET /v1/spaces/personal/memories/{MEMORY_ID}",
            "POST /v1/spaces/personal/recall",
            "POST /v1/spaces/personal/forget",
        ]
        assert server.seen[0].body["content"] == CONTENT
        assert server.seen[-1].body == {"memory_ids": [MEMORY_ID]}

    def test_sends_the_key_from_the_environment(self, server, printed):
        assert {seen.headers["authorization"] for seen in server.seen} == {f"Bearer {KEY}"}

    def test_acts_for_the_key_holder_with_no_user_named(self, server, printed):
        assert not any("metaphor-user" in seen.headers for seen in server.seen)

    def test_prints_the_recalled_line_and_when_the_forget_can_be_undone(self, printed):
        assert printed == [CONTENT, "Forgotten. Undo until 2027-03-02 09:30:00+00:00."]


def test_the_error_example_says_how_long_to_wait(server, monkeypatch):
    # A wait over 60 seconds is returned to the caller rather than slept on.
    server.answer(
        Answer(
            status=429,
            body=refusal("inbox-full", "Too many memories are waiting to be written"),
            headers={"Retry-After": "120"},
        )
    )
    with Metaphor(api_key=KEY, base_url=server.url) as metaphor:
        printed = run(blocks("python")[1], server, monkeypatch, metaphor=metaphor)
    assert [seen.method for seen in server.seen] == ["POST"]
    assert printed == ["Not kept. Try again in 120 seconds."]


def test_names_only_metaphors_own_addresses():
    hosts = set(re.findall(r"https?://([^/\s)>\"'`]+)", page()))
    ours = {host for host in hosts if "metaphor" in host}
    assert ours <= {"api.metaphorlabs.io", "app.metaphorlabs.io", "docs.metaphorlabs.io"}
    assert "metaphoric.io" not in page()


def test_never_holds_a_key():
    assert not re.search(r"\bmk_[A-Za-z0-9_]{8,}", page())
