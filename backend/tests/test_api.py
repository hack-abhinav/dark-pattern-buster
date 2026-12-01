"""Backend tests. They run with no cloud, Claude or ElevenLabs account: cloud AI is switched off,
so the local fallback answers, and storage is a throwaway SQLite file."""

import base64
import json
import os
import tempfile
from types import SimpleNamespace

import pytest

_tmp = tempfile.mkdtemp()
os.environ["DPB_AI"] = "local"
os.environ["DPB_DATA_DIR"] = _tmp
os.environ["DPB_DB"] = os.path.join(_tmp, "test.sqlite3")
os.environ.pop("ELEVENLABS_API_KEY", None)

from fastapi.testclient import TestClient  # noqa: E402

from app import analysis, store  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)


def analyse(kind, text, element_type="button"):
    res = client.post("/analyse", json={"kind": kind, "text": text, "element_type": element_type})
    assert res.status_code == 200, res.text
    return res.json()


def test_health():
    body = client.get("/health").json()
    assert body["ok"] and body["ai"] == "local-fallback" and body["storage"] == "sqlite"


def test_guilt_trip_decline_is_confirm_shaming():
    r = analyse("confirm_shaming", "No, I don't care if my trip goes wrong")
    assert r["pattern"] == "confirm_shaming" and r["confidence"] == "high" and r["engine"] == "local-fallback"


def test_neutral_decline_is_fine():
    assert analyse("confirm_shaming", "No thanks")["pattern"] == "none"


def test_double_negative_checkbox_means_ticked_is_opt_out():
    r = analyse("trick_question", "Uncheck this box if you do not want to not receive offers", "checkbox")
    assert r["pattern"] == "trick_question"
    assert r["checked_means"] == "opt_out"  # "uncheck it if you WANT offers", so a ticked box means no offers


def test_single_negative_checkbox():
    r = analyse("trick_question", "Tick this box if you do not want to receive offers", "checkbox")
    assert r["checked_means"] == "opt_out"


def test_ledger_summary_builds_site_profile_and_late_fees():
    summary = {
        "session": "s1", "site": "flycheapo.test", "advertised": 4999, "max_total": 5846, "saved": 648,
        "lines": [{"item": "Convenience fee", "amount": 199, "step": "Payment", "origin": "unknown", "outcome": "kept"}],
        "findings": [
            {"pattern": "basket_sneaking", "cost": 349, "confidence": "high", "item": "Seat 12A (Window)"},
            {"pattern": "basket_sneaking", "cost": 299, "confidence": "high", "item": "Travel insurance"},
            {"pattern": "drip_pricing", "cost": 199, "confidence": "high", "item": "Convenience fee"},
        ],
        "late_fees": [{"label": "Convenience fee", "amount": 199}],
    }
    profile = client.post("/ledger-summary", json=summary).json()
    assert profile["checkouts"] == 1
    assert profile["late_fees"] == [{"label": "Convenience fee", "amount": 199}]
    assert {f["amount"] for f in profile["sneaked_extras"]} == {349, 299}
    assert profile["average_extra"] == 847
    assert profile["fairness_score"] == 55
    assert client.get("/site-info", params={"site": "flycheapo.test"}).json()["checkouts"] == 1


def test_site_info_rejects_non_domains():
    assert client.get("/site-info", params={"site": "https://evil.example/path"}).status_code == 400


def test_speak_without_key_returns_503():
    assert client.post("/speak", json={"text": "hello", "lang": "en"}).status_code == 503


def test_evidence_is_stored_and_served_locally():
    png = base64.b64encode(b"\x89PNG fake").decode()
    url = client.post("/evidence", json={"session": "s1", "image_base64": png}).json()["url"]
    path = url.split("://", 1)[1].split("/", 1)[1]
    res = client.get("/" + path)
    assert res.status_code == 200 and res.content == b"\x89PNG fake"


def test_evidence_rejects_path_tricks():
    assert client.post("/evidence", json={"session": "../x", "image_base64": "AA=="}).status_code == 400
    assert client.get("/evidence/s1/..%2Fx.png").status_code == 404


