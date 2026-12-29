"""
الأنوار — محرك التوقعات (Monte Carlo + Google OR-Tools)
الذكاء الاصطناعي (دالة fc-ai) بيطلّع: سيناريوهات السوق واحتمالاتها، مواسم الشهور، وأفكار لكل فرع بأثر متوقع (أقل/متوقع/أعلى).
المحرك ده:
  1) يبني توقع أساسي لكل فرع وشهر من أرقام البرنامج الحقيقية:
     - التحصيل = (أقساط الشهر × نسبة سداد الفرع التاريخية) + (المتأخرات × نسبة استرداد المتأخرات)، والمتأخرات بتتنقل من شهر للتاني.
     - المبيعات = متوسط آخر 6 شهور + الاتجاه (مخفف) × المواسم.
     - تحصيل الشؤون = مديونية الشؤون × نسبة الاسترداد الشهرية.
  2) يشغّل 4000 محاكاة (Monte Carlo) بالسيناريوهات حسب احتمالها وعدم اليقين في كل نسبة → أقل (P10) / متوقع (P50) / أعلى (P90).
  3) يحسب مكسب كل فكرة بالمحاكاة، ويختار بـ OR-Tools (CP-SAT) أفضل مجموعة أفكار لكل فرع
     (أعلى مكسب متوقع بعد خصم التكلفة والمخاطرة، في حدود المجهود المتاح).
  4) يطلّع التوقع "من غير خطة" و"مع الخطة"، وتوقع الخزنة، وإنذار مبكر، ودقة التوقعات اللي فاتت.
"""
import json, os, re, sys, math, random, datetime, zlib
from ortools.sat.python import cp_model

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
N_SIM = 4000
EFFORT_CAP = 8          # مجهود الأفكار المسموح لكل فرع في نفس الوقت
AREA_CAP = 30           # أقصى زيادة مجمعة لكل بند (%)
SALES_MARGIN = 0.25     # المبيعات بتتحسب بهامش ربح تقريبي عشان تتقارن بالتحصيل
RISK_LAMBDA = 0.35      # خصم المخاطرة: الفرق بين المتوقع والأقل


def cfg():
    s = open(os.path.join(ROOT, 'config.js'), encoding='utf-8').read()
    return re.search(r'url:\s*"([^"]+)"', s).group(1), re.search(r'key:\s*"([^"]+)"', s).group(1)


