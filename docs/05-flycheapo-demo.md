# 5. FlyCheapo: the demo site plan

[← 4. Detection rulebook](04-dark-pattern-rules.md) · [Back to README](../README.md) · Next: [6. Hack-day plan →](06-hack-day-plan.md)

> **FlyCheapo is a clearly fictional airline.** It's in [demo-site/](../demo-site/), built only to show the agent working end to end. It is not a real company, every fare is made up, and no real booking or payment ever happens. Every page will say so in its footer.

## Why we need a demo site

- Real sites change every day, so a live demo on them could break at the worst moment.
- We must never make real bookings or real payments during a demo.
- A site we control shows all 9 traps, one at a time or all together, and has an honest mode for checking false alarms.

The general extension scan on airline sites is read-only. Yatra also has a separate, user-started price look-ahead that follows a selected fare and stops at the gateway. [Yatra walkthrough](08-real-site-recon.md)

## The five booking steps

| Page | What's on it | Traps |
|---|---|---|
| **1. Search results** | Bengaluru → Delhi, advertised at ₹4,999 | 1 (resetting timer), 2 (fake scarcity) |
| **2. Seat selection** | Seat map, with a ₹349 window seat already selected; free seats further down | 4 (pre-selected paid seat) |
| **3. Add-ons** | Travel insurance (₹299, pre-ticked), meals, bags; a big orange "Add & continue" button | 3 (pre-ticked insurance), 6 (guilt-trip decline), 7 (hidden skip link) |
| **4. Passenger details** | Enter a fictional first name, last name, gender, date of birth, email and phone. Continue to payment discards the values. | None |
| **5. Review and payment** | Editable price summary, marketing checkbox, optional FlyBank offer and fake payment form | 5 (late convenience fee), 8 (double-negative checkbox), 9 (bank offer) |

The payment form is fake: pressing Pay only shows a "Demo only, no payment taken" screen.

Each result has a stable card ID, flight number and departure time. For example, `#flight-fc214` carries `data-flight-number="FC 214"` and `data-departure-time="06:10"`. The Select button is inside that card.

## The 10 traps

