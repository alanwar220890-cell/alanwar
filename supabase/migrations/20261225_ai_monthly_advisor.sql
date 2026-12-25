-- المستشار الشهري بالذكاء الاصطناعي
create table if not exists public.adv_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  month date not null,
  status text not null default 'queued',      -- queued / running / ok / error
  metrics jsonb, prev jsonb, report jsonb, outcomes jsonb,
  rec_state jsonb not null default '{}'::jsonb, -- {rec_id: {s: done|ignored, note, by, at}}
  model text, error text,
  requested_by uuid, created_at timestamptz not null default now(), done_at timestamptz
);
create unique index if not exists adv_reports_u on public.adv_reports (tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), month);
create table if not exists public.adv_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  report_id uuid references adv_reports(id) on delete cascade,
  title text not null, rule_text text not null, segment jsonb, evidence jsonb,
  status text not null default 'pending',     -- pending / approved / rejected
  note text, decided_by uuid, decided_at timestamptz, policy_id uuid,
  created_at timestamptz not null default now()
);
alter table public.adv_reports enable row level security;
alter table public.adv_rules enable row level security;
revoke all on public.adv_reports, public.adv_rules from anon;
drop policy if exists adv_r on public.adv_reports;
create policy adv_r on public.adv_reports for select to authenticated using (tenant_id = (select tenant_id from profiles where id = auth.uid()) and app_can('ai.perf'));
drop policy if exists adv_rr on public.adv_rules;
create policy adv_rr on public.adv_rules for select to authenticated using (tenant_id = (select tenant_id from profiles where id = auth.uid()) and (app_can('ai.perf') or app_can('kb.manage')));

-- سن العميل من الرقم القومي المصري
create or replace function public._nid_age(n text, asof date) returns int language sql immutable as $$
  select case when n ~ '^[23][0-9]{13}$' then
    extract(year from age(asof, make_date((case left(n,1) when '2' then 1900 else 2000 end) + substr(n,2,2)::int, greatest(1, least(12, substr(n,4,2)::int)), greatest(1, least(28, substr(n,6,2)::int)))))::int end $$;

-- كل أرقام الشهر لفرع (أو للشركة كلها لو p_branch فاضي). أرقام مجمعة بس، من غير أسماء عملاء
create or replace function public.adv_metrics(p_t uuid, p_branch uuid, p_month date) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date := (date_trunc('month', p_month) + interval '1 month')::date;
  asof date := least((m1 - 1), (now() at time zone 'Africa/Cairo')::date);
  r jsonb := '{}'; inv jsonb; sales jsonb; coll jsonb; legal jsonb; leads jsonb; cash jsonb; seg jsonb := '{}'; cov jsonb; k jsonb; d text; tot jsonb;
