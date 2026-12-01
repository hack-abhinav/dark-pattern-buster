"""Twin shopper: what would someone else pay for the same flight?

The user's own look-ahead found the real price for *them*, in their browser, with their cookies and
search history. A twin is a throwaway Chrome with a fresh profile (a brand-new visitor), optionally
pretending to be a phone. It loads this repo's extension and runs the very same look-ahead adapter up
to the payment page, then reports the total. If a twin pays less, the site is pricing the user
personally.

Nothing opens in the user's browser: each twin is its own Chrome process, started here, driven over
the DevTools protocol on a pipe (fd 3/4, like tests/lookahead/yatra.mjs), and deleted afterwards.
Twins never see the user's profile, cookies or traveller details. Sites where the adapter needs real
passenger details to reach the price (Yatra, MakeMyTrip) stop at the passenger form and say so.

Only allowlisted hosts are opened (DPB_TWIN_HOSTS). Results stored: site, flight number, totals and
price lines.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Callable, Dict, List, Optional
from urllib.parse import urlparse

from . import store

ROOT = Path(__file__).resolve().parents[2]
EXTENSION_DIR = Path(os.environ.get("DPB_EXTENSION_DIR") or ROOT / "extension")
CHROME_BIN = os.environ.get("CHROME_BIN") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
# Headless Chrome on macOS quits after ~30 s (Chrome 158: exit code 0 in every mode), too short for a real
# checkout. So on macOS a twin is a normal Chrome window placed off-screen and hidden as soon as it appears
# (it may be in front for a split second, then the user's app is back). Elsewhere: headless.
# DPB_TWIN_HEADLESS=1 or 0 forces either.
IS_MAC = sys.platform == "darwin"
HEADLESS = os.environ.get("DPB_TWIN_HEADLESS", "0" if IS_MAC else "1") != "0"
# Hidden windows must not be slowed down, or the look-ahead's waits time out.
NO_THROTTLE = ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
               "--disable-background-timer-throttling"]
ALLOWED_HOSTS = {h.strip().lower() for h in os.environ.get(
    "DPB_TWIN_HOSTS", "localhost,127.0.0.1,hack-abhinav.github.io,flight.yatra.com,www.makemytrip.com").split(",") if h.strip()}
RUN_TIMEOUT = 150  # seconds per twin (the look-ahead itself gives up after 90 s)
MAX_JOBS = 2

MOBILE_UA = ("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) "
             "Chrome/158.0.0.0 Mobile Safari/537.36")
PERSONAS = [
    {"id": "new_visitor", "label": "A new visitor on a laptop", "args": ["--window-size=1366,900"]},
    {"id": "phone", "label": "A new visitor on a phone", "args": ["--window-size=412,915", "--user-agent=" + MOBILE_UA]},
]


def allowed_url(url: str) -> bool:
    try:
        u = urlparse(url)
    except ValueError:
        return False
    return u.scheme in ("http", "https") and (u.hostname or "").lower() in ALLOWED_HOSTS


# ---------------------------------------------------------------------------
# A minimal DevTools-protocol client over Chrome's --remote-debugging-pipe
# ---------------------------------------------------------------------------


class Browser:
    def __init__(self, extra_args: List[str]):
        if os.name != "posix":
            raise RuntimeError("Twin Shopper's Chrome pipe requires a POSIX backend host.")
        import fcntl

        self.profile = tempfile.mkdtemp(prefix="dpb-twin-")
        pipe_cmd_r, self._cmd_w = os.pipe()  # Chrome reads commands on its fd 3
        self._res_r, pipe_res_w = os.pipe()  # and writes replies and events on its fd 4
        # Move Chrome's ends above 100 first, so they can't collide with 3 and 4 while being moved there.
        cmd_r = fcntl.fcntl(pipe_cmd_r, fcntl.F_DUPFD, 100)
        res_w = fcntl.fcntl(pipe_res_w, fcntl.F_DUPFD, 100)
        os.close(pipe_cmd_r)
        os.close(pipe_res_w)
        args = [
            "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run",
            "--no-default-browser-check", "--disable-sync", "--password-store=basic", "--use-mock-keychain",
            "--user-data-dir=" + self.profile,
        ] + (["--headless=new"] if HEADLESS else ["--window-position=-2400,-2400"] + NO_THROTTLE) + extra_args
        # A shell moves the pipe ends to fd 3 and 4 for Chrome (no preexec_fn: we may be in a thread).
        script = f'exec "$0" "$@" 3<&{cmd_r} 4>&{res_w} {cmd_r}<&- {res_w}>&-'
        self.proc = subprocess.Popen(["/bin/sh", "-c", script, CHROME_BIN] + args, pass_fds=(cmd_r, res_w),
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(cmd_r)
        os.close(res_w)
        self._seq = 0
        self._lock = threading.Lock()
        self._waiting: Dict[int, dict] = {}
        self.targets: Dict[str, dict] = {}
        self.listeners: List[Callable[[dict], None]] = []  # every other protocol event
        self._reader = threading.Thread(target=self._read, daemon=True)
        self._reader.start()
        if IS_MAC and not HEADLESS:
            threading.Thread(target=self._keep_hidden, daemon=True).start()

    def _keep_hidden(self):
        """Hide this Chrome (macOS "Hide", like ⌘H) whenever it shows up, so it never stays in front of the
        user's apps. Checks every 0.1 s while starting up, then every second for the rest of the run."""
        script = ('tell application "System Events" to if exists (first process whose unix id is {pid}) then '
                  'set visible of (first process whose unix id is {pid}) to false').format(pid=self.proc.pid)
        started = time.time()
        while self.proc.poll() is None:
            subprocess.run(["osascript", "-e", script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            time.sleep(0.1 if time.time() - started < 10 else 1)

    def _read(self):
        buf = b""
        with os.fdopen(self._res_r, "rb", buffering=0) as f:
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                buf += chunk
                while b"\0" in buf:
                    raw, buf = buf.split(b"\0", 1)
                    try:
                        msg = json.loads(raw)
                    except ValueError:
                        continue
                    if "id" in msg and msg["id"] in self._waiting:
                        slot = self._waiting.pop(msg["id"])
                        slot["msg"] = msg
                        slot["event"].set()
                    elif msg.get("method") in ("Target.targetCreated", "Target.targetInfoChanged"):
                        info = msg["params"]["targetInfo"]
                        self.targets[info["targetId"]] = info
                    elif msg.get("method") == "Target.targetDestroyed":
                        self.targets.pop(msg["params"]["targetId"], None)
                    if "method" in msg:
                        for listener in list(self.listeners):
                            try:
                                listener(msg)
                            except Exception:
                                pass
        for slot in list(self._waiting.values()):  # Chrome went away: wake everyone up
            slot["event"].set()

    def send(self, method: str, params: Optional[dict] = None, session: Optional[str] = None, timeout: float = 30):
        with self._lock:
            self._seq += 1
            mid = self._seq
            slot = {"event": threading.Event(), "msg": None}
            self._waiting[mid] = slot
            payload = {"id": mid, "method": method, "params": params or {}}
            if session:
                payload["sessionId"] = session
            os.write(self._cmd_w, json.dumps(payload).encode() + b"\0")
        if not slot["event"].wait(timeout):
            self._waiting.pop(mid, None)
            raise TimeoutError(method + " timed out")
        msg = slot["msg"]
        if msg is None:
            raise RuntimeError("Chrome closed while waiting for " + method)
        if "error" in msg:
            raise RuntimeError(method + ": " + msg["error"].get("message", "error"))
        return msg.get("result", {})

    def close(self):
        try:
            self.send("Browser.close", timeout=5)
        except Exception:
            pass
        try:
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()
        try:
            os.close(self._cmd_w)
        except OSError:
            pass
        shutil.rmtree(self.profile, ignore_errors=True)


def run_twin(persona: dict, site: str, search_url: str, flight: dict) -> dict:
    """One twin: fresh Chrome + the extension, walk this flight to the payment page, read the total."""
    started = time.time()
    browser = None
    try:
        if not Path(CHROME_BIN).exists():
            raise RuntimeError("Chrome not found. Set CHROME_BIN.")
        browser = Browser(persona["args"])
        browser.send("Target.setDiscoverTargets", {"discover": True})
        ext_id = browser.send("Extensions.loadUnpacked", {"path": str(EXTENSION_DIR)})["id"]
        worker = None
        for _ in range(80):
            worker = next((t for t in browser.targets.values() if t.get("type") == "service_worker"
                           and t.get("url", "").startswith(f"chrome-extension://{ext_id}/")), None)
            if worker:
                break
            time.sleep(0.25)
        if not worker:
            raise RuntimeError("The extension's background worker did not start.")
        session = browser.send("Target.attachToTarget", {"targetId": worker["targetId"], "flatten": True})["sessionId"]
        # The worker shows up before background.js has finished running: wait for its twin entry point.
        for _ in range(60):
            ready = browser.send("Runtime.evaluate", {"expression": "typeof self.dpbTwinRun === 'function'",
                                                      "returnByValue": True}, session=session)
            if (ready.get("result") or {}).get("value") is True:
                break
            time.sleep(0.25)
        else:
            raise RuntimeError("The extension's twin entry point did not load.")
        args = json.dumps({"site": site, "searchUrl": search_url, "flight": flight})
        res = browser.send("Runtime.evaluate", {"expression": f"self.dpbTwinRun({args})", "awaitPromise": True,
                                                "returnByValue": True}, session=session, timeout=RUN_TIMEOUT)
        if res.get("exceptionDetails"):
            d = res["exceptionDetails"]
            raise RuntimeError((d.get("exception") or {}).get("description") or d.get("text") or "twin error")
        result = res["result"].get("value") or {}
    except Exception as e:
        result = {"status": "failed", "total": None, "lines": [], "reason": str(e)[:200]}
    finally:
        if browser:
            browser.close()
    return {
        "persona": persona["id"],
        "label": persona["label"],
        "status": result.get("status", "failed"),
        "total": result.get("total"),
        "lines": result.get("lines") or [],
        "reachedStep": result.get("reachedStep", ""),
        "checkpoint": result.get("checkpoint"),
        "reason": result.get("reason", ""),
        "seconds": round(time.time() - started, 1),
    }


# ---------------------------------------------------------------------------
# Comparing the user's price with the twins'
# ---------------------------------------------------------------------------


def _key(label: str) -> str:
    return " ".join("".join(c.lower() if c.isalnum() else " " for c in label).split())


def honest(total: Optional[float], lines: List[dict]) -> Optional[float]:
    """The total without extras the site pre-selected (seat, insurance...): the price of the flight itself.
    Twins and the user may see different pre-ticked extras, so this is what gets compared."""
    if not isinstance(total, (int, float)):
        return None
    return round(total - sum(l.get("amount") or 0 for l in lines if l.get("preselected") and (l.get("amount") or 0) > 0), 2)


def _line_diffs(mine_lines: List[dict], their_lines: List[dict]) -> List[dict]:
    mine = {_key(l["label"]): l for l in mine_lines if l.get("label") and not l.get("preselected")}
    theirs = {_key(l["label"]): l for l in their_lines if l.get("label") and not l.get("preselected")}
    return [
        {"label": (mine.get(k) or theirs.get(k))["label"],
         "you": (mine.get(k) or {}).get("amount"), "twin": (theirs.get(k) or {}).get("amount")}
        for k in sorted(set(mine) | set(theirs))
        if (mine.get(k) or {}).get("amount") != (theirs.get(k) or {}).get("amount")
    ][:10]


def _twin_checkpoint(t: dict) -> Optional[dict]:
    """The twin's prices at the earlier step: what it recorded there, or where it had to stop (a twin
    has no traveller details, so on Yatra it stops at the passenger form with that form's prices)."""
    cp = t.get("checkpoint")
    if cp and isinstance(cp.get("total"), (int, float)):
        return cp
    if t["status"] == "needs_user" and isinstance(t.get("total"), (int, float)):
        return {"step": t.get("reachedStep") or "", "total": t["total"], "lines": t.get("lines") or []}
    return None


def compare(you_total: Optional[float], you_lines: List[dict], twins: List[dict],
            you_checkpoint: Optional[dict] = None) -> dict:
    """Who pays what, and which price lines differ. verdict: more | less | same | unknown.

    Both reached the payment page: compare the price of the flight itself (without pre-ticked extras).
    Otherwise, if both recorded the same earlier step (Yatra's passenger form: fare and fees before any
    extras), compare there. Each twin says where it was compared (compared_at)."""
    you = honest(you_total, you_lines)
    for t in twins:
        t["honest"] = honest(t.get("total"), t.get("lines") or []) if t["status"] == "ok" else None
        t["diff"], t["line_diffs"], t["compared_at"], t["compared"], t["you_compared"] = None, [], None, None, None
        cp = _twin_checkpoint(t)
        if t["honest"] is not None and you is not None:
            t.update(diff=round(you - t["honest"], 2), line_diffs=_line_diffs(you_lines, t["lines"]),
                     compared_at="payment", compared=t["honest"], you_compared=you)
        elif cp and you_checkpoint and isinstance(you_checkpoint.get("total"), (int, float)):
            t.update(diff=round(you_checkpoint["total"] - cp["total"], 2),
                     line_diffs=_line_diffs(you_checkpoint.get("lines") or [], cp.get("lines") or []),
                     compared_at=cp.get("step") or you_checkpoint.get("step") or "an earlier step",
                     compared=cp["total"], you_compared=you_checkpoint["total"])
    done = [t for t in twins if t["diff"] is not None]
    diffs = [t["diff"] for t in done]
    if not diffs:
        verdict, gap = "unknown", None
    elif max(diffs) >= 1:
        verdict, gap = "more", max(diffs)
    elif min(diffs) <= -1:
        verdict, gap = "less", -min(diffs)
    else:
        verdict, gap = "same", 0
    cheapest = min(done, key=lambda t: t["compared"], default=None)
    stages = {t["compared_at"] for t in done}
    return {"verdict": verdict, "gap": gap, "cheapest": cheapest["persona"] if cheapest else None, "you_honest": you,
            "compared_at": stages.pop() if len(stages) == 1 else ("mixed" if stages else None)}


# ---------------------------------------------------------------------------
# Jobs: the extension starts one and polls it
# ---------------------------------------------------------------------------

_jobs: Dict[str, dict] = {}
_jobs_lock = threading.Lock()


def start(site: str, search_url: str, flight: dict, you: dict, runner: Callable = run_twin) -> dict:
    with _jobs_lock:
        running = [j for j in _jobs.values() if j["status"] == "running"]
        if len(running) >= MAX_JOBS:
            return {"error": "busy"}
        job_id = uuid.uuid4().hex
        job = {"id": job_id, "status": "running", "site": site, "flight": flight.get("id"), "started": time.time(),
               "twins": [{"persona": p["id"], "label": p["label"], "status": "running"} for p in PERSONAS]}
        _jobs[job_id] = job

    def work():
        results: List[Optional[dict]] = [None] * len(PERSONAS)

        def one(i, persona):
            results[i] = runner(persona, site, search_url, flight)
            with _jobs_lock:
                job["twins"][i] = results[i]

        threads = [threading.Thread(target=one, args=(i, p), daemon=True) for i, p in enumerate(PERSONAS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        twins = [r for r in results if r]
        summary = compare(you.get("total"), you.get("lines") or [], twins, you.get("checkpoint"))
        with _jobs_lock:
            job.update({"status": "done", "twins": twins, **summary, "seconds": round(time.time() - job["started"], 1)})
        try:
            store.save_twin_result(site, str(flight.get("flightNo") or flight.get("id")), you.get("total"),
                                   [{k: t.get(k) for k in ("persona", "status", "total", "lines")} for t in twins])
        except Exception:
            pass

    threading.Thread(target=work, daemon=True).start()
    return {"job": job_id}


def get(job_id: str) -> Optional[dict]:
    with _jobs_lock:
        job = _jobs.get(job_id)
        return json.loads(json.dumps(job)) if job else None
