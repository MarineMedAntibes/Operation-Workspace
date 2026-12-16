begin;

create function public.is_oxygen_set_line(item public.check_items) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(item.attributes->'oxygen_set' = 'true'::jsonb,false)
    or (item.description ~* '\moxygen\M' and (item.description ~* '\m(set|kit|complete)\M' or item.unit_price=775))
$$;
revoke all on function public.is_oxygen_set_line(public.check_items) from public,anon,authenticated;

create function public.save_oxygen_pricing_state() returns trigger
language plpgsql set search_path = '' as $$
declare
  selection jsonb := new.attributes#>'{workflow,oxygen_pricing}';
  choice text := coalesce(selection->>'action','');
  item_id uuid;
begin
  if new.template_id is distinct from old.template_id then
    new.attributes:=new.attributes #- '{workflow,oxygen_pricing}';
    return new;
  end if;
  if selection is not distinct from old.attributes#>'{workflow,oxygen_pricing}' then return new; end if;
  if old.status <> 'assessing' then raise exception 'Reopen assessment before changing oxygen pricing'; end if;
  if choice not in ('','new_set','keep_or_test') then raise exception 'Choose a valid oxygen action'; end if;
  if choice<>'' then
    select i.id into item_id from public.check_items i
      where i.check_id=new.id and i.id::text=selection->>'item_id' and public.is_oxygen_set_line(i);
    if item_id is null then raise exception 'Choose an oxygen set line on this check'; end if;
    if coalesce(selection->>'cylinder_1','none') not in ('none','test_40_month','hydro_test')
      or coalesce(selection->>'cylinder_2','none') not in ('none','test_40_month','hydro_test') then
      raise exception 'Choose a valid oxygen cylinder test';
    end if;
  end if;
  update public.check_items set attributes=attributes-'oxygen_pricing_action'
    where check_id=new.id and attributes ? 'oxygen_pricing_action' and id is distinct from item_id;
  if item_id is not null then
    update public.check_items set attributes=attributes || jsonb_build_object('oxygen_pricing_action',choice)
      where id=item_id;
  end if;
  return new;
end;
$$;
revoke all on function public.save_oxygen_pricing_state() from public,anon,authenticated;
create trigger save_oxygen_pricing_state before update of attributes on public.kit_checks
for each row execute function public.save_oxygen_pricing_state();

create or replace view public.line_quantities with (security_invoker=true) as
select i.id,i.check_id,i.assessment_state,
 coalesce(sum(b.quantity) filter(where b.kind='kept'),0) as kept,
 coalesce(sum(b.quantity) filter(where b.kind='supplied'),0) as supplied,
 case when i.attributes->>'oxygen_pricing_action'='new_set' then 1
      when i.attributes->>'oxygen_pricing_action'='keep_or_test' or i.assessment_state='not_applicable' or i.kill_line then 0
      else greatest(0,i.required_packs-coalesce(sum(b.quantity) filter(where b.kind='kept'),0)) end as needed
from public.check_items i left join public.batches b on b.check_item_id=i.id and b.voided_at is null group by i.id;

create or replace function public.finance_snapshot(check_value uuid,invoice_mode boolean default false) returns jsonb
language plpgsql set search_path='' as $$
declare
 c public.kit_checks; t public.kit_templates; r public.pricing_rules;
 f jsonb; x jsonb; line jsonb; result_lines jsonb:='[]';
 base numeric; fee numeric; member numeric; credit numeric; items numeric; kit numeric;
 goods numeric; service numeric; goods_rate numeric; service_rate numeric; ship_rate numeric;
 extras numeric:=0; coolbox numeric; shipping numeric; handling numeric; subtotal numeric:=0; tax numeric:=0;
 net numeric; rate numeric; line_tax numeric; band integer; missing boolean; proceeded boolean; oxygen jsonb; oxygen_item text; oxygen_action text; oxygen_lines jsonb := '[]'; test_key text; test_number integer;
