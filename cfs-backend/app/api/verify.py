"""ID and medical card checks for the join flow."""
import logging
from typing import Literal

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent import verify
from app.agent.turn import client

log = logging.getLogger("nora")

router = APIRouter()


class VerifyRequest(BaseModel):
    kind: Literal["id", "medical"]
    image: str = Field(min_length=32, max_length=9_000_000)  # data: URL of the front of the card
    name: str = Field(min_length=1, max_length=120)  # the name the member entered (or the name read from their ID)
    dob: str = Field(default="", max_length=10)  # YYYY-MM-DD the member entered (ID only)


@router.post("/verify")
async def verify_document(req: VerifyRequest):
    """Read an ID or medical card photo and check it against what the member entered. Nothing is stored."""
    if client is None:
        return JSONResponse({"message": "No API key."}, status_code=503)
    try:
        read = await verify.read_document(client, req.image, req.kind)
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)
    except Exception:
        log.exception("document read failed")
        return JSONResponse({"message": "The card couldn't be read right now. Try again."}, status_code=502)
    return verify.check_id(read, req.name, req.dob) if req.kind == "id" else verify.check_medical(read, req.name)
