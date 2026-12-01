"""How late one exact flight has been on recent days, from free data only. No airline averages.

Sources:
  demo      FlyCheapo's fictional flights (FC ...): fixed demo history, labelled as demo data.
  opensky   OpenSky Network (free account, non-commercial use). For each of the last DAYS days, the
            backend downloads the departures from the flight's departure airport (one request per
            airport per UTC day, cached in SQLite) and finds this exact flight by its radio callsign
            (6E 2134 → IGO2134). Needs OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET from an API
            client on the OpenSky account page: anonymous access gets no history (HTTP 403).
            Many Indian flights transmit a coded callsign (AIC3CY) instead of the flight number; those
            are matched by route and departure time, using the callsign the flight uses every day.

OpenSky has no "search by flight number", and its "first seen" time is close to take-off, not to
pushback from the gate. So delay = take-off time - scheduled departure - TAXI_MINUTES, an estimate. A
flight counts as on time within ON_TIME_MINUTES (15, the standard DGCA uses). Every answer lists the
days it is based on, so the user can see the history behind the average.

Nothing personal is sent to OpenSky: only an airport code and a time window.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from typing import List, Optional

from . import store

IST = timezone(timedelta(hours=5, minutes=30))
DAYS = 7
TAXI_MINUTES = 15
ON_TIME_MINUTES = 15
MIN_SAMPLES = 3

OPENSKY_API = os.environ.get("OPENSKY_API", "https://opensky-network.org/api")
OPENSKY_TOKEN_URL = os.environ.get(
    "OPENSKY_TOKEN_URL",
    "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token",
)

# IATA airline code → ICAO callsign prefix (what the aircraft transmits). India's main carriers.
CALLSIGN = {"6E": "IGO", "AI": "AIC", "IX": "AXB", "QP": "AKJ", "SG": "SEJ", "9I": "LLR", "S5": "SNJ"}

# IATA airport → ICAO, for OpenSky's departure lookups.
AIRPORT = {
    "DEL": "VIDP", "BOM": "VABB", "BLR": "VOBL", "MAA": "VOMM", "CCU": "VECC", "HYD": "VOHS", "GOI": "VOGO",
    "GOX": "VOGA", "COK": "VOCI", "AMD": "VAAH", "PNQ": "VAPO", "JAI": "VIJP", "LKO": "VILK", "TRV": "VOTV",
    "GAU": "VEGT", "PAT": "VEPT", "IXC": "VICG", "SXR": "VISR", "BBI": "VEBS", "NAG": "VANP", "IDR": "VAID",
    "VNS": "VEBN", "IXB": "VEBD", "CCJ": "VOCL", "IXE": "VOML", "VTZ": "VOVZ", "ATQ": "VIAR", "BDQ": "VABO",
}

# FlyCheapo is fictional, so its "history" is fixed demo data: minutes late, yesterday first.
DEMO_HISTORY = {
    "FC214": [38, 52, 0, 61, 44, 27, 70],  # the cheapest flight is usually late
    "FC538": [0, 5, 0, 12, 0, 22, 0],
    "FC902": [16, 0, 9, 25, 0, 14, 31],
}

FLIGHT_RE = re.compile(r"^\s*([A-Z0-9]{2})\s*-?\s*(\d{1,4})\s*$", re.I)
TIME_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def parse_flight(flight_no: str):
    m = FLIGHT_RE.match(flight_no or "")
    return (m.group(1).upper(), str(int(m.group(2)))) if m else (None, None)


def _summary(history: List[dict], source: str, label: str, url: Optional[str] = None) -> dict:
    """history: [{date, delay_min (None = not seen that day)}], newest first."""
    seen = [max(0, h["delay_min"]) for h in history if h["delay_min"] is not None]
    return {
        "source": source,
        "avg_delay_min": round(sum(seen) / len(seen)),
        "on_time_pct": round(100 * sum(1 for d in seen if d <= ON_TIME_MINUTES) / len(seen)),
        "samples": len(seen),
        "days": len(history),
        "history": history,
        "label": label,
        "url": url,
    }


def _none(reason: str, label: str, **extra) -> dict:
    return dict({"source": "none", "reason": reason, "label": label}, **extra)


def _demo(airline: str, number: str, today: date) -> Optional[dict]:
    minutes = DEMO_HISTORY.get(airline + number)
    if not minutes:
        return None
    history = [{"date": (today - timedelta(days=i + 1)).isoformat(), "delay_min": m} for i, m in enumerate(minutes)]
    return _summary(history, "demo", f"Demo data: FlyCheapo is fictional. This flight on the last {len(minutes)} days.")


# ---------------------------------------------------------------------------
# OpenSky
# ---------------------------------------------------------------------------

_token = {"value": None, "expires": 0.0}
_token_lock = threading.Lock()


def opensky_enabled() -> bool:
    return bool(os.environ.get("OPENSKY_CLIENT_ID") and os.environ.get("OPENSKY_CLIENT_SECRET"))


def _opensky_token(refresh: bool = False) -> str:
    with _token_lock:
        if not refresh and _token["value"] and time.time() < _token["expires"] - 60:
            return _token["value"]
        body = urllib.parse.urlencode({
            "grant_type": "client_credentials",
            "client_id": os.environ["OPENSKY_CLIENT_ID"],
            "client_secret": os.environ["OPENSKY_CLIENT_SECRET"],
        }).encode()
        req = urllib.request.Request(OPENSKY_TOKEN_URL, data=body, method="POST",
                                     headers={"Content-Type": "application/x-www-form-urlencoded"})
        with urllib.request.urlopen(req, timeout=15) as res:
            data = json.loads(res.read())
        _token["value"] = data["access_token"]
        _token["expires"] = time.time() + float(data.get("expires_in", 1800))
        return _token["value"]


def _fetch_departures(airport_icao: str, begin: int, end: int) -> List[dict]:
    """Flights that left this airport between begin and end (unix seconds). Raises on HTTP errors."""
    query = urllib.parse.urlencode({"airport": airport_icao, "begin": begin, "end": end})
    for attempt in range(2):
        req = urllib.request.Request(f"{OPENSKY_API}/flights/departure?{query}",
                                     headers={"Authorization": "Bearer " + _opensky_token(refresh=attempt > 0)})
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                return json.loads(res.read() or b"[]") or []
        except urllib.error.HTTPError as e:
            if e.code == 404:  # OpenSky's "no flights in this window"
                return []
            if e.code == 401 and attempt == 0:  # token expired: get a new one and retry once
                continue
            raise
    return []


def departures(airport_icao: str, utc_day: str) -> List[dict]:
    """One UTC day of departures from an airport (OpenSky bills and stores flights by UTC day), cached
    in SQLite: past days never change. Each row: callsign, firstSeen, to (estimated arrival airport)."""
    cached = store.get_departures(airport_icao, utc_day)
    if cached is not None and all("to" in r for r in cached):  # rows cached before "to" was kept: fetch again
        return cached
    begin = int(datetime.strptime(utc_day, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
    rows = _fetch_departures(airport_icao, begin, begin + 86400)
    slim = [{"callsign": (r.get("callsign") or "").strip(), "firstSeen": r.get("firstSeen"),
             "to": r.get("estArrivalAirport")} for r in rows]
    store.save_departures(airport_icao, utc_day, slim)
    return slim


def _days(today: date, hh: int, mm: int, airport: str) -> List[dict]:
    """The last DAYS days: the scheduled departure time and that day's departures from the airport."""
    out = []
    for back in range(1, DAYS + 1):
        day = today - timedelta(days=back)
        scheduled = datetime(day.year, day.month, day.day, hh, mm, tzinfo=IST).timestamp()
        span = (scheduled - 3600, scheduled + 6 * 3600)
        utc_days = sorted({datetime.fromtimestamp(t, timezone.utc).date().isoformat() for t in span})
        out.append({"date": day.isoformat(), "scheduled": scheduled,
                    "flights": [f for d in utc_days for f in departures(airport, d)]})
    return out


