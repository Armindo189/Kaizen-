import { DatabaseSync } from 'node:sqlite';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const IS_VERCEL = Boolean(process.env.VERCEL);
const DEFAULT_DB_PATH = IS_VERCEL ? '/tmp/deriv_pro.sqlite' : './data/deriv_pro.sqlite';
const DB_PATH = path.resolve(process.cwd(), process.env.DATABASE_PATH || DEFAULT_DB_PATH);
export const DB_RUNTIME_INFO = {
  isVercel: IS_VERCEL,
  ephemeral: IS_VERCEL && !process.env.DATABASE_PATH,
  path: DB_PATH
};

if (IS_VERCEL && !process.env.DATABASE_PATH && !fs.existsSync(DB_PATH)) {
  const seedCandidates = [
    path.resolve(process.cwd(), './data/deriv_pro.sqlite')
  ];
  for (const seed of seedCandidates) {
    if (fs.existsSync(seed)) {
      try {
        fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
        fs.copyFileSync(seed, DB_PATH);
        break;
      } catch (seedErr) {
        console.warn('[Database] Não foi possível copiar seed SQLite para /tmp:', seedErr);
      }
    }
  }
}

function cleanupAuxiliaryFiles(basePath: string) {
  for (const ext of ['-wal', '-shm', '-journal']) {
    try {
      const aux = `${basePath}${ext}`;
      if (fs.existsSync(aux)) {
        fs.unlinkSync(aux);
      }
    } catch {}
  }
}

function openOrCreateDatabase(filePath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const tryOpen = (targetPath: string): DatabaseSync => {
    const instance = new DatabaseSync(targetPath);

    // Quick integrity check to detect corrupt pages immediately
    try {
      const result = instance.prepare('PRAGMA quick_check;').get() as { quick_check?: string } | undefined;
      if (result?.quick_check && result.quick_check.toLowerCase() !== 'ok') {
        throw new Error(`SQLite quick_check failed: ${result.quick_check}`);
      }
    } catch (checkErr) {
      try { instance.close(); } catch {}
      throw checkErr;
    }

    // Set journal mode: prefer WAL, fall back to DELETE if WAL or shm is unsupported in container
    try {
      instance.exec('PRAGMA journal_mode = WAL;');
    } catch (walErr) {
      console.warn('[Database] WAL journal mode failed, falling back to DELETE mode:', walErr);
      try {
        instance.exec('PRAGMA journal_mode = DELETE;');
      } catch (delErr) {
        console.warn('[Database] DELETE journal mode warning:', delErr);
      }
    }

    instance.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);

    return instance;
  };

  try {
    return tryOpen(filePath);
  } catch (err: any) {
    console.error(`[Database] Error opening database at ${filePath} (${err?.message || err}). Rebuilding clean database...`);

    try {
      if (fs.existsSync(filePath)) {
        const backupPath = `${filePath}.corrupt.${Date.now()}`;
        try {
          fs.renameSync(filePath, backupPath);
          console.warn(`[Database] Quarantined corrupted database to ${backupPath}`);
        } catch {
          fs.unlinkSync(filePath);
          console.warn(`[Database] Removed corrupted database ${filePath}`);
        }
      }
    } catch (cleanupErr) {
      console.warn('[Database] Cleanup warning:', cleanupErr);
    }

    cleanupAuxiliaryFiles(filePath);

    // Re-create pristine database
    return tryOpen(filePath);
  }
}

