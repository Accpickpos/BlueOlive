# Load testing

Finds out how many shops one setup can carry before it slows down, and which screens give out first.

**Never point this at production.** Use a staging stack running a copy of real data, because an empty database makes everything look fast.

## 1. Prepare a staging stack

```bash
docker compose -f docker-compose.prod.yml --env-file deploy/.env.staging up -d --build
```

Raise the request limits in `deploy/.env.staging`. Otherwise the test only measures the limiter, not the servers:

```
THROTTLE_LOGIN_RATE=1000/minute
THROTTLE_USER_RATE=100000/hour
```

Create some test users on one tenant (one per simulated till is ideal). Give them roles with access to **POS, Stock Control and Debtors**. Otherwise every request returns `403 PERMISSION_DENIED` and you're only measuring the permission check.

Testing the internal nginx directly over plain HTTP (no TLS in front)? Set `LOADTEST_ASSUME_HTTPS=1`, or Django will redirect every request to https.

## 2. Run

```bash
pip install -r backend/loadtest/requirements.txt

LOADTEST_TENANT=acme \
LOADTEST_USERS="till1:pw,till2:pw,till3:pw,manager:pw" \
locust -f backend/loadtest/locustfile.py --host https://acme.staging.example.com
```

Open http://localhost:8089. A good ramp: 50 users, then 150, then 300, at a spawn rate of 2/s.

For an unattended run that writes a report:

```bash
locust -f backend/loadtest/locustfile.py --host https://acme.staging.example.com \
  --headless -u 200 -r 2 -t 10m --html loadtest-report.html --csv loadtest
```

## 3. What "good" looks like

| Metric | Target |
|---|---|
| p95, stock search and till summary | under 500 ms |
| p95, lists and reports | under 1.5 s |
| Error rate | under 0.1 % |
| DB CPU during the test | under 70 % |

**Reading the results:**

- **Latency climbs while web CPU stays low:** the database is the limit. Check slow queries and connections.
- **Web CPU sits at 100%:** add web replicas (`--scale web=N`) and re-run.

Each simulated cashier is about one busy till. One `Cashier` user at the default wait time is roughly 15 requests a minute.

## Rate limits to know about

These defaults come from `core/settings.py`. They also affect real shops, not just tests.

- **Login: 5 per minute per IP.** A shop with many tills behind one internet connection, all logging in at opening time, can hit this.
- **Signed-in user: 1,000 requests per hour, about 17 per minute.** A till screen that polls for live data, plus normal use, can get close to this on a busy day. Watch the 429 count in the load test report. If real usage gets near the limit, raise `THROTTLE_USER_RATE`.
