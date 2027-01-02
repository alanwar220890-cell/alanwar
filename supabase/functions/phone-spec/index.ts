// مقاس شاشة الموبايل: الموظف يكتب الموديل، والذكاء الاصطناعي يدوّر في جوجل على الصفحة الرسمية للشركة المصنعة
// ويرجّع المقاس بالبوصة بالظبط. النتيجة بتتخزن في phone_specs فالمرة الجاية بتظهر فورًا من غير ذكاء اصطناعي.
import { createClient } from 'npm:@supabase/supabase-js@2';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const keyOf = (q: string) => String(q || '').toLowerCase().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\+/g, ' plus ').replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim().replace(/\s+/g, ' ');
const OFFICIAL = /(apple\.com|samsung\.com|mi\.com|xiaomi\.com|poco\.net|oppo\.com|realme\.com|vivo\.com|infinixmobility\.com|tecno-mobile\.com|itel-life\.com|honor\.com|consumer\.huawei\.com|huawei\.com|nokia\.com|motorola\.com|oneplus\.com|google\.com\/pixel|store\.google\.com|zte\.com|nothing\.tech|lenovo\.com|sony\.com|asus\.com)/i;

const SYS = `انت مساعد لموظف مبيعات في محل موبايلات في مصر. الموظف بيكتب اسم موديل موبايل (ممكن بالعربي أو فيه غلط إملائي).
المطلوب: مقاس الشاشة بالبوصة بالظبط زي ما الشركة المصنعة معلناه في صفحة المواصفات الرسمية بتاعتها.
1) حدد الموديل المقصود بالظبط (الاسم الرسمي الكامل). لو الاسم محتمل أكتر من موديل (زي Redmi Note 13 و Redmi Note 13 Pro و 4G/5G) وكلهم مقاس مختلف، رجّع الاختيارات.
2) ابحث على النت وخد المقاس من الموقع الرسمي للشركة المصنعة (apple.com, samsung.com, mi.com, oppo.com, realme.com, infinixmobility.com, tecno-mobile.com, honor.com ...). لو مش لاقيه في الموقع الرسمي خده من GSMArena وقول إنه مش رسمي.
3) المقاس رقم عشري زي 6.7 أو 6.67 أو 6.78 — متقرّبش.
رجّع JSON بس:
{"model":"الاسم الرسمي","brand":"","inches":6.7,"resolution":"2400 x 1080","panel":"AMOLED 120Hz","source_url":"رابط الصفحة اللي خدت منها","official":true,
 "options":[{"model":"","inches":0}],"not_found":false}
لو مش عارف الموديل خالص: {"not_found":true,"options":[{"model":"اقتراح قريب","inches":0}]}`;

async function ask(q: string, search = true, models = ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite']) {
  const gkey = Deno.env.get('GEMINI_API_KEY'); if (!gkey) throw new Error('مفيش ربط بالذكاء الاصطناعي (GEMINI)');
  const errs: string[] = [];
  for (const m of models) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${gkey}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(40000),
        body: JSON.stringify({ systemInstruction: { parts: [{ text: SYS }] }, contents: [{ role: 'user', parts: [{ text: 'الموديل: ' + q }] }], ...(search ? { tools: [{ google_search: {} }] } : {}), generationConfig: { temperature: 0 } }),
      });
      if (!r.ok) { errs.push(m + ': ' + r.status); continue; }
      const j = await r.json(); const cand = j.candidates?.[0] || {};
      const txt = (cand.content?.parts || []).map((p: any) => p.text || '').join(''); const a = txt.indexOf('{'), b = txt.lastIndexOf('}');
      const o = JSON.parse(a >= 0 && b > a ? txt.slice(a, b + 1) : txt);
      const src = (cand.groundingMetadata?.groundingChunks || []).map((g: any) => ({ uri: g.web?.uri || '', title: g.web?.title || '' })).filter((x: any) => x.uri);
      return { o, src, searched: !!(cand.groundingMetadata?.webSearchQueries || []).length };
    } catch (e) { errs.push(m + ': ' + String(e).slice(0, 80)); }
  }
  const er = new Error(errs.every((x) => /: 429$/.test(x)) ? 'الذكاء الاصطناعي واصل للحد المسموح دلوقتي — جرب كمان دقيقة' : 'البحث مش متاح دلوقتي، جرب كمان شوية (' + errs.join(' | ') + ')'); (er as any).quota = errs.every((x) => /: 429$/.test(x)); throw er;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL')!, anon = Deno.env.get('SUPABASE_ANON_KEY')!, auth = req.headers.get('Authorization') || '';
    const db = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: u } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
    if (!u?.user) return out(401, { error: 'سجّل دخول الأول' });
    const { data: perms } = await db.rpc('my_perms'); const P: string[] = perms || [];
    if (!['pos.sell', 'stk.buy', 'stk.items', 'con.create'].some((x) => P.includes(x))) return out(403, { error: 'مش مسموحلك' });
    const body = await req.json().catch(() => ({})); const q = String(body.q || '').slice(0, 80).trim(); const key = keyOf(q);
    if (key.length < 2) return out(400, { error: 'اكتب اسم الموبايل' });
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    if (!body.fresh) { const { data: hit } = await admin.from('phone_specs').select('*').eq('key', key).maybeSingle(); if (hit) return out(200, { ...hit, cached: true }); }
    // لو حصة البحث في جوجل خلصت (429): نجاوب من معلومات الذكاء الاصطناعي من غير بحث، ونوضح إنه مش مؤكد ومبنخزنوش
    let r0: any, fallback = false;
    try { r0 = await ask(q); }
    catch (e) { if (!(e as any).quota) throw e; r0 = await ask(q, false, ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash']); fallback = true; }
    const { o, src, searched } = r0;
    const inches = Number(o.inches);
    if (o.not_found || !(inches > 3 && inches < 15)) return out(200, { not_found: true, options: (o.options || []).filter((x: any) => x?.model).slice(0, 6) });
    // مصادر البحث الحقيقية (جوجل بيرجع العنوان = اسم الموقع): الرسمي لازم يكون من موقع الشركة فعلًا
    const offSrc = src.find((s: any) => OFFICIAL.test(s.title) || OFFICIAL.test(s.uri));
    const official = !!o.official && !!offSrc && searched;
    let su = String(o.source_url || ''); if (official && !OFFICIAL.test(su)) su = offSrc.uri; if (!su && src.length) su = src[0].uri; if (fallback) su = '';
    const row = { key, model: String(o.model || q).slice(0, 120), brand: String(o.brand || '').slice(0, 40), inches: Math.round(inches * 100) / 100, resolution: String(o.resolution || '').slice(0, 40), panel: String(o.panel || '').slice(0, 60), source_url: su.slice(0, 500), official, updated_at: new Date().toISOString() };
    // بنخزن بس اللي اتجاب بالبحث فعلًا عشان المخزن يفضل دقيق
    if (searched) await admin.from('phone_specs').upsert(row);
    return out(200, { ...row, searched, fallback, options: (o.options || []).filter((x: any) => x?.model && Number(x.inches) > 0).slice(0, 6) });
  } catch (e) { return out(500, { error: String((e as Error)?.message || e) }); }
});
