-- ===== المحفظة والمخاطر: مصدر العقد، درجات المخاطرة، وعود السداد، لقطات شهرية، تقارير =====

-- 1) مصدر العقد + درجة المخاطرة
alter table contracts add column if not exists origin text not null default 'new';
alter table contracts add column if not exists risk_grade text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'contracts_origin_chk') then
    alter table contracts add constraint contracts_origin_chk check (origin in ('new','legacy'));
  end if;
end $$;
-- العقود المستوردة/القديمة (قسط يدوي ومن غير استعلام) = legacy
update contracts c set origin = 'legacy'
 where c.manual_terms and not exists (select 1 from investigations i where i.contract_id = c.id) and c.origin <> 'legacy';

-- 2) درجات المخاطرة
create table if not exists risk_grades (
  tenant_id uuid not null references tenants(id),
  grade text not null check (grade in ('A','B','C','D')),
  label text not null,
  min_down_pct numeric not null default 0,
  max_months int not null default 24,
  rate_add numeric not null default 0,
  primary key (tenant_id, grade)
);
alter table risk_grades enable row level security;
drop policy if exists p_rg_r on risk_grades;
create policy p_rg_r on risk_grades for select using (tenant_id = (select app_tenant()));
insert into risk_grades (tenant_id, grade, label, min_down_pct, max_months, rate_add)
select t.id, g.grade, g.label, g.d, g.m, g.r from tenants t,
 (values ('A','مخاطرة منخفضة',10,24,0),('B','مخاطرة مقبولة',20,18,2),('C','مخاطرة متوسطة',30,12,5),('D','مخاطرة عالية',40,9,8)) g(grade,label,d,m,r)
on conflict do nothing;

-- تقييم استعلام: درجة + أسباب + شروط
create or replace function _risk_score(p_inv investigations) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s int := 0; ko text[] := '{}'; why text[] := '{}'; r text; rep text; outd text; prior boolean := false; latecu int := 0; g text; rg risk_grades;
begin
  r := p_inv.visit_form->'b'->>'rating'; rep := p_inv.visit_form->'b'->>'reputation'; outd := p_inv.visit_form->'b'->>'outside';
  case r when 'ممتاز' then s := s+3; why := why || text 'تقييم الزيارة ممتاز (+3)';
         when 'جيد' then s := s+2; why := why || text 'تقييم الزيارة جيد (+2)';
         when 'مقبول' then s := s+1; why := why || text 'تقييم الزيارة مقبول (+1)';
         when 'سيئ' then ko := ko || text 'تقييم الزيارة سيئ';
         else why := why || text 'مفيش تقييم زيارة (0)'; end case;
  if rep = 'سيئ' then ko := ko || text 'السمعة في المنطقة سيئة'; end if;
  case p_inv.occupation_type when 'employee' then s := s+2; why := why || text 'موظف بدخل ثابت (+2)';
       when 'business' then s := s+1; why := why || text 'صاحب نشاط (+1)';
       else why := why || text 'نوع الشغل مش محدد أو بدون دخل ثابت (0)'; end case;
  case p_inv.housing when 'owned' then s := s+2; why := why || text 'سكن تمليك (+2)';
       when 'old_rent' then s := s+1; why := why || text 'إيجار قديم (+1)';
       else why := why || text 'سكن إيجار جديد أو مش محدد (0)'; end case;
  if p_inv.dti is null then why := why || text 'نسبة القسط للدخل مش محسوبة (0)';
  elsif p_inv.dti > 50 then ko := ko || ('نسبة القسط للدخل ' || round(p_inv.dti) || '% (أكتر من 50%)');
  elsif p_inv.dti <= 30 then s := s+2; why := why || ('نسبة القسط للدخل ' || round(p_inv.dti) || '% (+2)');
  elsif p_inv.dti <= 40 then s := s+1; why := why || ('نسبة القسط للدخل ' || round(p_inv.dti) || '% (+1)');
  else why := why || ('نسبة القسط للدخل ' || round(p_inv.dti) || '% (0)'); end if;
  if p_inv.visit_job_verified then s := s+1; why := why || text 'جهة العمل اتأكدت في الزيارة (+1)'; end if;
  if outd = 'نعم' then s := s-1; why := why || text 'عليه أقساط أو ديون من الخارج (-1)'; end if;
  if p_inv.customer_id is not null then
    select coalesce(max(d.days_late),0) into latecu from v_delinquency d where d.customer_id = p_inv.customer_id;
    if latecu > 30 then ko := ko || ('عنده عقد عندنا متأخر ' || latecu || ' يوم'); end if;
    prior := latecu <= 7 and (exists (select 1 from contracts c where c.customer_id = p_inv.customer_id and c.status = 'closed')
      or exists (select 1 from contracts c where c.customer_id = p_inv.customer_id and c.status = 'active'
                 and (select count(*) from installments i where i.contract_id = c.id and i.paid >= i.amount) >= 3));
    if prior then s := s+2; why := why || text 'عميل سابق منتظم (+2)'; end if;
  end if;
  g := case when array_length(ko,1) > 0 then 'D' when s >= 9 then 'A' when s >= 7 then 'B' when s >= 4 then 'C' else 'D' end;
  select * into rg from risk_grades where tenant_id = p_inv.tenant_id and grade = g;
  return jsonb_build_object('grade', g, 'score', s, 'max', 12, 'reasons', to_jsonb(why), 'knockouts', to_jsonb(ko), 'prior_good', prior,
    'label', rg.label, 'min_down_pct', rg.min_down_pct, 'max_months', rg.max_months, 'rate_add', rg.rate_add);
