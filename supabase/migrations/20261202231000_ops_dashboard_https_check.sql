-- Postgres caps a regex repetition count at 255, so the link check measures length separately.
create or replace function ops_private.https(v text) returns text
language sql immutable set search_path = '' as $$
  select case when length(v) <= 500 and v ~ '^https://[^[:space:]<>"]+$' then v end $$;
