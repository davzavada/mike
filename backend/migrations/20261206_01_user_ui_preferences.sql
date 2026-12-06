-- Migration date: 2026-12-06
-- Appearance choices from Settings > Appearance (fonts, sidebar layout,
-- interface language), stored per account so they follow the person to every
-- browser instead of living in one browser's localStorage.
--
-- One JSON object, like response_style: the values are only ever read
-- together by the web app, nothing queries them, and a new choice needs no
-- migration. The backend (modules/user/user.uiPreferences.ts) validates the
-- shape; the web app reads unknown or stale values as its defaults.
alter table public.user_profiles
  add column if not exists ui_preferences jsonb not null default '{}'::jsonb;

alter table public.user_profiles
  drop constraint if exists user_profiles_ui_preferences_check;
alter table public.user_profiles
  add constraint user_profiles_ui_preferences_check
  check (
    jsonb_typeof(ui_preferences) = 'object'
    and octet_length(ui_preferences::text) <= 4000
  );

-- Merges a change into one user's appearance choices and returns the result,
-- or null when the user has no profile. A null value in the patch removes
-- that key, which is how a choice returns to its default. Merging in the
-- database keeps two quick changes to different choices from overwriting
-- each other.
create or replace function public.merge_user_ui_preferences(
  p_user_id uuid,
  p_patch jsonb
)
returns jsonb
language sql
set search_path = ''
as $$
  update public.user_profiles
     set ui_preferences = jsonb_strip_nulls(ui_preferences || p_patch),
         updated_at = now()
   where user_id = p_user_id
     and jsonb_typeof(p_patch) = 'object'
  returning ui_preferences;
$$;

revoke all on function public.merge_user_ui_preferences(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.merge_user_ui_preferences(uuid, jsonb)
  to service_role;
