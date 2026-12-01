"""Offline check of the MakeMyTrip look-ahead and twin shopper, against tests/lookahead/makemytrip.html
(nothing reaches MakeMyTrip: every request is answered from the fixture, and DNS is switched off).

1. "You": a Chrome with the extension and a saved Traveller Profile walks IX-1979 (far down a virtualised
   results list) to the payment page, for each fixture variant:
     real      Total Due ₹7,377 = Fare ₹6,932 (₹6,557 + a ₹375 seat the site added) + Convenience Fee ₹445.
               The seat is flagged as pre-selected; the traveller-form checkpoint is ₹6,557.
     labels    the same, with the payment page's data-testid ids removed.
     mismatch  checkout opens another flight: the look-ahead stops and says so.
2. A twin: a fresh Chrome with no profile, through the same dpbTwinRun the backend uses. It stops at the
   traveller form ("needs_user") with that form's ₹6,557.
3. The backend's compare() puts them side by side at the traveller form: same price, verdict "same".

Run from the repo root:  backend/.venv/bin/python tests/twins/makemytrip_checkpoint.py
"""

import base64
import json
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app import twins  # noqa: E402
from app.twins import EXTENSION_DIR, Browser  # noqa: E402

HTML = (ROOT / "tests" / "lookahead" / "makemytrip.html").read_text(encoding="utf-8")
SEARCH = ("https://www.makemytrip.com/flight/search?itinerary=DEL-BOM-15/12/2026&tripType=O"
          "&paxType=A-1_C-0_I-0&intl=false&cabinClass=E&v=")
FLIGHT = "IX-1979@07:45"
HOSTS = ("www.makemytrip.com", "payments.makemytrip.com")
PROFILE = {"travellers": [{"firstName": "Demo", "lastName": "Traveller", "gender": "female", "dob": "1990-01-01"}],
           "email": "guest@example.invalid", "phone": "9000000000", "consentAt": "2026-12-01T00:00:00Z"}


def until(read, what, seconds=120):
    end = time.time() + seconds
    while time.time() < end:
        value = read()
        if value:
            return value
        time.sleep(0.25)
    raise TimeoutError("timed out waiting for " + what)


