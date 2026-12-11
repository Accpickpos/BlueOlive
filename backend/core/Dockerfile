# BlueOlive backend image - one image for web, celery worker and celery beat.
# See docs/SCALING.md for how the pieces fit together.
FROM python:3.12-slim-trixie

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# postgresql-client: pg_dump / pg_restore for backups (v17; dumps any server
#   from 9.2 up - must be >= the server's major version).
# curl: container health checks.
# rclone: copies each backup run off the server (BACKUP_UPLOAD_COMMAND); it's
#   configured entirely from RCLONE_CONFIG_* env vars, see docs/BACKUPS.md.
RUN apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client curl rclone ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .

# Static files are baked into the image; nginx serves them from a volume the
# migrate job refreshes on each deploy.
RUN SECRET_KEY=collectstatic-only DEBUG=False LOG_FORMAT=text \
    python manage.py collectstatic --noinput

RUN useradd --create-home --uid 10001 app \
    && mkdir -p /app/media /app/logs /backups \
    && chown -R app:app /app/media /app/logs /app/staticfiles /backups
USER app

EXPOSE 8000
CMD ["gunicorn", "core.wsgi:application", "-c", "gunicorn.conf.py"]