begin
  -- الاستعلامات
  with i as (select * from investigations where tenant_id = p_t and (p_branch is null or branch_id = p_branch)
               and (created_at at time zone 'Africa/Cairo')::date >= m0 and (created_at at time zone 'Africa/Cairo')::date < m1 and inv_type is distinct from 'legacy'),
  dcd as (select * from investigations where tenant_id = p_t and (p_branch is null or branch_id = p_branch) and decided_at is not null
               and (decided_at at time zone 'Africa/Cairo')::date >= m0 and (decided_at at time zone 'Africa/Cairo')::date < m1)
  select jsonb_build_object(
    'created', (select count(*) from i),
    'open_now', (select count(*) from i where status in ('documents','visit','credit_review')),
    'cancelled', (select count(*) from i where status = 'cancelled'),
    'returned', (select count(*) from i where returned_reason is not null),
    'decided', (select count(*) from dcd),
    'approved', (select count(*) from dcd where credit_decision = 'approve'),
    'conditional', (select count(*) from dcd where credit_decision = 'approve' and coalesce(credit_note,'') <> ''),
    'rejected', (select count(*) from dcd where credit_decision = 'reject'),
    'avg_hours', (select round(avg(extract(epoch from decided_at - created_at) / 3600)::numeric, 1) from dcd where decided_at > created_at),
    'over_48h', (select count(*) from dcd where decided_at - created_at > interval '48 hours'),
    'approved_not_sold', (select count(*) from dcd v where credit_decision = 'approve' and not exists (select 1 from contracts c where c.customer_id = v.customer_id and c.created_at >= v.decided_at - interval '3 days')),
    'visit_verified_pct', (select round(100.0 * count(*) filter (where visit_verified) / nullif(count(*) filter (where visit_verified is not null), 0)) from dcd),
    'top_reject_reasons', (select coalesce(jsonb_agg(jsonb_build_object('r', x, 'n', n)), '[]') from (select left(regexp_replace(coalesce(nullif(credit_reasons,''), credit_note, 'بدون سبب'), '\s+', ' ', 'g'), 70) x, count(*) n from dcd where credit_decision = 'reject' group by 1 order by 2 desc limit 8) z),
    'top_cancel_reasons', (select coalesce(jsonb_agg(jsonb_build_object('r', x, 'n', n)), '[]') from (select left(coalesce(cancel_reason, 'بدون سبب'), 60) x, count(*) n from i where status = 'cancelled' group by 1 order by 2 desc limit 5) z),
    'by_staff', (select coalesce(jsonb_agg(z order by z.created desc), '[]') from (select coalesce(p.full_name, '—') name, count(*) created, count(*) filter (where i.credit_decision = 'approve') approved, count(*) filter (where i.credit_decision = 'reject') rejected, count(*) filter (where i.status = 'cancelled') cancelled from i left join profiles p on p.id = i.created_by group by 1 limit 15) z),
    'by_source', (select coalesce(jsonb_agg(z), '[]') from (select coalesce(source, 'غير محدد') src, count(*) n, count(*) filter (where credit_decision = 'approve') approved from i group by 1 order by 2 desc limit 8) z)
  ) into inv;

  -- المبيعات
  with c as (select c.*, coalesce(pr.category, split_part(coalesce(c.product_name, pr.name, 'أخرى'), ' ', 1)) cat from contracts c left join products pr on pr.id = c.product_id
             where c.tenant_id = p_t and (p_branch is null or c.branch_id = p_branch) and c.origin = 'new' and c.status not in ('draft','rejected')
               and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) >= m0 and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) < m1)
  select jsonb_build_object('contracts', (select count(*) from c), 'value', (select coalesce(sum(price), 0) from c), 'financed', (select coalesce(sum(price - down_payment), 0) from c),
    'avg_down_pct', (select round(avg(100 * down_payment / nullif(price, 0))) from c), 'avg_months', (select round(avg(months), 1) from c),
    'renewals', (select count(*) from c where exists (select 1 from contracts o where o.customer_id = c.customer_id and o.id <> c.id and o.created_at < c.created_at)),
    'by_category', (select coalesce(jsonb_agg(z), '[]') from (select cat, count(*) n, sum(price) value from c group by 1 order by 2 desc limit 8) z),
    'by_seller', (select coalesce(jsonb_agg(z), '[]') from (select coalesce(p.full_name, '—') name, count(*) n, sum(c.price) value from c left join profiles p on p.id = c.created_by group by 1 order by 2 desc limit 12) z),
    'target', (select sum(amount) from targets t where t.tenant_id = p_t and t.period_start = m0 and t.kind = 'inst' and ((p_branch is null and t.scope = 'company') or (t.scope = 'branch' and t.branch_id = p_branch)))
  ) into sales;

  -- التحصيل والمحفظة (الوضع في آخر الشهر أو النهارده)
  with pr as (select * from _port_rows(p_t, asof) x where p_branch is null or x.branch_id = p_branch),
  due as (select coalesce(sum(i.amount), 0) amt from installments i join contracts c on c.id = i.contract_id where i.tenant_id = p_t and (p_branch is null or i.branch_id = p_branch) and i.due_date >= m0 and i.due_date < m1 and c.status in ('active','legal','closed')),
  pay as (select p.* from payments p where p.tenant_id = p_t and (p_branch is null or p.branch_id = p_branch) and (p.paid_at at time zone 'Africa/Cairo')::date >= m0 and (p.paid_at at time zone 'Africa/Cairo')::date < m1)
  select jsonb_build_object('active_contracts', (select count(*) from pr), 'balance', (select coalesce(sum(balance), 0) from pr), 'overdue', (select coalesce(sum(overdue), 0) from pr),
    'late_n', (select count(*) from pr where days_late > 0), 'late30_n', (select count(*) from pr where days_late >= 30), 'late90_n', (select count(*) from pr where days_late >= 90),
    'par30_pct', (select round(100 * sum(balance) filter (where days_late >= 30) / nullif(sum(balance), 0), 1) from pr),
    'par90_pct', (select round(100 * sum(balance) filter (where days_late >= 90) / nullif(sum(balance), 0), 1) from pr),
    'fpd_n', (select count(*) from pr where fpd), 'due_month', (select amt from due), 'collected_month', (select coalesce(sum(amount), 0) from pay),
    'coll_rate_pct', (select round(100 * (select coalesce(sum(amount), 0) from pay) / nullif((select amt from due), 0), 1)),
    'by_collector', (select coalesce(jsonb_agg(z order by z.amount desc), '[]') from (select coalesce(p.full_name, pay.collector_name, '—') name, count(*) n, sum(pay.amount) amount, round(avg(extract(epoch from pay.recorded_at - pay.paid_at) / 86400)::numeric, 1) avg_reg_lag_days from pay left join profiles p on p.id = pay.collected_by group by 1 limit 15) z),
    'late_by_assigned', (select coalesce(jsonb_agg(z order by z.late30 desc), '[]') from (select coalesce(p.full_name, 'بدون مسؤول') name, count(*) n, count(*) filter (where days_late >= 30) late30, sum(overdue) overdue from pr left join profiles p on p.id = pr.assigned group by 1 limit 15) z),
    'promises', (select jsonb_build_object('made', count(*), 'kept', count(*) filter (where status = 'kept'), 'broken', count(*) filter (where status = 'broken')) from pay_promises pp where pp.tenant_id = p_t and (p_branch is null or pp.branch_id = p_branch) and pp.promised_date >= m0 and pp.promised_date < m1)
  ) into coll;

  select jsonb_build_object('referred', count(*) filter (where referred_at >= m0 and referred_at < m1), 'ended', count(*) filter (where ended_at >= m0 and ended_at < m1),
    'settled', count(*) filter (where status = 'settled' and ended_at >= m0 and ended_at < m1), 'open_now', count(*) filter (where ended_at is null),
    'avg_days_late_at_referral', round(avg(days_late_at_referral) filter (where referred_at >= m0 and referred_at < m1)))
  into legal from legal_cases where tenant_id = p_t and (p_branch is null or branch_id = p_branch);

  select jsonb_build_object('created', count(*) filter (where created_at >= m0 and created_at < m1), 'converted', count(*) filter (where converted_at >= m0 and converted_at < m1),
    'overdue_followups', count(*) filter (where next_followup < asof and converted_at is null and status not in ('lost','converted')),
    'by_source', (select coalesce(jsonb_agg(z), '[]') from (select coalesce(source, 'غير محدد') src, count(*) n, count(*) filter (where converted_at is not null) conv from leads l2 where l2.tenant_id = p_t and (p_branch is null or l2.branch_id = p_branch) and l2.created_at >= m0 and l2.created_at < m1 group by 1 order by 2 desc limit 8) z))
  into leads from leads where tenant_id = p_t and (p_branch is null or branch_id = p_branch);

  select jsonb_build_object('expenses', coalesce(sum(amount) filter (where kind = 'expense'), 0),
    'by_category', (select coalesce(jsonb_agg(z), '[]') from (select coalesce(category, 'أخرى') cat, sum(amount) amount from box_moves b2 where b2.tenant_id = p_t and (p_branch is null or b2.branch_id = p_branch) and not b2.voided and b2.kind = 'expense' and b2.at >= m0 and b2.at < m1 group by 1 order by 2 desc limit 8) z))
  into cash from box_moves where tenant_id = p_t and (p_branch is null or branch_id = p_branch) and not voided and at >= m0 and at < m1;

  -- التعثر حسب الفئات: العقود اللي عدى عليها 60 يوم على الأقل من البيع
  create temp table if not exists _adv_pop (dim text, g text, n int, d30 int, dbad int, bal numeric, closed int) on commit drop;
  truncate _adv_pop;
  with base as (
    select c.id, c.status, c.price, c.down_payment, c.months, c.installment, c.risk_grade, c.created_by, c.branch_id,
      cu.housing, cu.national_id, coalesce(z.name, 'غير محدد') zone, coalesce(pr2.category, split_part(coalesce(c.product_name, pr2.name, 'أخرى'), ' ', 1)) cat,
      v.occupation_type occ, coalesce(v.net_income, v.monthly_income, cu.monthly_income) inc, split_part(trim(coalesce(v.guarantor1->>'relation', '')), ' ', 1) rel,
      coalesce(x.days_late, 0) dl, coalesce(x.overdue, 0) ov
    from contracts c join customers cu on cu.id = c.customer_id left join zones z on z.id = cu.zone_id left join products pr2 on pr2.id = c.product_id
    left join lateral (select * from investigations i where i.customer_id = c.customer_id and i.credit_decision = 'approve' order by (i.contract_id = c.id) desc nulls last, i.decided_at desc nulls last limit 1) v on true
    left join _port_rows(p_t, asof) x on x.contract_id = c.id
    where c.tenant_id = p_t and (p_branch is null or c.branch_id = p_branch) and c.status in ('active','closed','legal')
      and coalesce(c.start_date, c.created_at::date) <= asof - 60),
  f as (select b.*, (b.dl >= 30 or b.status = 'legal') d30, (b.dl >= 90 or b.status = 'legal') dbad,
      case when b.housing = 'owned' then 'تمليك' when b.housing = 'old_rent' then 'إيجار قديم' when b.housing = 'new_rent' then 'إيجار جديد' else 'غير محدد' end hs,
      case when b.occ = 'employee' then 'موظف' when b.occ = 'business' then 'صاحب عمل حر' else 'غير محدد' end oc,
      case when b.inc is null or b.inc <= 0 then 'غير محدد' when b.inc < 3000 then 'أقل من 3000' when b.inc < 5000 then '3000-5000' when b.inc < 8000 then '5000-8000' when b.inc < 12000 then '8000-12000' else '12000+' end ib,
      case when b.inc > 0 and b.installment > 0 then case when b.installment / b.inc < 0.25 then 'أقل من 25%' when b.installment / b.inc < 0.35 then '25-35%' when b.installment / b.inc < 0.5 then '35-50%' else '50%+' end else 'غير محدد' end dti,
      coalesce(case when _nid_age(b.national_id, asof) < 25 then 'أقل من 25' when _nid_age(b.national_id, asof) < 35 then '25-34' when _nid_age(b.national_id, asof) < 45 then '35-44' when _nid_age(b.national_id, asof) < 60 then '45-59' when _nid_age(b.national_id, asof) >= 60 then '60+' end, 'غير محدد') ag,
      case when b.price > 0 then case when b.down_payment / b.price < 0.1 then 'أقل من 10%' when b.down_payment / b.price < 0.2 then '10-20%' when b.down_payment / b.price < 0.3 then '20-30%' else '30%+' end else 'غير محدد' end dp,
      case when b.months <= 6 then '6 شهور أو أقل' when b.months <= 12 then '7-12 شهر' when b.months <= 18 then '13-18 شهر' else '19 شهر+' end mo
    from base b)
  insert into _adv_pop
  select dim, g, count(*), count(*) filter (where d30), count(*) filter (where dbad), sum(ov), count(*) filter (where status = 'closed')
  from f cross join lateral (values ('المنطقة', zone), ('نوع السكن', hs), ('الوظيفة', oc), ('الدخل', ib), ('القسط من الدخل', dti), ('السن', ag), ('المقدم', dp), ('المدة', mo),
    ('نوع المنتج', cat), ('صلة الضامن', coalesce(nullif(rel, ''), 'غير محدد')), ('درجة المخاطرة', coalesce(risk_grade, 'غير محدد')),
    ('موظف البيع', coalesce((select full_name from profiles where id = f.created_by), '—')), ('الفرع', coalesce((select name from branches where id = f.branch_id), '—')), ('الكل', 'الكل')) v(dim, g)
  group by dim, g;
  select jsonb_build_object('n', n, 'd30', d30, 'dbad', dbad, 'rate30', round(100.0 * d30 / nullif(n, 0), 1), 'rate_bad', round(100.0 * dbad / nullif(n, 0), 1)) into tot from _adv_pop where dim = 'الكل';
  for d in select distinct dim from _adv_pop where dim <> 'الكل' loop
    select jsonb_agg(jsonb_build_object('g', g, 'n', n, 'd30', d30, 'dbad', dbad, 'rate30', round(100.0 * d30 / n, 1), 'rate_bad', round(100.0 * dbad / n, 1), 'overdue', bal, 'small', n < 15) order by n desc)
      into k from (select * from _adv_pop where dim = d and n >= 3 order by n desc limit 14) z;
    seg := seg || jsonb_build_object(d, coalesce(k, '[]'));
  end loop;
  select jsonb_build_object('contracts_in_analysis', coalesce((tot->>'n')::int, 0),
    'known_zone_pct', round(100.0 * sum(n) filter (where dim = 'المنطقة' and g <> 'غير محدد') / nullif(max(n) filter (where dim = 'الكل'), 0)),
    'known_job_pct', round(100.0 * sum(n) filter (where dim = 'الوظيفة' and g <> 'غير محدد') / nullif(max(n) filter (where dim = 'الكل'), 0)),
    'known_income_pct', round(100.0 * sum(n) filter (where dim = 'الدخل' and g <> 'غير محدد') / nullif(max(n) filter (where dim = 'الكل'), 0)),
    'known_age_pct', round(100.0 * sum(n) filter (where dim = 'السن' and g <> 'غير محدد') / nullif(max(n) filter (where dim = 'الكل'), 0)))
  into cov from _adv_pop;

  r := jsonb_build_object('month', to_char(m0, 'YYYY-MM'), 'asof', asof, 'branch', coalesce((select name from branches where id = p_branch), 'كل الفروع'),
    'inquiries', inv, 'sales', sales, 'collection', coll, 'legal', legal, 'leads', leads, 'cash', cash,
    'default_overall', tot, 'default_by_segment', seg, 'data_coverage', cov);
  -- مؤشرات ثابتة الأسماء علشان نقيس التوصيات الشهر الجاي
  r := r || jsonb_build_object('kpi', jsonb_strip_nulls(jsonb_build_object(
    'inv_created', inv->'created', 'inv_approval_pct', round(100.0 * (inv->>'approved')::numeric / nullif((inv->>'decided')::numeric, 0), 1),
    'inv_avg_hours', inv->'avg_hours', 'inv_over_48h', inv->'over_48h', 'inv_approved_not_sold', inv->'approved_not_sold', 'inv_cancelled', inv->'cancelled', 'inv_returned', inv->'returned',
    'sales_contracts', sales->'contracts', 'sales_value', sales->'value', 'sales_avg_down_pct', sales->'avg_down_pct',
    'coll_rate_pct', coll->'coll_rate_pct', 'par30_pct', coll->'par30_pct', 'par90_pct', coll->'par90_pct', 'late30_n', coll->'late30_n', 'fpd_n', coll->'fpd_n',
    'promises_broken', coll->'promises'->'broken', 'legal_referred', legal->'referred', 'legal_settled', legal->'settled',
    'leads_created', leads->'created', 'leads_converted', leads->'converted', 'leads_overdue_followups', leads->'overdue_followups',
    'default_rate30_pct', tot->'rate30', 'default_rate_bad_pct', tot->'rate_bad', 'expenses', cash->'expenses')));
  return r;
