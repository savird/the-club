"""Where stock counts come from. A Source lists what a store has; service.py does everything else.

STOCK_SOURCE picks one:
  solflower  (default on the live site) Sol Flower University's online menu, 2424 W University Dr, Tempe. TEMPORARY,
             until Copperstate Farms gives us a key to their inventory. The site's terms forbid automated access
             without permission; the user has it from Copperstate Farms' CEO (December 2026).
  off        (default everywhere else) no live source. Stock is what the team sets at /admin/stock, and unknown
             otherwise. Set it on the live site to stop the checks.
  catalog    local development and tests: whatever catalog.json says. Ignored on Vercel.
"""
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Protocol, TypedDict


class Item(TypedDict):
    """One size of one product, as the store lists it."""
    ref: str  # the store's id for the product, for asking about it again
    brand: str
    name: str
    size: str
    category: str
    qty: int | None  # None: listed without a count, which is neither a yes nor a no


class Failed(Exception):
    """The check didn't work this time. `again`: it may on another try, like a timeout or half an answer."""
    def __init__(self, message: str, again: bool = True):
        super().__init__(message)
        self.again = again


class Blocked(Failed):
    """The store refused us. Checks stop until a person has looked into it; nothing tries to get around it."""
    def __init__(self, message: str):
        super().__init__(message, again=False)


class Source(Protocol):
    name: str
    label: str

    def everything(self) -> dict[str, Item]:
        """The whole menu, by a key that stays the same between checks. Raises Failed if it isn't complete."""

    def some(self, refs: list[str]) -> dict[str, Item]:
        """Only these products, for the recheck at checkout. Raises Failed if the answer can't be trusted."""


OUNCES = {"1/8oz": "3.5g", "1/4oz": "7g", "1/2oz": "14g", "1oz": "28g"}
CATEGORY = {"Flower": "Flower", "Pre-Rolls": "Pre-rolls", "Vaporizers": "Vapes", "Edible": "Edibles", "Concentrate": "Concentrates",
            "Topicals": "Topicals", "Tincture": "Tinctures", "Accessories": "Accessories", "Apparel": "Accessories"}
BRAND = {"Copperstate": "Copperstate Farms"}


class SolFlowerUniversity:
    """The menu page's own product query, which shows the count left of each size without signing in.
    One store only: its id is in the question and checked in every answer."""
    name, label = "solflower", "Sol Flower University, 2424 W University Dr, Tempe"
    SITE = "https://www.livewithsol.com"
    STORE = "667decd2a2b819deccd5c5ea"
    # The store's menu page. Named with each question, as the page and inventory_scraper do: without it the site
    # answers "page not found" instead of passing the question to the menu.
    MENU = "https://www.livewithsol.com/stores/sol-flower-dispensary-university/products/flower"
    # The page's saved query, named by its hash. If the menu software changes it, checks fail (stock goes
    # unknown) until the new hash is copied from the FilteredProducts request on the menu page.
    QUERY = "57f2b7b821bc592a91f174c608eb628e99c1918a3602cb673589c884b5adc9b8"
    PER_PAGE, MAX_PAGES = 100, 20
    PAUSE_S = 2.0  # one request at a time, with a rest between

    def _page(self, page: int, refs: list[str]) -> tuple[list[dict], int, int]:
        variables = {"includeEnterpriseSpecials": False, "page": page, "perPage": self.PER_PAGE, "productsFilter": {
            "productIds": refs, "dispensaryId": self.STORE, "pricingType": "rec", "strainTypes": [], "subcategories": [],
            "Status": "Active", "types": [], "useCache": False, "isDefaultSort": True, "sortBy": "featuredBrands", "sortDirection": 1,
            "bypassOnlineThresholds": False, "ignoreQuantityThresholds": False, "isKioskMenu": False,
            "removeProductsBelowOptionThresholds": True, "channel": "WEB", "platformType": "ONLINE_MENU", "preOrderType": None}}
        q = urllib.parse.urlencode({"operationName": "FilteredProducts", "variables": json.dumps(variables),
                                    "extensions": json.dumps({"persistedQuery": {"version": 1, "sha256Hash": self.QUERY}})})
        req = urllib.request.Request(f"{self.SITE}/api-0/graphql?{q}", headers={
            "User-Agent": "stock-check/1.0", "Content-Type": "application/json", "Referer": self.MENU})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 429, 451):
                raise Blocked(f"The menu refused the check (HTTP {e.code}).") from None
            raise Failed(f"The menu answered HTTP {e.code}.", again=e.code >= 500 or e.code == 408) from None
        except OSError as e:
            raise Failed(f"The menu couldn't be reached: {e}") from None
        try:
            found = json.loads(raw)["data"]["filteredProducts"]
            return found["products"], int(found["queryInfo"]["totalPages"]), int(found["queryInfo"]["totalCount"])
        except ValueError:
            if re.search(rb"captcha|cf-chl|challenge-platform|access denied", raw, re.I):
                raise Blocked("The menu asked for proof of being a person.") from None
            raise Failed("The menu's answer wasn't in the expected form.") from None
        except (KeyError, TypeError):
            raise Failed("The menu's answer wasn't in the expected form.") from None

    def _items(self, products: list[dict]) -> dict[str, Item]:
        out: dict[str, Item] = {}
        for p in products:
            try:
                if p["DispensaryID"] != self.STORE:
                    raise Failed("The menu answered for a different store.", again=False)
                for c in p["POSMetaData"]["children"]:
                    left = c.get("quantityAvailable")
                    brand = (p.get("brandName") or "").strip()
                    out[f"{p['id']}|{c['option']}"] = {
                        "ref": p["id"], "brand": BRAND.get(brand, brand), "name": " ".join(p["Name"].split()), "size": c["option"],
                        "category": CATEGORY.get(p["type"], p["type"]), "qty": None if left is None else max(0, int(left))}
            except (KeyError, TypeError, ValueError):
                raise Failed("The menu's answer wasn't in the expected form.") from None
        return out

    def everything(self) -> dict[str, Item]:
        products: dict[str, dict] = {}
        page, pages, total = 0, 1, 0
        while page < pages:
            if page:
                time.sleep(self.PAUSE_S)
            got, pages, total = self._page(page, [])
            if pages > self.MAX_PAGES:
                raise Failed("The menu is far bigger than expected.", again=False)
            products.update({p["id"]: p for p in got})
            page += 1
        # it can shift by an item or two between pages; more missing than that would read as sold out
        if not products or len(products) < total * 0.98:
            raise Failed(f"Only {len(products)} of {total} products came back.")
        return self._items(list(products.values()))

    def some(self, refs: list[str]) -> dict[str, Item]:
        refs = sorted(set(refs))
        got, _, total = self._page(0, refs)
        if not got or total > len(refs) or any(p.get("id") not in refs for p in got):
            raise Failed("The menu didn't answer for just those products.")
        return self._items(got)


SOURCES: dict[str, type] = {s.name: s for s in (SolFlowerUniversity,)}


def setting() -> str:
    s = os.getenv("STOCK_SOURCE", "").strip().lower() or ("solflower" if os.getenv("VERCEL_ENV") == "production" else "off")
    if s == "catalog":
        return "off" if os.getenv("VERCEL") else s
    return s if s in SOURCES else "off"


def current() -> Any:
    """The live source, or None."""
    made = SOURCES.get(setting())
    return made() if made else None
