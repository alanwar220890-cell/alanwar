import { createClient } from 'npm:@supabase/supabase-js@2';

// إدارة الشركات المشتركة — لصاحب البرنامج بس
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const out = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return out(405, { error: 'POST only' });
  const url = Deno.env.get('SUPABASE_URL')!;
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const auth = req.headers.get('Authorization') || '';
  const { data: who, error: we } = await admin.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
  if (we || !who?.user) return out(401, { error: 'سجّل دخول الأول' });
  const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: isPlat } = await asUser.rpc('is_platform');
  if (isPlat !== true) return out(403, { error: 'الإجراء ده لصاحب البرنامج بس' });
  const { data: me } = await admin.from('profiles').select('id,tenant_id').eq('id', who.user.id).single();
  let b: any;
  try { b = await req.json(); } catch { return out(400, { error: 'طلب غير صحيح' }); }
  const pw = String(b.password || '');
  const log = (row_id: string, action: string, data: unknown) => admin.from('audit_log').insert({ tenant_id: me!.tenant_id, user_id: me!.id, table_name: 'tenants', row_id, action, new_data: data });
  const pwErr = (m: string) => /weak|short/i.test(m) ? 'كلمة السر ضعيفة، خليها أطول وفيها حروف وأرقام' : m;

  if (b.action === 'create_tenant') {
    const name = String(b.name || '').trim();
    const email = String(b.admin_email || '').trim().toLowerCase();
    const aname = String(b.admin_name || '').trim();
    const bname = String(b.branch_name || '').trim() || 'الفرع الرئيسي';
    if (name.length < 2) return out(400, { error: 'اكتب اسم الشركة' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return out(400, { error: 'اكتب إيميل صحيح للمدير' });
    if (aname.length < 3) return out(400, { error: 'اكتب اسم المدير' });
    if (pw.length < 8) return out(400, { error: 'كلمة السر لازم تكون 8 حروف أو أرقام على الأقل' });
    const num = (v: unknown) => (v === '' || v == null) ? null : Number(v);
    const exp = b.expires_at ? String(b.expires_at) : null;
    const { data: t, error: te } = await admin.from('tenants').insert({
      name, brand: { name, full: String(b.full_name || '').trim() || ('شركة ' + name) },
      expires_at: exp, max_branches: num(b.max_branches), max_users: num(b.max_users), price: num(b.price),
      contact_name: aname, contact_phone: String(b.contact_phone || '').trim() || null, notes: String(b.notes || '').trim() || null,
    }).select('id').single();
    if (te || !t) return out(400, { error: te?.message || 'الشركة متسجلتش' });
    const undo = async (uid?: string) => {
      if (uid) await admin.auth.admin.deleteUser(uid);
      await admin.from('branches').delete().eq('tenant_id', t.id);
      await admin.from('tenants').delete().eq('id', t.id);
    };
    const { data: br, error: be } = await admin.from('branches').insert({ tenant_id: t.id, name: bname }).select('id').single();
    if (be || !br) { await undo(); return out(400, { error: 'الفرع متسجلش: ' + (be?.message || '') }); }
    const { data: c, error: ue } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true, user_metadata: { full_name: aname }, app_metadata: { tenant_id: t.id } });
    if (ue || !c?.user) { await undo(); return out(400, { error: /already|registered|exists/i.test(ue?.message || '') ? 'الإيميل ده عليه حساب قبل كده' : pwErr(ue?.message || 'الحساب متعملش') }); }
    const { error: pe } = await admin.from('profiles').update({ tenant_id: t.id, full_name: aname, role: 'system_admin', active: true, branch_id: br.id }).eq('id', c.user.id);
    if (pe) { await undo(c.user.id); return out(400, { error: 'بيانات المدير متسجلتش: ' + pe.message }); }
    await log(t.id, 'CREATE_TENANT', { name, admin_email: email, branch: bname, expires_at: exp });
    return out(200, { ok: true, tenant_id: t.id, admin_id: c.user.id });
  }

  if (b.action === 'set_admin_password') {
    if (pw.length < 8) return out(400, { error: 'كلمة السر لازم تكون 8 حروف أو أرقام على الأقل' });
    const { data: t } = await admin.from('profiles').select('id,tenant_id,full_name,role').eq('id', String(b.user_id || '')).single();
    if (!t || t.tenant_id !== b.tenant_id || t.role !== 'system_admin') return out(404, { error: 'المدير ده مش موجود في الشركة دي' });
    if (t.tenant_id === me!.tenant_id) return out(400, { error: 'لحسابات شركتك استخدم شاشة المستخدمين' });
    const { error } = await admin.auth.admin.updateUserById(t.id, { password: pw });
    if (error) return out(400, { error: pwErr(error.message) });
    await log(String(b.tenant_id), 'SET_ADMIN_PASSWORD', { user: t.full_name });
    return out(200, { ok: true });
  }

  return out(400, { error: 'إجراء غير معروف' });
});
