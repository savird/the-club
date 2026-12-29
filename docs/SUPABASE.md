# The database: Supabase

Everything Val keeps is in Supabase Postgres, in a schema called `val`. Only the backend touches it.

| Table | Holds |
|---|---|
| `val.kv` | every record, counter, claim, lock and one-time code: a key, its value (JSON as text) and when it expires |
| `val.kv_list` | lists of ids (orders, accounts, the staff log) and the queue of texts waiting for an answer |
| `val.copied` | what the copy from the old store wrote, so running it again overwrites nothing newer |

- **Who can read it:** only the backend, through `POSTGRES_URL`. The Data API doesn't serve this schema, nobody else is granted anything, and Row Level Security is on with no policies. The publishable, anon and secret keys were all refused on `val-dev`.
- **Live updates:** each change to a cart or a driver chat sends "changed" through Supabase Realtime, on a topic that can't be guessed. It never says what changed. The page then asks the backend, which checks who is asking. Without Realtime, pages ask every second or so instead.
- **Vercel needs**, in Production and Preview: `POSTGRES_URL` (the transaction pooler, port 6543), `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. The backend won't start on Vercel without the first one, or before the tables exist. It never creates them.
- **Leave on** in Supabase: Realtime Settings > Allow public access. The live updates use it.

---

# Moving the live site from Upstash to Supabase

**Orders are closed for about 15 minutes.** That's an estimate: the copy itself took seconds with test data. The site stays up, and carts, chat and tracking go on working. Pick a quiet time with no delivery on the road, and ask the pilot customers and drivers to stay off the site meanwhile.

**Why not take the whole site offline?** Vercel blocks new deployments while a project is paused, and says resuming can take a few minutes. The old site would come back for longer than the gap below, which is about a minute. The second copy (step 9) picks up whatever is saved in that gap.

**Who does what.** Steps marked **YOU** need the user: they use production credentials or the dashboard. No step deletes or changes anything in Upstash; the copy can only read from it.

## Before the day

**1. YOU: write the settings file.** In Terminal:

```bash
mkdir -p -m 700 ~/val-switch && touch ~/val-switch/settings && chmod 600 ~/val-switch/settings && open -e ~/val-switch/settings
```

Put these three lines in it, with the real values, and save:

```
POSTGRES_URL=
KV_REST_API_URL=
KV_REST_API_READ_ONLY_TOKEN=
```

| Name | Where to find it |
|---|---|
| `POSTGRES_URL` | Supabase > **val-prod** > Connect > Transaction pooler (port 6543), with the database password in it |
| `KV_REST_API_URL`, `KV_REST_API_READ_ONLY_TOKEN` | Upstash > the live database > REST API, with "Read-Only Token" chosen |

Note val-prod's **project ref**: the part of its dashboard address after `/project/`. Below it's `REF`.

**2. YOU: check Vercel** > Settings > Environment Variables. **Production** has the four names listed at the top of this page, all from **val-prod**. Leave the old `KV_...` ones: going back needs them.

**3. Get ready to run the commands.** From a clean copy of the release that has no `.env.local` in it:

```bash
cd cfs-backend
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
alias store='.venv/bin/python scripts/store.py --env ~/val-switch/settings --project REF'
```

**4. YOU: create the tables, then look at what would be copied.** Neither command changes the live site.

```bash
store migrate
store copy
```

Expect from `migrate`: two lines starting `applied`, then `val.copied`, `val.kv` and `val.kv_list`, each `row level security on`.
Expect from `copy`: counts by kind, all under `added`, then `DRY RUN: nothing was saved.`
`STOPPED:` means nothing was done; the line says why. A kind marked `NOT KNOWN` is still copied, but ask what it is first.

**5. Build the release without putting it live.** From the repo root (needs a Vercel login; the first run asks which project to link):

```bash
npx vercel@latest --prod --skip-domain
```

It prints an address for this build. Open `<address>/shop`: the products must load. If it fails to start, read the function log; it says so when `POSTGRES_URL` or the tables are missing.
**Don't sign up, order or add to a cart there:** it already uses val-prod. **Don't push `main` yet either:** Vercel would put it live at once.

## The switch

**6. YOU: close orders.** At `/admin/hours`, write down the current settings, then set hours that are over for today, such as 03:00 to 03:01, and save. Try an order: it must be refused.
Check that nothing on a Mac is answering texts: `pgrep -fl "uvicorn main:app"` must print nothing on any Mac that ran the bridge. (Texts go through Sendblue on the hosted site.)

**7. YOU: copy and compare.**

```bash
store copy --write
store compare
```

**The check that must pass:** `compare` ends with `MATCH: both stores hold the same.`, with 0 in the missing, differs and only new columns of the TOTAL line.
`NOT THE SAME` usually means someone used the site in between: run both again. If it still isn't `MATCH` after three tries, stop here. Open orders again (step 11); nothing has changed for customers.

**8. Put the release live,** straight after `MATCH`:

```bash
npx vercel@latest promote <address from step 5>
```

**9. YOU: copy once more,** as soon as the live site shows the new version:

```bash
store copy --write
```

Mostly `same already`. If it says `A PERSON MUST LOOK`, run `store --show-keys copy` and settle those by hand before opening. (`compare` won't say MATCH any more, because the new site is in use.)

**10. YOU: check the live site and take a backup.** Sign in as yourself: your account, past orders and cart are there. Open a cart in two windows, change it in one, and the other follows within about two seconds. At `/admin`, the orders, customers and drivers are there. Add the drivers now if the list is empty. At `/admin/stock`, run a stock check: until the first one, everything reads "Out of stock" (it also runs by itself every 30 minutes). Then:

```bash
store backup ~/val-backups
```

## The point of no return

**11. YOU: open orders again** at `/admin/hours`, with the settings from step 6.

**Before this step, going back loses almost nothing:** at most what someone did on the new site since step 8.
**After it, going back loses every order, sign-up and cart change made since step 8** on the live site. They'd still be in Supabase, but the old site can't see them. From here on, fix problems by going forward.

**12. Push `main`,** so GitHub matches what's live. Vercel builds and publishes the same code again.

**Going back:** Vercel > the project > Instant Rollback, to the deployment that was live before step 8. (The free plan only offers the previous one, so do it before step 12.) The old site reads Upstash again, which hasn't been touched. Then open orders in the old site's `/admin/hours`. Vercel stops putting new builds live by itself after a rollback, until you promote one.

**Later:** keep the Upstash database for at least the pilot. `club/.env.local` on the Mac still holds its values; replace them with Supabase's before running anything from that folder, or it will use the old data. Delete `~/val-switch` once you're done.

## How the second copy decides

It remembers what it wrote. For each key, it compares that with both stores as they are now:

| In Upstash since the first copy | In Supabase since the first copy | What happens |
|---|---|---|
| new | nothing there | copied |
| changed | not changed | updated from Upstash |
| not changed | changed or deleted | kept as it is in Supabase |
| gone (deleted, used or expired) | not changed | removed from Supabase |
| changed | changed or deleted | **kept as it is in Supabase, and listed for a person** |
| a list with new entries | the same list with new entries | joined, so no order or account is lost; the order of entries can differ |

It never goes by the time, only by what changed. The first five rows are the same for every kind of thing:

- **Accounts, orders, carts, drivers:** as above. An order placed on one side has its own key, so it can't clash.
- **Counters** (wrong passwords, texts per day): the changed side wins. Changed in both: Supabase's number stays, and it's listed.
- **Claims and one-time codes:** one used up on the old site is removed, so it can't be used twice.
- **Things that expire** keep the time they had left.
- **Locks** (15 seconds) aren't copied.

---

# Backups

The free plan has none, so take one **before any change to the database, and once a day during the pilot**. It needs only `POSTGRES_URL` in the settings file:

```bash
store backup ~/val-backups
```

It prints how many records it saved and where. The file is readable only by you and holds customers' details: keep it off shared drives, and delete old ones. It refuses to save inside a git repo.

**Restoring** replaces everything in the database with the backup. Close orders first.

```bash
store restore ~/val-backups/<file>                      # an empty database, dry run
store restore ~/val-backups/<file> --replace            # one with data, dry run
store restore ~/val-backups/<file> --replace --write    # really do it; it saves what was there first
```

A backup that was cut off is refused.