def offline_browser(errors):
    """A fresh Chrome with the extension where every MakeMyTrip page is the fixture and nothing else resolves."""
    browser = Browser(["--window-size=1400,1000", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"])

    def on_event(msg):
        method = msg.get("method")
        if method == "Runtime.exceptionThrown":
            d = msg["params"]["exceptionDetails"]
            errors.append((d.get("exception") or {}).get("description") or d.get("text"))
        elif method == "Target.attachedToTarget":
            # Every page (the look-ahead tab included) reports its exceptions: an "Unexpected optional
            # purchase" thrown by the fixture means the look-ahead clicked an extra.
            sid = msg["params"]["sessionId"]
            threading.Thread(target=lambda: (browser.send("Runtime.enable", session=sid),
                                             browser.send("Runtime.runIfWaitingForDebugger", session=sid)), daemon=True).start()
        elif method == "Fetch.requestPaused":
            p = msg["params"]
            host = p["request"]["url"].split("/")[2] if "://" in p["request"]["url"] else ""
            if host.split(":")[0] in ("localhost", "127.0.0.1"):  # the backend: let it through
                threading.Thread(target=lambda: browser.send("Fetch.continueRequest", {"requestId": p["requestId"]},
                                                             session=msg.get("sessionId")), daemon=True).start()
                return
            doc = p.get("resourceType") == "Document" and host in HOSTS
            body = base64.b64encode((HTML if doc else "").encode()).decode()
            threading.Thread(target=lambda: browser.send("Fetch.fulfillRequest", {
                "requestId": p["requestId"], "responseCode": 200 if doc else 404, "body": body,
                "responseHeaders": [{"name": "Content-Type", "value": "text/html; charset=utf-8"}]}, session=msg.get("sessionId")),
                daemon=True).start()

    browser.listeners.append(on_event)
    browser.send("Fetch.enable", {"patterns": [{"urlPattern": "*"}]})
    browser.send("Target.setDiscoverTargets", {"discover": True})
    browser.send("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True})
    ext = browser.send("Extensions.loadUnpacked", {"path": str(EXTENSION_DIR)})["id"]
    worker = until(lambda: next((t for t in browser.targets.values() if t.get("type") == "service_worker"
                                 and ext in t.get("url", "")), None), "extension worker")
    ws = browser.send("Target.attachToTarget", {"targetId": worker["targetId"], "flatten": True})["sessionId"]
    return browser, ext, ws


def evaluate(browser, session, expr, context=None, timeout=150):
    params = {"expression": expr, "returnByValue": True, "awaitPromise": True}
    if context:
        params["contextId"] = context
    r = browser.send("Runtime.evaluate", params, session=session, timeout=timeout)
    if r.get("exceptionDetails"):
        raise RuntimeError(json.dumps(r["exceptionDetails"])[:400])
    return r["result"].get("value")


failures = []
try:  # the delay check needs the backend (uvicorn app.main:app --port 8000); skipped without it
    import urllib.request
    BACKEND_UP = urllib.request.urlopen("http://localhost:8000/docs", timeout=3).status == 200
except Exception:
    BACKEND_UP = False
print("backend on :8000:", "yes, checking delays" if BACKEND_UP else "no, delay check skipped")


def check(ok, what):
    print(("  ok    " if ok else "  FAIL  ") + what)
    if not ok:
        failures.append(what)


# 1. You: saved profile, look-ahead from the results page.
errors = []
browser, ext, ws = offline_browser(errors)
results = {}
flight = None
try:
    evaluate(browser, ws, "chrome.storage.local.set({'dpb:traveller': %s}).then(() => true)" % json.dumps(PROFILE))
    contexts = {}

    def on_ctx(msg):
        if msg.get("method") == "Runtime.executionContextCreated":
            c = msg["params"]["context"]
            if (c.get("auxData") or {}).get("type") == "isolated" and ext in str(c.get("origin", "")):
                contexts[msg.get("sessionId")] = c["id"]
        elif msg.get("method") == "Runtime.executionContextsCleared":
            contexts.pop(msg.get("sessionId"), None)

    browser.listeners.append(on_ctx)
    target = browser.send("Target.createTarget", {"url": "about:blank"})["targetId"]
    page = browser.send("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
    browser.send("Runtime.enable", session=page)
    for variant in ("real", "labels", "mismatch"):
        errors.clear()
        contexts.pop(page, None)
        browser.send("Page.navigate", {"url": SEARCH + variant}, session=page)
        until(lambda: page in contexts, "the agent on the results page")
        agent = lambda e: evaluate(browser, page, e, contexts[page])  # noqa: E731
        until(lambda: agent("window.DPB && DPB.lookahead && DPB.lookahead.state.status") == "ready", "Real price button")
        # The list is virtualised: scroll IX-1979 into existence, as a person would before tapping it. This
        # window is hidden, so Chrome fires no scroll event by itself: send one.
        evaluate(browser, page, "scrollTo(0, 2300), document.dispatchEvent(new Event('scroll', { bubbles: true })), true")
        until(lambda: agent("DPB.lookahead.liveCards().some((c) => c.id === %s)" % json.dumps(FLIGHT)), "IX-1979 on screen")
        if BACKEND_UP and variant == "real":
            # Delay chips: asked for cards that scrolled into view, and kept after the site rewrote its address.
            time.sleep(3)
            check("%2F" in evaluate(browser, page, "location.href"), "the fixture rewrote its address (as MakeMyTrip does)")
            check(until(lambda: agent("!!DPB.lookahead.state.delays[%s]" % json.dumps(FLIGHT)), "delay data", 100),
                  "delay data for IX-1979 (scrolled into view) after the address change")
            check(agent("DPB.lookahead.liveCards().some((c) => c.id === %s)" % json.dumps(FLIGHT)), "Real price button still there after the address change")
        agent("DPB.lookahead.start(%s).then(() => true)" % json.dumps(FLIGHT))
        r = until(lambda: agent("DPB.lookahead.state.results[%s] || null" % json.dumps(FLIGHT)), "result (" + variant + ")")
        flight = flight or agent("DPB.lookahead.state.flights.find((f) => f.id === %s)" % json.dumps(FLIGHT))
        results[variant] = r
        print(variant + ":", r["status"], r.get("total"), "reached", r.get("reachedStep"), "|", r.get("reason"))
        print("  lines:", [(l["label"], l["amount"], l["preselected"]) for l in r.get("lines") or []])
        check(not [e for e in errors if e], variant + ": no page errors " + json.dumps(errors)[:300])
        check("guest@example.invalid" not in json.dumps(r) and "Demo" not in json.dumps(r), variant + ": no passenger details in the result")
        if variant == "mismatch":
            check(r["status"] == "failed" and "different flight" in r.get("reason", ""), "mismatch: stops on another flight")
            continue
        line = lambda re_: next((l for l in r["lines"] if re_(l["label"])), {})  # noqa: E731
        check(r["status"] == "ok" and r["total"] == 7377, variant + ": Total Due ₹7,377")
        check(line(lambda s: s.lower() == "convenience fee").get("amount") == 445, variant + ": convenience fee ₹445")
        check(line(lambda s: s.lower() == "fare").get("amount") == 6932, variant + ": fare ₹6,932")
        check([(l["label"], l["amount"]) for l in r["lines"] if l["preselected"]] == [("Seats (in fare)", 375)],
              variant + ": the site's seat flagged as pre-selected")
        check(not any(l["amount"] == 9999 for l in r["lines"]), variant + ": bank offer not read as a price line")
        check((r.get("checkpoint") or {}).get("total") == 6557, variant + ": traveller-form checkpoint ₹6,557")
finally:
    browser.close()

# 2. A twin: no profile, the backend's own entry point.
errors = []
browser, ext, ws = offline_browser(errors)
try:
    twin = evaluate(browser, ws, "self.dpbTwinRun(%s)" % json.dumps({"site": "www.makemytrip.com", "searchUrl": SEARCH + "real", "flight": flight}))
finally:
    browser.close()
print("twin:", twin["status"], twin.get("total"), twin.get("reachedStep"), "|", twin.get("reason"))
check(twin["status"] == "needs_user" and twin.get("total") == 6557, "twin stops at the traveller form with ₹6,557")

# 3. Compare, as the backend does.
you = results["real"]
t = {"persona": "new_visitor", "label": "A new visitor on a laptop", **twin}
out = twins.compare(you["total"], you["lines"], [t], you.get("checkpoint"))
print("compare:", out, "| twin compared", t["compared"], "you", t["you_compared"])
check(out["verdict"] == "same" and out["compared_at"] == "Traveller details", "compare: same price at the traveller form")

print("PASS" if not failures else "FAIL: " + "; ".join(failures))
sys.exit(0 if not failures else 1)
