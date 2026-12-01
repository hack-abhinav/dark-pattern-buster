"""Delay estimates and the twin shopper. No network and no Chrome: OpenSky and the twin browsers are faked."""

import os
import tempfile
import time
from datetime import date, datetime, timedelta

_tmp = tempfile.mkdtemp()
os.environ["DPB_AI"] = "local"
os.environ.setdefault("DPB_DATA_DIR", _tmp)
os.environ.setdefault("DPB_DB", os.path.join(_tmp, "test.sqlite3"))

from fastapi.testclient import TestClient  # noqa: E402

from app import delays, twins  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)


# ---------------------------------------------------------------------------
# Delays
# ---------------------------------------------------------------------------


def test_flycheapo_flights_get_labelled_demo_data():
    r = client.post("/delays", json={"flights": [{"id": "FC 214", "flightNo": "FC 214", "departTime": "06:10"}]})
    assert r.status_code == 200, r.text
    d = r.json()["flights"]["FC 214"]
    assert d["source"] == "demo" and d["samples"] == 7 and "Demo data" in d["label"]
    # 38, 52, 0, 61, 44, 27, 70 minutes late: average 42, on time (within 15 min) on 1 of 7 days
    assert d["avg_delay_min"] == 42 and d["on_time_pct"] == 14
    assert len(d["history"]) == 7 and d["history"][0]["delay_min"] == 38


def test_real_flight_without_opensky_login_says_so_and_never_guesses(monkeypatch):
    monkeypatch.delenv("OPENSKY_CLIENT_ID", raising=False)
    d = delays.lookup("6E-2134", "06:10", "DEL")
    assert d["source"] == "none" and d["reason"] == "needs_login" and "avg_delay_min" not in d


def test_unknown_airline_or_airport_says_so():
    assert delays.lookup("ZZ 1", "10:00", "DEL")["reason"] == "unknown_airline"
    assert delays.lookup("6E 1", "10:00", "")["reason"] == "no_airport"
    assert delays.lookup("not a flight")["reason"] == "bad_flight"


def _fake_opensky(monkeypatch, today, late_by, callsign="IGO2134", to="VABB", extra=None):
    """late_by: days back → minutes after the 06:10 IST schedule it was first seen (None: not seen).
    extra(day, scheduled) → more departures that day."""
    monkeypatch.setenv("OPENSKY_CLIENT_ID", "id")
    monkeypatch.setenv("OPENSKY_CLIENT_SECRET", "secret")
    flights = []
    for back, minutes in late_by.items():
        day = today - timedelta(days=back)
        sched = datetime(day.year, day.month, day.day, 6, 10, tzinfo=delays.IST).timestamp()
        flights.append({"callsign": "AIC101  ", "firstSeen": int(sched), "estArrivalAirport": "VOBL"})  # another flight
        if minutes is not None:
            flights.append({"callsign": callsign + " ", "firstSeen": int(sched + minutes * 60), "estArrivalAirport": to})
        flights.extend(extra(day, sched) if extra else [])
    calls = []

    def fake_fetch(airport, begin, end):
        calls.append((airport, begin, end))
        assert end - begin == 86400 and begin % 86400 == 0  # whole UTC days, as OpenSky bills them
        return [f for f in flights if begin <= f["firstSeen"] < end]

    monkeypatch.setattr(delays, "_fetch_departures", fake_fetch)
    return calls


def test_opensky_history_of_the_exact_flight(monkeypatch):
    today = date(2026, 11, 20)
    calls = _fake_opensky(monkeypatch, today, {1: 40, 2: 15, 3: 70, 4: 15, 5: None, 6: 35, 7: 15})
    d = delays.lookup("6E-2134", "06:10", "DEL", today=today)
    assert d["source"] == "opensky" and d["samples"] == 6 and d["days"] == 7
    # take-off minus the 15-minute taxi allowance: 25, 0, 55, 0, 20, 0 → average 17, 3 of 6 within 15 min
    assert d["avg_delay_min"] == 17 and d["on_time_pct"] == 50
    assert d["history"][0] == {"date": "2026-11-19", "delay_min": 25}
    assert d["history"][4] == {"date": "2026-11-15", "delay_min": None}
    assert "IGO2134" in d["label"] and all(a == "VIDP" for a, _, _ in calls)
    # A second lookup is served from the SQLite cache: no new calls.
    n = len(calls)
    delays.lookup("6E-2134", "06:10", "DEL", today=today)
    assert len(calls) == n


