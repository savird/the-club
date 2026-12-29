"""What admin by text needs from the web: setting your text PIN, and the page behind a driver's one-time password link."""
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.channels import admin_text, support
from app.channels.team import TeamError
from app.core import admin_auth, driver_reset
from app.store import admin_log, admin_pins, admins

router = APIRouter()


@router.get("/admin/pin")
def pin_get(me: dict = Depends(admin_auth.signed_in)):
    return {"set": admin_pins.is_set(me)}


class Pin(BaseModel):
    pin: str = Field(max_length=20)


@router.put("/admin/pin")
def pin_put(req: Pin, me: dict = Depends(admin_auth.signed_in)):
    """Your own PIN only. It ends admin mode on your phone, and your phone is told, in case it wasn't you."""
    try:
        admin_pins.save(me, req.pin.strip())
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    admin_text.end(me)
    entry = admin_log.start(me, "set text PIN", via="dashboard")
    admin_log.done(entry, "done")
    support.text(me, "Your Val text PIN was just set on the dashboard. If that wasn't you, tell an owner now.")
    return {"set": True}


class Token(BaseModel):
    token: str = Field(min_length=20, max_length=100)


class NewPassword(Token):
    password: str = Field(max_length=200)


def _problem(e: TeamError | admins.Refused) -> JSONResponse:
    return JSONResponse({"message": e.message}, status_code=e.status)


@router.post("/driver-password/look")
def driver_password_look(req: Token):
    try:
        return driver_reset.look(req.token)
    except (TeamError, admins.Refused) as e:
        return _problem(e)


@router.post("/driver-password")
async def driver_password_set(req: NewPassword):
    try:
        return await driver_reset.use(req.token, req.password)
    except (TeamError, admins.Refused) as e:
        return _problem(e)
