begin;

-- Hold the check row while Storage adds an attachment so draft deletion and
-- upload cannot both succeed against the same check.
create function public.lock_kit_check_attachment_target(check_id_text text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then return false; end if;
  perform 1 from public.kit_checks where id::text = check_id_text for key share;
  return found;
end;
$$;
revoke all on function public.lock_kit_check_attachment_target(text) from public, anon;
grant execute on function public.lock_kit_check_attachment_target(text) to authenticated;

alter policy kit_check_attachments_upload on storage.objects with check (
  bucket_id = 'kit-check-attachments'
  and cardinality(storage.foldername(name)) = 2
  and (storage.foldername(name))[2] in ('oxygen','registration')
  and public.lock_kit_check_attachment_target((storage.foldername(name))[1])
);

create function public.manage_kit_check(action text, payload jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  c public.kit_checks;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  select * into strict c from public.kit_checks where id = (payload->>'check_id')::uuid for update;

  if action = 'archive_kit_check' then
    if c.attributes ? 'archived_at' then return c.id; end if;
    update public.kit_checks set attributes = attributes || jsonb_build_object('archived_at', now())
      where id = c.id;
  elsif action = 'restore_kit_check' then
    if not (c.attributes ? 'archived_at') then return c.id; end if;
    update public.kit_checks set attributes = attributes - 'archived_at' where id = c.id;
  elsif action = 'delete_kit_check' then
    if c.status <> 'assessing' or c.attributes->>'imported' = 'true'
      or c.attributes ? 'workflow' or coalesce(c.notes, '') <> ''
      or exists (select 1 from public.quotes where check_id = c.id)
      or exists (select 1 from public.invoices where check_id = c.id)
      or exists (select 1 from public.legacy_items where check_id = c.id)
      or exists (select 1 from public.audit_events event where event.record_id = c.id
        and event.action not in ('create_check','archive_kit_check','restore_kit_check','change_check_template'))
      or exists (select 1 from storage.objects o where o.bucket_id = 'kit-check-attachments'
        and o.name like c.id::text || '/%')
      or exists (select 1 from public.check_items i where i.check_id = c.id and (
        i.assessment_state <> 'unreviewed' or i.kill_line
        or i.attributes ?| array['edited_at','source_override_add_packs','original_dose_route','original_uses','original_side_effects']
        or exists (select 1 from public.batches b where b.check_item_id = i.id)
      )) then
      raise exception 'This check has saved work or documents. Archive it to keep its records';
    end if;
    delete from public.check_items where check_id = c.id;
    delete from public.kit_checks where id = c.id;
  else
    raise exception 'Invalid kit-check action';
  end if;

  insert into public.audit_events(actor, action, record_id, details)
    values(auth.uid(), action, c.id, jsonb_build_object('vessel_id',c.vessel_id,'check_date',c.check_date));
  return c.id;
end;
$$;
revoke all on function public.manage_kit_check(text,jsonb) from public, anon;
grant execute on function public.manage_kit_check(text,jsonb) to authenticated;
commit;
