// المستشار الشهري: يحلل أرقام الشهر لفرع (أو للشركة كلها) بالذكاء الاصطناعي،
// ويقيس التوصيات القديمة اتنفذت ونجحت ولا لأ، ويقترح قواعد ائتمان (مبتتطبقش غير بموافقة المدير).
// بيتنده من قاعدة البيانات بس (x-hook). الأرقام اللي بتروح للذكاء الاصطناعي مجمعة، من غير أي بيانات عملاء.
import { createClient } from 'npm:@supabase/supabase-js@2';
const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
const KPI: Record<string, string> = {
  inv_created: 'عدد طلبات الاستعلام', inv_approval_pct: 'نسبة الموافقة %', inv_avg_hours: 'متوسط ساعات قرار الاستعلام', inv_over_48h: 'طلبات اتأخر قرارها أكتر من 48 ساعة',
  inv_approved_not_sold: 'موافقات ما اتباعتش', inv_cancelled: 'طلبات اتلغت', inv_returned: 'طلبات اترجعت', sales_contracts: 'عدد عقود التقسيط', sales_value: 'قيمة مبيعات التقسيط',
  sales_avg_down_pct: 'متوسط المقدم %', coll_rate_pct: 'نسبة تحصيل أقساط الشهر %', par30_pct: 'نسبة الرصيد المتأخر +30 يوم %', par90_pct: 'نسبة الرصيد المتأخر +90 يوم %',
  late30_n: 'عدد العقود المتأخرة +30 يوم', fpd_n: 'عقود ما دفعتش أول قسط', promises_broken: 'وعود سداد اتكسرت', legal_referred: 'ملفات اتحولت للقانوني', legal_settled: 'ملفات قانونية اتسوت',
  leads_created: 'عملاء محتملين جداد', leads_converted: 'عملاء محتملين اشتروا', leads_overdue_followups: 'متابعات عملاء محتملين متأخرة', default_rate30_pct: 'نسبة التعثر +30 يوم %',
  default_rate_bad_pct: 'نسبة التعثر الشديد (+90 أو قانوني) %', expenses: 'المصروفات',
};
const DOWN = new Set(['inv_avg_hours', 'inv_over_48h', 'inv_approved_not_sold', 'inv_cancelled', 'inv_returned', 'par30_pct', 'par90_pct', 'late30_n', 'fpd_n', 'promises_broken', 'leads_overdue_followups', 'default_rate30_pct', 'default_rate_bad_pct', 'expenses', 'legal_referred']);
const mAdd = (m: string, k: number) => { const d = new Date(m + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + k); return d.toISOString().slice(0, 10); };

