# Pilot day: who builds what, and the shapes between the parts

Orders open 9 to 11 AM Phoenix, deliveries 11 AM to 1 PM. Change only what is named here. No phone number, address or
license number of a real person or business owner goes in the repo, a test or a message (use 555 numbers).
`app/store/pilot_rules.py` is shared and finished: ask before changing it.

## 1. Rules and the admin Pilot page
Backend: `api/account.py` (`/start` refuses with `join_problem` on the `phone` field, 403, after "already has an account";
`/join` checks and creates under `kv.lock(pilot_rules.JOINED)`, then `note_joined`; a join sent twice still answers),
`store/pilot.py` `place()` (after `problem()`, raise `Closed(order_problem(...))`), `api/data.py`
(`settings.membership.free`, live), `core/trip_report.py` (licensee once both name and number are set; agent `card`),
`GET/PUT /admin/pilot/rules` in `api/admin.py` (action `pilot.settings`; PUT takes any subset; answers
`{"settings", "joined", "drivers": [{id,name}]}`; a changed pickup address is located by the server with `core/geocode.py`).
Front: `/admin/pilot` page, nav line "Pilot" in `views.ts`, proxy route `api/admin/pilot/rules`. Links to Order hours.

## 2. What customers see
`MembershipFlow.tsx` plan step and `lib/data.ts`: with `settings.membership.free`, both plans keep their price crossed
out with $0 beside it. The landing page is not touched. `orders/[id]/Tracking.tsx`: when `GET /orders/{id}` has
`between: [from, to]` (Unix seconds) and the order isn't at the door, delivered or canceled, the time shown is that range
in Phoenix time instead of the slot or minutes; without it, exactly as now. `CLUB_AT` in `lib/geo.ts` becomes [33.42262, -111.97495].

## 3. Driver web page: one pickup
An order from a route has `route: {"id", "n", "of"}` in the driver's view (missing otherwise). When the first active order
has one and isn't picked up, show one pickup screen for every active order with the same route id that isn't picked up:
where to go (`pickup.name`, `pickup.address`, Directions, Arrived), then each bag in stop order (Bag 1 of 5, customer,
items to tick, sealed), then one slide. `POST /driver/{did}/route {"action": "at_store" | "picked_up", "orders": [ids]}`
answers `{"ok": true}` or a message with 409; sending it again is safe. After that the stops come one by one as now, with
"Stop 2 of 5". Orders without `route` work exactly as now. The iPhone app isn't changed.

## 4. Admin Routes page
`/admin/routes`, nav line "Routes" (action `orders.assign_driver`), proxies `api/admin/routes/plan` and `/send`.
`POST /admin/routes/plan {"drivers": [ids], "routes"?: [{"driver", "orders": [ids]}]}`: without `routes` it splits today's
waiting orders evenly for the least driving; with them it keeps that split and works out the order and times again.
Answer: `{"start": pickup, "leave_at", "window": [from, to] | null, "routes": [{"driver": {id,name}, "miles", "done_at", "late": bool,
"stops": [{"id", "customer", "address", "location": [lng,lat] | null, "units", "at", "between": [from,to], "sent": bool, "driver": id | null}]}]}`.
`POST /admin/routes/send {"routes": [{"driver", "orders"}], "text": bool}` answers `{"ok": true, "routes": …, "texted": n, "problems": [str]}`.
Errors are `{"message"}`. Page: pick one or two drivers, "Make routes", both routes on a map in two colors with numbered
stops, move a stop to the other driver (re-plans), "Send routes" (asks first). Orders already picked up never appear.

## 5. Routes backend (orchestrator)
`channels/routes.py`, `core/geocode.py`, `core/stops.py`, `api/driver.py`, `api/orders.py`, `channels/driver_push.py`, texts.
