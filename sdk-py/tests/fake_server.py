# A local HTTP server that stands in for the Metaphor API in the SDK's tests. Each test queues
# the answers it wants, in order, and reads back every request the client sent. It listens on
# 127.0.0.1 alone and holds no real key.

from __future__ import annotations

import json
import socket
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


@dataclass(frozen=True)
class Seen:
    """One request as the server saw it. Header names are lowercase."""

    method: str
    path: str
    headers: dict[str, str]
    body: Any


@dataclass(frozen=True)
class Answer:
    """
    One answer to give. `drop` closes the connection without answering. `delay` holds it.
    `drip` sends the body one byte at a time, that many seconds apart.
    """

    status: int = 200
    body: Any = None
    raw: str | None = None
    headers: dict[str, str] = field(default_factory=dict)
    drop: bool = False
    delay: float = 0.0
    drip: float = 0.0


# The answer to a request when none is queued: a 500 that names the test's own mistake.
UNQUEUED = Answer(
    status=500,
    body={"error": {"code": "internal", "message": "The test queued no answer for this request"}},
)


def refusal(code: str, message: str, **extra: Any) -> dict[str, Any]:
    """An API error body, as every refusal carries it."""
    return {"error": {"code": code, "message": message}, **extra}


class FakeServer:
    def __init__(self) -> None:
        self.seen: list[Seen] = []
        self._queue: list[Answer] = []
        self._lock = threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:
                pass

            def _handle(self) -> None:
                length = int(self.headers.get("content-length") or 0)
                text = self.rfile.read(length).decode("utf-8") if length else ""
                with fake._lock:
                    fake.seen.append(
                        Seen(
                            method=self.command,
                            path=self.path,
                            headers={k.lower(): v for k, v in self.headers.items()},
                            body=json.loads(text) if text else None,
                        )
                    )
                    answer = fake._queue.pop(0) if fake._queue else UNQUEUED
                if answer.delay:
                    time.sleep(answer.delay)
                if answer.drop:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.close_connection = True
                    return
                if answer.raw is not None:
                    payload = answer.raw
                elif answer.body is None:
                    payload = ""
                else:
                    payload = json.dumps(answer.body)
                data = payload.encode("utf-8")
                try:
                    self.send_response(answer.status)
                    if data:
                        self.send_header("content-type", "application/json")
                    for name, value in answer.headers.items():
                        self.send_header(name, value)
                    self.send_header("content-length", str(len(data)))
                    self.end_headers()
                    if answer.drip:
                        for byte in data:
                            time.sleep(answer.drip)
                            self.wfile.write(bytes([byte]))
                            self.wfile.flush()
                    else:
                        self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):
                    # The client gave up first, as a test of its timeout means it to.
                    self.close_connection = True

            do_GET = do_POST = do_DELETE = _handle

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, args=(0.02,), daemon=True)
        self._thread.start()
        host, port = self._server.server_address[:2]
        self.url = f"http://{host}:{port}"

    def answer(self, *answers: Answer) -> None:
        """Queues answers, given in the order requests arrive."""
        with self._lock:
            self._queue.extend(answers)

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
