# Shared interfaces and ownership

Stack: Next.js 15 (`cfs-frontend/`, thin `/api` proxies) and FastAPI (`cfs-backend/`), one Vercel project with two services. State goes through `app/store/kv.py`: Supabase Postgres (see 8), or memory in tests. The iOS driver app is `cfs-ios/`.

Business rules live in plain backend functions. Routes and text commands only parse, call them and word the answer. `admin` is always an entry from `app/store/admins.py`. Functions raise `admins.Refused(status, message)` or `team.TeamError(status, message)`; a role is checked with `admins.check(admin, action)`.

## 1. Admin actions, used by /admin and by text

| What | Function | Owner |
|---|---|---|
| Move an order, assign its driver | `team.change_order(admin, oid, status=, driver_id=, set_driver=, notify=)` | Accounts and Drivers |
| Order list and details | `orders.all_orders()`, `orders.get(oid)` | existing |
| Order hours and daily cap | `pilot.settings()`, `pilot.save(...)`, `pilot.problem()` | existing |
| Team list | `admins.add`, `set_role`, `remove` | existing |
| Shifts, hand-offs, call-backs | `support.go_on`, `go_off`, `hand_off`, `waiting`, plus call-back and shift logic moved out of `api/calls.py` | Admin by Text |

## 2. Drivers (`app/channels/team.py`, owner: Accounts and Drivers)

```python
drivers() -> [{id, name, vehicle, plate}]           # active only, for assignment
list_drivers(admin) -> [driver]                     # includes disabled
async create_driver(admin, *, name, username, password, phone="", vehicle="", plate="", onfleet_id="") -> driver
async update_driver(admin, driver_id, **changes) -> driver
async set_driver_active(admin, driver_id, active) -> driver + {released: [oid], still_out: [oid]}
async set_driver_password(admin, driver_id, password) -> driver
async delete_driver(admin, driver_id) -> {released, still_out}   # 409 while they have an order out
# driver = {id, name, username, phone, vehicle, plate, onfleet, active, created_at, created_by, password_at}
```

Never return, log or text a password or hash. `TeamError` gains an optional `field`. New actions: `drivers.view`, `drivers.manage` (owner and staff). Disabling a driver or changing the password ends that driver's sessions at once.
Admin by text: the approved number is checked first, on every text; the PIN is a second check.
Admin by Text never takes a password by text: it sends a one-time link whose page calls `set_driver_password`.

## 3. Stock (`from app import stock`, owner: Stock and Concierge)

```python
stock.get(product_id) -> {"status": "in_stock" | "out_of_stock" | "unknown", "checkedAt": ISO time | None}   # getStock
stock.table() -> {source, state, checkedAt, rows: [...]}   # match is None: needs a person
stock.set_match(pid, key | None, by) -> bool               # approve; None rejects
stock.set_manual(pid, "in_stock" | "out_of_stock" | None, by)   # in_stock lasts 24 hours
```

Callers check the role: `carts.view` to read, `carts.change` to change.

Bulk read: every product in `GET /data` has `stock: {status, checkedAt}`. The old `in_stock` flag stays and is false for unknown.

| Status | Shown to shoppers as | Add to bag | Place an order |
|---|---|---|---|
| `in_stock` | In stock | yes | yes, rechecked on the server |
| `out_of_stock` | Out of stock | no | no |
| `unknown` | Out of stock (the product stays visible) | no | no |

The user decided on 2026-12-28 that stock we can't confirm reads "Out of stock". After a check fails, shoppers keep the last good reading until it is 2 hours old (the user's choice); after that, or if the menu refuses us or has no match, stock is `unknown`. Orders always need a fresh recheck; only the team sees that word, on `/admin/stock`. A refused order names the item and keeps the bag. A missing `stock` field reads as unknown.
Source: Sol Flower University's menu on the live site (the user has permission from Copperstate Farms' CEO), checked every 30 minutes, until there is an inventory API. `STOCK_SOURCE=off` stops it; `STOCK_SOURCE=catalog` is for local runs and tests. Everywhere but the live site the default is off, so everything reads "Out of stock".

## 4. Cart codes and remote add (`app/channels/support.py`, owner: Stock and Concierge)

```python
support.cart_named(code, admin) -> (cart_id, label)   # TeamError 404 wrong, 410 expired, 429 too many tries
support.change_cart(cart_id, op, product_id, qty)     # op: add | set | remove. 409 unless in stock
```

