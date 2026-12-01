"""Price Ledger summaries, site profiles and evidence.

Default (no cloud account needed): a SQLite file (DPB_DB, default backend/data/dpb.sqlite3) for site
profiles and ledger lines, and a local folder (backend/data/evidence) for evidence screenshots.
Optional, if AWS is ever available: DynamoDB (SITE_TABLE, LEDGER_TABLE) and S3 (EVIDENCE_BUCKET).

Everything stored is anonymised: a random session ID, the site's domain, price lines and findings.
No names, booking IDs, or payment details ever reach the backend.
"""

from __future__ import annotations

import base64
import json
import os
import re
import sqlite3
import statistics
import threading
import time
import uuid
from pathlib import Path
from decimal import Decimal
from typing import Dict, List, Optional

SITE_TABLE = os.environ.get("SITE_TABLE")
LEDGER_TABLE = os.environ.get("LEDGER_TABLE")
EVIDENCE_BUCKET = os.environ.get("EVIDENCE_BUCKET")

DATA_DIR = Path(os.environ.get("DPB_DATA_DIR") or Path(__file__).resolve().parent.parent / "data")
DB_PATH = os.environ.get("DPB_DB") or str(DATA_DIR / "dpb.sqlite3")
EVIDENCE_DIR = DATA_DIR / "evidence"

_lock = threading.Lock()
_conn: Optional[sqlite3.Connection] = None


def backend_name() -> str:
    return "dynamodb" if SITE_TABLE else "sqlite"


_BASE_FARE_RE = re.compile(r"^\s*(base\s+fare|fare|ticket\s*(?:price|fare)?|flight\s+fare|airfare)\s*$", re.I)


def _db() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        if DB_PATH != ":memory:":
            Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
        _conn.execute("CREATE TABLE IF NOT EXISTS site_profiles (site TEXT PRIMARY KEY, data TEXT NOT NULL)")
        _conn.execute(
            "CREATE TABLE IF NOT EXISTS ledger_lines (session TEXT, line TEXT, site TEXT, item TEXT, amount REAL,"
            " step TEXT, how_it_got_there TEXT, outcome TEXT, seen_at INTEGER, PRIMARY KEY (session, line))"
        )
        _conn.execute(
            "CREATE TABLE IF NOT EXISTS lookahead_results ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL, advertised REAL NOT NULL,"
            " total REAL NOT NULL, lines TEXT NOT NULL, seen_at INTEGER NOT NULL)"
        )
        _conn.execute("CREATE INDEX IF NOT EXISTS idx_lookahead_site ON lookahead_results(site)")
        _conn.execute(
            "CREATE TABLE IF NOT EXISTS departures (airport TEXT, day TEXT, flights TEXT NOT NULL,"
            " fetched_at INTEGER NOT NULL, PRIMARY KEY (airport, day))"
        )
        _conn.execute(
            "CREATE TABLE IF NOT EXISTS twin_results (id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL,"
            " flight TEXT NOT NULL, you_total REAL, twins TEXT NOT NULL, seen_at INTEGER NOT NULL)"
        )
        _conn.commit()
    return _conn


def _table(name: str):
    import boto3

    return boto3.resource("dynamodb").Table(name)


def _from_dynamo(value):
    if isinstance(value, list):
        return [_from_dynamo(v) for v in value]
    if isinstance(value, dict):
        return {k: _from_dynamo(v) for k, v in value.items()}
    if isinstance(value, Decimal):
        return int(value) if value == int(value) else float(value)
    return value


def _to_dynamo(value):
    if isinstance(value, list):
        return [_to_dynamo(v) for v in value]
    if isinstance(value, dict):
        return {k: _to_dynamo(v) for k, v in value.items() if v is not None}
    if isinstance(value, float):
        return Decimal(str(value))
    return value


def _num(val: float):
    v = round(float(val), 2)
    return int(v) if v.is_integer() else v


def empty_lookahead() -> dict:
    return {
        "reports": 0,
        "average_over_advertised": 0,
        "average_ratio": None,
        "fees_seen": [],
        "preselected_extras": [],
    }


def empty_profile(site: str) -> dict:
    return {
        "site": site,
        "checkouts": 0,
        "tricks_seen": {},
        "average_extra": 0,
        "late_fees": [],
        "sneaked_extras": [],
        "fairness_score": None,
        "updated": None,
        "lookahead": empty_lookahead(),
    }


def fairness_score(findings: List[dict]) -> int:
    """Out of 100: fewer and cheaper tricks give a higher score (same formula as the extension)."""
    score = 100
    for f in findings:
        if f.get("confidence") == "high":
            score -= 15 if (f.get("cost") or 0) > 0 else 10
        else:
            score -= 4
    return max(5, min(100, round(score)))


def _merge_profile_defaults(site: str, loaded: dict) -> dict:
    profile = empty_profile(site)
    profile.update(loaded)
    la = empty_lookahead()
    if isinstance(loaded.get("lookahead"), dict):
        la.update(loaded["lookahead"])
    profile["lookahead"] = la
    return profile


