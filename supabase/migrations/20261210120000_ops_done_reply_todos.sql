-- /analytics "Replies waiting" never cleared: the reply watcher raises "reply-<company>" and
-- "stop-<company>" todos, and the 4 a.m. follow-ups agent reports them done once Phil's answer
-- is in Sent (or the unsent follow-up is gone). But "done" only closed todos the reporting
-- agent raised itself, so those todos stayed open for good and the tile stayed lit.
--
-- Now any agent's "done" closes reply-* and stop-* todos, whoever raised them. Every other
-- todo is still closed only by the agent that raised it. The rest of the function is unchanged.
create or replace function public.ops_report(p_token text, p_payload jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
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

  -- Todos now known to be done, by key: the agent's own, plus any reply-* or stop-* todo
  -- (the reply watcher raises those; the follow-ups agent sees when they are done).
  if jsonb_typeof(p_payload -> 'done') = 'array' then
    update public.ops_todos
       set done_at = now()
     where done_at is null
       and (source = v_agent or dedupe_key like 'reply-%' or dedupe_key like 'stop-%')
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
end $function$;
