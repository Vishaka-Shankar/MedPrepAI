"""The Ollama provider with httpx.MockTransport: no request ever leaves the machine."""

import json
import logging
from typing import Callable

import httpx
import pytest

from app.llm import (BAD_REPLY, NOT_INSTALLED, TIMED_OUT, UNAVAILABLE, LLMError, LLMNotConfiguredError,
                     MockLLMProvider, OllamaProvider, make_provider)
from tests.qa_helpers import qa_settings

URL = "http://localhost:11434"


def ollama_reply(text: str) -> httpx.Response:
    return httpx.Response(200, json={"message": {"role": "assistant", "content": text}, "done": True})


def transport(*responses: Callable[[httpx.Request], httpx.Response]) -> tuple[httpx.MockTransport, list[httpx.Request]]:
    """Each request gets the next handler; the requests are recorded."""
    seen: list[httpx.Request] = []
    queue = list(responses)

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return queue.pop(0)(request)

    return httpx.MockTransport(handle), seen


def timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("timed out", request=request)


def refused(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("connection refused", request=request)


class TestOllama:
    def test_is_the_only_provider_and_uses_the_settings(self) -> None:
        provider = make_provider(qa_settings())
        assert isinstance(provider, OllamaProvider)
        assert provider.url == "http://localhost:11434/api/chat" and provider.model == "medprep-tutor"
        assert provider._client.timeout.read == 45.0 and provider.retries == 0

    def test_sends_the_prompt_and_returns_the_answer(self) -> None:
        mock, seen = transport(lambda r: ollama_reply("  Velocity is ... [2]  "))
        assert OllamaProvider(URL, "medprep-tutor", transport=mock).complete("system rules", "question") == "Velocity is ... [2]"
        body = json.loads(seen[0].content)
        assert str(seen[0].url) == "http://localhost:11434/api/chat"
        assert body["model"] == "medprep-tutor" and body["stream"] is False and body["keep_alive"] == "30m"
        assert body["options"] == {"temperature": 0.2, "num_predict": 500, "num_ctx": 4096}
        assert body["messages"] == [{"role": "system", "content": "system rules"}, {"role": "user", "content": "question"}]

    def test_reasoning_block_is_removed(self) -> None:
        mock, _ = transport(lambda r: ollama_reply("<think>\nThe passage says...\n</think>\n\nEnzymes lower activation energy [1]."))
        assert OllamaProvider(URL, "m", transport=mock).complete("s", "u") == "Enzymes lower activation energy [1]."

    def test_a_timeout_is_not_retried_by_default(self) -> None:
        mock, seen = transport(timeout)
        with pytest.raises(LLMError) as exc:
            OllamaProvider(URL, "m", transport=mock).complete("s", "u")
        assert str(exc.value) == TIMED_OUT and len(seen) == 1  # a second try would double the wait

    def test_retries_when_asked(self) -> None:
        mock, seen = transport(timeout, lambda r: ollama_reply("Answer [1]"))
        assert OllamaProvider(URL, "m", retries=1, transport=mock).complete("s", "u") == "Answer [1]"
        assert len(seen) == 2

    def test_not_running_gives_a_friendly_error_and_a_hint_in_the_log(self, caplog: pytest.LogCaptureFixture) -> None:
        mock, _ = transport(refused)
        with caplog.at_level(logging.WARNING), pytest.raises(LLMError) as exc:
            OllamaProvider(URL, "m", transport=mock).complete("s", "u")
        assert str(exc.value) == UNAVAILABLE and "Is Ollama running?" in caplog.text

    def test_server_error_is_unavailable(self) -> None:
        mock, _ = transport(lambda r: httpx.Response(500, json={"error": "out of memory"}))
        with pytest.raises(LLMError, match="not available right now"):
            OllamaProvider(URL, "m", transport=mock).complete("s", "u")

    def test_missing_model_is_not_configured_with_the_fix_in_the_log(self, caplog: pytest.LogCaptureFixture) -> None:
        mock, seen = transport(lambda r: httpx.Response(404, json={"error": "model 'medprep-tutor' not found"}))
        with pytest.raises(LLMNotConfiguredError) as exc:
            OllamaProvider(URL, "medprep-tutor", transport=mock).complete("s", "u")
        assert str(exc.value) == NOT_INSTALLED and len(seen) == 1
        assert "ollama create medprep-tutor" in caplog.text and "'medprep-tutor'" in caplog.text

    @pytest.mark.parametrize("response", [
        httpx.Response(200, json={"unexpected": True}),
        httpx.Response(200, text="not json"),
        httpx.Response(200, json=["a list"]),
    ])
    def test_unreadable_reply(self, response: httpx.Response) -> None:
        mock, _ = transport(lambda r: response)
        with pytest.raises(LLMError) as exc:
            OllamaProvider(URL, "m", transport=mock).complete("s", "u")
        assert str(exc.value) == BAD_REPLY


def test_mock_records_calls_and_can_fail() -> None:
    mock = MockLLMProvider(reply=lambda user: f"echo {len(user)}")
    assert mock.complete("s", "abc") == "echo 3" and mock.calls == [("s", "abc")]
    with pytest.raises(LLMError):
        MockLLMProvider(error=LLMError("boom")).complete("s", "u")
