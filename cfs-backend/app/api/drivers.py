"""The dashboard's Drivers page. The work is in app/channels/team.py, which admin texts use too."""
from typing import Any, Awaitable

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.channels import onfleet, team
from app.core import admin_auth

router = APIRouter(prefix="/admin/drivers")
MANAGE = Depends(admin_auth.require("drivers.manage"))


async def _done(change: Awaitable[Any]) -> Any:
    try:
        return {"ok": True, "driver": await change}
    except team.TeamError as e:
        return JSONResponse({"message": e.message, "field": e.field}, status_code=e.status)


@router.get("")
def list_all(me: dict = Depends(admin_auth.require("drivers.view"))):
    return {"drivers": team.list_drivers(me), "onfleet": [{"id": w["id"], "name": w["name"]} for w in onfleet.drivers()] if onfleet.ENABLED else None}


class Details(BaseModel):
    name: str | None = Field(default=None, max_length=60)
    username: str | None = Field(default=None, max_length=60)
    phone: str | None = Field(default=None, max_length=30)
    vehicle: str | None = Field(default=None, max_length=60)
    plate: str | None = Field(default=None, max_length=20)
    onfleet_id: str | None = Field(default=None, max_length=40)


class New(Details):
    name: str = Field(max_length=60)
    username: str = Field(max_length=60)
    password: str = Field(max_length=200)


class Password(BaseModel):
    password: str = Field(max_length=200)


class Active(BaseModel):
    active: bool


@router.post("")
async def add(req: New, me: dict = MANAGE):
    return await _done(team.create_driver(me, **req.model_dump(exclude_none=True)))


@router.patch("/{did}")
async def change(did: str, req: Details, me: dict = MANAGE):
    return await _done(team.update_driver(me, did, **req.model_dump(exclude_none=True)))


@router.post("/{did}/password")
async def password(did: str, req: Password, me: dict = MANAGE):
    return await _done(team.set_driver_password(me, did, req.password))


@router.post("/{did}/active")
async def active(did: str, req: Active, me: dict = MANAGE):
    return await _done(team.set_driver_active(me, did, req.active))


@router.delete("/{did}")
async def remove(did: str, me: dict = MANAGE):
    return await _done(team.delete_driver(me, did))
