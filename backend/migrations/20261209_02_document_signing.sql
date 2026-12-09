-- Migration date: 2026-12-09
-- Signing PDF documents with a certificate the user uploads (Settings >
-- Signing): the PKCS#12 file, the timestamp authority to ask for RFC 3161
-- timestamps, and how a visible signature looks.
--
-- Only the backend reads or writes these rows (modules/signing). The PKCS#12
-- file, its password when the user chose to store it, and the timestamp
-- authority's password are encrypted by the backend before they are stored
-- (AES-256-GCM, the key that protects connector credentials); the columns
-- beside them describe the certificate so Settings can show it without
-- opening the file.

create table if not exists public.user_signing_certificates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null check (length(label) between 1 and 120),
  encrypted_pkcs12 text not null check (octet_length(encrypted_pkcs12) <= 400000),
  pkcs12_iv text not null,
  pkcs12_tag text not null,
  encrypted_password text,
  password_iv text,
  password_tag text,
  subject_name text not null,
  subject_organization text,
  issuer_name text not null,
  serial_number text not null,
  not_before timestamptz not null,
  not_after timestamptz not null,
  fingerprint_sha256 text not null,
  key_algorithm text not null,
  qualified boolean not null default false,
  qscd boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, fingerprint_sha256)
);

alter table public.user_signing_certificates enable row level security;
revoke all on public.user_signing_certificates from anon, authenticated;
grant all on public.user_signing_certificates to service_role;

create table if not exists public.user_signing_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  tsa_url text check (tsa_url is null or length(tsa_url) between 1 and 500),
  tsa_username text check (tsa_username is null or length(tsa_username) <= 200),
  encrypted_tsa_password text,
  tsa_password_iv text,
  tsa_password_tag text,
  style jsonb not null default '{}'::jsonb
    check (jsonb_typeof(style) = 'object' and octet_length(style::text) <= 4000),
  -- A PNG or JPEG data URL drawn in the visible signature.
  signature_image text check (signature_image is null or octet_length(signature_image) <= 699116),
  updated_at timestamptz not null default now()
);

alter table public.user_signing_settings enable row level security;
revoke all on public.user_signing_settings from anon, authenticated;
grant all on public.user_signing_settings to service_role;

-- A signed PDF stored as a document's next version.
alter table public.document_versions
  drop constraint if exists document_versions_source_check;
alter table public.document_versions
  add constraint document_versions_source_check
    check (source = any (array[
      'upload'::text,
      'user_upload'::text,
      'assistant_edit'::text,
      'user_accept'::text,
      'user_reject'::text,
      'generated'::text,
      'signed'::text
    ]));

-- The API sees the new tables only after it reloads its schema.
notify pgrst, 'reload schema';