end $$;
revoke all on function _risk_score(investigations) from public, anon, authenticated;

create or replace function risk_grade_inv(p_inv uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v investigations;
begin
  if not (app_can('port.view') or app_can('risk.manage') or app_can('inv.view') or app_can('inv.credit') or app_can('con.create')) then raise exception 'غير مسموح'; end if;
  select * into v from investigations where id = p_inv and tenant_id = app_tenant();
  if v.id is null or not app_scope(v.branch_id) then raise exception 'الاستعلام غير موجود'; end if;
  return _risk_score(v) || jsonb_build_object('inv', v.id, 'name', v.customer_name);
end $$;

-- إعداد التطبيق: لو مفعّل، العقد المخالف لشروط درجته بيتسجل استثناء
create or replace function risk_cfg_get() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('enforce', coalesce((select (value->>'enforce')::boolean from app_settings where tenant_id = app_tenant() and key = 'risk_cfg'), false),
    'grades', coalesce((select jsonb_agg(to_jsonb(g) - 'tenant_id' order by g.grade) from risk_grades g where g.tenant_id = app_tenant()), '[]'::jsonb))
$$;
create or replace function risk_cfg_save(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare x jsonb;
begin
  if not app_can('risk.manage') then raise exception 'تعديل درجات المخاطرة غير مسموح لك'; end if;
  for x in select * from jsonb_array_elements(coalesce(p->'grades','[]'::jsonb)) loop
    if (x->>'min_down_pct')::numeric not between 0 and 90 or (x->>'max_months')::int not between 1 and 60 or (x->>'rate_add')::numeric not between -50 and 100 then
      raise exception 'قيم غير منطقية في الدرجة %', x->>'grade'; end if;
    update risk_grades set label = coalesce(nullif(btrim(x->>'label'),''), label), min_down_pct = (x->>'min_down_pct')::numeric,
      max_months = (x->>'max_months')::int, rate_add = (x->>'rate_add')::numeric where tenant_id = app_tenant() and grade = x->>'grade';
  end loop;
  insert into app_settings (tenant_id, key, value, updated_by, updated_at) values (app_tenant(), 'risk_cfg', jsonb_build_object('enforce', coalesce((p->>'enforce')::boolean,false)), auth.uid(), now())
  on conflict (tenant_id, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
  perform _audit_note(app_tenant(), 'risk_grades', 'cfg', 'RISK_CFG', p);
  return risk_cfg_get();
end $$;

-- 3) تريجر: مصدر العقد + الدرجة عند الإنشاء
create or replace function contracts_origin() returns trigger language plpgsql security definer set search_path = public as $$
declare v investigations; sc jsonb; enf boolean;
begin
  new.origin := case when current_setting('app.skip_rules', true) = 'on' or new.manual_terms then 'legacy' else 'new' end;
  if new.origin = 'new' then
    select * into v from investigations i where i.tenant_id = new.tenant_id and i.customer_id = new.customer_id and i.credit_decision = 'approve'
      and coalesce(i.decided_at, i.created_at) > now() - interval '120 days' order by coalesce(i.decided_at, i.created_at) desc limit 1;
    if v.id is not null then
      sc := _risk_score(v); new.risk_grade := sc->>'grade';
      enf := coalesce((select (value->>'enforce')::boolean from app_settings where tenant_id = new.tenant_id and key = 'risk_cfg'), false);
      if enf and (new.months > (sc->>'max_months')::int or (new.price > 0 and new.down_payment < new.price * (sc->>'min_down_pct')::numeric / 100)) then
        perform _audit_note(new.tenant_id, 'contracts', new.id::text, 'GRADE_EXCEPTION', jsonb_build_object('grade', sc->>'grade', 'months', new.months,
          'max_months', (sc->>'max_months')::int, 'down_pct', round(new.down_payment / nullif(new.price,0) * 100, 1), 'min_down_pct', (sc->>'min_down_pct')::numeric));
      end if;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists t_contracts_origin on contracts;
create trigger t_contracts_origin before insert on contracts for each row execute function contracts_origin();

-- 4) وعود السداد
create table if not exists pay_promises (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  branch_id uuid references branches(id),
  contract_id uuid not null references contracts(id) on delete cascade,
  promised_date date not null,
  amount numeric,
  note text,
  status text not null default 'pending' check (status in ('pending','kept','broken','cancelled')),
  paid_found numeric,
  escalated boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists pay_promises_c on pay_promises (contract_id);
create index if not exists pay_promises_s on pay_promises (tenant_id, status, promised_date);
alter table pay_promises enable row level security;
drop policy if exists p_pp_r on pay_promises;
create policy p_pp_r on pay_promises for select using (tenant_id = (select app_tenant()) and (select app_scope(branch_id))
  and ((select app_can('port.view')) or (select app_can('port.promise')) or (select app_can('coll.view'))));

alter table tasks drop constraint if exists tasks_source_check;
alter table tasks add constraint tasks_source_check check (source = any (array['manual','ai','promise']));

create or replace function promise_eval(p_t uuid default null) returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; r record; mgr uuid;
begin
  update pay_promises p set paid_found = x.s,
    status = case when x.s >= coalesce(p.amount, 0.01) then 'kept' else 'broken' end, resolved_at = now()
  from (select pp.id, coalesce((select sum(py.amount) from payments py where py.contract_id = pp.contract_id
          and py.paid_at >= pp.created_at - interval '1 hour' and (py.paid_at at time zone 'Africa/Cairo')::date <= pp.promised_date + 1), 0) s
        from pay_promises pp where pp.status = 'pending' and pp.promised_date < (now() at time zone 'Africa/Cairo')::date - 1
          and (p_t is null or pp.tenant_id = p_t)) x
  where p.id = x.id;
  get diagnostics n = row_count;
  -- التصعيد: وعدين اتكسروا خلال 60 يوم
  for r in select pp.tenant_id, pp.branch_id, pp.contract_id, c.code, cu.full_name, count(*) nb
           from pay_promises pp join contracts c on c.id = pp.contract_id join customers cu on cu.id = c.customer_id
           where pp.status = 'broken' and pp.promised_date > current_date - 60 and (p_t is null or pp.tenant_id = p_t)
           group by 1,2,3,4,5 having count(*) >= 2 and bool_or(not pp.escalated) loop
    select id into mgr from profiles where tenant_id = r.tenant_id and active and deleted_at is null and branch_id = r.branch_id and role = 'branch_manager' order by full_name limit 1;
    if mgr is null then select id into mgr from profiles where tenant_id = r.tenant_id and active and deleted_at is null and role = 'system_admin' order by full_name limit 1; end if;
    insert into tasks (tenant_id, branch_id, title, details, assigned_to, due_date, status, source, created_by)
    values (r.tenant_id, r.branch_id, 'تصعيد تحصيل: ' || r.nb || ' وعود سداد اتكسرت — ' || coalesce(r.full_name,'') || coalesce(' (' || r.code || ')',''),
      'العميل كسر وعد السداد أكتر من مرة خلال 60 يوم. راجع الحالة وقرر: زيارة، إنذار، أو تحويل للشؤون القانونية.', mgr, current_date + 2, 'open', 'promise', mgr);
    update pay_promises set escalated = true where contract_id = r.contract_id and status = 'broken';
  end loop;
  return n;
end $$;
revoke all on function promise_eval(uuid) from public, anon, authenticated;

create or replace function promise_add(p_contract uuid, p_date date, p_amount numeric, p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare c contracts; v uuid;
begin
  if not (app_can('port.promise') or app_can('coll.pay')) then raise exception 'تسجيل وعود السداد غير مسموح لك'; end if;
  select * into c from contracts where id = p_contract and tenant_id = app_tenant();
  if c.id is null or not app_scope(c.branch_id) then raise exception 'العقد غير موجود'; end if;
  if c.status not in ('active','legal') then raise exception 'العقد مش نشط'; end if;
  if p_date is null or p_date < (now() at time zone 'Africa/Cairo')::date then raise exception 'تاريخ الوعد لازم يكون النهارده أو بعده'; end if;
  if p_date > (now() at time zone 'Africa/Cairo')::date + 45 then raise exception 'تاريخ الوعد بعيد (أكتر من 45 يوم)'; end if;
  if p_amount is not null and p_amount <= 0 then raise exception 'المبلغ غير صحيح'; end if;
  update pay_promises set status = 'cancelled', resolved_at = now() where contract_id = p_contract and status = 'pending';
  insert into pay_promises (tenant_id, branch_id, contract_id, promised_date, amount, note)
  values (c.tenant_id, c.branch_id, c.id, p_date, p_amount, nullif(btrim(p_note),'')) returning id into v;
  return v;
end $$;

create or replace function promise_cancel(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not (app_can('port.promise') or app_can('coll.pay')) then raise exception 'غير مسموح'; end if;
  update pay_promises set status = 'cancelled', resolved_at = now() where id = p_id and tenant_id = app_tenant() and status = 'pending' and app_scope(branch_id);
end $$;

-- 5) صفوف المحفظة (حالة العقد في تاريخ معين)
create or replace function _port_rows(p_t uuid, p_asof date default null)
returns table (contract_id uuid, branch_id uuid, customer_id uuid, seller uuid, assigned uuid, product_id uuid, grade text, origin text,
  start_date date, financed numeric, balance numeric, overdue numeric, days_late int, bucket text, fpd boolean)
language sql stable security definer set search_path = public as $$
  with a as (select coalesce(p_asof, (now() at time zone 'Africa/Cairo')::date) d),
  c as (
    select c.* from contracts c, a where c.tenant_id = p_t and (c.created_at at time zone 'Africa/Cairo')::date <= a.d
      and (c.status in ('active','legal') or (p_asof is not null and c.status = 'closed' and (c.closed_at at time zone 'Africa/Cairo')::date > a.d))),
  i as (
    select i.contract_id, i.seq, i.amount,
      i.paid - coalesce((select sum(pa.amount) from payment_allocations pa, a where pa.installment_id = i.id and p_asof is not null and (pa.paid_at at time zone 'Africa/Cairo')::date > a.d), 0) as paid,
      case when p_asof is not null and i.original_due_date is not null and (i.deferred_at at time zone 'Africa/Cairo')::date > p_asof then i.original_due_date else i.due_date end as due
    from installments i join c on c.id = i.contract_id),
  g as (
    select i.contract_id, sum(greatest(i.amount - i.paid, 0)) bal,
      sum(greatest(i.amount - i.paid, 0)) filter (where i.due < (select d from a)) ovd,
      min(i.due) filter (where i.paid < i.amount - 0.01 and i.due < (select d from a)) oldest,
      bool_or(i.seq = 1 and i.paid < i.amount - 0.01 and i.due < (select d from a)) fpd
    from i group by 1)
  select c.id, c.branch_id, c.customer_id, c.created_by, cu.assigned_to, c.product_id, c.risk_grade, c.origin, c.start_date,
    c.price - c.down_payment, coalesce(g.bal,0), coalesce(g.ovd,0), coalesce((select d from a) - g.oldest, 0),
    case when g.oldest is null then 'b0' when (select d from a) - g.oldest <= 7 then 'b1' when (select d from a) - g.oldest <= 30 then 'b2'
         when (select d from a) - g.oldest <= 60 then 'b3' when (select d from a) - g.oldest <= 90 then 'b4' else 'b5' end,
    coalesce(g.fpd, false)
  from c left join g on g.contract_id = c.id left join customers cu on cu.id = c.customer_id
  where coalesce(g.bal,0) > 0.01
$$;
revoke all on function _port_rows(uuid, date) from public, anon, authenticated;

-- لقطات شهرية (لمعدل الانتقال)
create table if not exists port_snap (
  tenant_id uuid not null, month date not null, contract_id uuid not null, branch_id uuid, origin text, bucket text, balance numeric, days_late int,
  taken_at timestamptz default now(), estimated boolean default false, primary key (tenant_id, month, contract_id));
alter table port_snap enable row level security;  -- مفيش policy: القراءة من خلال الدوال بس

create or replace function port_snap_take(p_asof date default null, p_est boolean default false) returns int language plpgsql security definer set search_path = public as $$
declare t uuid; n int := 0; k int; m date := date_trunc('month', coalesce(p_asof, (now() at time zone 'Africa/Cairo')::date))::date;
begin
  for t in select id from tenants loop
    delete from port_snap where tenant_id = t and month = m;
    insert into port_snap (tenant_id, month, contract_id, branch_id, origin, bucket, balance, days_late, estimated)
    select t, m, r.contract_id, r.branch_id, r.origin, r.bucket, r.balance, r.days_late, p_est from _port_rows(t, p_asof) r;
    get diagnostics k = row_count; n := n + k;
  end loop;
  return n;
end $$;
revoke all on function port_snap_take(date, boolean) from public, anon, authenticated;

-- 6) تقارير المحفظة
create or replace function _port_guard() returns uuid language plpgsql stable security definer set search_path = public as $$
begin if not app_can('port.view') then raise exception 'قسم المحفظة والمخاطر غير مسموح لك'; end if; return app_tenant(); end $$;

create or replace function port_overview(p_origin text default 'all', p_dim text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t uuid := _port_guard(); res jsonb;
begin
  with r as (select * from _port_rows(t) x where app_scope(x.branch_id) and (p_origin = 'all' or x.origin = p_origin)),
  k as (select r.*, case p_dim
      when 'branch' then coalesce((select name from branches b where b.id = r.branch_id), 'بدون فرع')
      when 'seller' then coalesce((select full_name from profiles p where p.id = r.seller), 'غير محدد')
      when 'assigned' then coalesce((select full_name from profiles p where p.id = r.assigned), 'غير محدد')
      when 'product' then coalesce((select coalesce(nullif(pr.subcategory,''), pr.category) from products pr where pr.id = r.product_id), 'غير محدد')
      when 'grade' then coalesce(r.grade, 'بدون درجة')
      when 'origin' then case r.origin when 'legacy' then 'مستورد / قديم' else 'جديد' end
      else 'الكل' end grp from r)
  select jsonb_build_object(
    'total', (select jsonb_build_object('n', count(*), 'balance', coalesce(sum(balance),0), 'overdue', coalesce(sum(overdue),0),
        'par30', coalesce(sum(balance) filter (where days_late > 30),0), 'par90', coalesce(sum(balance) filter (where days_late > 90),0),
        'fpd', count(*) filter (where fpd and origin = 'new'), 'n_new', count(*) filter (where origin = 'new')) from r),
    'buckets', (select coalesce(jsonb_agg(jsonb_build_object('b', b, 'n', n, 'balance', bal) order by b), '[]') from
        (select bucket b, count(*) n, sum(balance) bal from r group by 1) q),
    'groups', case when p_dim is null then '[]'::jsonb else (select coalesce(jsonb_agg(q order by q.balance desc), '[]') from
        (select k.grp as key, count(*) n, sum(k.balance) balance, sum(k.overdue) overdue,
           coalesce(sum(k.balance) filter (where k.days_late > 30),0) par30, coalesce(sum(k.balance) filter (where k.days_late > 90),0) par90,
           (select jsonb_object_agg(w.bucket, w.s) from (select k2.bucket, sum(k2.balance) s from k k2 where k2.grp = k.grp group by 1) w) b
         from k group by k.grp) q) end)
  into res;
  return res;
end $$;

create or replace function port_roll() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t uuid := _port_guard(); pm date; est boolean; res jsonb;
begin
  select max(month) into pm from port_snap where tenant_id = t and month < date_trunc('month', (now() at time zone 'Africa/Cairo')::date)::date;
  if pm is null then return jsonb_build_object('from_month', null); end if;
  select bool_or(estimated) into est from port_snap where tenant_id = t and month = pm;
  with p as (select * from port_snap s where s.tenant_id = t and s.month = pm and app_scope(s.branch_id)),
  cur as (select * from _port_rows(t)),
  j as (select p.bucket fb, coalesce(cur.bucket, case when c.status = 'closed' then 'closed' when c.status = 'legal' then 'legal' else 'closed' end) tb, p.balance
        from p left join cur on cur.contract_id = p.contract_id left join contracts c on c.id = p.contract_id)
  select jsonb_build_object('from_month', pm, 'estimated', coalesce(est,false),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('from', fb, 'to', tb, 'n', n, 'balance', bal)) from (select fb, tb, count(*) n, sum(balance) bal from j group by 1,2) q), '[]'))
  into res;
  return res;
