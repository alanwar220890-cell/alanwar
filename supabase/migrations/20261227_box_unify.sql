-- خزنة التقسيط في اتجاه واحد: التحصيل والغرامات والمقدمات بيدخلوا الوردية لوحدهم، وقفل الوردية بيقفل يوم التقرير
create or replace function public._box_cutoff() returns timestamptz language sql immutable as $$ select '2026-12-27 19:55:00+02'::timestamptz $$;

-- فتح وردية من النظام (من غير ما يضيف اللي سجّل كمسؤول عن الوردية)
create or replace function public._box_open_sys(p_branch uuid, p_pool text) returns uuid language plpgsql security definer set search_path=public as $$
declare pl text := _box_pool(p_branch, p_pool); sid uuid; t uuid;
begin
  select id into sid from box_shifts where branch_id = p_branch and pool = pl and status = 'open';
  if sid is not null then return sid; end if;
  select tenant_id into t from branches where id = p_branch;
  insert into box_shifts (tenant_id, branch_id, pool, opened_by, members, opening)
  values (t, p_branch, pl, '00000000-0000-0000-0000-000000000000', '{}', _box_last(p_branch, pl))
  on conflict do nothing returning id into sid;
  if sid is null then select id into sid from box_shifts where branch_id = p_branch and pool = pl and status = 'open'; end if;
  return sid;
end $$;

-- التحصيل: أي قسط/غرامة بتتسجل أو تتعدل أو تتلغي → الفرق بيدخل الوردية المفتوحة
create or replace function public._box_auto_pay() returns trigger language plpgsql security definer set search_path=public as $$
declare r payments; wc numeric; wf numeric; ec numeric; ef numeric; pl text; sid uuid; mt text; cd text; who uuid;
begin
  if coalesce(current_setting('app.purge', true), '') = 'on' then return null; end if;
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if r.recorded_at < _box_cutoff() then return null; end if;
  if not coalesce((select sys_inst from branches where id = r.branch_id), true) then return null; end if;
  wc := case when tg_op = 'DELETE' then 0 else coalesce(new.amount, 0) end;
  wf := case when tg_op = 'DELETE' then 0 else coalesce(new.fine, 0) end;
  select coalesce(sum(amount) filter (where kind = 'coll'), 0), coalesce(sum(amount) filter (where kind = 'fine'), 0) into ec, ef
    from box_moves where ref_id = r.id and kind in ('coll','fine') and not voided;
  if wc = ec and wf = ef then return null; end if;
  pl := _box_pool(r.branch_id, 'inst'); sid := _box_open_sys(r.branch_id, pl);
  mt := case when r.method::text = 'vodafone_cash' then 'vodafone' else 'cash' end;
  select code into cd from contracts where id = r.contract_id;
  who := coalesce(auth.uid(), r.collected_by);
  if wc <> ec then
    insert into box_moves (tenant_id, branch_id, pool, shift_id, kind, method, amount, ref_id, note, by_user)
    values (r.tenant_id, r.branch_id, pl, sid, 'coll', mt, wc - ec, r.id, case when wc < ec then 'إلغاء/تعديل تحصيل' else 'تحصيل قسط' end || coalesce(' — عقد ' || cd, '') || coalesce(' — ' || r.collector_name, ''), who);
  end if;
  if wf <> ef then
    insert into box_moves (tenant_id, branch_id, pool, shift_id, kind, method, amount, ref_id, note, by_user)
    values (r.tenant_id, r.branch_id, pl, sid, 'fine', mt, wf - ef, r.id, case when wf < ef then 'إلغاء/تعديل غرامة' else 'غرامة تأخير' end || coalesce(' — عقد ' || cd, ''), who);
  end if;
  return null;
end $$;
drop trigger if exists z_box_auto_pay on public.payments;
create trigger z_box_auto_pay after insert or update of amount, fine, method or delete on public.payments for each row execute function _box_auto_pay();

