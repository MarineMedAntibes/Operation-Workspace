-- Extend the installed workflow limits while retaining batch validation and audit history.
begin;
do $$
declare
  workflow_oid oid;
  original_ddl text;
  updated_ddl text;
begin
  select p.oid into strict workflow_oid
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname ~ '^workspace_command(_v[0-9]+)?$'
    and strpos(p.prosrc, 'jsonb_array_length(payload->''slots'')>2')>0
    and strpos(p.prosrc, 'Use only two expiry dates per stage')>0;
  original_ddl := pg_catalog.pg_get_functiondef(workflow_oid);
  updated_ddl := replace(original_ddl, 'jsonb_array_length(payload->''slots'')>2', 'jsonb_array_length(payload->''slots'')>3');
  updated_ddl := replace(updated_ddl, 'Use no more than two expiry slots', 'Use no more than three expiry slots');
  updated_ddl := replace(updated_ddl, 'if qty>=2 and not exists', 'if qty>=3 and not exists');
  updated_ddl := replace(updated_ddl, 'Use only two expiry dates per stage', 'Use only three expiry dates per stage');
  execute updated_ddl;
exception when no_data_found then
  raise exception 'Install the kit-check workflow migration before enabling three expiry slots.';
end;
$$;
commit;
