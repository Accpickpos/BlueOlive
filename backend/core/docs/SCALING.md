# Running on several servers

```
                 ┌──────────── lb (nginx) ────────────┐
   browsers ───► │ least-connections, health-checked  │
                 └──┬──────────┬──────────┬───────────┘
                    ▼          ▼          ▼
                  web 1      web 2      web N      gunicorn, stateless
                    │          │          │
       ┌────────────┴──────────┴──────────┴─────────────┐
       ▼                    ▼                           ▼
   Postgres            Redis                     media volume
 (platform + one DB    cache, rate limits,       (shared by all web
  per tenant)          Celery queue              and worker containers)
       ▲                    ▲
       └──── worker × M ────┘     background jobs, backups
             beat × 1             the scheduler: never more than one
```

## Start it

```bash
cp deploy/.env.prod.example deploy/.env.prod     # fill it in
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod up -d --build
```

Add capacity:

```bash
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod up -d --scale web=6 --scale worker=3
```

nginx picks up new web containers within about 10 seconds. It doesn't need a restart.

## Why this works on several servers

| Concern | How it's handled |
|---|---|
| Logins | JWT in cookies, so any web server can serve any request. No sticky sessions. |
| Cache, rate limits, tenant lookups | Redis (`CACHE_BACKEND=redis`), shared by every server. |
| Background jobs | Celery over Redis. Any worker can take any job. |
| Scheduled jobs (day-end, backups) | One `beat`, using Celery's built-in scheduler and the `CELERY_BEAT_SCHEDULE` in settings. Two beats would run day-end twice. |
| Database migrations | One-shot `migrate` service runs before the new web containers start, never from every container at once. |
| Real client IP for rate limits | `NUM_PROXIES` tells Django how many load balancers sit in front of it. |
| Uploaded files | Shared `media` volume. |

On startup, `python manage.py check` warns about settings that only work on one server. Examples: an in-memory cache (`W001`), an in-memory Celery broker (`W002`), and backups that never leave the server (`W003`).

## Going beyond one host

The compose file runs everything on one machine. That's the right first step, and it can already use all of the machine's CPUs. When one machine isn't enough, move these pieces in order:

1. **Postgres to a managed service** (AWS RDS, DigitalOcean, Azure). You get point-in-time recovery and replicas without running them yourself. Delete the `db` service and set `DB_HOST`. Keep the nightly per-tenant dumps as well: managed snapshots restore the whole server, not one customer.
2. **Redis to a managed service.** Set `REDIS_URL` and `CELERY_BROKER_URL`.
3. **Media to shared storage.** A named volume only exists on one host. Use NFS/EFS mounted at `/app/media`, or move to S3-compatible storage with `django-storages`.
4. **Web and worker containers on as many hosts as you need,** behind your cloud load balancer (or this nginx). Set `NUM_PROXIES=2` if both are in front.
5. **Big tenants to their own database server.** Each tenant has its own `db_host`, so you can move one large customer to dedicated hardware without code changes.

## Known limits to watch

- **Database connections:** tenant DB connections are opened fresh for each request (`CONN_MAX_AGE=0` in `tenancy/utils.py`, so the shop's `search_path` is always correct). That's safe, but every request opens a new Postgres connection. Past a few hundred concurrent requests, put PgBouncer (session mode) in front of Postgres, or raise `max_connections`. The load test (`backend/loadtest/`) shows when you're getting close.
- **Uploaded files in production:** Django only serves `/media/` when `DEBUG=True`, and the load balancer deliberately doesn't expose it (uploads can be private tenant documents). Decide how these files should be served before relying on them in production.
