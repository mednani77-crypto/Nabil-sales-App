-- Daily usage counter for the voice assistant (cost guard: sign-up is open and each call spends
-- Claude credits). Only the `assistant` edge function touches it, with the project's secret key:
-- RLS is on with no policies, and the app's roles have no access to the table or the function.

create table if not exists public.assistant_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  count integer not null default 0,
  primary key (user_id, day)
);
alter table public.assistant_usage enable row level security;
revoke all on table public.assistant_usage from anon, authenticated;

-- Counts one request and says whether it is within the day's limit.
create or replace function public.assistant_bump(p_user uuid, p_day date, p_limit integer)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  insert into public.assistant_usage as u (user_id, day, count)
  values (p_user, p_day, 1)
  on conflict (user_id, day) do update set count = u.count + 1
  returning u.count <= p_limit;
$$;
revoke execute on function public.assistant_bump(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.assistant_bump(uuid, date, integer) to service_role;
