-- سيريالات أصناف الكود (اختيارية) + تعديل الرصيد والسيريالات من جوه الصنف
create table if not exists public.item_serials (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references tenants(id) on delete cascade,
  item_id uuid not null references items(id) on delete cascade, branch_id uuid references branches(id) on delete set null,
  serial text not null, status text not null default 'in', ref text, sale_id uuid,
  created_at timestamptz not null default now(), sold_at timestamptz);
create unique index if not exists item_serials_u on public.item_serials (tenant_id, upper(serial));
create index if not exists item_serials_item on public.item_serials (item_id, branch_id, status);
alter table public.item_serials enable row level security;
drop policy if exists iser_r on public.item_serials;
create policy iser_r on public.item_serials for select to authenticated using (tenant_id = app_tenant() and (app_can('stk.view') or app_can('stk.buy') or app_can('stk.items') or app_can('pos.sell')));
revoke insert, update, delete on public.item_serials from anon, authenticated;

-- الشراء: سيريالات سطر الكود بتدخل سجل السيريالات
create or replace function public._iser_from_purchase() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare p purchases; s text; d text;
begin
  if new.serials is null or array_length(new.serials, 1) is null then return new; end if;
  if (select track from items where id = new.item_id) <> 'code' then return new; end if;
  select * into p from purchases where id = new.purchase_id;
  if array_length(new.serials, 1) > new.qty then raise exception 'عدد السيريالات أكتر من الكمية'; end if;
  select string_agg(serial, '، ') into d from item_serials where tenant_id = p.tenant_id and upper(serial) = any(select upper(x) from unnest(new.serials) x);
  if d is not null then raise exception 'السيريال ده متسجل قبل كده: %', d; end if;
  foreach s in array new.serials loop
    insert into item_serials (tenant_id, item_id, branch_id, serial, ref) values (p.tenant_id, new.item_id, p.branch_id, upper(btrim(s)), 'شراء');
  end loop;
  return new;
end $$;
drop trigger if exists t_iser_purchase on public.purchase_lines;
create trigger t_iser_purchase after insert on public.purchase_lines for each row execute function _iser_from_purchase();

-- البيع: السيريال اللي اتكتب في الفاتورة بيتعلم إنه اتباع
create or replace function public._iser_from_sale() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.serial is null then return new; end if;
  update item_serials set status = 'sold', sold_at = now(), sale_id = new.sale_id
  where item_id = new.item_id and upper(serial) = upper(new.serial) and status = 'in';
  return new;
end $$;
drop trigger if exists t_iser_sale on public.sale_lines;
create trigger t_iser_sale after insert on public.sale_lines for each row execute function _iser_from_sale();

-- الرصيد والسيريالات الحالية لصنف في كل فرع
create or replace function public.item_stock_get(p_item uuid) returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare t uuid := app_tenant();
begin
  if not (app_can('stk.view') or app_can('stk.items') or app_can('stk.buy')) then raise exception 'مش مسموح لك'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('branch_id', b.id, 'qty', coalesce((select sum(qty) from stock_qty q where q.item_id = p_item and q.branch_id = b.id), 0),
      'serials', coalesce((select jsonb_agg(serial order by created_at) from item_serials s where s.item_id = p_item and s.branch_id = b.id and s.status = 'in'), '[]'))), '[]')
    from branches b where b.tenant_id = t and b.active and app_scope(b.id));
end $$;
grant execute on function public.item_stock_get(uuid) to authenticated;

