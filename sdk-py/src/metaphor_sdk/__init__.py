"""The Python SDK for the Metaphor API: remember, recall and forget, typed by the API's contract."""

from importlib.metadata import version as _version

from ._client import DEFAULT_BASE_URL, Forgets, Keys, Memories, Metaphor
from ._errors import (
    MetaphorApiError,
    MetaphorConnectionError,
    MetaphorError,
    MetaphorResponseError,
)
from ._models import (
    ApiKey,
    ApiKeyList,
    CreateApiKey,
    ErrorCode,
    Forget,
    ForgetRequest,
    Health,
    Memory,
    MemoryList,
    NewApiKey,
    Recall,
    RecallItem,
    RecallRequest,
    Scope,
    Source,
    WriteMemory,
    WrittenMemory,
)

__version__ = _version("metaphor-sdk")

__all__ = [
    "DEFAULT_BASE_URL",
    "ApiKey",
    "ApiKeyList",
    "CreateApiKey",
    "ErrorCode",
    "Forget",
    "ForgetRequest",
    "Forgets",
    "Health",
    "Keys",
    "Memories",
    "Memory",
    "MemoryList",
    "Metaphor",
    "MetaphorApiError",
    "MetaphorConnectionError",
    "MetaphorError",
    "MetaphorResponseError",
    "NewApiKey",
    "Recall",
    "RecallItem",
    "RecallRequest",
    "Scope",
    "Source",
    "WriteMemory",
    "WrittenMemory",
    "__version__",
]
