"""Offline check of the twin shopper on Yatra, against tests/lookahead/yatra.html (nothing reaches Yatra:
every request is answered from the fixture, and DNS is switched off).

1. "You": a Chrome with the extension and a saved Traveller Profile walks 6E-2150 to the payment gateway.
   Expected: ₹10,155 at the gateway, and a passenger-form checkpoint of ₹9,209 (Yatra's Fare Summary there).
2. A twin: a fresh Chrome with no profile, through the same dpbTwinRun the backend uses. It stops at the
   passenger form ("needs_user") with that form's ₹9,209.
3. The backend's compare() puts them side by side at the passenger form: same price, verdict "same".

Run from the repo root:  backend/.venv/bin/python tests/twins/yatra_checkpoint.py
"""

import base64
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app import twins  # noqa: E402
from app.twins import EXTENSION_DIR, Browser  # noqa: E402

HTML = (ROOT / "tests" / "lookahead" / "yatra.html").read_text(encoding="utf-8")
SEARCH = "https://flight.yatra.com/air-search-ui/dom2/trigger?v=real&origin=DEL&destination=GOI"
FLIGHT = "6E-2150@17:10"
PROFILE = {"travellers": [{"firstName": "Demo", "lastName": "Traveller", "gender": "female", "dob": "1990-01-01"}],
           "email": "guest@example.invalid", "phone": "9000000000", "consentAt": "2026-12-01T00:00:00Z"}


def until(read, what, seconds=90):
    end = time.time() + seconds
    while time.time() < end:
        value = read()
        if value:
            return value
        time.sleep(0.25)
    raise TimeoutError("timed out waiting for " + what)


