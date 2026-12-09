"""Connect the durable workspace to RabbitMQ and supervise per-operation executors."""
from contextlib import closing
import json
import logging
import os
import sqlite3
import threading
from time import monotonic

import pika
from deal_survey.server import RequestError
from .inbox import Inbox
from .pipelines import DocumentPipelines, StaleInput
from .protocol import OPS, PREFIX, DEAD, RESULTS
from worker_metrics import TASKS, TASK_TIME, WORKSPACE_TASKS

LOG = logging.getLogger(__name__)


class BrokerWorker:
    def __init__(self, store, maps, evolution):
        self.inbox = Inbox(store.root / ".task-inbox.sqlite")
        self.stop = threading.Event()
        self.pipelines = DocumentPipelines(store, maps, evolution, self.stop)
        self.connected = False
        self.wake = {op: threading.Event() for op in OPS}
        self.connection = None
        self.threads = []

    def __enter__(self):
        targets = [(self.transport, ())] + [(self.compute, (op,)) for op in OPS]
        for target, args in targets:
            thread = threading.Thread(target=target, args=args, daemon=True, name="task-" + (args[0] if args else "amqp"))
            thread.start()
            self.threads.append(thread)
        return self

    def __exit__(self, *_):
        self.stop.set()
        for wake in self.wake.values():
            wake.set()
        for thread in self.threads:
            thread.join()

    def transport(self):
        delay = 1
        while not self.stop.is_set():
            connection = None
            try:
                params = pika.ConnectionParameters(os.getenv("RABBITMQ_HOST", "localhost"),
                           int(os.getenv("RABBITMQ_PORT", "5672")),
                           credentials=pika.PlainCredentials(os.environ["RABBITMQ_USER"], os.environ["RABBITMQ_PASSWORD"]),
                           heartbeat=30, socket_timeout=4, blocked_connection_timeout=8, stack_timeout=8)
                connection = pika.BlockingConnection(params)
                channel = connection.channel()
                channel.queue_declare(DEAD, durable=True)
                args = {"x-dead-letter-exchange": "", "x-dead-letter-routing-key": DEAD}
                for queue in (*[PREFIX + op for op in OPS], RESULTS):
                    channel.queue_declare(queue, durable=True, arguments=args)
                channel.confirm_delivery()
                channel.basic_qos(prefetch_count=1)
                delay = 1
                self.connected = True
                self.connection = connection

                def received(ch, delivery, properties, body):
                    try:
                        if len(body) > 4096:
                            raise ValueError("Invalid size")
                        command = json.loads(body)
                        op = command["operation"]
                        if delivery.routing_key != PREFIX + op:
                            raise ValueError("Wrong route")
                        inserted = self.inbox.accept(command)
                    except (KeyError, TypeError, ValueError):
                        ch.basic_reject(delivery.delivery_tag, requeue=False)
                    else:
                        ch.basic_ack(delivery.delivery_tag)
                        TASKS.labels(op, "accepted" if inserted else "duplicate").inc()
                        if inserted and command["attempt"]>1:
                            TASKS.labels(op, "retry").inc()
                        self.wake[op].set()

                for operation in OPS:
                    channel.basic_consume(PREFIX + operation, on_message_callback=received)
                next_metrics = 0
                while not self.stop.is_set():
                    with closing(self.inbox.connect()) as db:
                        if monotonic() >= next_metrics:
                            for op in OPS:
                                counts = dict(db.execute("SELECT state,COUNT(*) FROM work WHERE op=? "
                                    "AND state IN ('queued','running') GROUP BY state", (op,)))
                                for state in ("queued", "running"):
                                    WORKSPACE_TASKS.labels(op, state).set(counts.get(state, 0))
                            next_metrics = monotonic() + 5
                        for seq, body in db.execute("SELECT seq,body FROM events ORDER BY seq LIMIT 16").fetchall():
                            channel.basic_publish("", RESULTS, body, mandatory=True,
                                properties=pika.BasicProperties(delivery_mode=2, content_type="application/json"))
                            with db:
                                db.execute("DELETE FROM events WHERE seq=?", (seq,))
                    connection.process_data_events(time_limit=.5)
            except Exception as error:
                LOG.warning("Task transport unavailable (%s)", type(error).__name__)
            finally:
                self.connected = False
                self.connection = None
                if connection and connection.is_open:
                    try:
                        connection.close()
                    except pika.exceptions.AMQPError:
                        pass
            self.stop.wait(delay)
            delay = min(30, delay * 2)

    def compute(self, operation):
        while not self.stop.is_set():
            self.wake[operation].clear()
            try:
                claimed = self.inbox.claim(operation)
            except sqlite3.OperationalError:
                LOG.error("Cannot claim durable task operation=%s", operation)
                self.stop.wait(5)
                continue
            if not claimed:
                self.wake[operation].wait(5)
                continue
            command, starts = claimed
            TASKS.labels(operation, "resumed" if starts else "running").inc()
            self.wake_transport()
            start = monotonic()
            try:
                if starts >= 3:
                    raise RequestError(422, "任务多次中断，请重新提交")
                result = self.pipelines.execute(command)
            except InterruptedError:
                return  # startup recovers uncompleted claims
            except (StaleInput, FileNotFoundError):
                result = dict(status="failed", stage="failed", errorCode="STALE_INPUT", retryable=False)
            except Exception as error:
                permanent = isinstance(error, RequestError) and error.status < 500
                LOG.warning("Task failed task=%s attempt=%d operation=%s error=%s",
                            command["taskId"], command["attempt"], operation, type(error).__name__)
                result = dict(status="failed", stage="failed",
                              errorCode="INVALID_INPUT" if permanent else "PROCESSING_ERROR", retryable=not permanent)
            while not self.stop.is_set():
                try:
                    self.inbox.finish(command, result)
                    break
                except sqlite3.OperationalError:
                    LOG.error("Cannot persist task result task=%s", command["taskId"])
                    self.stop.wait(5)
            self.wake_transport()
            TASK_TIME.labels(operation, result["status"]).observe(monotonic() - start)

    def wake_transport(self):
        connection = self.connection
        if connection:
            try:
                connection.add_callback_threadsafe(lambda: None)
            except pika.exceptions.ConnectionWrongStateError:
                pass  # persisted events will be published after reconnect
