# Val — demo (visual pass)

Members-only cannabis concierge demo. This pass covers the design and every page in the brief. Val, the concierge, is a live Claude agent (`claude-sonnet-5-5`, streamed, with tool use) behind `/api/val`. Put `ANTHROPIC_API_KEY` in `.env.local` (see `.env.example`); without a key the chat falls back to a scripted offline demo.

## Layout

| Folder | What's in it |
|---|---|
| `cfs-frontend/` | The Next.js site: pages, components, the voice routes (`/api/val/tts`, `/api/val/stt`, Deepgram) and thin API routes that proxy to the backend. Also the Playwright scripts in `cfs-frontend/scripts/`. |
| `cfs-backend/` | The Python (FastAPI) backend: Val the agent, orders, carts, calls, texting, ID checks, and the shop's data (`cfs-backend/data/`), served at `GET /data`. |
| repo root | Shared config: one `.env.local` for both sides, `vercel.json`, `render.yaml`, `scripts/demo-up.sh`, and a `package.json` with the commands below. |

The site gets its catalog, members, settings and compliance data from the backend (`GET /data`) on each request (kept in memory for a minute), so **the backend must be running for the site to load**.

## Run

```bash
npm --prefix cfs-frontend install
npm run agent:setup   # once: creates cfs-backend/.venv and installs requirements
npm run agent         # the backend on http://127.0.0.1:8100 (auto-reloads)
npm run dev           # the site on http://localhost:3000
```

The age gate shows on first visit. Add `?gate` to any URL to show it again, or, on localhost only, `?nogate` to skip it (for the browser tests and screen recordings).

## Pages

| Route | What it shows |
|---|---|
| `/` | Age gate, hero, how it works, member benefits, image break, plans |
| `/come-back-later` | Where "No" on the age gate goes |
| `/join` | Five steps: Account, Age and ID, Medical card (upload or telehealth), Bank, Plan, then Val's welcome |
| `/shop` | Product grid (20 products) with category tabs, search, filters and sort. Cart drawer from the header, "Show phone" simulated text panel, floating "Ask Val" chat window |
| `/shop/[id]` | Product page: gallery, specs, about this item, buy box (quantity, add to cart, buy now), members also bought, member reviews |
| `/checkout` | One-page checkout: address, delivery window, bank, items, Make this monthly, tip selector, totals |
| `/orders/[id]` | Status steps, mock map with a moving dot, driver card, tip editor |
| `/account` | Profile, past orders, the likes and dislikes Val reads |
| `/account/subscriptions` | Monthly box with bundle pricing, next delivery, Edit / Skip a month / Pause |

## Where things live

- Design tokens: `cfs-frontend/src/app/globals.css` (colours, type, radii, motion)
- Demo data (fictional): `cfs-frontend/src/lib/data.ts`. Field names match the brief's `catalog.json` spec.
- Price display ("member ledger"): `cfs-frontend/src/components/Ledger.tsx`
- Product placeholder art: `cfs-frontend/src/components/ProductArt.tsx`
- Photo credits: `public/img/CREDITS.md`

`cfs-frontend/scripts/shoot.mjs` captures every page at 1440 and 390 px with Playwright, using your installed Chrome.

## The concierge agent (Python)

Val runs in the Python backend, `cfs-backend/`. The site's `/api/val` route only proxies to it (see Run above).

The key is read from the environment (`ANTHROPIC_API_KEY` or `ANTHROPIC_KEY`), loaded from the repo root's `.env.local` or `.env`. See `.env.example`.

