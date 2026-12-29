# Rules for every agent

- Work in your own git worktree and branch. Edit only files you own (see CONTRACTS.md). If you need another file changed, ask the orchestrator.
- Read the existing code first and extend it. Do not rebuild what works.
- Use a dev database, never production. Migrations must be additive.
- Never commit secrets. Never send real texts, place real calls, take real payments or place real orders.
- Keep the 21+ age gate, ID steps and purchase limits working.
- Use the exact copy given, including capitals.
- Before finishing: build, typecheck, lint and tests pass, and you have run the feature yourself.
- Report: what changed, files, migrations, env vars, how you tested it, and what is not working. Never report something as tested if you did not run it.

## How those apply in this repo

- **Dev database.** The store is Supabase Postgres when `POSTGRES_URL` is set, otherwise memory. Its tables only hold keys and values, so "additive" means new keys and new optional fields, and code that still reads records written before your change. `VAL_TEST_STORE=postgres` runs the backend tests on a throwaway Postgres on this machine. A new kind of key goes in the list in `cfs-backend/scripts/store.py`.
- **`club/.env.local` is off limits.** It holds the shared store and live texting, calling and AI keys. Don't copy, link or source it. Start the backend with a clean environment: `env -i PATH="$PATH" HOME="$HOME" .venv/bin/uvicorn main:app --port <yours>`, adding only the variables you need.
- **Texts and calls.** Use the stand-ins in `cfs-backend/tests` (`fake_phone.py`, `people.py`) or `NORA_SMS_DRY_RUN=1`.
- **This repo has been infected with malware three times.** Install with `npm ci --ignore-scripts`. Never check out older commits of `address-autocomplete`, `ezepay-mock`, `fix/call-dialog-iphone`, `rebrand-val-trip-reports` or `val-live-voice`. Stop and tell the orchestrator if you see a file called `init`, very long lines in a config file, or `.env*` missing from `.gitignore`.
- **Do not push or deploy.** The orchestrator merges locally. Vercel builds every pushed branch.
- **Order statuses** are `confirmed`, `packed`, `out`, `delivered`, `canceled`. Never add one, and never rename or remove a field of the driver API's Order, Board or Pay: the installed iOS app decodes them strictly.
- **Names.** The product is "Val". The company is "Copperstate Farms". Leave env vars, database keys (`club:*`), URLs and webhook paths (`/api/nora/...`) as they are.
- Use your own ports, and stop only processes you started.

## Checks

```bash
cd cfs-backend && .venv/bin/python -m unittest discover -s tests -t .
cd cfs-frontend && npx tsc --noEmit && npm run lint && npm run build
```

Baseline at `97e1cec`: 126 backend tests, typecheck, lint and build all pass. Known: a signed-out `/admin` page logs a 401 from `/api/admin/overview`.
