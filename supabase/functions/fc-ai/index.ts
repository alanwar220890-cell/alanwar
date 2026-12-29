// قراءة الفروع والتوقعات — الجزء الأول (الذكاء الاصطناعي):
// بيقرا السوق العالمي والمصري من بحث جوجل، ويطلّع السيناريوهات واحتمالاتها ومواسم الشهور، وأفكار لكل فرع بأثر متوقع (أقل/متوقع/أعلى).
// بعدها محرك OR-Tools (ops/forecast.py على GitHub Actions) بيحسب الأرقام ويختار أفضل مجموعة أفكار.
// بيتنده من قاعدة البيانات بس (x-hook). البيانات مجمعة لكل فرع من غير أي بيانات عملاء.
import { createClient } from 'npm:@supabase/supabase-js@2';
const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
const mAdd = (m: string, k: number) => { const d = new Date(m.slice(0, 7) + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + k); return d.toISOString().slice(0, 7); };
const num = (v: unknown, lo: number, hi: number, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

// مواسم مؤكدة محسوبة بالتقويم الهجري (أم القرى) — عشان الذكاء الاصطناعي ميغلطش في مواعيد رمضان والعيد
function seasons(months: string[]) {
  const f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { day: 'numeric', month: 'numeric' });
  const ev: string[] = [];
  for (const m of months) {
    const d = new Date(m + '-01T12:00:00Z'); let ram = 0; const marks: string[] = [];
    while (d.toISOString().slice(0, 7) === m) {
      const pr = f.formatToParts(d); const hm = +(pr.find((x) => x.type === 'month')?.value || 0), hd = +(pr.find((x) => x.type === 'day')?.value || 0);
      const ds = d.toISOString().slice(0, 10);
      if (hm === 9) ram++;
      if (hm === 9 && hd === 1) marks.push('أول رمضان ' + ds + ' (±يوم)');
      if (hm === 10 && hd === 1) marks.push('عيد الفطر ' + ds + ' (±يوم)');
      if (hm === 12 && hd === 10) marks.push('عيد الأضحى ' + ds + ' (±يوم)');
      d.setUTCDate(d.getUTCDate() + 1);
    }
    const mo = +m.slice(5, 7);
    if (mo === 1 || mo === 2) marks.push('إجازة نص السنة للمدارس (تقريبًا آخر يناير وأول فبراير)');
    if (mo >= 7 && mo <= 8) marks.push('الصيف والمصايف');
    if (mo === 9 || mo === 10) marks.push('دخول المدارس والجامعات');
    if (mo === 7) marks.push('العلاوة الدورية للحكومة غالبًا بتتصرف مع مرتب يوليو');
    if (ram) marks.push('رمضان ' + ram + ' يوم في الشهر ده');
    ev.push(m + ': ' + (marks.length ? marks.join('، ') : 'مفيش مواسم كبيرة'));
  }
  return ev;
}

