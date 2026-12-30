"""The delivery trip report: the transportation record a dispensary keeps for each consumer delivery.

Filed automatically, once, when the driver finishes the delivery in the driver app (ID checked and
handed off) or returns an undeliverable order. Everything on it comes from what actually happened
on the order: the driver's steps and their times, the ID check, the products and their retail value. The
licensee and the agents' license numbers are what an owner entered on the dashboard's Pilot page. The vehicle list
comes from compliance.json once it's the real one (registers_confirmed). Anything nobody recorded is None, and its requirement says "not_collected": the
report never fills a gap in. The record is frozen when it's filed and carries a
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
from app.store import pilot_rules

COMPLIANCE = config.load("compliance.json")
LIMITS = config.load("limits.json")
AZ = timezone(timedelta(hours=-7))  # Arizona: MST all year

VERSION = 2  # reports without a version were filed before made-up details were taken out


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
    driver, steps = o.get("driver") or {}, o.get("steps") or {}
    hist = {h["status"]: h["at"] for h in (o.get("history") or [])}
    delivered = o["status"] == "delivered"
    agent = driver.get("name")
    real = COMPLIANCE.get("registers_confirmed") is True
    rules = pilot_rules.settings()
    lic, card = rules["license"], rules["agents"].get(driver.get("id")) or None
    licensee = ({"name": lic["name"], "license": lic["number"], "address": rules["pickup"]["address"], "inspection_contact": "not recorded"}
                if lic["name"] and lic["number"] else COMPLIANCE["premises"] if real else None)
    listed = next((v for v in COMPLIANCE["fleet"] if v["plate"] == driver.get("plate")), None) if real else None

    # Only times something was recorded at. "picked up" is when the driver left with the order.
    times = {
        "placed": o.get("placed_at"), "accepted": steps.get("accepted") or o.get("driver_at"), "at_store": steps.get("at_store"),
        "depart": steps.get("picked_up") or hist.get("out"), "arrive": steps.get("arrived"),
        "handoff": (hist.get("delivered") if delivered else steps.get("returned") or hist.get("canceled")),
        "end": None,  # nothing records the return to the retail site
    }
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
            "package": None,  # package tags aren't scanned
        })
        retail += value
        flower_g += fg * q
        conc_g += cg * q
        mg += _thc_mg(p) * q
    retail = round(retail, 2)

    now = time.time()
    day = datetime.fromtimestamp(times["depart"] or now, AZ)
    c = o.get("id_check") or {}
    age = _age(c.get("dob", ""), datetime.fromtimestamp(times["handoff"] or now, AZ).date()) if c else None
    name = " ".join(p for p in ((o.get("customer") or {}).get("first"), (o.get("customer") or {}).get("last")) if p) or None
    problem = o.get("problem")
    cap, lim_total, lim_conc = COMPLIANCE["max_vehicle_retail_value"], LIMITS["total_grams"], LIMITS["concentrate_grams"]
    address = o.get("address_line") or ""

    events = [(times["placed"], f"Order {o['id']} received", None), (times["accepted"], "Assigned to the driver", agent),
              (times["at_store"], "Driver arrived at the store and checked the bag", agent), (times["depart"], "Driver picked up the order and left", agent),
              (times["arrive"], "Driver arrived at the delivery address", agent)]
    if delivered:
        events += [(steps.get("id_checked"), "Driver recorded the ID check", c.get("by") or agent), (times["handoff"], "Marked delivered", agent)]
    else:
        events.append((times["handoff"], f"Not delivered: {(problem or {}).get('text') or 'canceled'}", (problem or {}).get("by") or agent))

    GAP = "not_collected"
    planned = (("pass" if times["accepted"] <= times["depart"] else "fail") if times["accepted"] and times["depart"] else GAP)
    checks = [
        ("Delivery agent carries a current facility agent license", f"License {card}. Whether it's current isn't recorded." if card else "The agent's license number wasn't recorded.", "R9-18-308(A)(8)(b)", GAP),
        ("Vehicle is on the delivery vehicle list", f"{listed['unit']}, AZ plate {listed['plate']}" if listed else "No confirmed vehicle list to check against.",
         "R9-18-312.01(A)(1)", "pass" if listed else GAP),
        ("Vehicle unmarked, registered, with locked compartment; products not visible", "Not recorded.", "R9-18-312(E)(2)", GAP),
        ("GPS tracking and in-vehicle video recorded for the whole trip", "Val doesn't receive GPS or video records.", "R9-18-312(E)(5)", GAP),
        ("Trip assigned before departure", f"Assigned {_clock(times['accepted'])}, left {_clock(times['depart'])}", "R9-18-312(D)(1), (E)(1)", planned),
        (f"Retail value of this order at or under ${cap:,}", f"${retail:,.2f}", "R9-18-312.01(C)(3)", "pass" if retail <= cap else "fail"),
        ("Only products for actual orders in the vehicle", "Not recorded.", "R9-18-312.01(C)(4)", GAP),
        ("Order within the 1 oz limit, no more than 5 g concentrate", f"{flower_g:g} g flower, {conc_g:g} g concentrate, {mg:g} mg THC in edibles and topicals by package size",
         "R9-18-309(A)(3)", "pass" if flower_g + conc_g <= lim_total and conc_g <= lim_conc else "fail"),
        ("Copy of the order attached to the trip plan", f"Order {o['id']}, in this report", "R9-18-312.01(B)(4)", "pass"),
    ]
    if delivered:
        ok = bool(c.get("valid_id") and c.get("name_match") and c.get("age_21")) and (age is None or age >= 21)
        checks += [
            ("Consumer's identity and age verified before transfer",
             (f"Driver confirmed a valid ID, a matching name and 21 or older{f'. Birth date typed from the ID: {_us(c.get('dob'))}, age {age}' if age is not None else ''}" if c
              else "No ID check was recorded: this order was marked delivered outside the driver app."),
             "R9-18-312.01(B)(6)(a)-(b)", ("pass" if ok else "fail") if c else GAP),
            ("Consumer's handwritten signature obtained on the order", "No signature is collected.", "R9-18-312.01(B)(6)(d)", GAP),
        ]
    else:
        checks.append(("Undelivered products returned to the retail site", "The return isn't recorded.", "R9-18-312.01(D)(1)", GAP))
    checks.append(("Trip end time and changes entered; plan returned to the establishment", "The end of the trip isn't recorded.", "R9-18-312(F)", GAP))

    pay = o.get("payment") or {}
    rec: dict[str, Any] = {
        "version": VERSION,
        "number": f"TP-{day:%Y%m%d}-{re.sub(r'[^0-9]', '', o['id'])[-5:]}",
        "order": o["id"],
        "outcome": "delivered" if delivered else "returned",
        "filed_at": now,
        "retain_until": _two_years_on(datetime.fromtimestamp(now, AZ).date()).isoformat(),
        "licensee": licensee,
        "agent": {"id": driver.get("id"), "name": agent, "card": card},
        "vehicle": {"description": driver.get("vehicle") or None, "plate": driver.get("plate") or None, "unit": (listed or {}).get("unit")},
        "consumer": {"name": name, "address": address, "label": o.get("address_label") or "", "dob": c.get("dob") or None},
        "window": f"{o.get('day') or ''} {o.get('slot') or ''}".strip(),
        "times": times,
        "id_check": ({"valid_id": bool(c.get("valid_id")), "name_match": bool(c.get("name_match")), "age_21": bool(c.get("age_21")),
                      "dob": c.get("dob") or None, "age": age, "by": c.get("by") or agent, "at": c.get("at")} if c else None),
        "signature": None,
        "problem": problem,
        "items": items,
        "retail_value": retail,
        "weights": {"flower_g": round(flower_g, 2), "concentrate_g": round(conc_g, 2), "thc_mg": round(mg)},
        "charged": o.get("total") or 0,
        "promo": o.get("promo"),
        "payment": {k: pay.get(k) for k in ("processor", "method", "id", "account", "status", "trace")} if pay.get("id") else None,
        "events": [{"at": at, "event": what, "by": by} for at, what, by in sorted((e for e in events if e[0]), key=lambda e: e[0])],
        "checks": [{"label": a, "detail": b, "cite": ci, "status": st} for a, b, ci, st in checks],
    }
    rec["digest"] = _digest(rec)
    return rec


def current(o: dict[str, Any]) -> dict[str, Any] | None:
    """The order's filed report as it should be shown. One filed by an older version had made-up details, so
    it's worked out again from what the order really recorded, under the number and time it was filed with.
    The record on file isn't changed."""
    rec = o.get("trip_report")
    if not rec or rec.get("version") == VERSION:
        return rec
    fresh = {**build(o), "number": rec["number"], "filed_at": rec["filed_at"], "retain_until": rec.get("retain_until") or build(o)["retain_until"]}
    fresh["digest"] = _digest({k: v for k, v in fresh.items() if k != "digest"})
    return fresh


def _clock(at: float | None) -> str:
    return f"{datetime.fromtimestamp(at, AZ):%-I:%M %p}" if at else "at a time that wasn't recorded"


def _two_years_on(d: date) -> date:
    return date(d.year + 2, 3, 1) if (d.month, d.day) == (2, 29) else d.replace(year=d.year + 2)


def verify(rec: dict[str, Any]) -> bool:
    return bool(rec) and rec.get("digest") == _digest(rec)
