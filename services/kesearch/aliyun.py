"""Chat Completions transport for the configured Alibaba Cloud deployment."""
from contextlib import contextmanager
import json
import os
from threading import BoundedSemaphore
from time import monotonic
from urllib.request import Request

from deal_survey.paper_links import fetch_bounded
from worker_metrics import MODEL_TIME
from provider_usage import reserve, user_slot


DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
_MODEL_SLOTS = BoundedSemaphore(max(1, int(os.getenv("MODEL_CONCURRENCY", "4"))))


def model_name(override=None):
    if override and (model := os.getenv(override, "").strip()):
        return model
    return os.getenv("ALIYUN_MODEL", "").strip()


def _api_key(reading_chat):
    # A chat-only credential must not enable background processing of the library.
    if reading_chat and (key := os.getenv("CHAT_ALIYUN_API_KEY", "").strip()):
        return key
    return os.getenv("ALIYUN_API_KEY", "").strip()


def configured(model, *, reading_chat=False):
    return bool(model and _api_key(reading_chat))


def chat_endpoint():
    base = (os.getenv("ALIYUN_BASE_URL", "").strip() or DEFAULT_BASE_URL).rstrip("/")
    return base if base.endswith("/chat/completions") else base + "/chat/completions"


@contextmanager
def model_slot():
    with user_slot(), _MODEL_SLOTS:
        reserve("model", "MODEL_DAILY_CALLS")
        yield


def chat_choice(model, instruction, content, *, max_tokens, timeout, json_object=False, limit=256 * 1024,
                history=(), reading_chat=False):
    key = _api_key(reading_chat)
    if not model or not key:
        raise ValueError("请配置阿里云 API 密钥和模型。")
    payload = {"model": model, "max_tokens": max_tokens, "enable_thinking": False,
               "messages": [{"role": "system", "content": instruction}, *history, {"role": "user", "content": content}]}
    if json_object:
        payload["response_format"] = {"type": "json_object"}
    request = Request(chat_endpoint(), data=json.dumps(payload).encode(),
                      headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    start = monotonic()
    status = "error"
    try:
        with model_slot():
            choice = json.loads(fetch_bounded(request, timeout=timeout, limit=limit))["choices"][0]
        status = "ok"
        return choice
    finally:
        MODEL_TIME.labels(status).observe(monotonic() - start)