function sysPrompt(months: string[]) {
  return `انت محلل اقتصادي ومستشار تطوير أعمال لشركة بيع أجهزة (موبايلات وأجهزة منزلية) بالتقسيط في مصر. بتكتب للمدير العام بالعامية المصرية البسيطة، جمل قصيرة.
مهمتك: تقرا حالة السوق دلوقتي وتطلّع احتمالات وأفكار، ومحرك رياضي (OR-Tools) هو اللي هيحسب الأرقام النهائية ويختار الأفضل. فانت متحسبش أرقام تحصيل أو مبيعات بنفسك.
1) ابحث على النت عن آخر أخبار: سعر الدولار في مصر، التضخم، سعر الفايدة من البنك المركزي، المرتبات والعلاوات، أسعار الموبايلات والأجهزة، الدهب، البترول والشحن عالميًا، وأي قرارات حكومية بتأثر على الشراء بالتقسيط أو قدرة الناس على السداد.
2) طلّع 3 سيناريوهات (base عادي، bear متشائم، bull متفائل) مجموع احتمالاتها 1. لكل شهر من الشهور دي: ${months.join('، ')} حط معامل للمبيعات (sales) والتحصيل (coll) وتحصيل الشؤون (legal) — 1 يعني زي العادي، 1.1 يعني أعلى 10%. خليها واقعية: المبيعات بين 0.7 و1.3، والتحصيل بين 0.8 و1.15 (التحصيل بيتأثر أبطأ من المبيعات)، والشؤون بين 0.6 و1.5.
3) مواسم مصر في الشهور دي بمعامل للمبيعات والتحصيل. استخدم المواعيد المؤكدة دي بالظبط ومتغيرهاش:\n${seasons(months).join('\n')}
4) لكل فرع: قراءة قصيرة لحاله من أرقامه (المتأخرات، التحصيل التاريخي، المبيعات، الشؤون، أداء الموظفين في staff_perf)، ونقط القوة والمخاطر، و4-6 أفكار عملية متنوعة (على الأقل فكرة للمبيعات وفكرة للتحصيل وفكرة للشؤون) في المبيعات أو التحصيل أو الشؤون.
   لكل فكرة: الأثر المتوقع كنسبة زيادة على البند بتاعها (low/mid/high، مثلًا 2/5/9 يعني من 2% لـ 9%) — كن متحفظ ومتعديش 25%، والمجهود من 1 لـ 5، والتكلفة بالجنيه (0 لو مفيش)، وأول شهر تبدأ فيه وتفضل كام شهر.
5) ملاحظة عامة للشركة وتنبيهات مبكرة.
قواعد: متخترعش أرقام عن السوق من غير مصدر من البحث. أسماء الموظفين مسموحة لما تلزم. مفيش بيانات عملاء.
رجّع JSON بس (من غير أي كلام قبله أو بعده) بالشكل ده:
{"market":{"global":"","egypt":"","prices":"","as_of":"YYYY-MM-DD"},
"indicators":[{"name":"","value":"","trend":"up|down|flat","impact":"أثره على شغلنا"}],
"calendar":[{"m":"YYYY-MM","event":"","sales":1.0,"coll":1.0}],
"scenarios":[{"key":"base|bear|bull","name":"","prob":0.6,"why":"","months":[{"m":"YYYY-MM","sales":1.0,"coll":1.0,"legal":1.0}]}],
"branches":[{"id":"uuid الفرع زي ما هو","reading":"","strengths":[""],"risks":[""],"staff_note":"",
  "ideas":[{"title":"","area":"sales|coll|legal","action":"تعمل إيه بالظبط","owner":"مين","effort":1,"cost":0,"low":2,"mid":5,"high":9,"start":"YYYY-MM","months":3}]}],
"company":{"reading":"","warnings":[""]}}`;
}

async function cfgOf(admin: any, tenant: string) {
  const { data } = await admin.from('app_settings').select('value').eq('tenant_id', tenant).eq('key', 'ai_config').maybeSingle();
  return data?.value || {};
}
function parseJ(t: string) {
  const s = String(t || ''); const a = s.indexOf('{'), b = s.lastIndexOf('}');
  return JSON.parse(a >= 0 && b > a ? s.slice(a, b + 1) : s);
}