export const db = openOrCreateDatabase(DB_PATH);

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT,
      age INTEGER,
      country TEXT,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'pending_onboarding',
      onboarding_accepted_at TEXT,
      profile_completed_at TEXT,
      ai_access_tier TEXT NOT NULL DEFAULT 'normal',
      ai_strategies_count INTEGER NOT NULL DEFAULT 0,
      unlimited_granted_at TEXT,
      api_connected INTEGER NOT NULL DEFAULT 0,
      api_account_id TEXT,
      last_login_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_last_login ON users(last_login_at);

    CREATE TABLE IF NOT EXISTS email_otps (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'login',
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_otps_email ON email_otps(email, created_at);

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      subject_type TEXT NOT NULL, -- 'user' | 'admin'
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      ip TEXT,
      user_agent TEXT,
      last_seen_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS user_workspace_data (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      strategies_json TEXT NOT NULL DEFAULT '[]',
      active_strategy_id TEXT,
      trash_json TEXT NOT NULL DEFAULT '[]',
      logs_json TEXT NOT NULL DEFAULT '[]',
      settings_json TEXT NOT NULL DEFAULT '{}',
      runtime_risk_json TEXT,
      sinais_json TEXT,
      ai_history_json TEXT NOT NULL DEFAULT '[]',
      backtest_results_json TEXT NOT NULL DEFAULT '[]',
      trade_history_json TEXT NOT NULL DEFAULT '[]',
      hybrid_history_json TEXT NOT NULL DEFAULT '[]',
      ai_chat_history_json TEXT NOT NULL DEFAULT '[]',
      preferences_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_deriv_credentials (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      encrypted_pat TEXT NOT NULL,
      account_type TEXT NOT NULL DEFAULT 'demo',
      account_id TEXT,
      connected INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      last_cleared_at TEXT,
      cleared_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS ai_generation_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      strategy_name TEXT,
      target TEXT NOT NULL,
      model TEXT,
      prompt_summary TEXT,
      success INTEGER NOT NULL DEFAULT 0,
      consumed_quota INTEGER NOT NULL DEFAULT 0,
      error_msg TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_logs_user ON ai_generation_logs(user_id, created_at);

    CREATE TABLE IF NOT EXISTS support_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name TEXT,
      user_email TEXT NOT NULL,
      user_country TEXT,
      type TEXT NOT NULL, -- 'unlimited_request' | 'message' | 'sms_request'
      subject TEXT,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Novo',
      admin_reply TEXT,
      replied_at TEXT,
      sms_requested INTEGER NOT NULL DEFAULT 0,
      sms_status TEXT DEFAULT 'not_requested',
      sms_provider_info TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_support_user ON support_requests(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_support_status ON support_requests(status, created_at);

    CREATE TABLE IF NOT EXISTS user_bans (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      reason TEXT NOT NULL,
      permanent INTEGER NOT NULL DEFAULT 0,
      starts_at TEXT NOT NULL,
      ends_at TEXT,
      lifted_at TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bans_user ON user_bans(user_id, active);

    CREATE TABLE IF NOT EXISTS blocked_emails (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,
      blocked_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      target_user_id TEXT,
      target_email TEXT,
      details TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_logs(created_at);

    CREATE TABLE IF NOT EXISTS admin_login_attempts (
      ip TEXT PRIMARY KEY,
      failed_count INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      last_attempt_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS global_robots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT 'dashboard',
      strategy_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unlocked',
      source TEXT NOT NULL DEFAULT 'system',
      added_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_global_robots_status ON global_robots(status, created_at);

    CREATE TABLE IF NOT EXISTS ai_chat_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_email TEXT,
      user_name TEXT,
      question TEXT NOT NULL,
      answer_summary TEXT,
      model TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_chat_logs_created ON ai_chat_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_ai_chat_logs_user ON ai_chat_logs(user_id, created_at);

    CREATE TABLE IF NOT EXISTS admin_ai_reports (
      id TEXT PRIMARY KEY,
      model TEXT,
      scope_summary TEXT,
      report_markdown TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scanner_history (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      screen_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      strategies_count INTEGER NOT NULL DEFAULT 0,
      markets_count INTEGER NOT NULL DEFAULT 0,
      best_strategy_name TEXT,
      best_market TEXT,
      best_period TEXT,
      payload_json TEXT NOT NULL,
      errors_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_scanner_history_owner ON scanner_history(owner_key, created_at);

    CREATE TABLE IF NOT EXISTS kaizen_sessions (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'virtual',
      status TEXT NOT NULL DEFAULT 'idle',
      summary_json TEXT NOT NULL DEFAULT '{}',
      config_json TEXT NOT NULL DEFAULT '{}',
      decisions_json TEXT NOT NULL DEFAULT '[]',
      trades_json TEXT NOT NULL DEFAULT '[]',
      errors_json TEXT NOT NULL DEFAULT '[]',
      recovery_json TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_kaizen_sessions_owner ON kaizen_sessions(owner_key, started_at);

    CREATE TABLE IF NOT EXISTS user_strategies (
      id TEXT PRIMARY KEY,
      strategy_key TEXT NOT NULL,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      owner_email TEXT NOT NULL,
      owner_name TEXT,
      name TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'manual',
      target_type TEXT NOT NULL DEFAULT 'dashboard',
      compatible_markets TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      version INTEGER NOT NULL DEFAULT 1,
      strategy_json TEXT NOT NULL,
      history_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(owner_user_id, strategy_key)
    );

    CREATE INDEX IF NOT EXISTS idx_user_strategies_owner ON user_strategies(owner_user_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_user_strategies_status ON user_strategies(status, target_type);

    CREATE TABLE IF NOT EXISTS custom_martingales (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      name TEXT NOT NULL,
      contract_family TEXT NOT NULL DEFAULT 'DIGITS',
      reference_stake REAL NOT NULL DEFAULT 0.35,
      levels_count INTEGER NOT NULL DEFAULT 5,
      steps_json TEXT NOT NULL DEFAULT '[]',
      calc_method TEXT NOT NULL DEFAULT 'proportional',
      on_max_level TEXT NOT NULL DEFAULT 'cap',
      description TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      version_history_json TEXT NOT NULL DEFAULT '[]',
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_custom_mg_owner ON custom_martingales(owner_key, deleted_at, updated_at);

    CREATE TABLE IF NOT EXISTS martingale_authorizations (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      martingale_id TEXT NOT NULL,
      martingale_version INTEGER NOT NULL,
      strategy_id TEXT NOT NULL,
      strategy_name TEXT,
      strategy_version INTEGER NOT NULL DEFAULT 1,
      contract_signature TEXT NOT NULL,
      contract_json TEXT NOT NULL,
      strategy_base_stake REAL NOT NULL,
      reference_stake REAL NOT NULL,
      scale_factor REAL NOT NULL,
      adapted_steps_json TEXT NOT NULL,
      consulted_levels INTEGER NOT NULL DEFAULT 0,
      consultation_session_id TEXT,
      status TEXT NOT NULL DEFAULT 'authorized',
      invalidation_reason TEXT,
      authorized_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mg_auth_owner ON martingale_authorizations(owner_key, martingale_id, strategy_id, status);

    CREATE TABLE IF NOT EXISTS martingale_consultations (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      owner_key TEXT NOT NULL,
      martingale_id TEXT NOT NULL,
      martingale_name TEXT,
      martingale_version INTEGER NOT NULL DEFAULT 1,
      strategy_id TEXT,
      strategy_name TEXT,
      strategy_version INTEGER NOT NULL DEFAULT 1,
      level_index INTEGER NOT NULL DEFAULT 1,
      contract_json TEXT NOT NULL,
      original_stake REAL NOT NULL,
      adapted_stake REAL NOT NULL,
      payout REAL,
      net_profit REAL,
      accumulated_loss REAL,
      exposure REAL,
      possible_result REAL,
      proposal_id TEXT,
      date_expiry INTEGER,
      raw_summary_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'ok',
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mg_consult_owner ON martingale_consultations(owner_key, created_at);
    CREATE INDEX IF NOT EXISTS idx_mg_consult_session ON martingale_consultations(session_id, level_index);

    CREATE TABLE IF NOT EXISTS martingale_recovery_sessions (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      screen TEXT NOT NULL DEFAULT 'dashboard',
      strategy_id TEXT NOT NULL,
      martingale_id TEXT,
      martingale_version INTEGER,
      authorization_id TEXT,
      state_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mg_rec_owner ON martingale_recovery_sessions(owner_key, screen, strategy_id);

    CREATE TABLE IF NOT EXISTS owner_workspaces (
      owner_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS owner_deriv_credentials (
      owner_key TEXT PRIMARY KEY,
      encrypted_pat TEXT NOT NULL,
      account_type TEXT NOT NULL DEFAULT 'demo',
      account_id TEXT,
      connected INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS multi_ai_provider_keys (
      provider_id TEXT PRIMARY KEY,
      encrypted_key TEXT NOT NULL,
      key_hint TEXT,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS multi_ai_model_catalog (
      provider_id TEXT PRIMARY KEY,
      models_json TEXT NOT NULL DEFAULT '[]',
      meta_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS multi_ai_user_preferences (
      owner_key TEXT PRIMARY KEY,
      preferences_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS multi_ai_usage_logs (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      service_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      audio_seconds REAL NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      cost_tier TEXT NOT NULL DEFAULT 'unknown',
      status TEXT NOT NULL DEFAULT 'ok',
      error_code TEXT,
      error_message TEXT,
      switched_from TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_multi_ai_usage_owner ON multi_ai_usage_logs(owner_key, created_at);
    CREATE INDEX IF NOT EXISTS idx_multi_ai_usage_provider ON multi_ai_usage_logs(provider_id, created_at);

    CREATE TABLE IF NOT EXISTS multi_ai_benchmarks (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      category TEXT NOT NULL,
      quality_score REAL,
      speed_ms INTEGER,
      success_rate REAL,
      sample_ok INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      last_tested_at TEXT NOT NULL,
      UNIQUE(provider_id, model_id, category)
    );

    CREATE INDEX IF NOT EXISTS idx_multi_ai_bench_cat ON multi_ai_benchmarks(category, provider_id);

    CREATE TABLE IF NOT EXISTS robot_images (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Personalizada',
      source TEXT NOT NULL DEFAULT 'ai_generated',
      prompt TEXT,
      provider TEXT,
      model TEXT,
      mime_type TEXT NOT NULL DEFAULT 'image/png',
      image_data_url TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_robot_images_owner ON robot_images(owner_key, created_at);

    CREATE TABLE IF NOT EXISTS robot_image_assignments (
      owner_key TEXT NOT NULL,
      robot_key TEXT NOT NULL,
      image_id TEXT NOT NULL,
      image_url TEXT NOT NULL,
      image_name TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_key, robot_key)
    );

    -- =========================================================================
    -- MÓDULO FOREX AI TRADE (isolado, sem alterar tabelas existentes)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS forex_trades (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      execution_mode TEXT NOT NULL DEFAULT 'SIMULADOR',
      symbol TEXT NOT NULL,
      pair_name TEXT,
      direction TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'MANUAL',
      source_id TEXT,
      source_name TEXT,
      strategy_id TEXT,
      ai_id TEXT,
      robot_id TEXT,
      signal_id TEXT,
      timeframe TEXT NOT NULL DEFAULT '1m',
      volume REAL NOT NULL DEFAULT 1,
      entry_price REAL NOT NULL,
      exit_price REAL,
      bid_at_entry REAL,
      ask_at_entry REAL,
      spread_at_entry REAL,
      price_source TEXT NOT NULL DEFAULT 'quote',
      sl_price REAL,
      tp_price REAL,
      pnl REAL NOT NULL DEFAULT 0,
      outcome TEXT NOT NULL DEFAULT 'OPEN',
      status TEXT NOT NULL DEFAULT 'ABERTA',
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_forex_trades_owner ON forex_trades(owner_key, opened_at DESC);
    CREATE INDEX IF NOT EXISTS idx_forex_trades_symbol ON forex_trades(owner_key, symbol, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_forex_trades_signal_unique ON forex_trades(owner_key, signal_id) WHERE signal_id IS NOT NULL AND signal_id <> '';

    CREATE TABLE IF NOT EXISTS forex_strategies (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      name TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'simple',
      description TEXT,
      config_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_forex_strategies_owner ON forex_strategies(owner_key, updated_at DESC);

    CREATE TABLE IF NOT EXISTS forex_ai_profiles (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      name TEXT NOT NULL,
      specialty TEXT NOT NULL DEFAULT 'hybrid',
      description TEXT,
      provider TEXT,
      model TEXT,
      objective TEXT,
      pairs_json TEXT NOT NULL DEFAULT '[]',
      timeframes_json TEXT NOT NULL DEFAULT '[]',
      indicators_json TEXT NOT NULL DEFAULT '[]',
      rules_text TEXT,
      params_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      stats_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_forex_ai_profiles_owner ON forex_ai_profiles(owner_key, updated_at DESC);

    CREATE TABLE IF NOT EXISTS forex_robots (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      name TEXT NOT NULL,
      strategy_id TEXT,
      ai_id TEXT,
      pairs_json TEXT NOT NULL DEFAULT '[]',
      timeframe TEXT NOT NULL DEFAULT '1m',
      volume REAL NOT NULL DEFAULT 1,
      sl_value REAL NOT NULL DEFAULT 0,
      tp_value REAL NOT NULL DEFAULT 0,
      max_ops INTEGER NOT NULL DEFAULT 10,
      max_loss REAL NOT NULL DEFAULT 25,
      max_exposure REAL NOT NULL DEFAULT 10,
      execution_mode TEXT NOT NULL DEFAULT 'SIMULADOR',
      status TEXT NOT NULL DEFAULT 'PARADO',
      stats_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_forex_robots_owner ON forex_robots(owner_key, updated_at DESC);

    CREATE TABLE IF NOT EXISTS forex_signals_log (
      id TEXT PRIMARY KEY,
      owner_key TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL DEFAULT '1m',
      source_type TEXT NOT NULL DEFAULT 'TECNICO',
      source_id TEXT,
      source_name TEXT,
      direction TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      reason TEXT,
      half_window TEXT,
      half_status TEXT NOT NULL DEFAULT 'ATIVA',
      price_at_signal REAL,
      price_at_resolve REAL,
      target_close_epoch INTEGER,
      outcome TEXT NOT NULL DEFAULT 'PENDENTE',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_forex_signals_owner ON forex_signals_log(owner_key, created_at DESC);
  `);

  // Safe migration for numeric custom AI strategy limit per user
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some(c => c.name === 'ai_strategy_limit')) {
    db.exec(`ALTER TABLE users ADD COLUMN ai_strategy_limit INTEGER NOT NULL DEFAULT 2;`);
  }

  // Safe migration for global_robots private-by-default & versioning
  const robotCols = db.prepare('PRAGMA table_info(global_robots)').all() as Array<{ name: string }>;
  let addedVisibilityCol = false;
  if (!robotCols.some(c => c.name === 'visibility')) {
    db.exec(`ALTER TABLE global_robots ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';`);
    addedVisibilityCol = true;
  }
  if (!robotCols.some(c => c.name === 'is_published')) {
    db.exec(`ALTER TABLE global_robots ADD COLUMN is_published INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!robotCols.some(c => c.name === 'version')) {
    db.exec(`ALTER TABLE global_robots ADD COLUMN version INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!robotCols.some(c => c.name === 'version_history_json')) {
    db.exec(`ALTER TABLE global_robots ADD COLUMN version_history_json TEXT NOT NULL DEFAULT '[]';`);
  }
  // Existing built-in/legacy rows created before visibility migration keep published access
  if (addedVisibilityCol) {
    db.exec(`UPDATE global_robots SET visibility = 'published', is_published = 1 WHERE source = 'system' OR added_by = 'system' OR is_published = 0;`);
  } else {
    db.exec(`UPDATE global_robots SET visibility = 'published', is_published = 1 WHERE source = 'system';`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_global_robots_visibility ON global_robots(is_published, visibility, created_at);`);

  // Normalize emails defensively on startup (skip if colliding case variants exist, preserve canonical lowercase)
  try {
    const rawUsers = db.prepare('SELECT id, email FROM users').all() as Array<{ id: string; email: string }>;
    for (const u of rawUsers) {
      const norm = String(u.email || '').trim().toLowerCase();
      if (norm && norm !== u.email) {
        const collision = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id != ?').get(norm, u.id);
        if (!collision) {
          db.prepare('UPDATE users SET email = ? WHERE id = ?').run(norm, u.id);
        }
      }
    }
  } catch (e) {
    console.warn('[DB Email Norm]:', e);
  }

  // Idempotent cleanup: remove any legacy internal Martingale from stored strategies & workspaces
  try {
    const robotRows = db.prepare('SELECT id, strategy_json FROM global_robots').all() as Array<{ id: string; strategy_json: string }>;
    for (const row of robotRows) {
      try {
        const parsed = JSON.parse(row.strategy_json || 'null');
        if (!parsed || typeof parsed !== 'object') continue;
        const cleaned = sanitizeStrategyNoInternalMartingaleServer(parsed);
        const nextJson = JSON.stringify(cleaned);
        if (nextJson !== row.strategy_json) {
          db.prepare('UPDATE global_robots SET strategy_json = ? WHERE id = ?').run(nextJson, row.id);
        }
      } catch {}
    }

    const userStratRows = db.prepare('SELECT id, strategy_json FROM user_strategies').all() as Array<{ id: string; strategy_json: string }>;
    for (const row of userStratRows) {
      try {
        const parsed = JSON.parse(row.strategy_json || 'null');
        if (!parsed || typeof parsed !== 'object') continue;
        const cleaned = sanitizeStrategyNoInternalMartingaleServer(parsed);
        const nextJson = JSON.stringify(cleaned);
        if (nextJson !== row.strategy_json) {
          db.prepare('UPDATE user_strategies SET strategy_json = ? WHERE id = ?').run(nextJson, row.id);
        }
      } catch {}
    }

    const wsRows = db.prepare('SELECT user_id, strategies_json, trash_json, runtime_risk_json FROM user_workspace_data').all() as Array<{
      user_id: string;
      strategies_json: string;
      trash_json: string;
      runtime_risk_json: string | null;
    }>;
    for (const row of wsRows) {
      try {
        let nextStratsJson = row.strategies_json;
        let nextTrashJson = row.trash_json;
        let nextRrJson = row.runtime_risk_json;
        let dirty = false;

        try {
          const arr = JSON.parse(row.strategies_json || '[]');
          if (Array.isArray(arr)) {
            const cleanedArr = arr.map(s => sanitizeStrategyNoInternalMartingaleServer(s));
            const ser = JSON.stringify(cleanedArr);
            if (ser !== row.strategies_json) {
              nextStratsJson = ser;
              dirty = true;
            }
          }
        } catch {}

        try {
          const trashArr = JSON.parse(row.trash_json || '[]');
          if (Array.isArray(trashArr)) {
            const cleanedTrash = trashArr.map(s => sanitizeStrategyNoInternalMartingaleServer(s));
            const ser = JSON.stringify(cleanedTrash);
            if (ser !== row.trash_json) {
              nextTrashJson = ser;
              dirty = true;
            }
          }
        } catch {}

        if (row.runtime_risk_json) {
          try {
            const rr = JSON.parse(row.runtime_risk_json);
            const cleanedRr = sanitizeRuntimeRiskNoStrategyServer(rr);
            const ser = JSON.stringify(cleanedRr);
            if (ser !== row.runtime_risk_json) {
              nextRrJson = ser;
              dirty = true;
            }
          } catch {}
        }

        if (dirty) {
          db.prepare('UPDATE user_workspace_data SET strategies_json = ?, trash_json = ?, runtime_risk_json = ? WHERE user_id = ?')
            .run(nextStratsJson, nextTrashJson, nextRrJson, row.user_id);
        }
      } catch {}
    }
  } catch (e) {
    console.warn('[DB Martingale Sanitization]:', e);
  }
}

export function sanitizeRuntimeRiskNoStrategyServer<T>(rr: T): T {
  if (!rr || typeof rr !== 'object') return rr;
  const next: any = { ...(rr as any) };
  if (next.mgMode === 'strategy') next.mgMode = 'dashboard';
  if (next.mg && typeof next.mg === 'object') {
    const mgCopy: any = { ...next.mg };
    if (mgCopy.mode === 'strategy') mgCopy.mode = 'dashboard';
    if (mgCopy.type === 'strategy') mgCopy.type = 'none';
    next.mg = mgCopy;
  }
  return next as T;
}

export function sanitizeStrategyNoInternalMartingaleServer<T>(raw: T): T {
  if (!raw || typeof raw !== 'object') return raw;
  const s: any = { ...(raw as any) };
  delete s.martingale;
  delete s.martingaleType;
  delete s.martingaleStages;
  delete s.martingaleFactor;
  delete s.martingaleParts;
  delete s.mg;
  delete s.mgType;
  delete s.mgMode;

  if (s.risk && typeof s.risk === 'object') {
    const riskCopy: any = { ...s.risk };
    delete riskCopy.martingale;
    delete riskCopy.martingaleType;
    delete riskCopy.martingaleStages;
    delete riskCopy.martingaleFactor;
    delete riskCopy.martingaleParts;
    delete riskCopy.mg;
    delete riskCopy.signalPolicy;
    delete riskCopy.mgMode;
    s.risk = riskCopy;
  }

  if (s.config && typeof s.config === 'object') {
    const cfgCopy: any = { ...s.config };
    if (cfgCopy.parameters && typeof cfgCopy.parameters === 'object') {
      const pCopy: any = { ...cfgCopy.parameters };
      delete pCopy.martingale;
      delete pCopy.martingaleType;
      delete pCopy.martingaleStages;
      delete pCopy.martingaleFactor;
      delete pCopy.martingaleParts;
      delete pCopy.martingale_mode;
      delete pCopy.mg;
      delete pCopy.mgType;
      delete pCopy.mgFactor;
      delete pCopy.mgParts;
      delete pCopy.mgSequence;
      delete pCopy.mgFormula;
      cfgCopy.parameters = pCopy;
    }
    const prevMgmt = (cfgCopy.management && typeof cfgCopy.management === 'object') ? { ...cfgCopy.management } : {};
    prevMgmt.martingale = { mode: 'dashboard', type: 'none' };
    prevMgmt.martingale_mode = 'dashboard';
    cfgCopy.management = prevMgmt;
    s.config = cfgCopy;
  }

  if (typeof s.code === 'string' && s.code.length > 0) {
    s.code = s.code
      .replace(/mode\s*:\s*['"]strategy['"]/g, 'mode: "dashboard"')
      .replace(/mgMode\s*:\s*['"]strategy['"]/g, 'mgMode: "dashboard"')
      .replace(/martingale_mode\s*:\s*['"]strategy['"]/g, 'martingale_mode: "dashboard"');
  }

  return s as T;
}

export function normalizeEmail(email: unknown): string {
  return String(email || '').trim().toLowerCase();
}

export function findUserByEmail(email: string): any {
  const norm = normalizeEmail(email);
  if (!norm) return undefined;
  return db.prepare(
    'SELECT * FROM users WHERE LOWER(TRIM(email)) = ? ORDER BY created_at ASC LIMIT 1'
  ).get(norm);
}

export function upsertUserStrategyRecord(params: {
  ownerUserId: string;
  ownerEmail: string;
  ownerName?: string | null;
  strategyKey: string;
  name: string;
  origin?: 'ai' | 'manual' | 'imported' | 'system';
  targetType?: string;
  compatibleMarkets?: string[];
  strategyObj: Record<string, any>;
  changeNote?: string;
}) {
  const nowIso = new Date().toISOString();
  const key = String(params.strategyKey || '').trim().slice(0, 140);
  if (!key || !params.ownerUserId) return null;

  const cleanName = String(params.name || 'Estratégia').trim().slice(0, 140);
  const origin = params.origin || 'manual';
  const cleanStratObj = sanitizeStrategyNoInternalMartingaleServer(params.strategyObj || {});
  const targetType = ['dashboard', 'hybrid', 'accumulators', 'turbos'].includes(String(params.targetType || ''))
    ? String(params.targetType)
    : (cleanStratObj?.isHybrid ? 'hybrid' : 'dashboard');
  const marketsArr = Array.isArray(params.compatibleMarkets)
    ? params.compatibleMarkets.slice(0, 20)
    : (Array.isArray(cleanStratObj?.markets) ? cleanStratObj.markets.slice(0, 20) : []);
  const marketsJson = JSON.stringify(marketsArr);
  const stratJson = JSON.stringify(cleanStratObj);

  const existing = db.prepare(
    'SELECT * FROM user_strategies WHERE owner_user_id = ? AND strategy_key = ?'
  ).get(params.ownerUserId, key) as any;

  if (!existing) {
    const id = crypto.randomUUID();
    const initialHistory = [{
      version: 1,
      updatedAt: nowIso,
      name: cleanName,
      note: params.changeNote || 'Registo inicial da estratégia'
    }];
    db.prepare(`
      INSERT INTO user_strategies (
        id, strategy_key, owner_user_id, owner_email, owner_name, name, origin,
        target_type, compatible_markets, status, version, strategy_json, history_json, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?)
    `).run(
      id,
      key,
      params.ownerUserId,
      normalizeEmail(params.ownerEmail),
      params.ownerName || null,
      cleanName,
      origin,
      targetType,
      marketsJson,
      stratJson,
      JSON.stringify(initialHistory),
      nowIso,
      nowIso
    );
    return db.prepare('SELECT * FROM user_strategies WHERE id = ?').get(id);
  }

  // Preserves original owner_user_id, owner_email, and origin!
  const changed = existing.strategy_json !== stratJson || existing.name !== cleanName || existing.target_type !== targetType;
  if (!changed) {
    return existing;
  }

  let history: any[] = [];
  try { history = JSON.parse(existing.history_json || '[]'); } catch { history = []; }
  if (!Array.isArray(history)) history = [];
  const nextVer = Number(existing.version || 1) + 1;
  history.unshift({
    version: nextVer,
    updatedAt: nowIso,
    name: cleanName,
    note: params.changeNote || 'Atualização de estratégia pelo proprietário'
  });
  history = history.slice(0, 25);

  db.prepare(`
    UPDATE user_strategies
    SET owner_name = COALESCE(NULLIF(TRIM(?), ''), owner_name),
        name = ?,
        target_type = ?,
        compatible_markets = ?,
        version = ?,
        strategy_json = ?,
        history_json = ?,
        updated_at = ?
    WHERE id = ?
  `).run(
    params.ownerName || null,
    cleanName,
    targetType,
    marketsJson,
    nextVer,
    stratJson,
    JSON.stringify(history),
    nowIso,
    existing.id
  );
  return db.prepare('SELECT * FROM user_strategies WHERE id = ?').get(existing.id);
}

// ---------- Criptografia e Hashes ----------

function getServerSecretKey(): Buffer {
  const raw = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET || '';
  if (raw.length >= 16) {
    return crypto.createHash('sha256').update(raw).digest();
  }
  // Fallback determinístico em memória persistido em admin_settings se env não definido
  let row = db.prepare('SELECT value FROM admin_settings WHERE key = ?').get('server_master_key') as { value: string } | undefined;
  if (!row) {
    const generated = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO admin_settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      'server_master_key',
      generated,
      new Date().toISOString()
    );
    row = { value: generated };
  }
  return crypto.createHash('sha256').update(row.value).digest();
}

export function encryptSensitiveToken(plainText: string): string {
  const key = getServerSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${authTag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptSensitiveToken(payload: string): string | null {
  try {
    const parts = String(payload || '').split('.');
    if (parts.length !== 3) return null;
    const [ivB64, tagB64, encB64] = parts;
    const key = getServerSecretKey();
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const encrypted = Buffer.from(encB64, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function hashSha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashScrypt(secret: string, existingSalt?: string): string {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyScrypt(secret: string, stored: string): boolean {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(secret, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function recordAdminAudit(action: string, targetUserId: string | null, targetEmail: string | null, details: string, ip?: string | null) {
  db.prepare(`
    INSERT INTO admin_audit_logs (id, action, target_user_id, target_email, details, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    action,
    targetUserId,
    targetEmail,
    details,
    ip || null,
    new Date().toISOString()
  );
}

// ---------- Regras Automáticas: Banimentos Expirados & Regra dos 7 Dias ----------

export function liftExpiredBans(nowIso?: string): number {
  const now = nowIso || new Date().toISOString();
  const expired = db.prepare(`
    SELECT id, user_id, email FROM user_bans
    WHERE active = 1 AND permanent = 0 AND ends_at IS NOT NULL AND ends_at <= ?
  `).all(now) as Array<{ id: string; user_id: string; email: string }>;

  if (!expired.length) return 0;

  for (const b of expired) {
    db.prepare(`UPDATE user_bans SET active = 0, lifted_at = ? WHERE id = ?`).run(now, b.id);
    const stillBanned = db.prepare(`
      SELECT id FROM user_bans WHERE user_id = ? AND active = 1
    `).get(b.user_id);
    if (!stillBanned) {
      db.prepare(`
        UPDATE users
        SET status = CASE WHEN profile_completed_at IS NOT NULL THEN 'active' ELSE 'pending_onboarding' END,
            updated_at = ?
        WHERE id = ? AND status = 'banned'
      `).run(now, b.user_id);
      recordAdminAudit('BAN_AUTO_EXPIRED', b.user_id, b.email, 'Banimento temporário expirado e acesso restaurado automaticamente.', null);
    }
  }
  return expired.length;
}

export function cleanupInactiveDerivCredentials(inactivityDays = 7): {
  cleanedUsers: number;
  cleanedSessions: number;
  affectedUserIds: string[];
} {
  const cutoffIso = new Date(Date.now() - inactivityDays * 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date().toISOString();

  const candidates = db.prepare(`
    SELECT u.id, u.email, u.last_login_at
    FROM users u
    LEFT JOIN user_deriv_credentials c ON c.user_id = u.id
    WHERE u.last_login_at <= ?
      AND (c.user_id IS NOT NULL OR u.api_connected = 1 OR u.api_account_id IS NOT NULL)
  `).all(cutoffIso) as Array<{ id: string; email: string; last_login_at: string }>;

  const affectedUserIds: string[] = [];
  for (const u of candidates) {
    db.prepare(`DELETE FROM user_deriv_credentials WHERE user_id = ?`).run(u.id);
    db.prepare(`
      UPDATE users
      SET api_connected = 0,
          api_account_id = NULL,
          updated_at = ?
      WHERE id = ?
    `).run(nowIso, u.id);
    db.prepare(`
      UPDATE sessions
      SET revoked_at = COALESCE(revoked_at, ?)
      WHERE user_id = ?
    `).run(nowIso, u.id);
    affectedUserIds.push(u.id);
    recordAdminAudit(
      'API_CLEANUP_7_DAYS',
      u.id,
      u.email,
      `Credenciais API Deriv removidas por inatividade >= ${inactivityDays} dias (último acesso: ${u.last_login_at}). Perfil e históricos preservados.`,
      null
    );
  }

  // Limpa OTPs expirados ou consumidos com mais de 24h e sessões expiradas há mais de 7 dias
  const otpCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`DELETE FROM email_otps WHERE created_at <= ?`).run(otpCutoff);
  const sessRes = db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(cutoffIso);

  return {
    cleanedUsers: affectedUserIds.length,
    cleanedSessions: Number(sessRes.changes || 0),
    affectedUserIds
  };
}
