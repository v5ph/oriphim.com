-- The delivery agent: experiment plans approved on /analytics run as unattended Ori studies.
--
-- A plan moves draft -> approved (Phil, on the page, with a cost cap) -> running (the agent
-- started its study) -> ready (the report, hand-check sheet and email draft wait for Phil)
-- -> sent (Phil, on the page). The agent reads and moves plans only through ops_jobs and
-- ops_job_update, with its own report key; it can't approve a plan or change a cap.

alter table public.ops_documents drop constraint if exists ops_documents_status_check;
alter table public.ops_documents add constraint ops_documents_status_check
  check (status in ('draft', 'approved', 'running', 'ready', 'sent', 'signed', 'paid', 'void'));

alter table public.ops_documents
  add column cap_usd numeric(8, 2) check (cap_usd is null or (cap_usd > 0 and cap_usd <= 200)),
  add column approved_at timestamptz,
  add column study text check (study is null or study ~ '^[a-z0-9][a-z0-9-]{0,79}$');

-- The page approves a plan: its status (already granted), its cap and when.
grant update (cap_usd, approved_at) on public.ops_documents to authenticated;

create function ops_private.agent_for(p_token text) returns text
language sql stable set search_path = '' as $$
  select t.agent
    from ops_private.report_tokens t
   where t.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and t.revoked_at is null
$$;

-- The plans waiting to start and the ones running, for the delivery agent only.
create function public.ops_jobs(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if ops_private.agent_for(p_token) is distinct from 'delivery' then
    raise exception 'ops_jobs: only the delivery agent''s key' using errcode = '28000';
  end if;
  return jsonb_build_object(
    'approved', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'company', d.company, 'title', d.title, 'url', d.url,
               'cap_usd', d.cap_usd, 'approved_at', d.approved_at) order by d.approved_at)
        from public.ops_documents d
       where d.kind = 'plan' and d.status = 'approved'), '[]'::jsonb),
    'running', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'company', d.company, 'title', d.title, 'url', d.url,
               'cap_usd', d.cap_usd, 'study', d.study) order by d.updated_at)
        from public.ops_documents d
       where d.kind = 'plan' and d.status = 'running'), '[]'::jsonb)
  );
end $$;

-- The agent's moves: approved -> running (with its study id), running -> ready, and
-- running -> approved (handing a plan back, when its study couldn't start).
create function public.ops_job_update(p_token text, p_id bigint, p_status text, p_study text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_from text;
begin
  if ops_private.agent_for(p_token) is distinct from 'delivery' then
    raise exception 'ops_job_update: only the delivery agent''s key' using errcode = '28000';
  end if;
  select d.status into v_from
    from public.ops_documents d
   where d.id = p_id and d.kind = 'plan'
     for update;
  if v_from is null then
    raise exception 'ops_job_update: no plan %', p_id using errcode = 'P0002';
  end if;
  if not ((v_from = 'approved' and p_status = 'running')
       or (v_from = 'running' and p_status in ('ready', 'approved'))) then
    raise exception 'ops_job_update: % -> % is not allowed', v_from, p_status using errcode = '22023';
  end if;
  if p_status = 'running' and (p_study is null or p_study !~ '^[a-z0-9][a-z0-9-]{0,79}$') then
    raise exception 'ops_job_update: a running plan needs its study id' using errcode = '22023';
  end if;
  update public.ops_documents
     set status = p_status, study = coalesce(p_study, study), updated_at = now()
   where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'status', p_status);
end $$;

revoke all on function ops_private.agent_for(text) from public, anon, authenticated;
revoke all on function public.ops_jobs(text) from public, authenticated;
revoke all on function public.ops_job_update(text, bigint, text, text) from public, authenticated;
grant execute on function public.ops_jobs(text) to anon;
grant execute on function public.ops_job_update(text, bigint, text, text) to anon;

update public.ops_agents
   set built = true, schedule = 'Hourly while your Mac is awake'
 where key = 'delivery';
