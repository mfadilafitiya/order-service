import json
import logging
import os
import sys
import time
import uuid
import re
from datetime import datetime, timezone
from flask import g, has_request_context, request

VALID_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
LEVEL_MAP = {
    "DEBUG": logging.DEBUG,
    "INFO": logging.INFO,
    "WARN": logging.WARNING,
    "WARNING": logging.WARNING,
    "ERROR": logging.ERROR,
}


class JsonFormatter(logging.Formatter):
    def __init__(self, service_name: str):
        super().__init__()
        self.service_name = service_name

    def format(self, record: logging.LogRecord) -> str:
        level = "warn" if record.levelname == "WARNING" else record.levelname.lower()
        entry = {
            "time": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "level": level,
            "service": self.service_name,
            "msg": record.getMessage(),
        }
        if has_request_context() and getattr(g, "request_id", None):
            entry["requestId"] = g.request_id
        fields = getattr(record, "fields", None)
        if isinstance(fields, dict):
            entry.update(fields)
        if record.exc_info and record.exc_info[1]:
            entry["err"] = {
                "name": type(record.exc_info[1]).__name__,
                "message": str(record.exc_info[1]),
            }
        return json.dumps(entry, default=str)


def propagation_headers() -> dict:
    if has_request_context() and getattr(g, "request_id", None):
        return {"X-Request-Id": g.request_id}
    return {}


def install(app, service_name: str = "review-service") -> None:
    level_name = os.getenv("LOG_LEVEL", "info").upper()
    min_level = LEVEL_MAP.get(level_name, logging.INFO)

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter(service_name))

    app.logger.handlers.clear()
    app.logger.addHandler(handler)
    app.logger.setLevel(min_level)
    app.logger.propagate = False

    logging.getLogger("werkzeug").setLevel(logging.WARNING)

    @app.before_request
    def _assign_request_id():
        incoming = request.headers.get("X-Request-Id")
        g.request_id = incoming if incoming and VALID_ID.match(incoming) else str(uuid.uuid4())
        g._start_ns = time.perf_counter_ns()

    @app.after_request
    def _log_request(response):
        req_id = getattr(g, "request_id", None)
        if req_id:
            response.headers["X-Request-Id"] = req_id
        start_ns = getattr(g, "_start_ns", None)
        ms = round((time.perf_counter_ns() - start_ns) / 1e6, 1) if start_ns else 0.0

        fields = {
            "requestId": req_id,
            "method": request.method,
            "path": request.path,
            "status": response.status_code,
            "ms": ms,
        }
        if request.path == "/health":
            app.logger.debug("request", extra={"fields": fields})
        elif response.status_code >= 500:
            app.logger.error("request", extra={"fields": fields})
        elif response.status_code >= 400:
            app.logger.warning("request", extra={"fields": fields})
        else:
            app.logger.info("request", extra={"fields": fields})
        return response
