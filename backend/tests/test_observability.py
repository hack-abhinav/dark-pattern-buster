import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import observability


@pytest.fixture
def app():
    app = FastAPI()
    observability.install_observability(app)
    observability.mount_monitored_demo(app)

    @app.get("/check/{item}")
    def check(item: str):
        return {"ok": True}

    @app.get("/fail")
    def fail():
        raise RuntimeError("unhandled application error")

    return app


def metrics(client):
    response = client.get("/observability/metrics")
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def test_dashboard_ignores_its_own_requests_and_tracks_application_responses(app):
    client = TestClient(app, raise_server_exceptions=False)
    assert client.get("/observability").status_code == 200
    assert client.get("/observability/assets/dashboard.js").status_code == 200
    assert client.get("/observability/metrics", headers={"origin": "https://example.test"}).status_code == 403
    empty = metrics(client)
    assert empty["requests_per_minute"] == 0
    assert empty["average_latency_ms"] is None
    assert empty["error_rate"] is None
    assert empty["recent"] == []

    assert client.get("/check/private-item?private-query=1").status_code == 200
    assert client.get("/unknown/private-url").status_code == 404
    assert client.get("/fail").status_code == 500
    snapshot = metrics(client)
    assert snapshot["requests_per_minute"] == snapshot["traffic"][-1] == 3
    assert snapshot["failed_requests"] == 2
    assert snapshot["error_rate"] == pytest.approx(66.7)
    assert snapshot["average_latency_ms"] >= 0
    assert snapshot["p95_latency_ms"] >= snapshot["average_latency_ms"]
    assert [(row["status"], row["route"]) for row in snapshot["recent"]] == [
        (500, "/fail"), (404, "(unmatched route)"), (200, "/check/{item}")
    ]


def test_checkout_routes_and_actions_share_a_browser_identity(app):
    first_browser = TestClient(app)
    second_browser = TestClient(app)
    assert first_browser.get("/demo-site/").headers["cache-control"] == "no-store"
    assert first_browser.get("/demo-site/assets/flycheapo.js").status_code == 200
    assert first_browser.get("/demo-site/seat.html").status_code == 200
    assert first_browser.post("/demo-activity/change-seat").status_code == 204
    assert second_browser.get("/demo-site/").status_code == 200
    snapshot = metrics(first_browser)
    assert snapshot["active_devices"] == 2
    assert snapshot["requests_per_minute"] == 4
    assert [(row["action"], row["status"]) for row in snapshot["recent"]] == [
        ("Search flights", 200), ("Change seat", 204), ("Choose a flight", 200), ("Search flights", 200)
    ]


def test_rolling_windows_and_p95(monkeypatch):
    now = 0
    monkeypatch.setattr(observability, "perf_counter", lambda: now)
    tracked = observability.RequestMetrics()
    for latency in range(1, 21):
        sample = tracked.begin("device", "GET", "/check", "Check")
        tracked.finish(sample, "/check", "Check", 200, latency)
    tracked.begin("device", "GET", "/pending", "Check")
    snapshot = tracked.snapshot()
    assert snapshot["requests_per_minute"] == 21
    assert snapshot["active_devices"] == 1
    assert snapshot["average_latency_ms"] == 10.5
    assert snapshot["p95_latency_ms"] == 19
    assert snapshot["recent"][0]["status"] is None
    assert snapshot["error_rate"] == 0

    now = 60
    snapshot = tracked.snapshot()
    assert snapshot["requests_per_minute"] == 0
    assert snapshot["traffic"][-2] == 21
    assert snapshot["active_devices"] == 1
    now = 300
    assert tracked.snapshot()["active_devices"] == 0
    now = 900
    assert sum(tracked.snapshot()["traffic"]) == 0
    assert tracked.snapshot()["recent"] == []
