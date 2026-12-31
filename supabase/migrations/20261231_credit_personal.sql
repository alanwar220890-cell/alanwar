-- ملف الائتمان الموحد: قسط وليميت على قد حالة كل عميل
-- 1) نسبة القسط من الدخل حسب شريحة الدخل + مصاريف معيشة لكل فرد في البيت (لو عدد الأسرة متسجل)
-- 2) الدخل المؤكد: شغل متأكد في الزيارة 100%، موظف من غير تأكيد 90%، أعمال حرة 75%، ولو المراجعة الذكية قالت «مبالغ فيه» ناخد متوسط الوظيفة
-- 3) 3 تقسيمات مقترحة (أقل مقدم / متوازن / أقل مدة) جوه قدرة العميل والليميت ودرجته
-- 4) الليميت النهائي × معامل الدرجة (A 100% / B 90% / C 75% / D 60%) × سكن أقل من سنة 90%
-- 5) قدرة الضامن: ضامن واحد على الأقل دخله يغطي 50% من القسط
-- البيانات الناقصة مش إجبارية: بتظهر في «محتاج البيانات دي عشان القرار يبقى 100%» ونسبة ثقة
create or replace function public.credit_policy_default() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'mode', 'advise', 'min_age', 21, 'max_age', 60, 'min_guarantors', 1,
    'housing_ok', jsonb_build_array('owned','old_rent'), 'new_rent_factor', 0.7,
    'dti_max', 40, 'late_ko_days', 60, 'max_guarantee_active', 3, 'reject_cooldown_days', 60,
    'tiers', jsonb_build_object('g1', jsonb_build_array(20000, 30000, 40000), 'g2', jsonb_build_array(30000, 45000, 60000, 80000)),
    'renew', jsonb_build_object('excellent', 2, 'good', 1.5, 'fair', 1),
    'behavior', jsonb_build_object('excellent_late', 7, 'good_late', 30, 'good_times', 2, 'fair_late', 60),
    'growth_after', 6, 'growth_pct', 20, 'freeze_late', 30, 'bad_target', 10,
    'dti_bands', jsonb_build_array(jsonb_build_object('upto', 6000, 'pct', 30), jsonb_build_object('upto', 12000, 'pct', 35), jsonb_build_object('upto', null, 'pct', 40)),
    'living_per_person', 1200,
    'income_factor', jsonb_build_object('verified', 1, 'employee', 0.9, 'business', 0.75),
    'grade_factor', jsonb_build_object('A', 1, 'B', 0.9, 'C', 0.75, 'D', 0.6),
    'res_new_factor', 0.9, 'guar_cover', 50)
$$;

create or replace function public._cr_band_pct(P jsonb, inc numeric) returns numeric language sql immutable as $$
  select coalesce((select (b->>'pct')::numeric from jsonb_array_elements(P->'dti_bands') with ordinality e(b, o)
                    where b->>'upto' is null or inc <= (b->>'upto')::numeric order by o limit 1), (P->>'dti_max')::numeric)
$$;

create or replace function public.credit_eval_row(v investigations) returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare P jsonb := credit_policy(v.tenant_id); ko text[] := '{}'; warn text[] := '{}'; cond text[] := '{}'; info text[] := '{}'; need text[] := '{}';
  bn text := nullif(btrim(coalesce(v.national_id,'')),''); g jsonb; gs jsonb[] := '{}'; gn text; i int; a int; n int; d int;
  gcount int; emp int := 0; tk text; ceil_ numeric; factor numeric := 1; hb text; gh_ok boolean := false; inc numeric; inc0 numeric; incf numeric := 1; inc_src text; obl numeric;
  maxi numeric; maxi_dti numeric; maxi_res numeric; pct numeric; hh int; liv numeric; mo int; cap numeric; used numeric := 0; prelim numeric; fin numeric; req numeric; avail numeric; sc jsonb; rec text; emp_any boolean := false;
  dpd int; cnt int; isc jsonb := coalesce(v.iscore, '{}'::jsonb); ai jsonb; gf numeric := 1; resf numeric := 1;
  gi numeric; gcap numeric; gbest numeric; g_inc_known boolean := false; inst numeric; opts jsonb := '[]'; pr numeric; md numeric; mm int; mk numeric := 1; dmin numeric; o_d numeric; o_m int; lim_fin numeric;
