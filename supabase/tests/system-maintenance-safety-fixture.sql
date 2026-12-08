-- Disposable CI only. This stub must never be called.
do $$begin if current_database() <> 'central_test' then raise exception 'Disposable fixture required'; end if; end $$;
create function public.wipe_all_data(text) returns void language plpgsql as $$begin raise exception 'MUST NEVER RUN'; end;$$;
grant execute on function public.wipe_all_data(text) to authenticated;
