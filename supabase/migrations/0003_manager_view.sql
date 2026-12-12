-- Manager view (Dec 2026): a manager account can READ another account's data, never change it.
--
-- account_viewers lists who may view whom. Rows are added by the project owner in the Supabase
-- SQL editor (there is no insert/update/delete policy, so the app itself cannot grant access):
--
--   insert into public.account_viewers (owner, viewer, label)
--   select o.id, v.id, 'نبيل'
--   from auth.users o, auth.users v
--   where o.email = '<rep email>' and v.email = '<manager email>';
--
-- The extra policies below are SELECT only. The existing owner policies still decide every
-- insert/update/delete, so a viewer can never write into the account they view.

create table if not exists public.account_viewers (
  owner uuid not null references auth.users (id) on delete cascade,
  viewer uuid not null references auth.users (id) on delete cascade,
  label text not null,
  created_at timestamptz not null default now(),
  primary key (owner, viewer),
  check (owner <> viewer)
);
create index if not exists account_viewers_viewer on public.account_viewers (viewer);
alter table public.account_viewers enable row level security;
create policy "viewer: own grants" on public.account_viewers for select using (viewer = (select auth.uid()));

create policy "viewer: read operations" on public.operations for select
  using (exists (select 1 from public.account_viewers v where v.owner = operations.owner and v.viewer = (select auth.uid())));
create policy "viewer: read items" on public.items for select
  using (exists (select 1 from public.account_viewers v where v.owner = items.owner and v.viewer = (select auth.uid())));
create policy "viewer: read customers" on public.customers for select
  using (exists (select 1 from public.account_viewers v where v.owner = customers.owner and v.viewer = (select auth.uid())));
create policy "viewer: read attachments" on public.attachments for select
  using (exists (select 1 from public.account_viewers v where v.owner = attachments.owner and v.viewer = (select auth.uid())));
create policy "viewer: read state" on public.account_state for select
  using (exists (select 1 from public.account_viewers v where v.owner = account_state.owner and v.viewer = (select auth.uid())));

-- Photos live under "<owner id>/...".
create policy "viewer: read files" on storage.objects for select
  using (
    bucket_id = 'attachments'
    and exists (select 1 from public.account_viewers v where v.viewer = (select auth.uid()) and v.owner::text = (storage.foldername(name))[1])
  );
