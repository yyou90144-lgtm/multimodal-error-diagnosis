-- 多模态报错诊断台 · 案例库
-- 在 Supabase SQL Editor 里整段执行即可。

create table if not exists public.diagnosis_cases (
  id                    uuid primary key default gen_random_uuid(),
  created_at            timestamptz not null default now(),
  title                 text not null,
  modality              text not null default 'unknown',
  confidence            text not null default 'pending',
  position_layer        text not null default '待定位',
  responsibility_layer  text not null default '待确认',
  tags                  text[] not null default '{}',
  note                  text not null default '',
  raw_input             text not null default '',
  diagnosis             jsonb not null
);

create index if not exists diagnosis_cases_created_at_idx
  on public.diagnosis_cases (created_at desc);

create index if not exists diagnosis_cases_modality_idx
  on public.diagnosis_cases (modality);

-- 全文检索用的简单表达式索引（可选）
create index if not exists diagnosis_cases_title_idx
  on public.diagnosis_cases using gin (to_tsvector('simple', title || ' ' || note));

alter table public.diagnosis_cases enable row level security;

-- 第一版没有登录体系：允许匿名读写，但只开 select / insert。
-- 如果案例里有客户敏感信息，强烈建议改成 service_role + 服务端鉴权，
-- 或者至少给表加一个项目级 token 校验（见 README「上线前必须改的三件事」）。
drop policy if exists "cases are readable by anon" on public.diagnosis_cases;
create policy "cases are readable by anon"
  on public.diagnosis_cases for select
  to anon, authenticated
  using (true);

drop policy if exists "cases are insertable by anon" on public.diagnosis_cases;
create policy "cases are insertable by anon"
  on public.diagnosis_cases for insert
  to anon, authenticated
  with check (true);