// جيميناي بالبحث في جوجل (لو متاح)، وإلا OpenAI من غير بحث
async function callAI(admin: any, tenant: string, sys: string, user: string, t0: number) {
  const okey = Deno.env.get('OPENAI_API_KEY'), gkey = Deno.env.get('GEMINI_API_KEY');
  if (!okey && !gkey) throw new Error('مفيش ربط بأداة ذكاء اصطناعي');
  const c = await cfgOf(admin, tenant); const errs: string[] = [];
  if (gkey && c.provider !== 'openai') {
    const models = [...new Set([c.gemini_model || 'gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'])];
    // الأول بالبحث في جوجل، ولو الحصة خلصت نجرب من غير بحث
    for (const search of [true, false]) for (const m of models) {
      const left = 140000 - (Date.now() - t0); if (left < 20000) break;
      if (!search && errs.some((e) => e.startsWith(m + ': 404'))) continue;
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${gkey}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(Math.min(110000, left - 5000)),
          body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text: search ? user : user + '\nملحوظة: البحث على النت مش متاح المرة دي، اعتمد على آخر معلوماتك وقول صراحة إنها ممكن تكون قديمة.' }] }], ...(search ? { tools: [{ google_search: {} }] } : {}), generationConfig: { temperature: 0.4, maxOutputTokens: 12000 } }),
        });
        const j: any = await r.json().catch(() => ({}));
        if (!r.ok) { errs.push(m + ': ' + r.status + ' ' + String(j?.error?.message || '').slice(0, 80)); continue; }
        const cand = j.candidates?.[0] || {}; const txt = (cand.content?.parts || []).map((p: any) => p.text || '').join('');
        const gm = cand.groundingMetadata || {};
        const sources = (gm.groundingChunks || []).map((g: any) => ({ title: g.web?.title || '', url: g.web?.uri || '' })).filter((x: any) => x.url).slice(0, 12);
        try { return { out: parseJ(txt), model: 'gemini:' + m + (search ? ':search' : ':no-search'), sources, searched: (gm.webSearchQueries || []).slice(0, 10), pt: j.usageMetadata?.promptTokenCount || 0, ct: j.usageMetadata?.candidatesTokenCount || 0 }; }
        catch (_) { errs.push(m + ': json'); }
      } catch (_) { errs.push(m + ': timeout'); }
    }
  }
  if (okey) {
    const left = 140000 - (Date.now() - t0); if (left < 15000) throw new Error('الوقت خلص [' + errs.join(' | ') + ']');
    const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${okey}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(left - 5000),
      body: JSON.stringify({ model: c.model || 'gpt-5.4-mini', messages: [{ role: 'system', content: sys + '\nملحوظة: البحث على النت مش متاح دلوقتي، فاعتمد على معلوماتك وقول إنها ممكن تكون قديمة.' }, { role: 'user', content: user }], response_format: { type: 'json_object' }, max_completion_tokens: 9000 }) });
    const j: any = await r.json().catch(() => ({}));
    if (r.ok) return { out: parseJ(j.choices?.[0]?.message?.content || ''), model: 'openai:' + (c.model || 'gpt-5.4-mini') + ':no-search', sources: [], searched: [], pt: j.usage?.prompt_tokens || 0, ct: j.usage?.completion_tokens || 0 };
    errs.push('openai: ' + r.status);
  }
  throw new Error('فشل الاتصال بالذكاء الاصطناعي [' + errs.join(' | ') + ']');
}

// تنضيف رد الذكاء الاصطناعي وحدوده (المحرك مبيثقش في أي رقم برا الحدود)
function clean(o: any, months: string[], brIds: Set<string>) {
  const sc = (Array.isArray(o.scenarios) ? o.scenarios : []).filter((s: any) => ['base', 'bear', 'bull'].includes(s.key)).slice(0, 3).map((s: any) => ({
    key: s.key, name: String(s.name || s.key).slice(0, 60), why: String(s.why || '').slice(0, 400), prob: num(s.prob, 0.02, 0.95, s.key === 'base' ? 0.6 : 0.2),
    months: months.map((m) => { const x = (s.months || []).find((z: any) => String(z.m).slice(0, 7) === m) || {}; return { m, sales: num(x.sales, 0.7, 1.3, 1), coll: num(x.coll, 0.8, 1.15, 1), legal: num(x.legal, 0.6, 1.5, 1) }; }),
  }));
  for (const k of ['base', 'bear', 'bull']) if (!sc.some((s: any) => s.key === k)) sc.push({ key: k, name: k, why: '', prob: k === 'base' ? 0.6 : 0.2, months: months.map((m) => ({ m, sales: k === 'bear' ? 0.92 : k === 'bull' ? 1.06 : 1, coll: k === 'bear' ? 0.95 : k === 'bull' ? 1.03 : 1, legal: 1 })) });
  const tp = sc.reduce((a: number, s: any) => a + s.prob, 0); sc.forEach((s: any) => (s.prob = Math.round((s.prob / tp) * 1000) / 1000));
  const branches = (Array.isArray(o.branches) ? o.branches : []).filter((b: any) => brIds.has(String(b.id))).map((b: any) => ({
    id: String(b.id), reading: String(b.reading || '').slice(0, 900), strengths: (b.strengths || []).map(String).slice(0, 5), risks: (b.risks || []).map(String).slice(0, 5), staff_note: String(b.staff_note || '').slice(0, 400),
    ideas: (Array.isArray(b.ideas) ? b.ideas : []).slice(0, 6).map((i: any, k: number) => {
      const lo = num(i.low, -5, 25, 1), mid = num(i.mid, lo, 25, Math.max(lo, 3)), hi = num(i.high, mid, 30, Math.max(mid, 6));
      const st = months.includes(String(i.start).slice(0, 7)) ? String(i.start).slice(0, 7) : months[Math.min(1, months.length - 1)];
      return { id: String(b.id).slice(0, 8) + '-' + (k + 1), title: String(i.title || '').slice(0, 120), area: ['sales', 'coll', 'legal'].includes(i.area) ? i.area : 'coll', action: String(i.action || '').slice(0, 500), owner: String(i.owner || '').slice(0, 60),
        effort: Math.round(num(i.effort, 1, 5, 2)), cost: Math.round(num(i.cost, 0, 1e7, 0)), low: lo, mid, high: hi, start: st, months: Math.round(num(i.months, 1, 12, 3)) };
    }).filter((i: any) => i.title),
  }));
  const calendar = (Array.isArray(o.calendar) ? o.calendar : []).filter((c: any) => months.includes(String(c.m).slice(0, 7))).slice(0, 20).map((c: any) => ({ m: String(c.m).slice(0, 7), event: String(c.event || '').slice(0, 80), sales: num(c.sales, 0.7, 1.4, 1), coll: num(c.coll, 0.7, 1.3, 1) }));
  return { market: o.market || {}, indicators: (o.indicators || []).slice(0, 12), calendar, scenarios: sc, branches, company: { reading: String(o.company?.reading || '').slice(0, 1200), warnings: (o.company?.warnings || []).map(String).slice(0, 8) } };
}

