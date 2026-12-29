"""The page behind a driver's one-time password link (core/driver_reset.py). The link itself is the permission."""
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.channels.team import TeamError
from app.core import driver_reset
from app.store import admins

router = APIRouter()


class Token(BaseModel):
    token: str = Field(min_length=20, max_length=100)


class NewPassword(Token):
    password: str = Field(max_length=200)


def _problem(e: TeamError | admins.Refused) -> JSONResponse:
    return JSONResponse({"message": e.message, "field": getattr(e, "field", None)}, status_code=e.status)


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