def offline_browser():
    """A fresh Chrome with the extension where every Yatra page is the fixture and nothing else resolves."""
    browser = Browser(["--window-size=1400,1000", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"])

    def serve(msg):
        if msg.get("method") != "Fetch.requestPaused":
            return
        p = msg["params"]
        host = p["request"]["url"].split("/")[2] if "://" in p["request"]["url"] else ""
        doc = p.get("resourceType") == "Document" and host in ("flight.yatra.com", "secure.yatra.com")
        body = base64.b64encode((HTML if doc else "").encode()).decode()
        import threading
        threading.Thread(target=lambda: browser.send("Fetch.fulfillRequest", {
            "requestId": p["requestId"], "responseCode": 200 if doc else 404, "body": body,
            "responseHeaders": [{"name": "Content-Type", "value": "text/html; charset=utf-8"}]}, session=msg.get("sessionId")),
            daemon=True).start()

    browser.listeners.append(serve)
    browser.send("Fetch.enable", {"patterns": [{"urlPattern": "*"}]})
    browser.send("Target.setDiscoverTargets", {"discover": True})
    ext = browser.send("Extensions.loadUnpacked", {"path": str(EXTENSION_DIR)})["id"]
    worker = until(lambda: next((t for t in browser.targets.values() if t.get("type") == "service_worker"
                                 and ext in t.get("url", "")), None), "extension worker")
    ws = browser.send("Target.attachToTarget", {"targetId": worker["targetId"], "flatten": True})["sessionId"]
    return browser, ext, ws


def evaluate(browser, session, expr, context=None, timeout=120):
    params = {"expression": expr, "returnByValue": True, "awaitPromise": True}
    if context:
        params["contextId"] = context
    r = browser.send("Runtime.evaluate", params, session=session, timeout=timeout)
    if r.get("exceptionDetails"):
        raise RuntimeError(json.dumps(r["exceptionDetails"])[:400])
    return r["result"].get("value")


# 1. You: saved profile, look-ahead from the results page.
browser, ext, ws = offline_browser()
try:
    evaluate(browser, ws, "chrome.storage.local.set({'dpb:traveller': %s}).then(() => true)" % json.dumps(PROFILE))
    contexts = {}

    def on_ctx(msg):
        if msg.get("method") == "Runtime.executionContextCreated":
            c = msg["params"]["context"]
            if (c.get("auxData") or {}).get("type") == "isolated" and ext in str(c.get("origin", "")):
                contexts[msg.get("sessionId")] = c["id"]

    browser.listeners.append(on_ctx)
    target = browser.send("Target.createTarget", {"url": "about:blank"})["targetId"]
    page = browser.send("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
    browser.send("Runtime.enable", session=page)
    browser.send("Page.navigate", {"url": SEARCH}, session=page)
    until(lambda: page in contexts, "the agent on the results page")
    agent = lambda e: evaluate(browser, page, e, contexts[page])  # noqa: E731
    until(lambda: agent("window.DPB && DPB.lookahead && DPB.lookahead.state.status") == "ready", "Real price button")
    agent("DPB.lookahead.start(%s).then(() => true)" % json.dumps(FLIGHT))
    you = until(lambda: agent("DPB.lookahead.state.results[%s] || null" % json.dumps(FLIGHT)), "your result")
    flight = agent("DPB.lookahead.state.flights.find((f) => f.id === %s)" % json.dumps(FLIGHT))
    # Hover the real-price tag (inside the panel's closed shadow root) and keep a picture of its price breakup.
    time.sleep(1.5)
    browser.send("DOM.enable", session=page)
    doc = browser.send("DOM.getDocument", {"depth": -1, "pierce": True}, session=page)["root"]
    stack, tag = [doc], None
    while stack and not tag:
        n = stack.pop()
        a = n.get("attributes") or []
        if "class" in a[::2] and a[a.index("class") + 1] == "ftag":
            tag = n
        for k in ("children", "shadowRoots", "contentDocument"):
            v = n.get(k)
            stack.extend(v if isinstance(v, list) else [v] if v else [])
    hovered = False
    if tag:
        obj = browser.send("DOM.resolveNode", {"nodeId": tag["nodeId"]}, session=page)["object"]["objectId"]
        browser.send("Runtime.callFunctionOn", {"objectId": obj, "functionDeclaration":
                                                "function () { this.dispatchEvent(new MouseEvent('mouseenter')); }"}, session=page)
        time.sleep(0.6)
        shot = browser.send("Page.captureScreenshot", {"format": "png"}, session=page)
        out = Path(os.environ.get("SHOT", "yatra-breakup.png"))
        out.write_bytes(base64.b64decode(shot["data"]))
        hovered = True
    print("price breakup hover:", "shown, screenshot " + str(out) if hovered else "no real-price tag found")
finally:
    browser.close()
print("you:", you["status"], you.get("total"), "checkpoint:", json.dumps(you.get("checkpoint")))
assert "guest@example.invalid" not in json.dumps(you) and "Demo" not in json.dumps(you.get("checkpoint")), "personal data leaked"

# 2. A twin: no profile, the backend's own entry point.
browser, ext, ws = offline_browser()
try:
    twin = evaluate(browser, ws, "self.dpbTwinRun(%s)" % json.dumps({"site": "flight.yatra.com", "searchUrl": SEARCH, "flight": flight}))
finally:
    browser.close()
print("twin:", twin["status"], twin.get("total"), twin.get("reachedStep"), "|", twin.get("reason"))

# 3. Compare, as the backend does.
t = {"persona": "new_visitor", "label": "A new visitor on a laptop", **twin}
out = twins.compare(you["total"], you["lines"], [t], you.get("checkpoint"))
print("compare:", out, "| twin compared", t["compared"], "you", t["you_compared"])
rewards = [l for l in you["lines"] + (you.get("checkpoint") or {}).get("lines", []) if l["amount"] == 250 or "save" in l["label"].lower()]
print("reward lines left in the price (should be none):", rewards)
ok = (you["status"] == "ok" and you["total"] == 10155 and (you.get("checkpoint") or {}).get("total") == 9209 and not rewards
      and twin["status"] == "needs_user" and twin.get("total") == 9209
      and out["verdict"] == "same" and out["compared_at"] == "Passenger form")
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
