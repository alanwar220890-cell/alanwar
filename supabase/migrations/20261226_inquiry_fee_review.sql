-- مراجعة رسوم الاستعلامات الشهرية للمعارض
do $$ declare d text; begin
  d := pg_get_functiondef('perm_catalog'::regproc);
  if d !~ 'rev.fees' then d := replace(d, '''rev.work''', '''rev.work'',''rev.fees'''); execute d; end if;
end $$;
alter table public.investigations add column if not exists fee_branch_at timestamptz, add column if not exists fee_branch_by uuid;
create table if not exists public.fee_reviews (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade, month date not null,
  reviewed_by uuid, reviewed_at timestamptz not null default now(), note text, totals jsonb,
  unique (tenant_id, branch_id, month));
alter table public.fee_reviews enable row level security;
revoke all on public.fee_reviews from anon, authenticated;

-- المعارض اللي داخلة في المراجعة (لو مفيش إعداد: كل فروع التقسيط)
create or replace function public._fee_branches(t uuid) returns uuid[] language sql stable security definer set search_path to 'public' as $$
  select coalesce((select array(select jsonb_array_elements_text(value->'branches')::uuid) from app_settings where tenant_id = t and key = 'fee_review_cfg' and value ? 'branches'),
    (select array_agg(id) from branches where tenant_id = t and active and coalesce(sys_inst, true)))
$$;
revoke all on function public._fee_branches(uuid) from public, anon, authenticated;

create or replace function public.fee_cfg_get() returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare t uuid := app_tenant(); bs uuid[];
begin
  if not (app_can('rev.fees') or (select role from profiles where id = auth.uid()) = 'system_admin') then raise exception 'مش مسموح لك'; end if;
  bs := _fee_branches(t);
  return jsonb_build_object('can_edit', (select role from profiles where id = auth.uid()) = 'system_admin',
    'branches', (select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'on', id = any(bs)) order by name) from branches where tenant_id = t and active));
end $$;
grant execute on function public.fee_cfg_get() to authenticated;

create or replace function public.fee_cfg_set(p_branches uuid[]) returns void language plpgsql security definer set search_path to 'public' as $$
declare t uuid := app_tenant();
begin
  if (select role from profiles where id = auth.uid()) <> 'system_admin' then raise exception 'تحديد المعارض للمدير العام بس'; end if;
  insert into app_settings (tenant_id, key, value, updated_at)
  values (t, 'fee_review_cfg', jsonb_build_object('branches', to_jsonb(coalesce((select array_agg(b) from unnest(p_branches) b where exists (select 1 from branches where id = b and tenant_id = t)), '{}'::uuid[]))), now())
  on conflict (tenant_id, key) do update set value = excluded.value, updated_at = now();
end $$;
grant execute on function public.fee_cfg_set(uuid[]) to authenticated;

-- تقرير الشهر: لكل معرض الرسوم اللي اتدفعت في الفرع، واللي حصّلها المستعلم، واللي مطلوب من الفرع يحصّلها عند الاستلام، والإجمالي
create or replace function public.fee_review(p_month date) returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare t uuid := app_tenant(); m0 date := date_trunc('month', p_month)::date; m1 date := (date_trunc('month', p_month) + interval '1 month')::date;
  bs uuid[]; mine uuid; allb boolean;
