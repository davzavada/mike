-- Migration date: 2026-12-10
--
-- A lock on a document.
--
-- A file somebody must not change (a Word file as the client sent it, a
-- signed original) can be locked from its menu. While locked_at is set the
-- API refuses everything that would change the document: a new or replaced
-- version, an edit or an accepted change, a signature, a rename and a
-- delete, from people and from the assistant alike. Reading, downloading and
-- copying stay as they were. locked_by is the person who locked it; the lock
-- outlives their account.

alter table public.documents
  add column if not exists locked_at timestamptz;

alter table public.documents
  add column if not exists locked_by uuid
  references auth.users(id) on delete set null;

-- A new column is visible to the API only after it reloads its schema.
notify pgrst, 'reload schema';
