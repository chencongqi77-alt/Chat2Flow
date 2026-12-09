"""The bounded wire envelope shared with the Java task coordinator."""
import os
import re

OPS = ("parse", "survey-map", "evolution", "summary")
PREFIX = "chat2flow.v1."
RESULTS = PREFIX + "results"
DEAD = PREFIX + "dead"
def rabbit_enabled():
    mode = os.getenv("JAVACAM_TASK_TRANSPORT", "local")
    if mode not in ("local", "rabbit"):
        raise ValueError("Unknown task transport")
    return mode == "rabbit"


def validate(command):
    if type(command) is not dict or set(command) != {"schemaVersion", "operation", "taskId", "documentId",
            "documentVersion", "pipelineVersion", "attempt", "status", "stage"}:
        raise ValueError("Invalid fields")
    if (type(command["schemaVersion"]) is not int or command["schemaVersion"] != 1 or
            command["operation"] not in OPS or command["status"] != "queued" or command["stage"] != "queued" or
            type(command["attempt"]) is not int or not 1 <= command["attempt"] <= 2147483647):
        raise ValueError("Invalid task")
    for key, pattern in (("taskId", r"[0-9a-f]{32}"), ("documentId", r"[0-9a-f]{32}"),
                         ("documentVersion", r"[0-9a-f]{64}|catalog:[0-9a-f]{32}"),
                         ("pipelineVersion", r"parse-v1|[0-9a-f]{64}")):
        if not isinstance(command[key], str) or not re.fullmatch(pattern, command[key]):
            raise ValueError("Invalid version or identity")
    if (command["operation"] == "parse") != (command["pipelineVersion"] == "parse-v1"):
        raise ValueError("Invalid pipeline version")
    if command["documentVersion"].startswith("catalog:") and (
            command["operation"] != "parse" or command["documentVersion"] != "catalog:" + command["documentId"]):
        raise ValueError("A parsed document is required")