begin
 select * into strict c from public.kit_checks where id=check_value;
 select * into strict t from public.kit_templates where id=c.template_id;
 f:=coalesce(c.attributes#>'{workflow,finance}','{}');
 oxygen:=coalesce(c.attributes#>'{workflow,oxygen_pricing}','{}');
 oxygen_action:=oxygen->>'action';
 if oxygen_action in ('new_set','keep_or_test') then oxygen_item:=oxygen->>'item_id'; end if;
 select min(v) into band from unnest(array[10,20,30,40,60]) v where v>=c.crew;
 select * into r from public.pricing_rules where framework=t.framework and category=t.category and crew_band=band and job_type=c.job_type;
 base:=coalesce((f->>'standard_fee')::numeric,r.standard_fee,0);
 member:=coalesce((f->>'loyalty_discount_percent')::numeric,r.member_discount_percent,0);
 credit:=coalesce((f->>'proceeds_credit_percent')::numeric,r.proceeds_credit_percent,0);
 proceeded:=coalesce((f->>'job_proceeded')::boolean,false);
 missing:=jsonb_typeof(f->'job_proceeded') is distinct from 'boolean';
 if c.job_type<>'New Build' and f->>'assessment_fee_override' is null then
  if coalesce((f->>'standard_fee')::numeric,r.standard_fee) is null then missing:=true; end if;
  if c.loyalty and coalesce((f->>'loyalty_discount_percent')::numeric,r.member_discount_percent) is null then missing:=true; end if;
  if proceeded and coalesce((f->>'proceeds_credit_percent')::numeric,r.proceeds_credit_percent) is null then missing:=true; end if;
  if coalesce(r.review_required,false) and not coalesce((f->>'pricing_reviewed')::boolean,false) and f->>'standard_fee' is null then missing:=true; end if;
 end if;
 if c.job_type='New Build' then fee:=0;
 else fee:=round(base*(1-case when c.loyalty then member/100 else 0 end)*(1-case when proceeded then credit/100 else 0 end),2); end if;
 fee:=coalesce((f->>'assessment_fee_override')::numeric,fee);
 select coalesce(round(sum(q.needed*i.unit_price),2),0) into items from public.check_items i join public.line_quantities q on q.id=i.id
 where i.check_id=c.id and i.id::text is distinct from oxygen_item
   and (invoice_mode or not proceeded or not public.is_oxygen_set_line(i))
   and (not invoice_mode or (q.needed<=q.supplied and i.assessment_state<>'unreviewed'));
 if proceeded and not invoice_mode and c.job_type<>'New Build' and exists (
  select 1 from public.check_items i join public.line_quantities q on q.id=i.id
  where i.check_id=c.id and i.id::text is distinct from oxygen_item and q.needed>0
    and public.is_oxygen_set_line(i)
 ) then missing:=true; end if;
 if proceeded and oxygen_item is not null then
  if oxygen_action='new_set' and c.job_type<>'New Build'
     and (not invoice_mode or exists(select 1 from public.line_quantities q where q.id::text=oxygen_item and q.supplied>=1)) then
   oxygen_lines:=jsonb_build_array(jsonb_build_object('key','oxygen-set','description','Complete new oxygen set (masks, regulator and bag)','kind','goods','quantity',1,'unit_price',775));
  elsif oxygen_action='keep_or_test' then
   for test_number in 1..2 loop
    test_key:=oxygen->>('cylinder_'||test_number);
    if test_key in ('test_40_month','hydro_test') then
     oxygen_lines:=oxygen_lines || jsonb_build_array(jsonb_build_object('key','oxygen-cylinder-'||test_number,
       'description','Oxygen cylinder '||test_number||': '||case when test_key='hydro_test' then 'Hydro test' else '40-month test' end,
       'kind','service','quantity',1,'unit_price',case when test_key='hydro_test' then 395 else 355 end));
    end if;
   end loop;
  end if;
 end if;
 kit:=case when c.job_type='New Build' then coalesce((f->>'new_build_kit_price')::numeric,r.new_build_kit_price,0) else items end;
 if c.job_type='New Build' and coalesce((f->>'new_build_kit_price')::numeric,r.new_build_kit_price) is null then missing:=true; end if;
 if c.job_type='New Build' and coalesce(r.review_required,false) and not coalesce((f->>'pricing_reviewed')::boolean,false) and f->>'new_build_kit_price' is null then missing:=true; end if;
 kit:=round(kit,2); items:=kit;
 goods:=case when proceeded then round(kit*coalesce((f->>'goods_share_percent')::numeric,40)/100,2) else 0 end;
 service:=case when proceeded then kit-goods else 0 end;
 goods_rate:=coalesce((f->>'goods_vat_percent')::numeric,20); service_rate:=coalesce((f->>'service_vat_percent')::numeric,20); ship_rate:=coalesce((f->>'shipping_vat_percent')::numeric,20);
 coolbox:=case when proceeded then coalesce((f->>'coolbox')::numeric,0) else 0 end;
 shipping:=case when proceeded then coalesce((f->>'shipping')::numeric,0) else 0 end;
 handling:=case when proceeded then coalesce((f->>'handling')::numeric,0) else 0 end;
 for line in select value from jsonb_array_elements(jsonb_build_array(
  jsonb_build_object('key','assessment','description','1. Medical Stores Compliance Assessment','kind','service','quantity',1,'unit_price',fee),
  jsonb_build_object('key','kit_goods','description','Kit fulfilment — goods','kind','goods','quantity',1,'unit_price',goods),
  jsonb_build_object('key','kit_service','description','Kit fulfilment — service','kind','service','quantity',1,'unit_price',service),
  jsonb_build_object('key','coolbox','description','4. Coolbox / Packaging','kind','shipping','quantity',1,'unit_price',coolbox),
  jsonb_build_object('key','shipping','description','4. Freight / Shipping','kind','shipping','quantity',1,'unit_price',shipping),
  jsonb_build_object('key','handling','description','4. Additional Handling','kind','shipping','quantity',1,'unit_price',handling)
 ) || oxygen_lines || case when proceeded then coalesce(f->'extras','[]') else '[]'::jsonb end) loop
  net:=round((line->>'quantity')::numeric*(line->>'unit_price')::numeric,2);
  rate:=case line->>'kind' when 'goods' then goods_rate when 'shipping' then ship_rate else service_rate end;
  line_tax:=round(net*rate/100,2); subtotal:=subtotal+net; tax:=tax+line_tax;
  if line ? 'id' then extras:=extras+net; line:=line || jsonb_build_object('key','extra-' || (line->>'id'),'description','3. ' || (line->>'description')); end if;
  if net=0 and line->>'key' in ('coolbox','shipping','handling') then continue; end if;
  result_lines:=result_lines || jsonb_build_array(line || jsonb_build_object('net',net,'vat_percent',rate,'vat',line_tax,'total',net+line_tax));
 end loop;
 return jsonb_build_object('assessment_fee',fee,'items_subtotal',items,'goods_net',goods,'service_net',service,'extras_net',extras,'coolbox_net',coolbox,'shipping_net',shipping,'handling_net',handling,'subtotal',subtotal,'vat',tax,'total',subtotal+tax,'lines',result_lines,'tax_reviewed',coalesce((f->>'tax_reviewed')::boolean,false),'pricing_missing',missing,'inputs',f,'billing',jsonb_build_object('name',coalesce(nullif(c.attributes#>>'{workflow,billing_name}',''),(select name from public.clients where id=c.client_id)),'address',coalesce(nullif(c.attributes#>>'{workflow,billing_address}',''),(select billing_address from public.clients where id=c.client_id)),'vat_number',c.attributes#>>'{workflow,vat_number}','client_type',c.attributes#>>'{workflow,client_type}','tva_status',c.attributes#>>'{workflow,tva_status}','delivery_location',c.attributes#>>'{workflow,delivery_location}','vessel_name',(select name from public.vessels where id=c.vessel_id),'check_date',c.check_date,'valid_until',c.valid_until),'basis',case when invoice_mode then 'Completed replacement lines only' else 'Planned replacement lines' end);
end $$;
commit;