def test_coded_callsign_is_matched_by_route_and_time(monkeypatch):
    # Air India transmits AIC3CY for AI 2993 every day, not AIC2993. Decoys: another Air India flight to
    # Mumbai that leaves 2 h later on only two days, and one to Bengaluru right on time.
    today = date(2026, 9, 10)

    def decoys(day, sched):
        out = [{"callsign": "AIC9ZZ", "firstSeen": int(sched + 600), "estArrivalAirport": "VOBL"},
               # AI 555 to Mumbai, transmitting its own number, every day just after our schedule: never ours.
               {"callsign": "AIC555", "firstSeen": int(sched + 300), "estArrivalAirport": "VABB"}]
        if day.day % 3 == 0:
            out.append({"callsign": "AIC7QP", "firstSeen": int(sched + 7200), "estArrivalAirport": "VABB"})
        return out

    _fake_opensky(monkeypatch, today, {1: 25, 2: 30, 3: 95, 4: None, 5: 20, 6: 40, 7: 25},
                  callsign="AIC3CY", extra=decoys)
    d = delays.lookup("AI-2993", "06:10", "DEL", today=today, destination="BOM")
    assert d["source"] == "opensky" and d["callsign"] == "AIC3CY" and d["samples"] == 6
    assert "coded callsign" in d["label"] and "DEL→BOM" in d["label"]
    assert [h["delay_min"] for h in d["history"]] == [10, 15, 80, None, 5, 25, 10]
    # Without the destination a coded callsign can't be matched safely: say so instead of guessing.
    nd = delays.lookup("AI-2993", "06:10", "DEL", today=today)
    assert nd["source"] == "none" and "no destination" in nd["label"]


def test_old_cache_rows_without_destination_are_fetched_again(monkeypatch):
    today = date(2026, 8, 5)
    calls = _fake_opensky(monkeypatch, today, {b: 20 for b in range(1, 8)})
    from app import store
    old_day = datetime.fromtimestamp(datetime(2026, 8, 4, 6, 10, tzinfo=delays.IST).timestamp(), delays.timezone.utc).date().isoformat()
    store.save_departures("VIDP", old_day, [{"callsign": "IGO1", "firstSeen": 1}])  # the format before "to"
    delays.lookup("6E-2134", "06:10", "DEL", today=today)
    assert any(c[1] == int(datetime.fromisoformat(old_day).replace(tzinfo=delays.timezone.utc).timestamp()) for c in calls)


def test_too_little_history_is_not_averaged(monkeypatch):
    today = date(2026, 10, 10)
    _fake_opensky(monkeypatch, today, {1: 30, 2: None, 3: None, 4: 20, 5: None, 6: None, 7: None}, callsign="AKJ1404")
    d = delays.lookup("QP-1404", "06:10", "BOM", today=today)
    assert d["source"] == "none" and d["reason"] == "few_samples" and d["samples"] == 2


def test_delay_request_is_validated():
    assert client.post("/delays", json={"flights": []}).status_code == 422
    assert client.post("/delays", json={"flights": [{"id": "x", "flightNo": "6E1", "name": "A Person"}]}).status_code == 422


# ---------------------------------------------------------------------------
# Twin shopper
# ---------------------------------------------------------------------------

YOU_LINES = [{"label": "Base fare", "amount": 5400}, {"label": "Seat 12A (Window)", "amount": 349, "preselected": True},
             {"label": "Convenience fee", "amount": 199}]


def test_compare_finds_personal_pricing():
    twin_list = [
        {"persona": "new_visitor", "status": "ok", "total": 5547,
         "lines": [{"label": "Base fare", "amount": 4999}, {"label": "Seat 12A (Window)", "amount": 349, "preselected": True},
                   {"label": "Convenience fee", "amount": 199}]},
        {"persona": "phone", "status": "failed", "total": None, "lines": []},
    ]
    out = twins.compare(5948, YOU_LINES, twin_list)
    # The pre-selected seat is left out on both sides: 5,599 for the user against 5,198 for the twin.
    assert out == {"verdict": "more", "gap": 401, "cheapest": "new_visitor", "you_honest": 5599, "compared_at": "payment"}
    assert twin_list[0]["line_diffs"] == [{"label": "Base fare", "you": 5400, "twin": 4999}]
    assert twin_list[1]["diff"] is None


