"""eZePay (mock) routes: the payment page's session, its real-time postback, the admin's Payments
tab and the member's auto-pay. See app/channels/ezepay.py for what each part models."""
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from app.channels import ezepay
from app.core import admin_auth, member_auth
from app.store import orders

router = APIRouter()


class SessionNew(BaseModel):
    order_id: str = Field(max_length=20)
    key: str = Field(default="", max_length=40)  # from a texted link
    channel: Literal["web", "text", "phone", "team", "autopay"] = "web"
    return_path: str = Field(default="", max_length=300)


@router.post("/ezepay/sessions")
def session_new(req: SessionNew, me: dict | None = Depends(member_auth.maybe)):
    o = orders.get(req.order_id)
    if not o or not orders.may_see(o, me, req.key):
        return JSONResponse({"message": "No such order."}, status_code=404)
    rp = req.return_path if req.return_path.startswith("/") and not req.return_path.startswith("//") else ""
    s = ezepay.create_session(req.order_id, req.channel, rp)
    if not s:
        return JSONResponse({"message": "No such order."}, status_code=404)
    return {"id": s["id"], "url": f"/pay/ezepay/{s['id']}", "amount": s["amount"], "order_id": s["order"]}


@router.get("/ezepay/sessions/{sid}")
def session_get(sid: str):
    v = ezepay.session_view(sid)
    if not v:
        return JSONResponse({"message": "This payment link has expired."}, status_code=404)
    return v


class BankAccount(BaseModel):
    routing: str = Field(max_length=12)
    account: str = Field(max_length=20)
    holder: str = Field(default="", max_length=80)
    type: Literal["checking", "savings"] = "checking"


class Authorize(BaseModel):
    account: Literal["enrolled"] | BankAccount = "enrolled"
    agree: bool = False


@router.post("/ezepay/sessions/{sid}/authorize")
def session_authorize(sid: str, req: Authorize):
    if not req.agree:
        return JSONResponse({"message": "Agree to the ACH authorization to continue."}, status_code=400)
    try:
        acct = req.account if req.account == "enrolled" else req.account.model_dump()
        return ezepay.authorize(sid, acct)
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)


@router.post("/ezepay/postback")
async def postback(request: Request):
    """eZePay's real-time postback (signed). In test mode eZePay is us, but the path is the real one."""
    r = ezepay.handle_postback(await request.body(), request.headers.get("x-ezepay-signature", ""))
    return r if r.get("ok") else JSONResponse(r, status_code=401)


# ---------- admin (signed-in admins only, by role) ----------

@router.get("/admin/payments", dependencies=[Depends(admin_auth.require("payments.view"))])
def admin_payments():
    return ezepay.admin_view()


class PaymentAction(BaseModel):
    action: Literal["settle", "return"]
    code: str = Field(default="R01", max_length=4)


class PhonePayment(BaseModel):
    order_id: str = Field(max_length=20)


@router.post("/admin/payments/phone", dependencies=[Depends(admin_auth.require("payments.take"))])
def admin_phone_payment(req: PhonePayment):
    try:
        return {"payment": ezepay.pay_with_enrolled(req.order_id, "phone")}
    except ValueError as e:
        return JSONResponse({"message": str(e)}, status_code=400)


@router.get("/admin/payments/reconciliation", dependencies=[Depends(admin_auth.require("payments.view"))])
def admin_reconciliation(date: str = Query("", max_length=10)):
    body, name = ezepay.reconciliation_csv(date)
    return Response(body, media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/admin/payments/{pid}", dependencies=[Depends(admin_auth.require("payments.update"))])
def admin_payment_action(pid: str, req: PaymentAction):
    p = ezepay.settle(pid) if req.action == "settle" else ezepay.return_payment(pid, req.code)
    if not p:
        return JSONResponse({"message": "No such payment."}, status_code=404)
    return p


# ---------- member auto-pay + statements ----------

@router.get("/ezepay/autopay")
def autopay_get(me: dict = Depends(member_auth.signed_in)):
    return ezepay.autopay_view(me["id"])


class AutopayPut(BaseModel):
    autopay: bool


@router.put("/ezepay/autopay")
def autopay_put(req: AutopayPut, me: dict = Depends(member_auth.signed_in)):
    ezepay.set_autopay(me["id"], req.autopay)
    return ezepay.autopay_view(me["id"])
