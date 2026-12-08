// الأنوار — قراءة ردود المساعد بصوت طبيعي (Gemini TTS)
// بيرجع صوت PCM 16-bit mono (base64) والمتصفح بيشغله. مفتاح Gemini بيفضل على السيرفر بس.
import { createClient } from 'npm:@supabase/supabase-js@2';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-hook', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const GB = 'https://generativelanguage.googleapis.com/v1beta';
const VOICES = ['Kore', 'Puck', 'Charon', 'Aoede', 'Fenrir', 'Leda', 'Orus', 'Zephyr'];
let TTS_CACHE: { at: number; list: string[] } | null = null;

async function ttsModels(gkey: string): Promise<string[]> {
  if (TTS_CACHE && Date.now() - TTS_CACHE.at < 3600_000) return TTS_CACHE.list;
  const all: any[] = []; let tok = '';
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${GB}/models?pageSize=200${tok ? '&pageToken=' + tok : ''}`, { headers: { 'x-goog-api-key': gkey } });
    const j = await r.json().catch(() => ({})); all.push(...(j.models || [])); tok = j.nextPageToken || ''; if (!tok) break;
  }
  const L = all.filter((m) => /tts/i.test(m.name) && (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, ''));
  // الأسرع الأول (flash)، والأحدث قبل الأقدم
  const rank = (n: string) => (/flash/.test(n) ? 0 : /pro/.test(n) ? 2 : 1);
  L.sort((a, b) => rank(a) - rank(b) || b.localeCompare(a, 'en', { numeric: true }));
  TTS_CACHE = { at: Date.now(), list: L };
  return L;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL')!, anon = Deno.env.get('SUPABASE_ANON_KEY')!, auth = req.headers.get('Authorization') || '';
    const gkey = Deno.env.get('GEMINI_API_KEY');
    if (!gkey) return out(200, { error: 'no_key' });
    const admin0 = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    // فحص داخلي من قاعدة البيانات (بالسر الداخلي): بيجرب التوليد ويرجع الحالة بس
    const hook = req.headers.get('x-hook');
    if (hook) {
      const { data: cfg } = await admin0.rpc('push_cfg');
      if (!cfg?.hook || hook !== cfg.hook) return out(403, { error: 'forbidden' });
      const L = await ttsModels(gkey); const t0 = Date.now();
      const r = L[0] ? await fetch(`${GB}/models/${L[0]}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': gkey, 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: 'أهلًا، معاك مساعد الأنوار.' }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } } }) }) : null;
      const j = r ? await r.json().catch(() => ({})) : {};
      const part = (j?.candidates?.[0]?.content?.parts || []).find((p: any) => p?.inlineData?.data);
      return out(200, { models: L.slice(0, 6), ok: !!part, bytes: part ? part.inlineData.data.length : 0, mime: part?.inlineData?.mimeType || null, ms: Date.now() - t0, err: part ? null : JSON.stringify(j).slice(0, 300) });
    }
    const db = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: u } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
    if (!u?.user) return out(401, { error: 'سجّل دخول الأول' });
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const { data: me } = await admin.from('profiles').select('id,active').eq('id', u.user.id).single();
    if (!me?.active) return out(403, { error: 'حسابك مش مفعّل' });

    const b = await req.json().catch(() => ({}));
    const text = String(b.text || '').replace(/\s+/g, ' ').trim().slice(0, 1800);
    if (!text) return out(200, { error: 'empty' });
    const voice = VOICES.includes(b.voice) ? b.voice : 'Kore';
    const models = await ttsModels(gkey);
    if (!models.length) return out(200, { error: 'no_model' });

    let lastErr = '';
    for (const model of models.slice(0, 3)) {
      const r = await fetch(`${GB}/models/${model}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': gkey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'اقرا الكلام ده بصوت طبيعي وواضح باللهجة المصرية، من غير ما تزود أو تشيل أي كلمة:\n' + text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
        }),
      });
      const j = await r.json().catch(() => ({}));
      const part = (j?.candidates?.[0]?.content?.parts || []).find((p: any) => p?.inlineData?.data);
      if (r.ok && part) {
        const mt = String(part.inlineData.mimeType || '');
        const rate = +((mt.match(/rate=(\d+)/) || [])[1] || 24000);
        return out(200, { audio: part.inlineData.data, rate, mime: mt, model });
      }
      lastErr = (j?.error?.message || ('HTTP ' + r.status)).slice(0, 200);
    }
    return out(200, { error: 'tts_failed', detail: lastErr });
  } catch (e) {
    return out(200, { error: 'tts_failed', detail: String((e as Error)?.message || e).slice(0, 200) });
  }
});