end $$;

create or replace function port_vintage(p_origin text default 'new') returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t uuid := _port_guard(); res jsonb;
begin
  with c as (select c.* from contracts c where c.tenant_id = t and app_scope(c.branch_id) and c.status in ('active','legal','closed')
               and (p_origin = 'all' or c.origin = p_origin)),
  r as (select * from _port_rows(t))
  select coalesce(jsonb_agg(q order by q.m desc), '[]') into res from (
    select to_char(c.start_date, 'YYYY-MM') m, count(*) n, sum(c.price - c.down_payment) financed,
      count(*) filter (where c.status = 'closed') closed,
      coalesce(sum(r.balance),0) balance,
      count(*) filter (where r.days_late > 30) late30, count(*) filter (where r.days_late > 90) late90,
      coalesce(sum(r.balance) filter (where r.days_late > 30),0) par30,
      count(*) filter (where r.fpd) fpd,
      count(*) filter (where c.status = 'legal') legal
    from c left join r on r.contract_id = c.id group by 1) q;
  return res;
end $$;

create or replace function port_alerts() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t uuid := _port_guard(); res jsonb;
begin
  with ac as (select c.* from contracts c where c.tenant_id = t and c.status in ('active','legal') and app_scope(c.branch_id)),
  gs as (select ac.id cid, ac.code, g.v->>'name' gname, coalesce(nullif(g.v->>'national_id',''), nullif(regexp_replace(coalesce(g.v->>'phone',''),'\D','','g'),'')) gk
         from ac, lateral (values (ac.guarantor), (ac.guarantor2)) g(v) where g.v is not null and coalesce(g.v->>'name','') <> ''),
  dg as (select gk, min(gname) gname, count(distinct cid) n, string_agg(distinct coalesce(code,'—'), '، ') codes from gs where gk is not null group by gk having count(distinct cid) > 2),
  r as (select * from _port_rows(t)),
  gl as (select distinct on (gs.cid) gs.cid, gs.code, gs.gname, cu.full_name late_name, r.days_late
         from gs join customers cu on cu.tenant_id = t and cu.national_id = gs.gk join r on r.customer_id = cu.id and r.days_late > 30
         order by gs.cid, r.days_late desc),
  fp as (select r.contract_id, c.code, cu.full_name, r.days_late, b.name br from r join contracts c on c.id = r.contract_id join customers cu on cu.id = c.customer_id
         left join branches b on b.id = c.branch_id where r.fpd and r.origin = 'new' and app_scope(r.branch_id)),
  ph as (select regexp_replace(cu.phone,'\D','','g') p, count(distinct cu.id) n, string_agg(distinct cu.full_name, '، ') names
         from customers cu where cu.tenant_id = t and app_scope(cu.branch_id) and length(regexp_replace(coalesce(cu.phone,''),'\D','','g')) >= 10
           and exists (select 1 from contracts c where c.customer_id = cu.id and c.status in ('active','legal'))
         group by 1 having count(distinct cu.id) > 1)
  select jsonb_build_object(
    'dup_guarantor', coalesce((select jsonb_agg(dg order by n desc) from (select * from dg limit 100) dg), '[]'),
    'guarantor_late', coalesce((select jsonb_agg(gl) from (select * from gl limit 100) gl), '[]'),
    'fpd', coalesce((select jsonb_agg(fp order by days_late desc) from (select * from fp limit 100) fp), '[]'),
    'shared_phone', coalesce((select jsonb_agg(ph order by n desc) from (select * from ph limit 100) ph), '[]'))
  into res;
  return res;
