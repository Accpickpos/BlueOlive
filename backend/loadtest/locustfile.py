"""
BlueOlive load test (Locust).

Simulates the traffic real shops generate: cashiers polling the till and
looking up stock all day, back-office staff browsing debtors and running
reports. Read-only, so it is safe to aim at a staging copy of real data.

    pip install -r backend/loadtest/requirements.txt
    LOADTEST_TENANT=acme LOADTEST_USERS="cashier1:pw,cashier2:pw,manager:pw" \
        locust -f backend/loadtest/locustfile.py --host https://staging.example.com

NEVER run this against production.
"""

import itertools
import os
import random
import threading

from locust import HttpUser, between, events, task

API = "/api/v1"
TENANT = os.environ.get("LOADTEST_TENANT", "")
SEARCH_TERMS = os.environ.get(
    "LOADTEST_SEARCH_TERMS", "a,b,c,oil,filter,tyre,bolt,cable,paint,10"
).split(",")


def _credentials():
    raw = os.environ.get("LOADTEST_USERS", "")
    creds = [tuple(pair.split(":", 1)) for pair in raw.split(",") if ":" in pair]
    if not creds:
        raise SystemExit(
            "Set LOADTEST_USERS='user:password,user2:password' (test accounts on "
            "the tenant named by LOADTEST_TENANT)."
        )
    return creds


_creds_cycle = None
_creds_lock = threading.Lock()


def _next_credentials():
    global _creds_cycle
    with _creds_lock:
        if _creds_cycle is None:
            _creds_cycle = itertools.cycle(_credentials())
        return next(_creds_cycle)


@events.init_command_line_parser.add_listener
def _(parser):
    parser.add_argument(
        "--tenant-host-header",
        default="",
        help="Send this Host header (e.g. acme.example.com) when testing by IP",
    )


class BlueOliveUser(HttpUser):
    abstract = True

    def on_start(self):
        host_header = self.environment.parsed_options.tenant_host_header
        if host_header:
            self.client.headers["Host"] = host_header
        # Testing the internal nginx directly (no TLS in front)? Set
        # LOADTEST_ASSUME_HTTPS=1 so Django doesn't 301 every call to https.
        if os.environ.get("LOADTEST_ASSUME_HTTPS") == "1":
            self.client.headers["X-Forwarded-Proto"] = "https"
        self.credentials = _next_credentials()
        self.login()

    def login(self):
        username, password = self.credentials
        payload = {"username": username, "password": password}
        if TENANT:
            payload["tenant_slug"] = TENANT
        self.client.headers.pop("Authorization", None)
        with self.client.post(
            f"{API}/users/auth/login/",
            json=payload,
            name="auth: login",
            catch_response=True,
        ) as resp:
            if resp.status_code == 429:
                resp.failure(
                    "Login throttled (5/minute per IP). Raise THROTTLE_LOGIN_RATE "
                    "on the test stack or lower the spawn rate."
                )
                self.stop()
            elif resp.status_code != 200:
                resp.failure(f"login failed {resp.status_code}: {resp.text[:200]}")
                self.stop()
            # Login returns the JWT only as a Secure httpOnly cookie, which an
            # HTTP client won't send back over plain http (internal test
            # stacks). The API also accepts it as a Bearer header, so use that.
            token = resp.cookies.get("access_token")
            if token:
                self.client.headers["Authorization"] = f"Bearer {token}"

    def get(self, path, name=None, **params):
        with self.client.get(
            f"{API}{path}", params=params or None, name=name or path, catch_response=True
        ) as resp:
            if resp.status_code == 401:
                # Access tokens last 60 minutes; long runs need a fresh one.
                resp.failure("401 - token expired, logging in again")
                self.login()
            elif resp.status_code == 429:
                resp.failure("throttled (429) - see README: rate limits")
            elif resp.status_code >= 400:
                resp.failure(f"{resp.status_code}")


class Cashier(BlueOliveUser):
    """A till: frequent small reads. Most of the real load."""

    weight = 8
    wait_time = between(2, 6)

    @task(6)
    def stock_lookup(self):
        self.get(
            "/stock-control/stock-items/",
            name="stock: search",
            search=random.choice(SEARCH_TERMS),
        )

    @task(4)
    def poll_till_summary(self):
        self.get("/pos/summary/", name="pos: summary (poll)")

    @task(2)
    def recent_cash_sales(self):
        self.get("/pos/cash-sales/", name="pos: cash sales list")

    @task(1)
    def current_shop(self):
        self.get("/tenants/current-shop/", name="tenancy: current shop")


class BackOffice(BlueOliveUser):
    """Manager / bookkeeper: fewer, heavier requests."""

    weight = 2
    wait_time = between(5, 15)

    @task(3)
    def debtors_list(self):
        self.get("/debtors/", name="debtors: list", page=random.randint(1, 3))

    @task(2)
    def laybyes(self):
        self.get("/pos/laybyes/", name="pos: laybyes list")

    @task(2)
    def invoices(self):
        self.get("/pos/invoices/", name="pos: invoices list")

    @task(1)
    def stock_page(self):
        self.get(
            "/stock-control/stock-items/",
            name="stock: list page",
            page=random.randint(1, 5),
        )
