"""Request metrics for the single-process FastAPI demo."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from enum import Enum
from hashlib import blake2s
from itertools import islice
from math import ceil
from pathlib import Path
from secrets import token_bytes, token_hex
from threading import Lock
from time import perf_counter, time

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders
from starlette.requests import HTTPConnection

MINUTE = 60
HISTORY_MINUTES = 15
ACTIVE_MINUTES = 5
RECENT_LIMIT = 30
COOKIE = "dpb_observability"
ASSETS = Path(__file__).with_name("observability_ui")
DEMO_PAGES = {
    "/demo-site/": "Search flights",
    "/demo-site/index.html": "Search flights",
    "/demo-site/seat.html": "Choose a flight",
    "/demo-site/addons.html": "Continue to add-ons",
    "/demo-site/passenger.html": "Continue to passenger details",
    "/demo-site/review.html": "Review payment",
    "/demo-site/done.html": "Complete demo booking",
}
API_ACTIONS = {
    "/analyse": "Analyse a checkout element",
    "/site-info": "Read a site profile",
    "/speak": "Request a voice alert",
    "/ledger-summary": "Save a price ledger",
    "/lookahead-result": "Save a checkout quote",
    "/delays": "Check flight delays",
    "/twins": "Start twin shopper",
    "/twins/{job}": "Read twin shopper progress",
    "/evidence": "Save screenshot evidence",
    "/evidence/{session}/{name}": "Read screenshot evidence",
    "/health": "Check backend health",
}


class DemoAction(str, Enum):
    filter_flights = "filter-flights"
    sort_flights = "sort-flights"
    change_seat = "change-seat"
    change_addons = "change-addons"
    decline_insurance = "decline-insurance"
    change_bank_offer = "change-bank-offer"
    change_marketing = "change-marketing"


@dataclass
class RequestSample:
    received_at: float
    observed_at: float
    device: str
    method: str
    route: str
    action: str
    status: int | None = None
    latency_ms: float | None = None


class RequestMetrics:
    def __init__(self):
        self._requests = deque()
        self._lock = Lock()

    def _prune(self, now):
        while self._requests and self._requests[0].observed_at <= now - HISTORY_MINUTES * MINUTE:
            self._requests.popleft()

    def begin(self, device, method, route, action):
        with self._lock:
            now = perf_counter()
            self._prune(now)
            sample = RequestSample(time(), now, device, method, route, action)
            self._requests.append(sample)
            return sample

    def finish(self, sample, route, action, status, latency_ms):
        with self._lock:
            sample.route = route
            sample.action = action
            sample.status = status
            sample.latency_ms = latency_ms

    def snapshot(self):
        with self._lock:
            now = perf_counter()
            self._prune(now)
            traffic = [0] * HISTORY_MINUTES
            devices = set()
            failed = 0
            latencies = []
            for sample in self._requests:
                age = now - sample.observed_at
                traffic[HISTORY_MINUTES - 1 - int(age // MINUTE)] += 1
                if age < ACTIVE_MINUTES * MINUTE:
                    devices.add(sample.device)
                if age < MINUTE and sample.status is not None:
                    latencies.append(sample.latency_ms)
                    failed += sample.status >= 400
            latencies.sort()
            completed = len(latencies)
            return {
                "as_of": time(),
                "requests_per_minute": traffic[-1],
                "failed_requests": failed,
                "error_rate": round(failed * 100 / completed, 1) if completed else None,
                "average_latency_ms": round(sum(latencies) / completed, 2) if completed else None,
                "p95_latency_ms": round(latencies[ceil(completed * 0.95) - 1], 2) if completed else None,
                "active_devices": len(devices),
                "traffic": traffic,
                "recent": [
                    {
                        "received_at": sample.received_at,
                        "method": sample.method,
                        "route": sample.route,
                        "action": sample.action,
                        "status": sample.status,
                        "latency_ms": round(sample.latency_ms, 2) if sample.latency_ms is not None else None,
                    }
                    for sample in islice(reversed(self._requests), RECENT_LIMIT)
                ],
            }


class ObserveRequests:
    def __init__(self, app, metrics):
        self.app = app
        self.metrics = metrics
        self.device_key = token_bytes(32)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope["path"]
        method = scope["method"]
        if (
            method == "OPTIONS"
            or path in {"/observability", "/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json", "/favicon.ico"}
            or path.startswith(("/observability/", "/demo-site/assets/", "/extension/agent/"))
        ):
            return await self.app(scope, receive, send)

        start = perf_counter()
        connection = HTTPConnection(scope)
        cookie = connection.cookies.get(COOKIE, "")
        new_cookie = None
        if len(cookie) == 32 and all(char in "0123456789abcdef" for char in cookie):
            device = cookie
        elif method in {"GET", "HEAD"} and path in DEMO_PAGES:
            device = new_cookie = token_hex(16)
        else:
            # Estimate the device for API clients that do not share browser cookies.
            host = connection.client.host if connection.client else ""
            client = f"{host}\0{connection.headers.get('user-agent', '')}".encode()
            device = blake2s(client, key=self.device_key, digest_size=16).hexdigest()

        route = path if path in DEMO_PAGES or path in API_ACTIONS else ""
        action = DEMO_PAGES.get(route) or API_ACTIONS.get(route, "Application request")
        sample = self.metrics.begin(device, method[:16], route, action)
        status = 500

        async def observe_response(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                if path in DEMO_PAGES:
                    headers = MutableHeaders(scope=message)
                    headers["cache-control"] = "no-store"
                    if new_cookie:
                        cookie_response = Response()
                        cookie_response.set_cookie(
                            COOKIE, new_cookie, httponly=True, secure=connection.url.scheme == "https"
                        )
                        headers.append("set-cookie", cookie_response.headers["set-cookie"])
            await send(message)

        try:
            await self.app(scope, receive, observe_response)
        finally:
            route = route or getattr(scope.get("route"), "path", None) or "(unmatched route)"
            action = scope.get("dpb_demo_action") or API_ACTIONS.get(route) or action
            self.metrics.finish(sample, route, action, status, (perf_counter() - start) * 1000)


def install_observability(app: FastAPI):
    metrics = RequestMetrics()
    app.add_middleware(ObserveRequests, metrics=metrics)

    @app.get("/observability", include_in_schema=False)
    def dashboard():
        return FileResponse(ASSETS / "index.html")

    @app.get("/observability/metrics", include_in_schema=False)
    def current_metrics(request: Request):
        origin = request.headers.get("origin")
        if origin and origin != f"{request.url.scheme}://{request.url.netloc}":
            raise HTTPException(status_code=403)
        return JSONResponse(metrics.snapshot(), headers={"cache-control": "no-store"})

    app.mount("/observability/assets", StaticFiles(directory=ASSETS), name="observability-assets")


def mount_monitored_demo(app: FastAPI):
    repo = Path(__file__).resolve().parents[2]
    demo = repo / "demo-site"
    preview = repo / "extension" / "agent"
    if not demo.is_dir() or not preview.is_dir():
        return

    @app.post("/demo-activity/{action}", status_code=204, include_in_schema=False)
    def demo_activity(action: DemoAction, request: Request):
        label = action.value.replace("-", " ").capitalize()
        request.scope["dpb_demo_action"] = "Change add-ons" if action is DemoAction.change_addons else label
        return Response(status_code=204)

    app.mount("/demo-site", StaticFiles(directory=demo, html=True), name="monitored-demo")
    app.mount("/extension/agent", StaticFiles(directory=preview), name="demo-agent-preview")