-- تعديل الرصيد والسيريالات من جوه الصنف (تسوية جرد)
create or replace function public.item_stock_set(p_item uuid, p_branch uuid, p_qty int, p_serials text[], p_cost numeric default null) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare t uuid := app_tenant(); it items; cur int; d int; ac numeric; ser text[]; dup text; s text;
begin
  if not app_can('stk.items') then raise exception 'تعديل رصيد الأصناف مش مسموح لك'; end if;
  select * into it from items where id = p_item and tenant_id = t;
  if it.id is null then raise exception 'الصنف مش موجود'; end if;
  if it.track <> 'code' then raise exception 'الصنف ده بيتسجل بالسيريال من المشتريات'; end if;
  if p_branch is null or not exists (select 1 from branches where id = p_branch and tenant_id = t) or not app_scope(p_branch) then raise exception 'اختار الفرع'; end if;
  if p_qty is null or p_qty < 0 then raise exception 'الكمية غلط'; end if;
  select array_agg(distinct upper(btrim(x))) into ser from unnest(coalesce(p_serials, '{}')) x where btrim(x) <> '';
  ser := coalesce(ser, '{}');
  if array_length(ser, 1) > p_qty then raise exception 'عدد السيريالات (%) أكتر من الكمية (%)', array_length(ser, 1), p_qty; end if;
  select string_agg(serial, '، ') into dup from item_serials where tenant_id = t and upper(serial) = any(ser) and not (item_id = p_item and branch_id = p_branch and status = 'in');
  if dup is not null then raise exception 'السيريال ده متسجل لصنف أو فرع تاني أو اتباع: %', dup; end if;
  select string_agg(code, '، ') into dup from items where tenant_id = t and code = any(ser);
  if dup is not null then raise exception 'ده كود صنف مش سيريال: %', dup; end if;
  -- الكمية
  select coalesce(sum(qty), 0), max(avg_cost) into cur, ac from stock_qty where item_id = p_item and branch_id = p_branch and pool = 'main';
  d := p_qty - cur;
  if d <> 0 then
    insert into stock_qty (tenant_id, item_id, branch_id, pool, qty, avg_cost) values (t, p_item, p_branch, 'main', d, coalesce(p_cost, ac, 0))
    on conflict (item_id, branch_id, pool) do update set qty = stock_qty.qty + excluded.qty,
      avg_cost = case when excluded.qty > 0 and p_cost is not null and stock_qty.qty + excluded.qty > 0 then (greatest(stock_qty.qty, 0) * stock_qty.avg_cost + excluded.qty * p_cost) / (greatest(stock_qty.qty, 0) + excluded.qty) else stock_qty.avg_cost end;
    insert into stock_moves (tenant_id, item_id, branch_id, pool, qty, cost, kind, note, by_user) values (t, p_item, p_branch, 'main', d, coalesce(p_cost, ac, 0), 'adjust', 'تعديل من شاشة الصنف', auth.uid());
  end if;
  -- السيريالات: اللي اتشال بيخرج، والجديد بيدخل
  delete from item_serials where item_id = p_item and branch_id = p_branch and status = 'in' and not (upper(serial) = any(ser));
  foreach s in array ser loop
    insert into item_serials (tenant_id, item_id, branch_id, serial, ref) values (t, p_item, p_branch, s, 'تعديل يدوي') on conflict do nothing;
  end loop;
  return jsonb_build_object('qty', p_qty, 'delta', d, 'serials', coalesce(array_length(ser, 1), 0));
end $$;
grant execute on function public.item_stock_set(uuid, uuid, int, text[], numeric) to authenticated;

-- البحث بالسيريال: سيريالات أصناف الكود كمان
create or replace function public.stock_find(p_code text) returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare c text := upper(btrim(p_code)); u stock_units; it items; si item_serials;
begin
  if not (app_can('stk.view') or app_can('stk.buy') or app_can('stk.items') or app_can('pos.sell')) then raise exception 'مش مسموح لك'; end if;
  if c is null or c = '' then return null; end if;
  select * into u from stock_units where tenant_id = app_tenant() and upper(serial) = c;
  if u.id is not null then
    select * into it from items where id = u.item_id;
    return jsonb_build_object('kind','unit','unit', to_jsonb(u) - case when app_can('stk.buy') then '' else 'cost' end, 'item', to_jsonb(it), 'branch', (select name from branches where id = u.branch_id), 'mine', app_scope(u.branch_id));
  end if;
  select * into it from items where tenant_id = app_tenant() and code = c;
  if it.id is not null then return jsonb_build_object('kind','item','item', to_jsonb(it)); end if;
  select * into si from item_serials where tenant_id = app_tenant() and upper(serial) = c;
  if si.id is not null then
    select * into it from items where id = si.item_id;
    return jsonb_build_object('kind','item','item', to_jsonb(it), 'sn', si.serial, 'sn_status', si.status, 'branch', (select name from branches where id = si.branch_id), 'branch_id', si.branch_id);
  end if;
  return jsonb_build_object('kind','none','code', c);
end $function$;
