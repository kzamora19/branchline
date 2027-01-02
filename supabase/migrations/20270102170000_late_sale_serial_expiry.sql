begin;

alter table public.inventory_serials
  add column if not exists absent_since timestamptz;

update public.inventory_serials
set absent_since = now()
where status = 'absent' and absent_since is null;

create or replace function public.track_inventory_serial_absence()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.status = 'absent' then
    if tg_op = 'INSERT' then
      new.absent_since := now();
    elsif old.status is distinct from 'absent' then
      new.absent_since := now();
    else
      new.absent_since := coalesce(old.absent_since,now());
    end if;
  else
    new.absent_since := null;
  end if;
  return new;
end;
$$;

drop trigger if exists inventory_serial_absent_since on public.inventory_serials;
create trigger inventory_serial_absent_since
before insert or update on public.inventory_serials
for each row execute function public.track_inventory_serial_absence();

do $migration$
declare
  definition text;
  old_text text := $old$and u.status in ('available','absent')$old$;
  new_text text := $new$and (u.status='available' or (u.status='absent'
        and u.absent_since > now()-interval '3 days' and u.absent_since <= now()))$new$;
begin
  select pg_get_functiondef('public.inventory_sale_serial_eligible(uuid,text,text,uuid)'::regprocedure)
    into strict definition;
  if position(new_text in definition) = 0 then
    if position(old_text in definition) = 0 then
      raise exception 'Unsupported inventory_sale_serial_eligible definition.';
    end if;
    execute replace(definition,old_text,new_text);
  end if;
end;
$migration$;

notify pgrst,'reload schema';
commit;