begin
  if not app_can('rev.fees') then raise exception 'مراجعة رسوم الاستعلامات مش من صلاحياتك'; end if;
  bs := _fee_branches(t);
  select branch_id into mine from profiles where id = auth.uid();
  allb := app_can('all_branches') or (select role from profiles where id = auth.uid()) = 'system_admin';
  if not allb then bs := array(select x from unnest(bs) x where x = mine); end if;
  return (with i as (
      select v.id, v.branch_id, v.customer_name, v.created_at, v.inq_fee, v.fee_mode, v.fee_collected, v.fee_note, v.fee_branch_at, v.status, v.credit_decision,
        coalesce(pa.full_name, '—') agent, coalesce(pc.full_name, '—') created_by_name,
        case when coalesce(v.inq_fee, 0) <= 0 then 'nofee'
             when v.fee_mode = 'branch' then 'branch'
             when v.fee_mode = 'visit' and v.fee_collected then 'agent'
             when v.fee_mode = 'visit' and v.fee_collected = false and v.fee_branch_at is not null then 'due_done'
             when v.fee_mode = 'visit' and v.fee_collected = false then 'due'
             when v.fee_mode = 'visit' then 'pending'
             else 'unset' end k
      from investigations v left join profiles pa on pa.id = v.assigned_agent left join profiles pc on pc.id = v.created_by
      where v.tenant_id = t and v.branch_id = any(bs) and v.source is distinct from 'import'
        and (v.created_at at time zone 'Africa/Cairo')::date >= m0 and (v.created_at at time zone 'Africa/Cairo')::date < m1)
    select jsonb_build_object('month', to_char(m0, 'YYYY-MM'), 'branches', coalesce(jsonb_agg(b order by b->>'name'), '[]'::jsonb)) from (
      select jsonb_build_object('id', br.id, 'name', br.name,
        'inq_n', (select count(*) from i where i.branch_id = br.id),
        'cancelled_n', (select count(*) from i where i.branch_id = br.id and status = 'cancelled'),
        'total', (select coalesce(sum(inq_fee), 0) from i where i.branch_id = br.id and k <> 'nofee'),
        'branch', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(inq_fee), 0)) from i where i.branch_id = br.id and k = 'branch'),
        'agent', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(inq_fee), 0)) from i where i.branch_id = br.id and k = 'agent'),
        'due', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(inq_fee), 0)) from i where i.branch_id = br.id and k = 'due'),
        'due_done', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(inq_fee), 0)) from i where i.branch_id = br.id and k = 'due_done'),
        'pending', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(inq_fee), 0)) from i where i.branch_id = br.id and k in ('pending','unset')),
        'nofee_n', (select count(*) from i where i.branch_id = br.id and k = 'nofee' and status <> 'cancelled'),
        'by_agent', (select coalesce(jsonb_agg(z order by z.sum desc), '[]') from (select agent name, count(*) n, sum(inq_fee) sum from i where i.branch_id = br.id and k = 'agent' group by 1) z),
        'items', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', customer_name, 'at', created_at, 'fee', inq_fee, 'k', k, 'agent', agent, 'by', created_by_name, 'note', fee_note, 'paid_at', fee_branch_at, 'status', status) order by created_at), '[]') from i where i.branch_id = br.id),
        'review', (select jsonb_build_object('at', r.reviewed_at, 'by', coalesce(p.full_name, '—'), 'note', r.note) from fee_reviews r left join profiles p on p.id = r.reviewed_by where r.tenant_id = t and r.branch_id = br.id and r.month = m0)) b
      from branches br where br.id = any(bs)) q);
end $$;
grant execute on function public.fee_review(date) to authenticated;

-- الفرع حصّل الرسوم وقت الاستلام (أو رجوع الحالة)
create or replace function public.fee_branch_mark(p_id uuid, p_ok boolean) returns void language plpgsql security definer set search_path to 'public' as $$
declare t uuid := app_tenant();
begin
  if not app_can('rev.fees') then raise exception 'مش مسموح لك'; end if;
  perform set_config('app.skip_rules', 'on', true);
  update investigations set fee_branch_at = case when p_ok then now() end, fee_branch_by = case when p_ok then auth.uid() end
  where id = p_id and tenant_id = t and fee_mode = 'visit' and fee_collected = false;
  if not found then raise exception 'الاستعلام ده مش عليه رسوم مطلوب تحصيلها في الفرع'; end if;
  perform set_config('app.skip_rules', 'off', true);
end $$;
grant execute on function public.fee_branch_mark(uuid, boolean) to authenticated;

-- اعتماد مراجعة الشهر لمعرض
create or replace function public.fee_review_sign(p_branch uuid, p_month date, p_note text, p_totals jsonb) returns void language plpgsql security definer set search_path to 'public' as $$
declare t uuid := app_tenant();
begin
  if not app_can('rev.fees') then raise exception 'مش مسموح لك'; end if;
  if not (p_branch = any(_fee_branches(t))) then raise exception 'المعرض ده مش داخل في المراجعة'; end if;
  insert into fee_reviews (tenant_id, branch_id, month, reviewed_by, reviewed_at, note, totals)
  values (t, p_branch, date_trunc('month', p_month)::date, auth.uid(), now(), left(coalesce(p_note, ''), 500), p_totals)
  on conflict (tenant_id, branch_id, month) do update set reviewed_by = auth.uid(), reviewed_at = now(), note = excluded.note, totals = excluded.totals;
end $$;
grant execute on function public.fee_review_sign(uuid, date, text, jsonb) to authenticated;
