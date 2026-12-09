from email.utils import format_datetime
from datetime import UTC, datetime

import pytest

from metaphor_sdk._retry import Next, backoff, next_after, retry_after_of

NOW = datetime(2027, 1, 31, 9, 30, tzinfo=UTC).timestamp()


@pytest.mark.parametrize(
    ("header", "seconds"),
    [
        (None, None),
        ("30", 30),
        (" 7 ", 7),
        ("0", 0),
        ("99999999999999999999", 2**53 - 1),
        ("9007199254740991", 2**53 - 1),
        ("9007199254740992", 2**53 - 1),
        ("0009", 9),
        ("9" * 5000, 2**53 - 1),
        ("Sun, 31 Jan 2027 09:30:05 GMT", 5),
        ("Sun, 31 Jan 2027 09:29:00 GMT", 0),
        ("Fri, 1", None),
        ("Sunday, 31-Jan-27 09:30:05 GMT", None),
        ("Sun, 31 Jan 2027 09:30:05 +0000", None),
        ("-1", None),
        ("1.5", None),
        ("", None),
    ],
)
def test_reads_retry_after(header, seconds):
    assert retry_after_of(header, NOW) == seconds


def test_reads_a_date_by_the_clock_it_is_given():
    at = format_datetime(datetime.fromtimestamp(NOW + 90, UTC), usegmt=True)
    assert retry_after_of(at, NOW) == 90


def test_backs_off_doubling_to_8_seconds_in_the_upper_half_of_each_step():
    assert [backoff(n, lambda: 0.5) for n in range(6)] == [0.375, 0.75, 1.5, 3.0, 6.0, 6.0]
    assert backoff(0, lambda: 0.0) == 0.25
    assert backoff(10, lambda: 0.999) == 7.996


@pytest.mark.parametrize(
    ("status", "retry_after", "idempotent", "next"),
    [
        (503, 30, True, Next("wait", 30)),
        (429, 60, True, Next("wait", 60)),
        (429, 61, True, Next("stop")),
        (429, None, True, Next("stop")),
        (503, None, True, Next("back-off")),
        (500, None, True, Next("back-off")),
        (502, None, True, Next("back-off")),
        (504, None, True, Next("back-off")),
        (400, None, True, Next("stop")),
        (404, None, True, Next("stop")),
        (503, 1, False, Next("stop")),
        (500, None, False, Next("stop")),
    ],
)
def test_decides_what_follows_a_refusal(status, retry_after, idempotent, next):
    assert next_after(status, retry_after, idempotent) == next