function sysPrompt(company: boolean) {
  return `انت مستشار تطوير أعمال خبير في شركات بيع الأجهزة بالتقسيط في مصر. بتكتب للمدير العام بالعامية المصرية البسيطة، جمل قصيرة ومباشرة.
مهمتك: تحلل أرقام الشهر لكل قسم (الاستعلامات، المبيعات، التحصيل، الشؤون القانونية، العملاء المحتملين، الخزنة) وتحلل التعثر حسب فئات العملاء، وتقول المشاكل وحلها العملي.
قواعد صارمة:
- استخدم الأرقام اللي في البيانات بس. ممنوع تخترع رقم. لو معلومة مش موجودة قول إنها مش موجودة.
- أي كلام عن فئة لازم يكون معاه عدد العقود (n) ونسبتها قدام المتوسط العام. الفئة اللي عددها أقل من 15 (small=true) قول عنها "مؤشر محتاج متابعة" بس، ومتبنيش عليها قرار.
- "غير محدد" معناها البيانات ناقصة، مش فئة حقيقية. لو نسبة البيانات المعروفة (data_coverage) قليلة، أول توصية تكون استكمال البيانات دي في الاستعلام، واذكر إن تحليل الفئات هيبقى أدق.
- التوصية لازم تكون عملية: مين يعملها، وإزاي، وإمتى. ومش أكتر من 8 توصيات، مترتبة بالأهم.
- كل توصية اربطها بمؤشر واحد من قايمة المؤشرات (metric) علشان نقيس الشهر الجاي هل اتحسن. اختار المؤشر الأقرب، والاتجاه المطلوب (up أو down)، ورقم مستهدف واقعي.
- راجع التوصيات القديمة ونتايجها (previous_recs): اللي اتنفذت واتحسن مؤشرها كمّل عليها، واللي اتنفذت ومنفعتش غيّر الطريقة، واللي ما اتنفذتش اسأل ليه أو بسّطها. متكررش نفس التوصية بنفس الكلام.
- استفيد من الدروس المتسجلة (lessons) ومن قرارات المدير على القواعد المقترحة قبل كده (rule_decisions) وملاحظاته. القاعدة اللي المدير رفضها متقترحهاش تاني غير لو في دليل جديد أقوى بكتير، ووضّح الجديد.
${company ? `- اقترح قواعد ائتمان (rules) بس لو في فئة عددها 20 عقد أو أكتر، ونسبة تعثرها الشديد مرة ونص المتوسط أو أكتر. القاعدة تكون واضحة وقابلة للتطبيق في الاستعلام (مثلًا: مقدم أدنى، مدة أقصى، ضامن بشروط، أو عدم التعامل)، وقول البديل الأخف لو موجود. مش أكتر من 3 قواعد. متقترحش قاعدة موجودة في approved_policies. متبنيش قاعدة على السن لوحده أو أي صفة شخصية: القواعد تكون على عوامل مالية وسلوكية (المقدم، المدة، نسبة القسط من الدخل، إثبات الدخل، الضامن، المنطقة). لو فئة سن متعثرة اعتبرها إشارة لتشديد التحقق من الدخل، مش قاعدة رفض.` : '- ده تقرير فرع: متقترحش قواعد ائتمان (rules فاضية). القواعد بتتقترح في تقرير الشركة كلها.'}
- خليك مختصر: كل قسم 2-3 ملاحظات و2-3 إجراءات بالكتير، وsegments بالكتير 6 فئات، وكل جملة قصيرة.
- متذكرش أسماء عملاء. أسماء الموظفين مسموحة لما تكون لازمة للتوصية.
رجّع JSON بس بالشكل ده:
{"summary":"ملخص الشهر في 3-5 جمل","health":{"score":0-100,"label":"كلمتين"},
"sections":[{"dept":"inquiries|sales|collection|legal|leads|cash|default|data","title":"عنوان","status":"good|watch|bad","findings":["ملاحظة برقمها"],"actions":["إجراء عملي"]}],
"segments":[{"dim":"البعد","group":"الفئة","n":0,"rate":0,"overall":0,"insight":"المعنى","advice":"نعمل إيه"}],
"recs":[{"dept":"","title":"عنوان قصير","action":"تعمل إيه بالظبط","owner":"مين المسؤول","metric":"مفتاح من القايمة","direction":"up|down","target":0,"priority":"high|mid|low"}],
"rules":[{"title":"","rule_text":"نص القاعدة زي ما هتتطبق","segment":{"dim":"","group":""},"evidence":{"n":0,"rate_bad":0,"overall_bad":0}}],
"review":[{"rec":"عنوان التوصية القديمة","verdict":"نجحت|ما نجحتش|ما اتنفذتش|مش واضح","comment":"ليه وإيه الخطوة الجاية"}],
"lessons":["درس عام اتعلمناه من النتايج، يفيد الشهور الجاية"]}`;
}