def get_profile(site: str) -> dict:
    if SITE_TABLE:
        item = _table(SITE_TABLE).get_item(Key={"site": site}).get("Item")
        return _merge_profile_defaults(site, _from_dynamo(item)) if item else empty_profile(site)
    with _lock:
        row = _db().execute("SELECT data FROM site_profiles WHERE site = ?", (site,)).fetchone()
    return _merge_profile_defaults(site, json.loads(row[0])) if row else empty_profile(site)


def _save_profile(profile: dict) -> None:
    if SITE_TABLE:
        _table(SITE_TABLE).put_item(Item=_to_dynamo(profile))
    else:
        with _lock:
            _db().execute("INSERT OR REPLACE INTO site_profiles (site, data) VALUES (?, ?)", (profile["site"], json.dumps(profile)))
            _db().commit()


def apply_summary(summary: dict) -> dict:
    """Fold one finished checkout into the site's profile and return the updated profile."""
    site = summary["site"]
    findings = summary.get("findings") or []
    profile = get_profile(site)
    n = profile["checkouts"]

    tricks = dict(profile.get("tricks_seen") or {})
    for f in findings:
        tricks[f["pattern"]] = tricks.get(f["pattern"], 0) + 1

    extra = sum((f.get("cost") or 0) for f in findings if f.get("confidence") == "high" and f["pattern"] in ("basket_sneaking", "drip_pricing"))
    score = fairness_score(findings)

    late = {fee["label"].lower(): fee for fee in (profile.get("late_fees") or [])}
    for fee in summary.get("late_fees") or []:
        late[fee["label"].lower()] = {"label": fee["label"], "amount": fee["amount"]}

    # Paid extras the site pre-selected, so the extension can warn on the listing page next time.
    sneaked = {fee["label"].lower(): fee for fee in (profile.get("sneaked_extras") or [])}
    for f in findings:
        if f["pattern"] == "basket_sneaking" and f.get("item") and (f.get("cost") or 0) > 0:
            sneaked[f["item"].lower()] = {"label": f["item"], "amount": f["cost"]}

    profile.update({
        "checkouts": n + 1,
        "tricks_seen": tricks,
        "average_extra": round(((profile.get("average_extra") or 0) * n + extra) / (n + 1)),
        "late_fees": list(late.values()),
        "sneaked_extras": list(sneaked.values()),
        "fairness_score": score if profile.get("fairness_score") is None else round((profile["fairness_score"] * n + score) / (n + 1)),
        "updated": int(time.time()),
    })
    _save_profile(profile)
    _save_lines(summary)
    return profile


def _aggregate_lines(bucket: Dict[str, dict], reports: int) -> List[dict]:
    items = []
    for entry in bucket.values():
        items.append({
            "label": entry["label"],
            "typical_amount": _num(statistics.median(entry["amounts"])),
            "count": entry["count"],
            "frequency": round(entry["count"] / reports, 2),
        })
    items.sort(key=lambda x: (-x["count"], x["label"].lower()))
    return items


def apply_lookahead(result: dict) -> dict:
    """Store one look-ahead price check in SQLite and fold stats into the site's profile.

    Lines with a negative amount are discounts: they never count as fees or pre-selected
    extras, and are collected separately as `discounts_seen` (typical_amount is the size
    of the discount, as a positive number)."""
    site = result["site"]
    advertised = float(result["advertised"])
    total = float(result["total"])
    lines = result.get("lines") or []
    now = int(time.time())

    with _lock:
        db = _db()
        db.execute(
            "INSERT INTO lookahead_results (site, advertised, total, lines, seen_at) VALUES (?, ?, ?, ?, ?)",
            (site, advertised, total, json.dumps(lines), now),
        )
        db.commit()
        rows = db.execute(
            "SELECT advertised, total, lines FROM lookahead_results WHERE site = ? ORDER BY id ASC",
            (site,),
        ).fetchall()

    reports = len(rows)
    deltas = []
    ratios = []
    fees_bucket: Dict[str, dict] = {}
    preselected_bucket: Dict[str, dict] = {}
    discounts_bucket: Dict[str, dict] = {}

    for row_adv, row_total, row_lines_json in rows:
        deltas.append(row_total - row_adv)
        if row_adv > 0:
            ratios.append(row_total / row_adv)
        seen_fees = set()
        seen_preselected = set()
        seen_discounts = set()
        for line in json.loads(row_lines_json):
            label = str(line.get("label") or "").strip()
            amount = float(line.get("amount") or 0)
            preselected = bool(line.get("preselected"))
            if not label:
                continue
            key = label.lower()
            if amount < 0:
                entry = discounts_bucket.setdefault(key, {"label": label, "amounts": [], "count": 0})
                entry["label"] = label
                entry["amounts"].append(-amount)
                if key not in seen_discounts:
                    entry["count"] += 1
                    seen_discounts.add(key)
                continue
            if amount == 0:
                continue
            if not preselected and _BASE_FARE_RE.match(label) and abs(amount - row_adv) < 1:
                continue
            target = preselected_bucket if preselected else fees_bucket
            seen_set = seen_preselected if preselected else seen_fees
            entry = target.setdefault(key, {"label": label, "amounts": [], "count": 0})
            entry["label"] = label
            entry["amounts"].append(amount)
            if key not in seen_set:
                entry["count"] += 1
                seen_set.add(key)

    fees_seen = _aggregate_lines(fees_bucket, reports)
    preselected_extras = _aggregate_lines(preselected_bucket, reports)
    discounts_seen = _aggregate_lines(discounts_bucket, reports)

    profile = get_profile(site)
    late = {fee["label"].lower(): fee for fee in (profile.get("late_fees") or [])}
    for fee in fees_seen:
        late[fee["label"].lower()] = {"label": fee["label"], "amount": fee["typical_amount"]}

    sneaked = {fee["label"].lower(): fee for fee in (profile.get("sneaked_extras") or [])}
    for extra in preselected_extras:
        sneaked[extra["label"].lower()] = {"label": extra["label"], "amount": extra["typical_amount"]}

    profile.update({
        "late_fees": list(late.values()),
        "sneaked_extras": list(sneaked.values()),
        "lookahead": {
            "reports": reports,
            "average_over_advertised": _num(sum(deltas) / reports) if reports else 0,
            "average_ratio": round(sum(ratios) / len(ratios), 4) if ratios else None,
            "fees_seen": fees_seen,
            "preselected_extras": preselected_extras,
            "discounts_seen": discounts_seen,
        },
        "updated": now,
    })
    _save_profile(profile)
    return profile


