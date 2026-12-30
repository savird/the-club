"""The dashboard's Routes page (/admin/routes): plan today's routes, then send them. The work is in channels/routes.py."""
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.channels import routes
from app.channels.team import TeamError
from app.core import admin_auth

router = APIRouter(prefix="/admin/routes")
MAY = Depends(admin_auth.require("orders.assign_driver"))


class Group(BaseModel):
    driver: str = Field(max_length=40)
    orders: list[str] = Field(max_length=100)


class Plan(BaseModel):
    drivers: list[str] = Field(max_length=2)
    routes: list[Group] | None = Field(default=None, max_length=2)


class Send(BaseModel):
    routes: list[Group] = Field(max_length=2)
    text: bool = True


def _no(e: TeamError) -> JSONResponse:
    return JSONResponse({"message": e.message}, status_code=e.status)


@router.post("/plan")
async def plan(req: Plan, _me: dict = MAY):
    try:
        return await routes.plan(req.drivers, [g.model_dump() for g in req.routes] if req.routes is not None else None)
    except TeamError as e:
        return _no(e)


@router.post("/send")
async def send(req: Send, _me: dict = MAY):
    try:
        return await routes.send([g.model_dump() for g in req.routes], req.text)
    except TeamError as e:
        return _no(e)
