-- /analytics "Pause all": one switch that stops every agent at the start of its next run.
--
-- The page flips it through ops_set_pause (admins only). The cloud agents read it through
-- ops_paused before they touch anything, and the delivery agent sees empty job lists from
-- ops_jobs while it is on, so no new study starts. A run already going finishes, and a study
-- already running on the Mac keeps going until it ends or reaches its cap.

create table public.ops_pause (
  id boolean primary key default true check (id),
  paused boolean not null default false,
  changed_at timestamptz not null default now()
);
-- An old start time: the page gives agents a day's grace after a resume, not after this.
insert into public.ops_pause (id, changed_at) values (true, '2000-01-01T00:00:00Z');

alter table public.ops_pause enable row level security;
create policy ops_pause_admin_read on public.ops_pause
  for select to authenticated using ((select public.is_ops_admin()));

-- Agents: is everything paused? No key needed; it says nothing but yes or no.
create function public.ops_paused() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.paused from public.ops_pause p where p.id), false)
$$;
revoke all on function public.ops_paused() from public;
grant execute on function public.ops_paused() to anon, authenticated;

-- The page: pause or resume. Only an admin can, and the time comes from the database.
create function public.ops_set_pause(p_paused boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_ops_admin() then
    raise exception 'ops_set_pause: admins only' using errcode = '42501';
  end if;
  if p_paused is null then
    raise exception 'ops_set_pause: say true or false' using errcode = '22023';
  end if;
  update public.ops_pause
     set paused = p_paused,
         changed_at = case when paused is distinct from p_paused then now() else changed_at end
   where id;
  return (select jsonb_build_object('paused', p.paused, 'changed_at', p.changed_at)
            from public.ops_pause p where p.id);
end $$;
revoke all on function public.ops_set_pause(boolean) from public, anon;
grant execute on function public.ops_set_pause(boolean) to authenticated;

-- The delivery agent gets nothing to start or package while paused.
create or replace function public.ops_jobs(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if ops_private.agent_for(p_token) is distinct from 'delivery' then
    raise exception 'ops_jobs: only the delivery agent''s key' using errcode = '28000';
  end if;
  if public.ops_paused() then
    return jsonb_build_object('paused', true, 'approved', '[]'::jsonb, 'running', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'paused', false,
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
revoke all on function public.ops_jobs(text) from public, authenticated;
grant execute on function public.ops_jobs(text) to anon;

alter publication supabase_realtime add table public.ops_pause;
