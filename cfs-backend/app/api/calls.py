"""The call log behind the admin's call queue."""
from typing import Literal

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import shop
from app.store import call_log

router = APIRouter()


class CallNew(BaseModel):
    id: str = Field(default="", max_length=40)
    member: str | None = Field(default=None, max_length=40)
    phone: str = Field(default="", max_length=40)
    via: Literal["button", "nora", "inbound", "callback"] = "button"
    provider: str = Field(default="", max_length=20)
    status: Literal["ringing", "failed"] = "ringing"


class CallUpdate(BaseModel):
    status: Literal["ringing", "connected", "missed", "unanswered", "failed"] | None = None
    resolved: bool | None = None


@router.post("/calls")
def calls_add(req: CallNew):
    """The shop logs a call it placed (or one that came in) for the admin's call queue."""
    member = req.member if req.member in shop.MEMBERS else shop.member_for_phone(req.phone)
    return {"id": call_log.add(member=member, phone=req.phone, via=req.via, provider=req.provider, status=req.status, call_id=req.id)}


@router.patch("/calls/{cid}")
def calls_update(cid: str, req: CallUpdate):
    """The phone service reports how a call went."""
    c = call_log.update(cid, status=req.status, resolved=req.resolved)
    return c or JSONResponse({"message": "No such call."}, status_code=404)