async function callAI(admin: any, tenant: string, sys: string, user: string, t0: number) {
  const okey = Deno.env.get('OPENAI_API_KEY'), gkey = Deno.env.get('GEMINI_API_KEY');
  if (!okey && !gkey) throw new Error('مفيش ربط بأداة ذكاء اصطناعي');
  const { data: cfgRow } = await admin.from('app_settings').select('value').eq('tenant_id', tenant).eq('key', 'ai_config').maybeSingle();
  const c = cfgRow?.value || {};
  const provider = c.provider === 'openai' && okey ? 'openai' : c.provider === 'gemini' && gkey ? 'gemini' : (okey ? 'openai' : 'gemini');
  const key = provider === 'openai' ? okey! : gkey!;
  const endpoint = provider === 'openai' ? 'https://api.openai.com/v1/chat/completions' : 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
  const models = provider === 'openai' ? [c.model || 'gpt-5.4-mini'] : [...new Set([c.gemini_model || 'gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.8-flash-lite', 'gemini-3.5-flash-lite'])];
  const errs: string[] = []; let last = '';
  for (const m of models) {
    for (let t = 0; t < 2; t++) {
      const p: any = { model: m, messages: [{ role: 'system', content: sys }, { role: 'user', content: user }], response_format: { type: 'json_object' } };
      if (provider === 'openai') p.max_completion_tokens = 7000; else { p.max_tokens = 7000; p.reasoning_effort = t === 0 ? 'none' : 'low'; }
      const left = 135000 - (Date.now() - t0); if (left < 15000) throw new Error('الوقت خلص قبل ما الذكاء الاصطناعي يرد، جرّب تاني' + (errs.length ? ' [' + errs.join(' | ') + ']' : ''));
      let r: Response;
      try { r = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(p), signal: AbortSignal.timeout(Math.min(60000, left - 5000)) }); }
      catch (_) { last = 'الموديل ' + m + ' اتأخر في الرد'; errs.push(m + ': timeout'); break; }
      const j0 = await r.json().catch(() => ({})); const j = Array.isArray(j0) ? j0[0] : j0;
      if (r.ok) {
        const txt = String(j.choices?.[0]?.message?.content || '').replace(/^```json\s*|\s*```$/g, '');
        try { return { out: JSON.parse(txt), model: provider + ':' + m, pt: j.usage?.prompt_tokens || 0, ct: j.usage?.completion_tokens || 0 }; } catch (_) { last = 'رد مش JSON'; errs.push(m + ': json'); continue; }
      }
      last = String(j?.error?.message || r.status).slice(0, 120); errs.push(m + ': ' + r.status);
      if (r.status === 400 && t === 0) continue;
      if (r.status === 429 || r.status === 404 || r.status === 400) break;
      await new Promise((z) => setTimeout(z, 2500));
    }
  }
  throw new Error((last || 'فشل الاتصال بالذكاء الاصطناعي') + (errs.length ? ' [' + errs.join(' | ') + ']' : ''));
}