- `cfs-backend/main.py`: the entry point (`uvicorn main:app`, and Vercel's). The app is built in `app/main.py`.
- `cfs-backend/app/api/`: the HTTP routes, one file per area: `chat.py` (`POST /chat`, `GET /health`), `data.py` (`GET /data` and one route per data file), `cart.py`, `orders.py`, `calls.py`, `sms.py` (texting controls and webhooks), `verify.py` (ID checks) and `admin.py` (the team's dashboard; every route checks the admin's session and role).
- `cfs-backend/app/agent/`: Val. `turn.py` runs the streaming tool-use loop on `claude-sonnet-5-5` and yields newline-delimited JSON events (`cfs-frontend/src/lib/agent/events.ts`). `tools.py` holds the brief's tools (`search_catalog`, `get_product`, `add_to_cart`, `remove_from_cart`, `update_quantity`, `view_cart`, `get_member_profile`, `get_bundles`) plus `show_products`, `go_to_checkout`, `send_text` and `suggest_replies`. `shop.py` does catalog search, cart totals, bundles and purchase limits (the model never does the maths), `prompt.py` the persona and rules, and `verify.py` the ID and medical card reads.
- `cfs-backend/app/channels/`: texting (`sms_bridge.py`, with iMessage, Twilio and Sendblue) and calls to a person (`rep_call.py`, the only place calls are placed). `cfs-backend/tests/` runs whole calls against a stand-in phone service.
- `cfs-backend/app/store/`: carts, orders and the call log, in Supabase Postgres when `POSTGRES_URL` is set, otherwise in memory (refused on Vercel). The tables are in `supabase/migrations/`; backups and the move from the old store are in `docs/SUPABASE.md`. `realtime.py` tells open pages that something changed. Only the backend touches the store; the admin goes through it too.
- `cfs-backend/app/core/config.py`: settings, loaded from the repo root's `.env.local`.
- `cfs-backend/data/*.json`: the catalog, bundles, members, persona, purchase limits, tax rate and delivery compliance data. The backend owns them and serves them at `GET /data`; the site fetches them from there.

Nothing Val says is written into the site: the greeting, every reply and the suggestion chips all come from the agent. The browser keeps the transcript and sends it back unchanged each turn, with the current cart.

## Team access

Customers and the Val team use the same number. The approved list (`cfs-backend/app/store/admins.py`) decides who gets staff controls, and it's checked on every admin text and dashboard request, so removing a number ends its access right away.

- **First owner:** set `VAL_OWNER_PHONES`. Owners add and remove everyone else at `/admin/team`.
- **Roles:** `ACTIONS` in `admins.py` lists every staff action and who may do it. Staff do everything on orders, carts, calls, payments and deliveries; owners also manage the list and the order hours.
- **Dashboard:** sign in at `/admin` with an approved number and the code Val texts to it. Add a view with a page under `cfs-frontend/src/app/admin/` and a line in `cfs-frontend/src/components/admin/views.ts`.
- **By text:** each person sets their own PIN at `/admin/pin`, then texts `admin` and the PIN. `help` lists the commands and plain English works too. `exit`, or 15 minutes without a text, ends it; 5 wrong PINs lock it for 30 minutes.
  - Anything that deletes, cancels, disables, charges, refunds or messages someone is summed up first and needs `YES` (one use, 5 minutes). Every action is logged with before and after: text `log` (owners).
  - Add commands in `cfs-backend/app/channels/admin_commands.py` or `support_text.py`, calling the same functions as `/admin`. The PIN, YES and "which one?" steps are in `admin_text.py`, and lookups by name are in `admin_find.py`. `admin_ai.py` only suggests a command for wording the patterns miss; it never runs one.
  - Driver passwords are never texted: `reset password for Marcus` replies with a one-time link to `/driver-password`, good for 30 minutes.
- **Order hours and daily cap:** owners set them at `/admin/hours`; unset means no limit. Every new order goes through `cfs-backend/app/store/pilot.py`, which refuses it outside the limits. Everything else keeps working.
- **Customer accounts:** a username and password, chosen on `/join` before the ID check. Only a scrypt hash is saved (`cfs-backend/app/core/passwords.py`). "Forgot your password" texts a code to the account's number; customers from before passwords use the same link once, to choose a username and password.
- **Drivers:** staff add them at `/admin/drivers` with a username and password, and can edit, disable or delete them or set a new password (never see the current one). Drivers use those in the Val Driver app and only reach their own deliveries. Disabling a driver or setting a password signs them out at once. The list starts empty.
- **Driver page:** `/driver` is the iPhone app in the browser, for drivers on Android (or any phone): the same sign-in, screens, words and `/api/driver` calls, so change `cfs-ios/ClubDriver` and `cfs-frontend/src/components/driver` together. A browser only gives the location while the page is on screen, so the member's minutes fall back to the estimate while the driver is in a maps app. New orders, team changes and messages still reach the phone as alerts (`cfs-backend/app/channels/driver_push.py`); on an iPhone that needs the page added to the Home Screen. It opens without `SITE_PASSWORD`. Browser test: `node scripts/test-driver-web.mjs`.
- **Stop order:** `cfs-backend/app/core/stops.py` puts each driver's orders in order (earlier window first, then the shortest drive). The driver app and Onfleet both follow it.
- **Driver messages:** `cfs-backend/app/store/messages.py`. The driver writes in the Val Driver app and the member on their order page, from when a driver has the order until it's finished. Val texts the member a driver's message, with a link to answer, unless they have the chat open. New messages arrive over a WebSocket (`app/api/live.py`, at `/api/live/`); `app/store/live.py` passes the signal between copies of the backend through Supabase Realtime. Kept 30 days; the team can read them on the order page.
- **Onfleet:** with `ONFLEET_API_KEY` set, orders, drivers, windows, stop order and finished deliveries show there. Onfleet can assign a driver but never start or finish an order: that takes the ID check in the driver app.
- **Support calls:** the text "I'm working" makes calls ring that person's phone; `off` stops them, and `hand off to Sam` or `swap Alex for Sam` puts someone else on. The same is under Calls on the dashboard. This only routes calls; it isn't the POS time clock. A missed caller's number is texted to whoever is on.
- **A caller's cart:** guests read out the 6-character code on their screen. Text `add 2 LA Baker to K7PMQ4`, or open the code under Calls. While someone is on the phone with a caller, texts don't need the code.
- **Tests:** from `cfs-backend/`, `.venv/bin/python -m unittest discover -s tests -t .` (nothing is really texted).

## Voice mode

Tap the mic in Val's chat header. You talk, Val answers out loud, then listens again.

- **Listening:** the page records what the member says and posts it to `/api/val/stt` (in `cfs-frontend`), which transcribes it with Deepgram (`nova-3`, `DEEPGRAM_API_KEY`).
- **Speaking:** `/api/val/tts?text=` (in `cfs-frontend`) streams Deepgram's Flux "Sienna" voice, and only that voice. On iPad/iPhone it adds `&loud=1`, and the server boosts the audio, since the page can't there.
- Replies are spoken a sentence at a time while Val is still writing. Talk over her (barge-in), or use the hand button, to cut her off.
- Both voice routes stay in the frontend: they only talk to Deepgram, and an extra hop through the backend would delay her first word.
- Spoken messages reach the agent prefixed `[spoken]`, so Val keeps those replies short and easy to listen to.
