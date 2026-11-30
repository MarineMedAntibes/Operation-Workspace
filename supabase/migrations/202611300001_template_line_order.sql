-- Save a draft line and its new position in one transaction.
begin;
create function public.save_reordered_template_item(payload jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  draft_id uuid := (payload->>'template_id')::uuid;
  target public.kit_templates;
  result uuid;
  row_count integer;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode='42501'; end if;
  lock table public.kit_templates in share row exclusive mode;
  select * into strict target from public.kit_templates where id=draft_id;
  if target.published or target.ever_published or target.edit_locked
     or exists(select 1 from public.kit_checks where template_id=draft_id) then
    raise exception 'Only an unlocked draft can be rearranged';
  end if;
  if jsonb_typeof(payload->'line_order') is distinct from 'array' then
    raise exception 'Choose a valid line position';
  end if;
  select count(*) into row_count from public.template_items where template_id=draft_id;
  if jsonb_array_length(payload->'line_order') <> row_count
    or (select count(distinct x.id) from jsonb_to_recordset(payload->'line_order') x(id uuid)) <> row_count
    or exists (
      select 1 from jsonb_to_recordset(payload->'line_order') x(id uuid,revision uuid)
      left join public.template_items t on t.id=x.id and t.template_id=draft_id
      where t.id is null or t.edit_revision is distinct from x.revision
    ) then
    raise exception 'This template changed while you were editing. Refresh, then review its latest order.';
  end if;

  result := public.workspace_command('save_template_item',payload - 'line_order');
  update public.template_items t set attributes=jsonb_set(t.attributes,'{sort_order}',to_jsonb(o.position - 1))
  from jsonb_array_elements(payload->'line_order') with ordinality as o(item,position)
  where t.template_id=draft_id and t.id=(o.item->>'id')::uuid
    and t.attributes->'sort_order' is distinct from to_jsonb(o.position - 1);
  insert into public.audit_events(actor,action,record_id,details)
  values(auth.uid(),'reorder_template_items',draft_id,jsonb_build_object('item_id',payload->>'item_id','line_order',payload->'line_order'));
  return result;
end;
$$;
revoke all on function public.save_reordered_template_item(jsonb) from public,anon;
grant execute on function public.save_reordered_template_item(jsonb) to authenticated;
commit;