end $$;
revoke all on function public.adv_metrics(uuid, uuid, date) from public, anon, authenticated;

-- طلب تحليل (يدوي من الشاشة أو من الجدولة الشهرية)
create or replace function public._adv_fire(p_id uuid) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  perform net.http_post(url := 'https://vdyovrnxnwqhqdfaozls.supabase.co/functions/v1/adv-run',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook', (push_cfg())->>'hook'),
    body := jsonb_build_object('id', p_id), timeout_milliseconds := 150000);
end $$;
revoke all on function public._adv_fire(uuid) from public, anon, authenticated;

create or replace function public.adv_request(p_month date, p_branch uuid) returns uuid language plpgsql security definer set search_path to 'public' as $$
declare t uuid; rid uuid; m date := date_trunc('month', p_month)::date;
begin
  if not app_can('ai.perf') then raise exception 'المستشار الشهري للإدارة بس'; end if;
  select tenant_id into t from profiles where id = auth.uid();
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and tenant_id = t) then raise exception 'الفرع مش موجود'; end if;
  if exists (select 1 from adv_reports where tenant_id = t and coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_branch, '00000000-0000-0000-0000-000000000000'::uuid) and month = m and status in ('queued','running') and created_at > now() - interval '5 minutes') then
    raise exception 'التحليل شغال بالفعل، استنى دقيقة'; end if;
  insert into adv_reports (tenant_id, branch_id, month, status, requested_by) values (t, p_branch, m, 'queued', auth.uid())
  on conflict (tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), month) do update set status = 'queued', error = null, requested_by = auth.uid(), created_at = now()
  returning id into rid;
  perform _adv_fire(rid);
  return rid;
