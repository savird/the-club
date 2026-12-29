"""The shop's data. The backend owns these files (cfs-backend/data); the website fetches them."""
from fastapi import APIRouter

from app import stock
from app.core import config

router = APIRouter()


# The shop's data. The backend owns these files (data/); the website fetches them from here instead
# of bundling its own copy. GET /data is everything the website needs in one round trip.
# It goes to every visitor, so nothing about a customer or a promo code belongs in it.
SHOP_DATA = {name: config.load(f"{name}.json") for name in ("catalog", "bundles", "persona", "settings", "limits", "compliance", "profiles")}
# Placeholder licensee and vehicles (compliance.json says so): the site must not show them as real.
SHOP_DATA["compliance"] = {k: v for k, v in SHOP_DATA["compliance"].items() if k not in ("premises", "fleet", "registers_confirmed") and not k.startswith("_")}


def _now(name: str):
    """The catalog with each product's stock as it is now, never what the file says; everything else as it's kept."""
    if name != "catalog":
        return SHOP_DATA[name]
    s = stock.get_many([p["id"] for p in SHOP_DATA["catalog"]])
    return [{**p, "in_stock": s[p["id"]]["status"] == "in_stock", "stock": {k: s[p["id"]][k] for k in ("status", "checkedAt")}}
            for p in SHOP_DATA["catalog"]]


@router.get("/data")
def shop_data():
    return {name: _now(name) for name in SHOP_DATA}


def _serve(name: str) -> None:
    router.add_api_route(f"/{name}", lambda: _now(name), methods=["GET"], name=f"data_{name}")


for _name in SHOP_DATA:
    _serve(_name)
