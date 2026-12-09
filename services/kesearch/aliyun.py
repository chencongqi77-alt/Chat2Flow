"""Chat Completions transport for the configured Alibaba Cloud deployment."""
import json
import os
from threading import BoundedSemaphore
from time import monotonic
from worker_metrics import MODEL_TIME

_MODEL_SLOTS = BoundedSemaphore(max(1, int(os.getenv("MODEL_CONCURRENCY", "4"))))
from urllib.request import Request

from deal_survey.paper_links import fetch_bounded


DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"


def model_name(override=None):
    if override and (model := os.getenv(override, "").strip()):
        return model
    return os.getenv("ALIYUN_MODEL", "").strip()


def configured(model):
    return bool(model and os.getenv("ALIYUN_API_KEY", "").strip())


def chat_endpoint():
    base = (os.getenv("ALIYUN_BASE_URL", "").strip() or DEFAULT_BASE_URL).rstrip("/")
    return base if base.endswith("/chat/completions") else base + "/chat/completions"


def chat_choice(model, instruction, content, *, max_tokens, timeout, json_object=False, limit=256 * 1024, history=()):
    key = os.getenv("ALIYUN_API_KEY", "").strip()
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
        with _MODEL_SLOTS:
            choice = json.loads(fetch_bounded(request, timeout=timeout, limit=limit))["choices"][0]
        status = "ok"
        return choice
    finally:
        MODEL_TIME.labels(status).observe(monotonic() - start)
