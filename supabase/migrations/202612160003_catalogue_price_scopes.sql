begin;

alter table public.template_sell_prices add column official boolean not null default false;

-- Keep an explicit line price when the existing shared-price routine clones or propagates prices.
do $$
declare
  routine regprocedure;
  definition text;
  clause constant text := 'and p.item_key = public.template_price_key(i.attributes->>''item_id'')';
begin
  select p.oid::regprocedure into strict routine from pg_proc p
  join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname like 'workspace_command%'
    and strpos(p.prosrc,'if propagate or')>0 and strpos(p.prosrc,clause)>0;
  definition:=pg_get_functiondef(routine);
  execute replace(definition,clause,clause || ' and i.attributes->>''local_price_override'' is distinct from ''true''');
end;
$$;

create function public.catalogue_template_item_key(attributes jsonb) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(public.template_price_key(coalesce(
    nullif(attributes->>'linked_kit_item_id',''), attributes->>'item_id'
  )), ' \(cat [^)]+\)', '')
$$;

create function public.use_official_price_on_new_check() returns trigger
language plpgsql set search_path = '' as $$
declare
  price numeric;
begin
  if new.attributes->>'local_price_override' = 'true'
    or exists(select 1 from public.kit_checks where id=new.check_id and attributes->>'imported'='true') then
    return new;
  end if;
  select p.unit_price into price from public.template_sell_prices p
  where p.official and p.item_key=public.catalogue_template_item_key(new.attributes)
    and p.pack_key=public.template_price_key(new.pack_description);
  if found then
    new.unit_price:=price;
    new.attributes:=new.attributes || '{"price_missing":false}'::jsonb;
  end if;
  return new;
end;
$$;
revoke all on function public.use_official_price_on_new_check() from public,anon,authenticated;
create trigger use_official_price_on_new_check before insert on public.check_items
for each row execute function public.use_official_price_on_new_check();

create function public.save_catalogue_priced_template_item(payload jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  source public.template_items;
  draft_id uuid := (payload->>'template_id')::uuid;
  mode text := payload->>'price_scope';
  attrs jsonb := payload->'attributes';
  official_key text := public.catalogue_template_item_key(attrs);
  pack_key_value text := public.template_price_key(payload->>'pack_description');
  exact_key text := public.template_price_key(attrs->>'item_id');
  wanted_price numeric(14,4) := (payload->>'unit_price')::numeric;
  old_price numeric(14,4);
  prepared jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode='42501'; end if;
  if mode not in ('line','official') or mode is null then raise exception 'Choose a price scope'; end if;
  if mode='official' and (official_key='' or pack_key_value='' or attrs->>'price_missing'='true') then
    raise exception 'Enter a linked Item ID, pack breakdown and sell price';
  end if;
  lock table public.kit_templates in share row exclusive mode;
  if payload ? 'item_id' then
    select * into strict source from public.template_items where id=(payload->>'item_id')::uuid and template_id=draft_id;
  end if;
  if nullif(attrs->>'linked_kit_item_id','') is not null
    and attrs->>'linked_kit_item_id' is distinct from source.attributes->>'linked_kit_item_id'
    and not exists (
      select 1 from public.template_items i
      where public.template_price_key(i.attributes->>'item_id')=public.template_price_key(attrs->>'linked_kit_item_id')
    ) then raise exception 'Choose an existing kit Item ID'; end if;
  if mode='official' then
    attrs:=attrs-'local_price_override';
  elsif (source.id is null or source.unit_price is distinct from wanted_price) and attrs->>'price_missing' is distinct from 'true' then
    attrs:=attrs || '{"local_price_override":true}'::jsonb;
  end if;
  select unit_price into old_price from public.template_sell_prices where item_key=exact_key and pack_key=pack_key_value;
  prepared:=(payload-'share_price') || jsonb_build_object('attributes',
    case when old_price is null then attrs else attrs || '{"price_missing":false}'::jsonb end,
    'unit_price',coalesce(old_price,wanted_price));
  if prepared ? 'line_order' then
    perform public.save_reordered_template_item(prepared);
  else
    perform public.workspace_command('save_template_item',prepared);
  end if;
  update public.template_items set unit_price=wanted_price,attributes=attrs ||
    case when prepared ? 'line_order' then jsonb_build_object('sort_order',attributes->'sort_order') else '{}'::jsonb end
  where template_id=draft_id and source_code=trim(payload->>'source_code')
    and (unit_price is distinct from wanted_price or attributes is distinct from attrs);

  if mode='official' then
    insert into public.template_sell_prices(item_key,pack_key,unit_price,official)
    values(official_key,pack_key_value,wanted_price,true)
    on conflict(item_key,pack_key) do update set unit_price=excluded.unit_price,official=true;
    update public.template_sell_prices p set unit_price=wanted_price
    where p.pack_key=pack_key_value and p.item_key<>official_key and exists (
      select 1 from public.template_items i where p.item_key=public.template_price_key(i.attributes->>'item_id')
      and public.catalogue_template_item_key(i.attributes)=official_key
      and public.template_price_key(i.pack_description)=pack_key_value
    );
    update public.template_items i set unit_price=wanted_price,
      attributes=i.attributes || '{"price_missing":false}'::jsonb
    from public.kit_templates t
    where i.template_id=t.id and not t.published and not t.ever_published and not t.edit_locked
      and not exists(select 1 from public.kit_checks c where c.template_id=t.id)
      and i.attributes->>'local_price_override' is distinct from 'true'
      and public.catalogue_template_item_key(i.attributes)=official_key
      and public.template_price_key(i.pack_description)=pack_key_value
      and (i.unit_price is distinct from wanted_price or i.attributes->>'price_missing'='true');
  end if;
  insert into public.audit_events(actor,action,record_id,details)
  values(auth.uid(),'save_template_price_scope',draft_id,jsonb_build_object('scope',mode,'item_key',official_key,'unit_price',wanted_price));
  return draft_id;
end;
$$;
revoke all on function public.save_catalogue_priced_template_item(jsonb) from public,anon;
grant execute on function public.save_catalogue_priced_template_item(jsonb) to authenticated;
commit;
