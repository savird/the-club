"""Backend tests. From cfs-backend/: .venv/bin/python -m unittest discover -s tests -t .

They use made-up 555 numbers, the in-memory store and dry-run texting. Nothing is texted, called,
charged or sent to Onfleet, whatever .env.local holds.
"""
import os

for _k in ("POSTGRES_URL", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "ONFLEET_API_KEY",
           "NORA_AGENT_SECRET", "NORA_SMS_PROVIDER", "NORA_SMS_ALLOW", "NORA_SMS_SEND_ONLY", "NORA_SMS_BRIDGE", "NORA_PUBLIC_URL",
           "ANTHROPIC_API_KEY", "ANTHROPIC_KEY", "OPENAI_API_KEY", "VERCEL"):
    os.environ[_k] = ""
os.environ["NORA_SMS_DRY_RUN"] = "1"
os.environ["STOCK_SOURCE"] = "catalog"  # no live menu: stock is what catalog.json says
os.environ["VAL_OWNER_PHONES"] = "+1 602 555 0101"

from app.core import passwords  # noqa: E402
from app.stock import sources  # noqa: E402

sources.SolFlowerUniversity.SITE = "http://127.0.0.1:9"  # nothing answers there: no test can reach the real menu

passwords.LOG2_N, passwords.P = 4, 1  # quick hashes; test_passwords.py checks the real settings

if os.environ.get("VAL_TEST_STORE") == "postgres":  # the same tests, with a throwaway Postgres on this machine behind them
    from tests import pg  # noqa: E402

    pg.behind_everything()

from app.channels import driver_push  # noqa: E402

driver_push._post = lambda address, auth: 201  # no test ever calls Google, Apple or Mozilla
