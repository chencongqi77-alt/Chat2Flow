"""Record provider admission under fixed simulated service time without network access."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from threading import Lock
from time import monotonic, sleep
from unittest.mock import patch

import aliyun


def trial(workers):
    active = maximum = calls = 0
    lock = Lock()
    def response(*args, **kwargs):
        nonlocal active, maximum, calls
        with lock:
            active += 1
            maximum = max(maximum, active)
            calls += 1
        sleep(.02)
        with lock:
            active -= 1
        return b'{"choices":[{"message":{"content":"ok"}}]}'

    def ask(_):
        start = monotonic()
        result = aliyun.chat_choice("fixture", "system", "sample", max_tokens=5, timeout=1)
        assert result["message"]["content"] == "ok"
        return (monotonic()-start)*1000

    with patch.dict(os.environ, {"ALIYUN_API_KEY":"test"}), patch("aliyun.fetch_bounded",side_effect=response):
        start = monotonic()
        with ThreadPoolExecutor(max_workers=workers) as clients:
            samples = list(clients.map(ask, range(40)))
        elapsed = monotonic()-start
    return dict(clientConcurrency=workers,providerCalls=calls,maxConcurrentProviderCalls=maximum,
                fixedProviderMilliseconds=20,elapsedSeconds=elapsed,latenciesMilliseconds=samples)

print(json.dumps([trial(n) for n in (1,5,10)]))
