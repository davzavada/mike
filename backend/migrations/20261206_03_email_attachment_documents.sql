-- Migration date: 2026-12-06
--
-- An email's attachments as documents of their own.
--
-- An uploaded email (.eml, .msg) used to become one document whose preview
-- and text held the message and every attachment. Its attachments could not
-- be opened, cited, reviewed or OCR'd on their own, and a page the model
-- cited in an attachment pointed at the wrong page of the combined preview.
--
-- From now on the upload worker stores each attachment it can read as a
-- document next to the email, linked by email_parent_document_id, and marks
-- the email's version email_attachments_separate: its preview and text are
-- then the message alone. Emails stored before keep the combined form; their
-- versions stay false.

alter table public.document_versions
  add column if not exists email_attachments_separate boolean not null default false;

alter table public.documents
  add column if not exists email_parent_document_id uuid
  references public.documents(id) on delete set null;

create index if not exists idx_documents_email_parent
  on public.documents(email_parent_document_id)
  where email_parent_document_id is not null;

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
    content_sha256, is_draft, email_attachments_separate
  ) values (
    v_id, p_document_id, p_version->>'storage_path', p_version->>'pdf_storage_path',
    coalesce(p_version->>'source', 'upload'), v_number,
    p_version->>'filename', p_version->>'file_type',
    (p_version->>'size_bytes')::integer, (p_version->>'page_count')::integer,
    (p_version->>'textless_page_count')::integer,
    p_version->>'content_sha256', v_draft,
    coalesce((p_version->>'email_attachments_separate')::boolean, false)
  ) returning * into v_row;
  -- A draft is never the document's content until the user saves it
  -- (20261205_01_assistant_edit_drafts.sql).
  if p_activate and not v_draft then
    update public.documents set current_version_id = v_id, updated_at = now()
      where id = p_document_id;
  end if;
  return to_jsonb(v_row);
end;
$$;
revoke all on function public.create_document_version(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.create_document_version(uuid, jsonb, boolean) to service_role;
