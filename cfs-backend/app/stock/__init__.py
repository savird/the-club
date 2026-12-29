"""What's in stock. Everything that needs to know asks get() or is_in(); nothing else reads the source.

    get(pid) -> {"status": "in_stock" | "out_of_stock" | "unknown", "checkedAt": ISO time or None}   # getStock

"unknown" is never in stock. It may wait in a cart, shown as unconfirmed, but it can't be ordered. The numbers come from a Source
(sources.py), chosen by STOCK_SOURCE, so a real inventory feed replaces the menu by adding one class there.
"""
from app.stock.service import get, get_many, get_stock, is_in, problem, recheck, refresh, set_manual, set_match, table  # noqa: F401