Codes are 6 characters, work for guests and members, last 2 hours and open one cart. These are the only two functions for this; no copies.

## 5. Ownership

| Agent | Files |
|---|---|
| 1 Accounts and Drivers | `core/{passwords,driver_auth,member_auth}.py`, `store/{drivers,accounts}.py`, `api/{account,driver,drivers,live,onfleet}.py`, `channels/{team,delivery,onfleet}.py`, `data/compliance.json`; frontend sign-in, join, `components/membership/`, `lib/account.ts`, `lib/{member,driver}/session.ts`, `api/{account,driver,admin/drivers}`, `app/admin/{layout,drivers}`, `components/admin/{Shell,Drivers,Deliveries,data}`; `cfs-ios/`; `.env.example`; `VALDRIVER-INSTALL.md` |
| 2 Storefront | `app/page.tsx`, `app/welcome/`, `app/shop/`, `app/checkout/`, `globals.css`, `lib/{stock,data}.ts`, `components/{cart,SiteChrome}.tsx`, `components/shop/` |
| 3 Stock and Concierge | `app/stock/`, `api/{stock,guests,cart,data}.py`, `store/guests.py`, `channels/ordering.py`, `agent/{shop,tools}.py`, cart section of `support.py`; `CallRepButton.tsx`, `components/admin/{GuestCarts,FindCart}.tsx`, the admin Stock page |
| 4 Admin by Text | `channels/{admin_text,support_text,admin_commands,admin_ai,sms_bridge}.py`, `store/{admin_pins,admin_log}.py`, `core/driver_reset.py`, `api/{sms,driver_reset,calls}.py`, shift and call-back sections of `support.py`, the PIN form and driver password page, `test_admin_access.py`, `test_support.py`, README "By text" |
| 5 QA | new test files only |
| Orchestrator | `docs/agents/`, `components/brand.tsx`, `package.json` files, merges |

**Shared, append only (no reordering or reformatting):** `app/main.py`, `api/admin.py`, `store/admins.py` (`ACTIONS`), `components/admin/views.ts`, `vercel.json`, `src/middleware.ts`, `README.md`, `.env.example`. Keep edits to these in their own commit.
**Agreed exceptions:** Stock and Concierge may add code-issuing lines to `api/calls.py` and its 3-line change to `support_text.py`; Accounts and Drivers may change the driver example in `admin_text.py`.

## 6. Store keys (this project's "migrations")

Each agent adds keys under its own prefix and lists them in its report: Accounts and Drivers `club:driver*`, `club:account*`; Stock and Concierge `club:stock*`, `club:guest*`; Admin by Text `club:admin:*`. Keep reading records in their old shape.

## 7. Merging

Order: 1, 3, 2, 4, Supabase, then QA. Branch 1 already contains `agent5/driver-app` (the current iOS app). After each merge the orchestrator runs the checks and the remaining agents rebase onto `val/integration`.

## 8. Supabase (owner: Accounts and Drivers, branch `agent/supabase`)

The user decided on 2026-12-28 to replace Upstash with Supabase: `val-dev` for Preview and Development, `val-prod` for Production.

- `kv.py` keeps its functions and guarantees, so callers don't change. Use only those functions; never query the database from a route.
- Only the backend reads or writes data. Row Level Security is on everywhere and the publishable key can read nothing.
- The browser gets a "something changed" signal through Supabase Realtime and then reads through the existing API. No customer data goes in a signal. A slow poll stays as the fallback.
- The live site stays on Upstash until the user approves the switch. No agent connects to `val-prod` or the live Upstash.

## 9. Driver page at /driver (added 2026-12-29)

- Page: `/driver` and `/driver/*` are bare and open without `SITE_PASSWORD`; everything under `/api/driver` needs a driver sign-in. Site route: `GET /api/driver/road`.
- Backend: `GET /driver/alerts/key`, `POST /driver/{did}/alerts`, `POST /driver/alerts`. Order, Board, Pay and the order statuses are unchanged, so the iOS app still decodes them.
- Keys: `club:driver-push:<driver id>` (alerts while they're online) and `club:driver-push-key` (private signing key, made on first use; if it's lost, drivers allow alerts again).
- The geocoder and router are in `src/lib/roads.ts`, shared with `/api/route`.
