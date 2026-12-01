# 9. MakeMyTrip booking walkthrough

**MakeMyTrip is the second real site with look-ahead support.** On 2 December 2026 a guest (no login) walked one flight from the search page to the payment page. The walk used made-up traveller details and stopped on the payment page without paying. `extension/lookahead/adapters/makemytrip.js` follows the same path.

## The walk

The search was one adult in economy from New Delhi (DEL) to Mumbai (BOM) on 15 December 2026:
`https://www.makemytrip.com/flight/search?itinerary=DEL-BOM-15/12/2026&tripType=O&paxType=A-1_C-0_I-0&intl=false&cabinClass=E`.
The flight was Air India Express IX-1979 | IX-1262, departing 07:45 and arriving 16:30, with one stop in Jodhpur.

| Stage | What is on the page | Price |
|---|---|---|
| Results | Each card is a `.flightCard__mainRow` with the airline in `.flightCard__airlineHeading`, the flight numbers in `.flightCard__airlineSub` ("IX-1979 \| IX-1262"), the times in `.flightCard__time` and the price in `.fareBlock__fareValue`. **VIEW PRICES** is `button.flightCard__viewFares`. The list is virtualised: only cards near the screen exist in the page. | ₹6,557 |
| Fare options | Opens inside the card. Each fare (VALUE ₹6,557, FLEX ₹7,921, MMT SPECIAL ₹8,146) has an unticked **Add Price Drop Protection at ₹299** box and its own **BOOK NOW**. BOOK NOW calls `window.open('/flight/reviewDetails/?rKey=…&crId=…')`. | VALUE ₹6,557 |
| Complete your booking (`/flight/reviewDetails/`) | A single page that changes in place. It shows the itinerary (`#JOURNEY_SECTION`, "IX 1979", "07:45") and a fare-upgrade list, with **Your Selection** ticked and MMT Regular, MMT Premium, FlexiFly, Zero Cancellation (₹1,939) and Free Date Change (₹567) unticked. **Trip Secure** costs ₹349 per traveller, with Yes and No both unanswered. The Fare Summary (`section.fareSummary`) has Base Fare ₹4,665, Taxes and Surcharges ₹1,892 and Total Amount ₹6,557. | ₹6,557 |
| Traveller form | **+ ADD NEW ADULT** opens First & Middle Name, Last Name, MALE / FEMALE radios and the optional per-traveller mobile and email. For this airline it also asks for **Date of birth**: three react-select dropdowns (Date "15", Month "Jun", Year "1990"). Below are the contact details (Country Code "India(91)", Mobile No, Email). A **Confirm and save billing details to your profile** box is required, and the state is pre-filled from the visitor's location. The fields keep a value only on blur. Focusing **Email** opens an empty, see-through layer over the whole page (`.transparentOverlay`, for email suggestions) that stays until something else is clicked. Some airlines (Alliance Air 9I-711, DEL–DHM) also require **Nationality**, a react-select that is empty at first, despite the note "Indian nationality is selected by default". | ₹6,557 |
| Upsell popup | After CONTINUE: "It seems you haven't opted for Free Date Change ₹567", with **I'll pass this time** and **ADD FREE DATE CHANGE**. | ₹6,557 |
| Seats, Meals, Baggage | Tabs on the same page. Each leg suggests a seat ("21C (Aisle) - ₹375") with **YES, PLEASE** and **No, Let Me Choose**. CONTINUE moves to leg 2, then meals (**ADD** on each), baggage, then add-ons (Flight Delay Insurance, Airport Services, Baggage Courier). "I understand and agree with the Fare Rules…" is already ticked. | ₹6,557 |
| Review Trip Details | **Proceed to pay** opens this popup with the flight, times and traveller, and **Confirm & continue**. | ₹6,557 |
| Payment (`payments.makemytrip.com/checkout/?id=…`) | Shows the trip ("7:45 AM → 4:30 PM") and offers Flight Delay Protection at ₹279 per person. Payment options are UPI, cards, EMI, net banking, Pay Later and gift cards. Price box: `[data-testid="fare-summary-total-due-amount"]`, with rows `[data-testid="fare-summary-breakup-row"]`. | **Total Due ₹7,002** = Fare ₹6,557 + **Convenience Fee ₹445** |

The ₹445 convenience fee first appears on the payment page. Until then every page showed ₹6,557, which is a drip-pricing pattern.

## What the adapter does

- **Results:** lists every rendered card with id `IX-1979@07:45`, using the first flight number and the departure time. To find the tapped flight in the look-ahead tab, it scrolls a screen at a time. Because the look-ahead tab is never on screen, Chrome fires no scroll event there, so the adapter dispatches one itself.
- **Fare:** keeps the first fare, the one the card advertises, and never ticks Price Drop Protection.
- **Traveller form:** fills it from the saved Traveller Profile. That covers name, Male or Female (MakeMyTrip offers only these, so for any other answer the user picks), date of birth when asked, mobile and email. It picks Nationality from the profile (India unless the profile says otherwise) when the form asks, and checks that each dropdown shows what it picked. It answers Trip Secure **No** and ticks the required billing box. If the see-through layer covers CONTINUE, it clicks the layer to close it, as a person would. Grey or labelled overlays are waited for, never clicked away. Without a profile it stops here ("needs_user") with the Fare Summary prices, the same checkpoint Yatra uses for the twin shopper.
- **Popups and extras:** presses **I'll pass this time** on upsells, uses the site's own CONTINUE through seats, meals, baggage and add-ons, and presses **Confirm & continue** on the trip review. It never presses YES, PLEASE, ADD or Add Now. A seat or other extra that still ends up in the price was added by the site, so it is flagged as pre-selected.
- **Payment:** reads Total Due and its rows until two reads agree, checks that the departure on the page is the flight it followed, and stops. Nothing on that page is touched.
- **Flight checks:** the itinerary on the review page must name the flight number and departure, and the trip review and payment page must show the departure.

`lookahead/core.js` `fill()` now also sends `focusin`/`focusout`. MakeMyTrip's fields save their value on blur, and a look-ahead tab never has focus, so `blur()` alone fires nothing.

## Twin shopper on MakeMyTrip

MakeMyTrip refuses automated browsers. The twin shopper's throwaway Chrome is driven over DevTools (`navigator.webdriver` is true), and it got a blank page reading only "200-OK" instead of results; the homepage did not load at all. The adapter treats that page like an "unusual activity" page. The twin stops with a clear reason, and the panel reports that the comparison could not be made. The extension does not try to get around the check. Your own look-ahead runs in your normal Chrome, where MakeMyTrip serves the pages normally.

## Browser test

`backend/.venv/bin/python tests/twins/makemytrip_checkpoint.py` loads the extension into a fresh Chrome and serves `tests/lookahead/makemytrip.html` for every MakeMyTrip page. DNS is off, so nothing reaches MakeMyTrip. It checks:

- `real` and `labels` (payment page without its test ids): Total Due ₹7,377 = Fare ₹6,932 + Convenience Fee ₹445. The ₹375 seat the fixture's site adds on leg 2 is flagged as pre-selected, and the traveller-form checkpoint is ₹6,557.
- `mismatch`: checkout opens another flight, and the look-ahead stops and says so.
- A twin with no profile stops at the traveller form with ₹6,557, and `compare()` returns "same" at "Traveller details".

Any click on an optional extra in the fixture (YES, PLEASE, ADD, Trip Secure Yes, Price Drop Protection, Free Date Change) throws a page error, and the test fails on page errors.