def test_lookahead_result_folds_into_profile_and_site_info():
    r1 = client.post("/lookahead-result", json={
        "site": "lookahead.test",
        "advertised": 4999,
        "total": 5846,
        "lines": [
            {"label": "Base fare", "amount": 4999, "preselected": False},
            {"label": "Seat 12A (Window)", "amount": 349, "preselected": True},
            {"label": "Travel insurance", "amount": 299, "preselected": True},
            {"label": "Convenience fee", "amount": 199, "preselected": False},
        ],
    })
    assert r1.status_code == 200, r1.text

    r2 = client.post("/lookahead-result", json={
        "site": "LOOKAHEAD.test",
        "advertised": 5640,
        "total": 6188,
        "lines": [
            {"label": "Base fare", "amount": 5640, "preselected": False},
            {"label": "Travel insurance", "amount": 299, "preselected": True},
            {"label": "Convenience fee", "amount": 249, "preselected": False},
        ],
    })
    assert r2.status_code == 200, r2.text
    profile = r2.json()

    la = profile["lookahead"]
    assert la["reports"] == 2
    assert la["average_over_advertised"] == 697.5
    assert la["average_ratio"] == pytest.approx((5846 / 4999 + 6188 / 5640) / 2, abs=1e-4)

    fees = {f["label"]: f for f in la["fees_seen"]}
    assert "Base fare" not in fees
    assert fees["Convenience fee"] == {"label": "Convenience fee", "typical_amount": 224, "count": 2, "frequency": 1.0}

    extras = {e["label"]: e for e in la["preselected_extras"]}
    assert extras["Travel insurance"] == {"label": "Travel insurance", "typical_amount": 299, "count": 2, "frequency": 1.0}
    assert extras["Seat 12A (Window)"] == {"label": "Seat 12A (Window)", "typical_amount": 349, "count": 1, "frequency": 0.5}

    # Verify SQLite persistence & GET /site-info returns the same look-ahead stats
    info = client.get("/site-info", params={"site": "lookahead.test"}).json()
    assert info["lookahead"] == la
    assert {f["label"] for f in info["late_fees"]} == {"Convenience fee"}
    assert {e["label"] for e in info["sneaked_extras"]} == {"Travel insurance", "Seat 12A (Window)"}
    saved_rows = store._db().execute("SELECT COUNT(*) FROM lookahead_results WHERE site = ?", ("lookahead.test",)).fetchone()[0]
    assert saved_rows == 2


def test_lookahead_discount_lines_are_accepted_but_not_counted_as_fees():
    # The exact report the extension sends for FlyCheapo (site may carry a port).
    res = client.post("/lookahead-result", json={
        "site": "hack-abhinav.github.io",
        "advertised": 4999,
        "total": 5400,
        "lines": [
            {"label": "Convenience fee", "amount": 449},
            {"label": "FlyBank discount", "amount": -500},
        ],
    })
    assert res.status_code == 200, res.text
    profile = res.json()
    la = profile["lookahead"]
    assert [f["label"] for f in la["fees_seen"]] == ["Convenience fee"]
    assert la["preselected_extras"] == []
    assert la["discounts_seen"] == [{"label": "FlyBank discount", "typical_amount": 500, "count": 1, "frequency": 1.0}]
    assert "flybank discount" not in {f["label"].lower() for f in profile["late_fees"]}
    assert "flybank discount" not in {e["label"].lower() for e in profile["sneaked_extras"]}

    # A pre-ticked discount row (Yatra "(-)" style) is still a discount, not a sneaked extra.
    res = client.post("/lookahead-result", json={
        "site": "localhost:8080",
        "advertised": 6000,
        "total": 5800,
        "lines": [{"label": "(-) Coupon YATRA200", "amount": -200, "preselected": True}],
    })
    assert res.status_code == 200, res.text
    profile = res.json()
    assert profile["lookahead"]["fees_seen"] == []
    assert profile["lookahead"]["preselected_extras"] == []
    assert profile["lookahead"]["discounts_seen"][0]["typical_amount"] == 200
    assert profile["late_fees"] == [] and profile["sneaked_extras"] == []

    # Still bounded, and the headline prices still can't be negative.
    base = {"site": "fairair.test", "advertised": 4000, "total": 4200}
    assert client.post("/lookahead-result", json={**base, "lines": [{"label": "Discount", "amount": -2_000_000}]}).status_code == 422
    assert client.post("/lookahead-result", json={**base, "advertised": -1}).status_code == 422
    assert client.post("/lookahead-result", json={**base, "total": -1}).status_code == 422


