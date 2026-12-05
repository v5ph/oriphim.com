-- /analytics "Contact page" box: the contact page's own views, next to the applications
-- the reply watcher reports (events of kind "contact"). Same function, two more numbers.
create or replace function public.ops_traffic(p_tz text default 'America/Indiana/Indianapolis') returns jsonb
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
                             group by country order by n desc, country limit 6) c),
      'contact', (select count(*) from v where path = '/contact' or path like '/contact/%'),
      'contact_today', (select count(*) from v where d = v_today and (path = '/contact' or path like '/contact/%'))
    )
  );
end $$;
revoke all on function public.ops_traffic(text) from public, anon;
grant execute on function public.ops_traffic(text) to authenticated;
