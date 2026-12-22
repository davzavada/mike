-- Migration date: 2026-12-22
--
-- Editing a document in desktop Word straight from the browser.
--
-- One row is one person's link to one document: Word carries no login of
-- ours, so the link it opens stands for that person. The link itself is
-- never stored, it is signed from the row's id. While lock_expires_at is
-- set and in the future, Word holds the document and nobody else changes
-- it; one document is held by at most one row. base_* is the content Word
-- last read or wrote, so a save never overwrites something it has not seen,
-- and saved_version_id is the version this editing has already written.
--
-- Rows expire within days and carry nothing that is not elsewhere. Existing
-- tables are not changed.

create table if not exists public.document_word_sessions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  mode text not null check (mode in ('same_version', 'new_version')),
  file_name text not null,
  base_version_id uuid,
  base_storage_path text,
  saved_version_id uuid,
  lock_token text,
  lock_owner text,
  locked_at timestamptz,
  lock_expires_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (document_id, user_id)
);

create unique index if not exists document_word_sessions_one_holder_idx
  on public.document_word_sessions (document_id)
  where lock_expires_at is not null;

create index if not exists document_word_sessions_user_idx
  on public.document_word_sessions (user_id);

create index if not exists document_word_sessions_expires_idx
  on public.document_word_sessions (expires_at);

alter table public.document_word_sessions enable row level security;
revoke all on public.document_word_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.document_word_sessions to service_role;

-- A new table is visible to the API only after it reloads its schema.
notify pgrst, 'reload schema';
