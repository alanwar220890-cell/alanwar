create or replace function public.inst_overdue_counts() returns table(contract_id uuid, n int)
language sql stable security invoker set search_path=public as $$
 select i.contract_id, count(*)::int from installments i where i.due_date<current_date and i.paid<i.amount group by i.contract_id $$;
grant execute on function public.inst_overdue_counts() to authenticated;
drop index if exists public.notifications_user;
create index if not exists notifications_unread on public.notifications(user_id) where read_at is null;
