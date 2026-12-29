"""Stock: what the shop asks, the scheduled check, and the team's table of matches and switches."""
from typing import Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app import stock
from app.agent import shop
from app.core import admin_auth
from app.stock import service

router = APIRouter()
team = APIRouter(prefix="/admin/stock")


def _public(s: dict) -> dict:
    return {"status": s["status"], "checkedAt": s["checkedAt"]}  # not how many are left


@router.get("/stock")
def stock_many(ids: str = Query("", max_length=4000)):
    """{id: {status, checkedAt}} for a comma-separated list. An id we don't sell is unknown."""
    return {pid: _public(s) for pid, s in stock.get_many([i for i in ids.split(",") if i][:100]).items()}


@router.post("/stock/refresh")
def stock_refresh():
    """The scheduled check. The website's route in front of it only lets the scheduler through."""
    return stock.refresh()


@team.get("")
def team_table(_me: dict = Depends(admin_auth.require("carts.view"))):
    return service.table()


@team.post("/refresh")
def team_refresh(_me: dict = Depends(admin_auth.require("carts.change"))):
    return stock.refresh()


@team.post("/resume")
def team_resume(_me: dict = Depends(admin_auth.require("admins.manage"))):
    """An owner has sorted out why the store refused the checks."""
    service.resume()
    return {"ok": True}


class Manual(BaseModel):
    status: Literal["in_stock", "out_of_stock"] | None = None  # None hands it back to the live check


class ManualMany(Manual):
    ids: list[str] = Field(min_length=1, max_length=2000)


@team.post("/manual")
def team_manual_many(req: ManualMany, me: dict = Depends(admin_auth.require("carts.change"))):
    """The switch for many products at once. One wrong id and nothing changes."""
    if not all(i in shop.BY_ID for i in req.ids):
        return JSONResponse({"message": "One of those isn't a product any more. Reload the page, then try again."}, status_code=404)
    service.set_many(req.ids, req.status, me["name"])
    return {"ok": True, "changed": len(set(req.ids))}


@team.post("/{pid}/manual")
def team_manual(pid: str, req: Manual, me: dict = Depends(admin_auth.require("carts.change"))):
    if pid not in shop.BY_ID:
        return JSONResponse({"message": "No such product."}, status_code=404)
    service.set_manual(pid, req.status, me["name"])
    return {"ok": True, "stock": stock.get_stock(pid)}


class Match(BaseModel):
    key: str | None = Field(default=None, max_length=120)  # None: the store doesn't have it


@team.post("/{pid}/match")
def team_match(pid: str, req: Match, me: dict = Depends(admin_auth.require("carts.change"))):
    if pid not in shop.BY_ID:
        return JSONResponse({"message": "No such product."}, status_code=404)
    if not service.set_match(pid, req.key, me["name"]):
        return JSONResponse({"message": "That item isn't on the menu any more. Pick another."}, status_code=409)
    return {"ok": True, "stock": stock.get_stock(pid)}
