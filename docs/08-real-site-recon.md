# 8. Yatra booking walkthrough

**Yatra is the first site selected for extension support.** The tester reached its payment gateway as a guest without login, signup, OTP or CAPTCHA. The gateway displayed the amount payable before payment authorization.

## Yatra guest checkout

The tester searched for one adult in economy from New Delhi (DEL) to Mumbai (BOM) on 2 December 2026. The selected IndiGo Saver itinerary departed at 17:10 on 6E-2150, connected in South Goa (GOI) to 6E-6360 and arrived at 00:05 the next day. The capture numbers below follow the order of the tester’s screenshots.

**URL evidence.** The address bar in capture 3 shows `secure.yatra.com/checkout-ui/dom2/price/?flightIdCSV=…`. The other captures omit the address bar, including the search, flight list and payment gateway. The headings and button labels below identify the stages where the exact URL is unknown.

| Stage (capture) | Fields and controls | Selection state and price |
|---|---|---|
| Search (1) | Trip Type, From, To, Departure, Return, Traveller & Class and fare type. **Search** runs the query. | One Way and Regular were selected. Non Stop Flights was unchecked. |
| Flight list (1) | 133 results. The selected card showed IndiGo 6E-2150, departure 17:10, arrival 00:05 +1 and one stop. **View Fares** opened the fare options. **Flight Details** was also available. | Listed at ₹9,668, with ₹459 off advertised using FREEFLY. |
| Fare type (2) | The **Fare Options** dialog listed Saver Fare, Flexi Plus and Indigo UpFront, with cancellation and date-change terms. **Book Now** advanced to trip details. | Saver Fare was selected at ₹9,668. Flexi Plus was ₹10,427 and Indigo UpFront was ₹13,868. |
| Your Trip Details (3–4) | The itinerary, fare inclusions and promo codes appeared together. Yatra Prime offered **Add Now**. **Continue** advanced to insurance. | The first itemized summary showed ₹7,228 base fare + ₹2,440 Fee & Surcharges − ₹459 FREEFLY = **₹9,209**. FREEFLY was already applied and removable. Prime advertised zero convenience fee for members. The summary showed no separate convenience-fee amount here. A session timer showed 09:59. |
| Secure Your Trip (5) | Travel Insurance offered **Add Now** for ₹349 and **View more benefits**. **Continue** allowed the tester to move on. | Insurance was offered separately. The summary stayed at ₹9,209. |
| Passenger form (6) | Required markers appeared on Email Address, Phone Number (with country code), First Name & Middle Name, and Gender. Last Name was a separate field. Nationality showed India. Optional controls included Frequent Flyer Number, **Add to saved travellers list** and **I have a GST Number**. | Both checkboxes were unchecked. **Login Now** offered access to saved travellers. The tester continued as a guest at ₹9,209. |
| Review Your Traveller Names (7) | A dialog displayed the entered name with **Edit** and **Confirm**. | The tester could confirm the spelling without an identity challenge. |
| Seats (8–9) | Each leg had its own map and suggested a middle seat. **Let Me Choose** and **Confirm Seats** appeared in each suggestion. Navigation offered **Continue to next Flight**, then **Continue to Meals**, plus **Skip to next section**. | DEL–GOI suggested 30B at ₹488 while the total was still ₹9,209. At the GOI–BOM suggestion (21B, ₹413), the summary included the first ₹488 and showed **₹9,697**. By the meals screen both seats were included, ₹901 in total. The captures show when the charges appeared, but do not show the clicks that accepted them. |
| Meals and baggage (10–11) | Meal cards had **ADD**, with examples from ₹212 to ₹530. **Continue to Baggage** opened baggage options. Examples included Extra Piece ₹900, 3 kg ₹2,247 and 5 kg ₹3,745. The baggage screen offered **Continue**. Both sections had **Skip to next section**. | The summary listed seats as the only add-on throughout these screens. Total **₹10,110**. |
| Convenience on your Trip (12) | IndiGo Fast Forward offered **Add Now @ ₹470**. Airport cabs advertised a ₹99 nonrefundable reservation per trip, with estimated fares of ₹280 and ₹480. The donation was ₹10. **Proceed To Pay** opened a final insurance offer. | Both cab checkboxes and the donation checkbox were empty. The summary still showed ₹10,110. |
| Insurance reminder (13) | **Yes, Secure My Trip for ₹349/traveller** and **Skip for now** appeared in the Protect your trip dialog. | This was the second offer of the ₹349 insurance. The underlying summary still showed ₹10,110. |
| Payment gateway (14) | **Payment Method** opened with UPI selected and **VIEW QR** available. Other tabs included Credit Card, Debit Card, Net Banking, EMI Options, Mobile Wallet and Gift Vouchers. This was the stopping point, before payment authorization. | Payment Details showed Total Flight Price ₹10,570, promocode discount ₹459, and the first separately itemized **Convenience Fee of ₹532**. **You Pay ₹10,643**. |