def test_compare_ignores_extras_only_one_side_had_pre_ticked():
    # FlyCheapo in honest mode for the user, while a fresh twin still gets the seat and insurance pre-ticked.
    you = [{"label": "Base fare", "amount": 4999}, {"label": "Convenience fee", "amount": 199}]
    twin = [{"persona": "new_visitor", "status": "ok", "total": 5846,
             "lines": you + [{"label": "Seat 12A (Window)", "amount": 349, "preselected": True},
                             {"label": "Travel insurance", "amount": 299, "preselected": True}]}]
    assert twins.compare(5198, you, twin)["verdict"] == "same"
    assert twin[0]["line_diffs"] == []


def test_compare_same_price_and_no_data():
    same = [{"persona": "new_visitor", "status": "ok", "total": 5948, "lines": YOU_LINES}]
    assert twins.compare(5948, YOU_LINES, same)["verdict"] == "same"
    assert twins.compare(5948, YOU_LINES, [{"persona": "phone", "status": "failed", "total": None, "lines": []}])["verdict"] == "unknown"


def test_yatra_twins_are_compared_at_the_passenger_form():
    # The user reached the gateway; twins (no traveller details) stopped at the passenger form, with that
    # form's fare summary. Both recorded the same step, so that's where they're compared.
    you_cp = {"step": "Passenger form", "total": 10421,
              "lines": [{"label": "Base Fare", "amount": 8900}, {"label": "Fee & Surcharges", "amount": 1521}]}
    twin_list = [
        {"persona": "new_visitor", "status": "needs_user", "total": 10021, "reachedStep": "Passenger form",
         "lines": [{"label": "Base Fare", "amount": 8500}, {"label": "Fee & Surcharges", "amount": 1521}],
         "checkpoint": {"step": "Passenger form", "total": 10021, "lines": []}},
        {"persona": "phone", "status": "failed", "total": None, "lines": [], "reason": "Timed out after 90 s."},
    ]
    out = twins.compare(11378, [{"label": "You Pay", "amount": 11378}], twin_list, you_cp)
    assert out["verdict"] == "more" and out["gap"] == 400 and out["compared_at"] == "Passenger form"
    assert twin_list[0]["compared"] == 10021 and twin_list[0]["you_compared"] == 10421
    assert twin_list[1]["diff"] is None
    # No checkpoint from the user's side: nothing to compare against, so no verdict.
    assert twins.compare(11378, [], [dict(twin_list[0])], None)["verdict"] == "unknown"


def test_only_allowlisted_sites_are_opened():
    assert twins.allowed_url("http://localhost:8080/demo-site/index.html")
    assert twins.allowed_url("https://flight.yatra.com/air-search-ui/dom2/trigger?origin=DEL")
    assert not twins.allowed_url("https://evil.example/")
    assert not twins.allowed_url("file:///etc/passwd")


def _twin_body(**over):
    body = {"site": "localhost:8080", "searchUrl": "http://localhost:8080/demo-site/index.html",
            "flight": {"id": "FC 214", "label": "FC 214 · 06:10", "flightNo": "FC 214", "departTime": "06:10", "advertised": 5400},
            "you": {"total": 6247, "lines": [{"label": "Base fare", "amount": 5400, "preselected": False}]}}
    body.update(over)
    return body


def test_twin_job_runs_and_reports(monkeypatch):
    def fake_runner(persona, site, url, flight):
        total = 5846 if persona["id"] == "new_visitor" else 6096
        return {"persona": persona["id"], "label": persona["label"], "status": "ok", "total": total,
                "lines": [{"label": "Base fare", "amount": total - 847}], "reason": ""}

    real_start = twins.start
    monkeypatch.setattr(twins, "start", lambda *a, **k: real_start(*a, runner=fake_runner))
    r = client.post("/twins", json=_twin_body())
    assert r.status_code == 200, r.text
    job = r.json()["job"]
    for _ in range(50):
        state = client.get(f"/twins/{job}").json()
        if state["status"] == "done":
            break
        time.sleep(0.05)
    assert state["status"] == "done" and state["verdict"] == "more" and state["gap"] == 401
    assert [t["persona"] for t in state["twins"]] == ["new_visitor", "phone"]


def test_twin_request_is_checked():
    assert client.post("/twins", json=_twin_body(searchUrl="https://evil.example/")).status_code == 400
    assert client.post("/twins", json=_twin_body(site="bad site")).status_code == 400
    pii = _twin_body(you={"total": 1, "lines": [{"label": "Passenger: Asha Rao", "amount": 1}]})
    assert client.post("/twins", json=pii).status_code == 400
    assert client.get("/twins/not-a-job").status_code == 404
    assert client.get("/twins/" + "0" * 32).status_code == 404