begin
  a := _cr_age(bn, v.birth_date);
  if a is null then warn := warn || text 'سن المشتري مش معروف (اكتب الرقم القومي أو تاريخ الميلاد)'; need := need || text 'الرقم القومي أو تاريخ ميلاد المشتري';
  elsif a < (P->>'min_age')::int or a > (P->>'max_age')::int then ko := ko || ('سن المشتري ' || a || ' سنة (المسموح ' || (P->>'min_age') || '–' || (P->>'max_age') || ')'); end if;
  if bn is not null then
    dpd := _cr_dpd(v.tenant_id, bn);
    if exists (select 1 from customers cu join contracts k on k.customer_id = cu.id where cu.tenant_id = v.tenant_id and cu.national_id = bn and k.status = 'legal') then ko := ko || text 'المشتري عليه ملف في الشؤون';
    elsif dpd > (P->>'late_ko_days')::int then ko := ko || ('المشتري متأخر عندنا ' || dpd || ' يوم');
    elsif dpd > 0 then warn := warn || ('المشتري متأخر عندنا ' || dpd || ' يوم'); end if;
    select count(*) into cnt from customers cu where cu.tenant_id = v.tenant_id and cu.national_id <> bn and _cr_nid_diff(cu.national_id, bn) between 1 and 2
      and _norm_person(cu.full_name) = _norm_person(v.customer_name);
    if cnt > 0 then ko := ko || text 'فيه عميل بنفس الاسم ورقم قومي قريب جدًا (احتمال رقم متعدّل)'; end if;
    if exists (select 1 from investigations x where x.tenant_id = v.tenant_id and x.id <> v.id and x.national_id = bn and x.credit_decision = 'reject'
               and coalesce(x.decided_at, x.created_at) > now() - make_interval(days => (P->>'reject_cooldown_days')::int)) then
      ko := ko || ('اتقدم وانرفض في آخر ' || (P->>'reject_cooldown_days') || ' يوم'); end if;
  end if;
  if nullif(btrim(coalesce(v.customer_phone,'')),'') is not null and exists (select 1 from customers cu where cu.tenant_id = v.tenant_id and cu.phone = btrim(v.customer_phone)
       and cu.national_id is distinct from bn and cu.national_id is not null) then ko := ko || text 'رقم الموبايل متسجل لعميل تاني'; end if;
  foreach g in array array[coalesce(v.guarantor1,'{}'::jsonb), coalesce(v.guarantor2,'{}'::jsonb)] loop
    if coalesce(g->>'name','') <> '' or coalesce(g->>'national_id','') <> '' then gs := gs || g; end if;
  end loop;
  gcount := coalesce(array_length(gs,1),0);
  if gcount < (P->>'min_guarantors')::int then ko := ko || text 'لازم ضامن واحد على الأقل'; end if;
  for i in 1..gcount loop
    g := gs[i]; gn := nullif(btrim(coalesce(g->>'national_id','')),'');
    a := _cr_age(gn, case when coalesce(g->>'x_bd','') ~ '^\d{4}-\d{2}-\d{2}$' then (g->>'x_bd')::date end);
    if a is not null and (a < (P->>'min_age')::int or a > (P->>'max_age')::int) then ko := ko || ('سن الضامن ' || i || ': ' || a || ' سنة'); end if;
    if gn is null then need := need || ('الرقم القومي للضامن ' || i);
    else
      if gn = bn then ko := ko || ('الضامن ' || i || ' هو نفس المشتري'); end if;
      d := _cr_dpd(v.tenant_id, gn);
      if exists (select 1 from customers cu join contracts k on k.customer_id = cu.id where cu.tenant_id = v.tenant_id and cu.national_id = gn and k.status = 'legal') then ko := ko || ('الضامن ' || i || ' عليه ملف في الشؤون');
      elsif d > (P->>'late_ko_days')::int then ko := ko || ('الضامن ' || i || ' متأخر عندنا ' || d || ' يوم'); end if;
      select count(*) into cnt from contracts k where k.tenant_id = v.tenant_id and k.status in ('active','legal') and (k.guarantor->>'national_id' = gn or k.guarantor2->>'national_id' = gn);
      if cnt >= (P->>'max_guarantee_active')::int then ko := ko || ('الضامن ' || i || ' ضامن لـ ' || cnt || ' عملاء شغالين'); end if;
      if exists (select 1 from contracts k where k.tenant_id = v.tenant_id and k.status = 'legal' and (k.guarantor->>'national_id' = gn or k.guarantor2->>'national_id' = gn)) then
        warn := warn || ('الضامن ' || i || ' ضامن لعميل في الشؤون'); end if;
    end if;
    if coalesce(g->>'job_type','') = 'employee' then emp := emp + 1; emp_any := true;
    elsif coalesce(g->>'job_type','') = '' then need := need || ('نوع شغل الضامن ' || i || ' (موظف / أعمال حرة)'); end if;
    if _cr_housing(g->>'housing') in (select jsonb_array_elements_text(P->'housing_ok')) then gh_ok := true; end if;
    gi := nullif(regexp_replace(coalesce(g->>'income',''), '[^0-9.]', '', 'g'), '')::numeric;
    if gi > 0 then g_inc_known := true; gcap := gi * _cr_band_pct(P, gi) / 100; gbest := greatest(coalesce(gbest, 0), gcap); end if;
  end loop;
  if v.occupation_type = 'employee' then emp := emp + 1; emp_any := true;
  elsif v.occupation_type is null then need := need || text 'نوع شغل المشتري (موظف / أعمال حرة)'; end if;
  hb := _cr_housing(v.housing);
  if hb is null then need := need || text 'نوع سكن المشتري';
  elsif hb not in (select jsonb_array_elements_text(P->'housing_ok')) then
    if gh_ok then factor := (P->>'new_rent_factor')::numeric; info := info || ('المشتري إيجار جديد وفيه ضامن ساكن تمليك أو قديم — الليميت ' || round(factor*100) || '% من الشريحة');
    else ko := ko || text 'المشتري إيجار جديد ومفيش ضامن ساكن تمليك أو إيجار قديم'; end if;
  end if;
  if gcount >= 1 then
    tk := case when gcount >= 2 then 'g2' else 'g1' end;
    n := jsonb_array_length(P->'tiers'->tk);
    ceil_ := (P->'tiers'->tk->>least(emp, n - 1))::numeric * factor;
  end if;

  -- 💰 الدخل اللي هنحسب عليه (مؤكد ولا مكتوب بس)
  inc0 := v.monthly_income; obl := coalesce(v.obligations_monthly, 0); mo := coalesce(v.months, 12);
  if v.obligations is null and v.iscore is null then need := need || text 'الالتزامات الشهرية التانية (اكتب 0 لو مفيش)'; end if;
  if coalesce(inc0, 0) > 0 then
    select r.result->'ai' into ai from inv_reviews r where r.investigation_id = v.id order by r.created_at desc limit 1;
    if ai->>'income_plausible' = 'مبالغ فيه' and coalesce((ai->'income_estimate'->>'avg')::numeric, 0) > 0 and (ai->'income_estimate'->>'avg')::numeric < inc0 then
      inc := (ai->'income_estimate'->>'avg')::numeric; inc_src := 'ai';
      info := info || ('الدخل المكتوب ' || round(inc0) || ' ج مبالغ فيه حسب المراجعة الذكية — اتحسب على متوسط الوظيفة ' || round(inc) || ' ج');
    else
      if v.visit_job_verified then incf := (P->'income_factor'->>'verified')::numeric; inc_src := 'verified';
      elsif v.occupation_type = 'employee' then incf := (P->'income_factor'->>'employee')::numeric; inc_src := 'employee';
        if v.visit_at is null then need := need || text 'تأكيد شغل المشتري في الزيارة الميدانية (الدخل بيتحسب كامل بعده)'; end if;
      else incf := (P->'income_factor'->>'business')::numeric; inc_src := 'business'; end if;
      inc := round(inc0 * incf);
      if incf < 1 then info := info || ('الدخل اتحسب ' || round(incf*100) || '% من المكتوب (' || round(inc) || ' ج) لأنه ' || case inc_src when 'employee' then 'موظف وشغله لسه متأكدش' else 'أعمال حرة من غير إثبات' end); end if;
    end if;
    pct := _cr_band_pct(P, inc);
    maxi_dti := round(inc * pct / 100 - obl);
    hh := nullif(regexp_replace(coalesce(v.extra->>'household',''), '[^0-9]', '', 'g'), '')::int;
    liv := coalesce((P->>'living_per_person')::numeric, 0);
    if hh > 0 and liv > 0 then
      maxi_res := round(inc - liv * hh - obl);
      maxi := least(maxi_dti, maxi_res);
      if maxi_res < maxi_dti then info := info || ('بعد مصاريف معيشة ' || hh || ' أفراد (' || round(liv*hh) || ' ج) اللي فاضل للقسط ' || greatest(maxi_res,0) || ' ج'); end if;
    else maxi := maxi_dti; if liv > 0 then need := need || text 'عدد أفراد الأسرة اللي المشتري بيصرف عليهم'; end if; end if;
    cap := greatest(0, maxi) * mo;
    if maxi <= 0 then ko := ko || ('التزاماته ومصاريفه أكبر من قدرته على أي قسط (دخل محسوب ' || round(inc) || ' ج)'); end if;
  else need := need || text 'صافي دخل المشتري الشهري'; end if;
  if emp_any and coalesce(isc->>'uploaded','false') <> 'true' then warn := warn || text 'يُفضَّل I-Score: فيه موظف (مشتري أو ضامن) ممكن يكون عليه أقساط لشركات تانية'; end if;
  if jsonb_typeof(isc->'issues') = 'array' and jsonb_array_length(isc->'issues') > 0 then info := info || ('I-Score: ' || (select string_agg(x, ' · ') from jsonb_array_elements_text(isc->'issues') x)); end if;
  if bn is not null then
    select coalesce(sum(greatest(i2.amount - i2.paid, 0)), 0) into used from customers cu join contracts k on k.customer_id = cu.id and k.status in ('active','legal')
      join installments i2 on i2.contract_id = k.id where cu.tenant_id = v.tenant_id and cu.national_id = bn;
  end if;
  sc := _risk_score(v);
  -- 📏 الليميت النهائي على قد حالته: معامل الدرجة + السكن الجديد
  gf := coalesce((P->'grade_factor'->>(sc->>'grade'))::numeric, 1);
  if v.residence_years is not null and v.residence_years < 1 then resf := coalesce((P->>'res_new_factor')::numeric, 1); info := info || ('ساكن في العنوان من أقل من سنة — الليميت ×' || resf); end if;
  if v.residence_years is null then need := need || text 'مدة السكن في العنوان الحالي'; end if;
  prelim := ceil_;
  lim_fin := round(ceil_ * gf * resf);
  if gf < 1 and ceil_ is not null then info := info || ('درجة ' || (sc->>'grade') || ' — الليميت ' || round(gf*100) || '% من سقف الشريحة'); end if;
  fin := case when ceil_ is null then null when cap is null then lim_fin else least(lim_fin, cap) end;
  avail := greatest(0, coalesce(fin, prelim, 0) - used);
  req := case when v.new_installment is not null and v.months is not null then v.new_installment * v.months
              when v.product_price is not null then v.product_price - coalesce(v.down_payment, 0) end;
  if (sc->>'min_down_pct') is not null and coalesce(v.product_price,0) > 0 and coalesce(v.down_payment,0) < v.product_price * (sc->>'min_down_pct')::numeric / 100 then
    cond := cond || ('مقدم لا يقل عن ' || (sc->>'min_down_pct') || '% (' || ceil(v.product_price * (sc->>'min_down_pct')::numeric / 100) || ' ج)'); end if;
  if (sc->>'max_months') is not null and coalesce(v.months,0) > (sc->>'max_months')::int then cond := cond || ('مدة لا تزيد عن ' || (sc->>'max_months') || ' شهر'); end if;
  if req is not null and fin is not null and req > avail then
    cond := cond || ('المبلغ المطلوب ' || round(req) || ' ج أكبر من المتاح ' || round(avail) || ' ج — قلل المبلغ أو زوّد المقدم' || case when gcount < 2 then ' أو ضامن تاني' else '' end); end if;
  if maxi is not null and v.new_installment is not null and v.new_installment > maxi and maxi > 0 then
    cond := cond || ('القسط المطلوب ' || round(v.new_installment) || ' ج أكبر من قدرته ' || round(maxi) || ' ج — شوف التقسيمات المقترحة'); end if;

  -- 🧩 3 تقسيمات مقترحة جوه قدرته والليميت ودرجته (تقريبية بنفس نسبة ربح الطلب)
  pr := v.product_price; md := coalesce((sc->>'min_down_pct')::numeric, 0) / 100; mm := least(coalesce((sc->>'max_months')::int, 24), 36);
  if coalesce(pr,0) > 0 and coalesce(maxi,0) > 0 then
    if v.new_installment is not null and v.months is not null and pr - coalesce(v.down_payment,0) > 0 then
      mk := greatest(1, (v.new_installment * v.months) / (pr - coalesce(v.down_payment,0))); end if;
    dmin := greatest(pr * md, case when fin is not null then pr - avail / mk else 0 end, 0);
    -- أقل مقدم: أطول مدة مسموحة
    o_m := mm; o_d := greatest(dmin, pr - maxi * o_m / mk);
    if o_d < pr then opts := opts || jsonb_build_object('k', 'low_down', 'label', 'أقل مقدم', 'down', ceil(o_d/50)*50, 'months', o_m, 'installment', ceil(((pr - ceil(o_d/50)*50) * mk / o_m)/5)*5); end if;
    -- متوازن: 3/4 المدة
    o_m := greatest(3, ceil(mm * 0.75)::int); o_d := greatest(dmin, pr - maxi * o_m / mk, pr * least(md + 0.1, 0.5));
    if o_d < pr then opts := opts || jsonb_build_object('k', 'balanced', 'label', 'متوازن', 'down', ceil(o_d/50)*50, 'months', o_m, 'installment', ceil(((pr - ceil(o_d/50)*50) * mk / o_m)/5)*5); end if;
    -- أقل مدة: أقل مقدم مسموح وأقصر مدة القسط فيها جوه قدرته
    o_d := dmin; o_m := greatest(3, ceil((pr - o_d) * mk / maxi)::int);
    if o_m <= mm and o_d < pr then opts := opts || jsonb_build_object('k', 'short', 'label', 'أقل مدة', 'down', ceil(o_d/50)*50, 'months', o_m, 'installment', ceil(((pr - ceil(o_d/50)*50) * mk / o_m)/5)*5); end if;
    if jsonb_array_length(opts) = 0 then warn := warn || text 'مفيش تقسيمة تنفع لسعر المنتج ده جوه قدرته — منتج أرخص أو ضامن تاني'; end if;
  elsif coalesce(pr,0) = 0 then need := need || text 'سعر المنتج';
  end if;

  -- 🤝 قدرة الضامن: واحد على الأقل يغطي جزء من القسط لو العميل وقف
  inst := coalesce(v.new_installment, (opts->1->>'installment')::numeric, (opts->0->>'installment')::numeric);
  if gcount > 0 then
    if not g_inc_known then need := need || text 'دخل الضامن الشهري (عشان نتأكد إنه يقدر يغطي القسط)';
    elsif inst is not null and gbest < inst * coalesce((P->>'guar_cover')::numeric, 50) / 100 then
      cond := cond || ('ضامن دخله يغطي ' || coalesce(P->>'guar_cover','50') || '% من القسط على الأقل (محتاج قدرة ' || ceil(inst * coalesce((P->>'guar_cover')::numeric, 50) / 100) || ' ج، وأقوى ضامن ' || round(gbest) || ' ج)'); end if;
  end if;

  rec := case when array_length(ko,1) > 0 then 'reject' when array_length(cond,1) > 0 then 'conditional' else 'approve' end;
  return jsonb_build_object('rec', rec, 'knockouts', to_jsonb(ko), 'conditions', to_jsonb(cond), 'warnings', to_jsonb(warn), 'info', to_jsonb(info),
    'needs', to_jsonb(need), 'confidence', greatest(40, 100 - 10 * coalesce(array_length(need,1),0)),
    'guarantors', gcount, 'employed', emp, 'tier', tk, 'factor', factor, 'ceiling', ceil_, 'grade_factor', gf,
    'income', inc, 'income_written', inc0, 'income_src', inc_src, 'dti_pct', pct, 'household', hh, 'obligations', obl, 'max_installment', maxi, 'months', mo, 'capacity', cap,
    'options', opts, 'guar_best', gbest,
    'limit_prelim', prelim, 'limit_final', fin, 'used', used, 'available', avail, 'requested', req,
    'grade', sc->>'grade', 'score', sc->'score', 'grade_reasons', sc->'reasons', 'min_down_pct', sc->'min_down_pct', 'max_months', sc->'max_months',
    'visit_done', v.visit_at is not null, 'mode', P->>'mode', 'at', now());
end $function$;

-- credit_dashboard: اقتراحات شهرية لمعامل ليميت كل درجة ولنسبة القسط في كل شريحة دخل (بتتطبق بموافقة المدير)
