"""The shop's data. The backend owns these files (cfs-backend/data); the website fetches them."""
from fastapi import APIRouter

from app import stock
from app.agent import shop
from app.core import config
from app.store import cart_store, pilot_rules

router = APIRouter()


# The shop's data. The backend owns these files (data/); the website fetches them from here instead
# of bundling its own copy. GET /data is everything the website needs in one round trip.
# It goes to every visitor, so nothing about a customer or a promo code belongs in it.
SHOP_DATA = {name: config.load(f"{name}.json") for name in ("catalog", "bundles", "persona", "settings", "limits", "compliance", "profiles")}
SHOP_DATA["catalog"], SHOP_DATA["settings"] = list(shop.BY_ID.values()), shop.SETTINGS  # where the discounts in use are (store/discounts.py)
# Placeholder licensee and vehicles (compliance.json says so): the site must not show them as real.
SHOP_DATA["compliance"] = {k: v for k, v in SHOP_DATA["compliance"].items() if k not in ("premises", "fleet", "registers_confirmed") and not k.startswith("_")}


def _now(name: str):
    """The catalog with each product's stock as it is now, never what the file says; everything else as it's kept.
    Whether membership is free is what an owner has set (/admin/pilot).
    `left` is how many can be bought, when there's a count: the page shows it when few are left, and stops there."""
    if name == "settings":
        s = SHOP_DATA[name]
        return {**s, "membership": {**s["membership"], "free": pilot_rules.free_membership()}}
    if name != "catalog":
        return SHOP_DATA[name]
    s = stock.get_many([p["id"] for p in SHOP_DATA["catalog"]])
    return [{**p, "in_stock": s[p["id"]]["status"] == "in_stock", "stock": {**{k: s[p["id"]][k] for k in ("status", "checkedAt")}, **_left(s[p["id"]])}}
            for p in SHOP_DATA["catalog"]]


def _left(s: dict) -> dict:
    """No more is said than a cart can hold."""
    return {"left": min(s["left"], cart_store.LINE_MAX)} if s["status"] == "in_stock" and s["left"] is not None else {}


@router.get("/data")
def shop_data():
    return {name: _now(name) for name in SHOP_DATA}


def _serve(name: str) -> None:
    router.add_api_route(f"/{name}", lambda: _now(name), methods=["GET"], name=f"data_{name}")


for _name in SHOP_DATA:
    _serve(_name)