# ---------------------------------------------------------------------------
# Delay data (OpenSky departures, one airport-day per row) and twin-shopper results
# ---------------------------------------------------------------------------


def get_departures(airport: str, day: str):
    """A cached day of departures, or None if not fetched yet."""
    with _lock:
        row = _db().execute("SELECT flights FROM departures WHERE airport = ? AND day = ?", (airport, day)).fetchone()
    return json.loads(row[0]) if row else None


def save_departures(airport: str, day: str, flights: List[dict]) -> None:
    with _lock:
        db = _db()
        db.execute(
            "INSERT OR REPLACE INTO departures (airport, day, flights, fetched_at) VALUES (?, ?, ?, ?)",
            (airport, day, json.dumps(flights), int(time.time())),
        )
        db.commit()


def save_twin_result(site: str, flight: str, you_total, twins: List[dict]) -> None:
    """Prices only: the site, the flight number and each persona's total and lines. No personal data."""
    with _lock:
        db = _db()
        db.execute(
            "INSERT INTO twin_results (site, flight, you_total, twins, seen_at) VALUES (?, ?, ?, ?, ?)",
            (site, flight, you_total, json.dumps(twins), int(time.time())),
        )
        db.commit()


def _save_lines(summary: dict) -> None:
    now = int(time.time())
    lines = [
        {"session": summary["session"], "line": f"{i:03d}", "site": summary["site"], "item": line.get("item"),
         "amount": line.get("amount"), "step": line.get("step"), "how_it_got_there": line.get("origin"),
         "outcome": line.get("outcome"), "seen_at": now}
        for i, line in enumerate(summary.get("lines") or [])
    ]
    if LEDGER_TABLE:
        table = _table(LEDGER_TABLE)
        with table.batch_writer() as batch:
            for line in lines:
                batch.put_item(Item=_to_dynamo(line))
    else:
        cols = ("session", "line", "site", "item", "amount", "step", "how_it_got_there", "outcome", "seen_at")
        with _lock:
            _db().executemany(
                f"INSERT OR REPLACE INTO ledger_lines ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                [tuple(line[c] for c in cols) for line in lines],
            )
            _db().commit()


def save_evidence(session: str, image_base64: str) -> Optional[str]:
    """Store a cropped screenshot and return where to fetch it.

    Locally: a file under data/evidence, served back by GET /evidence/<session>/<file> (a path, which
    the caller turns into a full URL). With EVIDENCE_BUCKET: a private S3 link valid for 7 days."""
    if not EVIDENCE_BUCKET:
        folder = EVIDENCE_DIR / session
        folder.mkdir(parents=True, exist_ok=True)
        name = f"{uuid.uuid4().hex}.png"
        (folder / name).write_bytes(base64.b64decode(image_base64))
        return f"/evidence/{session}/{name}"
    import boto3

    s3 = boto3.client("s3")
    key = f"evidence/{session}/{uuid.uuid4().hex}.png"
    s3.put_object(Bucket=EVIDENCE_BUCKET, Key=key, Body=base64.b64decode(image_base64), ContentType="image/png")
    return s3.generate_presigned_url("get_object", Params={"Bucket": EVIDENCE_BUCKET, "Key": key}, ExpiresIn=7 * 24 * 3600)