def rpc(name, body):
    import urllib.request
    url, key = cfg()
    req = urllib.request.Request(f'{url}/rest/v1/rpc/{name}', data=json.dumps(body).encode(), method='POST',
                                 headers={'apikey': key, 'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read().decode() or 'null')


def madd(m, k):
    y, mo = int(m[:4]), int(m[5:7]) + k
    y += (mo - 1) // 12
    mo = (mo - 1) % 12 + 1
    return f'{y:04d}-{mo:02d}'


def pct(xs, p):
    xs = sorted(xs)
    if not xs:
        return 0.0
    k = (len(xs) - 1) * p
    f, c = math.floor(k), math.ceil(k)
    return xs[f] if f == c else xs[f] + (xs[c] - xs[f]) * (k - f)


def tri(rng, lo, mid, hi):
    if hi <= lo:
        return mid
    return rng.triangular(lo, hi, min(max(mid, lo), hi))


def fit_branch(b, m0):
    """معاملات الفرع من بياناته الحقيقية"""
    dh = [x for x in b.get('due_hist', []) if x['m'] < m0 and (x.get('due') or 0) > 0]
    rates = [min(1.0, (x.get('paid') or 0) / x['due']) for x in dh[-6:]]
    if rates:
        r_cur = sum(rates) / len(rates)
        sd = (sum((r - r_cur) ** 2 for r in rates) / max(1, len(rates) - 1)) ** 0.5 if len(rates) > 1 else 0.05
    else:
        r_cur, sd = 0.85, 0.08
    sd = max(0.02, min(0.15, sd))
    # المبيعات حسب تاريخ البيع
    sh = {x['m']: x for x in b.get('sales_hist', [])}
    last = [madd(m0, -k) for k in range(6, 0, -1)]
    n6 = [(sh.get(m) or {}).get('n', 0) for m in last]
    v6 = [(sh.get(m) or {}).get('v', 0) for m in last]
    d6 = [(sh.get(m) or {}).get('down', 0) for m in last]
    avg_n, avg_v = sum(n6) / 6, sum(v6) / 6
    down_ratio = (sum(d6) / sum(v6)) if sum(v6) else 0.15
    # الاتجاه آخر 12 شهر (مخفف للنص)
    l12 = [(sh.get(madd(m0, -k)) or {}).get('v', 0) for k in range(12, 0, -1)]
    xs = list(range(12))
    mx, my = sum(xs) / 12, sum(l12) / 12
    den = sum((x - mx) ** 2 for x in xs)
    slope = (sum((x - mx) * (y - my) for x, y in zip(xs, l12)) / den) if den else 0
    slope = max(-0.08 * avg_v, min(0.08 * avg_v, slope * 0.5)) if avg_v else 0
    cv = 0.0
    if avg_v and any(v6):
        cv = (sum((v - avg_v) ** 2 for v in v6) / 5) ** 0.5 / avg_v
    cv = max(0.1, min(0.5, cv or 0.25))
    # الشؤون: الاسترداد الشهري (تاريخ قليل → قيمة مسبقة 3% مع مدى واسع، وتتعدل بالمرصود)
    ld = b.get('legal_debt') or 0
    ph = b.get('pay_hist', [])
    obs = [x.get('legal', 0) for x in ph if x['m'] < m0][-2:]
    r_leg = 0.03
    if ld and obs and sum(obs) > 0:
        r_leg = 0.5 * 0.03 + 0.5 * min(0.15, (sum(obs) / len(obs)) / ld)
    fut = {x['m']: x for x in b.get('future_due', [])}
    cur = (({x['m']: x for x in ph}).get(m0) or {})
    so_far = dict(coll=float(cur.get('total', 0) or 0) - float(cur.get('legal', 0) or 0), legal=float(cur.get('legal', 0) or 0), sales=float((sh.get(m0) or {}).get('v', 0) or 0))
    return dict(so_far=so_far, r_cur=r_cur, sd=sd, avg_n=avg_n, avg_v=avg_v, slope=slope, cv=cv, down_ratio=down_ratio, r_leg=r_leg, fut=fut,
                arrears=b.get('arrears_now') or 0, legal_debt=ld, live=({x['m']: x for x in ph}))


def simulate(p, months, scen, cal, ideas, rng, n=N_SIM):
    """بيرجع لكل شهر قوايم بقيم المحاكاة"""
    H = len(months)
    keys = ['coll', 'owed', 'rate', 'sales_v', 'sales_n', 'legal', 'cash_in']
    out = {k: [[0.0] * n for _ in range(H)] for k in keys}
    probs = [s['prob'] for s in scen]
    for i in range(n):
        s = rng.choices(scen, weights=probs)[0]
        r_cur = min(0.99, max(0.4, rng.gauss(p['r_cur'], p['sd'])))
        r_arr = tri(rng, 0.12, 0.25, 0.40)       # نسبة استرداد المتأخرات في الشهر (مسبقة لحد ما يتجمع تاريخ)
        r_leg = max(0.0, tri(rng, p['r_leg'] * 0.4, p['r_leg'], p['r_leg'] * 1.8))
        to_legal = tri(rng, 0.01, 0.03, 0.06)    # جزء من المتأخرات بيتحول للشؤون كل شهر
        arrears, ldebt = p['arrears'], p['legal_debt']
        # أثر الأفكار لكل محاكاة (مثلث أقل/متوقع/أعلى)
        # أثر الأفكار من مولد عشوائي منفصل، عشان المسار الأساسي يفضل هو هو (مقارنة عادلة: نفس الظروف بالفكرة ومن غيرها)
        eff = [(it, tri(random.Random(zlib.crc32(it['id'].encode()) + i * 31), it['low'], it['mid'], it['high']) / 100.0) for it in ideas]
        for h, m in enumerate(months):
            sm = next((x for x in s['months'] if x['m'] == m), {'sales': 1, 'coll': 1, 'legal': 1})
            cm = [c for c in cal if c['m'] == m]
            c_s = math.prod(c['sales'] for c in cm) if cm else 1.0
            c_c = math.prod(c['coll'] for c in cm) if cm else 1.0
            up = {'sales': 0.0, 'coll': 0.0, 'legal': 0.0}
            for it, e in eff:
                if it['start'] <= m < madd(it['start'], it['months']):
                    up[it['area']] += e
            for k in up:
                up[k] = max(-0.1, min(AREA_CAP / 100.0, up[k]))
            due = ((p['fut'].get(m) or {}).get('active') or 0)
            k_c = sm['coll'] * c_c * (1 + up['coll'])
            coll_cur = due * min(0.995, r_cur * k_c)
            coll_arr = arrears * min(0.9, r_arr * k_c)
            coll = coll_cur + coll_arr
            base_owed = due + arrears
            legal = ldebt * min(0.5, r_leg * sm['legal'] * (1 + up['legal']))
            mult = sm['sales'] * c_s * (1 + up['sales']) * math.exp(rng.gauss(0, p['cv']) - p['cv'] ** 2 / 2)
            sv = max(0.0, (p['avg_v'] + p['slope'] * (h + 1)) * mult)
            sn = max(0.0, p['avg_n'] * mult)
            # الشهر الحالي: اللي اتحصل فعلًا لحد النهارده + المتوقع في باقي الشهر
            sf = p['so_far'] if h == 0 else {'coll': 0.0, 'legal': 0.0, 'sales': 0.0}
            coll_t, owed_t = coll + sf['coll'], base_owed + sf['coll']
            out['coll'][h][i] = coll_t
            out['owed'][h][i] = owed_t
            out['rate'][h][i] = (coll_t / owed_t * 100) if owed_t else 0
            if h == 0 and sf['sales'] > sv:
                sn = sn * sf['sales'] / sv if sv else sn
                sv = sf['sales']
            out['sales_v'][h][i] = sv
            out['sales_n'][h][i] = sn
            out['legal'][h][i] = legal + sf['legal']
            out['cash_in'][h][i] = coll_t + legal + sf['legal'] + sv * p['down_ratio']
            # الشهر الجاي: اللي متدفعش يتراكم، وجزء يروح للشؤون
            moved = arrears * to_legal
            arrears = max(0.0, arrears - coll_arr - moved + (due - coll_cur))
            ldebt = max(0.0, ldebt - legal + moved)
    return out


def summarize(sim, months, live=None):
    res = {}
    for k, arr in sim.items():
        res[k] = []
        for h, m in enumerate(months):
            xs = arr[h]
            row = {'m': m, 'p10': round(pct(xs, 0.1)), 'p50': round(pct(xs, 0.5)), 'p90': round(pct(xs, 0.9))}
            if k == 'rate':
                row = {'m': m, 'p10': round(pct(xs, 0.1), 1), 'p50': round(pct(xs, 0.5), 1), 'p90': round(pct(xs, 0.9), 1)}
            res[k].append(row)
    return res


def mean(xs):
    return sum(xs) / len(xs) if xs else 0.0


def evaluate_ideas(p, months, scen, cal, ideas, seed):
    """مكسب كل فكرة لوحدها بالجنيه (نفس العشوائية للمقارنة العادلة)"""
    n = 1500
    base = simulate(p, months, scen, cal, [], random.Random(seed), n)
    tot = lambda s: [sum(s['coll'][h][i] + s['legal'][h][i] + SALES_MARGIN * s['sales_v'][h][i] for h in range(len(months))) for i in range(n)]
    b = tot(base)
    res = []
    for it in ideas:
        w = tot(simulate(p, months, scen, cal, [it], random.Random(seed), n))
        g = [x - y for x, y in zip(w, b)]
        res.append({'id': it['id'], 'gain_p50': round(pct(g, 0.5)), 'gain_p10': round(pct(g, 0.1)), 'gain_p90': round(pct(g, 0.9)), 'gain_mean': mean(g)})
    return res


def choose(ideas, ev):
    """OR-Tools CP-SAT: أفضل مجموعة أفكار للفرع"""
    if not ideas:
        return [], 'مفيش أفكار'
    m = cp_model.CpModel()
    x = {it['id']: m.NewBoolVar(it['id']) for it in ideas}
    E = {e['id']: e for e in ev}
    score = {}
    for it in ideas:
        e = E[it['id']]
        risk = max(0.0, e['gain_p50'] - e['gain_p10'])
        score[it['id']] = int(round(e['gain_mean'] - it['cost'] - RISK_LAMBDA * risk))
    m.Add(sum(it['effort'] * x[it['id']] for it in ideas) <= EFFORT_CAP)
    for area in ('sales', 'coll', 'legal'):
        a = [it for it in ideas if it['area'] == area]
        if a:
            m.Add(sum(int(round(it['mid'])) * x[it['id']] for it in a) <= AREA_CAP)
            m.Add(sum(x[it['id']] for it in a) <= 3)
    for it in ideas:
        if score[it['id']] <= 0:
            m.Add(x[it['id']] == 0)
    m.Maximize(sum(score[i] * v for i, v in x.items()))
    sv = cp_model.CpSolver()
    sv.parameters.max_time_in_seconds = 10
    st = sv.Solve(m)
    chosen = [i for i, v in x.items() if sv.Value(v)] if st in (cp_model.OPTIMAL, cp_model.FEASIBLE) else []
    return chosen, {cp_model.OPTIMAL: 'مثالي', cp_model.FEASIBLE: 'مقبول'}.get(st, 'مفيش حل')


def run(job):
    inp, ai = job['inputs'], job['ai'] or {}
    m0 = str(inp['month0'])[:7]
    months = ai.get('months') or [madd(m0, k) for k in range(job.get('months') or 6)]
    scen = ai.get('scenarios') or [{'key': 'base', 'prob': 1, 'months': []}]
    cal = ai.get('calendar') or []
    aib = {b['id']: b for b in ai.get('branches', [])}
    out_br, comp_base, comp_plan = [], None, None
    for bi, b in enumerate(inp['branches']):
        p = fit_branch(b, m0)
        ideas = [dict(i) for i in (aib.get(b['id'], {}).get('ideas') or [])]
        seed = 1000 + bi
        ev = evaluate_ideas(p, months, scen, cal, ideas, seed) if ideas else []
        chosen, status = choose(ideas, ev)
        sb = simulate(p, months, scen, cal, [], random.Random(seed))
        sp = simulate(p, months, scen, cal, [i for i in ideas if i['id'] in chosen], random.Random(seed))
        for acc, s in (('b', sb), ('p', sp)):
            if acc == 'b':
                comp_base = s if comp_base is None else {k: [[a + c for a, c in zip(comp_base[k][h], s[k][h])] for h in range(len(months))] for k in s}
            else:
                comp_plan = s if comp_plan is None else {k: [[a + c for a, c in zip(comp_plan[k][h], s[k][h])] for h in range(len(months))] for k in s}
        base, plan = summarize(sb, months), summarize(sp, months)
        # الشهر الحالي: اللي اتحصل فعلًا لحد النهارده
        so_far = (p['live'].get(m0) or {}).get('total', 0)
        warn = []
        hist_rate = p['r_cur'] * 100
        nxt = base['rate'][1]['p50'] if len(months) > 1 else base['rate'][0]['p50']
        if p['fut'] and p['arrears'] and p['arrears'] > 0.25 * ((p['fut'].get(m0) or {}).get('active') or 1):
            warn.append('المتأخرات أكتر من ربع أقساط الشهر — لازم خطة تحصيل متأخرات')
        if base['coll'][-1]['p50'] < 0.85 * base['coll'][0]['p50']:
            warn.append('التحصيل المتوقع بينزل خلال الشهور الجاية (أقساط أقل أو متأخرات بتزيد) — محتاج مبيعات جديدة تعوض')
        if p['avg_v'] and base['sales_v'][1 if len(months) > 1 else 0]['p50'] < 0.85 * p['avg_v']:
            warn.append('المبيعات المتوقعة الشهر الجاي أقل من متوسط آخر 6 شهور بأكتر من 15%')
        if p['legal_debt'] > 3 * max(1, (p['fut'].get(m0) or {}).get('active') or 0):
            warn.append('مديونية الشؤون كبيرة قصاد أقساط الفرع الشهرية — ركّز على التسويات')
        out_br.append({'id': b['id'], 'name': b['name'], 'base': base, 'plan': plan, 'so_far': so_far,
                       'params': {'pay_rate_hist': round(hist_rate, 1), 'sales_avg6': round(p['avg_v']), 'sales_n_avg6': round(p['avg_n'], 1),
                                  'arrears_now': round(p['arrears']), 'legal_debt': round(p['legal_debt']), 'legal_rate': round(p['r_leg'] * 100, 1)},
                       'ideas_eval': [dict(e, chosen=e['id'] in chosen) for e in ev], 'chosen': chosen, 'solver': status, 'warnings': warn})
    for cs in (comp_base, comp_plan):
        if cs:
            cs['rate'] = [[(c / o * 100) if o else 0 for c, o in zip(cs['coll'][h], cs['owed'][h])] for h in range(len(months))]
    comp = {'base': summarize(comp_base, months), 'plan': summarize(comp_plan, months)} if comp_base else {}
    # دقة التوقعات اللي فاتت: الشهر اللي خلص قصاد توقعه
    acc = []
    for pv in job.get('prev') or []:
        for bf in pv.get('fc') or []:
            b = next((x for x in inp['branches'] if x['id'] == bf['id']), None)
            if not b:
                continue
            for row in (bf.get('base') or {}).get('coll', []):
                if row['m'] >= m0:
                    continue
                act = next(((x.get('total', 0) or 0) - (x.get('legal', 0) or 0) for x in b.get('pay_hist', []) if x['m'] == row['m']), None)
                if act is None:
                    continue
                acc.append({'branch': b['name'], 'm': row['m'], 'metric': 'التحصيل', 'fc': row['p50'], 'p10': row['p10'], 'p90': row['p90'], 'actual': act,
                            'err_pct': round(abs(act - row['p50']) / act * 100, 1) if act else None, 'in_range': row['p10'] <= act <= row['p90']})
    return {'generated_at': datetime.datetime.utcnow().isoformat() + 'Z', 'months': months, 'branches': out_br, 'company': comp, 'accuracy': acc[-24:],
            'method': {'sims': N_SIM, 'effort_cap': EFFORT_CAP, 'area_cap': AREA_CAP, 'sales_margin': SALES_MARGIN, 'risk_lambda': RISK_LAMBDA,
                       'note': 'نسبة استرداد المتأخرات واسترداد الشؤون قيم مبدئية بمدى واسع لحد ما يتجمع تاريخ سداد حقيقي في البرنامج، وبتتعدل لوحدها مع كل شهر.'}}


def demo():
    m0 = '2026-12'
    br = []
    for k in range(2):
        br.append({'id': f'B{k}', 'name': f'فرع {k}', 'sales_hist': [{'m': madd(m0, -i), 'n': 30 + i, 'v': 300000 + 5000 * i, 'down': 50000} for i in range(1, 14)],
                   'due_hist': [{'m': madd(m0, -i), 'due': 400000, 'paid': 360000} for i in range(1, 8)],
                   'future_due': [{'m': madd(m0, i), 'active': 400000 - 20000 * i, 'legal': 5000} for i in range(0, 8)],
                   'arrears_now': 60000, 'legal_debt': 150000, 'pay_hist': [{'m': m0, 'total': 200000, 'legal': 3000}]})
    ai = {'months': [madd(m0, i) for i in range(6)], 'scenarios': [
        {'key': 'base', 'prob': 0.6, 'months': [{'m': madd(m0, i), 'sales': 1, 'coll': 1, 'legal': 1} for i in range(6)]},
        {'key': 'bear', 'prob': 0.25, 'months': [{'m': madd(m0, i), 'sales': 0.9, 'coll': 0.95, 'legal': 0.9} for i in range(6)]},
        {'key': 'bull', 'prob': 0.15, 'months': [{'m': madd(m0, i), 'sales': 1.08, 'coll': 1.02, 'legal': 1.1} for i in range(6)]}],
        'calendar': [{'m': '2027-02', 'event': 'رمضان', 'sales': 1.15, 'coll': 0.97}],
        'branches': [{'id': 'B0', 'ideas': [
            {'id': 'i1', 'title': 'تسويات', 'area': 'legal', 'effort': 2, 'cost': 0, 'low': 5, 'mid': 12, 'high': 20, 'start': '2027-01', 'months': 3},
            {'id': 'i2', 'title': 'حملة تجديد', 'area': 'sales', 'effort': 3, 'cost': 2000, 'low': 2, 'mid': 6, 'high': 10, 'start': '2027-01', 'months': 3},
            {'id': 'i3', 'title': 'كبيرة جدًا', 'area': 'coll', 'effort': 7, 'cost': 50000, 'low': -2, 'mid': 1, 'high': 3, 'start': '2027-01', 'months': 2}]}]}
    return {'id': 'demo', 'months': 6, 'inputs': {'month0': m0 + '-01', 'branches': br}, 'ai': ai, 'prev': []}


def main():
    global N_SIM
    if '--demo' in sys.argv:
        N_SIM = 800
        r = run(demo())
        b0 = r['branches'][0]
        print('chosen', b0['chosen'], b0['solver'])
        print('coll', b0['base']['coll'][0], 'plan', b0['plan']['coll'][0])
        print('legal', b0['base']['legal'][1], 'plan', b0['plan']['legal'][1])
        assert 'i3' not in b0['chosen'] and b0['base']['coll'][0]['p10'] <= b0['base']['coll'][0]['p50'] <= b0['base']['coll'][0]['p90']
        print('OK')
        return
    tok = os.environ.get('OPS_TOKEN', '')
    if not tok:
        print('OPS_TOKEN مش متحط')
        return
    for _ in range(3):
        job = rpc('fc_engine_fetch', {'p_token': tok})
        if not job:
            print('مفيش طلبات')
            return
        try:
            res = run(job)
            rpc('fc_engine_save', {'p_token': tok, 'p_id': job['id'], 'p_result': res, 'p_error': None})
            print('اتحفظ', job['id'])
        except Exception as e:  # noqa
            rpc('fc_engine_save', {'p_token': tok, 'p_id': job['id'], 'p_result': None, 'p_error': str(e)[:500]})
            print('خطأ', e)


if __name__ == '__main__':
    main()