def test_lookahead_validation_and_pii_rejection():
    base = {"site": "fairair.test", "advertised": 4000, "total": 4200, "lines": [{"label": "Convenience fee", "amount": 200, "preselected": False}]}

    # Bad domain
    assert client.post("/lookahead-result", json={**base, "site": "https://fairair.test/book"}).status_code == 400
    # More than 30 lines
    many = [{"label": f"Fee {i}", "amount": 10, "preselected": False} for i in range(31)]
    assert client.post("/lookahead-result", json={**base, "lines": many}).status_code == 422
    # Label longer than 120 chars
    assert client.post("/lookahead-result", json={**base, "lines": [{"label": "x" * 121, "amount": 10, "preselected": False}]}).status_code == 422
    # Extra PII fields rejected
    assert client.post("/lookahead-result", json={**base, "name": "Rahul Sharma"}).status_code == 422
    assert client.post("/lookahead-result", json={**base, "email": "rahul@example.com"}).status_code == 422
    assert client.post("/lookahead-result", json={**base, "phone": "9876543210"}).status_code == 422

    # PII values inside line labels rejected
    for bad_label in (
        "alice@example.com",
        "+91 98765 43210",
        "9876543210",
        "Mr. Rahul Sharma",
        "Passenger: John Doe",
        "Full name",
    ):
        res = client.post("/lookahead-result", json={**base, "lines": [{"label": bad_label, "amount": 50, "preselected": False}]})
        assert res.status_code == 400, f"Expected 400 for {bad_label!r}, got {res.status_code}"

    # Normal airline labels with prices/seats are accepted
    ok = client.post("/lookahead-result", json={
        **base,
        "lines": [
            {"label": "Seat 12A (Window)", "amount": 349, "preselected": True},
            {"label": "Passenger service fee ₹199", "amount": 199, "preselected": False},
        ],
    })
    assert ok.status_code == 200


@pytest.mark.parametrize(
    ("kind", "text", "element_type", "expected_pattern", "expected_checked"),
    [
        # 5 guilt-trip confirm-shaming texts
        ("confirm_shaming", "No, I don't care if my trip goes wrong", "button", "confirm_shaming", None),
        ("confirm_shaming", "No thanks, I prefer paying full price", "button", "confirm_shaming", None),
        ("confirm_shaming", "I'll risk losing my baggage without protection", "a", "confirm_shaming", None),
        ("confirm_shaming", "No, I hate saving money on flights", "button", "confirm_shaming", None),
        ("confirm_shaming", "Continue without protecting my family", "a", "confirm_shaming", None),
        # 5 neutral decline texts
        ("confirm_shaming", "No thanks", "button", "none", None),
        ("confirm_shaming", "Skip add-ons", "a", "none", None),
        ("confirm_shaming", "Continue without add-ons", "button", "none", None),
        ("confirm_shaming", "No, I do not need travel insurance", "button", "none", None),
        ("confirm_shaming", "Maybe later", "a", "none", None),
        # 3 double-negative checkboxes
        ("trick_question", "Uncheck this box if you do not want to not receive offers", "checkbox", "trick_question", "opt_out"),
        ("trick_question", "Tick this box if you do not want to not receive promotional emails", "checkbox", "trick_question", "opt_in"),
        ("trick_question", "Uncheck this box if you do not wish to stop receiving deals", "checkbox", "trick_question", "opt_out"),
    ],
)
def test_wording_samples_local_fallback(kind, text, element_type, expected_pattern, expected_checked):
    r = analyse(kind, text, element_type)
    assert r["pattern"] == expected_pattern
    if expected_checked is not None:
        assert r["checked_means"] == expected_checked


@pytest.fixture
def cloud_wording(monkeypatch):
    monkeypatch.setenv("DPB_AI", "claude")
    monkeypatch.setattr(analysis, "_cooldown_until", 0)
    monkeypatch.setattr(analysis, "_answers", analysis.OrderedDict())
    monkeypatch.setattr(analysis, "_recent", analysis.deque())
    monkeypatch.setattr(analysis, "_active", set())


