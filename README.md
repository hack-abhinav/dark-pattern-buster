# Dark Pattern Buster

**An AI browser agent that catches checkout tricks, undoes them with your OK, and shows the honest price before you pay.**

> [!IMPORTANT]
> **Working MVP prototype.** The organisers withdrew the ideathon's No-Code Rule, so this repo now holds a basic working prototype alongside the plans: the Chrome extension agent, FlyCheapo (the fictional demo airline with 9 traps), and the FastAPI backend. It runs the full demo end to end on a laptop. We keep improving it until Ideation Day, and build the full product at the 24-hour offline hackathon on 1–2 December 2026. [Run it in 2 minutes ↓](#run-the-prototype)

| | |
|---|---|
| **Event** | wHACKiest 2026 · CodeRIT, Ramaiah Institute of Technology |
| **Track** | Track 2 – Beyond the Browser |
| **Team** | Dangling Pointers · RV College of Engineering, Bengaluru |
| **Stage** | Ideathon: working MVP prototype and execution plan |
| **Pitch deck** | [Open the deck](https://docs.google.com/presentation/d/1eQIBH804qREIl9Vjo78zsTjLMRGb4w_3O2SxmFx4Rso/edit?usp=sharing) |
| **Video pitch** | [Watch the pitch](https://youtu.be/MxastKMiJvo) |
| **Live demo** | [Try FlyCheapo with the agent](https://hack-abhinav.github.io/dark-pattern-buster/demo-site/?mode=traps&agent=preview) (no install; AI checks need the backend) |

---

## The problem in 30 seconds

You find a flight for **₹4,999**. At the payment page it costs **₹5,846**, and you never chose the extras.

- **8 in 10** airline passengers in India have faced dark patterns while booking or managing flights ([LocalCircles, Dec 2025](https://m-www.localcircles.com/a/press/page/airline-dark-patterns-survey): 124,000+ responses from 302 districts).
- **80%** said charges that were not shown upfront appeared at final payment "very frequently". **30%** said add-ons were slipped in without their consent "very frequently".
- India's Central Consumer Protection Authority (CCPA) banned **13 dark patterns** in 2023, and in June 2025 told every e-commerce platform to self-audit. But at the moment of payment, nobody checks the checkout for the shopper.

Full problem statement: [docs/01-problem.md](docs/01-problem.md)

## Our solution

Dark Pattern Buster is a Chrome extension that rides along at checkout. On every step it runs one loop:

**Watch → Detect → Explain → Fix → Verify**

In practice: you shop normally → the agent scans each step → it flags and explains tricks → you tap **Fix it** → the honest price is shown → you pay. The agent never pays for you.

### One booking, before and after

| Checkout line | What the site charged | Trick (CCPA dark pattern) | After "Fix it" |
|---|---|---|---|
| Base fare | ₹4,999 | – | ₹4,999 |
| Seat | ₹349: a paid seat was picked for you, though free seats exist | Basket sneaking | ₹0 (free seat) |
| Travel insurance | ₹299: the box was already ticked | Basket sneaking | ₹0 (unticked) |
| Convenience fee | ₹199: shown for the first time at payment | Drip pricing | ₹199 (kept, but shown from the start) |
| **Total** | **₹5,846** | | **₹5,198: ₹648 saved** |

On the same journey it also flags the countdown that resets and the "only 2 seats left" claim (false urgency), the guilt-trip "No" button (confirm shaming), the tiny grey skip link (interface interference) and the confusing double-negative checkbox (trick question).

The overlay's **Honest Price card** then reads: Advertised ₹4,999 · About to pay ₹5,846 · After fix ₹5,198 · **You save ₹648**.

This is the prototype running on FlyCheapo's payment page, before and after one tap on **Fix it**:

| Before: 4 tricks flagged, ₹5,846 | After: the site's own total confirms ₹5,198 |
|---|---|
| ![Payment page before Fix it](docs/images/payment-before-fix.jpg) | ![Payment page after Fix it](docs/images/payment-after-fix.jpg) |

### Key features

- **Live detection, mapped to Indian law:** every finding is tagged with one of the CCPA's 13 dark patterns.
- **Price Ledger:** tracks every rupee added between checkout steps, so late fees and sneaked extras can't hide.
- **One-tap "Fix it":** unticks add-ons, picks the free seat and declines extras, only after you tap.
- **Honest Price card:** advertised vs about-to-pay vs fixed price, checked against the site's own total.
- **Real price before you pick:** every result gets a **Real price?** button. Tap it on the flight you want and the agent walks only that flight through checkout in a background tab, stopping at the payment page to read the site's own total. It never fills payment fields or presses Pay, and hands the tab to you on a CAPTCHA, OTP or login wall. Tap **Continue** next to the real price to jump straight to that payment page with your details already filled in; the panel there flags the extras the site pre-selected so you can remove them before you pay. Once a site's hidden fees and pre-selected extras are known, every result shows its price at checkout and its honest price.
- **Twin shopper:** after a real-price check, the backend opens two throwaway browsers (a brand-new visitor on a laptop, and one on a phone) that walk the same flight to the payment page. If they pay less for the flight itself, the panel says you're being priced personally and shows which line differs. Nothing opens in your browser, and twins never see your cookies or traveller details. Works end to end on FlyCheapo (`?mode=twins`); on Yatra and MakeMyTrip a twin stops at the passenger form for now, and MakeMyTrip usually refuses the twins' automated browsers outright (the panel says so).
- **How late that exact flight has been:** a chip under every result ("~42 min late on average · on time 14% · last 7 days"); hover it for each day. It's that flight number's own history from OpenSky, the free flight-tracking network: its take-off time against the schedule on each of the last 7 days. Never an airline average: with fewer than 3 days of data it says so. Needs a free OpenSky login on the backend. FlyCheapo's flights are fictional, so they show labelled demo data.
- **Traveller Profile:** save passenger details once (up to four travellers, in English or Hindi) from the extension's popup. They stay in your browser and are filled into the airline's passenger form only during a real-price check you started.
- **Voice alerts (ElevenLabs):** spoken warnings in English and Hindi for elderly and low-vision users.
- **Complaint draft:** prepares a complaint for the National Consumer Helpline (1915), with the evidence attached.
- **Never pays for you:** the agent never types payment details and never presses Pay.

## How it fits Track 2: Beyond the Browser

Track 2 asks for browser-based agents that go beyond browsing and search, and make the web smoother and more accessible.

| Track theme | Dark Pattern Buster |
|---|---|
| Browser agents | An agent in the user's own browser that watches, decides and acts at checkout |
| Web automation | Undoes tricks on the page itself: unticks boxes, picks free options, declines extras |
| Accessibility | Plain-English explanations and spoken alerts in English and Hindi |
| Finishing complicated tasks | Turns a confusing multi-step checkout into one honest number before you pay |

## How it works

**Your browser** (Chrome extension: content script, rule engine, overlay) → **FastAPI backend** (on the laptop, or any free Python host) → **Claude API** (AI checks) · **SQLite** (Price Ledger, Fairness Scores) · **local evidence folder** · **ElevenLabs** (voice)

We got no cloud credits, so nothing here needs a paid cloud account. The AWS Lambda template ([backend/template.yaml](backend/template.yaml)) stays as an option for scaling up later.

1. **Capture:** the extension reads each checkout step: prices, checkboxes, buttons, timers and how they look. It skips payment and personal fields.
2. **Detect:** a JavaScript rule engine flags obvious traps in milliseconds: pre-ticked paid boxes, late fees, resetting timers, hidden skip links.
3. **Check:** for subtle cases such as guilt-trip wording or a confusing checkbox, a short text snippet goes to Claude through our backend.
4. **Act:** the overlay explains each trick in plain words. You tap "Fix it" and the agent undoes the ones you approve.
5. **Verify:** the agent re-reads the site's own total, records the saving in the Price Ledger, and ElevenLabs reads out the result.

Full technical blueprint: [docs/03-architecture.md](docs/03-architecture.md) · Detection rulebook: [docs/04-dark-pattern-rules.md](docs/04-dark-pattern-rules.md)

### Tech stack

| Layer | Tools / libraries / APIs | Why we picked it |
|---|---|---|
| Frontend / agent | Chrome Extension (Manifest V3), MutationObserver, shadow-DOM overlay. The prototype is plain JavaScript with no build step; we move it to TypeScript + React on hack day | Runs inside the user's own browser, so sites can't block it as a bot |
| Detection rules | JavaScript heuristics: pre-ticked inputs, timer resets, price jumps, hidden text | Fast, free and works offline for the common traps |
| AI / ML | Claude through the Claude API (default Claude Opus 5.5, set by `CLAUDE_MODEL`); Amazon Bedrock optional; a local fallback when neither is set up | Reads button wording (and, later, screenshots) to catch guilt-trips and double negatives |
| Backend | FastAPI (Python), run on a laptop or any free Python host | No cloud account or credits needed |
| Database / storage | SQLite file, local evidence folder | Price Ledger, site Fairness Scores and look-ahead price checks; evidence screenshots. Zero setup |
| Voice | ElevenLabs text-to-speech | Spoken warnings in English and Hindi |
| Hosting | GitHub Pages | Free hosting for the FlyCheapo demo site |
| Hardware | None | Runs on any laptop with Chrome |

## Run the prototype

You need Google Chrome and Python 3.9 or newer. Nothing to build or install for the extension or the demo site.

**1. Start the FlyCheapo demo site** (from the repo folder):

```bash
python3 -m http.server 8080
```

**2. Load the extension:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension/` folder.

**3. Book a flight:** open <http://localhost:8080/demo-site/> and go through search → seat → add-ons → passenger details → payment. The agent's panel appears on the right. Reload the search page once to catch the fake timer. On the payment page, leave FlyBank unchecked and tap **Fix it**: ₹5,846 drops to ₹5,198. Use **Demo controls** (bottom left) to switch to honest mode or turn single traps on and off.

To see a flight's real price before you pick it, tap **Real price?** under that flight's price on the search page. When it's done, tap **Continue** next to the real price to go to that payment page. On FlyCheapo the look-ahead fills fictional passenger details. On Yatra and MakeMyTrip it uses your **Traveller Profile** (open it from the extension's popup), and without one it stops at the passenger form and asks you. MakeMyTrip asks for a date of birth on some airlines, so save one in the profile.

**Compare group and solo fares on Yatra:** In Chrome on your Mac, open the extension's **Details** under `chrome://extensions`, enable **Allow in Incognito**, and close any Incognito windows. Open **Traveller Profile** and save the two to four adults travelling together. On Yatra's flight results, click **Compare group price** on their flight, select their profiles, and approve the comparison. This feature runs entirely in Chrome.

The extension reads Yatra's final **You Pay** once for everyone together, then once per traveller in fresh Incognito sessions. If Yatra needs you to adjust the search or complete verification, follow the instructions in the quote tab and click **Resume quote** in the comparison. The result shows the together price, the sum of the solo quotes as the **Split estimate**, and the difference. The quotes share the same seat inventory and can change when you book. The extension stops at the payment screen.

**4. Optional: the AI backend.** Rules alone catch 6 of the original 8 traps. For the other two (guilt-trip wording and the double-negative checkbox), run the backend:

```bash
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
```

```bash
cd backend && .venv/bin/uvicorn app.main:app --port 8000
```

With `ANTHROPIC_API_KEY` set it asks Claude through the Claude API (each check is one short request, so a whole hackathon costs cents). Without a key it uses a small local fallback and says so in the panel. Data goes to `backend/data/` (a SQLite file and the evidence folder). Set `ELEVENLABS_API_KEY` for spoken alerts; without it the browser's own voice reads them. To run it somewhere other than localhost, start it on any Python host and paste its URL into the extension's popup.

**No extension?** Open <http://localhost:8080/demo-site/?agent=preview> to run the same agent inside the demo page, or use the hosted copy: <https://hack-abhinav.github.io/dark-pattern-buster/demo-site/?mode=traps&agent=preview>. The hosted copy calls the backend at `http://localhost:8000`, so run the backend on the same laptop (Chrome may ask once to allow local network access); without it, the two AI-checked traps show as "couldn't check".

### Brownie Challenge 3 · Live observability

Start the FastAPI backend from `backend/` with `python -m uvicorn app.main:app --port 8000`. Open [the dashboard](http://localhost:8000/observability) and select **Open FlyCheapo**. This opens the monitored checkout with the in-page agent in a second tab. The backend serves both tabs. The demo works with the local AI fallback and needs no extension or API keys.

1. Choose a flight.
2. Change the selected seat.
3. Continue to add-ons.
4. Change an add-on or decline insurance.
5. Continue to passenger details.

The recent activity table shows a corresponding request within about two seconds while the dashboard is visible. You can continue to review payment and complete the fictional booking. To see an error, open [this invalid site-profile request](http://localhost:8000/site-info?site=invalid%2Fdomain). The existing API rejects it with HTTP 400, which appears in the table and the failed-request count.

Requests per minute counts arrivals over the last 60 seconds. The error rate and latency use completed responses from that window. Responses with HTTP 4xx or 5xx count as failures. P95 uses the nearest rank. Active devices are estimated from distinct browser cookies or, for other API clients, a process-keyed hash of the peer address and user agent observed in the last five minutes. The dashboard shows route templates and fixed action labels. It keeps no request bodies or query strings. Dashboard polling, API documentation, CORS preflights and demo assets are excluded from traffic.

Run the evaluation with a single Uvicorn worker from the full checkout. Metrics are held in memory for 15 minutes and reset when the worker restarts.

**Tests:** `cd backend && .venv/bin/python -m pytest`.

**Twin shopper + delays, end to end** (real Chrome with the extension, FlyCheapo on port 8080, backend on port 8000): `backend/.venv/bin/python tests/twins/flycheapo_e2e.py` and `... --honest`. The twins use Google Chrome (`CHROME_BIN` to change it), headless; set `DPB_TWIN_HEADLESS=0` if your Chrome quits headless runs. For per-flight delays on real airlines, create a free OpenSky account and set `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET` before starting the backend; OpenSky's data is for non-commercial use.

**Yatra browser tests**, run from the repo root with Node.js 18+ and Chrome or Chromium 137+:

- `node tests/lookahead/yatra.mjs` checks single and group quotes through the Yatra checkout fixture.
- `node --test tests/lookahead/group-quotes.test.mjs` checks the group queue, quote matching, and Incognito isolation rules.
- `node tests/yatra/lookahead.mjs` checks the single-fare flow in `extension/yatra/`, kept as the reference for that adapter. See [the Yatra walkthrough and browser test](docs/08-real-site-recon.md#browser-test).

The browser tests replay local checkout fixtures and never contact Yatra. Set `CHROME_BIN` if Chrome isn't in its usual place, and `HEADED=1` if headless Chrome quits mid-run.

**MakeMyTrip browser test:** `backend/.venv/bin/python tests/twins/makemytrip_checkpoint.py` walks IX-1979 through a local copy of MakeMyTrip's results, review and payment pages (`tests/lookahead/makemytrip.html`), then runs a twin and compares the two. It never contacts MakeMyTrip. See [the MakeMyTrip walkthrough](docs/09-makemytrip-recon.md).

### What the prototype does today

| Part | Status |
|---|---|
| Detection on FlyCheapo | ✅ The original 8 traps (6 by rules, 2 by AI). Trap 9, the FlyBank fee change, isn't detected yet: check it by hand |
| Honest mode | Should show zero findings on all five steps |
| Price Ledger + Honest Price card | ✅ Tracks every price line across steps; ₹5,846 → ₹5,198 |
| Real price on the flight list | ✅ After one checkout, each flight shows "At checkout ₹5,846 · Honest ₹5,198" before you pick ([screenshot](docs/images/search-forecast.jpg)) |
| Look-ahead ("Real price?") | ✅ FlyCheapo, Yatra and MakeMyTrip: walks the flight you tap to the payment page in a background tab and reads the site's own total. **Continue** opens that payment page, with pre-selected extras flagged |
| Traveller Profile | ✅ Up to four travellers, English and Hindi, saved only in the browser after consent |
| Shared price stats | ✅ `POST /lookahead-result` stores anonymised price lines (no passenger details) and builds each site's fee and discount profile in SQLite |
| Fix it + verify + undo | ✅ Uses the page's own controls, then checks the site's own total |
| Voice alerts | ✅ English and Hindi (ElevenLabs through the backend, browser voice as fallback) |
| Complaint draft + evidence | ✅ Draft text, anonymised ledger download, screenshot in the extension |
| Read-only check on any site | ✅ From the extension's popup; changes nothing |
| Backend without cloud credits | ✅ Claude API or local fallback, SQLite storage, local evidence; AWS template kept as an option |
| More real sites, TypeScript + React port, Chrome side panel | Next, on hack day |

## Why it's new

Most tools stop at a warning. **Dark Pattern Buster acts at the moment of payment: it finds the trick, undoes it with your consent, and proves the price went down.**

India has already put real effort into spotting dark patterns. The Department of Consumer Affairs ran the [Dark Patterns Buster Hackathon (DPBH-2023)](https://news.careers360.com/iit-bhu-hosts-third-round-of-dark-patterns-buster-hackathon-500-students-participates/amp) with IIT (BHU), where 40,000+ registered students built tools to detect the 13 patterns. The government's [Jagriti app](https://pib.gov.in/PressReleasePage.aspx?PRID=2086980) lets people report a suspicious URL as a complaint to the CCPA. These tools flag or report. None of them fixes the checkout before you pay.

| Capability | Dark Pattern Buster | Ad blockers | Price-comparison sites | Research scanners | Consumer helpline |
|---|---|---|---|---|---|
| Works live at checkout | ✅ | Partly | ❌ | ❌ | ❌ |
| Finds hidden fees | ✅ | ❌ | ❌ | Partly | ❌ |
| Undoes tricks for you | ✅ | ❌ | ❌ | ❌ | ❌ |
| Maps to Indian law (CCPA) | ✅ | ❌ | ❌ | ❌ | ✅ |
| Drafts a complaint | ✅ | ❌ | ❌ | ❌ | Manual |
| Voice / accessibility | ✅ | ❌ | ❌ | ❌ | ❌ |

## Hack-day plan: the MVP in 24 hours

The prototype in this repo already covers the core of this list. On 1–2 December we harden and extend it:

- A Chrome extension with an overlay panel
- **FlyCheapo**, a clearly fictional airline site with 9 built-in traps, plus an "honest mode" with none to test for false alarms
- Rule + AI detection for 6–8 dark patterns
- The Price Ledger, fix actions and the Honest Price card
- A voice alert and a complaint draft

**Timeline:** kick-off (H0–H1) → foundations (H1–H6) → all 8 traps (H6–H12) → fix and verify (H12–H17) → harden (H17–H21) → rehearse and pitch (H21–H24). Four workstreams run in parallel: extension core, overlay and voice, cloud and AI, and FlyCheapo and demo.

**The demo counts as done when:** all 8 traps are flagged with their CCPA names; one tap takes the total from ₹5,846 to ₹5,198 and the site's own total confirms it; honest mode shows zero findings; and the agent never touches payment.

Details: [docs/05-flycheapo-demo.md](docs/05-flycheapo-demo.md) · [docs/06-hack-day-plan.md](docs/06-hack-day-plan.md)

## Impact, feasibility and business model

- **Impact:** ₹648 saved on one ₹4,999 booking, about 13% of the advertised fare. The same engine works for food delivery, e-commerce, tickets and subscriptions.
- **Feasibility:** proven Chrome extension APIs, one demo site, 6–8 patterns, and near-zero cost: no cloud account, cents of Claude API use, and the ElevenLabs free tier.
- **Business:** free for shoppers, with Pro at ₹49/month. Platforms pay for "Fair Checkout Audit" reports that support the CCPA's self-audit advisory, and a Fairness Score API.

Details: [docs/07-business-and-impact.md](docs/07-business-and-impact.md)

## What's in this repo

| Path | What's inside |
|---|---|
| [extension/](extension/) | The Chrome extension. `agent/` holds the agent: page snapshot, rule engine, Price Ledger, AI checks, Fix it, overlay. `lookahead/` holds the look-ahead and its FlyCheapo, Yatra and MakeMyTrip adapters. `profile.html` is the Traveller Profile page. `yatra/` is the single-fare Yatra flow, kept as the reference for the Yatra adapter |
| [tests/](tests/) | Browser tests that replay local copies of Yatra's and MakeMyTrip's checkouts |
| [demo-site/](demo-site/) | FlyCheapo, the fictional airline with 9 switchable traps and an honest mode |
| [backend/](backend/) | FastAPI: Claude checks, ElevenLabs voice, SQLite storage, local evidence, optional AWS template, tests |
| [docs/01-problem.md](docs/01-problem.md) | The problem, survey numbers, Indian rules and gaps in today's options |
| [docs/02-solution.md](docs/02-solution.md) | Features, user flow, overlay design and design principles |
| [docs/03-architecture.md](docs/03-architecture.md) | Components, data flow, data we store, privacy and sponsor tech |
| [docs/04-dark-pattern-rules.md](docs/04-dark-pattern-rules.md) | All 13 CCPA dark patterns: what we look for and what "Fix it" does |
| [docs/05-flycheapo-demo.md](docs/05-flycheapo-demo.md) | The fictional demo airline: pages, 9 traps and expected totals |
| [docs/06-hack-day-plan.md](docs/06-hack-day-plan.md) | 24-hour timeline, workstreams, checkpoints, demo script, risks and fallbacks |
| [docs/07-business-and-impact.md](docs/07-business-and-impact.md) | Impact, feasibility, revenue, go-to-market and roadmap |
| [docs/08-real-site-recon.md](docs/08-real-site-recon.md) | Yatra guest checkout from flight search to the payment gateway |
| [docs/09-makemytrip-recon.md](docs/09-makemytrip-recon.md) | MakeMyTrip guest checkout from flight search to the payment page |

<!-- whack:readme:start:sites -->
## What it does and where it runs

Catches checkout dark patterns, undoes them with your OK, and shows the honest price before you pay. ([`extension/manifest.json`](extension/manifest.json))

Automatic content-script matches in [`extension/manifest.json`](extension/manifest.json):

- `http://127.0.0.1/demo-site/*`
- `http://localhost/demo-site/*`
- `https://*.yatra.com/*`
- `https://flight.yatra.com/*`
- `https://hack-abhinav.github.io/dark-pattern-buster/demo-site/*`
- `https://payments.makemytrip.com/*`
- `https://secure.yatra.com/*`
- `https://www.makemytrip.com/flight/*`

Site-specific adapters are in [`extension/lookahead/adapters/flycheapo.js`](extension/lookahead/adapters/flycheapo.js), [`extension/lookahead/adapters/makemytrip.js`](extension/lookahead/adapters/makemytrip.js), [`extension/lookahead/adapters/yatra.js`](extension/lookahead/adapters/yatra.js).
<!-- whack:readme:end:sites -->

<!-- whack:readme:start:permissions -->
## Permissions and why

Declared in [`extension/manifest.json`](extension/manifest.json):

- `storage` — Persists extension data in the browser
- `activeTab` — Temporary access to the current tab when the user invokes the extension
- `scripting` — Injects packaged scripts into pages the extension may access

Host access declared in [`extension/manifest.json`](extension/manifest.json): `http://127.0.0.1/*`, `http://localhost/*`, `https://*.execute-api.amazonaws.com/*`, `https://flight.yatra.com/*`, `https://payments.makemytrip.com/*`, `https://secure.yatra.com/*`, `https://www.makemytrip.com/*`.
<!-- whack:readme:end:permissions -->

<!-- whack:readme:start:models -->
## Models

- `claude-opus-5-5` ([`backend/app/analysis.py`](backend/app/analysis.py))

- `anthropic` ([`backend/requirements.txt`](backend/requirements.txt))
<!-- whack:readme:end:models -->

<!-- whack:readme:start:training-inference -->
## Training and inference

- `POST /analyse` ([`backend/app/main.py`](backend/app/main.py))
<!-- whack:readme:end:training-inference -->

<!-- whack:readme:start:security-compliance -->
## Security and compliance

- It acts only on elements the agent found and the user approved. ([`docs/03-architecture.md`](docs/03-architecture.md))
- It uses the page's own controls: unticks the box, picks the ₹0 seat, clicks "Remove" or "Skip". It never rewrites prices on the page. ([`docs/03-architecture.md`](docs/03-architecture.md))
- After each fix it re-reads the total. If the total didn't change as expected, it stops and tells the user. ([`docs/03-architecture.md`](docs/03-architecture.md))
- Local first: rules run in the browser. Wording checks send a short control label, its type, and the checkout stage. ([`docs/03-architecture.md`](docs/03-architecture.md))
<!-- whack:readme:end:security-compliance -->

<!-- whack:readme:start:data-handling -->
## Data handling

- Uses `sqlite3` for storage ([`backend/app/store.py`](backend/app/store.py))

Browser-side storage is enabled in [`extension/manifest.json`](extension/manifest.json). Local writes are implemented in [`extension/popup.js`](extension/popup.js), [`extension/profile.js`](extension/profile.js).
<!-- whack:readme:end:data-handling -->

<!-- whack:readme:start:api -->
## API endpoints

- `GET /health` ([`backend/app/main.py`](backend/app/main.py))
- `POST /analyse` ([`backend/app/main.py`](backend/app/main.py))
- `GET /site-info` ([`backend/app/main.py`](backend/app/main.py))
- `POST /speak` ([`backend/app/main.py`](backend/app/main.py))
- `POST /ledger-summary` ([`backend/app/main.py`](backend/app/main.py))
- `POST /lookahead-result` ([`backend/app/main.py`](backend/app/main.py))
- `POST /delays` ([`backend/app/main.py`](backend/app/main.py))
- `POST /twins` ([`backend/app/main.py`](backend/app/main.py))
<!-- whack:readme:end:api -->

<!-- whack:readme:start:configuration -->
## Configuration

- `DPB_AI` ([`backend/app/analysis.py`](backend/app/analysis.py))
- `DPB_USE_BEDROCK` ([`backend/app/analysis.py`](backend/app/analysis.py))
- `ANTHROPIC_API_KEY` ([`backend/app/analysis.py`](backend/app/analysis.py))
- `ANTHROPIC_AUTH_TOKEN` ([`backend/app/analysis.py`](backend/app/analysis.py))
- `AWS_REGION` ([`backend/app/analysis.py`](backend/app/analysis.py))
- `AWS_DEFAULT_REGION` ([`backend/app/analysis.py`](backend/app/analysis.py))
- `CLAUDE_MODEL` ([`backend/app/analysis.py`](backend/app/analysis.py))
- `BEDROCK_MODEL_ID` ([`backend/app/analysis.py`](backend/app/analysis.py))
<!-- whack:readme:end:configuration -->

<!-- whack:readme:start:deployment -->
## Deployment

Serverless deployment configuration is in [`backend/template.yaml`](backend/template.yaml).
<!-- whack:readme:end:deployment -->

## Team Dangling Pointers

RV College of Engineering, Bengaluru

| # | Member |
|---|---|
| 1 | Sharath Shivaraju (Lead) |
| 2 | Srirangam Abhinav |
| 3 | Sanvi Banninthaya |
| 4 | Yugandhara Mohite |

## Sources

- [LocalCircles: airline dark patterns survey (Dec 2025)](https://m-www.localcircles.com/a/press/page/airline-dark-patterns-survey)
- [Lok Sabha answer listing the 13 dark patterns in the CCPA's 2023 Guidelines](https://eparlib.sansad.in/bitstream/123456789/2997047/1/AU472_qZUfeo.pdf)
- [CCPA advisory on self-audits, 5 June 2025 (News On AIR)](https://www.newsonair.gov.in/central-consumer-protection-authority-advises-all-e-commerce-platforms-to-not-engage-in-deceptive-unfair-trade-practice)
- [Jagriti app and dashboard (PIB)](https://pib.gov.in/PressReleasePage.aspx?PRID=2086980)
- [Dark Patterns Buster Hackathon 2023 (Careers360)](https://news.careers360.com/iit-bhu-hosts-third-round-of-dark-patterns-buster-hackathon-500-students-participates/amp)
- [National Consumer Helpline](https://consumerhelpline.gov.in)

---

**Fix it, before you pay.**