end $$;

create or replace function port_exceptions(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t uuid := _port_guard(); res jsonb;
begin
  with ex as (select a.row_id::uuid cid, a.action, a.new_data, a.at, (select full_name from profiles p where p.id = a.user_id) who
              from audit_log a where a.tenant_id = t and a.action in ('DOWN_EXCEPTION','GRADE_EXCEPTION') and a.table_name = 'contracts'),
  exr as (select ex.*, c.code, cu.full_name, c.branch_id from ex join contracts c on c.id = ex.cid join customers cu on cu.id = c.customer_id
          where app_scope(c.branch_id) and (ex.at at time zone 'Africa/Cairo')::date between p_from and p_to),
  cond as (select i.customer_name, coalesce(i.credit_reasons,'') || case when coalesce(i.credit_note,'') <> '' then ' — ' || i.credit_note else '' end terms,
             i.decided_at, (select full_name from profiles p where p.id = i.decided_by) who
           from investigations i where i.tenant_id = t and app_scope(i.branch_id) and i.credit_decision = 'approve' and i.credit_recommendation = 'conditional'
             and (i.decided_at at time zone 'Africa/Cairo')::date between p_from and p_to),
  r as (select * from _port_rows(t) where origin = 'new'),
  exall as (select distinct cid from ex),
  perf as (select (c.id in (select cid from exall)) is_ex, count(*) n, count(*) filter (where r.days_late > 30) late
           from contracts c left join r on r.contract_id = c.id where c.tenant_id = t and c.origin = 'new' and c.status in ('active','legal','closed') and app_scope(c.branch_id)
           group by 1)
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('kind', action, 'code', code, 'name', full_name, 'data', new_data, 'at', at, 'who', who) order by at desc) from exr), '[]'),
    'conditional', coalesce((select jsonb_agg(cond order by decided_at desc) from cond), '[]'),
    'deferrals', (select count(*) from installments i where i.tenant_id = t and app_scope(i.branch_id) and (i.deferred_at at time zone 'Africa/Cairo')::date between p_from and p_to),
    'broken_promises', (select count(*) from pay_promises pp where pp.tenant_id = t and app_scope(pp.branch_id) and pp.status = 'broken' and pp.promised_date between p_from and p_to),
    'perf', coalesce((select jsonb_object_agg(case when coalesce(is_ex,false) then 'ex' else 'normal' end, jsonb_build_object('n', n, 'late', late)) from perf), '{}'))
  into res;
  return res;