The last checkout summary showed ₹10,110. The gateway showed ₹10,643, a rise of ₹533. The ₹532 convenience fee accounts for all but ₹1. The gateway’s flight price before discount was ₹10,570, while the earlier fare and seats added to ₹10,569 (₹9,668 + ₹901). The captures do not explain that ₹1 difference.

For extension support, the tester identified passenger name, contact email and phone as details a traveller could supply ahead of time. The form also marked gender as required and displayed a nationality selector. The name-review dialog is a distinct step before seats. The payment gateway is the stopping point for this walkthrough. Authentication during payment authorization was outside its scope.

## Two Yatra look-aheads: what to keep

The look-ahead that runs on Yatra is the background one: `extension/lookahead/core.js` with `extension/lookahead/adapters/yatra.js`. It starts from the results page when you tap **Real price?** on a flight, walks only that flight in a background tab, stops on CAPTCHA, OTP or login, and reports its gateway total.

The single-fare flow in `extension/yatra/` (`session.js`, `page.js`, `flow.js`) followed one fare that the user selected to the gateway, in the same tab. Its popup form and trigger are removed, so nothing in the extension starts it, and only the background look-ahead drives a Yatra checkout. Passenger details come from the Traveller Profile page (`chrome.storage.local['dpb:traveller']`), not from a form in the popup. The flow and its browser test stay as a reference for the port below.

### Port into `lookahead/adapters/yatra.js`

| Step | `extension/yatra/` (reference) | Adapter today |
|---|---|---|
| Gateway quote | `gatewayQuote()` reads only inside the **Payment Details** box that contains **You Pay**. It returns You Pay, Total Flight Price, the promocode discount and the Convenience Fee as separate numbers. `flow.js` accepts the quote after two identical reads 650 ms apart. | `readGateway()` uses the generic `ctx.readPriceLines()`, then the first "You Pay" label on the page, after a fixed 1.5 s wait. It can pick up promo-sidebar amounts or a total that is still loading. |
| Same flight throughout | `identity()` and `gatewayFlight()` check the flight number and departure in **Your Trip Details** and in the gateway's **Booking Summary**. `flightIdCSV` must contain the flight number and stay the same through checkout. | Matches the flight only on the results card. |
| Checkout fare summary | `fareSummary()` reads Base Fare, Fee & Surcharges, Add-ons, Seats, Meals, Baggage, Discounts and Total Amount by label inside the **Fare Summary** box. It sets add-ons to 0 only when base, fees and discount add up to the total. | `fareSummaryLines()` reads only lines rendered as buttons inside that box. |
| Seat suggestion | Handles each leg's suggestion: **Let Me Choose** closes it without taking the seat, and **Skip to next section** comes before **Continue to next Flight / Meals / Baggage**. | Never presses Let Me Choose. Picks **Continue to …** before **Skip to next section**. Keep the adapter's rule of never accepting an extra; port only the dialog handling. |
| Safe clicks | `reachable()` scrolls a control into view and clicks only if `elementFromPoint` lands on it, so a button behind a dialog is never clicked. | Checks visibility only. |
| Scoped buttons | `section(heading, contains)` finds the button inside its own step: Continue in Your Trip Details, Secure Your Trip and Contact Details, Confirm in Review Your Traveller Names, and Skip for now in **Protect your trip**. | Uses `data-sentry-ui-action` ids first, then the first matching Continue or Skip for now anywhere on the page. Port the scoped lookup as the fallback when an id is missing. |
| Passenger fields | `fillGuest()` finds First Name & Middle Name, Last Name, Email Address and Phone Number by their visible labels, and fills nothing unless it finds four distinct editable inputs and a Male or Female choice. | Finds fields by placeholder and input type. A label fallback is optional: the adapter already handles the country code, nationality and genders Yatra doesn't offer. |

Keep the adapter's own handling for verification and blocked pages (`core.js` detects more than `flow.js` does), fare-change notices, stuck detection, pre-selected extras and the results list.

Don't port:

- **Child-tab handoff** (`session.js`): the adapter keeps checkout in the look-ahead tab with `ctx.keepInThisTab()`.
- **Following the user's selected fare**: the background walk prices Yatra's default fare.

After the port, remove `extension/yatra/`, its `content_scripts` entry in `manifest.json`, and the `importScripts` line and `yatra:session` handler in `background.js`. Point `tests/yatra/lookahead.mjs` at the adapter; `tests/yatra/checkout.html` can stay as its fixture.

## Browser test

`tests/yatra/lookahead.mjs` loads the unpacked extension into a fresh Chrome profile, serves `tests/yatra/checkout.html` for every `secure.yatra.com` page (so nothing reaches Yatra), and starts the reference flow directly with a `yatra:start` message. It needs Node.js 18 or newer and Chrome or Chromium 137 or newer (for `Extensions.loadUnpacked`). It was last run with Node.js 24 and Chrome 158.

```bash
node tests/yatra/lookahead.mjs
```

It looks for Chrome in the usual place on macOS and Windows and for `chromium` elsewhere. Set `CHROME_BIN` to use a different browser. The check runs headless by default. Set `HEADED=1` to show the browser instead, for example when headless Chrome quits mid-run on macOS.
