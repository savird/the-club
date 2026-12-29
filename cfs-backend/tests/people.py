"""Made-up customers for the tests: 555 numbers, and only ever in the in-memory store."""
from app.core import driver_auth, member_auth
from app.store import accounts, drivers, kv

HOME = {"scott": "418 Ocotillo Lane, Phoenix, AZ 85018", "idris": "1200 Mesquite Plaza, Suite 310, Phoenix, AZ 85016", "simit": "77 Test Street, Phoenix, AZ 85004"}
PHONES = {"scott": "+16025550150", "idris": "+16025550151", "simit": "+16025550152"}
AT = {"scott": [-111.961, 33.487], "idris": [-112.018, 33.5092]}


def fresh() -> None:
    assert not kv.SHARED
    kv._mem.clear(), kv._mem_exp.clear(), kv._mem_lists.clear()


def add(*who: str) -> None:
    for mid in who or PHONES:
        assert accounts.create(PHONES[mid], first=mid.title(), last="Tester", email=f"{mid}@example.com", plan="Val Monthly", id_checked_at=1.0, mid=mid)
        accounts.save_address(mid, HOME[mid], "Home", AT.get(mid))


def session(mid: str) -> dict[str, str]:
    """The header the shop sends for this customer."""
    return {"x-member-session": member_auth.start(accounts.get(mid))}


DRIVERS = {"d1": "Marco Alvarez", "d2": "Alicia Brennan", "d3": "Jordan Castillo", "d4": "Priya Duarte", "d5": "Desmond Ellison"}
PASSWORD = "copper-kettle-47"


def driver(did: str = "d1", **kw) -> dict[str, str]:
    """The header the driver app sends for this driver, who is added if they aren't on the list yet."""
    d = drivers.find(did) or drivers.create(**{"name": DRIVERS.get(did, did), "username": f"driver.{did}", "password": PASSWORD, "vehicle": "Gray Toyota Prius",
                                               "plate": f"TST{did.upper()}", "did": did, **kw})
    return {"x-driver-session": driver_auth.start(d)}
