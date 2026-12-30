# metaphor-sdk

Python SDK for the Metaphor API: remember, recall and forget, typed by the API's contract. It needs Python 3.11 or later.

## Install

```sh
pip install metaphor-sdk
```

## Quick start

```python
import os

from metaphor_sdk import Metaphor

with Metaphor(api_key=os.environ["METAPHOR_API_KEY"]) as metaphor:
    written = metaphor.remember("Prefers small pull requests")
    metaphor.memories.wait_until_written(written.id)

    recalled = metaphor.recall("How do they like code reviews?")
    for item in recalled.items:
        print(item.text)

    forget = metaphor.forget({"memory_ids": [written.id]})
    metaphor.forgets.undo(forget.id)  # until forget.undo_until
```

A key you make in the console acts for you, so the client takes no `user`. Keys for a server that acts for its own users come later.

The SDK never reads the key from the environment itself. Pass it in, from wherever you keep secrets.

## Calls

| Call                                                 | Route                                            |
| ---------------------------------------------------- | ------------------------------------------------ |
| `remember(text or memory)`                           | `POST /v1/spaces/{space}/memories`               |
| `recall(question or request)`                        | `POST /v1/spaces/{space}/recall`                 |
| `forget(request)`                                    | `POST /v1/spaces/{space}/forget`                 |
| `memories.list(after=, limit=, agent=, include=)`    | `GET /v1/spaces/{space}/memories`                |
| `memories.get(id)`                                   | `GET /v1/spaces/{space}/memories/{id}`           |
| `memories.wait_until_written(id)`                    | `memories.get` until the memory is written       |
| `memories.versions(id, after=, limit=)`              | `GET /v1/spaces/{space}/memories/{id}/versions`  |
| `forgets.get(id)`, `forgets.undo(id)`                | `GET …/forgets/{id}`, `POST …/forgets/{id}/undo` |
| `keys.create(key)`, `keys.list()`, `keys.revoke(id)` | `/v1/keys`                                       |
| `health()`                                           | `GET /health`, with no key                       |

A request is a dict or one of the SDK's models, such as `WriteMemory` or `RecallRequest`. An answer is a model, with dates read as `datetime`. A field the API adds later is left out of it, so an older SDK keeps working.

A key made in the console can't call `keys`.

Every space call goes to the client's `space` (`personal` by default) as its `user`. Pass `space=` or `user=` to change either for one call.

`memories.list(include="forgotten")` also lists the memories a forget took that can still be undone, each with `forget_id`, for `forgets.undo`, and `undo_until`. Both are `None` where the user did not make the forget, such as one the business's retention period made. Only the `personal` space serves it: `team` refuses it with `invalid-request`.

## Writes are kept first, then written

`remember` answers once the API holds the memory, before it is written. Until it is, `memories.get` raises with code `not-ready`. `memories.wait_until_written` asks until it is written, for up to 60 seconds by default. Nothing it does runs past that time, retries and waits included. A memory that could not be written in 24 hours, or for 7 days while the business's own provider key failed, raises with `not-saved`: write it again.

## Errors

Every call raises one of these, all subclasses of `MetaphorError`:

- `MetaphorApiError`: the API refused the call. Read `status` and `code`, which is one of the contract's error codes or one added since, so treat a code you don't know by its status. `retry_after` is the wait the API asked for, in seconds. `frees_at` (`open-forgets`), `limit` (`forgets-per-hour`) and `forget` (`forget-undone`) carry what those refusals add.
- `MetaphorConnectionError`: no answer came, or none in time (`timed_out`). A write may have been kept, and sending it again the same way is safe.
- `MetaphorResponseError`: the answer was not the shape the contract gives.

A bad option, such as a key with a space in it, raises `ValueError` or `TypeError` when the client is made. No error holds your API key, and a refused option never repeats the user's ID.

```python
from metaphor_sdk import MetaphorApiError

try:
    metaphor.memories.get(memory_id)
except MetaphorApiError as error:
    if error.code == "not-ready":
        ...
```

## Retries

A call is sent again only where a second send does what the first did:

- A write sends the same source ID each time. Without a `source`, the SDK makes one (`api` and a new UUID) before the first send.
- A forget sends the same idempotency key each time. Pass `idempotency_key=` to set your own.
- `keys.create` is never sent again, since a second send would make a second key.

It waits out a 429 or 503 that names a `Retry-After` of 60 seconds or less, such as a space that is starting. A longer wait is returned as `retry_after` rather than slept on. A 500, a gateway error or a dropped connection gets a short backoff with jitter. `max_retries` (3 by default) caps the sends after the first.

## Options

| Option        | Default                       |                                                                                      |
| ------------- | ----------------------------- | ------------------------------------------------------------------------------------ |
| `api_key`     | required                      | Sent only as `Authorization: Bearer`.                                                |
| `base_url`    | `https://api.metaphorlabs.io` | `https`, or `http` on this machine only.                                             |
| `user`        | none                          | Sent as `metaphor-user`.                                                             |
| `space`       | `personal`                    |                                                                                      |
| `max_retries` | `3`                           | 0 to 10.                                                                             |
| `timeout`     | `60`                          | Seconds for one send, answer included.                                               |
| `http_client` | a new `httpx.Client`          | To add a proxy or headers. It never follows a redirect, and stays open on `close()`. |

The client is synchronous. An async client is not in this release.

## Development

```sh
uv sync
uv run pytest
```

The tests run against a local fake of the API, never a real one.

The models in `src/metaphor_sdk/_models.py` are generated from [`open/contract/openapi.yaml`](../contract/openapi.yaml) by one pinned version of `datamodel-code-generator`, set up in `pyproject.toml`. After the contract changes, make them again:

```sh
uv run datamodel-codegen
```

A test fails while they are out of date.

## License

Apache-2.0
