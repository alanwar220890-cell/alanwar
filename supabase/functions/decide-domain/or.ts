// الأنوار — بحوث العمليات لقرارات البنود (نسخة مختصرة من محرك القرار)
export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const r2 = (x: number) => Math.round(x * 100) / 100;
const r0 = (x: number) => Math.round(x);

// مولّد أرقام عشوائية ثابت البذرة علشان النتايج تتكرر
export function rng(seed = 42) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function gauss(R: () => number) { const u = Math.max(1e-9, R()), v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

export function instCalc(f: number, m: number, r: number, method: string) {
  if (f <= 0 || m < 1) return null;
  if (method === 'flat') { const t = f * (1 + r / 100 * m / 12); return { inst: t / m, total: t }; }
  const q = r / 1200, i = q > 0 ? f * q / (1 - Math.pow(1 + q, -m)) : f / m; return { inst: i, total: i * m };
}
export type DealCtx = { price: number; rate: number; method: string; income: number; obligations: number; points: number; pdMax?: number; maxMonths?: number; minDownPct?: number; maxInst?: number | null; coef?: number[] };
export type DealOpt = { downPct: number; months: number; rate: number; guarantor: boolean; salary: boolean; src?: string };
// معاملات النموذج (تقديرات أولية بتتظبط على بيانات الشركة مع الوقت)
export const DEAL_COEF = [-3.2, 0.045, 4.0, 0.03, 1.5, 0.5, 0.4];
export function dealEval(o: DealOpt, c: DealCtx) {
  const k = c.coef || DEAL_COEF;
  const down = c.price * o.downPct / 100, fin = c.price - down, ic = instCalc(fin, o.months, o.rate, c.method);
  if (!ic) return null;
  const dti = c.income > 0 ? (c.obligations + ic.inst) / c.income : 9;
  const z = k[0] + k[1] * c.points + k[2] * Math.max(0, dti - 0.30) + k[3] * (o.months - 12) - k[4] * (o.downPct / 100) - (o.guarantor ? k[5] : 0) - (o.salary ? k[6] : 0);
  const pd = 1 / (1 + Math.exp(-z));
  const acc = clamp(1 - 1.4 * Math.max(0, o.downPct / 100 - 0.15) - (o.guarantor ? 0.08 : 0) - (o.salary ? 0.05 : 0) - 0.8 * Math.max(0, ic.inst / Math.max(1, c.income) - 0.25) + 0.5 * (c.rate > 0 ? (c.rate - o.rate) / c.rate : 0), 0.2, 1);
  const cap = clamp(0.42 - c.points / 500, 0.2, 0.4);
  const why: string[] = [];
  if (dti > cap) why.push(`نسبة الالتزام ${Math.round(dti * 100)}% أعلى من الحد الآمن ${Math.round(cap * 100)}%`);
  if (pd > (c.pdMax ?? 0.25)) why.push(`احتمال التعثر ${Math.round(pd * 100)}% أعلى من المسموح ${Math.round((c.pdMax ?? 0.25) * 100)}%`);
  if (c.maxInst && ic.inst > c.maxInst) why.push(`القسط أعلى من أقصى قسط آمن ${c.maxInst}`);
  if (o.downPct < (c.minDownPct ?? 0)) why.push('المقدم أقل من الحد الأدنى');
  return { ...o, down: r0(down), financed: r0(fin), inst: r2(ic.inst), total: r0(ic.total + down), dti: r2(dti), cap: r2(cap), pd: r2(pd), acc: r2(acc), ok: why.length === 0, why };
}
// ================= 5) قرارات البنود: أفكار ← محاكاة مونت كارلو ← ترتيب متعدد المعايير ← أفضل 3 + أفضل مجموعة =================
// كل بديل له أثر غير مؤكد (أقل/متوقع/أعلى). بنعمل آلاف السيناريوهات بنفس الأرقام العشوائية لكل البدائل (مقارنة عادلة)،
// ونحسب: العائد المتوقع، أسوأ 10%، احتمال الخسارة، احتمال إنه يطلع الأحسن، ونستبعد البدائل المغلوبة (أضعف في كل المعايير).
export type Tri = { lo: number; mode: number; hi: number };
export function triS(R: () => number, t: Tri) {
  const a = Math.min(t.lo, t.mode, t.hi), c = Math.max(t.lo, t.mode, t.hi), b = clamp(t.mode, a, c);
  if (c - a < 1e-9) return b;
  const u = R(), f = (b - a) / (c - a);
  return u < f ? a + Math.sqrt(u * (c - a) * (b - a)) : c - Math.sqrt((1 - u) * (c - a) * (c - b));
}
export type OptAlt = {
  id: string; title: string; type: 'impact' | 'deal';
  metric?: string; impact?: Tri; cost_once: number; cost_month: number; effort_days: number; delay_days: number; risk: number; cust: number; conflicts: string[];
  acc?: Tri; pd_mult?: Tri; visit?: boolean; reject?: boolean; profit?: number; exposure?: number; pd_abs?: number; [k: string]: any;
};
export type OptCtx = {
  horizon: number; metrics: Record<string, number>; exclusive: boolean; capacity?: number;
  pd0?: number; profit?: number; exposure?: number; lgd?: number; visitCost?: number;
  weights?: { ev: number; p10: number; ploss: number; speed: number; effort: number; cust: number };
};
function q(arr: number[], p: number) { const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))]; }

