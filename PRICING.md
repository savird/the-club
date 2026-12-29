# How an order is priced

Approved by the owner on 2026-12-26; the box went from 25% to 10% on 2026-12-29. The server works out every website order with this rule
(`shop.order_totals` in `cfs-backend/app/agent/shop.py`); the site shows the same maths
(`cfs-frontend/src/lib/pricing.ts`). Owners set the member, box and Subscribe & Save percentages and the promo codes
at `/admin/discounts`. Until they save that page, `cfs-backend/data/settings.json` and `promos.json` apply, and the
percentages below are those.

## The rule

1. **Member price.** Each item at its member price (30% off retail today).
2. **Box.** 3 or more items in the order: 10% off what's left.
3. **Subscribe & Save.** Switched on at checkout: a flat 5% off what's left, however many subscriptions the member has.

That gives the **items** line. Then, each worked out on the items line:

4. **Delivery** is free.
5. **Service fee**: 5%.
6. **Driver tip**: 18% to start with; the member can change it.
7. **Tax**: 25.1% (see below). The service fee and tip are not taxed; an accountant should confirm that.

**Total** = items + service fee + tip + tax. Every step is rounded to the cent, half a cent up.

The membership fee ($12 a month or $99 a year) is separate. It is never part of an order and no discount applies to it.

## The PILOT code

Makes the whole order $0: items, service fee, tip and tax. Any signed-in member can use it on any number of
orders. It covers that order only: not the membership fee, and not later Subscribe & Save deliveries.
To turn it off, or add others, use `/admin/discounts`. A code that takes off less than 100% comes off the items line, and
the service fee, tip and tax are worked out on what's left. It can only be used once a bank is connected.

No bank is connected yet, so the website takes only orders that a code makes free.

## Worked examples

| | 1 pack of gummies | Same, subscribed | Gummies + 2 flower | Same, subscribed | Same, with PILOT |
|---|---|---|---|---|---|
| Retail | $30.00 | $30.00 | $106.00 | $106.00 | $106.00 |
| Member price | $21.00 | $21.00 | $74.20 | $74.20 | $74.20 |
| Box, 10% off | – | – | −$7.42 | −$7.42 | −$7.42 |
| Subscribe & Save, 5% off | – | −$1.05 | – | −$3.34 | – |
| **Items** | **$21.00** | **$19.95** | **$66.78** | **$63.44** | **$66.78** |
| PILOT | – | – | – | – | −$66.78 |
| Service fee, 5% | $1.05 | $1.00 | $3.34 | $3.17 | $0.00 |
| Tip, 18% | $3.78 | $3.59 | $12.02 | $11.42 | $0.00 |
| Tax, 25.1% | $5.27 | $5.01 | $16.76 | $15.92 | $0.00 |
| **Total** | **$31.10** | **$29.55** | **$98.90** | **$93.95** | **$0.00** |

## Where the tax rate comes from

Adult-use cannabis sold from a store in Phoenix: 5.6% state + 0.7% Maricopa County + 2.8% city + 16% marijuana
excise tax = 25.1%. Sources: Arizona Department of Revenue rate tables, Table 6, business code 420
([December 2026](https://azdor.gov/sites/default/files/document/TPT_RATETABLE_12012026.pdf), no change in
[January 2027](https://azdor.gov/sites/default/files/document/TPT_RATETABLE_01012027.pdf)) and
[A.R.S. 42-5452](https://www.azleg.gov/ars/42/05452.htm).

Medical patients don't owe the excise tax (9.1% in all). The app doesn't record who is a medical patient, so every
order is taxed as adult use.