-- المقدم: عقد بيعة جديد (مش مسودة ولا مرفوض) → مقدمه بيدخل الوردية، ولو اتعدل أو اتلغى بيتعدل بالفرق
create or replace function public._box_auto_down() returns trigger language plpgsql security definer set search_path=public as $$
declare c contracts; w numeric; e numeric; pl text; sid uuid;
begin
  if coalesce(current_setting('app.purge', true), '') = 'on' then return null; end if;
  if tg_op = 'DELETE' then c := old; else c := new; end if;
  if c.created_at < _box_cutoff() then return null; end if;
  if not coalesce((select sys_inst from branches where id = c.branch_id), true) then return null; end if;
  w := case when tg_op <> 'DELETE' and new.origin = 'new' and new.status::text not in ('draft','rejected') then coalesce(new.down_payment, 0) else 0 end;
  select coalesce(sum(amount), 0) into e from box_moves where ref_id = c.id and kind = 'down' and not voided;
  if w = e then return null; end if;
  pl := _box_pool(c.branch_id, 'inst'); sid := _box_open_sys(c.branch_id, pl);
  insert into box_moves (tenant_id, branch_id, pool, shift_id, kind, method, amount, ref_id, note, by_user)
  values (c.tenant_id, c.branch_id, pl, sid, 'down', 'cash', w - e, c.id, case when w < e then 'إلغاء/تعديل مقدم' else 'مقدم بيعة تقسيط' end || coalesce(' — عقد ' || c.code, ''), auth.uid());
  return null;
end $$;
drop trigger if exists z_box_auto_down on public.contracts;
create trigger z_box_auto_down after insert or update of status, down_payment, origin or delete on public.contracts for each row execute function _box_auto_down();

-- قفل الوردية (بالعد) = قفل يوم التقرير بنفس المبلغ
create or replace function public._box_close_day() returns trigger language plpgsql security definer set search_path=public as $$
declare dy date := (coalesce(new.closed_at, now()) at time zone 'Africa/Cairo')::date; ci numeric; si numeric; oi numeric; eo numeric; ho numeric;
begin
  if new.pool not in ('inst','main') then return null; end if;
  if old.status = 'closed' and new.status = 'closed' then
    if old.counted is distinct from new.counted then
      update cash_closings set counted = new.counted, diff = new.counted - expected where branch_id = new.branch_id and day = dy;
    end if;
    return null;
  end if;
  if not (old.status in ('open','auto') and new.status = 'closed') then return null; end if;
  select coalesce(sum(amount) filter (where kind in ('coll','fine')), 0), coalesce(sum(amount) filter (where kind in ('down','sale','credit_pay','sale_refund')), 0),
         coalesce(sum(amount) filter (where kind in ('other_in','deposit','inst_handover')), 0), coalesce(-sum(amount) filter (where kind in ('expense','supplier','advance')), 0), coalesce(-sum(amount) filter (where kind = 'withdraw'), 0)
    into ci, si, oi, eo, ho from box_moves where shift_id = new.id and not voided and method = 'cash';
  insert into cash_closings (tenant_id, branch_id, day, opening, coll_in, sales_in, other_in, expense_out, handover_out, expected, counted, diff, note, closed_by, closed_at)
  values (new.tenant_id, new.branch_id, dy, new.opening, ci, si, oi, eo, ho, new.expected, new.counted, new.diff, coalesce(new.note, 'قفل الوردية'), coalesce(new.closed_by, auth.uid(), '00000000-0000-0000-0000-000000000000'), coalesce(new.closed_at, now()))
  on conflict (branch_id, day) do update set coll_in = cash_closings.coll_in + excluded.coll_in, sales_in = cash_closings.sales_in + excluded.sales_in, other_in = cash_closings.other_in + excluded.other_in,
    expense_out = cash_closings.expense_out + excluded.expense_out, handover_out = cash_closings.handover_out + excluded.handover_out,
    expected = excluded.expected, counted = excluded.counted, diff = excluded.diff, note = excluded.note, closed_by = excluded.closed_by, closed_at = excluded.closed_at;
  return null;
end $$;
drop trigger if exists z_box_close_day on public.box_shifts;
create trigger z_box_close_day after update of status, counted on public.box_shifts for each row execute function _box_close_day();

