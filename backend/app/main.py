"""Dark Pattern Buster backend: FastAPI. Runs on a laptop (no cloud account needed) or any host
that runs Python; the AWS Lambda template is kept as an option.

Operations (see docs/03-architecture.md):
  POST /analyse         AI check of one uncertain element (Claude API, Bedrock, or local fallback)
  GET  /site-info       a site's Fairness Score and the fees it usually adds late
  POST /speak           spoken alert (ElevenLabs), MP3
  POST /ledger-summary  anonymised summary of a finished checkout → updated Fairness Score
  POST /evidence        cropped screenshot → link to the stored copy
  POST /delays          how late each listed flight usually is (free sources: demo, OpenSky, DGCA)
  POST /twins           start a twin shopper: fresh browsers check what a new visitor pays
  GET  /twins/{job}     that twin shopper's progress and result

Run locally:  uvicorn app.main:app --port 8000
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path
from typing import List, Literal, Optional


def _load_dotenv(path: Path) -> None:
    """Read KEY=value lines from backend/.env (gitignored) so local keys such as OPENSKY_CLIENT_ID and
    OPENSKY_CLIENT_SECRET don't have to be exported in every terminal. Variables already set in the
    environment win. Skipped under pytest, so tests never pick up real keys."""
    if "pytest" in sys.modules or not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip().removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key:
            os.environ.setdefault(key, value)


_load_dotenv(Path(__file__).resolve().parent.parent / ".env")

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

from . import analysis, delays, observability, store, twins, voice

app = FastAPI(title="Dark Pattern Buster API", version="0.1.0")

# The extension calls from its background worker; the in-page preview calls from the demo site.
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST"], allow_headers=["content-type"])


@app.middleware("http")
async def allow_private_network(request: Request, call_next):
    """Let the hosted demo page (GitHub Pages, https) call this backend on the presenter's laptop."""
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


observability.install_observability(app)


SITE_RE = re.compile(r"^[a-z0-9.-]+(:\d+)?$", re.I)
SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
FILE_RE = re.compile(r"^[0-9a-f]{32}\.png$")
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
PHONE_RE = re.compile(r"(?<!\d)(?:\+?\d[\d\s().-]{6,18}\d)(?!\d)")
PII_NAME_RE = re.compile(
    r"\b(?:mr|mrs|ms|miss|dr|prof|shri|smt)\.?\s+[A-Za-z]{2,}"
    r"|\b(?:full\s*name|first\s*name|last\s*name|surname|passenger\s*name|travell?er\s*name|"
    r"customer\s*name|card\s*holder|cardholder|e-?mail|phone\s*(?:no|number)?|"
    r"mobile\s*(?:no|number)?|contact\s*(?:no|number)?)\b"
    r"|\b(?:name|passenger|travell?er|customer|guest|email|phone|mobile)\s*[:=]",
    re.I,
)


def _looks_like_pii(text: str) -> bool:
    if EMAIL_RE.search(text) or PII_NAME_RE.search(text):
        return True
    for match in PHONE_RE.finditer(text):
        prefix = text[max(0, match.start() - 4):match.start()]
        if re.search(r"(?:₹|Rs\.?|INR)\s*$", prefix, re.I):
            continue
        digits = re.sub(r"\D", "", match.group(0))
        if 8 <= len(digits) <= 15:
            return True
    return False


class AnalyseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: Literal["confirm_shaming", "trick_question", "wording_review"]
    text: str = Field(min_length=1, max_length=400)
    element_type: str = Field(default="", max_length=20)
    step: Optional[str] = Field(default=None, max_length=40)
    site: Optional[str] = Field(default=None, max_length=120)


class AnalyseResponse(BaseModel):
    pattern: str
    confidence: Literal["high", "medium", "low"]
    explanation: str
    checked_means: Optional[Literal["opt_in", "opt_out"]] = None
    engine: Literal["claude-api", "bedrock", "local-fallback"]
    evidence: Optional[str] = None
    fallback_reason: Optional[Literal["local_mode", "rate_limited", "busy", "unverified", "provider_unavailable"]] = None


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=600)
    lang: Literal["en", "hi"] = "en"


class Line(BaseModel):
    item: Optional[str] = Field(default=None, max_length=120)
    amount: Optional[float] = None
    step: Optional[str] = Field(default=None, max_length=40)
    origin: Optional[str] = Field(default=None, max_length=20)
    outcome: Optional[str] = Field(default=None, max_length=20)


class Finding(BaseModel):
    pattern: str = Field(max_length=40)
    cost: float = 0
    confidence: Literal["high", "medium"] = "high"
    item: Optional[str] = Field(default=None, max_length=120)


class Fee(BaseModel):
    label: str = Field(max_length=120)
    amount: float


class LedgerSummary(BaseModel):
    session: str = Field(max_length=64)
    site: str = Field(max_length=120)
    advertised: Optional[float] = None
    max_total: Optional[float] = None
    saved: float = 0
    lines: List[Line] = Field(default_factory=list, max_length=50)
    findings: List[Finding] = Field(default_factory=list, max_length=50)
    late_fees: List[Fee] = Field(default_factory=list, max_length=20)


class LookaheadLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=120)
    # Discount rows ("FlyBank discount", Yatra's "(-)" lines) arrive as negative amounts.
    amount: float = Field(ge=-1_000_000, le=1_000_000)
    preselected: bool = False


class LookaheadResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    site: str = Field(max_length=120)
    advertised: float = Field(ge=0)
    total: float = Field(ge=0)
    lines: List[LookaheadLine] = Field(default_factory=list, max_length=30)


class DelayFlight(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=60)
    flightNo: str = Field(min_length=2, max_length=12)
    departTime: str = Field(default="", max_length=5)
    origin: str = Field(default="", max_length=4)
    destination: str = Field(default="", max_length=4)


class DelayRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    flights: List[DelayFlight] = Field(min_length=1, max_length=30)


class TwinFlight(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=60)
    label: str = Field(default="", max_length=120)
    flightNo: str = Field(default="", max_length=12)
    departTime: str = Field(default="", max_length=5)
    advertised: float = Field(ge=0)


class TwinCheckpoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step: str = Field(default="", max_length=40)
    total: float = Field(ge=0)
    lines: List[LookaheadLine] = Field(default_factory=list, max_length=30)


class TwinYou(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total: float = Field(ge=0)
    lines: List[LookaheadLine] = Field(default_factory=list, max_length=30)
    # Prices at an earlier step (Yatra: the passenger form), for twins that stop there.
    checkpoint: Optional[TwinCheckpoint] = None


class TwinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    site: str = Field(max_length=120)
    searchUrl: str = Field(max_length=2000)
    flight: TwinFlight
    you: TwinYou


class EvidenceRequest(BaseModel):
    session: str = Field(max_length=64)
    image_base64: str = Field(max_length=3_000_000)


@app.get("/health")
def health():
    return {"ok": True, "ai": analysis.engine(), "voice": voice.enabled(), "storage": store.backend_name(),
            "delays": "opensky" if delays.opensky_enabled() else "demo-only (no OpenSky login)"}


@app.post("/analyse", response_model=AnalyseResponse)
def analyse(req: AnalyseRequest):
    sensitive_reference = re.search(
        r"\b(?:pnr|booking\s+(?:id|ref(?:erence)?)|passport(?:\s+number)?|"
        r"aadhaar|cvv|otp)\s*[:#=]?\s*(?=[a-z0-9-]*\d)[a-z0-9-]{3,}\b",
        req.text, re.I,
    )
    card_number = re.search(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)", req.text)
    if _looks_like_pii(req.text) or sensitive_reference or card_number:
        raise HTTPException(400, "Use visible offer wording without personal or payment details")
    element_type = req.element_type if req.element_type in {"a", "button", "input", "checkbox", "label", "div", "span"} else ""
    step = req.step if req.step in {"Search", "Seat", "Add-ons", "Payment", "Done"} else "Checkout"
    return analysis.analyse(req.kind, req.text, element_type, step)


@app.get("/site-info")
def site_info(site: str = Query(max_length=120)):
    if not SITE_RE.match(site):
        raise HTTPException(400, "site must be a domain name")
    return store.get_profile(site.lower())


@app.post("/speak")
def speak(req: SpeakRequest):
    if not voice.enabled():
        raise HTTPException(503, "Voice is not set up: add ELEVENLABS_API_KEY on the server.")
    try:
        audio = voice.speak(req.text, req.lang)
    except Exception as exc:
        raise HTTPException(502, f"ElevenLabs request failed: {exc}") from exc
    return Response(content=audio, media_type="audio/mpeg")


@app.post("/ledger-summary")
def ledger_summary(summary: LedgerSummary):
    if not SITE_RE.match(summary.site):
        raise HTTPException(400, "site must be a domain name")
    data = summary.model_dump()
    data["site"] = data["site"].lower()
    return store.apply_summary(data)


@app.post("/lookahead-result")
def lookahead_result(result: LookaheadResult):
    if not SITE_RE.match(result.site):
        raise HTTPException(400, "site must be a domain name")
    if _looks_like_pii(result.site):
        raise HTTPException(400, "site must not contain personal details")
    for line in result.lines:
        if _looks_like_pii(line.label):
            raise HTTPException(400, "line label must not contain personal details (name, email, or phone)")
    data = result.model_dump()
    data["site"] = data["site"].lower()
    return store.apply_lookahead(data)


@app.post("/delays")
def flight_delays(req: DelayRequest):
    """Free delay estimates, one per flight. Only flight numbers, times and airport codes come in."""
    return {"flights": {f.id: delays.lookup(f.flightNo, f.departTime, f.origin, destination=f.destination)
                        for f in req.flights}}


@app.post("/twins")
def start_twins(req: TwinRequest):
    if not SITE_RE.match(req.site):
        raise HTTPException(400, "site must be a domain name")
    if not twins.allowed_url(req.searchUrl):
        raise HTTPException(400, "twin shopper only opens allowlisted sites (DPB_TWIN_HOSTS)")
    for line in req.you.lines + (req.you.checkpoint.lines if req.you.checkpoint else []):
        if _looks_like_pii(line.label):
            raise HTTPException(400, "line label must not contain personal details")
    res = twins.start(req.site.lower(), req.searchUrl, req.flight.model_dump(), req.you.model_dump())
    if res.get("error") == "busy":
        raise HTTPException(429, "twin shopper is busy; try again in a minute")
    return res


@app.get("/twins/{job}")
def twin_job(job: str):
    if not re.fullmatch(r"[0-9a-f]{32}", job):
        raise HTTPException(404)
    found = twins.get(job)
    if not found:
        raise HTTPException(404)
    return found


@app.post("/evidence")
def evidence(req: EvidenceRequest, request: Request):
    if not SESSION_RE.match(req.session):
        raise HTTPException(400, "bad session id")
    url = store.save_evidence(req.session, req.image_base64)
    if url and url.startswith("/"):
        url = str(request.base_url).rstrip("/") + url
    return {"url": url}


@app.get("/evidence/{session}/{name}")
def evidence_file(session: str, name: str):
    if not SESSION_RE.match(session) or not FILE_RE.match(name):
        raise HTTPException(404)
    path = store.EVIDENCE_DIR / session / name
    if not path.is_file():
        raise HTTPException(404)
    return FileResponse(path, media_type="image/png")


observability.mount_monitored_demo(app)
