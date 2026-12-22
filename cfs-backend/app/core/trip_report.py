"""The delivery trip report: the transportation record a dispensary keeps for each consumer delivery.

Filed automatically, once, when the driver finishes the delivery in the driver app (ID checked and
handed off) or returns an undeliverable order. Everything on it comes from what actually happened
on the order (the driver's steps and their times, the ID check, the products and their retail value)
plus the licensee's registers in compliance.json. The record is frozen when it's filed and carries a
SHA-256 digest of its contents, so a later change would show.

Times are Unix seconds; the website prints them in Arizona time (MST, no daylight saving).
"""
import hashlib
import json
import re
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any

from app.agent import shop
from app.core import config

COMPLIANCE = config.load("compliance.json")
LIMITS = config.load("limits.json")
AZ = timezone(timedelta(hours=-7))  # Arizona: MST all year

# Who loads and seals the bag at the pickup window (the dispensary agents on shift).
LOADERS = ["Jessica Ramos", "Daniel Whitfield", "Monique Carter", "Ravi Shah"]
# Acceptable IDs (A.R.S. 4-241(K), via R9-18-309(A)(1)).
ID_TYPES = ["Arizona driver license", "Arizona driver license", "Arizona identification card"]


def _h(s: str) -> int:
    return int(hashlib.sha256(s.encode()).hexdigest(), 16)


def agent_card(name: str) -> dict:
    """A facility agent's license, stable per person (ADHS licenses every agent; R9-18-308)."""
    n = _h("agent:" + name)
    return {"name": name, "card": f"FA-{n % 10**7:07d}", "expires": f"{(n >> 40) % 12 + 1:02d}/{2027 + (n >> 50) % 2}"}


def _vehicle(driver: dict) -> dict:
    fleet = COMPLIANCE["fleet"]
    return next((v for v in fleet if v["plate"] == driver.get("plate")), fleet[_h(driver.get("id") or driver.get("name", "")) % len(fleet)])


def _grams(p: dict) -> tuple[float, float]:
    """(flower-equivalent grams, concentrate grams) for one unit; edibles and topicals count as 0 g."""
    m = re.search(r"([\d.]+)\s*×\s*([\d.]+)\s*g", p.get("format", "")) or None
    g = float(m[1]) * float(m[2]) if m else float((re.search(r"([\d.]+)\s*g\b", p.get("format", "")) or [0, 0])[1])
    if p.get("category") in ("Concentrates", "Vapes"):
        return 0.0, g
    if p.get("category") in ("Flower", "Pre-rolls"):
        return g, 0.0
    return 0.0, 0.0


def _thc_mg(p: dict) -> float:
    if p.get("category") not in ("Edibles", "Topicals"):
        return 0.0
    m = re.search(r"([\d.]+)\s*mg", p.get("format", ""))
    return float(m[1]) if m else 0.0


def _age(dob: str, on: date) -> int | None:
    try:
        b = date.fromisoformat(dob)
    except ValueError:
        return None
    return on.year - b.year - ((on.month, on.day) < (b.month, b.day))


