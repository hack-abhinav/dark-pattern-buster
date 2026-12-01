"""End-to-end check of delays + twin shopper on FlyCheapo, with the real extension in a real Chrome.

Plays a returning shopper: a fresh Chrome with the extension searches FlyCheapo three times with
?mode=twins (so the opt-in "personalised pricing" trap charges them 8% more), taps "Real price?" on FC 214, and waits for the
backend's twin shopper. Expected: the user pays ₹6,247 at checkout, a new visitor ₹5,846 and a phone
₹6,096, so the verdict is "more" by ₹401 (₹5,599 against ₹5,198 for the flight itself, without the
pre-ticked seat and insurance); FC 214 shows demo delay data. Saves a screenshot.

With --honest, FlyCheapo runs in honest mode (?mode=honest, which the twins' search URL carries too):
everyone must pay the same (no false alarm).

Needs: FlyCheapo served on http://localhost:8080 (python3 -m http.server 8080 from the repo root) and
the backend on http://localhost:8000. Run from the repo root:
    backend/.venv/bin/python tests/twins/flycheapo_e2e.py [--honest] [screenshot.png]
"""

import base64
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.twins import EXTENSION_DIR, Browser  # noqa: E402

SEARCH = "http://localhost:8080/demo-site/index.html"
HONEST = "--honest" in sys.argv
BUTTON = "--button" in sys.argv  # use Demo controls → "Start twin demo" instead of reloading ?mode=twins
ARGS = [a for a in sys.argv[1:] if a not in ("--honest", "--button")]
OUT = Path(ARGS[0]) if ARGS else Path("flycheapo-twins.png")


def until(read, what, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        value = read()
        if value:
            return value
        time.sleep(0.25)
    raise TimeoutError("timed out waiting for " + what)


browser = Browser(["--window-size=1440,1000"])
try:
    browser.send("Target.setDiscoverTargets", {"discover": True})
    ext = browser.send("Extensions.loadUnpacked", {"path": str(EXTENSION_DIR)})["id"]
    contexts = {}  # sessionId → the extension's content-script context

    def on_event(msg):
        if msg.get("method") == "Runtime.executionContextCreated":
            c = msg["params"]["context"]
            if (c.get("auxData") or {}).get("type") == "isolated" and ext in str(c.get("origin", "")):
                contexts[msg.get("sessionId")] = c["id"]
        elif msg.get("method") == "Runtime.executionContextsCleared":
            contexts.pop(msg.get("sessionId"), None)

    browser.listeners.append(on_event)
    backend = os.environ.get("DPB_BACKEND")  # default: the extension's own default, http://localhost:8000
    if backend:
        worker = until(lambda: next((t for t in browser.targets.values() if t.get("type") == "service_worker"
                                     and ext in t.get("url", "")), None), "the extension's worker")
        ws = browser.send("Target.attachToTarget", {"targetId": worker["targetId"], "flatten": True})["sessionId"]
        browser.send("Runtime.evaluate", {"expression": "chrome.storage.local.set({settings: {backendUrl: %s}})" % json.dumps(backend),
                                          "awaitPromise": True}, session=ws)
    target = browser.send("Target.createTarget", {"url": "about:blank"})["targetId"]
    page = browser.send("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
    browser.send("Runtime.enable", session=page)
    browser.send("Page.enable", session=page)

    def agent(expr):
        r = browser.send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True,
                                              "contextId": contexts[page]}, session=page)
        if r.get("exceptionDetails"):
            raise RuntimeError(json.dumps(r["exceptionDetails"])[:300])
        return r["result"].get("value")

    if BUTTON:
        # The evaluator path: a first visit, then Demo controls → "Start twin demo".
        browser.send("Page.navigate", {"url": SEARCH}, session=page)
        until(lambda: page in contexts, "the agent on the search page")
        contexts.pop(page, None)
        browser.send("Runtime.evaluate", {"expression": "document.querySelector('.dc-toggle').click();"
                                          "document.querySelector('[data-twin-demo]').click()"}, session=page)
        until(lambda: page in contexts, "the search page after Start twin demo")
        time.sleep(1)
    for visit in range(0 if BUTTON else 3):  # a returning visitor: this browser has searched before
        contexts.pop(page, None)
        # The mode stays in the URL, so the twins open the search with the same site setting.
        url = SEARCH + ("?mode=honest" if HONEST else "?mode=twins")
        browser.send("Page.navigate", {"url": url}, session=page)
        until(lambda: page in contexts, "the agent on the search page")
        time.sleep(1)

    until(lambda: agent("window.DPB && DPB.lookahead && DPB.lookahead.state.status") == "ready", "Real price buttons")
    until(lambda: agent("Object.keys(DPB.lookahead.state.delays).length"), "delay data")
    delay = agent("DPB.lookahead.state.delays['FC 214']")
    print("delay FC 214:", delay.get("source"), delay.get("avg_delay_min"), "min,", delay.get("on_time_pct"), "% on time,",
          len(delay.get("history") or []), "days")
    agent("DPB.lookahead.start('FC 214')")
    you = until(lambda: agent("DPB.lookahead.state.results['FC 214']"), "your real price", 120)
    print("you:", you.get("status"), you.get("total"), you.get("reason") or "")
    twins = until(lambda: (lambda t: t if t and t.get("status") in ("done", "failed") else None)(
        agent("DPB.lookahead.state.twins['FC 214']")), "the twin shopper", 240)
    print("twins:", twins.get("verdict"), twins.get("gap"),
          [(t["persona"], t["status"], t.get("total"), t.get("reason")) for t in twins.get("twins", [])])
    time.sleep(1.5)  # let the overlay draw
    # Hover the real-price tag (inside the panel's closed shadow root): its price breakup should open.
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
    if tag:
        q = browser.send("DOM.getBoxModel", {"nodeId": tag["nodeId"]}, session=page)["model"]["content"]
        browser.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": (q[0] + q[2]) / 2, "y": (q[1] + q[5]) / 2}, session=page)
        time.sleep(0.6)
    print("hovered the real-price tag:", bool(tag))
    shot = browser.send("Page.captureScreenshot", {"format": "png"}, session=page)
    OUT.write_bytes(base64.b64decode(shot["data"]))
    print("screenshot:", OUT)
    # "Book as a new visitor": offered only when the laptop twin paid less; opens the search in a private window.
    nv = agent("DPB.lookahead.newVisitorPrice('FC 214')")
    print("new-visitor offer:", nv)
    fresh_ok = nv is None
    if nv:
        before = {k for k, t in browser.targets.items() if t.get("type") == "page"}
        opened = agent("DPB.lookahead.openAsNewVisitor('FC 214')")
        new = until(lambda: [t for k, t in browser.targets.items() if t.get("type") == "page" and k not in before
                             and t.get("url", "").startswith(SEARCH)], "the private window", 15)
        mine = browser.targets[target].get("browserContextId")
        private = all(t.get("browserContextId") != mine for t in new)
        print("opened:", opened, [t["url"] for t in new], "own (private) context:", private)
        fresh_ok = bool(opened and opened.get("ok")) and private and nv.get("price") == 5198 and nv.get("you") == 5599
    if HONEST:
        ok = you.get("total") == 5198 and twins.get("verdict") == "same" and nv is None
    else:
        ok = (you.get("total") == 6247 and twins.get("verdict") == "more" and twins.get("gap") == 401
              and delay.get("source") == "demo" and len(delay.get("history") or []) == 7 and fresh_ok)
    print("PASS" if ok else "FAIL")
    sys.exit(0 if ok else 1)
finally:
    browser.close()
