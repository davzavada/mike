-- Migration date: 2026-12-10
-- Whether a person's signatures get a timestamp. The choice moves from the
-- sign dialog into the signing settings; on unless they turn it off.

alter table public.user_signing_settings
  add column if not exists add_timestamp boolean not null default true;

-- A new column is visible to the API only after it reloads its schema.
notify pgrst, 'reload schema';