-- المصروف بتاريخ قديم مسموح لصاحب صلاحية «تعديل التقرير في أيام فاتت» حتى لو اليوم اتقفل (بيكمّل الفرق اللي ظهر في العد)
CREATE OR REPLACE FUNCTION public.cash_entries_guard()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare td date := (now() at time zone 'Africa/Cairo')::date; pa boolean := app_role() = 'system_admin' or app_can('cash.past');
begin
  if not pa and exists (select 1 from cash_closings c where c.branch_id = new.branch_id and c.day = new.day) then
    raise exception 'خزنة يوم % اتقفلت', new.day;
  end if;
  if tg_op = 'UPDATE' and not pa and old.day <> new.day and exists (select 1 from cash_closings c where c.branch_id = old.branch_id and c.day = old.day) then
    raise exception 'خزنة يوم % اتقفلت', old.day;
  end if;
  if new.day > td then raise exception 'مينفعش تسجل حركة بتاريخ لسه مجاش'; end if;
  if auth.uid() is not null and (new.day < td or (tg_op = 'UPDATE' and old.day < td)) and not pa then
    raise exception 'التسجيل أو التعديل في أيام فاتت محتاج صلاحية «تعديل التقرير في أيام فاتت»';
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.cash_report(p_branch uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- المبيعات: عقود التقسيط الجديدة بتاريخ فتحها (مقدمها بيدخل الخزنة) + حركات الخزنة: خصم تجاري، مصروف، دفع لمورد، سلفة، توريد
declare v_fine numeric; v_cash numeric; a cash_closings; bal numeric := 0; d date; days jsonb := '[]'; r jsonb; v_in numeric; v_out numeric; cl cash_closings;
  v_coll numeric; v_ms date := date_trunc('month', p_to)::date; k jsonb; v_t uuid := app_tenant(); bx jsonb; cs record;
  v_pl text := _box_pool(p_branch, 'inst'); v_rk text[];
begin
  if not (app_can_any(array['cash.view','cash.close','fin.view']) and app_scope(p_branch)) then raise exception 'التقرير غير مسموح لك'; end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'الفترة غير صحيحة'; end if;
  -- حركات الخزنة اللي بتدخل التقرير: خزنة التقسيط بس (أو الخزنة المشتركة ومعاها مبيعات الكاشير)
  v_rk := array['other_in','expense','supplier','advance','withdraw','deposit'] || case when v_pl = 'main' then array['sale','credit_pay','sale_refund'] else '{}'::text[] end;
  select * into a from cash_closings where branch_id = p_branch and day < p_from order by day desc limit 1;
  bal := coalesce(a.counted, 0);
  if a.day is not null and a.day < p_from - 1 then
    select bal + coalesce((select sum(case when kind in ('sale','income') then amount else -amount end) from cash_entries where branch_id = p_branch and not voided and day > a.day and day < p_from), 0)
               + coalesce((select sum(amount + fine) from payments where branch_id = p_branch and method = 'field' and (paid_at at time zone 'Africa/Cairo')::date > a.day and (paid_at at time zone 'Africa/Cairo')::date < p_from), 0)
               + coalesce((select sum(amount) from box_moves where branch_id = p_branch and pool = v_pl and not voided and method = 'cash' and kind = any(v_rk) and (at at time zone 'Africa/Cairo')::date > a.day and (at at time zone 'Africa/Cairo')::date < p_from), 0)
               + coalesce((select sum(c.down_payment) from contracts c where c.branch_id = p_branch and c.origin = 'new' and c.status not in ('draft','rejected') and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) > a.day and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) < p_from), 0) into bal;
  elsif a.day is null then
    select coalesce((select sum(case when kind in ('sale','income') then amount else -amount end) from cash_entries where branch_id = p_branch and not voided and day < p_from), 0)
         + coalesce((select sum(amount + fine) from payments where branch_id = p_branch and method = 'field' and (paid_at at time zone 'Africa/Cairo')::date < p_from), 0)
         + coalesce((select sum(amount) from box_moves where branch_id = p_branch and pool = v_pl and not voided and method = 'cash' and kind = any(v_rk) and (at at time zone 'Africa/Cairo')::date < p_from), 0)
         + coalesce((select sum(c.down_payment) from contracts c where c.branch_id = p_branch and c.origin = 'new' and c.status not in ('draft','rejected') and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) < p_from), 0) into bal;
  end if;
  d := p_from;
  while d <= p_to loop
    select coalesce(sum(amount), 0), coalesce(sum(fine), 0), coalesce(sum(amount + fine) filter (where method = 'field'), 0) into v_coll, v_fine, v_cash from payments where branch_id = p_branch and (paid_at at time zone 'Africa/Cairo')::date = d;
    select jsonb_build_object(
      'sales', coalesce(jsonb_agg(jsonb_build_object('id', id, 'code', customer_code, 'product', coalesce(product, description), 'type', cust_type, 'down', coalesce(down_payment, case when installment is null then amount end), 'inst', installment, 'months', months, 'total', sale_total, 'profit', profit, 'cash', installment is null) order by created_at) filter (where kind = 'sale'), '[]'),
      'sales_in', coalesce(sum(amount) filter (where kind = 'sale'), 0),
      'sales_total', coalesce(sum(sale_total) filter (where kind = 'sale'), 0),
      'profit', coalesce(sum(profit) filter (where kind = 'sale'), 0),
      'fines', coalesce(sum(amount) filter (where kind = 'income' and category = 'غرامات'), 0),
      'other_in', coalesce(sum(amount) filter (where kind = 'income' and coalesce(category, '') <> 'غرامات'), 0),
      'exp_goods', coalesce(jsonb_agg(jsonb_build_object('id', id, 'amount', amount, 'desc', description) order by created_at) filter (where kind = 'expense' and category = 'بضاعة'), '[]'),
      'exp_other', coalesce(jsonb_agg(jsonb_build_object('id', id, 'amount', amount, 'desc', description, 'cat', category) order by created_at) filter (where kind = 'expense' and coalesce(category, '') <> 'بضاعة'), '[]'),
      'goods_out', coalesce(sum(amount) filter (where kind = 'expense' and category = 'بضاعة'), 0),
      'other_out', coalesce(sum(amount) filter (where kind = 'expense' and coalesce(category, '') <> 'بضاعة'), 0),
      'handover', coalesce(sum(amount) filter (where kind = 'handover'), 0))
    into r from cash_entries where branch_id = p_branch and day = d and not voided;
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'name', cu.full_name, 'product', coalesce(c.product_name, (select pr.name from products pr where pr.id = c.product_id)),
        'type', case when exists (select 1 from contracts o where o.customer_id = c.customer_id and o.id <> c.id and o.created_at < c.created_at and o.status in ('active','legal')) or cu.cust_status = 'current' then 'current'
                     when exists (select 1 from contracts o where o.customer_id = c.customer_id and o.id <> c.id and o.created_at < c.created_at) or cu.cust_status = 'finished' then 'ended' else 'new' end,
        'down', coalesce(c.down_payment, 0), 'inst', c.installment, 'months', c.months, 'total', coalesce(c.installment, 0) * coalesce(c.months, 0) + coalesce(c.down_payment, 0), 'profit', null, 'cash', false, 'contract', true) order by c.start_date, c.created_at), '[]') as l,
           coalesce(sum(c.down_payment), 0) as dn, coalesce(sum(coalesce(c.installment, 0) * coalesce(c.months, 0) + coalesce(c.down_payment, 0)), 0) as tot
      into cs from contracts c join customers cu on cu.id = c.customer_id
     where c.branch_id = p_branch and c.origin = 'new' and c.status not in ('draft','rejected') and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) = d;
    r := r || jsonb_build_object('sales', cs.l || (r->'sales'), 'sales_in', (r->>'sales_in')::numeric + cs.dn, 'sales_total', (r->>'sales_total')::numeric + cs.tot);
    select jsonb_build_object(
      'down_in', coalesce(sum(m.amount) filter (where m.kind = 'other_in' and m.category = 'مقدم بيع تقسيط'), 0),
      'disc_in', coalesce(sum(m.amount) filter (where m.kind = 'other_in' and m.category = 'خصم تجاري'), 0),
      'bx_other_in', coalesce(sum(m.amount) filter (where (m.kind = 'other_in' and coalesce(m.category,'') not in ('مقدم بيع تقسيط','خصم تجاري')) or m.kind = 'deposit'), 0),
      'pos_in', coalesce(sum(m.amount) filter (where m.kind in ('sale','credit_pay','sale_refund')), 0),
      'downs', coalesce(jsonb_agg(jsonb_build_object('amount', m.amount, 'desc', coalesce(m.note,'')) order by m.at) filter (where m.kind = 'other_in' and m.category = 'مقدم بيع تقسيط'), '[]'),
      'discs', coalesce(jsonb_agg(jsonb_build_object('amount', m.amount, 'desc', coalesce(m.note,'')) order by m.at) filter (where m.kind = 'other_in' and m.category = 'خصم تجاري'), '[]'),
      'bx_goods', coalesce(jsonb_agg(jsonb_build_object('amount', -m.amount, 'desc', 'دفع لمورد' || coalesce(' ' || (select s.name from suppliers s where s.id = m.supplier_id), '') || coalesce(' — ' || m.note, '')) order by m.at) filter (where m.kind = 'supplier'), '[]')
        || coalesce(jsonb_agg(jsonb_build_object('amount', -m.amount, 'desc', coalesce(m.note, 'منصرف بضاعة')) order by m.at) filter (where m.kind = 'expense' and m.category = 'بضاعة'), '[]'),
      'bx_other', coalesce(jsonb_agg(jsonb_build_object('amount', -m.amount, 'desc', case when m.kind = 'advance' then 'سلفة ' || coalesce((select p.full_name from profiles p where p.id = m.party_user), '') else coalesce(m.category, 'مصروف') end || coalesce(' — ' || m.note, ''), 'cat', case when m.kind = 'advance' then 'سلفة' else m.category end) order by m.at) filter (where m.kind in ('expense','advance') and not (m.kind = 'expense' and coalesce(m.category,'') = 'بضاعة')), '[]'),
      'bx_goods_out', coalesce(-sum(m.amount) filter (where m.kind = 'supplier' or (m.kind = 'expense' and m.category = 'بضاعة')), 0),
      'bx_other_out', coalesce(-sum(m.amount) filter (where m.kind in ('expense','advance') and not (m.kind = 'expense' and coalesce(m.category,'') = 'بضاعة')), 0),
      'bx_handover', coalesce(-sum(m.amount) filter (where m.kind = 'withdraw'), 0),
      'bx_cash_in', coalesce(sum(m.amount) filter (where m.method = 'cash' and m.amount > 0), 0),
      'bx_cash_out', coalesce(-sum(m.amount) filter (where m.method = 'cash' and m.amount < 0), 0))
    into bx from box_moves m where m.branch_id = p_branch and m.pool = v_pl and not m.voided and m.kind = any(v_rk) and (m.at at time zone 'Africa/Cairo')::date = d;
    r := r || jsonb_build_object(
      'down_in', bx->'down_in', 'disc_in', bx->'disc_in', 'downs', bx->'downs', 'discs', bx->'discs',
      'other_in', (r->>'other_in')::numeric + (bx->>'bx_other_in')::numeric,
      'exp_goods', (r->'exp_goods') || (bx->'bx_goods'), 'exp_other', (r->'exp_other') || (bx->'bx_other'),
      'goods_out', (r->>'goods_out')::numeric + (bx->>'bx_goods_out')::numeric,
      'other_out', (r->>'other_out')::numeric + (bx->>'bx_other_out')::numeric,
      'handover', (r->>'handover')::numeric + (bx->>'bx_handover')::numeric);
    if (bx->>'pos_in')::numeric <> 0 then
      r := r || jsonb_build_object('sales', (r->'sales') || jsonb_build_array(jsonb_build_object('product', 'مبيعات الكاشير (كاش)', 'down', (bx->>'pos_in')::numeric, 'total', (bx->>'pos_in')::numeric, 'cash', true, 'pos', true)));
    end if;
    v_in := (r->>'sales_in')::numeric + v_cash + (r->>'fines')::numeric + (r->>'other_in')::numeric - (bx->>'bx_other_in')::numeric;
    v_out := (r->>'goods_out')::numeric + (r->>'other_out')::numeric + (r->>'handover')::numeric - (bx->>'bx_goods_out')::numeric - (bx->>'bx_other_out')::numeric - (bx->>'bx_handover')::numeric;
    v_in := v_in + (bx->>'bx_cash_in')::numeric; v_out := v_out + (bx->>'bx_cash_out')::numeric;
    r := r || jsonb_build_object('fines', (r->>'fines')::numeric + v_fine, 'coll_noncash', v_coll + v_fine - v_cash);
    select * into cl from cash_closings where branch_id = p_branch and day = d;
    r := r || jsonb_build_object('day', d, 'opening', bal, 'coll', v_coll, 'in', v_in, 'out', v_out, 'closing', bal + v_in - v_out, 'counted', cl.counted);
    bal := coalesce(cl.counted, bal + v_in - v_out);
    days := days || r;
    d := d + 1;
  end loop;
  select jsonb_build_object(
    'sales_total', coalesce((select sum(sale_total) from cash_entries where branch_id = p_branch and not voided and kind = 'sale' and day between v_ms and p_to), 0)
            + coalesce((select sum(coalesce(c.installment,0) * coalesce(c.months,0) + coalesce(c.down_payment,0)) from contracts c where c.branch_id = p_branch and c.origin = 'new' and c.status not in ('draft','rejected') and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) between v_ms and p_to), 0),
    'downs', coalesce((select sum(c.down_payment) from contracts c where c.branch_id = p_branch and c.origin = 'new' and c.status not in ('draft','rejected') and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) between v_ms and p_to), 0),
    'con_n', (select count(*) from contracts c where c.branch_id = p_branch and c.origin = 'new' and c.status not in ('draft','rejected') and coalesce(c.start_date, (c.created_at at time zone 'Africa/Cairo')::date) between v_ms and p_to),
    'profit', coalesce((select sum(profit) from cash_entries where branch_id = p_branch and not voided and kind = 'sale' and day between v_ms and p_to), 0),
    'fines', coalesce((select sum(amount) from cash_entries where branch_id = p_branch and not voided and kind = 'income' and category = 'غرامات' and day between v_ms and p_to), 0)
            + coalesce((select sum(fine) from payments where branch_id = p_branch and (paid_at at time zone 'Africa/Cairo')::date between v_ms and p_to), 0),
    'goods', coalesce((select sum(amount) from cash_entries where branch_id = p_branch and not voided and kind = 'expense' and category = 'بضاعة' and day between v_ms and p_to), 0)
            + coalesce((select -sum(amount) from box_moves where branch_id = p_branch and pool = v_pl and not voided and (kind = 'supplier' or (kind = 'expense' and category = 'بضاعة')) and (at at time zone 'Africa/Cairo')::date between v_ms and p_to), 0),
    'other_out', coalesce((select sum(amount) from cash_entries where branch_id = p_branch and not voided and kind = 'expense' and coalesce(category,'') <> 'بضاعة' and day between v_ms and p_to), 0)
            + coalesce((select -sum(amount) from box_moves where branch_id = p_branch and pool = v_pl and not voided and kind in ('expense','advance') and not (kind = 'expense' and coalesce(category,'') = 'بضاعة') and (at at time zone 'Africa/Cairo')::date between v_ms and p_to), 0),
    'down_in', coalesce((select sum(amount) from box_moves where branch_id = p_branch and pool = v_pl and not voided and kind = 'other_in' and category = 'مقدم بيع تقسيط' and (at at time zone 'Africa/Cairo')::date between v_ms and p_to), 0),
    'disc_in', coalesce((select sum(amount) from box_moves where branch_id = p_branch and pool = v_pl and not voided and kind = 'other_in' and category = 'خصم تجاري' and (at at time zone 'Africa/Cairo')::date between v_ms and p_to), 0),
    'coll', coalesce((select sum(amount) from payments where branch_id = p_branch and (paid_at at time zone 'Africa/Cairo')::date between v_ms and p_to), 0),
    'coll_due', coalesce((select sum(amount) from installments where branch_id = p_branch and due_date between v_ms and (v_ms + interval '1 month - 1 day')::date), 0),
    'target', (select sum(amount) from targets where tenant_id = v_t and scope = 'branch' and kind = 'inst' and branch_id = p_branch and period_start = v_ms),
    'balance', bal, 'month_start', v_ms, 'to', p_to)
  into k;
  return jsonb_build_object('days', days, 'kpi', k, 'branch', (select name from branches where id = p_branch));
end $function$
;
