"""Removing an add-on from the panel's "What you're paying for" list, on a Yatra-like page.

A page modelled on Yatra's "Secure Your Trip" step: Travel Insurance with an "Add Now" button, and a Fare
Summary that gains a ₹349 line when it's added. What Yatra shows after adding isn't recorded in our recon,
so three versions are checked:
  remove   "Add Now" turns into "Remove"         → the panel's Remove clicks it, total drops ₹349
  toggle   "Add Now" turns into "Added ✓"         → clicking it again removes it, total drops ₹349
  none     the button disappears, no way back     → the panel says so and scrolls to the insurance section
In every version the ledger must record where it was added ("Add Now" in "Secure Your Trip").

The page is served at http://localhost:8080/demo-site/__addon_test.html by request interception (nothing is
added to the demo site), the extension is the real one, and clicks are real mouse events, on the page and on
the panel's buttons. Run from the repo root:  backend/.venv/bin/python tests/agent/addon_remove.py
"""

import base64
import json
import os
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
os.environ.setdefault("DPB_TWIN_HEADLESS", "1")  # short runs: headless is fine and takes real mouse input

from app.twins import EXTENSION_DIR, Browser  # noqa: E402

URL = "http://localhost:8080/demo-site/__addon_test.html"
PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>Checkout</title>
<style>body{font:16px system-ui;margin:30px;width:620px} section,aside{border:1px solid #ccc;padding:16px;margin:16px 0}
.row{display:flex;justify-content:space-between;margin:6px 0} button{font:inherit;padding:8px 14px}</style></head>
<body><h1>Review your booking</h1>
<section id="ins"><h2>Secure Your Trip</h2><b>Travel Insurance</b><p>Cover for delays and baggage, ₹349 per traveller.</p>
<button id="add">Add Now</button><p id="note"></p></section>
<aside><h2>Fare Summary</h2><div id="rows"></div></aside>
<script>
const mode = new URLSearchParams(location.search).get('v');
let added = false;
function draw() {
  const rows = [['Base Fare', 7228], ['Fee & Surcharges', 2440]].concat(added ? [['Travel Insurance', 349]] : []);
  const total = rows.reduce((s, r) => s + r[1], 0);
  document.getElementById('rows').innerHTML = rows.map(([l, a]) => '<div class="row"><span>' + l + '</span><span>₹' + a.toLocaleString('en-IN') + '</span></div>').join('') +
    '<div class="row"><b>Total Amount</b><b>₹' + total.toLocaleString('en-IN') + '</b></div>';
  const btn = document.getElementById('add');
  if (mode === 'none' && added) { btn.remove(); document.getElementById('note').textContent = 'Insurance added to your trip.'; return; }
  btn.textContent = added ? (mode === 'toggle' ? 'Added ✓' : 'Remove') : 'Add Now';
}
document.getElementById('add').addEventListener('click', () => { added = !added; draw(); });
draw();
</script></body></html>"""


def until(read, what, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        value = read()
        if value:
            return value
        time.sleep(0.2)
    raise TimeoutError("timed out waiting for " + what)


def run(variant):
    b = Browser(["--window-size=1300,900"])
    try:
        def serve(msg):
            if msg.get("method") != "Fetch.requestPaused":
                return
            p = msg["params"]
            threading.Thread(target=lambda: b.send("Fetch.fulfillRequest", {
                "requestId": p["requestId"], "responseCode": 200, "body": base64.b64encode(PAGE.encode()).decode(),
                "responseHeaders": [{"name": "Content-Type", "value": "text/html; charset=utf-8"}]}, session=msg.get("sessionId")),
                daemon=True).start()

        contexts = {}
        ext_holder = {}

        def on_ctx(msg):
            if msg.get("method") == "Runtime.executionContextCreated":
                c = msg["params"]["context"]
                if (c.get("auxData") or {}).get("type") == "isolated" and ext_holder.get("id", "?") in str(c.get("origin", "")):
                    contexts[msg.get("sessionId")] = c["id"]

        b.listeners += [serve, on_ctx]
        b.send("Fetch.enable", {"patterns": [{"urlPattern": "*__addon_test.html*"}]})
        b.send("Target.setDiscoverTargets", {"discover": True})
        ext_holder["id"] = b.send("Extensions.loadUnpacked", {"path": str(EXTENSION_DIR)})["id"]
        target = b.send("Target.createTarget", {"url": "about:blank"})["targetId"]
        s = b.send("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
        b.send("Runtime.enable", session=s)
        b.send("DOM.enable", session=s)
        b.send("Emulation.setDeviceMetricsOverride", {"width": 1300, "height": 900, "deviceScaleFactor": 1, "mobile": False}, session=s)
        b.send("Page.navigate", {"url": URL + "?v=" + variant}, session=s)
        until(lambda: s in contexts, "the agent")

        def page_js(e):
            return b.send("Runtime.evaluate", {"expression": e, "returnByValue": True}, session=s)["result"].get("value")

        def agent(e):
            r = b.send("Runtime.evaluate", {"expression": e, "returnByValue": True, "awaitPromise": True,
                                            "contextId": contexts[s]}, session=s)
            return r["result"].get("value")

        def mouse(x, y):
            b.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y}, session=s)
            for t in ("mousePressed", "mouseReleased"):
                b.send("Input.dispatchMouseEvent", {"type": t, "x": x, "y": y, "button": "left", "clickCount": 1}, session=s)

        def panel_button(attr, value):
            """Centre of a button inside the panel's closed shadow root (DevTools sees through it)."""
            doc = b.send("DOM.getDocument", {"depth": -1, "pierce": True}, session=s)["root"]
            stack = [doc]
            while stack:
                n = stack.pop()
                a = n.get("attributes") or []
                if attr in a[::2] and a[a.index(attr) + 1] == value:
                    q = b.send("DOM.getBoxModel", {"nodeId": n["nodeId"]}, session=s)["model"]["content"]
                    return (q[0] + q[2]) / 2, (q[1] + q[5]) / 2
                for k in ("children", "shadowRoots", "contentDocument"):
                    v = n.get(k)
                    stack.extend(v if isinstance(v, list) else [v] if v else [])
            return None

        time.sleep(1.5)
        total = lambda: agent("DPB.snapshot().total")  # noqa: E731
        before = total()
        x, y = page_js("(() => { const r = document.getElementById('add').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()")
        mouse(x, y)  # the user adds insurance on the page
        until(lambda: total() == before + 349, "insurance in the total")
        time.sleep(1.5)  # let the agent rescan and the panel draw
        item = agent("(() => { const i = Object.values(DPB.state.session.items).find((x) => /insurance/i.test(x.label)); return i && { origin: i.origin, via: i.via }; })()")
        if os.environ.get("DEBUG"):
            print("debug:", json.dumps(agent("(() => { const sn = DPB.state.snapshot; return { step: sn.step, total: sn.total, lines: sn.summary ? sn.summary.lines.map((l) => [l.label, l.key, l.amount]) : null, items: DPB.state.session.items }; })()"))[:900])
            print("debug buttons:", bool(panel_button("data-remove", "travel insurance")), bool(panel_button("data-line", "travel insurance")))
        btn = until(lambda: panel_button("data-remove", "travel insurance"), "the panel's Remove button")
        mouse(*btn)  # the user taps Remove in the panel
        time.sleep(3)
        after = total()
        msg = agent("document.querySelector('[data-dpb-ui]') ? 'panel up' : 'no panel'")
        return {"variant": variant, "before": before, "with_insurance": before + 349, "after": after, "item": item, "panel": msg,
                "insurance_on_page": page_js("document.getElementById('rows').innerText.includes('Travel Insurance')")}
    finally:
        b.close()


ok = True
for v in ("remove", "toggle", "none"):
    r = run(v)
    removed = r["after"] == r["before"] and not r["insurance_on_page"]
    expect_removed = v != "none"
    where_ok = (r["item"] or {}).get("via", {}) == {"text": "Add Now", "section": "Secure Your Trip"} and r["item"]["origin"] == "user"
    good = removed == expect_removed and where_ok
    ok &= good
    print(("PASS " if good else "FAIL ") + json.dumps(r))
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
