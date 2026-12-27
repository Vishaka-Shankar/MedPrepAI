"""The language model: Ollama, running on this computer (no hosted AI service).

The model is MedPrep AI's own fine-tuned tutor (OLLAMA_MODEL=medprep-tutor, made by finetune/; see
finetune/README.md), or a stock model such as llama3.2:3b before fine-tuning. It is called over
HTTP with httpx. Errors become LLMError with a sentence a student can read. MockLLMProvider is for
tests only: it can't be chosen in .env.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Callable, Optional, Protocol, Union

import httpx

from app.settings import QASettings

log = logging.getLogger(__name__)

TEMPERATURE = 0.2  # low: stick to the context instead of being creative
MAX_ANSWER_TOKENS = 500
CONTEXT_TOKENS = 4096  # Ollama's window: system rules + 4 passages + the answer fit with room to spare
KEEP_LOADED = "30m"  # keep the model in memory between questions, so only the first one waits for loading

NOT_INSTALLED = ("The AI tutor's model is not installed on this computer yet. "
                 "Please ask the administrator to set it up.")
TIMED_OUT = "The AI tutor took too long to answer. Please try again in a moment."
UNAVAILABLE = "The AI tutor is not available right now. Please try again in a moment."
BAD_REPLY = "The AI tutor sent an answer we could not read. Please try again."


# Some Ollama models (qwen3, deepseek-r1) write their reasoning first, inside <think>...</think>
THINKING = re.compile(r"<think>.*?</think>", re.DOTALL)


def strip_reasoning(text: str) -> str:
    """Only the final answer reaches the student, never the model's thinking."""
    return THINKING.sub("", text).strip()


class LLMError(Exception):
    """str(exc) is a friendly sentence that can be shown to the student."""


class LLMNotConfiguredError(LLMError):
    pass


class LLMProvider(Protocol):
    name: str

    def complete(self, system: str, user: str) -> str: ...


def _post(client: httpx.Client, url: str, body: dict[str, Any], model: str, retries: int) -> dict[str, Any]:
    """POST, and again (up to `retries` times) only for errors that may pass: a timeout, no
    connection or a 5xx. A missing model is not retried. Ollama runs locally, so the default is
    no retry: a second try after a timeout would only make the student wait twice as long."""
    problem = UNAVAILABLE
    for attempt in range(1, retries + 2):
        try:
            response = client.post(url, json=body)
        except httpx.TimeoutException:
            problem = TIMED_OUT
            log.warning("Ollama timed out (attempt %d of %d)", attempt, retries + 1)
            continue
        except httpx.TransportError as exc:
            problem = UNAVAILABLE
            log.warning("Ollama unreachable: %s (attempt %d of %d). Is Ollama running? Start the Ollama app "
                        "or run `ollama serve`.", type(exc).__name__, attempt, retries + 1)
            continue
        if response.status_code >= 500:
            problem = UNAVAILABLE
            log.warning("Ollama answered HTTP %d (attempt %d of %d)", response.status_code, attempt, retries + 1)
            continue
        if response.status_code == 404:
            log.error("Ollama has no model %r. Create it with `ollama create medprep-tutor -f finetune/Modelfile` "
                      "(rag-service/finetune/README.md) or set OLLAMA_MODEL to a model you have pulled.", model)
            raise LLMNotConfiguredError(NOT_INSTALLED)
        if response.status_code != 200:
            log.error("Ollama answered HTTP %d", response.status_code)
            raise LLMError(UNAVAILABLE)
        try:
            data = response.json()
        except ValueError:
            raise LLMError(BAD_REPLY) from None
        if not isinstance(data, dict):
            raise LLMError(BAD_REPLY)
        return data
    raise LLMError(problem)


class OllamaProvider:
    name = "ollama"

    def __init__(self, base_url: str, model: str, timeout: float = 45.0, retries: int = 0,
                 transport: Optional[httpx.BaseTransport] = None) -> None:
        self.url = f"{base_url.rstrip('/')}/api/chat"
        self.model = model
        self.retries = retries
        # transport: tests pass httpx.MockTransport, so no request ever leaves the machine
        self._client = httpx.Client(timeout=timeout, transport=transport)

    def complete(self, system: str, user: str) -> str:
        body = {"model": self.model, "stream": False, "keep_alive": KEEP_LOADED,
                "options": {"temperature": TEMPERATURE, "num_predict": MAX_ANSWER_TOKENS, "num_ctx": CONTEXT_TOKENS},
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
        data = _post(self._client, self.url, body, self.model, self.retries)
        try:
            return strip_reasoning(str(data["message"]["content"]))
        except (KeyError, TypeError):
            raise LLMError(BAD_REPLY) from None


class MockLLMProvider:
    """For tests only. Records every call; replies with a fixed text, a function of the prompt,
    or raises the given error."""

    name = "mock"

    def __init__(self, reply: Union[str, Callable[[str], str]] = "Enzymes speed up reactions [1].",
                 error: Optional[Exception] = None) -> None:
        self.reply = reply
        self.error = error
        self.calls: list[tuple[str, str]] = []

    def complete(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        if self.error is not None:
            raise self.error
        return self.reply(user) if callable(self.reply) else self.reply


def make_provider(qa: QASettings) -> LLMProvider:
    return OllamaProvider(qa.ollama_base_url, qa.ollama_model, timeout=qa.llm_timeout_seconds)