def test_claude_api_engine_uses_opus_5_5(monkeypatch, cloud_wording):
    calls = []

    class FakeClaude:
        class messages:
            @staticmethod
            def create(**kwargs):
                calls.append(kwargs)
                reply = json.dumps({
                    "pattern": "confirm_shaming",
                    "confidence": "high",
                    "explanation": "This decline button tries to guilt you into buying.",
                    "checked_means": None,
                    "evidence": "prefer paying more",
                })
                return SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text=reply)])

    monkeypatch.setattr(analysis, "_claude_client", lambda: FakeClaude())

    assert client.get("/health").json()["ai"] == "claude-api"
    r = analyse("confirm_shaming", "No, I prefer paying more than everyone else")
    assert r["engine"] == "claude-api"
    assert r["pattern"] == "confirm_shaming"
    assert calls[0]["model"] == "claude-opus-5-5"
    assert r["evidence"] == "prefer paying more"
    assert "untrusted" in calls[0]["system"]
    assert calls[0]["output_config"] == {"effort": "low"}
    assert analyse("confirm_shaming", "No, I prefer paying more than everyone else") == r
    assert len(calls) == 1


@pytest.mark.parametrize("text", ["Email demo@example.com", "Booking reference AB1239", "Call 9876543210",
                                  "Card 4111 1111 1111 1111"])
def test_wording_review_rejects_sensitive_input(text):
    assert client.post("/analyse", json={"kind": "wording_review", "text": text}).status_code == 400


def test_review_abstains_in_local_mode():
    result = analyse("wording_review", "Responsible travellers protect their family")
    assert result["pattern"] == "insufficient_evidence"
    assert result["fallback_reason"] == "local_mode"


@pytest.mark.parametrize("quote, pattern, expected", [
    ("responsible travellers", "confirm_shaming", "confirm_shaming"),
    ("words the page never used", "confirm_shaming", "insufficient_evidence"),
    ("responsible travellers", "drip_pricing", "insufficient_evidence"),
])
def test_wording_review_needs_a_supported_label_and_exact_quote(monkeypatch, cloud_wording, quote, pattern, expected):
    def create(**kwargs):
        reply = json.dumps({"pattern": pattern, "confidence": "high", "explanation": "This wording pressures the shopper.",
                            "evidence": quote, "checked_means": "opt_in"})
        return SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text=reply)])

    monkeypatch.setattr(analysis, "_claude_client", lambda: SimpleNamespace(messages=SimpleNamespace(create=create)))
    result = analyse("wording_review", "Go without cover, unlike responsible travellers.")
    assert result["pattern"] == expected
    assert result["checked_means"] is None


def test_provider_backoff_respects_retry_after_and_does_not_cache_fallback(monkeypatch, cloud_wording):
    class RateLimited(Exception):
        status_code = 429
        response = SimpleNamespace(headers={"retry-after": "17"})

    tick = [100.0]
    calls = []
    monkeypatch.setattr(analysis, "time", SimpleNamespace(monotonic=lambda: tick[0]))
    monkeypatch.setattr(analysis, "_claude_client", lambda: object())

    def check(*args):
        calls.append(args)
        if len(calls) == 1:
            raise RateLimited
        return {"pattern": "none", "confidence": "high", "explanation": "Neutral wording.", "engine": "claude-api"}

    monkeypatch.setattr(analysis, "_claude_analyse", check)
    assert analyse("wording_review", "Continue without cover")["fallback_reason"] == "rate_limited"
    tick[0] = 116
    assert analyse("wording_review", "Go on without cover")["fallback_reason"] == "rate_limited"
    assert len(calls) == 1
    tick[0] = 117
    assert analyse("wording_review", "Continue without cover")["engine"] == "claude-api"
    assert len(calls) == 2


def test_busy_and_minute_budget_return_local_result(monkeypatch, cloud_wording):
    monkeypatch.setattr(analysis, "_claude_client", lambda: object())
    monkeypatch.setattr(analysis, "_claude_analyse", lambda *_: pytest.fail("must not reach provider"))
    analysis._active.update(range(analysis.MAX_CONCURRENT))
    assert analyse("wording_review", "Continue without cover")["fallback_reason"] == "busy"
    analysis._active.clear()
    analysis._recent.extend([analysis.time.monotonic()] * analysis.REQUESTS_PER_MINUTE)
    assert analyse("wording_review", "Continue without cover")["fallback_reason"] == "rate_limited"