end $$;
grant execute on function public.adv_request(date, uuid) to authenticated;

-- الجدولة: أول كل شهر، تحليل الشهر اللي فات لكل فرع وللشركة كلها
create or replace function public.adv_monthly() returns int language plpgsql security definer set search_path to 'public' as $$
declare t record; b record; m date := (date_trunc('month', (now() at time zone 'Africa/Cairo')) - interval '1 month')::date; rid uuid; n int := 0;
begin
  for t in select id from tenants where coalesce(status, 'active') <> 'suspended' loop
    for b in select null::uuid id union all select id from branches where tenant_id = t.id and active loop
      insert into adv_reports (tenant_id, branch_id, month, status) values (t.id, b.id, m, 'queued')
      on conflict (tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), month) do nothing returning id into rid;
      if rid is not null then perform _adv_fire(rid); n := n + 1; end if;
    end loop;
  end loop;
  return n;
end $$;
revoke all on function public.adv_monthly() from public, anon, authenticated;

-- حالة التوصية: اتنفذت / اتجاهلت
create or replace function public.adv_rec_set(p_report uuid, p_rec text, p_state text, p_note text) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not app_can('ai.perf') then raise exception 'غير مسموح'; end if;
  if p_state not in ('done','ignored','open') then raise exception 'حالة غلط'; end if;
  update adv_reports set rec_state = rec_state || jsonb_build_object(p_rec, jsonb_build_object('s', p_state, 'note', left(coalesce(p_note, ''), 300), 'by', auth.uid(), 'at', now()))
  where id = p_report and tenant_id = (select tenant_id from profiles where id = auth.uid());
