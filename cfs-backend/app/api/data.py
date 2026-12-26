"""The shop's data. The backend owns these files (cfs-backend/data); the website fetches them."""
from fastapi import APIRouter

from app.core import config

router = APIRouter()


# The shop's data. The backend owns these files (data/); the website fetches them from here instead
# of bundling its own copy. GET /data is everything the website needs in one round trip.
# It goes to every visitor, so nothing about a customer or a promo code belongs in it.
SHOP_DATA = {name: config.load(f"{name}.json") for name in ("catalog", "bundles", "persona", "settings", "limits", "compliance", "profiles")}
# Placeholder licensee, vehicles and driver names (compliance.json says so): the site must not show them as real.
SHOP_DATA["compliance"] = {k: v for k, v in SHOP_DATA["compliance"].items() if k not in ("premises", "fleet", "drivers", "registers_confirmed") and not k.startswith("_")}


@router.get("/data")
async def shop_data():
    return SHOP_DATA


def _serve(name: str) -> None:
    router.add_api_route(f"/{name}", lambda: SHOP_DATA[name], methods=["GET"], name=f"data_{name}")


for _name in SHOP_DATA:
    _serve(_name)
