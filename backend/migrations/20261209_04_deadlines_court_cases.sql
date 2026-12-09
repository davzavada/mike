-- Migration date: 2026-12-09
-- Deadlines and court proceedings of a project (modules/deadlines,
-- modules/court-cases).
--
-- A deadline belongs to a project and, optionally, to one of its folders. A
-- court case is one spisová značka at one court, followed in infoSoud
-- (infosoud.gov.cz): the backend keeps the last answer it read and compares
-- the next one with it, so that it can say what is new. A hearing infoSoud
-- reports becomes a deadline of kind 'hearing' tied to its case.
--
-- Only the backend reads or writes these rows; access follows the project.

create table if not exists public.project_court_cases (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- SET NULL: deleting a folder leaves the case with the project.
  folder_id uuid references public.project_subfolders(id) on delete set null,
  -- Who connected the case. SET NULL: an organization project outlives them.
  user_id uuid references auth.users(id) on delete set null,
  -- The case a higher court's case was followed from (odvolání, dovolání).
  parent_case_id uuid references public.project_court_cases(id) on delete cascade,
  -- The infoSoud organisation code, or 'NS' for the Nejvyšší soud.
  court_code text not null check (length(court_code) between 2 and 16),
  court_name text not null check (length(court_name) between 1 and 200),
  -- The four parts of the spisová značka as infoSoud takes them.
  senate integer not null check (senate >= 0),
  register text not null check (length(register) between 1 and 12),
  number integer not null check (number > 0),
  year integer not null check (year between 1900 and 2200),
  -- The značka as lawyers write it ('16 C 220/2020').
  case_number text not null check (length(case_number) between 3 and 60),
  state text,
  state_since date,
  subject text,
  -- The „Průběh řízení“ as last read: an array of events, each with the time
  -- the backend first saw it or last saw it change.
  events jsonb not null default '[]'::jsonb
    check (jsonb_typeof(events) = 'array' and octet_length(events::text) <= 400000),
  -- The court's last export, as infoSoud reports it.
  source_valid_at timestamptz,
  -- Set once the first read has been stored: events seen later are news.
  baseline_at timestamptz,
  last_checked_at timestamptz,
  last_changed_at timestamptz,
  -- Why the last read failed ('not_found', 'unavailable'); null when it worked.
  last_error text check (last_error is null or length(last_error) <= 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, court_code, register, senate, number, year)
);

create index if not exists idx_project_court_cases_project
  on public.project_court_cases(project_id);
create index if not exists idx_project_court_cases_checked
  on public.project_court_cases(last_checked_at nulls first);

alter table public.project_court_cases enable row level security;
revoke all on public.project_court_cases from anon, authenticated;
grant all on public.project_court_cases to service_role;

-- When each person last looked at a case: what infoSoud reported after that
-- is shown to them as new.
create table if not exists public.project_court_case_reads (
  court_case_id uuid not null references public.project_court_cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  seen_at timestamptz not null default now(),
  primary key (court_case_id, user_id)
);

alter table public.project_court_case_reads enable row level security;
revoke all on public.project_court_case_reads from anon, authenticated;
grant all on public.project_court_case_reads to service_role;

create table if not exists public.project_deadlines (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- SET NULL: deleting a folder must not take a deadline with it.
  folder_id uuid references public.project_subfolders(id) on delete set null,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null default 'deadline'
    constraint project_deadlines_kind_check check (kind in ('deadline', 'hearing')),
  title text not null check (length(title) between 1 and 300),
  due_on date not null,
  -- 'HH:MM', for a hearing or a deadline with an hour.
  due_time text check (due_time is null or due_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  note text check (note is null or length(note) <= 2000),
  completed_at timestamptz,
  completed_by uuid references auth.users(id) on delete set null,
  -- A hearing read from infoSoud: its case, and the event it came from, so
  -- that the next read updates the same row instead of adding another.
  court_case_id uuid references public.project_court_cases(id) on delete cascade,
  source_key text check (source_key is null or length(source_key) <= 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_deadlines_project
  on public.project_deadlines(project_id, due_on);
create unique index if not exists project_deadlines_source_idx
  on public.project_deadlines(court_case_id, source_key)
  where source_key is not null;

alter table public.project_deadlines enable row level security;
revoke all on public.project_deadlines from anon, authenticated;
grant all on public.project_deadlines to service_role;

-- The API sees the new tables only after it reloads its schema.
notify pgrst, 'reload schema';
