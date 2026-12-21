"""Val's live voice (VAL_VOICE=openai): OpenAI Realtime, "GPT live".

The browser talks to OpenAI directly over WebRTC, so audio never passes through us and she answers
within about half a second. We only:
  - mint a short-lived client secret (the real OPENAI_API_KEY never reaches the browser), with Val's
    instructions, her tools and her voice baked into the session, and
  - run her tools when GPT calls them (api/voice.py), with the same run_tool the Claude chat uses, so
    cards, cart moves and checkout look exactly the same on the page.

The original voice method (Deepgram listening, Claude thinking, Deepgram speaking) is untouched; it's
used when VAL_VOICE=deepgram. Typed chat is always Claude.
"""
import asyncio
import copy
import json
import urllib.error
import urllib.request
from typing import Literal

from app.agent import shop
from app.agent.prompt import SYSTEM_PROMPT
from app.agent.tools import _TOOLS
from app.core import config

CLIENT_SECRETS_URL = "https://api.openai.com/v1/realtime/client_secrets"

# How long the browser has to open the connection with the secret. The call itself can run longer.
SECRET_SECONDS = 120

LIVE_VOICE = """
Live voice (this conversation)
- You are talking with the shopper live, out loud, by voice, on the shop page. Everything you say is heard, not read, and it's also shown as text in the chat window.
- The "[spoken]" and "[phone]" markers above don't apply here: every turn is spoken. Ignore show_products' spoken field.
- Speak like a person: warm, relaxed, one to three short sentences, then stop and let them talk. Say prices the way a person would ("about thirty-four dollars") and never read out product ids, codes or symbols.
- Always speak first: begin every reply with a few words out loud ("Sure, let me take a look.", "Good choice, adding it now.") BEFORE any tool call, in the same reply, so they hear you right away. Never start a reply with a silent tool call.
- When you recommend, call show_products with the picks (the cards appear on screen) and talk about them in a sentence or two. Then call suggest_replies.
- If you're interrupted, stop and listen. If you didn't catch something, ask them to say it again.
- Speak English unless they speak to you in another language."""


def _account_line(account: Literal["guest", "member"], member_id: str | None) -> str:
    if account == "member":
        first = shop.member(member_id)["first"]
        return f'\nWho you are talking to\n- The shopper is "[account: member, {first}]": a signed-in member named {first}.'
    return '\nWho you are talking to\n- The shopper is "[account: guest]": not signed in and not a member.'


def _recent(transcript: list[dict]) -> str:
    """What was already said in the chat window (typed or spoken), so the voice picks up where it left off."""
    lines = []
    for m in transcript[-16:]:
        text = " ".join(str(m.get("text") or "").split())[:400]
        if text:
            lines.append(f'{"Shopper" if m.get("from") == "member" else "You"}: {text}')
    if not lines:
        return ""
    return "\nThe conversation so far (continue from here; don't greet them again)\n" + "\n".join(lines)


def _tools() -> list[dict]:
    """Val's tools in OpenAI's function format. Same names and inputs, so run_tool runs them unchanged."""
    out = []
    for t in _TOOLS:
        params = copy.deepcopy(t["input_schema"])
        if t["name"] == "show_products":
            params.get("properties", {}).pop("spoken", None)  # the live voice just talks
        out.append({"type": "function", "name": t["name"], "description": t["description"], "parameters": params})
    return out


def instructions(account: Literal["guest", "member"], member_id: str | None, transcript: list[dict]) -> str:
    return SYSTEM_PROMPT + "\n" + LIVE_VOICE + _account_line(account, member_id) + _recent(transcript)


async def client_secret(account: Literal["guest", "member"], member_id: str | None, transcript: list[dict]) -> dict:
    """A short-lived secret the browser uses to open Val's live voice with OpenAI."""
    session = {
        "type": "realtime",
        "model": config.REALTIME_MODEL,
        "instructions": instructions(account, member_id, transcript),
        "tools": _tools(),
        "tool_choice": "auto",
        "max_output_tokens": 1024,
        "audio": {
            "input": {
                "noise_reduction": {"type": "near_field"},
                # the member's words, shown in the chat as they talk
                "transcription": {"model": "gpt-4o-mini-transcribe", "language": "en"},
                # waits for the end of a thought, not just a pause for breath; talking over her cuts her off
                "turn_detection": {"type": "semantic_vad", "eagerness": "auto", "create_response": True, "interrupt_response": True},
            },
            "output": {"voice": config.REALTIME_VOICE},
        },
    }
    payload = {"expires_after": {"anchor": "created_at", "seconds": SECRET_SECONDS}, "session": session}
    body = await asyncio.to_thread(_post, CLIENT_SECRETS_URL, payload)
    return {"value": body["value"], "expires_at": body.get("expires_at"), "model": config.REALTIME_MODEL}


def _post(url: str, payload: dict) -> dict:
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode(), method="POST",
        headers={"Authorization": f"Bearer {config.OPENAI_API_KEY}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"OpenAI realtime session failed ({e.code}): {e.read()[:300]!r}") from None