end $$;

create or replace function port_promises(p_status text default 'pending') returns jsonb language plpgsql security definer set search_path = public as $$
declare t uuid := app_tenant(); res jsonb;
begin
  if not (app_can('port.view') or app_can('port.promise') or app_can('coll.pay')) then raise exception 'غير مسموح'; end if;
  perform promise_eval(t);
  select coalesce(jsonb_agg(q order by q.promised_date, q.created_at), '[]') into res from (
    select pp.id, pp.contract_id, c.code, cu.full_name, cu.phone, pp.promised_date, pp.amount, pp.note, pp.status, pp.paid_found, pp.escalated, pp.created_at,
      (select full_name from profiles p where p.id = pp.created_by) who,
      (select count(*) from pay_promises x where x.contract_id = pp.contract_id and x.status = 'broken') broken_n,
      (select d.days_late from v_delinquency d where d.contract_id = pp.contract_id) days_late
    from pay_promises pp join contracts c on c.id = pp.contract_id join customers cu on cu.id = c.customer_id
    where pp.tenant_id = t and app_scope(pp.branch_id)
      and (p_status = 'all' or pp.status = p_status or (p_status = 'pending' and pp.status = 'pending'))
      and (p_status <> 'all' or pp.created_at > now() - interval '90 days')
    limit 300) q;
  return res;