Deno.serve(async (req) => {
  const t0 = Date.now();
  const url = Deno.env.get('SUPABASE_URL')!, sk = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const admin = createClient(url, sk, { auth: { persistSession: false } });
  const { data: cfg } = await admin.rpc('push_cfg');
  if (!cfg?.hook || req.headers.get('x-hook') !== cfg.hook) return out(403, { error: 'forbidden' });
  const { id } = await req.json().catch(() => ({}));
  const { data: run } = await admin.from('fc_runs').select('*').eq('id', id).maybeSingle();
  if (!run || run.status !== 'ai') return out(404, { error: 'not found' });
  try {
    const inp = run.inputs || {}; const m0 = String(inp.month0 || '').slice(0, 7);
    const months = Array.from({ length: run.months || 6 }, (_, k) => mAdd(m0, k));
    const brs = (inp.branches || []);
    const slim = { today: inp.today, months, branches: brs.map((b: any) => ({ id: b.id, name: b.name, sales_last12: (b.sales_hist || []).slice(-12), installments_due_vs_paid: (b.due_hist || []).slice(-8),
      future_due: (b.future_due || []).slice(0, months.length), arrears_now: b.arrears_now, arrears_buckets: b.arrears_buckets, legal_debt: b.legal_debt, legal_cases: b.legal_cases, payments_live: b.pay_hist, active_contracts: b.active_contracts, staff: b.staff })),
      staff_perf: inp.staff_perf || {}, managers: inp.managers || [] };
    const ai = await callAI(admin, run.tenant_id, sysPrompt(months), 'دي بيانات الفروع (مجمعة). اعمل البحث وبعدين رجّع JSON:\n' + JSON.stringify(slim), t0);
    const res = { ...clean(ai.out || {}, months, new Set(brs.map((b: any) => String(b.id)))), months, model: ai.model, sources: ai.sources, searched: ai.searched };
    await admin.from('fc_runs').update({ ai: res, status: 'engine' }).eq('id', id);
    await admin.from('ai_usage').insert({ tenant_id: run.tenant_id, user_id: run.requested_by, model: ai.model, prompt_tokens: ai.pt, completion_tokens: ai.ct });
    return out(200, { ok: true });
  } catch (e) {
    await admin.from('fc_runs').update({ status: 'error', error: String((e as Error).message || e).slice(0, 600) }).eq('id', id);
    return out(200, { error: String(e) });
  }
});