export function optSolve(alts: OptAlt[], c: OptCtx, runs = 3000) {
  const n = alts.length, R = rng(1234), V: number[][] = alts.map(() => new Array(runs)), G: number[][] = alts.map(() => new Array(runs)), I: number[][] = alts.map(() => new Array(runs));
  for (let s = 0; s < runs; s++) {
    // صدمات مشتركة لكل البدائل في نفس السيناريو (السوق كله أحسن/أسوأ)
    const shockM = 1 + gauss(R) * 0.12, shockPd = Math.exp(gauss(R) * 0.25), sens = triS(R, { lo: 0.4, mode: 0.6, hi: 0.75 });
    for (let k = 0; k < n; k++) {
      const a = alts[k]; let v = 0, g = 0, im = 0;
      if (a.type === 'impact') {
        const ok = R() > clamp(a.risk, 1, 10) / 25, eff = Math.max(0, c.horizon - a.delay_days / 30);
        im = ok ? triS(R, a.impact!) / 100 : 0;
        g = (c.metrics[a.metric || ''] || 0) * shockM * im * eff;
        v = g - a.cost_once - a.cost_month * c.horizon;
      } else if (a.reject) { v = -a.cost_once; }
      else {
        const acc = clamp(triS(R, a.acc || { lo: 0.8, mode: 0.9, hi: 1 }), 0, 1);
        const pd = clamp((a.pd_abs ?? c.pd0 ?? 0.2) * shockPd * triS(R, a.pd_mult || { lo: 1, mode: 1, hi: 1 }), 0.005, 0.95);
        const prof = a.profit ?? c.profit ?? 0, exp = a.exposure ?? c.exposure ?? 0, lgd = c.lgd ?? 0.5;
        if (a.visit) {
          // قيمة المعلومة: الزيارة بتكشف جزء من العملاء اللي هيتعثروا فبنرفضهم قبل البيع
          const fpr = 0.08, pass = Math.max(0.01, 1 - pd * sens - (1 - pd) * fpr), pdA = pd * (1 - sens) / pass;
          v = acc * pass * ((1 - pdA) * prof - pdA * lgd * exp) - (c.visitCost ?? 150) - a.cost_once;
        } else v = acc * ((1 - pd) * prof - pd * lgd * exp) - a.cost_once;
        g = v;
      }
      V[k][s] = v; G[k][s] = g; I[k][s] = im;
    }
  }
  // احتمال إن كل بديل يطلع الأحسن / من أفضل 3 في نفس السيناريو
  const win = new Array(n).fill(0), t3 = new Array(n).fill(0);
  for (let s = 0; s < runs; s++) { const o = alts.map((_, k) => k).sort((x, y) => V[y][s] - V[x][s]); win[o[0]]++; for (let j = 0; j < Math.min(3, n); j++) t3[o[j]]++; }
  const st = alts.map((a, k) => {
    const v = V[k], mean = v.reduce((x, y) => x + y, 0) / runs, p10 = q(v, 0.1), p90 = q(v, 0.9), ploss = v.filter((x) => x < 0).length / runs;
    const cost = a.cost_once + (a.type === 'impact' ? a.cost_month * c.horizon : 0);
    const eff = Math.max(0.1, c.horizon - a.delay_days / 30), base = c.metrics[a.metric || ''] || 0;
    const be = a.type === 'impact' && base > 0 ? r2(cost / (base * eff) * 100) : null;
    return { ...a, ev: r0(mean), p10: r0(p10), p90: r0(p90), ploss: r2(ploss), win: Math.round(win[k] / runs * 100), top3: Math.round(t3[k] / runs * 100), cost: r0(cost), breakeven: be };
  });
  // الترتيب متعدد المعايير (أوزان قابلة للتعديل) + اختبار الثبات بتغيير الأوزان ±30%
  const W = c.weights || { ev: 5, p10: 3, ploss: 2, speed: 1.5, effort: 1.5, cust: 1.5 };
  const cols: [string, number, 1 | -1][] = [['ev', W.ev, 1], ['p10', W.p10, 1], ['ploss', W.ploss, -1], ['delay_days', W.speed, -1], ['effort_days', W.effort, -1], ['cust', W.cust, 1]];
  const mm = cols.map(([k]) => { const xs = st.map((x: any) => +x[k] || 0); return [Math.min(...xs), Math.max(...xs)]; });
  const scoreW = (w: number[]) => st.map((x: any) => cols.reduce((s, [k, , d], j) => { const [lo, hi] = mm[j], z = hi - lo < 1e-9 ? 0.5 : ((+x[k] || 0) - lo) / (hi - lo); return s + w[j] * (d > 0 ? z : 1 - z); }, 0) / w.reduce((a, b) => a + b, 0));
  const base = scoreW(cols.map((x) => x[1])), Rw = rng(99), rob = new Array(n).fill(0), RW = 1000;
  for (let t = 0; t < RW; t++) { const sc = scoreW(cols.map((x) => x[1] * (0.7 + Rw() * 0.6))); const o = sc.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]); for (let j = 0; j < Math.min(3, n); j++) rob[o[j][1]]++; }
  // البدائل المغلوبة: في بديل تاني أحسن أو زيه في كل المعايير وأحسن في واحد على الأقل
  const dom = st.map((x: any, i) => st.findIndex((y: any, j) => j !== i && cols.every(([k, , d]) => d * ((+y[k] || 0) - (+x[k] || 0)) >= 0) && cols.some(([k, , d]) => d * ((+y[k] || 0) - (+x[k] || 0)) > 0)));
  const ranked = st.map((x: any, i) => ({ ...x, score: Math.round(base[i] * 100), robust: Math.round(rob[i] / RW * 100), dominated_by: dom[i] >= 0 ? st[dom[i]].title : null }))
    .sort((a: any, b: any) => (a.dominated_by ? 1 : 0) - (b.dominated_by ? 1 : 0) || b.score - a.score);
  const top = ranked.filter((x: any) => !x.dominated_by && !x.baseline).slice(0, 3);
  // أفضل مجموعة (لما القرارات ممكن تتنفذ مع بعض): أعلى عائد بعد خصم المخاطر، من غير تعارض، وفي حدود المجهود المتاح
  let bundle: any = null;
  if (!c.exclusive) {
    const idx = ranked.filter((x: any) => !x.baseline && x.ev > 0).slice(0, 10).map((x: any) => alts.findIndex((a) => a.id === x.id));
    const cap = c.capacity ?? 1e9, sets: number[][] = [];
    for (let a = 0; a < idx.length; a++) { sets.push([idx[a]]); for (let b = a + 1; b < idx.length; b++) { sets.push([idx[a], idx[b]]); for (let d = b + 1; d < idx.length; d++) sets.push([idx[a], idx[b], idx[d]]); } }
    for (const S of sets) {
      if (S.reduce((s, k) => s + alts[k].effort_days, 0) > cap) continue;
      if (S.some((k) => S.some((j) => j !== k && (alts[k].conflicts || []).includes(alts[j].id)))) continue;
      const vals = new Array(runs);
      for (let s = 0; s < runs; s++) {
        // نفس المؤشر: الآثار مش بتتجمع ببساطة (تناقص العائد) — 1 − Π(1 − أثر)
        const byM: Record<string, number[]> = {}; let cost = 0, g = 0;
        for (const k of S) { const a = alts[k]; cost += G[k][s] - V[k][s]; (byM[a.metric || '_' + k] ||= []).push(k); }
        for (const m in byM) { const ks = byM[m], si = ks.reduce((x, k) => x + I[k][s], 0), comb = 1 - ks.reduce((x, k) => x * (1 - I[k][s]), 1), sg = ks.reduce((x, k) => x + G[k][s], 0); g += si > 0 ? sg * comb / si : sg; }
        vals[s] = g - cost;
      }
      const mean = vals.reduce((x: number, y: number) => x + y, 0) / runs, p10 = q(vals, 0.1), obj = mean - 0.3 * Math.max(0, mean - p10);
      if (!bundle || obj > bundle.obj) bundle = { ids: S.map((k) => alts[k].id), titles: S.map((k) => alts[k].title), ev: r0(mean), p10: r0(p10), ploss: r2(vals.filter((x: number) => x < 0).length / runs), effort: S.reduce((s, k) => s + alts[k].effort_days, 0), obj };
    }
    if (bundle) delete bundle.obj;
  }
  return { ranked, top, bundle, runs, weights: W, dominated: ranked.filter((x: any) => x.dominated_by).length };
}
