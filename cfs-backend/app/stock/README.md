# Stock

`from app import stock`, then `stock.get(product_id)` gives `{"status", "checkedAt"}`. Status is `in_stock`, `out_of_stock` or `unknown`.

## Where it comes from now (temporary)

Sol Flower University, 2424 W University Dr, Tempe, and no other location. Its menu page (livewithsol.com, on Dutchie's
software) loads products with a query called `FilteredProducts`. The answer has a count for every size (`quantityAvailable`)
without signing in, so nothing is ever put in a cart to find out.

The site's terms of service (updated October 13, 2025; the owner is Copperstate Farms Management II LLC) don't allow
automated use without permission. The user has permission to read it from Copperstate Farms' CEO (December 2026), until
there's a key to their inventory.

On the live site it's on by default. `STOCK_SOURCE=off` turns it off; `STOCK_SOURCE=solflower` turns it on elsewhere.
`CRON_SECRET` must be set, or the 30-minute check is refused and everything reads "Out of stock". Requests carry no
names or details of ours, and tests can't reach the site.

- The whole menu is checked every 30 minutes: about 9 requests, one at a time, 2 seconds apart, and never twice in 10 minutes.
- Placing an order asks again about just those products if the count is over 5 minutes old.
- A check that times out, gets a server error or only part of the menu tries again after 15 seconds, then after 45.
  The check at checkout doesn't: a customer is waiting.
- If it still fails, the owners get one text, and another when checks work again.
- A refusal (HTTP 401, 403, 429, 451, or a CAPTCHA) stops all checks until an owner allows them again at /admin/stock.
- After a failed check, shoppers still see the last good one until it's 2 hours old (the user's decision, December 28,
  2026). An order still needs a fresh answer about its items: if that fails too, it's refused.
- `unknown`: a refusal, a last good check over 2 hours old (45 minutes if checks just stopped running), no match, or no
  count shown.
- To shoppers, `unknown` is out of stock: it's still shown, says "Out of stock", and can't be added or ordered, on the
  website or with Val. Only the team sees "Unknown". So with no source on, the whole shop says "Out of stock".

## Matches and the switch (/admin/stock)

A product is matched only if brand, name, size and category all fit exactly one menu item. Anything else is listed under
"Needs a match" with the closest items to pick from. A person's pick is never changed by a check.

The switch wins over the menu. "In stock" set by hand lasts 24 hours; "Out of stock" lasts until it's cleared.
Pick a brand, a category or a search, then "Select all", to set many at once.

**With no source on, those 24 hours mean the shop runs out every day:** each item goes back to "Out of stock" for shoppers
a day after it was set, unless it's set again. The Stock page lists what ends within 6 hours or already has. The length
is `MANUAL_IN_S` in `service.py`.

## Replacing it with a real inventory feed

Write a class in `sources.py` with `everything()` and `some(refs)`, add it to `SOURCES`, and set `STOCK_SOURCE` to its name.
