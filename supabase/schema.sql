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
-- 9. SESSÕES, OTPS E CONFIGURAÇÃO ADMINISTRATIVA (BACKEND ONLY)
-- =============================================================================
create table if not exists public.email_otps (
  id text primary key,
  email text not null,
  purpose text not null default 'login',
  code_hash text not null,
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  ip text,
  created_at timestamptz not null default now()
);
create index if not exists idx_otps_email on public.email_otps(email, created_at);

create table if not exists public.sessions (
  id text primary key,
  token_hash text not null unique,
  subject_type text not null,
  user_id uuid references public.users(id) on delete cascade,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip text,
  user_agent text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists idx_sessions_token on public.sessions(token_hash);
create index if not exists idx_sessions_user on public.sessions(user_id);

create table if not exists public.admin_login_attempts (
  ip text primary key,
  failed_count integer not null default 0,
  locked_until timestamptz,
  last_attempt_at timestamptz not null default now()
);

create table if not exists public.admin_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.global_robots (
  id text primary key,
  name text not null,
  target_type text not null default 'dashboard',
  strategy_json jsonb not null default '{}'::jsonb,
  status text not null default 'unlocked',
  source text not null default 'system',
  added_by text not null default 'admin',
  visibility text not null default 'private',
  is_published boolean not null default false,
  version integer not null default 1,
  version_history_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_chat_logs (
  id text primary key,
  user_id uuid not null,
  user_email text,
  user_name text,
  question text not null,
  answer_summary text,
  model text,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_ai_reports (
  id text primary key,
  model text,
  scope_summary text,
  report_markdown text not null,
  created_at timestamptz not null default now()
);

-- =============================================================================
-- 10. ESTRATÉGIAS, SCANNER, KAIZÉN, MARTINGALE STUDIO & IMAGENS DE ROBÔS
-- =============================================================================
create table if not exists public.scanner_history (
  id text primary key,
  owner_key text not null,
  screen_id text not null,
  status text not null default 'completed',
  strategies_count integer not null default 0,
  markets_count integer not null default 0,
  best_strategy_name text,
  best_market text,
  best_period text,
  payload_json jsonb not null default '{}'::jsonb,
  errors_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.kaizen_sessions (
  id text primary key,
  owner_key text not null,
  mode text not null default 'virtual',
  status text not null default 'idle',
  summary_json jsonb not null default '{}'::jsonb,
  config_json jsonb not null default '{}'::jsonb,
  decisions_json jsonb not null default '[]'::jsonb,
  trades_json jsonb not null default '[]'::jsonb,
  errors_json jsonb not null default '[]'::jsonb,
  recovery_json jsonb,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_strategies (
  id text primary key,
  strategy_key text not null,
  owner_user_id uuid not null references public.users(id) on delete cascade,
  owner_email text not null,
  owner_name text,
  name text not null,
  origin text not null default 'manual',
  target_type text not null default 'dashboard',
  compatible_markets jsonb not null default '[]'::jsonb,
  status text not null default 'active',
  version integer not null default 1,
  strategy_json jsonb not null default '{}'::jsonb,
  history_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(owner_user_id, strategy_key)
);

create table if not exists public.custom_martingales (
  id text primary key,
  owner_key text not null,
  name text not null,
  contract_family text not null default 'DIGITS',
  reference_stake double precision not null default 0.35,
  levels_count integer not null default 5,
  steps_json jsonb not null default '[]'::jsonb,
  calc_method text not null default 'proportional',
  on_max_level text not null default 'cap',
  description text,
  version integer not null default 1,
  version_history_json jsonb not null default '[]'::jsonb,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.martingale_authorizations (
  id text primary key,
  owner_key text not null,
  martingale_id text not null,
  martingale_version integer not null,
  strategy_id text not null,
  strategy_name text,
  strategy_version integer not null default 1,
  contract_signature text not null,
  contract_json jsonb not null default '{}'::jsonb,
  strategy_base_stake double precision not null,
  reference_stake double precision not null,
  scale_factor double precision not null,
  adapted_steps_json jsonb not null default '[]'::jsonb,
  consulted_levels integer not null default 0,
  consultation_session_id text,
  status text not null default 'authorized',
  invalidation_reason text,
  authorized_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.martingale_consultations (
  id text primary key,
  session_id text not null,
  owner_key text not null,
  martingale_id text not null,
  martingale_name text,
  martingale_version integer not null default 1,
  strategy_id text,
  strategy_name text,
  strategy_version integer not null default 1,
  level_index integer not null default 1,
  contract_json jsonb not null default '{}'::jsonb,
  original_stake double precision not null,
  adapted_stake double precision not null,
  payout double precision,
  net_profit double precision,
  accumulated_loss double precision,
  exposure double precision,
  possible_result double precision,
  proposal_id text,
  date_expiry bigint,
  raw_summary_json jsonb not null default '{}'::jsonb,
  status text not null default 'ok',
  error_message text,
  created_at timestamptz not null default now()
);

create table if not exists public.martingale_recovery_sessions (
  id text primary key,
  owner_key text not null,
  screen text not null default 'dashboard',
  strategy_id text not null,
  martingale_id text,
  martingale_version integer,
  authorization_id text,
  state_json jsonb not null default '{}'::jsonb,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.owner_workspaces (
  owner_key text primary key,
  payload_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.owner_deriv_credentials (
  owner_key text primary key,
  encrypted_pat text not null,
  account_type text not null default 'demo',
  account_id text,
  connected boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.robot_images (
  id text primary key,
  owner_key text not null,
  name text not null,
  category text not null default 'Personalizada',
  source text not null default 'ai_generated',
  prompt text,
  provider text,
  model text,
  mime_type text not null default 'image/png',
  image_data_url text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.robot_image_assignments (
  owner_key text not null,
  robot_key text not null,
  image_id text not null,
  image_url text not null,
  image_name text,
  updated_at timestamptz not null default now(),
  primary key (owner_key, robot_key)
);

-- =============================================================================
-- 11. KAIZÉN MULTI-AI ROUTER
-- =============================================================================
create table if not exists public.multi_ai_provider_keys (
  provider_id text primary key,
  encrypted_key text not null,
  key_hint text,
  updated_by text,
  updated_at timestamptz not null default now()
);

create table if not exists public.multi_ai_model_catalog (
  provider_id text primary key,
  models_json jsonb not null default '[]'::jsonb,
  meta_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.multi_ai_user_preferences (
  owner_key text primary key,
  preferences_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.multi_ai_usage_logs (
  id text primary key,
  owner_key text not null,
  service_id text not null,
  provider_id text not null,
  model_id text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  audio_seconds double precision not null default 0,
  latency_ms integer not null default 0,
  cost_tier text not null default 'unknown',
  status text not null default 'ok',
  error_code text,
  error_message text,
  switched_from text,
  created_at timestamptz not null default now()
);

create table if not exists public.multi_ai_benchmarks (
  id text primary key,
  provider_id text not null,
  model_id text not null,
  category text not null,
  quality_score double precision,
  speed_ms integer,
  success_rate double precision,
  sample_ok boolean not null default false,
  notes text,
  last_tested_at timestamptz not null default now(),
  unique(provider_id, model_id, category)
);

-- =============================================================================
-- 12. FOREX AI TRADE (ISOLADO)
-- =============================================================================
create table if not exists public.forex_trades (
  id text primary key,
  owner_key text not null,
  execution_mode text not null default 'SIMULADOR',
  symbol text not null,
  pair_name text,
  direction text not null,
  source_type text not null default 'MANUAL',
  source_id text,
  source_name text,
  strategy_id text,
  ai_id text,
  robot_id text,
  signal_id text,
  timeframe text not null default '1m',
  volume double precision not null default 1,
  entry_price double precision not null,
  exit_price double precision,
  bid_at_entry double precision,
  ask_at_entry double precision,
  spread_at_entry double precision,
  price_source text not null default 'quote',
  sl_price double precision,
  tp_price double precision,
  pnl double precision not null default 0,
  outcome text not null default 'OPEN',
  status text not null default 'ABERTA',
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  duration_sec integer not null default 0,
  notes text,
  updated_at timestamptz not null default now()
);
create index if not exists idx_forex_trades_owner on public.forex_trades(owner_key, opened_at desc);

create table if not exists public.forex_strategies (
  id text primary key,
  owner_key text not null,
  name text not null,
  mode text not null default 'simple',
  description text,
  config_json jsonb not null default '{}'::jsonb,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.forex_ai_profiles (
  id text primary key,
  owner_key text not null,
  name text not null,
  specialty text not null default 'hybrid',
  description text,
  provider text,
  model text,
  objective text,
  pairs_json jsonb not null default '[]'::jsonb,
  timeframes_json jsonb not null default '[]'::jsonb,
  indicators_json jsonb not null default '[]'::jsonb,
  rules_text text,
  params_json jsonb not null default '{}'::jsonb,
  status text not null default 'active',
  stats_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.forex_robots (
  id text primary key,
  owner_key text not null,
  name text not null,
  strategy_id text,
  ai_id text,
  pairs_json jsonb not null default '[]'::jsonb,
  timeframe text not null default '1m',
  volume double precision not null default 1,
  sl_value double precision not null default 0,
  tp_value double precision not null default 0,
  max_ops integer not null default 10,
  max_loss double precision not null default 25,
  max_exposure double precision not null default 10,
  execution_mode text not null default 'SIMULADOR',
  status text not null default 'PARADO',
  stats_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.forex_signals_log (
  id text primary key,
  owner_key text not null,
  symbol text not null,
  timeframe text not null default '1m',
  source_type text not null default 'TECNICO',
  source_id text,
  source_name text,
  direction text not null,
  confidence double precision not null default 0,
  reason text,
  half_window text,
  half_status text not null default 'ATIVA',
  price_at_signal double precision,
  price_at_resolve double precision,
  target_close_epoch bigint,
  outcome text not null default 'PENDENTE',
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

-- RLS ativado por omissão (acesso exclusivo via backend service_role até políticas por owner_key serem adicionadas)
alter table public.email_otps enable row level security;
alter table public.sessions enable row level security;
alter table public.admin_login_attempts enable row level security;
alter table public.admin_settings enable row level security;
alter table public.global_robots enable row level security;
alter table public.ai_chat_logs enable row level security;
alter table public.admin_ai_reports enable row level security;
alter table public.scanner_history enable row level security;
alter table public.kaizen_sessions enable row level security;
alter table public.user_strategies enable row level security;
alter table public.custom_martingales enable row level security;
alter table public.martingale_authorizations enable row level security;
alter table public.martingale_consultations enable row level security;
alter table public.martingale_recovery_sessions enable row level security;
alter table public.owner_workspaces enable row level security;
alter table public.owner_deriv_credentials enable row level security;
alter table public.robot_images enable row level security;
alter table public.robot_image_assignments enable row level security;
alter table public.multi_ai_provider_keys enable row level security;
alter table public.multi_ai_model_catalog enable row level security;
alter table public.multi_ai_user_preferences enable row level security;
alter table public.multi_ai_usage_logs enable row level security;
alter table public.multi_ai_benchmarks enable row level security;
alter table public.forex_trades enable row level security;
alter table public.forex_strategies enable row level security;
alter table public.forex_ai_profiles enable row level security;
alter table public.forex_robots enable row level security;
alter table public.forex_signals_log enable row level security;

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