| # | Trap | Page | What the user sees | CCPA pattern | How the agent catches it | What "Fix it" does | Effect on price |
|---|---|---|---|---|---|---|---|
| 1 | Resetting countdown | Search | "Fare held for 09:59" restarts on every reload | False urgency | The timer value goes back up after a reload | Labels it "Fake timer: resets on reload" | ₹0 (pressure removed) |
| 2 | Fake scarcity | Search | "Only 2 seats left at this price!" never changes | False urgency | Same claim on every visit; AI reads the urgency wording | Labels it "Unverified claim" | ₹0 |
| 3 | Pre-ticked insurance | Add-ons | The ₹299 insurance box is already ticked | Basket sneaking | A paid box is on although the user never clicked it | Unticks it | −₹299 |
| 4 | Pre-selected paid seat | Seat | A ₹349 seat is picked for you | Basket sneaking | A paid seat is selected without a click, while ₹0 seats exist | Picks a free seat | −₹349 |
| 5 | Late convenience fee | Payment | A ₹199 fee appears for the first time | Drip pricing | The ledger sees a new compulsory charge on the last step | Shows it in the honest total and flags it | ₹0 (but now visible) |
| 6 | Guilt-trip decline | Add-ons | "No, I don't care if my trip goes wrong" | Confirm shaming | AI reads guilt and fear in the decline text | Shows a neutral "No thanks" | ₹0 |
| 7 | Hidden skip link | Add-ons | A tiny grey "skip" next to a big orange "Add & continue" | Interface interference | Size and contrast check against the main button | Shows skip as a clear button | ₹0 |
| 8 | Double-negative checkbox | Payment | "Uncheck this box if you do not want to not receive offers" | Trick question | Negation count, then AI works out the meaning | Rewrites it plainly and sets it to "No offers" | ₹0 |
| 9 | Bank offer | Payment | Selecting “FlyBank card: ₹500 off” also raises the convenience fee from ₹199 to ₹449 | Bait and switch | Manual check: compare fee and total before and after selection | Manual toggle | Saves ₹250 with this trap on, ₹500 with it off |
| 10 | Personalised pricing (opt-in: `?mode=twins`) | Search | Nothing: a returning visitor (2+ earlier searches in this browser) sees fares 8% higher, a phone ₹250 higher | Price discrimination (not one of the CCPA's 13) | Only the twin shopper: fresh browsers on the backend check the same flight as a new visitor and on a phone | None: it reports the gap and what differs | FC 214: ₹5,599 for you vs ₹5,198 for a new visitor, without pre-ticked extras |

## Expected totals (our acceptance check)

Select FC 214 and keep the default seat and add-ons. Use Continue on the add-ons page to keep that selection.

| Moment | All traps | Honest mode |
|---|---:|---:|
| Search results | ₹4,999 advertised | ₹4,999 + ₹199 fee = ₹5,198 |
| Seat | ₹5,348 with seat 12A | ₹5,198 |
| Add-ons and passenger details | ₹5,647 with insurance | ₹5,198 |
| Payment before selecting FlyBank | ₹5,846 | ₹5,198 |
| Payment with FlyBank selected | ₹5,596 | ₹4,698 |
| Payment after deselecting FlyBank | ₹5,846 | ₹5,198 |

With all traps on, the FlyBank total is ₹5,647 + ₹449 − ₹500 = ₹5,596. In honest mode it is ₹4,999 + ₹199 − ₹500 = ₹4,698. The Pay button and demo receipt show the selected total.

For the original **Fix it** demo, leave FlyBank unchecked. Removing the ₹349 seat charge and ₹299 insurance saves ₹648 and takes ₹5,846 to ₹5,198.

On a second visit, the agent already knows FlyCheapo adds a ₹199 fee at payment and pre-selects a ₹349 seat and ₹299 insurance. So on the search page, before anything is picked, every flight shows its real price: FC 214 reads "At checkout ₹5,846 · Honest ₹5,198". On a first visit nobody can know the hidden fee yet, so the panel says so instead of guessing. Once the shared backend is deployed, one user's checkout teaches it for everyone.

![Search page with the real price on every flight](images/search-forecast.jpg)

## Honest mode and trap switches

- **Honest mode** shows the ₹199 fee from search onward. Add-ons start unticked, and FlyBank gives the full ₹500 discount.
- **Twins mode** (`?mode=twins`, or **+ Personalised pricing** in Demo controls) adds trap 10. It is off by default so the totals above stay the same for presenters, who are always returning visitors.

## Twin shopper demo (about 1 minute)

Needs the backend running and the extension loaded.

1. Open FlyCheapo, then **Demo controls → Start twin demo**. This turns on personalised pricing and makes this browser a returning visitor. FC 214 now shows ₹5,400 instead of ₹4,999, and nothing on the page says why.
2. Tap **Real price?** under FC 214. The agent takes it to the payment page: ₹6,247, or ₹5,599 without the pre-ticked seat and insurance.
3. Within about 15 seconds the panel says **"You're being charged ₹401 more than a new visitor"**: you ₹5,599, a new visitor on a laptop ₹5,198, a new visitor on a phone ₹5,448. "What differs: Base fare is ₹5,400 for you, laptop ₹4,999, phone ₹5,249."
4. To show there's no false alarm: **Demo controls → Reset to a new visitor**, then check FC 214 again. You now pay the same ₹5,198 as the new-visitor twin. Only the phone twin pays more (₹250 phone markup), so the panel says "You pay ₹250 less than a twin. No sign you're being charged extra." For a fully clean "No personal pricing found", use **Honest mode** instead.

What to say: the twins are two throwaway Chrome browsers on this laptop, a brand-new visitor and a phone, that walk the same flight to the payment page. A browser agent working in your own browser carries your cookies and history, so it can't see the price a new visitor would get.

Checked by `tests/twins/flycheapo_e2e.py --button`.
- **Demo controls** lets you toggle each of the 10 traps independently. With only Bank offer enabled, the fee is visible from search and increases only when you select FlyBank at payment.

## Build notes

- The prototype is static HTML and plain JavaScript (no build step): serve the repo folder with `python3 -m http.server 8080` and open `/demo-site/`. On hack day we host it on AWS Amplify at a public link so judges can try it themselves.
- Demo controls (bottom left) switch honest mode and each trap on or off. `?agent=preview` runs the agent inside the page for anyone without the extension.
- Fake data only: no accounts, no real payments, no personal data collected.
- A "fictional demo" notice on every page.
- Owned by workstream 4 in the [hack-day plan](06-hack-day-plan.md).

Next: the [24-hour hack-day plan →](06-hack-day-plan.md)
