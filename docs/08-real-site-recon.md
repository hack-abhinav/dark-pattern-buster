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

## Running the look-ahead

1. Load the unpacked extension and open the **Fare Options** dialog for a single adult on a domestic Yatra flight. Select the fare you want to price. The extension can also start on that fare’s **Your Trip Details** screen.
2. Open the extension popup. Leave **Include Yatra’s suggested paid seats** unchecked to skip them, or enable it to include the suggestions for each leg. The flow skips optional insurance, meals, baggage and other upsells. Add-ons already included in the fare summary carry through to the quote.
3. Optionally supply guest details for this run in the popup, then select **Look ahead to final price**. With those fields blank, enter the passenger details and confirm the name on Yatra. The flow resumes at the seat map. Supplied details stay in the extension’s browser-session storage until used or the run ends. The extension enters them into the matching Yatra guest form.
4. At the gateway, read the quote in the **Yatra price look-ahead** panel. The extension checks the flight number and departure against Booking Summary and reads **You Pay** from Payment Details. The checkout breakdown explains charges already included in the gateway flight price. **Stop look-ahead** ends an active run.

The adapter follows Yatra’s booking controls in the current tab or in a checkout tab opened by Yatra. If the browser blocks the checkout popup and Fare Options stays open, select **Book Now** on Yatra. When checkout opens in a child tab, the quote also appears in the original fare tab. The adapter recognizes the domestic checkout URL captured above and English labels from this walkthrough. It pauses on an unrecognized itinerary or step and stops on a verification challenge. At the gateway it only reads the quote. A live run against the current booking UI still needs verification.

The browser regression check loads the unpacked extension in an isolated Chrome profile and replays the walkthrough locally. Run `node tests/yatra/lookahead.mjs` from the repo root with a recent Chromium or Chrome and Node.js. Set `CHROME_BIN` to the browser executable if it is outside the default location.