Deno.serve(async (req) => {
  const t0 = Date.now();
  const url = Deno.env.get('SUPABASE_URL')!, sk = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const admin = createClient(url, sk, { auth: { persistSession: false } });
  const { data: cfg } = await admin.rpc('push_cfg');
  if (!cfg?.hook || req.headers.get('x-hook') !== cfg.hook) return out(403, { error: 'forbidden' });
  const { id } = await req.json().catch(() => ({}));
  const { data: rep } = await admin.from('adv_reports').select('*').eq('id', id).maybeSingle();
  if (!rep) return out(404, { error: 'not found' });
  await admin.from('adv_reports').update({ status: 'running', error: null }).eq('id', id);
  try {
    const company = !rep.branch_id;
    const month = String(rep.month).slice(0, 10);
    const { data: metrics, error: e1 } = await admin.rpc('adv_metrics', { p_t: rep.tenant_id, p_branch: rep.branch_id, p_month: month });
    if (e1) throw new Error(e1.message);
    const { data: pm } = await admin.rpc('adv_metrics', { p_t: rep.tenant_id, p_branch: rep.branch_id, p_month: mAdd(month, -1) });
    const kpi = metrics.kpi || {}, kpiPrev = pm?.kpi || {};
    // التقارير اللي فاتت لنفس الفرع: توصياتها ونتيجتها النهارده
    let q = admin.from('adv_reports').select('id,month,report,rec_state').eq('tenant_id', rep.tenant_id).eq('status', 'ok').lt('month', month).gte('month', mAdd(month, -3)).order('month', { ascending: false });
    q = rep.branch_id ? q.eq('branch_id', rep.branch_id) : q.is('branch_id', null);
    const { data: olds } = await q;
    const outcomes: any[] = [];
    for (const o of olds || []) for (const r of (o.report?.recs || [])) {
      const st = (o.rec_state || {})[r.id] || {};
      const base = r.baseline, cur = kpi[r.metric];
      let res = 'مش واضح';
      if (typeof base === 'number' && typeof cur === 'number') { const better = r.direction === 'down' ? cur < base : cur > base; res = cur === base ? 'ثابت' : better ? 'اتحسن' : 'اتراجع'; }
      outcomes.push({ report_id: o.id, from_month: String(o.month).slice(0, 7), rec_id: r.id, title: r.title, metric: r.metric, metric_name: KPI[r.metric] || r.metric, direction: r.direction, baseline: base, now: cur ?? null, target: r.target, result: res, state: st.s || 'open', note: st.note || '' });
    }
    const lessons = [...new Set((olds || []).flatMap((o: any) => o.report?.lessons || []))].slice(0, 12);
    const { data: rd } = await admin.from('adv_rules').select('title,rule_text,status,note').eq('tenant_id', rep.tenant_id).neq('status', 'pending').order('decided_at', { ascending: false }).limit(15);
    const { data: pol } = await admin.from('ai_policies').select('title,rule_text').eq('tenant_id', rep.tenant_id).eq('status', 'active').limit(30);
    const { data: pend } = await admin.from('adv_rules').select('title').eq('tenant_id', rep.tenant_id).eq('status', 'pending');
    const payload = { scope: company ? 'الشركة كلها' : 'فرع ' + metrics.branch, month: metrics.month, kpi_list: KPI, kpi_now: kpi, kpi_last_month: kpiPrev, data: { ...metrics, kpi: undefined },
      previous_recs: outcomes, lessons, rule_decisions: rd || [], approved_policies: pol || [], pending_rules: (pend || []).map((x: any) => x.title) };
    const ai = await callAI(admin, rep.tenant_id, sysPrompt(company), 'دي بيانات الشهر. حللها ورجّع JSON:\n' + JSON.stringify(payload), t0);
    const o = ai.out || {};
    const recs = (Array.isArray(o.recs) ? o.recs : []).slice(0, 8).map((r: any, i: number) => {
      const metric = KPI[r.metric] ? r.metric : '';
      return { id: 'r' + (i + 1), dept: String(r.dept || ''), title: String(r.title || '').slice(0, 120), action: String(r.action || '').slice(0, 600), owner: String(r.owner || '').slice(0, 60),
        metric, direction: metric ? (DOWN.has(metric) ? 'down' : 'up') : '', target: typeof r.target === 'number' ? r.target : null, baseline: metric ? (kpi[metric] ?? null) : null, priority: ['high', 'mid', 'low'].includes(r.priority) ? r.priority : 'mid' };
    });
    const report = { summary: String(o.summary || ''), health: o.health || null, sections: Array.isArray(o.sections) ? o.sections.slice(0, 10) : [], segments: Array.isArray(o.segments) ? o.segments.slice(0, 10) : [],
      recs, review: Array.isArray(o.review) ? o.review.slice(0, 12) : [], lessons: (Array.isArray(o.lessons) ? o.lessons : []).map((x: any) => String(x).slice(0, 300)).slice(0, 6) };
    await admin.from('adv_reports').update({ status: 'ok', metrics, prev: kpiPrev, report, outcomes, model: ai.model, done_at: new Date().toISOString() }).eq('id', id);
    let nr = 0;
    if (company) {
      const have = new Set([...(pend || []), ...(rd || []), ...(pol || [])].map((x: any) => String(x.title).trim()));
      for (const r of (Array.isArray(o.rules) ? o.rules : []).slice(0, 3)) {
        const t = String(r.title || '').trim().slice(0, 120); if (!t || have.has(t) || !r.rule_text) continue;
        await admin.from('adv_rules').insert({ tenant_id: rep.tenant_id, report_id: id, title: t, rule_text: String(r.rule_text).slice(0, 800), segment: r.segment || null, evidence: r.evidence || null });
        nr++;
      }
    }
    await admin.from('ai_usage').insert({ tenant_id: rep.tenant_id, user_id: rep.requested_by, model: ai.model, prompt_tokens: ai.pt, completion_tokens: ai.ct });
    // إشعار: تقرير الشركة لكل اللي معاهم صلاحية المستشار، والتقرير اليدوي للي طلبه
    const title = '🧭 تقرير المستشار الشهري جاهز', body = (company ? 'الشركة كلها' : metrics.branch) + ' — ' + metrics.month + (nr ? ` • ${nr} قاعدة مقترحة مستنية موافقتك` : '');
    if (rep.requested_by) await admin.rpc('notify', { p_user: rep.requested_by, p_title: title, p_body: body, p_view: 'ai' });
    else if (company) {
      const { data: us } = await admin.from('profiles').select('id,role,perms').eq('tenant_id', rep.tenant_id).eq('active', true).is('deleted_at', null);
      for (const u of us || []) { const { data: ok } = await admin.rpc('user_can', { u: u.id, p: 'ai.perf' }); if (ok) await admin.rpc('notify', { p_user: u.id, p_title: title, p_body: body, p_view: 'ai' }); }
    }
    return out(200, { ok: true, recs: recs.length, rules: nr });
  } catch (e) {
    await admin.from('adv_reports').update({ status: 'error', error: String((e as Error).message || e).slice(0, 600), done_at: new Date().toISOString() }).eq('id', id);
    return out(200, { error: String(e) });
  }
});