end $$;

create or replace function port_find_contract(q text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x), '[]') from (
    select c.id, c.code, cu.full_name, c.installment, (select d.days_late from v_delinquency d where d.contract_id = c.id) days_late
    from contracts c join customers cu on cu.id = c.customer_id
    where c.tenant_id = app_tenant() and app_scope(c.branch_id) and c.status in ('active','legal') and length(btrim(q)) >= 2
      and (app_can('port.promise') or app_can('coll.pay') or app_can('port.view'))
      and (c.code ilike '%' || btrim(q) || '%' or cu.full_name ilike '%' || btrim(q) || '%' or cu.phone like '%' || btrim(q) || '%')
    order by c.code limit 12) x
$$;

-- 7) صلاحيات جديدة
create or replace function perm_catalog() returns text[] language sql immutable as $$
  select array['all_branches','dash.view','pii.full','data.export',
    'cust.view','cust.edit','cust.import','cust.market',
    'con.view','con.create','con.edit','con.edit_all','con.edit_inst','con.edit_months','con.edit_date','con.edit_guar','con.edit_zone','con.manual','con.send_credit','con.credit','con.final','con.notes','con.receipts','con.import',
    'coll.view','coll.pay','coll.defer','coll.cancel','coll.refer',
    'inv.view','inv.create','inv.assign','inv.visit','inv.credit','inv.cancel','inv.ai_credit','inv.ai_visit','inv.edit',
    'legal.view','legal.work','legal.status','legal.reassign',
    'leads.view','leads.edit','leads.assign',
    'tgt.view','tgt.edit','task.view','task.assign','fin.view','fin.edit','ai.view','ai.dec','ai.chat','ai.me','ai.perf','ai.ops','ai.train','camp.manage','camp.follow','kb.manage','integ.manage',
    'hr.self','hr.view','hr.manage','hr.payroll','cash.view','cash.entry','cash.close',
    'port.view','port.promise','risk.manage']
$$;

-- 8) جدولة: تقييم الوعود + لقطة الشهر يوميًا
select cron.unschedule(jobname) from cron.job where jobname in ('port-daily');
select cron.schedule('port-daily', '50 21 * * *', $$select public.promise_eval(); select public.port_snap_take();$$);
