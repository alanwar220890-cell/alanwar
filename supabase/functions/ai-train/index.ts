// الأنوار — تدريب الموظفين بالذكاء الاصطناعي على منهج الشركة لكل وظيفة (من غير أسماء موظفين)
// درس، محاكاة (كتابة/صوت)، امتحان بالدرجات، ومكالمة صوتية حية (Gemini Live بتوكن مؤقت)
import { createClient } from 'npm:@supabase/supabase-js@2';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-hook', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const ROLE: Record<string, string> = { sales: 'موظف مبيعات (بيع بالتقسيط)', collector: 'موظف تحصيل أقساط', branch_manager: 'مدير فرع' };
const SCEN: Record<string, string> = {
  sales: 'انت عميل مصري جاي المعرض أو بيكلم على الواتساب عايز يشتري موبايل أو جهاز بالتقسيط. عندك تردد (السعر، المقدم، الفايدة، الضامن، المقارنة بمحل تاني). اتكلم بالعامية المصرية بشكل طبيعي وواقعي، ومتقبلش بسهولة لو الموظف مقنعكش.',
  collector: 'انت عميل مصري متأخر في قسطين أو تلاتة. عندك أعذار (ظروف شغل، مرض، نسيان) وأحيانًا بتتهرب أو بتتعصب. اتكلم بالعامية المصرية بشكل واقعي، واستجيب لو الموظف تعامل باحترافية واتفق معاك على ميعاد ومبلغ واضح.',
  branch_manager: 'انت موظف في فرع (مبيعات أو تحصيل) أو موقف إداري في الفرع: التارجت متأخر، أو موظف بيتأخر، أو خلاف مع عميل. اتكلم بالعامية المصرية بشكل واقعي، والمدير لازم يتصرف بحسم واحترام ويحط خطة واضحة.',
};
const GB = 'https://generativelanguage.googleapis.com/v1beta';
let LIVE_CACHE: { at: number; list: string[] } | null = null;
async function liveModels(gkey: string): Promise<string[]> {
  if (LIVE_CACHE && Date.now() - LIVE_CACHE.at < 3600_000) return LIVE_CACHE.list;
  const all: any[] = []; let tok = '';
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${GB}/models?pageSize=200${tok ? '&pageToken=' + tok : ''}`, { headers: { 'x-goog-api-key': gkey } });
    const j = await r.json().catch(() => ({})); all.push(...(j.models || [])); tok = j.nextPageToken || ''; if (!tok) break;
  }
  const L = all.filter((m) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent')).map((m) => String(m.name).replace(/^models\//, ''));
  const bad = /translate|transcribe|robotics|thinking|tts/;
  const rank = (n: string) => (bad.test(n) ? 9 : /^gemini-[\d.]+(-flash)?-live(-preview)?$/.test(n) ? 0 : /live/.test(n) ? 1 : /native-audio/.test(n) ? 2 : 3);
  L.sort((a, b) => rank(a) - rank(b) || b.localeCompare(a, 'en', { numeric: true }));
  LIVE_CACHE = { at: Date.now(), list: L };
  return L;
}
async function liveToken(gkey: string, model: string, sys: string, voice: string) {
  const now = Date.now();
  const cfg = { responseModalities: ['AUDIO'], systemInstruction: { parts: [{ text: sys }] }, inputAudioTranscription: {}, outputAudioTranscription: {}, speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } };
  const mk = async (body: any) => {
    const r = await fetch(`${GB}/auth_tokens`, { method: 'POST', headers: { 'x-goog-api-key': gkey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({})); return { ok: r.ok && !!j.name, j, status: r.status };
  };
  const base = { uses: 1, expireTime: new Date(now + 30 * 60_000).toISOString(), newSessionExpireTime: new Date(now + 2 * 60_000).toISOString() };
  const setup = { model: 'models/' + model, generationConfig: { responseModalities: ['AUDIO'], speechConfig: cfg.speechConfig }, systemInstruction: cfg.systemInstruction, inputAudioTranscription: {}, outputAudioTranscription: {} };
  let r = await mk({ ...base, bidiGenerateContentSetup: setup });
  let locked = true; const firstErr = r.ok ? null : JSON.stringify(r.j).slice(0, 400);
  if (!r.ok) { r = await mk(base); locked = false; }
  return { ...r, locked, firstErr, setup };
}
// موديلات flash المتاحة على حساب جوجل (كل موديل ليه حد يومي مجاني منفصل)، من الأحدث للأقدم
let FLASH_CACHE: { at: number; list: string[] } | null = null;
async function flashModels(gkey: string): Promise<string[]> {
  if (FLASH_CACHE && Date.now() - FLASH_CACHE.at < 3600_000) return FLASH_CACHE.list;
  try {
    const r = await fetch(`${GB}/openai/models`, { headers: { Authorization: `Bearer ${gkey}` } });
    const j = await r.json();
    const ids: string[] = (j?.data || []).map((x: any) => String(x.id || '').replace(/^models\//, ''))
      .filter((x: string) => /flash/i.test(x) && !/image|tts|audio|live|embed|vision|thinking|exp|preview|transcribe|translate|robotics/i.test(x));
    const ver = (x: string) => parseFloat((x.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
    ids.sort((a, b) => ver(b) - ver(a) || (/lite/.test(a) ? 1 : 0) - (/lite/.test(b) ? 1 : 0));
    FLASH_CACHE = { at: Date.now(), list: ids.slice(0, 10) };
  } catch (_) { FLASH_CACHE = { at: Date.now() - 3000_000, list: [] }; }
  return FLASH_CACHE.list;
}
function jsonOf(t: string): any { try { return JSON.parse(t); } catch { const m = t.match(/\{[\s\S]*\}/); if (m) { try { return JSON.parse(m[0]); } catch { /* */ } } } return null; }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL')!, anon = Deno.env.get('SUPABASE_ANON_KEY')!, auth = req.headers.get('Authorization') || '';
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const okey = Deno.env.get('OPENAI_API_KEY'), gkey = Deno.env.get('GEMINI_API_KEY');
    // فحص داخلي من قاعدة البيانات (بالسر الداخلي) — بيرجع الحالة بس من غير أي توكن
    const hook = req.headers.get('x-hook');
    if (hook) {
      const { data: cfg } = await admin.rpc('push_cfg');
      if (!cfg?.hook || hook !== cfg.hook) return out(403, { error: 'forbidden' });
      if (!gkey) return out(200, { gemini: false });
      const pb0 = await req.json().catch(() => ({}));
      if (pb0.probe === 'llm') {
        const ML = [...new Set(['gemini-3.8-flash', ...(await flashModels(gkey))])], tried: string[] = [];
        for (const m of ML) {
          const r = await fetch(`${GB}/openai/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${gkey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m, messages: [{ role: 'user', content: 'قول أهلا بس' }], max_tokens: 400, reasoning_effort: 'low' }) });
          const j0 = await r.json().catch(() => ({})); const j = Array.isArray(j0) ? j0[0] : j0;
          tried.push(m + ':' + r.status);
          if (r.ok && j.choices?.[0]?.message?.content) return out(200, { ok: m, tried, reply: j.choices[0].message.content });
        }
        return out(200, { ok: null, tried });
      }
      const L = await liveModels(gkey); const m = L[0];
      const t = m ? await liveToken(gkey, m, 'test', 'Puck') : null;
      return out(200, { gemini: true, live_models: L.slice(0, 12), chosen: m || null, token_ok: !!t?.ok, locked: t?.locked, firstErr: t?.firstErr, status: t?.status, err: t?.ok ? null : JSON.stringify(t?.j || {}).slice(0, 600) });
    }
    const db = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: u } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
    if (!u?.user) return out(401, { error: 'سجّل دخول الأول' });
    const { data: me } = await admin.from('profiles').select('id,tenant_id,branch_id,full_name,role,active').eq('id', u.user.id).single();
    if (!me?.active) return out(403, { error: 'حسابك مش مفعّل' });
    const P: string[] = (await db.rpc('my_perms')).data || [];
    if (me.role !== 'system_admin' && !P.includes('ai.train')) return out(403, { error: 'التدريب مش مفعّل ليك. كلم المدير العام.' });
    const b = await req.json().catch(() => ({}));
    const role = ROLE[b.role] ? b.role : 'sales';
    const action = ['lesson', 'roleplay', 'evaluate', 'ask', 'exam_start', 'exam_grade', 'live_token', 'live_prep', 'weak_points'].includes(b.action) ? b.action : 'lesson';
    const { data: pbRow } = await admin.from('app_settings').select('value').eq('tenant_id', me.tenant_id).eq('key', 'train_playbook').maybeSingle();
    const pb = (pbRow?.value || {})[role] || {};
    if (action !== 'weak_points' && !String(pb.method || '').trim()) return out(200, { error: 'لسه منهج وظيفة «' + ROLE[role] + '» متسجلش. المدير العام أو الـ HR يكتبه الأول من «منهج الوظيفة».' });
    if (!okey && !gkey) return out(200, { error: 'مفيش مفتاح ذكاء اصطناعي في Supabase' });
    const { data: cr } = await admin.from('app_settings').select('value').eq('tenant_id', me.tenant_id).eq('key', 'ai_config').maybeSingle();
    const c = cr?.value || {};
    const topic = String(b.topic || '').slice(0, 200);
    const base = `انت مدرب محترف في شركة "الأنوار" للبيع بالتقسيط في مصر. بتدرب ${ROLE[role]} اسمه ${me.full_name || ''}.
التدريب لازم يكون مبني على منهج الشركة لوظيفة ${ROLE[role]}، زي ما الإدارة كتبته بالظبط:
"""${String(pb.method).slice(0, 6000)}"""
${pb.stats ? 'مستوى الأداء المستهدف (للاسترشاد): ' + String(pb.stats).slice(0, 1500) : ''}
اتكلم بالعامية المصرية، بأسلوب عملي ومشجع، ومن غير ما تخترع سياسات أو أرقام مش موجودة في المنهج.
ممنوع تذكر اسم أي موظف في الشركة غير الموظف اللي بتدربه، وممنوع تقول إن المنهج ده طريقة موظف معين أو تقارنه بزميل. اتكلم دايمًا عن «منهج الشركة» أو «الطريقة الصح».`;

    const prov = c.provider === 'openai' && okey ? 'openai' : c.provider === 'gemini' && gkey ? 'gemini' : (gkey ? 'gemini' : 'openai');
    const key = prov === 'openai' ? okey! : gkey!, ep = prov === 'openai' ? 'https://api.openai.com/v1/chat/completions' : `${GB}/openai/chat/completions`;
    const model = (prov === 'openai' ? c.model : c.gemini_model) || (prov === 'openai' ? 'gpt-5.4-mini' : 'gemini-3.8-flash');
    // لو الموديل خلص حده اليومي المجاني أو عليه ضغط، نجرّب الموديل اللي بعده تلقائيًا
    const models: string[] = prov === 'gemini' ? [...new Set([model, ...(await flashModels(gkey!))])] : [model];
    let mi = 0;
    const busy = (st: number, m: string) => st === 429 || st === 500 || st === 503 || st === 404 || /demand|overload|unavailable|not found|not supported|no longer|exhausted|quota/i.test(m);
    const llm = async (msgs: any[], maxT: number, json = false, fast = false) => {
      const body: any = { model: models[mi], messages: msgs };
      if (prov === 'openai') body.max_completion_tokens = maxT; else { body.max_tokens = maxT; body.reasoning_effort = fast ? 'none' : 'low'; }
      if (json) body.response_format = { type: 'json_object' };
      let txt = '', last = '';
      for (let i = 0; i < models.length + 3 && !txt; i++) {
        body.model = models[mi];
        const r = await fetch(ep, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const j0 = await r.json().catch(() => ({})); const j = Array.isArray(j0) ? j0[0] : j0;
        if (!r.ok) { last = String(j?.error?.message || r.status);
          if (prov === 'gemini' && busy(r.status, last) && mi < models.length - 1) { mi++; continue; }
          if (/demand|overload|unavailable|503/i.test(last) && i < 2) { await new Promise((z) => setTimeout(z, 1500 * (i + 1))); continue; } if (json && /response_format|json/i.test(last)) { delete body.response_format; json = false; continue; } break; }
        txt = j.choices?.[0]?.message?.content || '';
        if (!txt && fast && prov === 'gemini' && body.reasoning_effort === 'none') { body.reasoning_effort = 'low'; }
        if (!txt && j.choices?.[0]?.finish_reason === 'length') { if (prov === 'openai') body.max_completion_tokens *= 2; else body.max_tokens *= 2; last = 'الرد اتقطع'; }
        admin.from('ai_usage').insert({ tenant_id: me.tenant_id, user_id: me.id, model: prov + ':' + models[mi] + ':train', prompt_tokens: j.usage?.prompt_tokens || 0, completion_tokens: j.usage?.completion_tokens || 0 }).then(() => {}, () => {});
      }
      if (!txt) throw new Error(/quota|exhausted|per day/i.test(last) ? 'الحد اليومي المجاني لكل موديلات جوجل المتاحة خلص النهارده. جرّب بكرة، أو فعّل الدفع في حساب Google AI Studio عشان يشتغل من غير حد.' : /demand|overload|503|429/i.test(last) ? 'خدمة الذكاء الاصطناعي عليها ضغط دلوقتي، جرّب بعد دقيقة' : 'الذكاء الاصطناعي ما ردش: ' + last);
      return txt;
    };
    // ===== الأخطاء المتكررة (للإدارة): من نتايج التدريب اللي في صلاحية المستخدم بس =====
    if (action === 'weak_points') {
      if (!(me.role === 'system_admin' || P.includes('hr.manage') || P.includes('ai.perf'))) return out(403, { error: 'غير مسموح لك' });
      const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
      const to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to : new Date().toISOString().slice(0, 10);
      let q = db.from('train_results').select('role,branch_id,kind,score,details').not('score', 'is', null).gte('created_at', from + 'T00:00:00+02:00').lte('created_at', to + 'T23:59:59+02:00').order('created_at', { ascending: false }).limit(300);
      if (ROLE[b.trole]) q = q.eq('role', b.trole);
      if (b.branch) q = q.eq('branch_id', b.branch);
      const { data: R, error: qe } = await q; if (qe) return out(200, { error: qe.message });
      const rows = R || []; if (rows.length < 2) return out(200, { n: rows.length, avg: null, crit: [], items: [], note: 'محتاج تدريبات أكتر في الفترة دي عشان يطلع تحليل.' });
      const avg = Math.round(rows.reduce((s: number, x: any) => s + +x.score, 0) / rows.length);
      const CM: Record<string, { s: number; n: number }> = {};
      rows.forEach((x: any) => (x.details?.card?.criteria || []).forEach((c: any) => { const k = String(c.name || '').trim(); if (!k) return; CM[k] = CM[k] || { s: 0, n: 0 }; CM[k].s += +c.score || 0; CM[k].n++; }));
      const crit = Object.entries(CM).filter(([, v]) => v.n >= 2).map(([k, v]) => ({ name: k, avg: Math.round(v.s / v.n * 10) / 10, n: v.n })).sort((a, b) => a.avg - b.avg).slice(0, 8);
      const iss: string[] = [];
      rows.forEach((x: any) => { const c = x.details?.card; if (c?.improve) c.improve.forEach((i: any) => iss.push(String(i.issue || '').slice(0, 200))); else if (x.details?.feedback) { const m = String(x.details.feedback).split(/##\s*(?:اللي محتاج يتحسن|محتاج تحسّن)[^\n]*\n/)[1]; if (m) iss.push(m.split(/\n##/)[0].slice(0, 400)); } else if (x.details?.improve) iss.push(String(x.details.improve).slice(0, 300)); });
      if (!iss.length) return out(200, { n: rows.length, avg, crit, items: [] });
      const t = await llm([{ role: 'system', content: 'انت محلل تدريب في شركة بيع بالتقسيط في مصر. اكتب بالعامية المصرية وباختصار. ممنوع تذكر أسماء أشخاص.' }, { role: 'user', content: `دي ملاحظات التحسين من ${rows.length} تدريب لموظفين:\n${iss.slice(0, 200).map((x, i) => (i + 1) + '. ' + x).join('\n')}\n\nجمّع الملاحظات المتشابهة وطلّع أكتر 5 أخطاء متكررة. رجّع JSON بس:\n{"items":[{"issue":"الخطأ في جملة","count":عدد الملاحظات اللي بتقوله تقريبًا,"why":"ليه بيأثر في سطر","fix":"تمرين أو نصيحة عملية للمدير يدرب عليها الفريق"}]}` }], 1500, true, true);
      const J = jsonOf(t);
      const items = (J?.items || []).slice(0, 5).map((x: any) => ({ issue: String(x.issue || '').slice(0, 200), count: Math.max(1, Math.round(+x.count || 1)), why: String(x.why || '').slice(0, 300), fix: String(x.fix || '').slice(0, 300) })).sort((a: any, b: any) => b.count - a.count);
      return out(200, { n: rows.length, avg, crit, items });
    }
    // ===== مكالمة صوتية حية =====
    if (action === 'live_token' || action === 'live_prep') {
      if (!gkey) return out(200, { error: 'المكالمة الصوتية الحية محتاجة مفتاح Gemini في Supabase' });
      const mode = b.mode === 'exam' ? 'exam' : 'roleplay';
      const L = await liveModels(gkey);
      const model = (c.live_model && L.includes(c.live_model)) ? c.live_model : L[0];
      if (!model) return out(200, { error: 'حساب Gemini مفيهوش موديل للمكالمات الحية حاليًا' });
      // التجهيز: موقف محدد قبل المكالمة (الموظف يقراه الأول، والطرف التاني بيمثّله بالظبط)
      let brief: any = b.brief && typeof b.brief === 'object' ? b.brief : null;
      if (action === 'live_prep' && mode !== 'exam') {
        try {
          const t0 = await llm([{ role: 'system', content: base }, { role: 'user', content: `جهّز موقف محاكاة واحد واقعي لمكالمة تدريب: ${SCEN[role]}${topic ? '\nالموقف يركز على: ' + topic : ''}
اختار موقف مختلف كل مرة (رقم عشوائي: ${Math.floor(Math.random() * 1000)}). رجّع JSON بس بالشكل ده، وكل حاجة بالعامية المصرية وقصيرة:
{"title":"عنوان الموقف في 4 كلمات","persona":"مين اللي هتكلمه في سطر (اسم وهمي وصفته)","situation":"الموقف في سطرين","hidden":"اللي الطرف التاني مخبيه أو اعتراضه الحقيقي (للممثل بس)","goals":["هدف 1","هدف 2","هدف 3"],"criteria":["معيار تقييم 1","معيار 2","معيار 3","معيار 4"],"tip":"نصيحة قبل ما تبدأ في سطر"}` }], 900, true, true);
          const J = jsonOf(t0);
          if (J?.situation) brief = { title: String(J.title || '').slice(0, 80), persona: String(J.persona || '').slice(0, 200), situation: String(J.situation || '').slice(0, 500), hidden: String(J.hidden || '').slice(0, 400), goals: (J.goals || []).slice(0, 4).map((x: any) => String(x).slice(0, 160)), criteria: (J.criteria || []).slice(0, 5).map((x: any) => String(x).slice(0, 120)), tip: String(J.tip || '').slice(0, 200) };
        } catch (_) { brief = null; }
      }
      if (mode === 'exam' && !brief) brief = { title: 'امتحان شفوي', persona: 'ممتحن من الإدارة', situation: `هتتسأل 5 أسئلة عملية من منهج الشركة${topic ? ' عن: ' + topic : ''}، سؤال ورا التاني. جاوب بصوتك وخد وقتك.`, goals: ['جاوب من المنهج بالظبط', 'استخدم الجمل الجاهزة اللي اتعلمتها', 'خلّي إجابتك واضحة ومختصرة'], criteria: ['صحة الإجابة', 'الالتزام بالمنهج', 'الوضوح', 'الثقة'], tip: 'لو مش متأكد، قول اللي تعرفه بثقة ومتسكتش.' };
      const voice = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede'].includes(b.voice) ? b.voice : 'Puck';
      const sys = mode === 'exam'
        ? base + `\n\nدي مكالمة صوتية: انت ممتحن. هتسأل الموظف 5 أسئلة من المنهج${topic ? ' عن: ' + topic : ''}، سؤال واحد كل مرة، وتستنى إجابته. متقولش الإجابة الصح ومتعلقش على الإجابة أثناء الامتحان غير بكلمة قصيرة زي "تمام، السؤال اللي بعده". اتكلم بالمصري، بجمل قصيرة وواضحة. ابدأ بترحيب قصير والسؤال الأول. بعد إجابة السؤال الخامس قول: "كده خلص الامتحان، اضغط إنهاء علشان تاخد تقييمك".`
        : base + `\n\nدي مكالمة صوتية محاكاة: ${SCEN[role]}${topic ? '\nالموقف يركز على: ' + topic : ''}${brief ? `\nمثّل الموقف ده بالظبط:\nانت: ${brief.persona}\nالموقف: ${brief.situation}\nاللي في دماغك ومتقولوش على طول: ${brief.hidden || ''}` : ''}\nانت بتمثل الطرف التاني بس (مش المدرب). اتكلم بالمصري بشكل طبيعي وبجمل قصيرة زي المكالمة الحقيقية، ومتديش نصايح خلال المحاكاة. ابدأ انت الكلام أول ما المكالمة تبدأ.`;
      const t = await liveToken(gkey, model, sys, voice);
      if (!t.ok) return out(200, { error: 'معرفتش أبدأ المكالمة الحية: ' + String(t.j?.error?.message || t.status) });
      admin.from('ai_usage').insert({ tenant_id: me.tenant_id, user_id: me.id, model: 'gemini:' + model + ':live', prompt_tokens: 0, completion_tokens: 0 }).then(() => {}, () => {});
      return out(200, { token: t.j.name, model, locked: t.locked, setup: t.setup, brief, at: Date.now() });
    }

    const hist = (Array.isArray(b.messages) ? b.messages : []).slice(-40).map((m: any) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 2000) }));

    // ===== الامتحان =====
    if (action === 'exam_start') {
      const n = Math.min(10, Math.max(3, +b.count || 5));
      const t = await llm([{ role: 'system', content: base }, { role: 'user', content: `اعمل امتحان شفوي من ${n} أسئلة للموظف على المنهج${topic ? '، مركز على: ' + topic : ''}. الأسئلة تكون عملية (موقف وإزاي يتصرف، أو جملة يقولها)، مش حفظ. رجّع JSON بس بالشكل ده:
{"questions":[{"q":"السؤال بالعامية","ideal":"الإجابة النموذجية من المنهج في سطرين"}]}` }], 2500, true);
      const J = jsonOf(t); const Q = (J?.questions || []).filter((x: any) => x && x.q).slice(0, n).map((x: any) => ({ q: String(x.q).slice(0, 500), ideal: String(x.ideal || '').slice(0, 800) }));
      if (Q.length < 2) return out(200, { error: 'معرفتش أجهز الأسئلة، جرّب تاني' });
      const { data: row, error } = await admin.from('train_results').insert({ tenant_id: me.tenant_id, user_id: me.id, branch_id: me.branch_id, role, kind: 'exam', mode: b.voice ? 'voice' : 'text', topic: topic || null, details: { questions: Q } }).select('id').single();
      if (error) return out(200, { error: error.message });
      return out(200, { id: row.id, questions: Q.map((x: any) => ({ q: x.q })) });
    }
    if (action === 'exam_grade') {
      const { data: row } = await admin.from('train_results').select('*').eq('id', b.id).eq('user_id', me.id).eq('kind', 'exam').maybeSingle();
      if (!row) return out(200, { error: 'الامتحان مش موجود' });
      if (row.score != null) return out(200, { error: 'الامتحان ده اتقيّم قبل كده' });
      const Q = row.details?.questions || [], A = (Array.isArray(b.answers) ? b.answers : []).map((x: any) => String(x || '').slice(0, 1500));
      const t = await llm([{ role: 'system', content: base }, { role: 'user', content: `صحح امتحان الموظف. لكل سؤال قارن إجابته بالإجابة النموذجية من المنهج وادّي درجة من 10 (الإجابة الفاضية = 0)، وتعليق قصير، والإجابة الأحسن في جملة.
${Q.map((q: any, i: number) => `سؤال ${i + 1}: ${q.q}\nالنموذجية: ${q.ideal}\nإجابة الموظف: ${A[i] || '(مجاوبش)'}`).join('\n\n')}

رجّع JSON بس:
{"items":[{"score":0,"feedback":"","better":""}],"strengths":"نقط القوة في سطرين","improve":"نقط التحسين في سطرين","tip":"نصيحة واحدة يركز عليها"}` }], 3000, true);
      const J = jsonOf(t); if (!J?.items) return out(200, { error: 'معرفتش أصحح، جرّب تاني' });
      const items = Q.map((_: any, i: number) => { const x = J.items[i] || {}; return { score: Math.max(0, Math.min(10, Math.round(+x.score || 0))), feedback: String(x.feedback || ''), better: String(x.better || '') }; });
      const score = Math.round(items.reduce((s: number, x: any) => s + x.score, 0) / (items.length || 1) * 10);
      const details = { questions: Q, answers: A, items, strengths: String(J.strengths || ''), improve: String(J.improve || ''), tip: String(J.tip || '') };
      await admin.from('train_results').update({ score, details, finished_at: new Date().toISOString() }).eq('id', row.id);
      return out(200, { score, ...details });
    }

    // ===== تقييم المكالمة الحية: نتيجة منظمة وسريعة =====
    if (action === 'evaluate' && b.fmt === 'card') {
      const exam = b.mode === 'exam', bf = b.brief && typeof b.brief === 'object' ? b.brief : null;
      const crit: string[] = (bf?.criteria || []).slice(0, 5).map((x: any) => String(x).slice(0, 120));
      if (!crit.length) crit.push(...(exam ? ['صحة الإجابة', 'الالتزام بالمنهج', 'الوضوح', 'الثقة'] : ['الترحيب وفتح المكالمة', 'فهم العميل والرد على اعتراضه', 'الالتزام بمنهج الشركة', 'قفل المكالمة باتفاق واضح']));
      const t = await llm([{ role: 'system', content: base }, { role: 'user', content: `${exam ? 'ده امتحان شفوي بين الممتحن (assistant) والموظف (user)' : 'دي مكالمة تدريب (محاكاة) بين الموظف (user) والطرف التاني (assistant)'}${bf && !exam ? `\nالموقف: ${bf.situation}\nأهداف الموظف: ${(bf.goals || []).join('، ')}` : ''}:
${hist.map((m: any) => (m.role === 'user' ? 'الموظف: ' : (exam ? 'الممتحن: ' : 'الطرف التاني: ')) + m.content).join('\n')}

قيّم أداء الموظف مقارنة بمنهج الشركة، باختصار وبالعامية. رجّع JSON بس:
{"score":رقم من 0 لـ 10,"criteria":[${crit.map((x) => `{"name":${JSON.stringify(x)},"score":0}`).join(',')}],"good":["حاجة عملها صح","..."],"improve":[{"issue":"اللي محتاج يتحسن","better":"الجملة الأحسن اللي كان يقولها"}],"tip":"نصيحة واحدة للمرة الجاية","summary":"جملة واحدة تلخص الأداء"}
كل معيار درجته من 10. خلي good واللي improve من 1 لـ 3 عناصر بس.` }], 1800, true, true);
      const J = jsonOf(t); if (!J) return out(200, { error: 'معرفتش أقيّم المكالمة، دوس «إعادة التقييم»' });
      const n10 = (v: any) => Math.max(0, Math.min(10, Math.round((+v || 0) * 10) / 10));
      const card = { score: Math.round(n10(J.score) * 10), criteria: (J.criteria || []).slice(0, 5).map((x: any, i: number) => ({ name: String(x?.name || crit[i] || '').slice(0, 120), score: n10(x?.score) })), good: (J.good || []).slice(0, 3).map((x: any) => String(x).slice(0, 300)), improve: (J.improve || []).slice(0, 3).map((x: any) => ({ issue: String(x?.issue || x || '').slice(0, 300), better: String(x?.better || '').slice(0, 300) })), tip: String(J.tip || '').slice(0, 300), summary: String(J.summary || '').slice(0, 300) };
      const md = `## الدرجة: ${card.score / 10} من 10\n${card.summary}\n## اللي عمله صح\n${card.good.map((x: string) => '- ' + x).join('\n')}\n## اللي محتاج يتحسن\n${card.improve.map((x: any) => '- ' + x.issue + (x.better ? ' — الأحسن: ' + x.better : '')).join('\n')}\n## نصيحة\n${card.tip}`;
      if (hist.filter((h: any) => h.role === 'user').length) {
        await admin.from('train_results').insert({ tenant_id: me.tenant_id, user_id: me.id, branch_id: me.branch_id, role, kind: 'live', mode: exam ? 'exam' : 'roleplay', topic: topic || bf?.title || null, score: card.score, details: { feedback: md, card, brief: bf, transcript: hist }, finished_at: new Date().toISOString() });
      }
      return out(200, { reply: md, score: card.score, card });
    }

    // ===== درس / محاكاة / تقييم / سؤال =====
    let msgs: any[];
    if (action === 'lesson') msgs = [{ role: 'system', content: base }, { role: 'user', content: `اعملي درس تدريبي النهارده (حوالي 5 دقايق قراية) بالعناوين دي:
## الفكرة الأساسية
## الطريقة الصح خطوة بخطوة
## جمل وعبارات جاهزة أقولها (من المنهج)
## أخطاء شائعة لازم أتجنبها
## تمرين سريع: 3 أسئلة اختيار من متعدد (والإجابة الصح في الآخر)
${topic ? 'ركّز على: ' + topic : 'اختار موضوع مهم من المنهج.'}` }];
    else if (action === 'roleplay') msgs = [{ role: 'system', content: base + '\n\nدلوقتي هنعمل محاكاة: ' + SCEN[role] + '\nانت بتمثل الطرف التاني بس (مش المدرب). رد في سطر أو اتنين بس كل مرة، ومتديش نصايح خلال المحاكاة. ابدأ انت أول جملة لو مفيش رسايل.' }, ...(hist.length ? hist : [{ role: 'user', content: 'ابدأ المحاكاة' }])];
    else if (action === 'evaluate') {
      const exam = b.mode === 'exam';
      msgs = [{ role: 'system', content: base }, { role: 'user', content: `${exam ? 'ده امتحان شفوي بين الممتحن (assistant) والموظف (user)' : 'دي محادثة تدريب (محاكاة) بين الموظف (user) والطرف التاني (assistant)'}:
${hist.map((m: any) => (m.role === 'user' ? 'الموظف: ' : (exam ? 'الممتحن: ' : 'الطرف التاني: ')) + m.content).join('\n')}

قيّم أداء الموظف مقارنة بمنهج الشركة. أول سطر لازم يكون بالظبط: SCORE: رقم من 0 لـ 10
وبعده:
## اللي عمله صح
## اللي محتاج يتحسن (مع الجملة الأحسن اللي كان يقولها)
## نصيحة واحدة يركز عليها المرة الجاية` }];
    }
    else msgs = [{ role: 'system', content: base + '\nجاوب على سؤال الموظف عن الشغل بناء على المنهج.' }, ...hist];
    // موديلات التفكير بتصرف جزء من الحد في التفكير، فالحد القليل كان بيرجّع رد فاضي في المحاكاة
    let txt = await llm(msgs, action === 'roleplay' ? 2500 : 4000);
    let score: number | null = null;
    if (action === 'evaluate') {
      const m = txt.match(/SCORE\s*[:：]\s*(\d+(?:\.\d+)?)/i) || txt.match(/(\d+(?:\.\d+)?)\s*(?:\/|من)\s*10/);
      if (m) score = Math.max(0, Math.min(100, Math.round(+m[1] * 10)));
      txt = txt.replace(/^.*SCORE\s*[:：].*$/im, '').trim();
      txt = (score != null ? `## الدرجة: ${score / 10} من 10\n` : '') + txt;
      if (hist.filter((h: any) => h.role === 'user').length) {
        await admin.from('train_results').insert({ tenant_id: me.tenant_id, user_id: me.id, branch_id: me.branch_id, role, kind: b.source === 'live' ? 'live' : 'roleplay', mode: b.mode === 'exam' ? 'exam' : 'roleplay', topic: topic || null, score, details: { feedback: txt, transcript: hist }, finished_at: new Date().toISOString() });
      }
    }
    return out(200, { reply: txt, score });
  } catch (e) { return out(200, { error: String((e as Error).message || e) }); }
});