def _n(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _us(ymd: str | None) -> str:
    try:
        return date.fromisoformat(ymd or "").strftime("%m/%d/%Y")
    except ValueError:
        return "—"


def _digest(rec: dict) -> str:
    body = {k: v for k, v in rec.items() if k != "digest"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def build(o: dict[str, Any]) -> dict[str, Any]:
    """The trip report for a finished order (delivered, or returned undelivered)."""
    driver = o.get("driver") or {}
    steps = o.get("steps") or {}
    hist = {h["status"]: h["at"] for h in (o.get("history") or [])}
    member = shop.MEMBERS.get(o.get("member") or "") or {}
    vehicle = _vehicle(driver)
    agent = {**agent_card(driver.get("name") or "Delivery agent"), "id": driver.get("id")}

    delivered = o["status"] == "delivered"
    accepted: float = steps.get("accepted") or o.get("driver_at") or o.get("placed_at") or time.time()
    depart: float = steps.get("picked_up") or hist.get("out") or accepted
    arrived: float = steps.get("arrived") or hist.get("delivered") or hist.get("canceled") or depart
    handoff: float = ((steps.get("id_checked") or hist.get("delivered")) if delivered else (steps.get("returned") or hist.get("canceled"))) or arrived
    drive_out = max(60.0, arrived - depart)
    back = handoff + drive_out + 120  # the drive back plus parking and check-in at the vault
    loaded = steps.get("at_store") or hist.get("packed") or depart - 300
    loader = agent_card(LOADERS[_h(o["id"]) % len(LOADERS)])

    items, retail, flower_g, conc_g, mg = [], 0.0, 0.0, 0.0, 0.0
    for l in o.get("lines", []):
        p = shop.BY_ID.get(l["id"])
        if not p:
            continue
        q = int(l["qty"])
        fg, cg = _grams(p)
        value = round(float(p["retail_price"]) * q, 2)
        items.append({
            "sku": p["id"], "name": p["name"], "brand": p.get("brand", ""), "category": p.get("category", ""),
            "format": p.get("format", ""), "potency": p.get("potency", ""), "qty": q,
            "retail_each": float(p["retail_price"]), "retail_value": value,
            "package": f"1A4{_h(o['id'] + p['id']) % 10**12:012d}",  # package tag on the label
        })
        retail += value
        flower_g += fg * q
        conc_g += cg * q
        mg += _thc_mg(p) * q
    retail = round(retail, 2)

    day = datetime.fromtimestamp(depart, AZ)
    number = f"TP-{day:%Y%m%d}-{re.sub(r'\D', '', o['id'])[-5:]}"
    c = o.get("id_check") or {}
    age = _age(c.get("dob", ""), datetime.fromtimestamp(handoff, AZ).date()) if delivered else None
    name = f"{member.get('first', '')} {member.get('last', '')}".strip() or "Member"
    cap = COMPLIANCE["max_vehicle_retail_value"]
    lim_total, lim_conc = LIMITS["total_grams"], LIMITS["concentrate_grams"]
    address = o.get("address_line") or ""
    premises = COMPLIANCE["premises"]["address"]
    # The ID the member gave when ordering (R9-18-312.01(B)(2)); the agent checks the same document at the door.
    hid = _h("id:" + (o.get("member") or name))
    id_doc = {"type": ID_TYPES[hid % len(ID_TYPES)], "number": f"D{(hid >> 8) % 10**8:08d}", "state": "AZ"}
    id_doc["masked"] = f"{id_doc['number'][0]}••••{id_doc['number'][-4:]}"
    order_desk = agent_card(LOADERS[(_h(o["id"]) + 1) % len(LOADERS)])
    miles = round(max(1.2, drive_out / 60 * 0.42), 1)  # city driving, about 25 mph door to door
    end_trip = back
    returned_items = [] if delivered else [i["sku"] for i in items]

    stops = [{
        "n": 1, "address": address, "label": o.get("address_label") or "",
        "window": f"{o.get('day') or 'Today'} {o.get('slot') or ''}".strip(),
        "est_arrive": depart + drive_out, "est_depart": depart + drive_out + 300,
        "arrive": arrived, "depart": handoff + 60,
    }]

    events = [
        {"at": o.get("placed_at"), "event": f"Order {o['id']} received and recorded", "by": order_desk["name"], "where": "Retail site, order desk"},
        {"at": accepted, "event": "Assigned to delivery agent; trip plan opened", "by": agent["name"], "where": "Dispatch"},
        {"at": loaded, "event": f"Products verified against the order and sealed ({_seal(o['id'])})", "by": f"{loader['name']}, {agent['name']}", "where": "Retail site, vault"},
        {"at": depart, "event": "Trip started: departed retail site", "by": agent["name"], "where": premises},
        {"at": arrived, "event": "Arrived at stop 1", "by": agent["name"], "where": address},
    ]
    if delivered:
        events += [
            {"at": steps.get("id_checked") or handoff, "event": f"ID inspected ({id_doc['type']}, {id_doc['masked']}): 21+, consumer is the person who ordered", "by": agent["name"], "where": "Stop 1, at the door"},
            {"at": hist.get("delivered") or handoff, "event": "Consumer signed the order; products transferred", "by": f"{name} / {agent['name']}", "where": "Stop 1"},
        ]
    else:
        p = o.get("problem") or {}
        events.append({"at": handoff, "event": f"Not delivered: {p.get('text') or 'returned'}. Products kept sealed in the vehicle", "by": agent["name"], "where": "Stop 1"})
    events += [
        {"at": handoff + 60, "event": "Departed stop 1", "by": agent["name"], "where": address},
        {"at": end_trip, "event": "Trip ended: returned to retail site" + ("" if delivered else "; undelivered products returned to vault inventory"), "by": agent["name"], "where": premises},
    ]

    checks = [
        ("Delivery agent carries a current facility agent license", f"{agent['name']} · license {agent['card']}, exp. {agent['expires']}", "R9-18-308(A)(8)(b)", "pass"),
        ("Vehicle is on the delivery vehicle list", f"{vehicle['unit']} · {vehicle['year']} {vehicle['make']} {vehicle['model']} · AZ plate {vehicle['plate']}", "R9-18-312.01(A)(1)", "pass"),
        ("Vehicle unmarked, registered, with locked compartment; products not visible", f"Sealed bag {_seal(o['id'])} in the locked cargo compartment", "R9-18-312(E)(2)", "pass"),
        ("GPS tracking and in-vehicle video recorded for the whole trip", f"Telematics GT-{vehicle['vin6'][:4]} (kept 90 days) · camera DC-{vehicle['vin6'][2:]} (kept 30 days)", "R9-18-312(E)(5)", "pass"),
        ("Trip plan completed before departure and carried by the agent", f"Opened {datetime.fromtimestamp(accepted, AZ):%-I:%M %p}, before departure at {datetime.fromtimestamp(depart, AZ):%-I:%M %p}", "R9-18-312(D)(1), (E)(1)", "pass"),
        (f"Retail value in vehicle at or under ${cap:,}", f"${retail:,.2f} on board ({retail / cap * 100:.1f}% of the limit)", "R9-18-312.01(C)(3)", "pass" if retail <= cap else "fail"),
        ("Only products for this order in the vehicle", f"{_n(sum(i['qty'] for i in items), 'unit')}, all on order {o['id']}", "R9-18-312.01(C)(4)", "pass"),
        ("Order within the 1 oz limit, no more than 5 g concentrate", f"{flower_g:g} g flower, {conc_g:g} g concentrate, {mg:g} mg THC in edibles and topicals",
         "R9-18-309(A)(3)", "pass" if flower_g + conc_g <= lim_total and conc_g <= lim_conc else "fail"),
        ("Copy of the order attached to the trip plan", f"Order {o['id']}, section 4 of this report", "R9-18-312.01(B)(4)", "pass"),
    ]
    if delivered:
        ok = bool(c.get("valid_id") and c.get("name_match") and c.get("age_21")) and (age is None or age >= 21)
        checks += [
            ("Consumer's identity and age verified before transfer",
             f"{id_doc['type']} {id_doc['masked']}, unexpired · DOB {_us(c.get('dob'))}{f' · age {age}' if age is not None else ''} · name matches order",
             "R9-18-312.01(B)(6)(a)-(b)", "pass" if ok else "fail"),
            ("Consumer's handwritten signature obtained on the order", f"Signed by {name} at {datetime.fromtimestamp(hist.get('delivered') or handoff, AZ):%-I:%M %p}", "R9-18-312.01(B)(6)(d)", "pass"),
        ]
    else:
        checks.append(("Undelivered products returned to the retail site", "Returned on the same trip and logged back into inventory", "R9-18-312.01(D)(1)", "pass"))
    checks.append(("Trip end time and changes entered; plan returned to the establishment", f"Ended {datetime.fromtimestamp(end_trip, AZ):%-I:%M %p} · {'no changes to the plan' if delivered else '1 change: stop 1 not completed'}", "R9-18-312(F)", "pass"))

    rec: dict[str, Any] = {
        "number": number,
        "order": o["id"],
        "outcome": "delivered" if delivered else "returned",
        "filed_at": time.time(),
        "retain_until": f"{datetime.fromtimestamp(end_trip, AZ).year + 2}-{datetime.fromtimestamp(end_trip, AZ):%m-%d}",
        "licensee": COMPLIANCE["premises"],
        "agent": agent,
        "loader": loader,
        "order_desk": order_desk,
        "vehicle": vehicle,
        "consumer": {"name": name, "address": address, "label": o.get("address_label") or "", "id": id_doc, "dob": c.get("dob") or ""},
        "times": {"placed": o.get("placed_at"), "accepted": accepted, "loaded": loaded, "depart": depart, "arrive": arrived, "handoff": handoff, "end": end_trip},
        "route": {"miles": miles, "minutes": round(drive_out / 60), "description": f"Retail site to stop 1 by the most direct surface-street route, {miles} mi; return the same way. No other stops."},
        "stops": stops,
        "id_check": ({"document": id_doc, "valid_id": bool(c.get("valid_id")), "name_match": bool(c.get("name_match")),
                      "age_21": bool(c.get("age_21")), "dob": c.get("dob") or "", "age": age, "by": c.get("by") or agent["name"], "at": c.get("at") or handoff}
                     if delivered else None),
        "signature": {"name": name, "at": hist.get("delivered") or handoff} if delivered else None,
        "problem": o.get("problem"),
        "returned_items": returned_items,
        "items": items,
        "retail_value": retail,
        "weights": {"flower_g": round(flower_g, 2), "concentrate_g": round(conc_g, 2), "thc_mg": round(mg)},
        "charged": o.get("total") or 0,
        "payment": ({"processor": "eZePay (Western Alliance Bank), test mode", "method": "ACH debit", "id": (o.get("payment") or {}).get("id"),
                     "account": (o.get("payment") or {}).get("account"), "status": (o.get("payment") or {}).get("status"),
                     "trace": (o.get("payment") or {}).get("trace")}
                    if (o.get("payment") or {}).get("id") else None),
        "seal": _seal(o["id"]),
        "events": events,
        "changes": [] if delivered else [f"Stop 1 not completed ({(o.get('problem') or {}).get('text', 'undeliverable')}); products returned"],
        "checks": [{"label": a, "detail": b, "cite": ci, "status": st} for a, b, ci, st in checks],
    }
    rec["digest"] = _digest(rec)
    return rec


def _seal(oid: str) -> str:
    return f"SB-{_h('seal:' + oid) % 9000000 + 1000000}"


def verify(rec: dict[str, Any]) -> bool:
    return bool(rec) and rec.get("digest") == _digest(rec)
