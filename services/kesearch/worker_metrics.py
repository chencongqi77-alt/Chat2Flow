"""Bounded metric labels, independent management listener on the internal network."""
from contextlib import contextmanager
import os
from time import monotonic
from prometheus_client import Counter, Gauge, Histogram, start_http_server

REQUEST_TIME = Histogram("chat2flow_worker_request_seconds", "Worker HTTP response time", ("route", "status"))
TASK_TIME = Histogram("chat2flow_task_execution_seconds", "Worker computation time", ("operation", "status"),
                      buckets=(.1, 1, 5, 10, 30, 60, 300, 900, 3600))
WORKSPACE_TASKS = Gauge("chat2flow_workspace_tasks", "Current durable computing backlog", ("operation", "status"))
QUEUE_WAIT = Histogram("chat2flow_task_queue_seconds", "Seconds from durable workspace handoff to first execution",
                       ("operation",), buckets=(.01, .1, .5, 1, 5, 15, 60, 300, 3600))
TASKS = Counter("chat2flow_task_events", "Worker task transitions", ("operation", "status"))
MODEL_TIME = Histogram("chat2flow_model_call_seconds", "Provider call duration", ("status",),
                       buckets=(.1, .5, 1, 5, 15, 30, 60, 180, 600))


@contextmanager
def metrics_server():
    port = int(os.environ.get("WORKER_METRICS_PORT", "0"))
    server = start_http_server(port) if port else None
    try:
        yield
    finally:
        if server:
            server[0].shutdown()
            server[0].server_close()
            server[1].join()


async def measure_requests(request, call_next):
    start = monotonic()
    status = "500"
    try:
        response = await call_next(request)
        status = str(response.status_code)
        return response
    finally:
        route = getattr(request.scope.get("route"), "path", "unmatched")
        REQUEST_TIME.labels(route, status).observe(monotonic() - start)
