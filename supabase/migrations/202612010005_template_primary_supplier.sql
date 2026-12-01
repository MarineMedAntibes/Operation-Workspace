begin;

create function public.validate_template_primary_supplier() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  supplier text := new.attributes->>'primary_supplier_id';
  product text := new.attributes->>'primary_catalogue_product_id';
begin
  if supplier is null then return new; end if;
  if tg_op = 'UPDATE' and supplier is not distinct from old.attributes->>'primary_supplier_id'
    and product is not distinct from old.attributes->>'primary_catalogue_product_id' then
    return new;
  end if;
  if not exists (select 1 from public.vendors where id::text=supplier) then
    raise exception 'Choose an existing primary supplier';
  end if;
  if product is not null and not exists (
    select 1 from public.vendor_products where id::text=product and vendor_id::text=supplier
  ) then
    raise exception 'Choose a catalogue product from the selected supplier';
  end if;
  return new;
end;
$$;

create trigger validate_template_primary_supplier before insert or update of attributes on public.template_items
for each row execute function public.validate_template_primary_supplier();
revoke all on function public.validate_template_primary_supplier() from public, anon, authenticated;
commit;
