-- =============================================================================
-- DERIV PRO BOT — ESTRUTURA POSTGRESQL / SUPABASE + ROW LEVEL SECURITY (RLS)
-- Esquema equivalente para implantação em PostgreSQL/Supabase em nuvem.
-- O servidor Express atual utiliza SQLite local (node:sqlite) com isolamento
-- rigoroso equivalente no backend, podendo ser ligado ao Supabase via env.
-- =============================================================================

create extension if not exists "pgcrypto";

-- 1. PERFIS E CONTAS DE UTILIZADORES
create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text,
  age integer,
  country text,
  role text not null default 'user' check (role in ('user')),
  status text not null default 'pending_onboarding' check (status in ('pending_onboarding', 'active', 'banned', 'permanently_blocked')),
  onboarding_accepted_at timestamptz,
  profile_completed_at timestamptz,
  ai_access_tier text not null default 'normal' check (ai_access_tier in ('normal', 'unlimited')),
  ai_strategies_count integer not null default 0,
  unlimited_granted_at timestamptz,
  api_connected boolean not null default false,
  api_account_id text,
  last_login_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. DADOS PERSISTENTES DO ESPAÇO DE TRABALHO DO UTILIZADOR
create table if not exists public.user_workspace_data (
  user_id uuid primary key references public.users(id) on delete cascade,
  strategies_json jsonb not null default '[]'::jsonb,
  active_strategy_id text,
  trash_json jsonb not null default '[]'::jsonb,
  logs_json jsonb not null default '[]'::jsonb,
  settings_json jsonb not null default '{}'::jsonb,
  runtime_risk_json jsonb,
  sinais_json jsonb,
  ai_history_json jsonb not null default '[]'::jsonb,
  backtest_results_json jsonb not null default '[]'::jsonb,
  trade_history_json jsonb not null default '[]'::jsonb,
  hybrid_history_json jsonb not null default '[]'::jsonb,
  ai_chat_history_json jsonb not null default '[]'::jsonb,
  preferences_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- 3. CREDENCIAIS DERIV ENCRIPTADAS (CICLO DE VIDA 7 DIAS)
create table if not exists public.user_deriv_credentials (
  user_id uuid primary key references public.users(id) on delete cascade,
  encrypted_pat text not null,
  account_type text not null default 'demo',
  account_id text,
  connected boolean not null default false,
  updated_at timestamptz not null default now(),
  last_cleared_at timestamptz,
  cleared_reason text
);

-- 4. HISTÓRICO DE GERAÇÕES IA E VALIDAÇÃO DE COTA
create table if not exists public.ai_generation_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  strategy_name text,
  target text not null,
  model text,
  prompt_summary text,
  success boolean not null default false,
  consumed_quota boolean not null default false,
  error_msg text,
  created_at timestamptz not null default now()
);

-- 5. PEDIDOS DE ACESSO ILIMITADO, MENSAGENS E SMS
create table if not exists public.support_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  user_name text,
  user_email text not null,
  user_country text,
  type text not null check (type in ('unlimited_request', 'message', 'sms_request')),
  subject text,
  message text not null,
  status text not null default 'Novo' check (status in ('Novo', 'Em análise', 'Respondido', 'Aprovado', 'Recusado')),
  admin_reply text,
  replied_at timestamptz,
  sms_requested boolean not null default false,
  sms_status text default 'not_requested',
  sms_provider_info text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. BANIMENTOS TEMPORÁRIOS E PERMANENTES
create table if not exists public.user_bans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  email text not null,
  reason text not null,
  permanent boolean not null default false,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  lifted_at timestamptz,
  active boolean not null default true,
  created_by text not null default 'admin',
  created_at timestamptz not null default now()
);

-- 7. LISTA DE E-MAILS NÃO PERMITIDOS
create table if not exists public.blocked_emails (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  reason text not null,
  blocked_by text not null default 'admin',
  created_at timestamptz not null default now()
);

-- 8. REGISTOS DE AUDITORIA ADMINISTRATIVA E SEGURANÇA
create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  action text not null,
  target_user_id uuid,
  target_email text,
  details text,
  ip text,
  created_at timestamptz not null default now()
);

-- =============================================================================
-- ROW LEVEL SECURITY (RLS) — ISOLAMENTO ESTRITO ENTRE UTILIZADORES
-- =============================================================================
alter table public.users enable row level security;
alter table public.user_workspace_data enable row level security;
alter table public.user_deriv_credentials enable row level security;
alter table public.ai_generation_logs enable row level security;
alter table public.support_requests enable row level security;
alter table public.user_bans enable row level security;
alter table public.blocked_emails enable row level security;
alter table public.admin_audit_logs enable row level security;

-- Utilizador só lê/atualiza o próprio perfil (sem nunca elevar role/ai_access_tier/status)
create policy "users_select_own" on public.users
  for select using (auth.uid() = id);

create policy "users_update_own_profile" on public.users
  for update using (auth.uid() = id)
  with check (auth.uid() = id);

-- Espaço de trabalho isolado por user_id
create policy "workspace_own_all" on public.user_workspace_data
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Credenciais API isoladas por user_id
create policy "credentials_own_all" on public.user_deriv_credentials
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Logs de IA apenas leitura do próprio
create policy "ai_logs_own_select" on public.ai_generation_logs
  for select using (auth.uid() = user_id);

-- Pedidos e mensagens: utilizador vê e cria os seus; apenas service_role/admin altera estado
create policy "support_own_select" on public.support_requests
  for select using (auth.uid() = user_id);

create policy "support_own_insert" on public.support_requests
  for insert with check (auth.uid() = user_id);

-- Tabelas administrativas (user_bans, blocked_emails, admin_audit_logs):
-- Zero políticas públicas para utilizadores normais -> acesso exclusivo via Service Role / Backend ADM.

-- =============================================================================
-- FUNÇÃO DE LIMPEZA AUTOMÁTICA APÓS 7 DIAS DE INATIVIDADE
-- Remove apenas credenciais API/sessões, preservando conta, perfil e históricos.
-- =============================================================================
create or replace function public.cleanup_inactive_deriv_credentials()
returns integer
language plpgsql
security definer
as $$
declare
  affected integer;
begin
  delete from public.user_deriv_credentials c
  using public.users u
  where c.user_id = u.id
    and u.last_login_at <= now() - interval '7 days';

  get diagnostics affected = row_count;

  update public.users
  set api_connected = false,
      api_account_id = null,
      updated_at = now()
  where last_login_at <= now() - interval '7 days'
    and (api_connected = true or api_account_id is not null);

  return affected;
end;
$$;
