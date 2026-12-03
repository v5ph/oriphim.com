-- The private operations page at oriphim.com/analytics: agent runs, activity, todos, documents,
-- pipeline snapshots and page views. Only accounts listed in ops_admins can read any of it.
--
-- Two ways in, and neither can read anything back:
--   ops_report(token, payload)  agents report after each run, with a per-agent token whose sha256
--                               is kept in ops_private.report_tokens (never the token itself);
--   log_visit(path, ...)        page views, called by the /api/v Pages Function.
--
-- Add an admin:   insert into public.ops_admins (user_id) values ('<auth user id>');
-- Add an agent token (run where the token never appears in logs or the repo):
--   insert into ops_private.report_tokens (agent, token_hash)
--   values ('outreach', encode(sha256(convert_to('<token>', 'UTF8')), 'hex'));
-- Revoke one:     update ops_private.report_tokens set revoked_at = now() where agent = 'outreach';

create schema if not exists ops_private;
revoke all on schema ops_private from public, anon, authenticated;

-- ---------------------------------------------------------------- admins
create table public.ops_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.ops_admins enable row level security;
revoke all on public.ops_admins from anon, authenticated;
grant select on public.ops_admins to authenticated;
-- A signed-in account can see only whether it is itself an admin.
create policy ops_admins_self on public.ops_admins
  for select to authenticated using (user_id = (select auth.uid()));

create function public.is_ops_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.ops_admins where user_id = (select auth.uid())) $$;
revoke all on function public.is_ops_admin() from public, anon;
grant execute on function public.is_ops_admin() to authenticated;

-- ---------------------------------------------------------------- tables
-- Which agents exist, so the page itself carries no business detail.
create table public.ops_agents (
  key text primary key check (key ~ '^[a-z0-9-]{1,40}$'),
  name text not null,
  description text not null default '',
  schedule text not null default '',
  built boolean not null default false,
  sort int not null default 100
);
insert into public.ops_agents (key, name, description, schedule, built, sort) values
  ('outreach', 'Outreach drafts',
   'Finds deep-tech prospects, drafts first emails and follow-ups in Gmail and keeps the sheet in step. Never sends.',
   'Weekdays 5:00 a.m. ET', true, 10),
  ('reply-watcher', 'Reply watcher',
   'Spots real replies, drafts the answer and an experiment plan, and tells you.',
   'Hourly, 8 a.m. to 10 p.m.', false, 20),
  ('delivery', 'Delivery',
   'Runs Ori on an agreed plan, gathers the Evidence Pack and writes your hand-check sheet.',
   'When a plan is agreed', false, 30),
  ('scorecard', 'Friday scorecard',
   'Replies by angle, closer, sector and source, and next week''s mix.',
   'Fridays', false, 40);

create table public.ops_agent_runs (
  id bigint generated always as identity primary key,
  agent text not null,
  status text not null default 'ok' check (status in ('ok', 'partial', 'failed')),
  started_at timestamptz,
  finished_at timestamptz not null default now(),
  summary text not null default '',
  next_run_at timestamptz,
  counts jsonb
);
create index ops_agent_runs_agent_finished on public.ops_agent_runs (agent, finished_at desc);

create table public.ops_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  source text not null,
  kind text not null default 'note',
  text text not null,
  link text check (link is null or link ~ '^https://')
);
create index ops_events_at on public.ops_events (at desc);

create table public.ops_todos (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  source text not null default 'you',
  text text not null check (length(text) between 1 and 500),
  link text check (link is null or link ~ '^https://'),
  due_on date,
  dedupe_key text,
  done_at timestamptz
);
-- An agent re-reporting the same open todo updates it instead of adding a copy.
create unique index ops_todos_open_key on public.ops_todos (source, dedupe_key)
  where done_at is null and dedupe_key is not null;

create table public.ops_documents (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  source text not null default 'you',
  kind text not null default 'other' check (kind in ('nda', 'plan', 'proposal', 'invoice', 'report', 'other')),
  company text not null default '',
  title text not null check (length(title) between 1 and 300),
  status text not null default 'draft' check (status in ('draft', 'sent', 'signed', 'paid', 'void')),
  url text unique check (url is null or url ~ '^https://')
);

