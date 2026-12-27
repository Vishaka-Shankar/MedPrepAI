"""Q&A settings from the shared root .env (config.py loads it). Kept apart from config.Settings,
which ingestion uses, so adding the Q&A service changes nothing for ingestion."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass

import config  # noqa: F401  (importing it loads the root .env)
from config import ConfigError

log = logging.getLogger(__name__)

LLM_PROVIDER = "ollama"  # the only one: the model runs locally (Groq was removed on 2026-12-02)
# The backend gives up on /answer after 55 s, so one LLM call must finish well before that
LLM_TIMEOUT_MAX = 50.0


@dataclass(frozen=True)
class QASettings:
    # A question is "in the syllabus" only if the best chunk scores at least this (Atlas score 0..1).
    # 0.80 from the retrieval check: in-syllabus best hits scored 0.853-0.902, "cricket" 0.763.
    similarity_threshold: float
    # Keep only chunks within this much of the best score, so weak extras don't reach the LLM
    retrieval_margin: float
    ollama_base_url: str
    ollama_model: str  # medprep-tutor = the fine-tuned model (finetune/README.md)
    backend_origin: str  # the only origin CORS allows (the NestJS backend)
    llm_timeout_seconds: float = 45.0  # local generation on a laptop is slower than a hosted API
    model_min_free_gb: float = 1.0  # free RAM needed before loading the embedding model

    @property
    def llm_provider(self) -> str:
        return LLM_PROVIDER


def _float(name: str, default: float, low: float, high: float) -> float:
    raw = os.getenv(name, "").strip() or str(default)
    try:
        value = float(raw)
    except ValueError as exc:
        raise ConfigError(f"{name} must be a number, got {raw!r}") from exc
    if not low <= value <= high:
        raise ConfigError(f"{name} must be between {low} and {high}, got {value}")
    return value


def load_qa_settings() -> QASettings:
    leftovers = [name for name in ("GROQ_API_KEY", "GROQ_MODEL") if os.getenv(name, "").strip()]
    if os.getenv("LLM_PROVIDER", "").strip().lower() not in ("", LLM_PROVIDER):
        leftovers.insert(0, "LLM_PROVIDER")
    if leftovers:
        # An old .env still has the Groq settings: they are ignored, Ollama is always used
        log.warning("%s in .env %s ignored: MedPrep AI uses only Ollama now. You can delete %s (see .env.example).",
                    ", ".join(leftovers), "is" if len(leftovers) == 1 else "are", "it" if len(leftovers) == 1 else "them")
    port = os.getenv("PORT", "").strip() or "3000"
    return QASettings(
        similarity_threshold=_float("SIMILARITY_THRESHOLD", 0.80, 0.0, 1.0),
        retrieval_margin=_float("RETRIEVAL_MARGIN", 0.05, 0.0, 1.0),
        ollama_base_url=(os.getenv("OLLAMA_BASE_URL", "").strip() or "http://localhost:11434").rstrip("/"),
        ollama_model=os.getenv("OLLAMA_MODEL", "").strip() or "medprep-tutor",
        backend_origin=(os.getenv("BACKEND_ORIGIN", "").strip() or f"http://localhost:{port}").rstrip("/"),
        llm_timeout_seconds=_float("LLM_TIMEOUT_SECONDS", 45.0, 5.0, LLM_TIMEOUT_MAX),
    )
