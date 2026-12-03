-- Sdílené připnutí zakázek pro celý tým; nemění zakázku ani její updated_at.
begin;
create table public.order_pins (
  order_id uuid primary key references public.orders(id) on delete cascade,
  pinned_at timestamptz not null default clock_timestamp(),
  pinned_by uuid not null references public.profiles(id)
);
alter table public.order_pins enable row level security;
revoke all on public.order_pins from public, anon, authenticated;
grant select on public.order_pins to authenticated;
create policy order_pins_read on public.order_pins for select to authenticated
using ((select public.current_role()) is not null);

create function public.toggle_order_pin(p_order_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null or (select public.current_role()) is null then
    raise exception 'Active signed-in account required' using errcode = '42501';
  end if;
  perform 1 from public.orders where id = p_order_id for key share;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.order_pins where order_id = p_order_id) then
    delete from public.order_pins where order_id = p_order_id;
    return false;
  end if;
  insert into public.order_pins(order_id, pinned_by) values (p_order_id, actor)
  on conflict (order_id) do update set pinned_at = clock_timestamp(), pinned_by = excluded.pinned_by;
  return true;
end;
$$;
revoke all on function public.toggle_order_pin(uuid) from public, anon;
grant execute on function public.toggle_order_pin(uuid) to authenticated;
alter publication supabase_realtime add table public.order_pins;
commit;
