begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kit-check-attachments', 'kit-check-attachments', false, 3145728, array['application/pdf','image/jpeg','image/png']);

create policy kit_check_attachments_read on storage.objects for select to authenticated
using (
  bucket_id = 'kit-check-attachments' and (select public.is_staff())
  and exists (select 1 from public.kit_checks c where c.id::text = (storage.foldername(storage.objects.name))[1])
);

create policy kit_check_attachments_upload on storage.objects for insert to authenticated
with check (
  bucket_id = 'kit-check-attachments' and (select public.is_staff())
  and cardinality(storage.foldername(name)) = 2
  and (storage.foldername(name))[2] in ('oxygen','registration')
  and exists (select 1 from public.kit_checks c where c.id::text = (storage.foldername(storage.objects.name))[1])
);

create function public.change_check_template(payload jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  c public.kit_checks;
  t public.kit_templates;
  vessel_framework text;
  crew_band integer;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  lock table public.kit_templates in share row exclusive mode;
  select * into strict c from public.kit_checks where id = (payload->>'check_id')::uuid for update;
  if c.template_id is distinct from (payload->>'expected_template_id')::uuid then
    raise exception 'The template has already changed. Refresh this check before trying again';
  end if;
  if c.status <> 'assessing' or c.attributes->>'imported' = 'true'
    or exists (select 1 from public.quotes q where q.check_id = c.id)
    or exists (select 1 from public.check_items i where i.check_id = c.id and (
      i.assessment_state <> 'unreviewed' or i.kill_line
      or i.attributes ?| array['edited_at','source_override_add_packs','original_dose_route','original_uses','original_side_effects']
      or exists (select 1 from public.batches b where b.check_item_id = i.id)
    )) then
    raise exception 'Change the template before recording stock, editing lines or preparing a quote';
  end if;
  select * into strict t from public.kit_templates where id = (payload->>'template_id')::uuid and published;
  if t.id = c.template_id then return c.id; end if;
  select framework into strict vessel_framework from public.vessels where id = c.vessel_id;
  if t.framework not in (vessel_framework, 'ALL') then raise exception 'Template does not match vessel framework'; end if;
  if not exists (select 1 from public.template_items where template_id = t.id) then raise exception 'Template has no items'; end if;
  select min(n) into crew_band from unnest(array[10,20,30,40,60]) n where n >= c.crew;

  delete from public.check_items where check_id = c.id;
  insert into public.check_items(check_id,template_item_id,source_code,description,location,pack_description,required_packs,unit_price)
  select c.id,i.id,i.source_code,i.description,i.location,i.pack_description,
    case when i.scaling = 'fixed' then i.baseline_packs
      else least(round(i.baseline_packs * crew_band / 10),
        case when jsonb_typeof(i.attributes->'maximum_packs') = 'number' then (i.attributes->>'maximum_packs')::numeric end)
    end,i.unit_price
  from public.template_items i where i.template_id = t.id;

  update public.kit_checks set template_id = t.id,
    attributes = case when jsonb_typeof(c.attributes#>'{workflow,finance}') = 'object' then
      jsonb_set(c.attributes, '{workflow,finance}',
        (c.attributes#>'{workflow,finance}') - array['standard_fee','assessment_fee_override','loyalty_discount_percent','proceeds_credit_percent','new_build_kit_price']
        || '{"pricing_reviewed":false}'::jsonb)
      else c.attributes end
    where id = c.id;
  insert into public.audit_events(actor,action,record_id,details)
  values(auth.uid(),'change_check_template',c.id,payload);
  return c.id;
end;
$$;

revoke all on function public.change_check_template(jsonb) from public, anon;
grant execute on function public.change_check_template(jsonb) to authenticated;
commit;