def _take_offs(days: List[dict], callsign: str, early: int, late: int) -> List[Optional[float]]:
    """For each day, when this callsign was first seen leaving, within [scheduled - early, scheduled + late]."""
    out = []
    for d in days:
        seen = [f["firstSeen"] for f in d["flights"] if f.get("callsign") == callsign and f.get("firstSeen")
                and d["scheduled"] - early <= f["firstSeen"] <= d["scheduled"] + late]
        out.append(min(seen) if seen else None)
    return out


def _infer_callsign(days: List[dict], prefix: str, dest: Optional[str]) -> Optional[str]:
    """Many Indian flights transmit a coded callsign (AIC3CY, IGO36AJ) instead of the flight number.
    Airlines reuse the same one for the same flight every day, so: among this airline's departures to
    the same destination that took off 0-3 h after the scheduled time, the callsign seen on the most
    days is this flight. Ties go to the one closest to the schedule; fewer than MIN_SAMPLES days: none.
    Only coded callsigns count: IGO6218 is flight 6E 6218 transmitting its own number, never this one."""
    if not dest:
        return None
    coded = re.compile(re.escape(prefix) + r"\d*[A-Z][A-Z0-9]*$")
    votes: dict = {}
    for d in days:
        today_seen = {}
        for f in d["flights"]:
            cs, t = f.get("callsign") or "", f.get("firstSeen")
            if coded.match(cs) and t and f.get("to") == dest and d["scheduled"] <= t <= d["scheduled"] + 3 * 3600:
                today_seen[cs] = min(today_seen.get(cs, t), t)
        for cs, t in today_seen.items():
            v = votes.setdefault(cs, {"days": 0, "offsets": []})
            v["days"] += 1
            v["offsets"].append(t - d["scheduled"])
    if not votes:
        return None
    best = min(votes.items(), key=lambda kv: (-kv[1]["days"], sorted(kv[1]["offsets"])[len(kv[1]["offsets"]) // 2]))
    return best[0] if best[1]["days"] >= MIN_SAMPLES else None


def _opensky(airline: str, number: str, depart_time: str, origin: str, destination: str, today: date) -> dict:
    prefix = CALLSIGN.get(airline)
    airport = AIRPORT.get((origin or "").upper())
    dest = AIRPORT.get((destination or "").upper())
    m = TIME_RE.match(depart_time or "")
    if not prefix:
        return _none("unknown_airline", f"No radio callsign known for airline {airline} yet.")
    if not airport:
        return _none("no_airport", "Couldn't tell which airport this flight leaves from.")
    if not m:
        return _none("no_time", "Couldn't read the scheduled departure time.")
    if not opensky_enabled():
        return _none("needs_login", "This flight's history needs a free OpenSky login on the backend "
                                    "(OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET).")
    days = _days(today, int(m.group(1)), int(m.group(2)), airport)
    flight = f"{airline} {number}"

    # 1. The flight number as callsign (IGO2134), if the airline transmits it.
    callsign = prefix + number
    times = _take_offs(days, callsign, 3600, 6 * 3600)
    how = f"{flight} transmits {callsign}"
    # 2. Otherwise the coded callsign this flight uses every day, matched by route and time.
    if sum(t is not None for t in times) < MIN_SAMPLES:
        coded = _infer_callsign(days, prefix, dest)
        if coded:
            callsign = coded
            times = _take_offs(days, coded, 0, 3 * 3600)
            how = (f"{flight} transmits a coded callsign: {coded}, matched by route "
                   f"{origin.upper()}→{destination.upper()} and departure time")
    history = [{"date": d["date"], "delay_min": round((t - d["scheduled"]) / 60 - TAXI_MINUTES) if t else None}
               for d, t in zip(days, times)]
    found = sum(1 for h in history if h["delay_min"] is not None)
    if found < MIN_SAMPLES:
        why = "" if dest else " (no destination airport, so coded callsigns can't be matched)"
        return _none("few_samples", f"OpenSky saw {flight} leave on only {found} of the last {DAYS} days{why}: "
                                    "not enough to say.", history=history, samples=found)
    result = _summary(history, "opensky",
                      f"{how}. Take-off time vs schedule on {found} of the last {DAYS} days, from OpenSky "
                      f"(estimate, allowing {TAXI_MINUTES} min to taxi).", "https://opensky-network.org")
    result["callsign"] = callsign
    return result


def lookup(flight_no: str, depart_time: str = "", origin: str = "", today: Optional[date] = None,
           destination: str = "") -> dict:
    """This exact flight's recent delays, or {"source": "none", "reason", "label"} saying why not."""
    airline, number = parse_flight(flight_no)
    if not airline:
        return _none("bad_flight", "Not a flight number I can read.")
    today = today or datetime.now(IST).date()
    demo = _demo(airline, number, today)
    if demo:
        return demo
    try:
        return _opensky(airline, number, depart_time, origin, destination, today)
    except urllib.error.HTTPError as e:
        if e.code == 429:
            return _none("quota", "OpenSky's daily allowance is used up. Try again tomorrow.")
        return _none("error", f"OpenSky answered HTTP {e.code}.")
    except Exception as e:  # network or account trouble: say so, never guess
        return _none("error", f"OpenSky unavailable ({type(e).__name__}).")