create table public.ops_pipeline (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  source text not null,
  counts jsonb not null default '{}'::jsonb,
  prospects int,
  contacted int,
  replied int,
  calls int,
  paid int,
  drafts_to_send int,
  replies_waiting int,
  followups_due int,
  sheet_url text check (sheet_url is null or sheet_url ~ '^https://')
);
create index ops_pipeline_at on public.ops_pipeline (at desc);

-- Page views: no IP address, no cookie, no visitor id. Kept for 90 days (see log_visit).
create table public.site_visits (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  path text not null,
  referrer_host text,
  country text,
  device text
);
create index site_visits_at on public.site_visits (at desc);

create table ops_private.report_tokens (
  token_hash text primary key,
  agent text not null check (agent ~ '^[a-z0-9-]{1,40}$'),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- ---------------------------------------------------------------- access
do $$
declare t text;
begin
  foreach t in array array['ops_agents', 'ops_agent_runs', 'ops_events', 'ops_todos',
                           'ops_documents', 'ops_pipeline', 'site_visits'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.is_ops_admin()))',
                   t || '_admin_read', t);
  end loop;
end $$;

-- The page adds, ticks off and removes todos, and moves a document's status.
grant insert (text, link, due_on) on public.ops_todos to authenticated;
grant update (text, due_on, done_at) on public.ops_todos to authenticated;
grant delete on public.ops_todos to authenticated;
create policy ops_todos_admin_insert on public.ops_todos
  for insert to authenticated with check ((select public.is_ops_admin()) and source = 'you');
create policy ops_todos_admin_update on public.ops_todos
  for update to authenticated using ((select public.is_ops_admin())) with check ((select public.is_ops_admin()));
create policy ops_todos_admin_delete on public.ops_todos
  for delete to authenticated using ((select public.is_ops_admin()));

grant update (status, updated_at) on public.ops_documents to authenticated;
create policy ops_documents_admin_update on public.ops_documents
  for update to authenticated using ((select public.is_ops_admin())) with check ((select public.is_ops_admin()));

-- ---------------------------------------------------------------- helpers
create function ops_private.try_ts(v text) returns timestamptz
language plpgsql stable set search_path = '' as $$
begin return v::timestamptz; exception when others then return null; end $$;

create function ops_private.try_date(v text) returns date
language plpgsql stable set search_path = '' as $$
begin return v::date; exception when others then return null; end $$;

create function ops_private.try_int(v text) returns int
language plpgsql immutable set search_path = '' as $$
begin return greatest(v::int, 0); exception when others then return null; end $$;

-- One line of text: control characters become spaces, trimmed, capped; empty becomes null.
create function ops_private.line(v text, n int) returns text
language sql immutable set search_path = '' as $$
  select nullif(btrim(left(regexp_replace(coalesce(v, ''), '[[:cntrl:]]+', ' ', 'g'), n)), '') $$;

-- Several lines: keeps newlines, drops other control characters.
create function ops_private.para(v text, n int) returns text
language sql immutable set search_path = '' as $$
  select nullif(btrim(left(regexp_replace(replace(coalesce(v, ''), E'\r', ''), '[\x01-\x09\x0b-\x1f\x7f]+', ' ', 'g'), n)), '') $$;

create function ops_private.slug(v text) returns text
language sql immutable set search_path = '' as $$
  select case when lower(v) ~ '^[a-z0-9][a-z0-9:._-]{0,79}$' then lower(v) end $$;

create function ops_private.https(v text) returns text
language sql immutable set search_path = '' as $$
  select case when v ~ '^https://[^[:space:]<>"]{1,490}$' then v end $$;

