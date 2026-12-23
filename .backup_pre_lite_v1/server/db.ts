import { DatabaseSync } from 'node:sqlite';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DB_PATH = path.resolve(process.cwd(), process.env.DATABASE_PATH || './data/deriv_pro.sqlite');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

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
  `);

  // Safe migration for numeric custom AI strategy limit per user
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some(c => c.name === 'ai_strategy_limit')) {
    db.exec(`ALTER TABLE users ADD COLUMN ai_strategy_limit INTEGER NOT NULL DEFAULT 2;`);
  }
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
