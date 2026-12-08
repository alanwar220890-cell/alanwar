// فحص داخلي للمكالمة الحية: بيعمل مكالمة كاملة من السيرفر ويرجّع إيه اللي حصل (محمي بالسر الداخلي)
import { createClient } from 'npm:@supabase/supabase-js@2';
const GB = 'https://generativelanguage.googleapis.com/v1beta';
const out = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
async function models(gkey: string) {
  const all: any[] = []; let tok = '';
  for (let i = 0; i < 5; i++) { const r = await fetch(`${GB}/models?pageSize=200${tok ? '&pageToken=' + tok : ''}`, { headers: { 'x-goog-api-key': gkey } }); const j = await r.json().catch(() => ({})); all.push(...(j.models || [])); tok = j.nextPageToken || ''; if (!tok) break; }
  return all;
}
Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: cfg } = await admin.rpc('push_cfg');
  if (!cfg?.hook || req.headers.get('x-hook') !== cfg.hook) return new Response('forbidden', { status: 403 });
  const gkey = Deno.env.get('GEMINI_API_KEY')!; const b = await req.json().catch(() => ({}));
  const all = await models(gkey);
  const live = all.filter((m) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent')).map((m) => String(m.name).replace(/^models\//, ''));
  const model = b.model || live[0];
  // صوت بشري للاختبار: جملة عربي من TTS
  let speech: string | null = null, srate = 24000, ttsErr = '';
  const tts = all.filter((m) => /tts/i.test(m.name) && (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, ''));
  for (const tm of tts.slice(0, 3)) {
    const r = await fetch(`${GB}/models/${tm}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': gkey, 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: 'أهلا يا فندم، أنا عايز أشتري موبايل بالتقسيط، المقدم كام؟' }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } } }) });
    const j = await r.json().catch(() => ({})); const p = (j?.candidates?.[0]?.content?.parts || []).find((x: any) => x?.inlineData?.data);
    if (p) { speech = p.inlineData.data; srate = +((/rate=(\d+)/.exec(p.inlineData.mimeType || '') || [])[1] || 24000); break; } else ttsErr = tm + ':' + r.status;
  }
  const now = Date.now();
  const setup = { model: 'models/' + model, generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } }, systemInstruction: { parts: [{ text: 'انت عميل مصري بتشتري موبايل بالتقسيط. اتكلم بالمصري بجمل قصيرة.' }] }, inputAudioTranscription: {}, outputAudioTranscription: {} };
  const tr = await fetch(`${GB}/auth_tokens`, { method: 'POST', headers: { 'x-goog-api-key': gkey, 'Content-Type': 'application/json' }, body: JSON.stringify({ uses: 1, expireTime: new Date(now + 600000).toISOString(), newSessionExpireTime: new Date(now + 120000).toISOString(), bidiGenerateContentSetup: setup }) });
  const tj = await tr.json().catch(() => ({}));
  if (!tj.name) return out({ model, token_err: tj });
  const log: string[] = []; const st = { audioParts: 0, audioBytes: 0, mimes: new Set<string>(), outTr: '', inTr: '', turns: 0 };
  const ws = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=' + encodeURIComponent(tj.name));
  let phase = 0;
  const done = new Promise<void>((res) => {
    const to = setTimeout(() => { log.push('timeout'); res(); }, 40000);
    ws.onopen = () => { log.push('open'); ws.send(JSON.stringify({ setup })); };
    ws.onerror = (e: any) => log.push('error ' + (e?.message || ''));
    ws.onclose = (e) => { log.push('close ' + e.code + ' ' + e.reason); clearTimeout(to); res(); };
    ws.onmessage = async (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : await new Response(ev.data).text();
      let m: any; try { m = JSON.parse(raw); } catch { log.push('nonjson'); return; }
      if (m.setupComplete) { log.push('setupComplete'); ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'ابدأ المكالمة' }] }], turnComplete: true } })); return; }
      const sc = m.serverContent; if (!sc) { log.push('other ' + Object.keys(m).join(',')); return; }
      for (const p of (sc.modelTurn?.parts || [])) if (p.inlineData) { st.audioParts++; st.audioBytes += p.inlineData.data.length * 0.75; st.mimes.add(p.inlineData.mimeType); }
      if (sc.outputTranscription?.text) st.outTr += sc.outputTranscription.text;
      if (sc.inputTranscription?.text) st.inTr += sc.inputTranscription.text;
      if (sc.turnComplete) {
        st.turns++; log.push('turnComplete ' + st.turns);
        if (phase === 0 && speech) {
          phase = 1;
          // ابعت الصوت كأنه مايك: قطع صغيرة بنفس شكل المتصفح، وبعدين سكوت
          const u = Uint8Array.from(atob(speech), (c) => c.charCodeAt(0));
          const chunk = Math.floor(srate * 2 * 0.25);
          for (let i = 0; i < u.length; i += chunk) { const s = u.subarray(i, i + chunk); let bin = ''; for (let k = 0; k < s.length; k++) bin += String.fromCharCode(s[k]); ws.send(JSON.stringify({ realtimeInput: { audio: { data: btoa(bin), mimeType: 'audio/pcm;rate=' + srate } } })); await new Promise((z) => setTimeout(z, 60)); }
          const sil = new Uint8Array(Math.floor(srate * 2 * 0.25)); let sb = ''; for (let k = 0; k < sil.length; k++) sb += '\0';
          for (let i = 0; i < 12; i++) { ws.send(JSON.stringify({ realtimeInput: { audio: { data: btoa(sb), mimeType: 'audio/pcm;rate=' + srate } } })); await new Promise((z) => setTimeout(z, 250)); }
          log.push('sent speech ' + u.length);
        } else if (phase === 1) { ws.close(); }
      }
    };
  });
  await done; try { ws.close(); } catch { /* */ }
  return out({ model, live: live.slice(0, 6), tts_ok: !!speech, ttsErr, srate, log, audioParts: st.audioParts, audioBytes: st.audioBytes, mimes: [...st.mimes], outTr: st.outTr.slice(0, 400), inTr: st.inTr.slice(0, 300), turns: st.turns });
});
