"""Which of the store's items is which of our products: by brand, name, size and category, all four.

Only an exact and unique fit is matched. Anything else is left for a person, with the closest items to pick from."""
import re
from difflib import SequenceMatcher

from app.stock.sources import OUNCES, Item

SIZES = {"s": "small", "m": "medium", "l": "large", "xl": "xlarge", "1each": "each"}


def words(s: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", s.lower().replace("&", " and ").replace("'", "").replace("\u2019", "")))


def size(s: str) -> str:
    """"1/8oz", "3.5 g (1/8 oz)" and "3.5g" are one size. A multipack ("14 × 0.5 g") is only ever itself."""
    s = re.sub(r"\s+", "", s.lower())
    s = OUNCES.get(s, s)
    if "×" not in s and (m := re.match(r"(\d*\.?\d+)(mg|g)(?![a-z]*×)", s)):
        return f"{float(m[1]):g}{m[2]}"
    s = re.sub(r"[^a-z0-9×.]", "", s)
    return SIZES.get(s, s)


def key(p: dict) -> tuple[str, str, str, str]:
    """For our products (`format`) and the store's items (`size`) alike."""
    return words(p["brand"]), words(p["name"]), size(p.get("size") or p.get("format") or ""), words(p["category"])


def exact(ours: list[dict], items: dict[str, Item]) -> dict[str, str]:
    """{our id: the store's key} where one product of ours fits one item of theirs, and no other."""
    theirs: dict[tuple, list[str]] = {}
    mine: dict[tuple, list[str]] = {}
    for k, i in items.items():
        theirs.setdefault(key(i), []).append(k)
    for p in ours:
        mine.setdefault(key(p), []).append(p["id"])
    return {ids[0]: theirs[k][0] for k, ids in mine.items() if len(ids) == 1 and len(theirs.get(k, [])) == 1}


def closest(p: dict, items: dict[str, Item], n: int = 5) -> list[str]:
    """The likeliest items for a product nobody has matched. Suggestions only."""
    b, name, s, c = key(p)

    def score(i: Item) -> float:
        ib, iname, isize, ic = key(i)
        return 3 * SequenceMatcher(None, name, iname).ratio() + (ib == b) + 0.5 * (isize == s) + 0.5 * (ic == c)

    near = {k: i for k, i in items.items() if words(i["category"]) == c or words(i["brand"]) == b}
    ranked = sorted(near, key=lambda k: -score(near[k]))[:n]
    return [k for k in ranked if score(near[k]) >= 2]
