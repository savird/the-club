-- Everything the backend keeps (cfs-backend/app/store/kv.py): records, counters, claims and locks in val.kv; lists of
-- ids and queues in val.kv_list. Only the backend reads or writes it, over POSTGRES_URL. The schema isn't one the Data
-- API serves, nobody else is granted anything, and Row Level Security is on with no policies, so the keys a browser
-- can hold open nothing here.
create schema if not exists val;

create table if not exists val.kv (
  key text primary key,
  value text not null,        -- JSON, as text: kept exactly as written, and compared when it's changed
  expires_at timestamptz      -- null: kept. Past: treated as gone, and cleared away a few at a time
);
create index if not exists kv_expired on val.kv (expires_at) where expires_at is not null;

create table if not exists val.kv_list (
  id bigint generated always as identity primary key,  -- the order things were added
  key text not null,
  value text not null,
  expires_at timestamptz
);
create index if not exists kv_list_key on val.kv_list (key, id);
create index if not exists kv_list_expired on val.kv_list (expires_at) where expires_at is not null;

alter table val.kv enable row level security;
alter table val.kv_list enable row level security;

revoke all on schema val from public;
revoke all on all tables in schema val from public;
alter default privileges in schema val revoke all on tables from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema val from %I', r);
      execute format('revoke all on all tables in schema val from %I', r);
      execute format('revoke all on all sequences in schema val from %I', r);
    end if;
  end loop;
end $$;
