// تسويق فيسبوك: صيغ مختلفة للكابشن لكل جروب (علشان فيسبوك ميعتبرهاش سبام)،
// والنشر الأوتوماتيك على صفحة الشركة وإنستجرام بالطريقة الرسمية (Graph API).
import { createClient } from 'npm:@supabase/supabase-js@2';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const out = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const GB = 'https://generativelanguage.googleapis.com/v1beta';
const FB = 'https://graph.facebook.com/v21.0';
function jsonOf(t: string): any { try { return JSON.parse(t); } catch { const m = t.match(/\{[\s\S]*\}/); if (m) { try { return JSON.parse(m[0]); } catch { /* */ } } } return null; }
async function flashModels(gkey: string): Promise<string[]> {
  try {
    const r = await fetch(`${GB}/openai/models`, { headers: { Authorization: `Bearer ${gkey}` } });
    const j = await r.json();
    const ids: string[] = (j?.data || []).map((x: any) => String(x.id || '').replace(/^models\//, ''))
      .filter((x: string) => /flash/i.test(x) && !/image|tts|audio|live|embed|vision|thinking|exp|preview|transcribe|translate|robotics/i.test(x));
    const ver = (x: string) => parseFloat((x.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
    ids.sort((a, b) => ver(b) - ver(a) || (/lite/.test(a) ? 1 : 0) - (/lite/.test(b) ? 1 : 0));
    return ids.slice(0, 8);
  } catch { return []; }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL')!, anon = Deno.env.get('SUPABASE_ANON_KEY')!, auth = req.headers.get('Authorization') || '';
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const db = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: u } = await db.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
    if (!u?.user) return out(401, { error: 'سجّل دخول الأول' });
    const { data: me } = await admin.from('profiles').select('id,tenant_id,role,active').eq('id', u.user.id).single();
    if (!me?.active) return out(403, { error: 'حسابك مش مفعّل' });
    const P: string[] = (await db.rpc('my_perms')).data || [];
    const can = (p: string) => me.role === 'system_admin' || P.includes(p);
    if (!can('fbm.use') && !can('fbm.manage')) return out(403, { error: 'مش مسموح لك' });
    const b = await req.json().catch(() => ({}));
    // مفاتيح صفحة الفيسبوك في الأسرار تخص شركة صاحب البرنامج بس — الشركات المأجّرة متنشرش على صفحته
    const { data: pa } = await admin.from('platform_admins').select('user_id').limit(1);
    const { data: op } = pa && pa.length ? await admin.from('profiles').select('tenant_id').eq('id', pa[0].user_id).single() : { data: null };
    const own = !!op && op.tenant_id === me.tenant_id;
    const pid = own ? Deno.env.get('FB_PAGE_ID') : undefined, ptok = own ? Deno.env.get('FB_PAGE_TOKEN') : undefined, ig = own ? Deno.env.get('IG_USER_ID') : undefined;

    if (b.action === 'page_status') return out(200, { page: !!(pid && ptok), ig: !!(ig && ptok) });

    // ===== صيغ مختلفة للكابشن =====
    if (b.action === 'variants') {
      const gkey = Deno.env.get('GEMINI_API_KEY');
      if (!gkey) return out(200, { error: 'مفيش مفتاح Gemini في Supabase' });
      const cap = String(b.caption || '').slice(0, 2500), n = Math.min(30, Math.max(1, +b.n || 5));
      if (!cap.trim()) return out(200, { error: 'اكتب الكابشن الأول' });
      const { data: tn } = await admin.from('tenants').select('name,brand').eq('id', me.tenant_id).single();
      const coName = (tn?.brand as any)?.name || tn?.name || 'الشركة';
      const prompt = `ده كابشن إعلان لشركة "${coName}" للبيع بالتقسيط في مصر:
"""${cap}"""
اكتب ${n} صيغ مختلفة منه بالعامية المصرية، علشان يتنشر في ${n} جروب فيسبوك من غير ما يبان إنه نفس البوست المتكرر.
القواعد: نفس المعنى والعرض والأسعار والأرقام والتليفونات واللينكات بالظبط من غير أي تغيير، غيّر الترتيب والكلمات وأول سطر والإيموجي بس. متخترعش عروض أو أسعار. خلي كل صيغة قريبة في الطول من الأصلي.
رجّع JSON بس بالشكل ده: {"v":["...","..."]}`;
      const ML = [...new Set(['gemini-3.8-flash', ...(await flashModels(gkey))])];
      let last = '';
      for (const m of ML) {
        const r = await fetch(`${GB}/openai/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${gkey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m, messages: [{ role: 'user', content: prompt }], max_tokens: 8000, reasoning_effort: 'low', response_format: { type: 'json_object' } }) });
        const j0 = await r.json().catch(() => ({})); const j = Array.isArray(j0) ? j0[0] : j0;
        if (!r.ok) { last = String(j?.error?.message || r.status); continue; }
        const J = jsonOf(j.choices?.[0]?.message?.content || '');
        const V = (J?.v || []).map((x: any) => String(x || '').trim()).filter((x: string) => x.length > 10).slice(0, n);
        await admin.from('ai_usage').insert({ tenant_id: me.tenant_id, user_id: me.id, model: 'gemini:' + m + ':fb', prompt_tokens: j.usage?.prompt_tokens || 0, completion_tokens: j.usage?.completion_tokens || 0 }).then(() => {}, () => {});
        if (V.length) return out(200, { v: V });
      }
      return out(200, { error: /quota|exhausted/i.test(last) ? 'الحد اليومي المجاني للذكاء الاصطناعي خلص، هيتنشر بالكابشن الأصلي' : 'معرفتش أكتب صيغ مختلفة دلوقتي' });
    }

    // ===== النشر الأوتوماتيك على صفحة الشركة / إنستجرام =====
    if (b.action === 'page') {
      if (!can('fbm.manage')) return out(403, { error: 'النشر على صفحة الشركة للمدير بس' });
      if (!own) return out(200, { error: 'النشر الأوتوماتيك على صفحة فيسبوك لشركتك لسه مش متاح — كلّم صاحب البرنامج علشان يربطها.' });
      if (!pid || !ptok) return out(200, { error: 'صفحة الشركة لسه متربطتش. حط FB_PAGE_ID و FB_PAGE_TOKEN في أسرار Supabase.' });
      const { data: po } = await admin.from('fb_posts').select('*').eq('id', b.post_id).eq('tenant_id', me.tenant_id).single();
      if (!po) return out(200, { error: 'البوست مش موجود' });
      const caption = String(b.caption || po.caption);
      const photos: string[] = po.photos || [];
      const urls: string[] = [];
      for (const p of photos.slice(0, 10)) { const s = await admin.storage.from('fb-media').createSignedUrl(p, 3600); if (s.data?.signedUrl) urls.push(s.data.signedUrl); }
      const res: any = {};
      // فيسبوك
      try {
        if (!urls.length) {
          const r = await fetch(`${FB}/${pid}/feed`, { method: 'POST', body: new URLSearchParams({ message: caption, access_token: ptok }) }); const j = await r.json();
          if (!r.ok) throw new Error(j?.error?.message || r.status); res.fb = j.id;
        } else if (urls.length === 1) {
          const r = await fetch(`${FB}/${pid}/photos`, { method: 'POST', body: new URLSearchParams({ url: urls[0], caption, access_token: ptok }) }); const j = await r.json();
          if (!r.ok) throw new Error(j?.error?.message || r.status); res.fb = j.post_id || j.id;
        } else {
          const ids: string[] = [];
          for (const x of urls) { const r = await fetch(`${FB}/${pid}/photos`, { method: 'POST', body: new URLSearchParams({ url: x, published: 'false', access_token: ptok }) }); const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || r.status); ids.push(j.id); }
          const fd = new URLSearchParams({ message: caption, access_token: ptok }); ids.forEach((id, i) => fd.append(`attached_media[${i}]`, JSON.stringify({ media_fbid: id })));
          const r = await fetch(`${FB}/${pid}/feed`, { method: 'POST', body: fd }); const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || r.status); res.fb = j.id;
        }
      } catch (e) { res.fb_err = String((e as Error).message || e); }
      // إنستجرام (محتاج صورة)
      if (ig && urls.length) {
        try {
          let cid = '';
          if (urls.length === 1) {
            const r = await fetch(`${FB}/${ig}/media`, { method: 'POST', body: new URLSearchParams({ image_url: urls[0], caption, access_token: ptok }) }); const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || r.status); cid = j.id;
          } else {
            const ch: string[] = [];
            for (const x of urls) { const r = await fetch(`${FB}/${ig}/media`, { method: 'POST', body: new URLSearchParams({ image_url: x, is_carousel_item: 'true', access_token: ptok }) }); const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || r.status); ch.push(j.id); }
            const r = await fetch(`${FB}/${ig}/media`, { method: 'POST', body: new URLSearchParams({ media_type: 'CAROUSEL', children: ch.join(','), caption, access_token: ptok }) }); const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || r.status); cid = j.id;
          }
          await new Promise((z) => setTimeout(z, 4000));
          const r = await fetch(`${FB}/${ig}/media_publish`, { method: 'POST', body: new URLSearchParams({ creation_id: cid, access_token: ptok }) }); const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || r.status); res.ig = j.id;
        } catch (e) { res.ig_err = String((e as Error).message || e); }
      }
      await admin.from('fb_posts').update({ page_post: { ...res, at: new Date().toISOString() } }).eq('id', po.id);
      return out(200, res);
    }
    return out(200, { error: 'طلب غير معروف' });
  } catch (e) { return out(200, { error: String((e as Error).message || e) }); }
});