end $$;
grant execute on function public.adv_rec_set(uuid, text, text, text) to authenticated;

-- موافقة/رفض قاعدة مقترحة. الموافقة بتضيفها لمركز المعرفة كقاعدة معتمدة
create or replace function public.adv_rule_decide(p_id uuid, p_ok boolean, p_note text, p_text text default null) returns void language plpgsql security definer set search_path to 'public' as $$
declare r adv_rules; t uuid; pid uuid;
begin
  if not (app_can('kb.manage') or (select role from profiles where id = auth.uid()) = 'system_admin') then raise exception 'الموافقة على القواعد لصاحب صلاحية مركز المعرفة'; end if;
  select tenant_id into t from profiles where id = auth.uid();
  select * into r from adv_rules where id = p_id and tenant_id = t for update;
  if r.id is null then raise exception 'القاعدة مش موجودة'; end if;
  if r.status <> 'pending' then raise exception 'القاعدة دي اتقرر فيها قبل كده'; end if;
  if p_ok then
    insert into ai_policies (tenant_id, title, rule_text, structured, status, version, approved_by, approved_at, created_by)
    values (t, left(r.title, 80), coalesce(nullif(trim(p_text), ''), r.rule_text), jsonb_build_object('source', 'advisor', 'segment', r.segment, 'evidence', r.evidence, 'report_id', r.report_id), 'active', 1, auth.uid(), now(), auth.uid())
    returning id into pid;
  end if;
  update adv_rules set status = case when p_ok then 'approved' else 'rejected' end, note = left(coalesce(p_note, ''), 300), decided_by = auth.uid(), decided_at = now(), policy_id = pid,
    rule_text = coalesce(nullif(trim(p_text), ''), rule_text) where id = p_id;
end $$;
grant execute on function public.adv_rule_decide(uuid, boolean, text, text) to authenticated;

select cron.unschedule('adv-monthly') where exists (select 1 from cron.job where jobname = 'adv-monthly');
select cron.schedule('adv-monthly', '10 5 1 * *', 'select public.adv_monthly()');
