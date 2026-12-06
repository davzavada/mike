-- Migration date: 2026-12-05
--
-- Assistant edits as drafts.
--
-- The chat assistant's edit_document no longer publishes a new active
-- version. It writes a draft: a document_versions row that is never the
-- document's current version until the user replaces the document with it,
-- saves it as a new document, or discards it. One draft is open per document;
-- further assistant edits update that row.
--
-- * is_draft marks the open (or discarded) draft. A draft row never becomes
--   current through create_document_version, and activation turns it into an
--   ordinary version.
-- * draft_saved_as_document_id records the document a draft was saved as, so
--   the draft's card can say where its content went.
-- * delete_document_version never promotes a draft to current, and does not
--   count one as the document's remaining version.
-- * Activating a draft clears the flag and, if a newer version was numbered
--   while the draft was open, renumbers the draft after it.
-- * discard_document_draft retires a draft (soft delete, storage cleanup by
--   the version trigger) without touching the document's current version.

alter table public.document_versions
  add column if not exists is_draft boolean not null default false;
alter table public.document_versions
  add column if not exists draft_saved_as_document_id uuid
    references public.documents(id) on delete set null;

create unique index if not exists document_versions_one_open_draft_idx
  on public.document_versions(document_id)
  where is_draft and deleted_at is null;
create index if not exists document_versions_draft_saved_as_idx
  on public.document_versions(draft_saved_as_document_id)
  where draft_saved_as_document_id is not null;

