"""Made-up customers for the tests: 555 numbers, and only ever in the in-memory store."""
from app.core import member_auth
from app.store import accounts, kv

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
