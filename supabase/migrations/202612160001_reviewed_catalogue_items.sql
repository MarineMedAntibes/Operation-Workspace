begin;

alter table public.template_sell_prices add column reviewed_description text;

create function public.share_reviewed_template_item(payload jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  source public.template_items;
  identity_key text;
  pack_key_value text;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode = '42501'; end if;
  lock table public.kit_templates in share row exclusive mode;
  select * into strict source from public.template_items where id = (payload->>'item_id')::uuid;
  if source.edit_revision is distinct from (payload->>'expected_revision')::uuid then
    raise exception 'This line changed. Refresh Templates and review it again';
  end if;
  if source.attributes->'price_quantity_reviewed' is distinct from 'true'::jsonb
     or source.attributes->>'price_missing' = 'true' or source.attributes->>'requirement_unknown' = 'true'
     or (source.scaling = 'fixed' and source.baseline_packs <> trunc(source.baseline_packs)) then
    raise exception 'Review the source line before sharing it';
  end if;
  identity_key := regexp_replace(public.template_price_key(source.attributes->>'item_id'), ' \(cat [^)]+\)', '');
  pack_key_value := public.template_price_key(source.pack_description);
  if identity_key = '' or pack_key_value = '' then raise exception 'Item ID and pack breakdown are required'; end if;

  if exists (
    select 1 from public.template_sell_prices p where p.item_key = identity_key
      and p.pack_key = pack_key_value
      and (p.unit_price <> source.unit_price or p.reviewed_description <> source.description)
  ) then raise exception 'The master catalogue has a different reviewed price or description'; end if;

  insert into public.template_sell_prices(item_key,pack_key,unit_price,reviewed_description)
  values(identity_key,pack_key_value,source.unit_price,source.description)
  on conflict(item_key,pack_key) do update set unit_price=excluded.unit_price,reviewed_description=excluded.reviewed_description;

  update public.template_items i
  set description=source.description, unit_price=source.unit_price,
      attributes=i.attributes || jsonb_build_object('price_missing',false,'reviewed_catalogue_source',source.id,
        'price_quantity_reviewed', coalesce(
          i.baseline_packs=source.baseline_packs and i.scaling=source.scaling
          and (i.attributes->'crew_packs') is not distinct from (source.attributes->'crew_packs')
          and (i.attributes->'maximum_packs') is not distinct from (source.attributes->'maximum_packs')
          and i.attributes->>'requirement_unknown' is distinct from 'true',false))
  from public.kit_templates t
  where t.id=i.template_id and i.id<>source.id and not t.published and not t.ever_published and not t.edit_locked
    and not exists(select 1 from public.kit_checks c where c.template_id=t.id)
    and i.attributes->'price_quantity_reviewed' is distinct from 'true'::jsonb
    and i.attributes->>'reviewed_catalogue_source' is null
    and not exists (
      select 1 from public.audit_events e where e.action='save_template_item'
      and e.record_id=i.template_id and e.details->>'item_id'=i.id::text
    )
    and regexp_replace(public.template_price_key(i.attributes->>'item_id'), ' \(cat [^)]+\)', '')=identity_key
    and public.template_price_key(i.pack_description)=pack_key_value
    and not exists (
      select 1 from public.template_sell_prices p where p.item_key=public.template_price_key(i.attributes->>'item_id')
      and p.pack_key=pack_key_value and p.unit_price<>source.unit_price
    );

  insert into public.audit_events(actor,action,record_id,details)
  values(auth.uid(),'share_reviewed_template_item',source.id,jsonb_build_object('item_key',identity_key,'pack_key',pack_key_value));
  return source.id;
end;
$$;

revoke all on function public.share_reviewed_template_item(jsonb) from public,anon;
grant execute on function public.share_reviewed_template_item(jsonb) to authenticated;
commit;