create or replace function public.create_document_version(
  p_document_id uuid, p_version jsonb, p_activate boolean default true
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := coalesce((p_version->>'id')::uuid, gen_random_uuid());
  v_row public.document_versions%rowtype;
  v_number integer;
  v_draft boolean := coalesce((p_version->>'is_draft')::boolean, false);
begin
  perform 1 from public.documents where id = p_document_id for update;
  if not found then raise exception 'document_not_found' using errcode = 'P0002'; end if;
  select * into v_row from public.document_versions where id = v_id;
  if found then
    if v_row.document_id <> p_document_id or v_row.deleted_at is not null then
      raise exception 'version_identity_conflict' using errcode = '23505';
    end if;
    -- An upload retry must not overwrite metadata or reactivate an older
    -- version after somebody has already created a newer one.
    return to_jsonb(v_row);
  end if;
  v_number := (p_version->>'version_number')::integer;
  if v_number is null then
    select coalesce(max(version_number), 1) + 1 into v_number
    from public.document_versions
    where document_id = p_document_id
      and source in ('upload', 'user_upload', 'assistant_edit');
  end if;
  insert into public.document_versions(
    id, document_id, storage_path, pdf_storage_path, source, version_number,
    filename, file_type, size_bytes, page_count, textless_page_count,
    content_sha256, is_draft
  ) values (
    v_id, p_document_id, p_version->>'storage_path', p_version->>'pdf_storage_path',
    coalesce(p_version->>'source', 'upload'), v_number,
    p_version->>'filename', p_version->>'file_type',
    (p_version->>'size_bytes')::integer, (p_version->>'page_count')::integer,
    (p_version->>'textless_page_count')::integer,
    p_version->>'content_sha256', v_draft
  ) returning * into v_row;
  -- A draft is never the document's content until the user saves it.
  if p_activate and not v_draft then
    update public.documents set current_version_id = v_id, updated_at = now()
      where id = p_document_id;
  end if;
  return to_jsonb(v_row);
end;
$$;
revoke all on function public.create_document_version(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.create_document_version(uuid, jsonb, boolean) to service_role;

create or replace function public.delete_document_version(
  p_document_id uuid, p_version_id uuid, p_actor_id uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_current uuid;
  v_next uuid;
  v_target_draft boolean;
  v_deleted_at timestamptz := now();
begin
  select current_version_id into v_current from public.documents
    where id = p_document_id for update;
  if not found then return jsonb_build_object('kind', 'doc_not_found'); end if;
  select is_draft into v_target_draft from public.document_versions
    where id = p_version_id and document_id = p_document_id and deleted_at is null;
  if not found then return jsonb_build_object('kind', 'version_not_found'); end if;
  -- An open draft is not the document's content: it can neither become
  -- current nor keep the document from losing its last real version.
  select id into v_next from public.document_versions
    where document_id = p_document_id and id <> p_version_id and deleted_at is null
      and not is_draft
    order by version_number desc nulls last, created_at desc nulls last, id
    limit 1;
  if v_next is null and not v_target_draft then
    return jsonb_build_object('kind', 'only_version');
  end if;
  if v_current = p_version_id then
    v_current := v_next;
    update public.documents set current_version_id = v_current, updated_at = now()
      where id = p_document_id;
  end if;
  update public.document_versions set storage_path = null, pdf_storage_path = null,
    deleted_at = v_deleted_at, deleted_by = p_actor_id
    where id = p_version_id and document_id = p_document_id;
  return jsonb_build_object('deleted_version_id', p_version_id,
    'current_version_id', v_current, 'deleted_at', v_deleted_at);
end;
$$;
revoke all on function public.delete_document_version(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_document_version(uuid, uuid, uuid) to service_role;

create or replace function public.activate_document_version(p_document_id uuid, p_version_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_row public.document_versions%rowtype;
  v_max integer;
begin
  perform 1 from public.documents where id = p_document_id for update;
  if not found then return false; end if;
  select * into v_row from public.document_versions
    where id = p_version_id and document_id = p_document_id and deleted_at is null;
  if not found then return false; end if;
  if v_row.is_draft then
    -- The draft becomes an ordinary version. Another version may have been
    -- numbered while it was open; the content the user just saved is the
    -- newest, so it takes the next number.
    select max(version_number) into v_max from public.document_versions
      where document_id = p_document_id and id <> p_version_id;
    update public.document_versions
      set is_draft = false,
          version_number = case
            when v_max is not null and v_max >= coalesce(v_row.version_number, 0)
              then v_max + 1
            else v_row.version_number end
      where id = p_version_id;
  end if;
  update public.documents set current_version_id = p_version_id, updated_at = now()
    where id = p_document_id;
  return true;
end;
$$;
revoke all on function public.activate_document_version(uuid, uuid) from public, anon, authenticated;
grant execute on function public.activate_document_version(uuid, uuid) to service_role;

-- Retire an open draft: soft delete like delete_document_version (the
-- document_version_cleanup trigger queues its objects), optionally recording
-- the document it was saved as. Never touches the current version.
create or replace function public.discard_document_draft(
  p_document_id uuid, p_version_id uuid, p_actor_id uuid,
  p_saved_as_document_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row public.document_versions%rowtype;
begin
  perform 1 from public.documents where id = p_document_id for update;
  if not found then return jsonb_build_object('kind', 'doc_not_found'); end if;
  select * into v_row from public.document_versions
    where id = p_version_id and document_id = p_document_id for update;
  if not found then return jsonb_build_object('kind', 'version_not_found'); end if;
  if v_row.deleted_at is not null then
    return jsonb_build_object('kind', 'already_closed',
      'saved_as_document_id', v_row.draft_saved_as_document_id);
  end if;
  if not v_row.is_draft then return jsonb_build_object('kind', 'not_draft'); end if;
  update public.document_versions set storage_path = null, pdf_storage_path = null,
    deleted_at = now(), deleted_by = p_actor_id,
    draft_saved_as_document_id = p_saved_as_document_id
    where id = p_version_id;
  return jsonb_build_object('kind', 'discarded',
    'saved_as_document_id', p_saved_as_document_id);
end;
$$;
revoke all on function public.discard_document_draft(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.discard_document_draft(uuid, uuid, uuid, uuid) to service_role;
