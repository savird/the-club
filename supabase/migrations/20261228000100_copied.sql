-- What the one-off copy from the old store (cfs-backend/scripts/store.py copy) wrote, so that running it again never
-- overwrites or brings back something that has changed here since. Safe to drop once the old store is gone.
create table if not exists val.copied (
  kind text not null,  -- 'kv' or 'list'
  key text not null,
  hash text not null,
  primary key (kind, key)
);
alter table val.copied enable row level security;
