-- Migration date: 2026-12-09
-- How many electronic signatures and document timestamps a PDF version
-- carries, so the files list can mark a signed document without opening it.
--
-- A row exists only for a version that carries at least one. The backend
-- counts them when it reads the version's bytes for text extraction, and
-- right after it signs a document itself. The count says the file carries a
-- signature; it does not say the signature is valid.

create table if not exists public.document_version_signatures (
  version_id uuid primary key references public.document_versions(id) on delete cascade,
  signature_count integer not null default 0 check (signature_count >= 0),
  timestamp_count integer not null default 0 check (timestamp_count >= 0),
  checked_at timestamptz not null default now()
);

alter table public.document_version_signatures enable row level security;
revoke all on public.document_version_signatures from public, anon, authenticated;
grant select, insert, update, delete on public.document_version_signatures to service_role;

-- New tables and the relationship the version lookup embeds are visible to
-- the API only after it reloads its schema.
notify pgrst, 'reload schema';
