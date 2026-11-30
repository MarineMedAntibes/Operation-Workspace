begin;
alter table public.ipaid_client_history
  add column activity_tag text check (activity_tag in ('Active','Non-active')),
  add column paid_invoices_2025 integer check (paid_invoices_2025 >= 0),
  add column paid_invoices_2026 integer check (paid_invoices_2026 >= 0),
  add column last_paid_invoice date;

create function public.sync_ipaid_client_activity() returns trigger
language plpgsql set search_path = '' as $$
declare tag text;
begin
  if new.client_id is null or new.activity_tag is null then return new; end if;
  select case when bool_or(h.activity_tag='Active') then 'Active' else 'Non-active' end into tag
  from public.ipaid_client_history h
  where h.client_id=new.client_id and h.activity_tag is not null and h.batch_id=(
    select recent.batch_id from public.ipaid_client_history recent
    join public.ipaid_imports b on b.id=recent.batch_id
    where recent.client_id=new.client_id and recent.activity_tag is not null
    order by b.completed_at desc nulls last,b.id desc limit 1
  );
  update public.clients set attributes=jsonb_set(attributes,'{ipaid_activity_tag}',to_jsonb(tag))
  where id=new.client_id and attributes->>'ipaid_activity_tag' is distinct from tag;
  return new;
end;
$$;
create trigger sync_ipaid_client_activity after update of client_id,activity_tag on public.ipaid_client_history
for each row execute function public.sync_ipaid_client_activity();
revoke all on function public.sync_ipaid_client_activity() from public,anon,authenticated;

create function public.import_ipaid_activity(batch_key text, rows jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if not public.is_staff() then raise exception 'Staff access required' using errcode='42501'; end if;
  perform 1 from public.ipaid_imports where id=batch_key and completed_at is not null for update;
  if not found then raise exception 'Select a completed iPaidThat masterfile import'; end if;
  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows) not between 1 and 25000 then
    raise exception 'Invalid activity rows';
  end if;
  if exists(
    select 1 from jsonb_to_recordset(rows) as x(source_id text,name text,activity_tag text,paid_invoices_2025 int,paid_invoices_2026 int)
    left join public.ipaid_client_history h on h.batch_id=batch_key and h.source_id=x.source_id
    where h.source_id is null or public.ipaid_client_key(h.name)<>public.ipaid_client_key(x.name)
      or coalesce(x.activity_tag,'') not in ('Active','Non-active')
      or x.paid_invoices_2025 is null or x.paid_invoices_2026 is null
  ) or (select count(distinct x.source_id) from jsonb_to_recordset(rows) as x(source_id text))<>jsonb_array_length(rows) then
    raise exception 'Activity file contains duplicate IDs or contacts that do not match the selected masterfile';
  end if;
  update public.ipaid_client_history h
  set activity_tag=x.activity_tag,paid_invoices_2025=x.paid_invoices_2025,
      paid_invoices_2026=x.paid_invoices_2026,last_paid_invoice=x.last_paid_invoice
  from jsonb_to_recordset(rows) as x(source_id text,activity_tag text,paid_invoices_2025 int,paid_invoices_2026 int,last_paid_invoice date)
  where h.batch_id=batch_key and h.source_id=x.source_id;
  get diagnostics changed=row_count;
  return changed;
end;
$$;
revoke all on function public.import_ipaid_activity(text,jsonb) from public,anon;
grant execute on function public.import_ipaid_activity(text,jsonb) to authenticated;
commit;
