"""Gunicorn settings for production. Tune with env vars, not by editing."""

import multiprocessing
import os

bind = os.environ.get("GUNICORN_BIND", "0.0.0.0:8000")

# Each container runs this many worker processes. Scale out by adding
# containers/servers (WEB_REPLICAS) rather than making one container huge.
workers = int(
    os.environ.get("WEB_CONCURRENCY", min(multiprocessing.cpu_count() * 2 + 1, 5))
)
# Threads let a worker keep serving while another request waits on the DB.
threads = int(os.environ.get("GUNICORN_THREADS", "4"))
worker_class = "gthread"

# Long reports/exports can be slow; anything slower belongs in a Celery task.
timeout = int(os.environ.get("GUNICORN_TIMEOUT", "120"))
graceful_timeout = 30
keepalive = 5

# Recycle workers periodically so slow memory growth can't take a server down.
max_requests = int(os.environ.get("GUNICORN_MAX_REQUESTS", "2000"))
max_requests_jitter = 200

accesslog = "-"
errorlog = "-"
forwarded_allow_ips = os.environ.get("FORWARDED_ALLOW_IPS", "*")
