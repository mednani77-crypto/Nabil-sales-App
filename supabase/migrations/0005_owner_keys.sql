-- Rows are keyed by (owner, id) instead of id alone (Dec 2026).
--
-- Why: data copied from one profile to another on the same phone (e.g. a backup of «November»
-- restored into the main account) keeps its ids. Uploading such an item from the main account hit
-- the other account's row with the same id: the upsert became an UPDATE of someone else's row, row
-- security refused it, and the phone's whole sync stopped (operations were never sent).
-- With (owner, id) each account keeps its own row; nothing is merged across accounts.
--
-- Apps must upsert with on_conflict=owner,id (src/sync/supabase.ts) — older builds use id alone
-- and stop syncing until updated.

alter table public.items drop constraint items_pkey, add primary key (owner, id);
alter table public.customers drop constraint customers_pkey, add primary key (owner, id);
alter table public.operations drop constraint operations_pkey, add primary key (owner, id);
alter table public.attachments drop constraint attachments_pkey, add primary key (owner, id);
