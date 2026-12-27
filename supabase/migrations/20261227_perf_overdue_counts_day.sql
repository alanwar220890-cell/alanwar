drop function if exists public.inst_overdue_counts();
create or replace function public.inst_overdue_counts(p_day date default (now() at time zone 'Africa/Cairo')::date) returns table(contract_id uuid, n int)
language sql stable security invoker set search_path=public as $$
 select i.contract_id, count(*)::int from installments i where i.due_date<p_day and i.paid<i.amount group by i.contract_id $$;
grant execute on function public.inst_overdue_counts(date) to authenticated;
