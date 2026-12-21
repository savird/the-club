"""Settings for the concierge agent. Secrets come from the environment, never from code."""
import json
import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[2]  # cfs-backend/ (this file is app/core/config.py)
ROOT_DIR = BACKEND_DIR.parent  # the repo root: one shared .env.local for the frontend and the backend
DATA_DIR = BACKEND_DIR / "data"  # the backend owns the shop's data; the website fetches it (GET /data)

# First file wins for each variable; real environment variables beat all of them.
for env_file in (ROOT_DIR / ".env.local", ROOT_DIR / ".env"):
    if env_file.exists():
        load_dotenv(env_file, override=False)

API_KEY = os.getenv("ANTHROPIC_API_KEY") or os.getenv("ANTHROPIC_KEY")
MODEL = os.getenv("NORA_MODEL", "claude-sonnet-5-5")  # the model named in the demo brief
EFFORT = os.getenv("NORA_EFFORT", "medium")
# Spoken turns favor speed: less deliberation before Val answers out loud.
VOICE_EFFORT = os.getenv("NORA_VOICE_EFFORT", "low")
MAX_STEPS = int(os.getenv("NORA_MAX_STEPS", "8"))
PORT = int(os.getenv("NORA_AGENT_PORT", "8100"))

# Val's voice mode has two methods; VAL_VOICE picks which one members get:
#   openai   (default) OpenAI Realtime, "GPT live": GPT listens, answers out loud and uses Val's tools,
#            all in one live connection, so she starts talking within about half a second.
#   deepgram the original method: Deepgram transcribes, Claude writes the reply, Deepgram's Sienna says it.
# Without an OpenAI key the shop uses deepgram. Typed chat is always Claude.
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
VOICE_METHOD = os.getenv("VAL_VOICE", "openai").strip().lower()
if VOICE_METHOD not in ("openai", "deepgram") or (VOICE_METHOD == "openai" and not OPENAI_API_KEY):
    VOICE_METHOD = "deepgram"
REALTIME_MODEL = os.getenv("VAL_REALTIME_MODEL", "gpt-realtime")
REALTIME_VOICE = os.getenv("VAL_REALTIME_VOICE", "marin")


def load(name: str):
    return json.loads((DATA_DIR / name).read_text())
