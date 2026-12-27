create table if not exists public.hr_late_waivers(
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null,
 user_id uuid not null references auth.users(id) on delete cascade,
 day date not null,
 reason text,
 created_by uuid default auth.uid(),
 created_at timestamptz default now(),
 unique(user_id,day));
alter table public.hr_late_waivers enable row level security;
create policy p_lw_r on public.hr_late_waivers for select using ((tenant_id=(select app_tenant())) and ((user_id=(select auth.uid())) or ((select app_can_any(array['hr.view','hr.manage','hr.payroll'])) and hr_scope(user_id))));
create policy p_lw_i on public.hr_late_waivers for insert with check ((tenant_id=(select app_tenant())) and (select app_can('hr.manage')) and hr_scope(user_id) and created_by=(select auth.uid()));
create policy p_lw_d on public.hr_late_waivers for delete using ((tenant_id=(select app_tenant())) and (select app_can('hr.manage')) and hr_scope(user_id));
create trigger a_hr_late_waivers after insert or update or delete on public.hr_late_waivers for each row execute function audit();
grant select,insert,delete on public.hr_late_waivers to authenticated;
