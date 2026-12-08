// الأنوار — قرارات البنود (استعلامات/مبيعات/تحصيل/شؤون/أداء): الذكاء الاصطناعي بيطلّع أفكار وبدائل، ونماذج بحوث العمليات بتحسبها على بيانات الشركة وتختار الأفضل.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { dealEval, optSolve, clamp, type OptAlt, type Tri } from './or.ts';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const num = (v: any, d = 0) => (v == null || v === '' || isNaN(+v) ? d : +v);

async function llm(admin: any, tenant: string, sys: string, user: string, temp = 0.4, maxTok = 3500): Promise<any> {
  const okey = Deno.env.get('OPENAI_API_KEY'), gkey = Deno.env.get('GEMINI_API_KEY');
  if (!okey && !gkey) return { error: 'لسه مفيش مفتاح ذكاء اصطناعي' };
  const { data: row } = await admin.from('app_settings').select('value').eq('tenant_id', tenant).eq('key', 'ai_config').maybeSingle();
  const c = row?.value || {};
  const prov = c.provider === 'openai' && okey ? 'openai' : c.provider === 'gemini' && gkey ? 'gemini' : (okey ? 'openai' : 'gemini');
  const key = prov === 'openai' ? okey! : gkey!;
  const url = prov === 'openai' ? 'https://api.openai.com/v1/chat/completions' : 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
  let models = [(prov === 'openai' ? c.model : c.gemini_model) || (prov === 'openai' ? 'gpt-5.4-mini' : 'gemini-3.8-flash')];
  if (prov === 'gemini') { try { const l = await (await fetch('https://generativelanguage.googleapis.com/v1beta/openai/models', { headers: { Authorization: `Bearer ${key}` } })).json(); const ids = (l?.data || []).map((x: any) => String(x.id).replace(/^models\//, '')).filter((x: string) => /flash/.test(x) && !/image|tts|audio|live|embed|preview|exp/.test(x)); const v = (x: string) => parseFloat((x.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0'); ids.sort((a: string, b: string) => v(b) - v(a)); models = [...new Set([...models, ...ids.slice(0, 5)])]; } catch (_) { /**/ } }
  let last = '';
  for (const m of models) {
    for (let t = 0; t < 2; t++) {
      const body: any = { model: m, messages: [{ role: 'system', content: sys + ' رد بـ JSON بس من غير أي كلام قبله أو بعده.' }, { role: 'user', content: user }], response_format: { type: 'json_object' } };
      if (prov === 'openai') body.max_completion_tokens = maxTok; else { body.max_tokens = maxTok; body.reasoning_effort = 'low'; body.temperature = temp; }
      const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j0 = await r.json().catch(() => ({})); const j = Array.isArray(j0) ? j0[0] : j0;
      if (r.ok) {
        const txt = j.choices?.[0]?.message?.content || '';
        await admin.from('ai_usage').insert({ tenant_id: tenant, user_id: null, model: prov + ':' + m + ':decide', prompt_tokens: j.usage?.prompt_tokens || 0, completion_tokens: j.usage?.completion_tokens || 0 });
        const mm = txt.match(/\{[\s\S]*\}/); try { return { model: m, ...JSON.parse(mm ? mm[0] : txt) }; } catch (_) { return { error: 'رد الذكاء الاصطناعي مش مفهوم' }; }
      }
      last = String(j?.error?.message || r.status);
      if (prov === 'openai' || !/demand|overload|unavailable|503|429|not found|no longer|quota|exhausted/i.test(last + r.status)) return { error: last };
      if (t === 0) await new Promise((z) => setTimeout(z, 1200));
    }
  }
  return { error: last };
}
const SYS = 'انت مستشار خبير لشركة بيع بالتقسيط في مصر (أجهزة وإلكترونيات). بتكتب بالعامية المصرية باختصار ووضوح.';

// ============ 5) قرارات البنود (استعلامات / مبيعات / تحصيل / شؤون / أداء) ============
const DOM: Record<string, { name: string; perm: string[] }> = {
  inv_pre: { name: 'قرار الاستعلام — قبل الاستعلام الميداني', perm: ['inv.view', 'inv.credit', 'inv.create'] },
  inv_post: { name: 'قرار الاستعلام — بعد الاستعلام الميداني', perm: ['inv.view', 'inv.credit'] },
  sales: { name: 'تطوير المبيعات', perm: ['leads.view', 'ai.view', 'ai.dec', 'fin.view'] },
  collect: { name: 'تطوير التحصيل', perm: ['coll.view'] },
  legal: { name: 'الشؤون القانونية', perm: ['legal.view'] },
  perf: { name: 'تحليل الأداء وخطط التطوير', perm: ['ai.perf', 'ai.view', 'hr.view'] },
};
const T = (lo: any, mo: any, hi: any, a: number, b: number): Tri => { const x = [num(lo, mo), num(mo, 0), num(hi, mo)].map((v) => clamp(v, a, b)); return { lo: Math.min(...x), mode: x[1], hi: Math.max(...x) }; };
const noPII = (t: any) => String(t || '').replace(/\d[\d\s-]{6,}\d/g, '[رقم]').slice(0, 1500);
const sumK = (rows: any[], k: string) => rows.reduce((s, r) => s + (+r[k] || 0), 0);

async function domain(db: any, admin: any, me: any, b: any, P: string[]) {
  const d = String(b.domain || ''), D = DOM[d]; if (!D) throw new Error('البند مش معروف');
  const margin = clamp(num(b.margin, 25), 3, 80) / 100, notes = String(b.notes || '').slice(0, 600);
  const allB = me.role === 'system_admin' || P.includes('all_branches');
  let alts: OptAlt[] = [], ctx: any, snap: any = {}, label = D.name, assumptions: string[] = [`هامش الربح التقريبي من سعر البيعة ${Math.round(margin * 100)}%`];

  if (d === 'inv_pre' || d === 'inv_post') {
    const { data: i } = await db.from('investigations').select('*').eq('id', b.investigation_id).single();
    if (!i) throw new Error('الاستعلام مش موجود أو مش مسموح لك');
    const [{ data: rv }, { data: base }] = await Promise.all([
      db.from('inv_reviews').select('stage,points,decision,result,created_at').eq('investigation_id', i.id).order('created_at', { ascending: false }).limit(6),
      db.rpc('decide_base', { p_branch: i.branch_id }),
    ]);
    const B = base || {}, post = d === 'inv_post';
    const rvS = (rv || []).find((r: any) => r.stage === (post ? 'visit' : 'credit')) || (rv || [])[0];
    const price = num(i.product_price) || num(B.avg_price, 15000), down = num(i.down_payment), months = num(i.months) || Math.round(num(B.avg_months, 12));
    const inc = num(i.monthly_income ?? i.net_income), obl = num(i.obligations_monthly), pts = rvS?.points != null ? num(rvS.points) : 35;
    const hasG2 = !!(i.guarantor2 && (i.guarantor2.name || i.guarantor2.full_name)), pdH = clamp(num(B.pd_hist, 0.2), 0.03, 0.6);
    const dc = { price, rate: 0, method: 'flat', income: inc, obligations: obl, points: pts };
    const ev0 = inc > 0 ? dealEval({ downPct: price ? down / price * 100 : 0, months, rate: 0, guarantor: hasG2, salary: false }, dc) : null;
    let pd0 = ev0 ? 0.5 * ev0.pd + 0.5 * pdH : pdH * (0.6 + pts / 80);
    if (post && i.visit_verified === false) pd0 *= 1.4; if (post && i.visit_job_verified === false) pd0 *= 1.25;
    pd0 = clamp(pd0, 0.02, 0.85);
    ctx = { horizon: 1, metrics: {}, exclusive: true, pd0, profit: price * margin, exposure: Math.max(0, price - down), lgd: hasG2 ? 0.4 : 0.5, visitCost: clamp(num(b.visit_cost, 150), 0, 2000) };
    label = D.name + (i.customer_name ? ' — ' + i.customer_name : '');
    snap = {
      المنتج: i.product_name || null, السعر: price, المقدم: down, المدة_شهور: months, الدخل: inc || null, الالتزامات: obl || null,
      نسبة_الالتزام: ev0 ? Math.round(ev0.dti * 100) + '%' : null, القسط: ev0 ? Math.round(ev0.inst) : null, نوع_الشغل: i.occupation_type || null, الوظيفة: i.job_title || null,
      السكن: i.housing || null, سنين_السكن: i.residence_years ?? null, ضامن_تاني: hasG2, نقط_الخطر: pts, رأي_المراجعة: rvS?.decision || null,
      نواقص: noPII(i.missing_items) || null, ...(post ? { الزيارة_اتأكدت: i.visit_verified, الشغل_اتأكد: i.visit_job_verified, ملاحظات_الميداني: noPII(i.field_notes) || null, توصية_الائتمان: noPII(i.credit_recommendation) || null } : {}),
      نسبة_التعثر_التاريخية_للفرع: Math.round(pdH * 100) + '%', احتمال_التعثر_المحسوب: Math.round(pd0 * 100) + '%',
    };
    assumptions.push(`احتمال التعثر الأساسي ${Math.round(pd0 * 100)}% (نص من نموذج البيعة ونص من تاريخ الفرع الفعلي ${Math.round(pdH * 100)}%)`, `الخسارة عند التعثر ${Math.round(ctx.lgd * 100)}% من المبلغ الممول`);
    if (!post) assumptions.push(`تكلفة الاستعلام الميداني ${ctx.visitCost} ج، والزيارة بتكشف حوالي 60% (40–75%) من العملاء اللي هيتعثروا`);
    // البدائل الأساسية (محسوبة بالنموذج)
    const alt = (id: string, title: string, x: Partial<OptAlt>): OptAlt => ({ id, title, type: 'deal', cost_once: 0, cost_month: 0, effort_days: 0.2, delay_days: 1, risk: 3, cust: 0, conflicts: [], src: 'model', ...x } as OptAlt);
    const pdAt = (downPct: number, g: boolean) => { const e = inc > 0 ? dealEval({ downPct, months, rate: 0, guarantor: g, salary: false }, dc) : null; return e && ev0 ? e.pd / Math.max(0.005, ev0.pd) : 1; };
    const d10 = clamp((price ? down / price * 100 : 0) + 10, 0, 60);
    if (!post) {
      alts.push(alt('m1', 'كمّل للاستعلام الميداني زي الطلب', { visit: true, acc: { lo: 0.8, mode: 0.9, hi: 0.97 }, desc: 'نبعت المندوب ونقرر بعد الزيارة', baseline: false }));
      alts.push(alt('m2', 'استعلام ميداني + اطلب ضامن إضافي', { visit: true, acc: { lo: 0.55, mode: 0.72, hi: 0.88 }, pd_mult: T(0.6, pdAt(down / price * 100 || 0, true) * 0.9, 0.9, 0.2, 1.5), cust: -1, delay_days: 3 }));
      alts.push(alt('m3', `استعلام ميداني + مقدم أعلى (${Math.round(d10)}%)`, { visit: true, acc: { lo: 0.5, mode: 0.68, hi: 0.85 }, pd_mult: T(0.75, pdAt(d10, hasG2), 1, 0.2, 1.5), exposure: Math.max(0, price * (1 - d10 / 100)), cust: -1 }));
      alts.push(alt('m4', 'اطلب إثبات دخل/مستندات الأول وبعدين الميداني', { visit: true, acc: { lo: 0.65, mode: 0.8, hi: 0.9 }, pd_mult: { lo: 0.72, mode: 0.85, hi: 0.95 }, delay_days: 4, cust: -1 }));
      alts.push(alt('m5', 'ارفض دلوقتي من غير ميداني', { reject: true, cust: -3, effort_days: 0, delay_days: 0, risk: 1 }));
    } else {
      // هياكل بديلة (مقدم أعلى / مدة أقصر / ضامن) محسوبة بنموذج احتمال التعثر، ونختار أحسن اتنين مختلفين عن الطلب
      const cur = price ? down / price * 100 : 0, cand: any[] = [];
      if (inc > 0) for (const dp of [cur, cur + 10, cur + 20, cur + 30]) for (const mo of [...new Set([months, Math.max(6, months - 6), Math.max(6, Math.round(months / 2))])]) for (const g of [hasG2, true]) {
        if (dp > 70 || (dp === cur && mo === months && g === hasG2)) continue;
        const e = dealEval({ downPct: dp, months: mo, rate: 0, guarantor: g, salary: false }, dc); if (!e) continue;
        const pd = clamp(e.pd / Math.max(0.005, ev0?.pd || e.pd) * pd0, 0.01, 0.9), ex = price * (1 - dp / 100), lg = g ? 0.4 : 0.5;
        cand.push({ dp, mo, g, e, pd, ex, val: e.acc * ((1 - pd) * price * margin - pd * lg * ex) });
      }
      cand.sort((x, y) => y.val - x.val);
      const pick2: any[] = []; for (const c of cand) { if (pick2.length >= 2) break; if (!pick2.some((p) => Math.abs(p.dp - c.dp) < 10 && p.mo === c.mo)) pick2.push(c); }
      alts.push(alt('m1', 'وافق زي الطلب', { acc: { lo: 0.88, mode: 0.95, hi: 1 } }));
      pick2.forEach((c: any, k: number) => alts.push(alt('s' + (k + 1), `وافق بمقدم ${Math.round(c.dp)}% و${c.mo} شهر${c.g && !hasG2 ? ' + ضامن' : ''}`, { pd_abs: c.pd, acc: T(c.e.acc - 0.12, c.e.acc, c.e.acc + 0.05, 0.2, 1), exposure: c.ex, cust: c.dp > cur + 5 || (c.g && !hasG2) ? -1 : 0, desc: `القسط ${Math.round(c.e.inst)} ج ونسبة الالتزام ${Math.round(c.e.dti * 100)}%` })));
      alts.push(alt('m2', 'وافق بشرط ضامن إضافي', { acc: { lo: 0.6, mode: 0.75, hi: 0.88 }, pd_mult: T(0.6, pdAt(down / price * 100 || 0, true) * 0.9, 0.9, 0.2, 1.5), cust: -1, delay_days: 3 }));
      alts.push(alt('m3', `وافق بمقدم أعلى (${Math.round(d10)}%)`, { acc: { lo: 0.5, mode: 0.68, hi: 0.85 }, pd_mult: T(0.75, pdAt(d10, hasG2), 1, 0.2, 1.5), exposure: Math.max(0, price * (1 - d10 / 100)), cust: -1 }));
      alts.push(alt('m4', 'ارفض', { reject: true, cust: -3, effort_days: 0, delay_days: 0, risk: 1 }));
    }
    const ai = await llm(admin, me.tenant_id, SYS + ' انت خبير ائتمان وتحصيل.', `استعلام عميل ${post ? 'بعد' : 'قبل'} الاستعلام الميداني. بياناته: ${JSON.stringify(snap)}${notes ? '\nملاحظات المستخدم: ' + notes : ''}
القرارات الأساسية اللي النظام هيحسبها: ${alts.map((a) => a.title).join(' / ')}.
1) اقترح من 4 لـ 7 قرارات تانية مبتكرة ومختلفة (زي منتج أرخص، مدة أقصر، تأمين شيك، تقسيم المقدم، زيارة شغل، ...).
لكل قرار قدّر بتحفظ: acc_lo/acc_mode/acc_hi = احتمال إن العميل يكمل بعد القرار (0-1)، pd_lo/pd_mode/pd_hi = مُضاعِف احتمال التعثر مقارنة بالطلب الحالي (1 = زي ما هو، 0.7 = أقل 30%)، price_factor = نسبة سعر المنتج الجديد للحالي (1 لو نفس المنتج)، cost = تكلفة إضافية بالجنيه، delay_days، cust من -5 لـ 5 (أثره على العميل).
2) لكل قرار من الأساسيين اكتب سبب قصير يناسب العميل ده.
رجّع JSON: {"ideas":[{"title":"","desc":"","steps":["",""],"acc_lo":0,"acc_mode":0,"acc_hi":0,"pd_lo":0,"pd_mode":0,"pd_hi":0,"price_factor":1,"cost":0,"delay_days":0,"cust":0,"why":""}],"base_why":{"${alts.map((a) => a.id).join('":"","')}":""},"flags":["أهم نقط لازم تتأكد منها"]}`, 0.7);
    (ai.ideas || []).slice(0, 7).forEach((x: any, k: number) => {
      const pf = clamp(num(x.price_factor, 1), 0.3, 1.2);
      alts.push({ id: 'a' + (k + 1), title: String(x.title || '').slice(0, 120), desc: String(x.desc || '').slice(0, 300), steps: (x.steps || []).slice(0, 5).map(String), why: String(x.why || '').slice(0, 300), type: 'deal', visit: !post, acc: T(x.acc_lo, x.acc_mode, x.acc_hi, 0.05, 1), pd_mult: T(x.pd_lo, x.pd_mode, x.pd_hi, 0.2, 2), profit: price * pf * margin, exposure: Math.max(0, price * pf - down), cost_once: clamp(num(x.cost), 0, 5000), cost_month: 0, effort_days: 0.3, delay_days: clamp(num(x.delay_days, 2), 0, 30), risk: 3, cust: clamp(num(x.cust), -5, 5), conflicts: [], src: 'ai' } as OptAlt);
    });
    alts.forEach((a) => { if (ai.base_why?.[a.id]) a.why = String(ai.base_why[a.id]).slice(0, 300); });
    const r = optSolve(alts.filter((a) => a.title), ctx);
    return { kind: 'domain', domain: d, name: D.name, label, ref: i.id, snapshot: snap, assumptions, flags: ai.flags || [], ...r, ai_error: ai.error || null, model: ai.model || null };
  }

  // ===== بنود الأداء: مبيعات / تحصيل / شؤون / أداء =====
  const H = clamp(num(b.horizon, 3), 1, 12), cap = clamp(num(b.capacity, 40), 1, 1000);
  let bs: string[] = [];
  { const { data: br } = await admin.from('branches').select('id,name,is_hq').eq('tenant_id', me.tenant_id); const hq = (br || []).some((x: any) => x.is_hq && x.id === me.branch_id) || !me.branch_id; const L = (br || []).filter((x: any) => !x.is_hq && (allB || hq || x.id === me.branch_id)); bs = L.map((x: any) => x.id); if (b.branch_id) { if (!bs.includes(b.branch_id)) throw new Error('الفرع ده مش في صلاحياتك'); bs = [b.branch_id]; } }
  if (!bs.length) throw new Error('مفيش فروع في صلاحياتك');
  const t0 = new Date(), f = (dd: number) => new Date(t0.getTime() - dd * 864e5).toISOString().slice(0, 10);
  const [{ data: cur }, { data: prev }, { data: base }] = await Promise.all([
    admin.rpc('_perf_branches', { t: me.tenant_id, p_from: f(90), p_to: f(0), p_branches: bs }),
    admin.rpc('_perf_branches', { t: me.tenant_id, p_from: f(180), p_to: f(91), p_branches: bs }),
    db.rpc('decide_base', { p_branch: b.branch_id || null }),
  ]);
  const C = cur || [], Pv = prev || [], B = base || {};
  const agg = (rows: any[]) => ['sales_n', 'sales_value', 'leads_n', 'leads_conv', 'inv_n', 'inv_approved', 'inv_rejected', 'approved_not_sold', 'renew_pool', 'renew_untouched', 'new_cust', 'active_n', 'due_value', 'due_paid', 'coll_value', 'late_n', 'late_amt', 'late_30', 'late_60', 'late_90', 'late_90p', 'legal_n'].reduce((o: any, k) => (o[k] = Math.round(sumK(rows, k)), o), {});
  const A = agg(C), Ap = agg(Pv);
  const metrics = {
    sales: A.sales_value / 3 * margin,                 // ربح المبيعات الشهري
    collect: Math.max(A.due_value / 3, A.late_amt / 6), // التحصيل الشهري المستحق
    legal: num(B.legal_overdue) - num(B.legal_recovered) > 0 ? (num(B.legal_overdue) - num(B.legal_recovered)) / 6 : 0,
  };
  const trend = (k: string) => Ap[k] ? Math.round((A[k] - Ap[k]) / Ap[k] * 100) + '%' : null;
  snap = {
    الفترة: 'آخر 90 يوم مقارنة بالـ 90 اللي قبلها', فروع: C.length,
    مبيعات: { عدد: A.sales_n, قيمة: A.sales_value, تغير: trend('sales_value'), متوسط_البيعة: A.sales_n ? Math.round(A.sales_value / A.sales_n) : null, عملاء_جدد: A.new_cust },
    مسار_البيع: { عملاء_محتملين: A.leads_n, اتحولوا: A.leads_conv, استعلامات: A.inv_n, موافقات: A.inv_approved, رفض: A.inv_rejected, موافقين_ومشتروش: A.approved_not_sold, تجديد_متاح: A.renew_pool, تجديد_محدش_كلمه: A.renew_untouched },
    تحصيل: { مستحق: A.due_value, اتدفع_منه: A.due_paid, كفاءة_التحصيل: A.due_value ? Math.round(A.due_paid / A.due_value * 100) + '%' : null, تحصيل_متأخرات: A.coll_value, متأخرين: A.late_n, مبلغ_متأخر: A.late_amt, '1_30': A.late_30, '31_60': A.late_60, '61_90': A.late_90, اكتر_من_90: A.late_90p, تغير_المتأخر: trend('late_amt') },
    شؤون: { قضايا: B.legal_cases, مديونية_عند_التحويل: B.legal_overdue, اتحصل_بعد_التحويل: B.legal_recovered },
    محفظة: { عقود: B.contracts, سارية: A.active_n, نسبة_التعثر_التاريخية: Math.round(num(B.pd_hist) * 100) + '%', متوسط_المقدم: B.avg_down_pct + '%', متوسط_المدة: B.avg_months, استعلامات_اتلغت_في_سنة: B.inv_cancelled_365 },
    حسب_الفرع: C.map((x: any) => ({ فرع: x.name, مبيعات: x.sales_value, موافقين_ومشتروش: x.approved_not_sold, كفاءة_التحصيل: x.due_value ? Math.round(x.due_paid / x.due_value * 100) + '%' : null, متأخر: x.late_amt, اكتر_من_90: x.late_90p, شؤون: x.legal_n })),
  };
  if (d === 'perf') {
    const { data: us } = await admin.from('profiles').select('id').eq('tenant_id', me.tenant_id).eq('active', true).in('branch_id', bs);
    const { data: E } = await admin.rpc('_perf_employees', { t: me.tenant_id, p_from: f(90), p_to: f(0), p_users: (us || []).map((x: any) => x.id) });
    snap.الموظفين = (E || []).filter((x: any) => ['sales', 'collector', 'collection_rep', 'branch_manager', 'deputy_manager'].includes(x.role)).slice(0, 40)
      .map((x: any) => ({ اسم: x.name, وظيفة: x.role, مبيعات: x.sales_value, عدد_بيعات: x.sales_n, تحصيل: x.coll_value, محفظة_متأخرة: x.portfolio_late_amt, متابعات_متأخرة: x.leads_overdue, تأخير_دقايق: x.att_late_min, غياب: x.att_absent }));
  }
  const GOAL: any = { sales: 'زيادة المبيعات وتحويل الموافقين والمحتملين لبيعات من غير ما التعثر يزيد', collect: 'زيادة التحصيل وتقليل المتأخرات ومنع وصول العملاء للشؤون', legal: 'زيادة التحصيل من ملفات الشؤون القانونية وتقليل مدتها وتكلفتها', perf: 'تطوير أداء الفروع والموظفين الأضعف في المبيعات والتحصيل' };
  const MET: any = { sales: ['sales'], collect: ['collect'], legal: ['legal'], perf: ['sales', 'collect'] };
  assumptions.push(`المدة المحسوبة ${H} شهور، والمجهود المتاح ${cap} يوم شغل`, `أساس الحساب الشهري: ربح المبيعات ${Math.round(metrics.sales)} ج، التحصيل ${Math.round(metrics.collect)} ج، الشؤون ${Math.round(metrics.legal)} ج`, 'لو القرار فشل في التنفيذ (حسب درجة خطره) أثره صفر بس تكلفته بتتدفع');
  const ai = await llm(admin, me.tenant_id, SYS + ' انت خبير تطوير أعمال وبحوث عمليات في شركات التقسيط.', `الهدف: ${GOAL[d]}.
أرقام الشركة الحقيقية: ${JSON.stringify(snap)}${notes ? '\nملاحظات/هدف المستخدم: ' + notes : ''}
اطلع من 10 لـ 14 قرار عملي مختلف فعلًا (مش تكرار)، مبني على الأرقام دي بالذات (اذكر الرقم اللي خلاك تقترحه). لكل قرار قدّر بتحفظ وواقعية لشركة بحجمنا:
metric = ${MET[d].map((x: string) => '"' + x + '"').join(' أو ')} (المؤشر اللي بيأثر فيه)، impact_lo/impact_mode/impact_hi = نسبة الزيادة الشهرية في المؤشر % (ممكن تكون سالبة)، cost_once و cost_month بالجنيه، effort_days = أيام شغل موظف للتنفيذ، delay_days = بعد كام يوم الأثر يبدأ، risk من 1 لـ 10 = احتمال فشل التنفيذ، cust من -5 لـ 5 = أثره على رضا العملاء، conflicts = أرقام القرارات اللي متتنفذش معاه (زي [2,5])، kpi = المؤشر اللي نقيس بيه النجاح.
رجّع JSON: {"alternatives":[{"title":"","desc":"","why":"","steps":["","",""],"kpi":"","metric":"","impact_lo":0,"impact_mode":0,"impact_hi":0,"cost_once":0,"cost_month":0,"effort_days":0,"delay_days":0,"risk":0,"cust":0,"conflicts":[]}],"insights":["أهم 3 ملاحظات من الأرقام"]}`, 0.8, 6000);
  if (ai.error) throw new Error('الذكاء الاصطناعي ما ردش: ' + ai.error);
  alts = (ai.alternatives || []).slice(0, 14).map((x: any, k: number) => ({
    id: 'a' + (k + 1), title: String(x.title || '').slice(0, 120), desc: String(x.desc || '').slice(0, 400), why: String(x.why || '').slice(0, 300), steps: (x.steps || []).slice(0, 6).map(String), kpi: String(x.kpi || '').slice(0, 120),
    type: 'impact', metric: MET[d].includes(x.metric) ? x.metric : MET[d][0], impact: T(x.impact_lo, x.impact_mode, x.impact_hi, -20, 60),
    cost_once: clamp(num(x.cost_once), 0, 5e6), cost_month: clamp(num(x.cost_month), 0, 1e6), effort_days: clamp(num(x.effort_days, 3), 0.5, 365), delay_days: clamp(num(x.delay_days, 14), 0, 365),
    risk: clamp(num(x.risk, 4), 1, 10), cust: clamp(num(x.cust), -5, 5), conflicts: (x.conflicts || []).map((c: any) => 'a' + num(c)).filter((c: string) => c !== 'a' + (k + 1)), src: 'ai',
  } as OptAlt)).filter((a: OptAlt) => a.title);
  if (alts.length < 3) throw new Error('الذكاء الاصطناعي ما طلّعش قرارات كفاية، جرّب تاني');
  ctx = { horizon: H, metrics, exclusive: false, capacity: cap };
  const r = optSolve(alts, ctx);
  return { kind: 'domain', domain: d, name: D.name, label: D.name + (b.branch_id ? ' — ' + ((C[0] || {}).name || '') : ''), snapshot: snap, assumptions, insights: ai.insights || [], horizon: H, capacity: cap, ...r, model: ai.model || null };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL')!, anon = Deno.env.get('SUPABASE_ANON_KEY')!, auth = req.headers.get('Authorization') || '';
    const db = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const { data: u } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
    if (!u?.user) return out(401, { error: 'سجّل دخول الأول' });
    const { data: me } = await admin.from('profiles').select('id,tenant_id,branch_id,role,active').eq('id', u.user.id).single();
    const { data: perms } = await db.rpc('my_perms');
    const P: string[] = perms || [], can = (...k: string[]) => me?.role === 'system_admin' || k.some((x) => P.includes(x));
    if (!me?.active || !P.length && me?.role !== 'system_admin') return out(403, { error: 'غير مصرح' });
    const b = await req.json().catch(() => ({}));
    const D = DOM[String(b.domain)]; if (!D) return out(400, { error: 'البند مش معروف' });
    if (!can(...D.perm)) return out(403, { error: 'مش مسموح لك بقرارات ' + D.name });
    const res: any = await domain(db, admin, me, b, P);
    res.at = new Date().toISOString();
    const { data: saved } = await admin.from('decisions').insert({ tenant_id: me.tenant_id, user_id: me.id, kind: 'domain', question: String(res.label || D.name).slice(0, 500), input: b, result: res }).select('id').single();
    res.id = saved?.id || null;
    return out(200, res);
  } catch (e) { return out(200, { error: String((e as Error).message || e) }); }
});
