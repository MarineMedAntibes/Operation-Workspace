begin;

create function public.validate_template_line_profile() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  band text;
  amount jsonb;
  product_id text := new.attributes->>'primary_catalogue_product_id';
begin
  if new.attributes ? 'crew_packs' then
    if jsonb_typeof(new.attributes->'crew_packs') <> 'object' then
      raise exception 'Crew quantities must be grouped by crew band';
    end if;
    for band, amount in select key,value from jsonb_each(new.attributes->'crew_packs') loop
      if band not in ('10','20','30','40','50','60') or jsonb_typeof(amount) <> 'number' then
        raise exception 'Enter whole-pack quantities for the listed crew bands';
      end if;
      if (amount::text)::numeric not between 0 and 1000000
        or trunc((amount::text)::numeric) <> (amount::text)::numeric then
        raise exception 'Enter whole-pack quantities between zero and 1,000,000';
      end if;
    end loop;
  end if;
  if product_id is not null and (tg_op = 'INSERT' or product_id is distinct from old.attributes->>'primary_catalogue_product_id')
    and not exists (select 1 from public.vendor_products where id::text=product_id and vendor_id is not null) then
    raise exception 'Choose a catalogue product with a supplier';
  end if;
  return new;
end;
$$;

create trigger validate_template_line_profile before insert or update of attributes on public.template_items
for each row execute function public.validate_template_line_profile();

create function public.apply_check_line_crew_profile() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  profile jsonb;
  band text;
  amount jsonb;
begin
  if new.attributes ?| array['edited_at','source_override_add_packs'] then return new; end if;
  if tg_op = 'INSERT' then
    select attributes->'crew_packs' into profile from public.template_items where id=new.template_item_id;
  else
    profile := new.attributes->'crew_packs';
  end if;
  if profile is null then return new; end if;
  select (ceil(crew / 10.0) * 10)::integer::text into band from public.kit_checks where id=new.check_id;
  amount := profile->band;
  if jsonb_typeof(amount) = 'number' then new.required_packs := (amount::text)::numeric; end if;
  return new;
end;
$$;

create trigger apply_check_line_crew_profile before insert or update of required_packs on public.check_items
for each row execute function public.apply_check_line_crew_profile();

revoke all on function public.validate_template_line_profile() from public, anon, authenticated;
revoke all on function public.apply_check_line_crew_profile() from public, anon, authenticated;

create function public.save_profiled_template_item(payload jsonb) returns uuid
language sql security invoker set search_path = '' as $$
  select case when payload ? 'line_order' then public.save_reordered_template_item(payload)
    else public.workspace_command('save_template_item',payload) end
$$;
revoke all on function public.save_profiled_template_item(jsonb) from public, anon;
grant execute on function public.save_profiled_template_item(jsonb) to authenticated;
commit;
