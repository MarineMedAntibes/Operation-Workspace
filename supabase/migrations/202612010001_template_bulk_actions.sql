begin;

create function public.workspace_template_bulk(action text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target public.kit_templates;
  selected_ids uuid[];
  changed_rows jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  lock table public.kit_templates in share row exclusive mode;
  select * into strict target from public.kit_templates where id = (payload->>'template_id')::uuid;
  if target.published or target.ever_published or target.edit_locked
      or exists(select 1 from public.kit_checks where template_id = target.id) then
    raise exception 'Only unlocked, unused drafts can be changed';
  end if;

  if action = 'publish_unreviewed_template' then
    if payload->'confirm_unreviewed' is distinct from 'true'::jsonb then raise exception 'Confirm publication with unreviewed lines'; end if;
    if not exists(select 1 from public.template_items where template_id = target.id) then raise exception 'Template has no items'; end if;
    update public.kit_templates set published = false, ever_published = true
      where framework = target.framework and category = target.category and published;
    update public.kit_templates set published = true, ever_published = true where id = target.id;
    insert into public.audit_events(actor, action, record_id, details)
      values(auth.uid(), 'publish_unreviewed_template', target.id, payload);
    return '{}'::jsonb;
  end if;

  if action not in ('review_template_lines', 'delete_template_lines') then raise exception 'Invalid template action'; end if;
  if jsonb_typeof(payload->'lines') is distinct from 'array' or jsonb_array_length(payload->'lines') not between 1 and 1000 then
    raise exception 'Select between 1 and 1000 lines';
  end if;
  select array_agg(distinct (line->>'id')::uuid) into selected_ids from jsonb_array_elements(payload->'lines') as input(line);
  if cardinality(selected_ids) <> jsonb_array_length(payload->'lines') or exists (
    select 1 from jsonb_array_elements(payload->'lines') as input(line)
    where not exists (
      select 1 from public.template_items i where i.id = (line->>'id')::uuid
        and i.template_id = target.id and i.edit_revision = (line->>'revision')::uuid
    )
  ) then raise exception 'A selected line changed. Refresh Templates before trying again'; end if;

  if action = 'review_template_lines' then
    if exists (select 1 from public.template_items where id = any(selected_ids) and (
      attributes->>'price_missing' = 'true' or attributes->>'requirement_unknown' = 'true'
      or (scaling = 'fixed' and baseline_packs <> trunc(baseline_packs))
    )) then raise exception 'Fix missing prices or invalid quantities before confirming review'; end if;
    with updated as (
      update public.template_items set attributes = attributes || '{"price_quantity_reviewed":true}'::jsonb
      where id = any(selected_ids) returning *
    )
    select jsonb_agg(to_jsonb(updated)) into changed_rows from updated;
  else
    delete from public.template_items where id = any(selected_ids);
  end if;

  insert into public.audit_events(actor, action, record_id, details) values(auth.uid(), action, target.id, payload);
  return jsonb_build_object('partial', 'template_lines', 'ids', selected_ids, 'items', coalesce(changed_rows, '[]'::jsonb));
end;
$$;

revoke all on function public.workspace_template_bulk(text,jsonb) from public, anon;
grant execute on function public.workspace_template_bulk(text,jsonb) to authenticated;
commit;