-- ---------------------------------------------------------------- agents report in
create function public.ops_report(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_agent text;
  v_item jsonb;
  v_run jsonb;
  v_pipe jsonb;
  v_text text;
  v_url text;
  n_events int := 0;
  n_todos int := 0;
  n_closed int := 0;
  n_docs int := 0;
begin
  select t.agent into v_agent
    from ops_private.report_tokens t
   where t.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and t.revoked_at is null;
  if v_agent is null then
    raise exception 'ops_report: unknown or revoked token' using errcode = '28000';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ops_report: payload must be a JSON object' using errcode = '22023';
  end if;

  v_run := p_payload -> 'run';
  if jsonb_typeof(v_run) = 'object' then
    insert into public.ops_agent_runs (agent, status, started_at, finished_at, summary, next_run_at, counts)
    values (
      v_agent,
      case when v_run ->> 'status' in ('ok', 'partial', 'failed') then v_run ->> 'status' else 'ok' end,
      ops_private.try_ts(v_run ->> 'started_at'),
      least(coalesce(ops_private.try_ts(v_run ->> 'finished_at'), now()), now()),
      coalesce(ops_private.para(v_run ->> 'summary', 4000), ''),
      ops_private.try_ts(v_run ->> 'next_run_at'),
      case when jsonb_typeof(v_run -> 'counts') = 'object' and length((v_run -> 'counts')::text) <= 4000
           then v_run -> 'counts' end
    );
  end if;

  for v_item in
    select value from jsonb_array_elements(
      case when jsonb_typeof(p_payload -> 'events') = 'array' then p_payload -> 'events' else '[]'::jsonb end
    ) limit 60
  loop
    v_text := case when jsonb_typeof(v_item) = 'object' then ops_private.line(v_item ->> 'text', 600) end;
    continue when v_text is null;
    insert into public.ops_events (at, source, kind, text, link)
    values (
      least(coalesce(ops_private.try_ts(v_item ->> 'at'), now()), now()),
      v_agent,
      coalesce(ops_private.slug(v_item ->> 'kind'), 'note'),
      v_text,
      ops_private.https(v_item ->> 'link')
    );
    n_events := n_events + 1;
  end loop;

  for v_item in
    select value from jsonb_array_elements(
      case when jsonb_typeof(p_payload -> 'todos') = 'array' then p_payload -> 'todos' else '[]'::jsonb end
    ) limit 30
  loop
    v_text := case when jsonb_typeof(v_item) = 'object' then ops_private.line(v_item ->> 'text', 500) end;
    continue when v_text is null;
    insert into public.ops_todos (source, text, link, due_on, dedupe_key)
    values (
      v_agent,
      v_text,
      ops_private.https(v_item ->> 'link'),
      ops_private.try_date(v_item ->> 'due_on'),
      coalesce(ops_private.slug(v_item ->> 'key'), 'h:' || left(md5(v_text), 16))
    )
    on conflict (source, dedupe_key) where done_at is null and dedupe_key is not null
    do update set text = excluded.text, link = excluded.link, due_on = excluded.due_on;
    n_todos := n_todos + 1;
  end loop;

  -- Todos this agent raised earlier and now knows are done, by key.
  if jsonb_typeof(p_payload -> 'done') = 'array' then
    update public.ops_todos
       set done_at = now()
     where source = v_agent
       and done_at is null
       and dedupe_key in (
         select ops_private.slug(value) from jsonb_array_elements_text(p_payload -> 'done') limit 60
       );
    get diagnostics n_closed = row_count;
  end if;

  for v_item in
    select value from jsonb_array_elements(
      case when jsonb_typeof(p_payload -> 'documents') = 'array' then p_payload -> 'documents' else '[]'::jsonb end
    ) limit 30
  loop
    v_text := case when jsonb_typeof(v_item) = 'object' then ops_private.line(v_item ->> 'title', 300) end;
    continue when v_text is null;
    v_url := ops_private.https(v_item ->> 'url');
    insert into public.ops_documents (source, kind, company, title, status, url)
    values (
      v_agent,
      case when v_item ->> 'kind' in ('nda', 'plan', 'proposal', 'invoice', 'report', 'other') then v_item ->> 'kind' else 'other' end,
      coalesce(ops_private.line(v_item ->> 'company', 160), ''),
      v_text,
      case when v_item ->> 'status' in ('draft', 'sent', 'signed', 'paid', 'void') then v_item ->> 'status' else 'draft' end,
      v_url
    )
    -- Re-reporting a draft never undoes a status set since (on the page or by another report).
    on conflict (url) do update
      set kind = excluded.kind, company = excluded.company, title = excluded.title,
          status = case when excluded.status = 'draft' then public.ops_documents.status else excluded.status end,
          updated_at = now();
    n_docs := n_docs + 1;
  end loop;

  v_pipe := p_payload -> 'pipeline';
  if jsonb_typeof(v_pipe) = 'object' then
    insert into public.ops_pipeline (source, counts, prospects, contacted, replied, calls, paid,
                                     drafts_to_send, replies_waiting, followups_due, sheet_url)
    values (
      v_agent,
      case when jsonb_typeof(v_pipe -> 'counts') = 'object' and length((v_pipe -> 'counts')::text) <= 4000
           then v_pipe -> 'counts' else '{}'::jsonb end,
      ops_private.try_int(v_pipe ->> 'prospects'),
      ops_private.try_int(v_pipe ->> 'contacted'),
      ops_private.try_int(v_pipe ->> 'replied'),
      ops_private.try_int(v_pipe ->> 'calls'),
      ops_private.try_int(v_pipe ->> 'paid'),
      ops_private.try_int(v_pipe ->> 'drafts_to_send'),
      ops_private.try_int(v_pipe ->> 'replies_waiting'),
      ops_private.try_int(v_pipe ->> 'followups_due'),
      ops_private.https(v_pipe ->> 'sheet_url')
    );
  end if;

  return jsonb_build_object(
    'ok', true, 'agent', v_agent,
    'run', jsonb_typeof(v_run) = 'object', 'pipeline', jsonb_typeof(v_pipe) = 'object',
    'events', n_events, 'todos', n_todos, 'todos_closed', n_closed, 'documents', n_docs
  );
end $$;
revoke all on function public.ops_report(text, jsonb) from public, anon, authenticated;
grant execute on function public.ops_report(text, jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------- page views
create function public.log_visit(p_path text, p_referrer text default null,
                                 p_country text default null, p_device text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_path is null or p_path !~ '^/[A-Za-z0-9/_.~%-]{0,199}$' then
    return;
  end if;
  insert into public.site_visits (path, referrer_host, country, device)
  values (
    p_path,
    case when p_referrer ~ '^[a-z0-9.-]{1,100}$' then p_referrer end,
    case when p_country ~ '^[A-Z][A-Z0-9]$' then p_country end,
    case when p_device in ('mobile', 'tablet', 'desktop') then p_device end
  );
  -- Now and then, drop page views older than 90 days, as the privacy page promises.
  if random() < 0.02 then
    delete from public.site_visits where at < now() - interval '90 days';
  end if;
end $$;
revoke all on function public.log_visit(text, text, text, text) from public, anon, authenticated;
grant execute on function public.log_visit(text, text, text, text) to anon, authenticated, service_role;

-- Traffic totals for the page. Runs as the caller, so RLS gives non-admins nothing.
create function public.ops_traffic(p_tz text default 'America/Indiana/Indianapolis') returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_tz text := case when exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz)
                    then p_tz else 'America/Indiana/Indianapolis' end;
  v_today date := (now() at time zone v_tz)::date;
begin
  return (
    with v as (
      select (at at time zone v_tz)::date as d, path, referrer_host, country
        from public.site_visits
       where at >= ((v_today - 6)::timestamp at time zone v_tz)
    )
    select jsonb_build_object(
      'today', (select count(*) from v where d = v_today),
      'week', (select count(*) from v),
      'days', (select coalesce(jsonb_agg(jsonb_build_object('d', g.d, 'n', coalesce(c.n, 0)) order by g.d), '[]'::jsonb)
                 from (select (v_today - i) as d from generate_series(0, 6) i) g
                 left join (select d, count(*) n from v group by d) c using (d)),
      'pages', (select coalesce(jsonb_agg(jsonb_build_object('k', path, 'n', n) order by n desc, path), '[]'::jsonb)
                  from (select path, count(*) n from v group by path order by n desc, path limit 6) p),
      'referrers', (select coalesce(jsonb_agg(jsonb_build_object('k', referrer_host, 'n', n) order by n desc, referrer_host), '[]'::jsonb)
                      from (select referrer_host, count(*) n from v where referrer_host is not null
                             group by referrer_host order by n desc, referrer_host limit 6) r),
      'countries', (select coalesce(jsonb_agg(jsonb_build_object('k', country, 'n', n) order by n desc, country), '[]'::jsonb)
                      from (select country, count(*) n from v where country is not null
                             group by country order by n desc, country limit 6) c)
    )
  );
end $$;
revoke all on function public.ops_traffic(text) from public, anon;
grant execute on function public.ops_traffic(text) to authenticated;

-- ---------------------------------------------------------------- live updates
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
alter publication supabase_realtime add table
  public.ops_agent_runs, public.ops_events, public.ops_todos,
  public.ops_documents, public.ops_pipeline, public.site_visits;
