import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  db,
  encryptSensitiveToken,
  decryptSensitiveToken,
  hashSha256,
  hashScrypt,
  verifyScrypt,
  timingSafeStringEqual,
  recordAdminAudit,
  liftExpiredBans,
  cleanupInactiveDerivCredentials,
  normalizeEmail,
  findUserByEmail,
  upsertUserStrategyRecord,
  sanitizeStrategyNoInternalMartingaleServer,
  sanitizeRuntimeRiskNoStrategyServer
} from './db.ts';
import {
  isEmailProviderConfigured,
  isSmsProviderConfigured,
  sendOtpEmail,
  sendAdminSmsNotification
} from './notifications.ts';

export const SESSION_COOKIE_NAME = 'dpb_session';
export const FREE_AI_STRATEGY_LIMIT = 2;

export interface AuthContext {
  sessionId: string;
  subjectType: 'user' | 'admin';
  userId: string | null;
  user?: any;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie || '';
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const origin = String(req.headers.origin || req.headers.referer || '').toLowerCase();
  return Boolean(
    req.secure ||
    fwdProto === 'https' ||
    origin.startsWith('https://') ||
    String(process.env.APP_URL || '').toLowerCase().startsWith('https://')
  );
}

function setSessionCookie(req: Request, res: Response, rawToken: string, maxAgeSeconds: number) {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response) {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractSessionToken(req: Request): string | null {
  const hdr = req.headers['x-session-token'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  const authz = req.headers['authorization'];
  if (typeof authz === 'string' && /^Bearer\s+/i.test(authz)) {
    const t = authz.replace(/^Bearer\s+/i, '').trim();
    if (t) return t;
  }
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME];
  return null;
}

function getActiveBanForUser(userId: string | null, email: string) {
  liftExpiredBans();
  const now = new Date().toISOString();
  const blocked = db.prepare('SELECT id, email, reason, created_at FROM blocked_emails WHERE LOWER(TRIM(email)) = ?').get(normalizeEmail(email)) as any;
  if (blocked) {
    return { kind: 'blocked_email' as const, permanent: true, reason: blocked.reason, endsAt: null };
  }
  if (!userId) return null;
  const ban = db.prepare(`
    SELECT id, reason, permanent, starts_at, ends_at
    FROM user_bans
    WHERE user_id = ? AND active = 1 AND (permanent = 1 OR ends_at IS NULL OR ends_at > ?)
    ORDER BY created_at DESC LIMIT 1
  `).get(userId, now) as any;
  if (ban) {
    return {
      kind: 'user_ban' as const,
      permanent: Boolean(ban.permanent),
      reason: ban.reason,
      startsAt: ban.starts_at,
      endsAt: ban.ends_at
    };
  }
  return null;
}

export function resolveAuth(req: Request): AuthContext | null {
  const token = extractSessionToken(req);
  if (!token) return null;
  const tokenHash = hashSha256(token);
  const now = new Date().toISOString();
  const sess = db.prepare(`
    SELECT id, subject_type, user_id, expires_at, revoked_at
    FROM sessions
    WHERE token_hash = ?
  `).get(tokenHash) as any;

  if (!sess || sess.revoked_at || sess.expires_at <= now) {
    return null;
  }

  if (sess.subject_type === 'admin') {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, sess.id);
    return { sessionId: sess.id, subjectType: 'admin', userId: null };
  }

  if (!sess.user_id) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id) as any;
  if (!user) return null;

  const ban = getActiveBanForUser(user.id, user.email);
  if (ban || user.status === 'permanently_blocked' || user.status === 'banned') {
    // Revoga imediatamente qualquer sessão ativa de utilizador banido/bloqueado
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(now, sess.id);
    return null;
  }

  db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, sess.id);
  return { sessionId: sess.id, subjectType: 'user', userId: user.id, user };
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const auth = resolveAuth(req);
  if (!auth) {
    return res.status(401).json({ error: 'Sessão inválida ou expirada. Inicie sessão novamente.', code: 'AUTH_REQUIRED' });
  }
  req.auth = auth;
  return next();
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  const auth = resolveAuth(req);
  if (!auth) {
    return res.status(401).json({ error: 'Autenticação necessária.', code: 'AUTH_REQUIRED' });
  }
  if (auth.subjectType !== 'user' || !auth.user) {
    return res.status(403).json({ error: 'Endpoint exclusivo para contas de utilizador.' });
  }
  req.auth = auth;
  return next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const auth = resolveAuth(req);
  if (!auth) {
    return res.status(401).json({ error: 'Sessão administrativa expirada ou não autenticada.', code: 'ADMIN_AUTH_REQUIRED' });
  }
  if (auth.subjectType !== 'admin') {
    return res.status(403).json({ error: 'Acesso negado. Apenas administradores autenticados podem aceder a este recurso.', code: 'FORBIDDEN_ADMIN_ONLY' });
  }
  req.auth = auth;
  return next();
}

function getOnboardingStep(user: any): 'welcome' | 'profile' | 'ready' {
  if (!user.onboarding_accepted_at) return 'welcome';
  if (!user.profile_completed_at) return 'profile';
  return 'ready';
}

export function buildQuotaInfo(user: any, isAdmin = false) {
  if (isAdmin) {
    return {
      tier: 'unlimited',
      used: 0,
      limit: null,
      remaining: null,
      unlimited: true,
      canGenerate: true
    };
  }
  const unlimited = user?.ai_access_tier === 'unlimited';
  const rawLimit = user?.ai_strategy_limit;
  const limitVal = unlimited
    ? null
    : Math.max(0, Number.isFinite(Number(rawLimit)) ? Math.floor(Number(rawLimit)) : FREE_AI_STRATEGY_LIMIT);
  const used = Number(user?.ai_strategies_count || 0);
  const remaining = unlimited ? null : Math.max(0, (limitVal as number) - used);
  const tier = unlimited ? 'unlimited' : (limitVal !== FREE_AI_STRATEGY_LIMIT ? 'custom' : 'normal');
  return {
    tier,
    used,
    limit: limitVal,
    remaining,
    unlimited,
    canGenerate: unlimited || used < (limitVal as number)
  };
}

function sanitizeUserForClient(user: any) {
  const ageNum = user.age !== null && user.age !== undefined ? Number(user.age) : null;
  const isUnderage = ageNum !== null && ageNum < 18;
  const aiLimit = user.ai_strategy_limit !== null && user.ai_strategy_limit !== undefined
    ? Math.max(0, Math.floor(Number(user.ai_strategy_limit)))
    : FREE_AI_STRATEGY_LIMIT;
  return {
    id: user.id,
    email: user.email,
    name: user.name || null,
    age: ageNum,
    country: user.country || null,
    role: 'user',
    status: user.status,
    onboardingStep: getOnboardingStep(user),
    onboardingAcceptedAt: user.onboarding_accepted_at || null,
    profileCompletedAt: user.profile_completed_at || null,
    aiAccessTier: user.ai_access_tier,
    aiStrategyLimit: aiLimit,
    aiStrategiesCount: Number(user.ai_strategies_count || 0),
    unlimitedGrantedAt: user.unlimited_granted_at || null,
    apiConnected: Boolean(user.api_connected),
    apiAccountId: user.api_account_id || null,
    isUnderage,
    apiAllowed: ageNum === null ? false : ageNum >= 18,
    lastLoginAt: user.last_login_at,
    createdAt: user.created_at
  };
}

function ensureUserWorkspaceRow(userId: string) {
  const existing = db.prepare('SELECT user_id FROM user_workspace_data WHERE user_id = ?').get(userId);
  if (!existing) {
    db.prepare(`
      INSERT INTO user_workspace_data (user_id, updated_at)
      VALUES (?, ?)
    `).run(userId, new Date().toISOString());
  }
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readWorkspaceForUser(userId: string) {
  ensureUserWorkspaceRow(userId);
  const row = db.prepare('SELECT * FROM user_workspace_data WHERE user_id = ?').get(userId) as any;
  const prefs = parseJsonSafe<Record<string, any>>(row?.preferences_json, {});
  if (!Number.isFinite(Number(prefs.schemaVersion))) {
    prefs.schemaVersion = 1;
  }
  const rawStrats = parseJsonSafe<any[]>(row?.strategies_json, []);
  const rawTrash = parseJsonSafe<any[]>(row?.trash_json, []);
  return {
    schemaVersion: Number(prefs.schemaVersion || 1),
    strategies: Array.isArray(rawStrats) ? rawStrats.map(s => sanitizeStrategyNoInternalMartingaleServer(s)) : [],
    activeStrategyId: row?.active_strategy_id || null,
    trash: Array.isArray(rawTrash) ? rawTrash.map(s => sanitizeStrategyNoInternalMartingaleServer(s)) : [],
    logs: parseJsonSafe(row?.logs_json, []),
    settings: parseJsonSafe(row?.settings_json, {}),
    runtimeRisk: sanitizeRuntimeRiskNoStrategyServer(parseJsonSafe(row?.runtime_risk_json, null)),
    sinais: parseJsonSafe(row?.sinais_json, null),
    aiHistory: parseJsonSafe(row?.ai_history_json, []),
    backtestResults: parseJsonSafe(row?.backtest_results_json, []),
    tradeHistory: parseJsonSafe(row?.trade_history_json, []),
    hybridHistory: parseJsonSafe(row?.hybrid_history_json, []),
    aiChatHistory: parseJsonSafe(row?.ai_chat_history_json, []),
    preferences: prefs,
    updatedAt: row?.updated_at || null
  };
}

function verifyAdminCode(inputCode: string): boolean {
  const trimmed = String(inputCode || '').trim();
  if (!trimmed) return false;
  const customHashRow = db.prepare('SELECT value FROM admin_settings WHERE key = ?').get('admin_code_hash') as { value: string } | undefined;
  if (customHashRow?.value) {
    return verifyScrypt(trimmed, customHashRow.value);
  }
  const envCode = process.env.ADMIN_ACCESS_CODE;
  if (!envCode || !envCode.trim()) return false;
  return timingSafeStringEqual(trimmed, envCode.trim());
}

const GOOGLE_SECURETOKEN_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let cachedFirebaseCerts: { certs: Record<string, string>; expiresAtMs: number } | null = null;

function getFirebaseProjectId(): string | null {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed?.projectId) return String(parsed.projectId);
    }
  } catch {
    // Ignore file read errors and fallback to env
  }
  return process.env.FIREBASE_PROJECT_ID || null;
}

async function fetchGoogleSecureTokenCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedFirebaseCerts && cachedFirebaseCerts.expiresAtMs > now) {
    return cachedFirebaseCerts.certs;
  }
  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`Falha ao obter certificados públicos Google (${resp.status}).`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, parseInt(maxAgeMatch[1], 10)) : 300;
  cachedFirebaseCerts = {
    certs,
    expiresAtMs: now + maxAgeSec * 1000
  };
  return certs;
}

async function verifyFirebaseIdToken(idToken: string, expectedProjectId: string) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) {
    throw new Error('Token de autenticação Google inválido.');
  }
  let header: any;
  let payload: any;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('Formato do token Google inválido.');
  }

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    throw new Error('Algoritmo ou identificador de chave do token inválido.');
  }

  let certs = await fetchGoogleSecureTokenCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await fetchGoogleSecureTokenCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Certificado de assinatura Google não encontrado.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const sigBuf = Buffer.from(parts[2], 'base64url');
  if (!verifier.verify(certPem, sigBuf)) {
    throw new Error('Assinatura digital do token Google inválida.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload?.aud !== expectedProjectId) {
    throw new Error('Token não pertence a esta aplicação.');
  }
  if (payload?.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    throw new Error('Emissor do token Google inválido.');
  }
  if (typeof payload?.sub !== 'string' || !payload.sub || payload.sub.length > 128) {
    throw new Error('Identificador de conta Google inválido.');
  }
  if (Number(payload?.exp || 0) <= nowSec) {
    throw new Error('Sessão Google expirada. Autentique-se novamente.');
  }
  if (Number(payload?.iat || 0) > nowSec + 300) {
    throw new Error('Token Google emitido no futuro.');
  }
  const email = String(payload?.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new Error('A conta Google não devolveu um endereço de e-mail válido.');
  }
  if (payload?.email_verified !== true) {
    throw new Error('O e-mail da conta Google não está verificado.');
  }

  return {
    uid: payload.sub as string,
    email,
    name: String(payload?.name || '').trim().slice(0, 80)
  };
}

export function createApiRouter() {
  const router = express.Router();

  // =========================================================================
  // 1. AUTENTICAÇÃO NORMAL (GOOGLE DIRETO + E-MAIL OTP)
  // =========================================================================

  router.post('/auth/google', async (req: Request, res: Response) => {
    try {
      const idToken = String(req.body?.idToken || '').trim();
      if (!idToken) {
        return res.status(400).json({ error: 'Token de autenticação Google não informado.' });
      }
      const projectId = getFirebaseProjectId();
      if (!projectId) {
        return res.status(503).json({ error: 'Autenticação Google ainda não configurada no servidor.' });
      }

      const verified = await verifyFirebaseIdToken(idToken, projectId);
      const rawEmail = normalizeEmail(verified.email);
      const googleName = verified.name;

      const existingUser = findUserByEmail(rawEmail);
      const ban = getActiveBanForUser(existingUser?.id || null, rawEmail);
      if (ban) {
        return res.status(403).json({
          code: ban.kind === 'blocked_email' ? 'EMAIL_BLOCKED' : 'ACCOUNT_BANNED',
          error: ban.kind === 'blocked_email'
            ? `Este endereço de e-mail encontra-se bloqueado pela administração. Motivo: ${ban.reason || 'Violação das regras da plataforma.'}`
            : (ban.permanent
              ? `Esta conta foi bloqueada permanentemente. Motivo: ${ban.reason}`
              : `Esta conta está temporariamente suspensa até ${new Date(ban.endsAt).toLocaleString('pt-PT')}. Motivo: ${ban.reason}`)
        });
      }

      if (existingUser?.status === 'permanently_blocked') {
        return res.status(403).json({
          code: 'ACCOUNT_BANNED',
          permanent: true,
          error: 'Esta conta foi bloqueada permanentemente pela administração.'
        });
      }

      const nowIso = new Date().toISOString();
      let user = existingUser;
      let isNewUser = false;

      if (!user) {
        isNewUser = true;
        const userId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO users (id, email, name, role, status, ai_access_tier, ai_strategies_count, last_login_at, created_at, updated_at)
          VALUES (?, ?, ?, 'user', 'pending_onboarding', 'normal', 0, ?, ?, ?)
        `).run(userId, rawEmail, googleName || null, nowIso, nowIso, nowIso);
        ensureUserWorkspaceRow(userId);
        user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      } else {
        db.prepare(`
          UPDATE users
          SET name = COALESCE(NULLIF(TRIM(name), ''), ?),
              last_login_at = ?,
              updated_at = ?
          WHERE id = ?
        `).run(googleName || null, nowIso, nowIso, user.id);
        ensureUserWorkspaceRow(user.id);
        user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashSha256(rawToken);
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      db.prepare(`
        INSERT INTO sessions (id, token_hash, subject_type, user_id, expires_at, ip, user_agent, last_seen_at, created_at)
        VALUES (?, ?, 'user', ?, ?, ?, ?, ?, ?)
      `).run(sessionId, tokenHash, user.id, expiresAt, getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 180), nowIso, nowIso);

      setSessionCookie(req, res, rawToken, 30 * 24 * 60 * 60);

      const workspace = readWorkspaceForUser(user.id);
      return res.json({
        ok: true,
        subjectType: 'user',
        authProvider: 'google',
        sessionToken: rawToken,
        isNewUser,
        user: sanitizeUserForClient(user),
        quota: buildQuotaInfo(user, false),
        workspace,
        capabilities: {
          emailConfigured: isEmailProviderConfigured(),
          smsConfigured: isSmsProviderConfigured(),
          googleConfigured: Boolean(getFirebaseProjectId())
        }
      });
    } catch (err: any) {
      console.error('[Auth Google error]:', err);
      return res.status(401).json({
        error: err?.message || 'Falha na autenticação com a conta Google.'
      });
    }
  });

  router.post('/auth/request-otp', async (req: Request, res: Response) => {
    try {
      const rawEmail = normalizeEmail(req.body?.email);
      const intent = (['register', 'login', 'recover'].includes(req.body?.intent) ? req.body.intent : 'login') as 'register' | 'login' | 'recover';
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

      if (!rawEmail || !emailRegex.test(rawEmail) || rawEmail.length > 180) {
        return res.status(400).json({ error: 'Endereço de e-mail inválido. Verifique o formato (ex: nome@dominio.com).' });
      }

      const existingUser = findUserByEmail(rawEmail);
      const ban = getActiveBanForUser(existingUser?.id || null, rawEmail);

      if (ban) {
        if (ban.kind === 'blocked_email') {
          return res.status(403).json({
            code: 'EMAIL_BLOCKED',
            error: `Este endereço de e-mail encontra-se bloqueado pela administração. Motivo: ${ban.reason || 'Violação das regras da plataforma.'}`
          });
        }
        return res.status(403).json({
          code: 'ACCOUNT_BANNED',
          permanent: ban.permanent,
          endsAt: ban.endsAt,
          error: ban.permanent
            ? `Esta conta foi bloqueada permanentemente. Motivo: ${ban.reason}`
            : `Esta conta está temporariamente suspensa até ${new Date(ban.endsAt).toLocaleString('pt-PT')}. Motivo: ${ban.reason}`
        });
      }

      if (existingUser?.status === 'permanently_blocked') {
        return res.status(403).json({
          code: 'ACCOUNT_BANNED',
          permanent: true,
          error: 'Esta conta foi bloqueada permanentemente pela administração.'
        });
      }

      // Rate-limit OTP requests (máx 5 por 15 minutos por e-mail)
      const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      const recentCountRow = db.prepare(`
        SELECT COUNT(*) as cnt FROM email_otps WHERE email = ? AND created_at >= ?
      `).get(rawEmail, fifteenMinAgo) as { cnt: number };

      if (Number(recentCountRow?.cnt || 0) >= 5) {
        return res.status(429).json({
          error: 'Muitos códigos solicitados para este e-mail. Aguarde alguns minutos antes de tentar novamente.'
        });
      }

      const otpCode = String(crypto.randomInt(100000, 999999));
      const otpId = crypto.randomUUID();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
      const codeHash = hashSha256(`${rawEmail}:${otpCode}:${otpId}`);
      const ip = getClientIp(req);

      // Invalida códigos anteriores não consumidos deste e-mail
      db.prepare(`UPDATE email_otps SET consumed_at = ? WHERE email = ? AND consumed_at IS NULL`).run(now.toISOString(), rawEmail);

      db.prepare(`
        INSERT INTO email_otps (id, email, purpose, code_hash, attempts, max_attempts, expires_at, ip, created_at)
        VALUES (?, ?, ?, ?, 0, 5, ?, ?, ?)
      `).run(otpId, rawEmail, intent, codeHash, expiresAt, ip, now.toISOString());

      const emailConfigured = isEmailProviderConfigured();
      if (emailConfigured) {
        const sendResult = await sendOtpEmail(rawEmail, otpCode, intent);
        if (sendResult.sent) {
          return res.json({
            ok: true,
            delivery: 'email',
            emailConfigured: true,
            accountExists: Boolean(existingUser),
            intentResolved: existingUser ? 'login' : 'register',
            expiresInSeconds: 600,
            message: existingUser
              ? 'Conta existente identificada. Enviámos um código de verificação OTP para o seu e-mail.'
              : 'Enviámos um código OTP de confirmação para o seu e-mail para criar a sua conta.'
          });
        }
        if (process.env.NODE_ENV === 'production') {
          return res.status(502).json({
            error: `Falha ao enviar e-mail de verificação (${sendResult.provider}): ${sendResult.error || 'Verifique as credenciais SMTP/Resend.'}`
          });
        }
        console.warn(`[AUTH OTP] Fornecedor ${sendResult.provider} falhou em desenvolvimento (${sendResult.error}); usando dev_preview.`);
      }

      if (process.env.NODE_ENV === 'production') {
        return res.status(503).json({
          emailConfigured: false,
          error: 'O servidor de e-mail externo (SMTP / Resend) ainda não está configurado neste ambiente de produção.'
        });
      }

      console.log(`[AUTH OTP PREVIEW] Código gerado para ${rawEmail} (${existingUser ? 'login' : 'register'}): ${otpCode}`);
      return res.json({
        ok: true,
        delivery: 'dev_preview',
        emailConfigured: false,
        accountExists: Boolean(existingUser),
        intentResolved: existingUser ? 'login' : 'register',
        expiresInSeconds: 600,
        devOtp: otpCode,
        message: 'Fornecedor de e-mail externo (SMTP/Resend) ainda não configurado. Utilize o código de verificação local exibido para validar em ambiente de desenvolvimento.'
      });
    } catch (err: any) {
      console.error('[Auth request-otp error]:', err);
      return res.status(500).json({ error: 'Erro interno ao processar verificação por e-mail.' });
    }
  });

  router.post('/auth/verify-otp', (req: Request, res: Response) => {
    try {
      const rawEmail = normalizeEmail(req.body?.email);
      const rawCode = String(req.body?.code || '').trim();

      if (!rawEmail || !/^\d{6}$/.test(rawCode)) {
        return res.status(400).json({ error: 'Informe o endereço de e-mail e o código OTP de 6 dígitos.' });
      }

      const existingUser = findUserByEmail(rawEmail);
      const ban = getActiveBanForUser(existingUser?.id || null, rawEmail);
      if (ban) {
        return res.status(403).json({
          code: ban.kind === 'blocked_email' ? 'EMAIL_BLOCKED' : 'ACCOUNT_BANNED',
          error: ban.kind === 'blocked_email'
            ? `Este endereço de e-mail foi bloqueado pela administração. Motivo: ${ban.reason}`
            : (ban.permanent
              ? `Conta bloqueada permanentemente. Motivo: ${ban.reason}`
              : `Conta temporariamente banida até ${new Date(ban.endsAt).toLocaleString('pt-PT')}. Motivo: ${ban.reason}`)
        });
      }

      const nowIso = new Date().toISOString();
      const otpRow = db.prepare(`
        SELECT * FROM email_otps
        WHERE email = ? AND consumed_at IS NULL
        ORDER BY created_at DESC LIMIT 1
      `).get(rawEmail) as any;

      if (!otpRow) {
        return res.status(400).json({ error: 'Nenhum código pendente encontrado. Solicite um novo código OTP.' });
      }
      if (otpRow.expires_at <= nowIso) {
        db.prepare('UPDATE email_otps SET consumed_at = ? WHERE id = ?').run(nowIso, otpRow.id);
        return res.status(400).json({ error: 'O código OTP expirou. Solicite um novo código.' });
      }
      if (Number(otpRow.attempts) >= Number(otpRow.max_attempts)) {
        db.prepare('UPDATE email_otps SET consumed_at = ? WHERE id = ?').run(nowIso, otpRow.id);
        return res.status(429).json({ error: 'Número máximo de tentativas excedido. Solicite um novo código OTP.' });
      }

      const expectedHash = hashSha256(`${rawEmail}:${rawCode}:${otpRow.id}`);
      if (!timingSafeStringEqual(expectedHash, otpRow.code_hash)) {
        const nextAttempts = Number(otpRow.attempts) + 1;
        db.prepare('UPDATE email_otps SET attempts = ?, consumed_at = ? WHERE id = ?').run(
          nextAttempts,
          nextAttempts >= Number(otpRow.max_attempts) ? nowIso : null,
          otpRow.id
        );
        return res.status(401).json({
          error: `Código OTP incorreto (${nextAttempts}/${otpRow.max_attempts} tentativas).`
        });
      }

      // Código válido -> consome OTP
      db.prepare('UPDATE email_otps SET consumed_at = ? WHERE id = ?').run(nowIso, otpRow.id);

      let user = existingUser;
      let isNewUser = false;

      if (!user) {
        isNewUser = true;
        const userId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO users (id, email, role, status, ai_access_tier, ai_strategies_count, last_login_at, created_at, updated_at)
          VALUES (?, ?, 'user', 'pending_onboarding', 'normal', 0, ?, ?, ?)
        `).run(userId, rawEmail, nowIso, nowIso, nowIso);
        ensureUserWorkspaceRow(userId);
        user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      } else {
        db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(nowIso, nowIso, user.id);
        ensureUserWorkspaceRow(user.id);
        user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
      }

      // Cria sessão segura
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashSha256(rawToken);
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      db.prepare(`
        INSERT INTO sessions (id, token_hash, subject_type, user_id, expires_at, ip, user_agent, last_seen_at, created_at)
        VALUES (?, ?, 'user', ?, ?, ?, ?, ?, ?)
      `).run(sessionId, tokenHash, user.id, expiresAt, getClientIp(req), String(req.headers['user-agent'] || '').slice(0, 180), nowIso, nowIso);

      setSessionCookie(req, res, rawToken, 30 * 24 * 60 * 60);

      const workspace = readWorkspaceForUser(user.id);
      return res.json({
        ok: true,
        subjectType: 'user',
        sessionToken: rawToken,
        isNewUser,
        user: sanitizeUserForClient(user),
        quota: buildQuotaInfo(user, false),
        workspace,
        capabilities: {
          emailConfigured: isEmailProviderConfigured(),
          smsConfigured: isSmsProviderConfigured(),
          googleConfigured: Boolean(getFirebaseProjectId())
        }
      });
    } catch (err: any) {
      console.error('[Auth verify-otp error]:', err);
      return res.status(500).json({ error: 'Erro interno ao validar código OTP.' });
    }
  });

  router.get('/auth/me', (req: Request, res: Response) => {
    const auth = resolveAuth(req);
    const caps = {
      emailConfigured: isEmailProviderConfigured(),
      smsConfigured: isSmsProviderConfigured(),
      googleConfigured: Boolean(getFirebaseProjectId())
    };
    if (!auth) {
      return res.json({
        authenticated: false,
        capabilities: caps
      });
    }

    if (auth.subjectType === 'admin') {
      return res.json({
        authenticated: true,
        subjectType: 'admin',
        user: null,
        quota: buildQuotaInfo(null, true),
        capabilities: caps
      });
    }

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(auth.userId) as any;
    if (!user) {
      return res.json({ authenticated: false, capabilities: caps });
    }

    const workspace = readWorkspaceForUser(user.id);
    const credRow = db.prepare('SELECT account_type, account_id, connected, updated_at FROM user_deriv_credentials WHERE user_id = ?').get(user.id) as any;

    return res.json({
      authenticated: true,
      subjectType: 'user',
      user: sanitizeUserForClient(user),
      quota: buildQuotaInfo(user, false),
      workspace,
      derivCredentialStatus: credRow ? {
        hasStoredCredentials: true,
        accountType: credRow.account_type,
        accountId: credRow.account_id,
        connected: Boolean(credRow.connected),
        updatedAt: credRow.updated_at
      } : {
        hasStoredCredentials: false,
        connected: false
      },
      capabilities: caps
    });
  });

  router.post('/auth/refresh', requireAuth, (req: Request, res: Response) => {
    const nowIso = new Date().toISOString();
    const newExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE id = ?').run(newExpiry, nowIso, req.auth!.sessionId);
    if (req.auth!.userId) {
      db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(nowIso, nowIso, req.auth!.userId);
    }
    return res.json({ ok: true, expiresAt: newExpiry });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const token = extractSessionToken(req);
    const nowIso = new Date().toISOString();
    if (token) {
      const tokenHash = hashSha256(token);
      const sess = db.prepare('SELECT id, subject_type, user_id FROM sessions WHERE token_hash = ?').get(tokenHash) as any;
      if (sess) {
        db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(nowIso, sess.id);
        if (sess.subject_type === 'user' && sess.user_id) {
          // Desliga estado de conexão WebSocket ativo preservando conta, perfil e dados
          db.prepare('UPDATE users SET api_connected = 0, updated_at = ? WHERE id = ?').run(nowIso, sess.user_id);
          db.prepare('UPDATE user_deriv_credentials SET connected = 0, updated_at = ? WHERE user_id = ?').run(nowIso, sess.user_id);
        } else if (sess.subject_type === 'admin') {
          recordAdminAudit('ADMIN_LOGOUT', null, null, 'Sessão administrativa encerrada pelo administrador.', getClientIp(req));
        }
      }
    }
    clearSessionCookie(req, res);
    return res.json({ ok: true });
  });

  // =========================================================================
  // 2. ONBOARDING: APRESENTAÇÃO, TERMOS/RISCOS & CRIAÇÃO DE PERFIL
  // =========================================================================

  router.post('/onboarding/accept-terms', requireUser, (req: Request, res: Response) => {
    const accepted = req.body?.accepted === true;
    if (!accepted) {
      return res.status(400).json({ error: 'É necessário aceitar os termos, política de privacidade e aviso de riscos para continuar.' });
    }
    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE users
      SET onboarding_accepted_at = COALESCE(onboarding_accepted_at, ?),
          updated_at = ?
      WHERE id = ?
    `).run(nowIso, nowIso, req.auth!.userId);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth!.userId);
    return res.json({ ok: true, user: sanitizeUserForClient(updated) });
  });

  router.post('/onboarding/profile', requireUser, (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (!user.onboarding_accepted_at) {
      return res.status(400).json({ error: 'Aceite primeiro a apresentação de segurança e riscos.' });
    }

    const name = String(req.body?.name || '').trim();
    const age = Number(req.body?.age);
    const country = String(req.body?.country || '').trim();

    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: 'Informe um nome válido (entre 2 e 80 caracteres).' });
    }
    if (!Number.isInteger(age) || age < 13 || age > 120) {
      return res.status(400).json({ error: 'Informe uma idade válida (número inteiro entre 13 e 120).' });
    }
    if (country.length < 2 || country.length > 80) {
      return res.status(400).json({ error: 'Selecione o seu país.' });
    }

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE users
      SET name = ?,
          age = ?,
          country = ?,
          profile_completed_at = COALESCE(profile_completed_at, ?),
          status = CASE WHEN status = 'pending_onboarding' THEN 'active' ELSE status END,
          updated_at = ?
      WHERE id = ?
    `).run(name, age, country, nowIso, nowIso, user.id);

    // Se menor de idade, garante que nenhuma credencial API fica ativa
    if (age < 18) {
      db.prepare('DELETE FROM user_deriv_credentials WHERE user_id = ?').run(user.id);
      db.prepare('UPDATE users SET api_connected = 0, api_account_id = NULL WHERE id = ?').run(user.id);
    }

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    return res.json({
      ok: true,
      user: sanitizeUserForClient(updated),
      quota: buildQuotaInfo(updated, false)
    });
  });

  // =========================================================================
  // 3. PERSISTÊNCIA COMPLETA DO UTILIZADOR (ISOLADA POR req.auth.userId)
  // =========================================================================

  router.get('/user/workspace', requireUser, (req: Request, res: Response) => {
    const workspace = readWorkspaceForUser(req.auth!.userId!);
    return res.json({ ok: true, workspace });
  });

  router.put('/user/workspace', requireUser, (req: Request, res: Response) => {
    try {
      const userId = req.auth!.userId!;
      ensureUserWorkspaceRow(userId);
      const body = req.body || {};
      const nowIso = new Date().toISOString();

      const existing = readWorkspaceForUser(userId);

      const sanitizedStrategies = (Array.isArray(body.strategies) ? body.strategies : existing.strategies)
        .map((s: any) => sanitizeStrategyNoInternalMartingaleServer(s));
      const sanitizedTrash = (Array.isArray(body.trash) ? body.trash.slice(0, 100) : existing.trash)
        .map((s: any) => sanitizeStrategyNoInternalMartingaleServer(s));
      const sanitizedRuntimeRisk = body.runtimeRisk !== undefined
        ? sanitizeRuntimeRiskNoStrategyServer(body.runtimeRisk)
        : sanitizeRuntimeRiskNoStrategyServer(existing.runtimeRisk);

      const strategiesJson = JSON.stringify(sanitizedStrategies);
      const activeStrategyId = body.activeStrategyId !== undefined ? (body.activeStrategyId ? String(body.activeStrategyId) : null) : existing.activeStrategyId;
      const trashJson = JSON.stringify(sanitizedTrash);
      const logsJson = JSON.stringify(Array.isArray(body.logs) ? body.logs.slice(0, 300) : existing.logs);
      const settingsJson = JSON.stringify(body.settings && typeof body.settings === 'object' ? body.settings : existing.settings);
      const runtimeRiskJson = JSON.stringify(sanitizedRuntimeRisk);
      const sinaisJson = body.sinais !== undefined ? JSON.stringify(body.sinais) : JSON.stringify(existing.sinais);
      const aiHistoryJson = JSON.stringify(Array.isArray(body.aiHistory) ? body.aiHistory.slice(0, 80) : existing.aiHistory);
      const backtestJson = JSON.stringify(Array.isArray(body.backtestResults) ? body.backtestResults.slice(0, 40) : existing.backtestResults);
      const tradeHistoryJson = JSON.stringify(Array.isArray(body.tradeHistory) ? body.tradeHistory.slice(0, 200) : existing.tradeHistory);
      const hybridHistoryJson = JSON.stringify(Array.isArray(body.hybridHistory) ? body.hybridHistory.slice(0, 100) : existing.hybridHistory);
      const aiChatJson = JSON.stringify(Array.isArray(body.aiChatHistory) ? body.aiChatHistory.slice(0, 40) : existing.aiChatHistory);
      const mergedPrefs = body.preferences && typeof body.preferences === 'object' ? { ...body.preferences } : { ...existing.preferences };
      if (!Number.isFinite(Number(mergedPrefs.schemaVersion))) {
        mergedPrefs.schemaVersion = 1;
      }
      const preferencesJson = JSON.stringify(mergedPrefs);

      db.prepare(`
        UPDATE user_workspace_data
        SET strategies_json = ?,
            active_strategy_id = ?,
            trash_json = ?,
            logs_json = ?,
            settings_json = ?,
            runtime_risk_json = ?,
            sinais_json = ?,
            ai_history_json = ?,
            backtest_results_json = ?,
            trade_history_json = ?,
            hybrid_history_json = ?,
            ai_chat_history_json = ?,
            preferences_json = ?,
            updated_at = ?
        WHERE user_id = ?
      `).run(
        strategiesJson,
        activeStrategyId,
        trashJson,
        logsJson,
        settingsJson,
        runtimeRiskJson,
        sinaisJson,
        aiHistoryJson,
        backtestJson,
        tradeHistoryJson,
        hybridHistoryJson,
        aiChatJson,
        preferencesJson,
        nowIso,
        userId
      );

      // Sincroniza estratégias próprias/IA do utilizador no registo central (preservando sempre o proprietário original)
      try {
        const ownerUser = req.auth!.user || db.prepare('SELECT id, email, name FROM users WHERE id = ?').get(userId) as any;
        const stratList = Array.isArray(body.strategies) ? body.strategies : existing.strategies;
        if (ownerUser && Array.isArray(stratList)) {
          for (const st of stratList.slice(0, 100)) {
            if (!st || typeof st !== 'object') continue;
            const sKey = String(st.id || '').trim();
            if (!sKey || sKey.startsWith('builtin-') || sKey === 'demo-frio8' || st.isGlobalCatalog) continue;
            const origin = (st.source === 'ai' || st.aiGenerated) ? 'ai' : (st.imported ? 'imported' : 'manual');
            upsertUserStrategyRecord({
              ownerUserId: ownerUser.id,
              ownerEmail: ownerUser.email,
              ownerName: ownerUser.name || null,
              strategyKey: sKey,
              name: String(st.name || 'Estratégia').trim(),
              origin,
              targetType: st.isHybrid ? 'hybrid' : (st.marketType || 'dashboard'),
              compatibleMarkets: Array.isArray(st.markets) ? st.markets : (st.market ? [st.market] : []),
              strategyObj: st
            });
          }
        }
      } catch (syncErr) {
        console.warn('[User Strategies Sync Warning]:', syncErr);
      }

      return res.json({ ok: true, updatedAt: nowIso });
    } catch (err: any) {
      console.error('[Workspace save error]:', err);
      return res.status(500).json({ error: 'Falha ao persistir dados do utilizador.' });
    }
  });

  router.get('/user/strategies', requireUser, (req: Request, res: Response) => {
    const rows = db.prepare(`
      SELECT * FROM user_strategies
      WHERE owner_user_id = ?
      ORDER BY updated_at DESC
    `).all(req.auth!.userId!) as any[];
    const items = rows.map(r => ({
      id: r.id,
      strategyKey: r.strategy_key,
      ownerUserId: r.owner_user_id,
      ownerEmail: r.owner_email,
      ownerName: r.owner_name,
      name: r.name,
      origin: r.origin,
      targetType: r.target_type,
      compatibleMarkets: parseJsonSafe(r.compatible_markets, []),
      status: r.status,
      version: Number(r.version || 1),
      strategy: sanitizeStrategyNoInternalMartingaleServer(parseJsonSafe(r.strategy_json, null)),
      history: parseJsonSafe(r.history_json, []),
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }));
    return res.json({ ok: true, strategies: items });
  });

  // =========================================================================
  // 4. CREDENCIAIS DERIV ENCRIPTADAS & REGRA DE IDADE + 7 DIAS
  // =========================================================================

  router.get('/user/deriv-credentials', requireUser, (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (user.age !== null && Number(user.age) < 18) {
      return res.status(403).json({
        code: 'AGE_RESTRICTED',
        error: 'Acesso à API e operações financeiras reais reservado a utilizadores maiores de 18 anos.'
      });
    }
    const row = db.prepare('SELECT encrypted_pat, account_type, account_id, connected, updated_at FROM user_deriv_credentials WHERE user_id = ?').get(user.id) as any;
    if (!row) {
      return res.json({ ok: true, hasCredentials: false, pat: null });
    }
    const pat = decryptSensitiveToken(row.encrypted_pat);
    if (!pat) {
      return res.json({ ok: true, hasCredentials: false, pat: null });
    }
    return res.json({
      ok: true,
      hasCredentials: true,
      pat,
      accountType: row.account_type,
      accountId: row.account_id,
      connected: Boolean(row.connected),
      updatedAt: row.updated_at
    });
  });

  router.put('/user/deriv-credentials', requireUser, (req: Request, res: Response) => {
    const user = req.auth!.user;
    if (user.age === null || user.age === undefined) {
      return res.status(403).json({
        code: 'PROFILE_REQUIRED',
        error: 'Complete o seu perfil (idade e país) antes de ligar a API da Deriv.'
      });
    }
    if (Number(user.age) < 18) {
      return res.status(403).json({
        code: 'AGE_RESTRICTED',
        error: 'Utilizadores menores de 18 anos não têm acesso à ligação de API ou operações reais da Deriv.'
      });
    }

    const pat = String(req.body?.pat || '').trim();
    const accountType = req.body?.accountType === 'real' ? 'real' : 'demo';
    const accountId = req.body?.accountId ? String(req.body.accountId).trim().slice(0, 64) : null;
    const connected = req.body?.connected !== false;

    if (!pat || pat.length < 6) {
      return res.status(400).json({ error: 'Token PAT inválido.' });
    }

    const encrypted = encryptSensitiveToken(pat);
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO user_deriv_credentials (user_id, encrypted_pat, account_type, account_id, connected, updated_at, last_cleared_at, cleared_reason)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
      ON CONFLICT(user_id) DO UPDATE SET
        encrypted_pat = excluded.encrypted_pat,
        account_type = excluded.account_type,
        account_id = excluded.account_id,
        connected = excluded.connected,
        updated_at = excluded.updated_at,
        last_cleared_at = NULL,
        cleared_reason = NULL
    `).run(user.id, encrypted, accountType, accountId, connected ? 1 : 0, nowIso);

    db.prepare('UPDATE users SET api_connected = ?, api_account_id = ?, updated_at = ? WHERE id = ?').run(
      connected ? 1 : 0,
      accountId,
      nowIso,
      user.id
    );

    return res.json({ ok: true, connected, accountType, accountId });
  });

  router.post('/user/deriv-disconnect', requireUser, (req: Request, res: Response) => {
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE users SET api_connected = 0, updated_at = ? WHERE id = ?').run(nowIso, req.auth!.userId);
    db.prepare('UPDATE user_deriv_credentials SET connected = 0, updated_at = ? WHERE user_id = ?').run(nowIso, req.auth!.userId);
    return res.json({ ok: true });
  });

  router.delete('/user/deriv-credentials', requireUser, (req: Request, res: Response) => {
    const nowIso = new Date().toISOString();
    db.prepare('DELETE FROM user_deriv_credentials WHERE user_id = ?').run(req.auth!.userId);
    db.prepare('UPDATE users SET api_connected = 0, api_account_id = NULL, updated_at = ? WHERE id = ?').run(nowIso, req.auth!.userId);
    return res.json({ ok: true, message: 'Credenciais API Deriv eliminadas imediatamente com segurança.' });
  });

  // =========================================================================
  // 5. PEDIDOS DE ACESSO ILIMITADO, MENSAGENS & SMS PARA ADMINISTRAÇÃO
  // =========================================================================

  router.get('/user/requests', requireUser, (req: Request, res: Response) => {
    const rows = db.prepare(`
      SELECT id, type, subject, message, status, admin_reply, replied_at, sms_requested, sms_status, sms_provider_info, created_at, updated_at
      FROM support_requests
      WHERE user_id = ?
      ORDER BY created_at DESC LIMIT 50
    `).all(req.auth!.userId);
    return res.json({
      ok: true,
      requests: rows,
      smsConfigured: isSmsProviderConfigured()
    });
  });

  router.post('/user/requests', requireUser, async (req: Request, res: Response) => {
    try {
      const user = req.auth!.user;
      const type = ['unlimited_request', 'message', 'sms_request'].includes(req.body?.type)
        ? req.body.type
        : 'message';
      const subject = String(req.body?.subject || '').trim().slice(0, 120);
      const rawMessage = String(req.body?.message || '').trim();
      const sendSms = Boolean(req.body?.sendSms) || type === 'sms_request';

      const finalMessage = rawMessage || (type === 'unlimited_request'
        ? 'Solicitação de ativação de acesso ilimitado para geração de estratégias com IA.'
        : '');

      if (!finalMessage || finalMessage.length < 3) {
        return res.status(400).json({ error: 'Escreva uma mensagem antes de enviar.' });
      }
      if (finalMessage.length > 3000) {
        return res.status(400).json({ error: 'Mensagem excede o limite de 3000 caracteres.' });
      }

      if (type === 'unlimited_request') {
        const pendingUnlimited = db.prepare(`
          SELECT id FROM support_requests
          WHERE user_id = ? AND type = 'unlimited_request' AND status IN ('Novo', 'Em análise')
          LIMIT 1
        `).get(user.id);
        if (pendingUnlimited) {
          return res.status(409).json({
            error: 'Já tem um pedido de acesso ilimitado pendente em análise pela administração.'
          });
        }
      }

      let smsStatus: 'not_requested' | 'sent' | 'not_configured' | 'failed' = 'not_requested';
      let smsProviderInfo: string | null = null;

      if (sendSms) {
        const smsRes = await sendAdminSmsNotification({
          userName: user.name || user.email,
          userEmail: user.email,
          requestType: type === 'unlimited_request' ? 'Pedido Acesso Ilimitado' : 'Mensagem',
          message: finalMessage
        });
        smsStatus = smsRes.status;
        smsProviderInfo = smsRes.info;
      }

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO support_requests (
          id, user_id, user_name, user_email, user_country, type, subject, message, status,
          sms_requested, sms_status, sms_provider_info, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Novo', ?, ?, ?, ?, ?)
      `).run(
        id,
        user.id,
        user.name || null,
        user.email,
        user.country || null,
        type,
        subject || (type === 'unlimited_request' ? 'Pedido de Acesso Ilimitado' : 'Mensagem à Administração'),
        finalMessage,
        sendSms ? 1 : 0,
        smsStatus,
        smsProviderInfo,
        nowIso,
        nowIso
      );

      const created = db.prepare('SELECT * FROM support_requests WHERE id = ?').get(id);
      return res.json({
        ok: true,
        request: created,
        smsConfigured: isSmsProviderConfigured(),
        smsStatus,
        smsMessage: sendSms
          ? smsProviderInfo
          : (type === 'unlimited_request'
            ? 'Pedido de acesso ilimitado enviado à administração.'
            : 'Mensagem guardada e enviada para a caixa de entrada da administração.')
      });
    } catch (err: any) {
      console.error('[Support request error]:', err);
      return res.status(500).json({ error: 'Erro ao registar pedido.' });
    }
  });

  // =========================================================================
  // 6. COTA IA & HISTÓRICO DE GERAÇÕES
  // =========================================================================

  router.get('/ai/quota', requireAuth, (req: Request, res: Response) => {
    if (req.auth!.subjectType === 'admin') {
      return res.json({ ok: true, quota: buildQuotaInfo(null, true) });
    }
    const freshUser = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth!.userId) as any;
    return res.json({ ok: true, quota: buildQuotaInfo(freshUser, false) });
  });

  // =========================================================================
  // 7. PAINEL ADMINISTRATIVO (EXCLUSIVO ADMIN AUTENTICADO NO SERVIDOR)
  // =========================================================================

  router.post('/admin/login', (req: Request, res: Response) => {
    try {
      const code = String(req.body?.code || '').trim();
      const ip = getClientIp(req);
      const now = new Date();
      const nowIso = now.toISOString();

      const attemptRow = db.prepare('SELECT * FROM admin_login_attempts WHERE ip = ?').get(ip) as any;
      if (attemptRow?.locked_until && attemptRow.locked_until > nowIso) {
        const retrySec = Math.max(1, Math.ceil((new Date(attemptRow.locked_until).getTime() - now.getTime()) / 1000));
        return res.status(429).json({
          code: 'ADMIN_RATE_LIMITED',
          retryAfterSeconds: retrySec,
          error: `Demasiadas tentativas incorretas. Acesso administrativo bloqueado por ${Math.ceil(retrySec / 60)} min.`
        });
      }

      if (!verifyAdminCode(code)) {
        const prevCount = (attemptRow?.locked_until && attemptRow.locked_until <= nowIso)
          ? 0
          : Number(attemptRow?.failed_count || 0);
        const nextCount = prevCount + 1;
        const maxFailures = 5;
        const lockedUntil = nextCount >= maxFailures
          ? new Date(now.getTime() + 15 * 60 * 1000).toISOString()
          : null;

        db.prepare(`
          INSERT INTO admin_login_attempts (ip, failed_count, locked_until, last_attempt_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(ip) DO UPDATE SET
            failed_count = excluded.failed_count,
            locked_until = excluded.locked_until,
            last_attempt_at = excluded.last_attempt_at
        `).run(ip, nextCount, lockedUntil, nowIso);

        recordAdminAudit(
          'ADMIN_LOGIN_FAILED',
          null,
          null,
          `Tentativa falhada de acesso administrativo (${nextCount}/${maxFailures}).`,
          ip
        );

        if (lockedUntil) {
          return res.status(429).json({
            code: 'ADMIN_RATE_LIMITED',
            retryAfterSeconds: 900,
            error: 'Código incorreto 5 vezes. IP bloqueado temporariamente por 15 minutos.'
          });
        }
        return res.status(401).json({
          error: `Código administrativo inválido (${nextCount}/${maxFailures} tentativas).`
        });
      }

      // Código correto -> limpa falhas e emite sessão ADM
      db.prepare('DELETE FROM admin_login_attempts WHERE ip = ?').run(ip);

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashSha256(rawToken);
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();

      db.prepare(`
        INSERT INTO sessions (id, token_hash, subject_type, user_id, expires_at, ip, user_agent, last_seen_at, created_at)
        VALUES (?, ?, 'admin', NULL, ?, ?, ?, ?, ?)
      `).run(sessionId, tokenHash, expiresAt, ip, String(req.headers['user-agent'] || '').slice(0, 180), nowIso, nowIso);

      setSessionCookie(req, res, rawToken, 12 * 60 * 60);
      recordAdminAudit('ADMIN_LOGIN_SUCCESS', null, null, 'Administrador autenticado com sucesso.', ip);

      return res.json({
        ok: true,
        subjectType: 'admin',
        sessionToken: rawToken,
        expiresAt
      });
    } catch (err: any) {
      console.error('[Admin login error]:', err);
      return res.status(500).json({ error: 'Erro interno na autenticação administrativa.' });
    }
  });

  router.get('/admin/overview', requireAdmin, (_req: Request, res: Response) => {
    liftExpiredBans();
    const now = Date.now();
    const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();

    const totalAccounts = (db.prepare('SELECT COUNT(*) as c FROM users').get() as any).c;
    const activeAccounts = (db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'active'").get() as any).c;
    const blockedAccounts = (db.prepare("SELECT COUNT(*) as c FROM users WHERE status IN ('banned', 'permanently_blocked')").get() as any).c;
    const newRegistrations24h = (db.prepare('SELECT COUNT(*) as c FROM users WHERE created_at >= ?').get(oneDayAgo) as any).c;
    const newRegistrations7d = (db.prepare('SELECT COUNT(*) as c FROM users WHERE created_at >= ?').get(sevenDaysAgo) as any).c;
    const pendingRequests = (db.prepare("SELECT COUNT(*) as c FROM support_requests WHERE status IN ('Novo', 'Em análise')").get() as any).c;
    const pendingUnlimited = (db.prepare("SELECT COUNT(*) as c FROM support_requests WHERE type = 'unlimited_request' AND status IN ('Novo', 'Em análise')").get() as any).c;
    const unlimitedUsers = (db.prepare("SELECT COUNT(*) as c FROM users WHERE ai_access_tier = 'unlimited'").get() as any).c;
    const totalStrategiesGenerated = (db.prepare('SELECT COALESCE(SUM(ai_strategies_count), 0) as s FROM users').get() as any).s;
    const inactive7dUsers = (db.prepare('SELECT COUNT(*) as c FROM users WHERE last_login_at <= ?').get(sevenDaysAgo) as any).c;
    const blockedEmailsCount = (db.prepare('SELECT COUNT(*) as c FROM blocked_emails').get() as any).c;
    const recentAudits = db.prepare('SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT 12').all();

    return res.json({
      ok: true,
      overview: {
        totalAccounts,
        activeAccounts,
        blockedAccounts,
        newRegistrations24h,
        newRegistrations7d,
        pendingRequests,
        pendingUnlimited,
        unlimitedUsers,
        totalStrategiesGenerated,
        inactive7dUsers,
        blockedEmailsCount
      },
      recentAudits
    });
  });

  router.get('/admin/users', requireAdmin, (req: Request, res: Response) => {
    liftExpiredBans();
    const q = String(req.query.q || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || '').trim();
    const nowIso = new Date().toISOString();

    let rows = db.prepare(`
      SELECT u.*,
        (SELECT reason FROM user_bans b WHERE b.user_id = u.id AND b.active = 1 AND (b.permanent = 1 OR b.ends_at > ?) ORDER BY b.created_at DESC LIMIT 1) as active_ban_reason,
        (SELECT permanent FROM user_bans b WHERE b.user_id = u.id AND b.active = 1 AND (b.permanent = 1 OR b.ends_at > ?) ORDER BY b.created_at DESC LIMIT 1) as active_ban_permanent,
        (SELECT ends_at FROM user_bans b WHERE b.user_id = u.id AND b.active = 1 AND (b.permanent = 1 OR b.ends_at > ?) ORDER BY b.created_at DESC LIMIT 1) as active_ban_ends_at,
        (SELECT reason FROM blocked_emails be WHERE be.email = u.email LIMIT 1) as email_block_reason,
        (SELECT COUNT(*) FROM user_deriv_credentials c WHERE c.user_id = u.id) as has_stored_api
      FROM users u
      ORDER BY u.created_at DESC
    `).all(nowIso, nowIso, nowIso) as any[];

    if (q) {
      rows = rows.filter(u =>
        String(u.name || '').toLowerCase().includes(q) ||
        String(u.email || '').toLowerCase().includes(q) ||
        String(u.country || '').toLowerCase().includes(q) ||
        String(u.status || '').toLowerCase().includes(q)
      );
    }
    if (statusFilter && statusFilter !== 'all') {
      rows = rows.filter(u => u.status === statusFilter);
    }

    const users = rows.map(u => ({
      ...sanitizeUserForClient(u),
      hasStoredApi: Boolean(u.has_stored_api),
      banInfo: u.email_block_reason
        ? { active: true, permanent: true, reason: u.email_block_reason, type: 'blocked_email' }
        : (u.active_ban_reason
          ? { active: true, permanent: Boolean(u.active_ban_permanent), reason: u.active_ban_reason, endsAt: u.active_ban_ends_at, type: 'ban' }
          : null)
    }));

    return res.json({ ok: true, users });
  });

  router.patch('/admin/users/:id/access', requireAdmin, (req: Request, res: Response) => {
    const userId = String(req.params.id || '');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
    if (!user) return res.status(404).json({ error: 'Utilizador não encontrado.' });

    const nowIso = new Date().toISOString();
    const hasNumericLimit = req.body?.limit !== undefined && req.body?.limit !== null && req.body?.limit !== '';
    const isUnlimitedReq = req.body?.tier === 'unlimited' && !hasNumericLimit;

    if (isUnlimitedReq) {
      db.prepare(`
        UPDATE users
        SET ai_access_tier = 'unlimited',
            unlimited_granted_at = COALESCE(unlimited_granted_at, ?),
            updated_at = ?
        WHERE id = ?
      `).run(nowIso, nowIso, userId);

      db.prepare(`
        UPDATE support_requests
        SET status = 'Aprovado',
            admin_reply = COALESCE(admin_reply, 'Acesso ilimitado de IA ativado pela administração.'),
            replied_at = COALESCE(replied_at, ?),
            updated_at = ?
        WHERE user_id = ? AND type = 'unlimited_request' AND status IN ('Novo', 'Em análise')
      `).run(nowIso, nowIso, userId);

      recordAdminAudit(
        'GRANT_UNLIMITED_AI',
        user.id,
        user.email,
        'Acesso ilimitado de geração de estratégias por IA concedido.',
        getClientIp(req)
      );
    } else {
      const parsedLimit = hasNumericLimit
        ? Math.floor(Number(req.body.limit))
        : FREE_AI_STRATEGY_LIMIT;

      if (!Number.isFinite(parsedLimit) || parsedLimit < 0 || parsedLimit > 10000) {
        return res.status(400).json({ error: 'Informe um limite numérico válido entre 0 e 10000.' });
      }

      const nextTier = parsedLimit === FREE_AI_STRATEGY_LIMIT ? 'normal' : 'custom';
      db.prepare(`
        UPDATE users
        SET ai_access_tier = ?,
            ai_strategy_limit = ?,
            unlimited_granted_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(nextTier, parsedLimit, nowIso, userId);

      if (parsedLimit > FREE_AI_STRATEGY_LIMIT) {
        db.prepare(`
          UPDATE support_requests
          SET status = 'Aprovado',
              admin_reply = COALESCE(admin_reply, ?),
              replied_at = COALESCE(replied_at, ?),
              updated_at = ?
          WHERE user_id = ? AND type = 'unlimited_request' AND status IN ('Novo', 'Em análise')
        `).run(`Limite de estratégias por IA atualizado para ${parsedLimit} pela administração.`, nowIso, nowIso, userId);
      }

      recordAdminAudit(
        parsedLimit === FREE_AI_STRATEGY_LIMIT ? 'REVOKE_UNLIMITED_AI' : 'SET_AI_LIMIT',
        user.id,
        user.email,
        `Limite exato de criação de estratégias por IA definido para ${parsedLimit}.`,
        getClientIp(req)
      );
    }

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    return res.json({ ok: true, user: sanitizeUserForClient(updated), quota: buildQuotaInfo(updated, false) });
  });

  router.post('/admin/users/:id/ban', requireAdmin, (req: Request, res: Response) => {
    const userId = String(req.params.id || '');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
    if (!user) return res.status(404).json({ error: 'Utilizador não encontrado.' });

    const reason = String(req.body?.reason || '').trim() || 'Violação dos termos de utilização.';
    const permanent = Boolean(req.body?.permanent);
    const durationMinutes = Number(req.body?.durationMinutes || 0);
    const durationPreset = String(req.body?.durationPreset || '');

    let totalMinutes = durationMinutes;
    if (!permanent && (!Number.isFinite(totalMinutes) || totalMinutes <= 0)) {
      const presets: Record<string, number> = {
        '1h': 60,
        '24h': 24 * 60,
        '3d': 3 * 24 * 60,
        '7d': 7 * 24 * 60,
        '30d': 30 * 24 * 60
      };
      totalMinutes = presets[durationPreset] || 60;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const endsAt = permanent ? null : new Date(now.getTime() + totalMinutes * 60 * 1000).toISOString();

    db.prepare('UPDATE user_bans SET active = 0, lifted_at = ? WHERE user_id = ? AND active = 1').run(nowIso, userId);
    db.prepare(`
      INSERT INTO user_bans (id, user_id, email, reason, permanent, starts_at, ends_at, active, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'admin', ?)
    `).run(crypto.randomUUID(), userId, user.email, reason, permanent ? 1 : 0, nowIso, endsAt, nowIso);

    db.prepare('UPDATE users SET status = ?, api_connected = 0, updated_at = ? WHERE id = ?').run(
      permanent ? 'permanently_blocked' : 'banned',
      nowIso,
      userId
    );
    // Revoga imediatamente todas as sessões ativas
    db.prepare('UPDATE sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?').run(nowIso, userId);
    db.prepare('UPDATE user_deriv_credentials SET connected = 0, updated_at = ? WHERE user_id = ?').run(nowIso, userId);

    recordAdminAudit(
      permanent ? 'PERMANENT_BAN_USER' : 'TEMP_BAN_USER',
      user.id,
      user.email,
      permanent
        ? `Conta bloqueada permanentemente. Motivo: ${reason}`
        : `Conta banida temporariamente (${Math.round(totalMinutes)} min, até ${endsAt}). Motivo: ${reason}`,
      getClientIp(req)
    );

    return res.json({ ok: true, permanent, endsAt });
  });

  router.post('/admin/users/:id/unban', requireAdmin, (req: Request, res: Response) => {
    const userId = String(req.params.id || '');
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
    if (!user) return res.status(404).json({ error: 'Utilizador não encontrado.' });

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE user_bans SET active = 0, lifted_at = ? WHERE user_id = ? AND active = 1').run(nowIso, userId);
    db.prepare(`
      UPDATE users
      SET status = CASE WHEN profile_completed_at IS NOT NULL THEN 'active' ELSE 'pending_onboarding' END,
          updated_at = ?
      WHERE id = ?
    `).run(nowIso, userId);

    recordAdminAudit('UNBAN_USER', user.id, user.email, 'Banimento/bloqueio removido manualmente pelo administrador.', getClientIp(req));
    return res.json({ ok: true });
  });

  router.get('/admin/requests', requireAdmin, (req: Request, res: Response) => {
    const statusFilter = String(req.query.status || '').trim();
    const typeFilter = String(req.query.type || '').trim();
    let rows = db.prepare('SELECT * FROM support_requests ORDER BY created_at DESC LIMIT 200').all() as any[];
    if (statusFilter && statusFilter !== 'all') rows = rows.filter(r => r.status === statusFilter);
    if (typeFilter && typeFilter !== 'all') rows = rows.filter(r => r.type === typeFilter);
    return res.json({ ok: true, requests: rows });
  });

  router.patch('/admin/requests/:id', requireAdmin, (req: Request, res: Response) => {
    const reqId = String(req.params.id || '');
    const row = db.prepare('SELECT * FROM support_requests WHERE id = ?').get(reqId) as any;
    if (!row) return res.status(404).json({ error: 'Pedido/mensagem não encontrado.' });

    const validStatuses = ['Novo', 'Em análise', 'Respondido', 'Aprovado', 'Recusado'];
    const nextStatus = validStatuses.includes(req.body?.status) ? req.body.status : row.status;
    const reply = req.body?.adminReply !== undefined ? String(req.body.adminReply).trim() : row.admin_reply;
    const nowIso = new Date().toISOString();

    db.prepare(`
      UPDATE support_requests
      SET status = ?,
          admin_reply = ?,
          replied_at = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE replied_at END,
          updated_at = ?
      WHERE id = ?
    `).run(nextStatus, reply, reply, reply, nowIso, nowIso, reqId);

    if (row.type === 'unlimited_request' && nextStatus === 'Aprovado') {
      const hasGrantLimit = req.body?.grantLimit !== undefined && req.body?.grantLimit !== null && req.body?.grantLimit !== '';
      if (hasGrantLimit) {
        const gLimit = Math.max(0, Math.min(10000, Math.floor(Number(req.body.grantLimit))));
        const nextTier = gLimit === FREE_AI_STRATEGY_LIMIT ? 'normal' : 'custom';
        db.prepare(`
          UPDATE users
          SET ai_access_tier = ?,
              ai_strategy_limit = ?,
              unlimited_granted_at = NULL,
              updated_at = ?
          WHERE id = ?
        `).run(nextTier, gLimit, nowIso, row.user_id);
        recordAdminAudit(
          'SET_AI_LIMIT',
          row.user_id,
          row.user_email,
          `Pedido aprovado (${reqId}) com limite exato de ${gLimit} estratégias por IA.`,
          getClientIp(req)
        );
      } else {
        db.prepare(`
          UPDATE users
          SET ai_access_tier = 'unlimited',
              unlimited_granted_at = COALESCE(unlimited_granted_at, ?),
              updated_at = ?
          WHERE id = ?
        `).run(nowIso, nowIso, row.user_id);
        recordAdminAudit(
          'APPROVE_UNLIMITED_REQUEST',
          row.user_id,
          row.user_email,
          `Pedido de acesso ilimitado aprovado (${reqId}). Permissão atualizada automaticamente.`,
          getClientIp(req)
        );
      }
    } else if (row.type === 'unlimited_request' && nextStatus === 'Recusado') {
      recordAdminAudit(
        'REJECT_UNLIMITED_REQUEST',
        row.user_id,
        row.user_email,
        `Pedido de acesso ilimitado recusado (${reqId}).${reply ? ' Resposta: ' + reply : ''}`,
        getClientIp(req)
      );
    } else {
      recordAdminAudit(
        'UPDATE_SUPPORT_REQUEST',
        row.user_id,
        row.user_email,
        `Estado do pedido/mensagem alterado para "${nextStatus}".`,
        getClientIp(req)
      );
    }

    const updated = db.prepare('SELECT * FROM support_requests WHERE id = ?').get(reqId);
    return res.json({ ok: true, request: updated });
  });

  router.get('/admin/bans', requireAdmin, (_req: Request, res: Response) => {
    liftExpiredBans();
    const bans = db.prepare(`
      SELECT b.*, u.name as user_name, u.country as user_country
      FROM user_bans b
      LEFT JOIN users u ON u.id = b.user_id
      ORDER BY b.created_at DESC LIMIT 200
    `).all();
    return res.json({ ok: true, bans });
  });

  router.get('/admin/blocked-emails', requireAdmin, (_req: Request, res: Response) => {
    const list = db.prepare('SELECT * FROM blocked_emails ORDER BY created_at DESC').all();
    return res.json({ ok: true, blockedEmails: list });
  });

  router.post('/admin/blocked-emails', requireAdmin, (req: Request, res: Response) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const reason = String(req.body?.reason || '').trim() || 'Bloqueado pela administração.';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return res.status(400).json({ error: 'E-mail inválido.' });
    }
    const nowIso = new Date().toISOString();
    const existing = db.prepare('SELECT id FROM blocked_emails WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: 'Este e-mail já está na lista de bloqueio.' });
    }
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO blocked_emails (id, email, reason, blocked_by, created_at)
      VALUES (?, ?, ?, 'admin', ?)
    `).run(id, email, reason, nowIso);

    // Se existir utilizador com esse e-mail, revoga sessões e marca bloqueado
    const user = findUserByEmail(email);
    if (user) {
      db.prepare("UPDATE users SET status = 'permanently_blocked', api_connected = 0, updated_at = ? WHERE id = ?").run(nowIso, user.id);
      db.prepare('UPDATE sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?').run(nowIso, user.id);
    }

    recordAdminAudit('BLOCK_EMAIL', user?.id || null, email, `E-mail adicionado à lista de bloqueio. Motivo: ${reason}`, getClientIp(req));
    return res.json({ ok: true, item: db.prepare('SELECT * FROM blocked_emails WHERE id = ?').get(id) });
  });

  router.delete('/admin/blocked-emails/:id', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const row = db.prepare('SELECT * FROM blocked_emails WHERE id = ?').get(id) as any;
    if (!row) return res.status(404).json({ error: 'Registo não encontrado.' });

    db.prepare('DELETE FROM blocked_emails WHERE id = ?').run(id);
    const nowIso = new Date().toISOString();
    const user = findUserByEmail(row.email);
    if (user) {
      const hasBan = db.prepare('SELECT id FROM user_bans WHERE user_id = ? AND active = 1').get(user.id);
      if (!hasBan) {
        db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(
          user.profile_completed_at ? 'active' : 'pending_onboarding',
          nowIso,
          user.id
        );
      }
    }

    recordAdminAudit('UNBLOCK_EMAIL', user?.id || null, row.email, 'E-mail removido da lista de não permitidos.', getClientIp(req));
    return res.json({ ok: true });
  });

  router.get('/admin/audit-logs', requireAdmin, (_req: Request, res: Response) => {
    const logs = db.prepare('SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT 300').all();
    return res.json({ ok: true, logs });
  });

  router.get('/admin/ai-stats', requireAdmin, (_req: Request, res: Response) => {
    const summary = db.prepare(`
      SELECT
        COUNT(*) as totalAttempts,
        SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) as totalSuccess,
        SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as totalFailed,
        SUM(CASE WHEN consumed_quota = 1 THEN 1 ELSE 0 END) as quotaConsumed
      FROM ai_generation_logs
    `).get();
    const byTarget = db.prepare(`
      SELECT target, COUNT(*) as count
      FROM ai_generation_logs
      WHERE success = 1
      GROUP BY target
    `).all();
    const topUsers = db.prepare(`
      SELECT id, email, name, ai_access_tier, ai_strategies_count, last_login_at
      FROM users
      ORDER BY ai_strategies_count DESC, created_at DESC
      LIMIT 30
    `).all();
    const recentLogs = db.prepare(`
      SELECT l.*, u.email as user_email, u.name as user_name
      FROM ai_generation_logs l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC LIMIT 50
    `).all();

    return res.json({ ok: true, summary, byTarget, topUsers, recentLogs });
  });

  router.get('/admin/settings', requireAdmin, (_req: Request, res: Response) => {
    const hasCustomCode = Boolean(db.prepare('SELECT value FROM admin_settings WHERE key = ?').get('admin_code_hash'));
    return res.json({
      ok: true,
      settings: {
        freeAiStrategyLimit: FREE_AI_STRATEGY_LIMIT,
        apiInactivityDays: 7,
        emailProviderConfigured: isEmailProviderConfigured(),
        smsProviderConfigured: isSmsProviderConfigured(),
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
        adminCodeSource: hasCustomCode ? 'database_rotated' : (process.env.ADMIN_ACCESS_CODE ? 'env_secret' : 'unconfigured')
      }
    });
  });

  router.post('/admin/settings/rotate-code', requireAdmin, (req: Request, res: Response) => {
    const currentCode = String(req.body?.currentCode || '').trim();
    const newCode = String(req.body?.newCode || '').trim();
    if (!verifyAdminCode(currentCode)) {
      return res.status(401).json({ error: 'Código administrativo atual incorreto.' });
    }
    if (newCode.length < 4 || newCode.length > 64) {
      return res.status(400).json({ error: 'O novo código administrativo deve ter entre 4 e 64 caracteres.' });
    }
    const hashed = hashScrypt(newCode);
    db.prepare(`
      INSERT INTO admin_settings (key, value, updated_at)
      VALUES ('admin_code_hash', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(hashed, new Date().toISOString());

    recordAdminAudit('ROTATE_ADMIN_CODE', null, null, 'Código de acesso administrativo atualizado com segurança (hash scrypt).', getClientIp(req));
    return res.json({ ok: true, message: 'Código administrativo alterado com sucesso.' });
  });

  router.post('/admin/settings/run-cleanup', requireAdmin, (req: Request, res: Response) => {
    const days = Math.max(1, Number(req.body?.days || 7));
    const result = cleanupInactiveDerivCredentials(days);
    recordAdminAudit(
      'MANUAL_API_CLEANUP',
      null,
      null,
      `Limpeza de credenciais API executada (limite ${days} dias): ${result.cleanedUsers} conta(s) limpa(s).`,
      getClientIp(req)
    );
    return res.json({ ok: true, ...result });
  });

  // =========================================================================
  // 8. CATÁLOGO GLOBAL DE ROBÔS (PRIVADOS POR PADRÃO + PUBLICAÇÃO PELO ADM)
  //    & REGISTO CENTRAL DE ESTRATÉGIAS DE TODOS OS UTILIZADORES
  // =========================================================================

  function mapGlobalRobotRow(r: any) {
    const strat = sanitizeStrategyNoInternalMartingaleServer(parseJsonSafe<any>(r.strategy_json, null));
    const isPublished = r.source === 'system' || Number(r.is_published) === 1 || r.visibility === 'published';
    return {
      id: r.id,
      name: r.name,
      targetType: r.target_type || (strat?.isHybrid ? 'hybrid' : 'dashboard'),
      status: r.status === 'locked' ? 'locked' : 'unlocked',
      visibility: isPublished ? 'published' : 'private',
      isPublished,
      version: Number(r.version || 1),
      versionHistory: parseJsonSafe<any[]>(r.version_history_json, []),
      source: r.source || 'system',
      addedBy: r.added_by || 'admin',
      strategy: strat,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
  }

  router.get('/robots/catalog', requireAuth, (_req: Request, res: Response) => {
    const rows = db.prepare(`
      SELECT * FROM global_robots
      WHERE is_published = 1 OR source = 'system'
      ORDER BY CASE WHEN source = 'system' THEN 0 ELSE 1 END, created_at ASC
    `).all() as any[];
    const robots = rows.map(mapGlobalRobotRow).filter(r => r.strategy && r.isPublished);
    const lockedMap: Record<string, boolean> = {};
    for (const r of robots) {
      lockedMap[r.id] = r.status === 'locked';
    }
    return res.json({ ok: true, robots, lockedMap });
  });

  router.post('/robots/sync-defaults', requireAuth, (req: Request, res: Response) => {
    const items = Array.isArray(req.body?.robots) ? req.body.robots : [];
    const nowIso = new Date().toISOString();
    let inserted = 0;

    for (const raw of items.slice(0, 60)) {
      if (!raw || typeof raw !== 'object') continue;
      const id = String(raw.id || '').trim();
      const name = String(raw.name || '').trim().slice(0, 140);
      if (!id || !name) continue;
      // Only seed genuine system/built-in strategies idempotently; never overwrite admin decisions
      if (!id.startsWith('builtin-') && id !== 'demo-frio8') continue;

      const existing = db.prepare('SELECT id FROM global_robots WHERE id = ?').get(id);
      if (existing) continue;

      const cleanRaw = sanitizeStrategyNoInternalMartingaleServer(raw);
      const targetType = cleanRaw.isHybrid ? 'hybrid' : 'dashboard';
      db.prepare(`
        INSERT INTO global_robots (id, name, target_type, strategy_json, status, visibility, is_published, version, source, added_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'unlocked', 'published', 1, 1, 'system', 'system', ?, ?)
      `).run(id, name, targetType, JSON.stringify(cleanRaw), nowIso, nowIso);
      inserted++;
    }

    const rows = db.prepare(`
      SELECT * FROM global_robots
      WHERE is_published = 1 OR source = 'system'
      ORDER BY CASE WHEN source = 'system' THEN 0 ELSE 1 END, created_at ASC
    `).all() as any[];
    const robots = rows.map(mapGlobalRobotRow).filter(r => r.strategy && r.isPublished);
    return res.json({ ok: true, inserted, robots });
  });

  router.get('/admin/robots', requireAdmin, (_req: Request, res: Response) => {
    const rows = db.prepare(`
      SELECT * FROM global_robots ORDER BY CASE WHEN source = 'system' THEN 0 ELSE 1 END, is_published ASC, created_at DESC
    `).all() as any[];
    return res.json({ ok: true, robots: rows.map(mapGlobalRobotRow) });
  });

  router.post('/admin/robots', requireAdmin, (req: Request, res: Response) => {
    const rawStrat = req.body?.strategy;
    if (!rawStrat || typeof rawStrat !== 'object' || !String(rawStrat.name || '').trim()) {
      return res.status(400).json({ error: 'Estratégia inválida para adicionar aos robôs administrativos.' });
    }
    const status = req.body?.status === 'locked' ? 'locked' : 'unlocked';
    // Regra estrita: robôs criados pelo admin nascem PRIVADOS por padrão; só ficam públicos quando explicitamente publicados
    const explicitPublish = req.body?.publish === true || req.body?.visibility === 'published';
    const visibility = explicitPublish ? 'published' : 'private';
    const isPublished = explicitPublish ? 1 : 0;

    const rawId = String(rawStrat.id || '').trim();
    const id = rawId && !rawId.startsWith('global-') ? `global-${rawId}` : (rawId || `global-${crypto.randomUUID().slice(0, 10)}`);
    const cleanStrat = sanitizeStrategyNoInternalMartingaleServer({
      ...rawStrat,
      id,
      isGlobalCatalog: true,
      addedByAdmin: true
    });
    const name = String(cleanStrat.name).trim().slice(0, 140);
    const targetType = cleanStrat.isHybrid ? 'hybrid' : (req.body?.targetType || 'dashboard');
    const nowIso = new Date().toISOString();

    const existing = db.prepare('SELECT version, version_history_json FROM global_robots WHERE id = ?').get(id) as any;
    const nextVersion = existing ? Number(existing.version || 1) + 1 : 1;
    const prevHistory = existing ? parseJsonSafe<any[]>(existing.version_history_json, []) : [];
    const nextHistory = [
      { version: nextVersion, updatedAt: nowIso, visibility, status, note: existing ? 'Atualizado pelo administrador' : 'Criado pelo administrador' },
      ...(Array.isArray(prevHistory) ? prevHistory : [])
    ].slice(0, 20);

    db.prepare(`
      INSERT INTO global_robots (
        id, name, target_type, strategy_json, status, visibility, is_published,
        version, version_history_json, source, added_by, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin', 'admin', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        target_type = excluded.target_type,
        strategy_json = excluded.strategy_json,
        status = excluded.status,
        visibility = excluded.visibility,
        is_published = excluded.is_published,
        version = excluded.version,
        version_history_json = excluded.version_history_json,
        updated_at = excluded.updated_at
    `).run(id, name, targetType, JSON.stringify(cleanStrat), status, visibility, isPublished, nextVersion, JSON.stringify(nextHistory), nowIso, nowIso);

    recordAdminAudit(
      explicitPublish ? 'ADMIN_ADD_GLOBAL_ROBOT' : 'ADMIN_CREATE_PRIVATE_ROBOT',
      null,
      null,
      `Robô "${name}" (${targetType}) v${nextVersion} guardado como ${explicitPublish ? 'PÚBLICO' : 'PRIVADO (apenas admin)'} (${status}).`,
      getClientIp(req)
    );

    const row = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id);
    return res.json({ ok: true, robot: mapGlobalRobotRow(row) });
  });

  router.put('/admin/robots/:id', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    const existing = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Robô não encontrado.' });
    }
    const existingStrat = parseJsonSafe<any>(existing.strategy_json, {});
    const incomingStrat = (req.body?.strategy && typeof req.body.strategy === 'object') ? req.body.strategy : existingStrat;
    const name = String(req.body?.name || incomingStrat.name || existing.name).trim().slice(0, 140);
    const targetType = String(req.body?.targetType || (incomingStrat.isHybrid ? 'hybrid' : existing.target_type));
    const status = req.body?.status === 'locked' ? 'locked' : (req.body?.status === 'unlocked' ? 'unlocked' : existing.status);
    const publishChanged = req.body?.publish !== undefined || req.body?.visibility !== undefined;
    const isPublished = publishChanged
      ? ((req.body?.publish === true || req.body?.visibility === 'published') ? 1 : 0)
      : Number(existing.is_published || 0);
    const visibility = isPublished ? 'published' : 'private';
    const nextVersion = Number(existing.version || 1) + 1;
    const nowIso = new Date().toISOString();
    const prevHistory = parseJsonSafe<any[]>(existing.version_history_json, []);
    const nextHistory = [
      { version: nextVersion, updatedAt: nowIso, visibility, status, note: String(req.body?.note || 'Atualização administrativa') },
      ...(Array.isArray(prevHistory) ? prevHistory : [])
    ].slice(0, 20);

    const updatedStrat = sanitizeStrategyNoInternalMartingaleServer({ ...existingStrat, ...incomingStrat, id, name });

    db.prepare(`
      UPDATE global_robots
      SET name = ?, target_type = ?, strategy_json = ?, status = ?, visibility = ?, is_published = ?,
          version = ?, version_history_json = ?, updated_at = ?
      WHERE id = ?
    `).run(name, targetType, JSON.stringify(updatedStrat), status, visibility, isPublished, nextVersion, JSON.stringify(nextHistory), nowIso, id);

    recordAdminAudit(
      'ADMIN_UPDATE_ROBOT',
      null,
      null,
      `Robô "${name}" atualizado para v${nextVersion} (${visibility}, ${status}).`,
      getClientIp(req)
    );

    const updated = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id);
    return res.json({ ok: true, robot: mapGlobalRobotRow(updated) });
  });

  router.patch('/admin/robots/:id/publish', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    const existing = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Robô não encontrado.' });
    }
    const publish = req.body?.publish === true || req.body?.visibility === 'published';
    const visibility = publish ? 'published' : 'private';
    const isPublished = publish ? 1 : 0;
    const nowIso = new Date().toISOString();

    db.prepare('UPDATE global_robots SET visibility = ?, is_published = ?, updated_at = ? WHERE id = ?').run(visibility, isPublished, nowIso, id);

    recordAdminAudit(
      publish ? 'ADMIN_PUBLISH_ROBOT' : 'ADMIN_UNPUBLISH_ROBOT',
      null,
      null,
      `Robô "${existing.name}" alterado para ${publish ? 'PÚBLICO (visível aos utilizadores)' : 'PRIVADO (oculto do catálogo)'}.`,
      getClientIp(req)
    );

    const updated = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id);
    return res.json({ ok: true, robot: mapGlobalRobotRow(updated) });
  });

  router.patch('/admin/robots/:id/status', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    const nextStatus = req.body?.status === 'locked' ? 'locked' : 'unlocked';
    const existing = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Robô não encontrado no catálogo global.' });
    }
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE global_robots SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, nowIso, id);

    recordAdminAudit(
      'GLOBAL_ROBOT_STATUS',
      null,
      null,
      `Robô global "${existing.name}" alterado para ${nextStatus === 'locked' ? 'FECHADO (Chave Premium)' : 'LIBERADO'}.`,
      getClientIp(req)
    );

    const updated = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id);
    return res.json({ ok: true, robot: mapGlobalRobotRow(updated) });
  });

  router.delete('/admin/robots/:id', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    const existing = db.prepare('SELECT * FROM global_robots WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Robô não encontrado no catálogo global.' });
    }
    if (existing.source === 'system') {
      return res.status(400).json({ error: 'Robôs nativos do sistema não podem ser apagados; utilize a opção Fechar.' });
    }
    db.prepare('DELETE FROM global_robots WHERE id = ?').run(id);
    recordAdminAudit(
      'ADMIN_DELETE_GLOBAL_ROBOT',
      null,
      null,
      `Robô "${existing.name}" removido pelo administrador.`,
      getClientIp(req)
    );
    return res.json({ ok: true });
  });

  router.get('/admin/strategies', requireAdmin, (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const originFilter = String(req.query.origin || '').trim();
    const targetFilter = String(req.query.target || '').trim();
    const statusFilter = String(req.query.status || '').trim();

    let rows = db.prepare(`
      SELECT s.*, u.name as current_user_name, u.status as owner_account_status
      FROM user_strategies s
      LEFT JOIN users u ON u.id = s.owner_user_id
      ORDER BY s.updated_at DESC
      LIMIT 500
    `).all() as any[];

    if (q) {
      rows = rows.filter(r =>
        String(r.name || '').toLowerCase().includes(q) ||
        String(r.owner_email || '').toLowerCase().includes(q) ||
        String(r.owner_name || r.current_user_name || '').toLowerCase().includes(q) ||
        String(r.strategy_key || '').toLowerCase().includes(q)
      );
    }
    if (originFilter && originFilter !== 'all') {
      rows = rows.filter(r => r.origin === originFilter);
    }
    if (targetFilter && targetFilter !== 'all') {
      rows = rows.filter(r => r.target_type === targetFilter);
    }
    if (statusFilter && statusFilter !== 'all') {
      rows = rows.filter(r => r.status === statusFilter);
    }

    const strategies = rows.map(r => ({
      id: r.id,
      strategyKey: r.strategy_key,
      ownerUserId: r.owner_user_id,
      ownerEmail: r.owner_email,
      ownerName: r.owner_name || r.current_user_name || null,
      ownerAccountStatus: r.owner_account_status || 'active',
      name: r.name,
      origin: r.origin,
      targetType: r.target_type,
      compatibleMarkets: parseJsonSafe(r.compatible_markets, []),
      status: r.status,
      version: Number(r.version || 1),
      strategy: parseJsonSafe(r.strategy_json, null),
      history: parseJsonSafe(r.history_json, []),
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }));

    return res.json({ ok: true, strategies });
  });

  router.patch('/admin/strategies/:id/status', requireAdmin, (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    const nextStatus = ['active', 'disabled', 'archived'].includes(String(req.body?.status))
      ? String(req.body.status)
      : null;
    if (!nextStatus) {
      return res.status(400).json({ error: 'Estado inválido (use active, disabled ou archived).' });
    }
    const existing = db.prepare('SELECT * FROM user_strategies WHERE id = ?').get(id) as any;
    if (!existing) {
      return res.status(404).json({ error: 'Estratégia não encontrada no registo central.' });
    }
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE user_strategies SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, nowIso, id);
    recordAdminAudit(
      'ADMIN_STRATEGY_STATUS',
      existing.owner_user_id,
      existing.owner_email,
      `Estado da estratégia "${existing.name}" (v${existing.version}) alterado para ${nextStatus}. Proprietário preservado.`,
      getClientIp(req)
    );
    return res.json({ ok: true, status: nextStatus });
  });

  // =========================================================================
  // 9. RELATÓRIO KAIZÉN AI (EXCLUSIVO ADMIN)
  // =========================================================================

  router.get('/admin/kaizen-activity', requireAdmin, (_req: Request, res: Response) => {
    const chatLogs = db.prepare(`
      SELECT * FROM ai_chat_logs ORDER BY created_at DESC LIMIT 100
    `).all();
    const generationLogs = db.prepare(`
      SELECT l.*, u.email as user_email, u.name as user_name
      FROM ai_generation_logs l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC LIMIT 100
    `).all();
    const reports = db.prepare(`
      SELECT * FROM admin_ai_reports ORDER BY created_at DESC LIMIT 15
    `).all();
    const chatStats = db.prepare(`
      SELECT COUNT(*) as totalQuestions, COUNT(DISTINCT user_id) as uniqueUsers
      FROM ai_chat_logs
    `).get();
    const genStats = db.prepare(`
      SELECT COUNT(*) as totalGenerations, SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) as successfulGenerations
      FROM ai_generation_logs
    `).get();

    return res.json({
      ok: true,
      chatStats,
      genStats,
      chatLogs,
      generationLogs,
      reports
    });
  });

  // =========================================================================
  // 10. HISTÓRICO INDEPENDENTE DO SCANNER INTELIGENTE (POR UTILIZADOR)
  // =========================================================================

  function getScannerOwnerKey(auth: AuthContext): string {
    return auth.subjectType === 'admin' ? 'admin' : `user:${auth.userId}`;
  }

  router.get('/scanner/history', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getScannerOwnerKey(req.auth!);
      const screenFilter = String(req.query?.screenId || '').trim();
      const rows = screenFilter
        ? db.prepare(`
            SELECT * FROM scanner_history
            WHERE owner_key = ? AND screen_id = ?
            ORDER BY created_at DESC LIMIT 50
          `).all(ownerKey, screenFilter)
        : db.prepare(`
            SELECT * FROM scanner_history
            WHERE owner_key = ?
            ORDER BY created_at DESC LIMIT 50
          `).all(ownerKey);

      const items = (rows as any[]).map(r => {
        let payload: any = {};
        let errors: any[] = [];
        try { payload = JSON.parse(r.payload_json || '{}'); } catch { payload = {}; }
        try { errors = JSON.parse(r.errors_json || '[]'); } catch { errors = []; }
        return {
          session_id: r.id,
          screen_id: r.screen_id,
          status: r.status,
          strategiesCount: Number(r.strategies_count || 0),
          marketsCount: Number(r.markets_count || 0),
          bestStrategyName: r.best_strategy_name || null,
          bestMarket: r.best_market || null,
          bestPeriod: r.best_period || null,
          payload,
          errors,
          createdAt: r.created_at
        };
      });
      return res.json({ ok: true, items });
    } catch (err: any) {
      return res.status(500).json({ error: 'Falha ao carregar histórico do Scanner.' });
    }
  });

  router.post('/scanner/history', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getScannerOwnerKey(req.auth!);
      const body = req.body || {};
      const sessionId = String(body.session_id || crypto.randomUUID()).trim().slice(0, 120);
      const screenId = String(body.screen_id || 'dashboard').trim().slice(0, 40);
      const status = String(body.status || 'completed').trim().slice(0, 30);
      const strategiesCount = Math.max(0, Math.floor(Number(body.strategiesCount || 0)));
      const marketsCount = Math.max(0, Math.floor(Number(body.marketsCount || 0)));
      const bestStrategyName = body.bestStrategyName ? String(body.bestStrategyName).slice(0, 140) : null;
      const bestMarket = body.bestMarket ? String(body.bestMarket).slice(0, 30) : null;
      const bestPeriod = body.bestPeriod ? String(body.bestPeriod).slice(0, 20) : null;
      const payloadJson = JSON.stringify(body.payload && typeof body.payload === 'object' ? body.payload : {});
      const errorsJson = JSON.stringify(Array.isArray(body.errors) ? body.errors.slice(0, 50) : []);
      const createdAt = body.createdAt ? String(body.createdAt) : new Date().toISOString();

      if (payloadJson.length > 1_500_000) {
        return res.status(413).json({ error: 'Sessão do Scanner excede o tamanho máximo suportado.' });
      }

      db.prepare(`
        INSERT OR REPLACE INTO scanner_history
          (id, owner_key, screen_id, status, strategies_count, markets_count, best_strategy_name, best_market, best_period, payload_json, errors_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sessionId,
        ownerKey,
        screenId,
        status,
        strategiesCount,
        marketsCount,
        bestStrategyName,
        bestMarket,
        bestPeriod,
        payloadJson,
        errorsJson,
        createdAt
      );

      // Manter apenas os 50 registos mais recentes por utilizador
      db.prepare(`
        DELETE FROM scanner_history
        WHERE owner_key = ?
          AND id NOT IN (
            SELECT id FROM scanner_history WHERE owner_key = ? ORDER BY created_at DESC LIMIT 50
          )
      `).run(ownerKey, ownerKey);

      return res.json({ ok: true, session_id: sessionId, createdAt });
    } catch (err: any) {
      return res.status(500).json({ error: 'Falha ao guardar sessão do Scanner.' });
    }
  });

  router.delete('/scanner/history/:id', requireAuth, (req: Request, res: Response) => {
    const ownerKey = getScannerOwnerKey(req.auth!);
    const id = String(req.params.id || '').trim();
    const resDel = db.prepare('DELETE FROM scanner_history WHERE id = ? AND owner_key = ?').run(id, ownerKey);
    if (!resDel.changes) {
      return res.status(404).json({ error: 'Registo do Scanner não encontrado.' });
    }
    return res.json({ ok: true });
  });

  router.delete('/scanner/history', requireAuth, (req: Request, res: Response) => {
    const ownerKey = getScannerOwnerKey(req.auth!);
    const screenFilter = String(req.query?.screenId || '').trim();
    if (screenFilter) {
      db.prepare('DELETE FROM scanner_history WHERE owner_key = ? AND screen_id = ?').run(ownerKey, screenFilter);
    } else {
      db.prepare('DELETE FROM scanner_history WHERE owner_key = ?').run(ownerKey);
    }
    return res.json({ ok: true });
  });

  // =========================================================================
  // 11. KAIZÉN AUTONOMOUS — SESSÕES, DECISÕES, TRADES & RECUPERAÇÃO
  // =========================================================================

  function parseKaizenSessionRow(r: any) {
    let summary: any = {};
    let config: any = {};
    let decisions: any[] = [];
    let trades: any[] = [];
    let errors: any[] = [];
    let recovery: any = null;
    try { summary = JSON.parse(r.summary_json || '{}'); } catch { summary = {}; }
    try { config = JSON.parse(r.config_json || '{}'); } catch { config = {}; }
    try { decisions = JSON.parse(r.decisions_json || '[]'); } catch { decisions = []; }
    try { trades = JSON.parse(r.trades_json || '[]'); } catch { trades = []; }
    try { errors = JSON.parse(r.errors_json || '[]'); } catch { errors = []; }
    try { recovery = r.recovery_json ? JSON.parse(r.recovery_json) : null; } catch { recovery = null; }

    return {
      session_id: r.id,
      mode: r.mode,
      status: r.status,
      summary,
      config,
      decisions,
      trades,
      errors,
      recovery,
      startedAt: r.started_at,
      endedAt: r.ended_at || null,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
  }

  router.get('/kaizen/sessions', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getScannerOwnerKey(req.auth!);
      const rows = db.prepare(`
        SELECT * FROM kaizen_sessions
        WHERE owner_key = ?
        ORDER BY started_at DESC
        LIMIT 40
      `).all(ownerKey) as any[];
      return res.json({ ok: true, items: rows.map(parseKaizenSessionRow) });
    } catch {
      return res.status(500).json({ error: 'Falha ao carregar sessões do Kaizén Autonomous.' });
    }
  });

  router.get('/kaizen/sessions/:id', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getScannerOwnerKey(req.auth!);
      const id = String(req.params.id || '').trim();
      const row = db.prepare(`
        SELECT * FROM kaizen_sessions WHERE id = ? AND owner_key = ?
      `).get(id, ownerKey);
      if (!row) {
        return res.status(404).json({ error: 'Sessão Kaizén não encontrada.' });
      }
      return res.json({ ok: true, item: parseKaizenSessionRow(row) });
    } catch {
      return res.status(500).json({ error: 'Falha ao carregar detalhes da sessão Kaizén.' });
    }
  });

  router.post('/kaizen/sessions', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getScannerOwnerKey(req.auth!);
      const body = req.body || {};
      const nowIso = new Date().toISOString();
      const sessionId = String(body.session_id || crypto.randomUUID()).trim().slice(0, 120);
      const mode = body.mode === 'real' ? 'real' : 'virtual';
      const status = String(body.status || 'idle').trim().slice(0, 32);
      const summaryJson = JSON.stringify(body.summary && typeof body.summary === 'object' ? body.summary : {});
      const configJson = JSON.stringify(body.config && typeof body.config === 'object' ? body.config : {});
      const decisionsJson = JSON.stringify(Array.isArray(body.decisions) ? body.decisions.slice(-400) : []);
      const tradesJson = JSON.stringify(Array.isArray(body.trades) ? body.trades.slice(-400) : []);
      const errorsJson = JSON.stringify(Array.isArray(body.errors) ? body.errors.slice(-100) : []);
      const recoveryJson = body.recovery && typeof body.recovery === 'object' ? JSON.stringify(body.recovery) : null;
      const startedAt = body.startedAt ? String(body.startedAt).slice(0, 64) : nowIso;
      const endedAt = body.endedAt ? String(body.endedAt).slice(0, 64) : null;

      const totalBytes = summaryJson.length + configJson.length + decisionsJson.length + tradesJson.length + errorsJson.length + (recoveryJson?.length || 0);
      if (totalBytes > 2_000_000) {
        return res.status(413).json({ error: 'Registo da sessão Kaizén excede o limite suportado.' });
      }

      const existing = db.prepare('SELECT created_at FROM kaizen_sessions WHERE id = ? AND owner_key = ?').get(sessionId, ownerKey) as { created_at?: string } | undefined;
      const createdAt = existing?.created_at || nowIso;

      db.prepare(`
        INSERT OR REPLACE INTO kaizen_sessions
          (id, owner_key, mode, status, summary_json, config_json, decisions_json, trades_json, errors_json, recovery_json, started_at, ended_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sessionId,
        ownerKey,
        mode,
        status,
        summaryJson,
        configJson,
        decisionsJson,
        tradesJson,
        errorsJson,
        recoveryJson,
        startedAt,
        endedAt,
        createdAt,
        nowIso
      );

      db.prepare(`
        DELETE FROM kaizen_sessions
        WHERE owner_key = ?
          AND id NOT IN (
            SELECT id FROM kaizen_sessions WHERE owner_key = ? ORDER BY started_at DESC LIMIT 40
          )
      `).run(ownerKey, ownerKey);

      return res.json({ ok: true, session_id: sessionId, updatedAt: nowIso });
    } catch {
      return res.status(500).json({ error: 'Falha ao guardar sessão do Kaizén Autonomous.' });
    }
  });

  router.delete('/kaizen/sessions/:id', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getScannerOwnerKey(req.auth!);
      const id = String(req.params.id || '').trim();
      const delRes = db.prepare('DELETE FROM kaizen_sessions WHERE id = ? AND owner_key = ?').run(id, ownerKey);
      if (!delRes.changes) {
        return res.status(404).json({ error: 'Sessão Kaizén não encontrada.' });
      }
      return res.json({ ok: true });
    } catch {
      return res.status(500).json({ error: 'Falha ao eliminar sessão Kaizén.' });
    }
  });

  // =========================================================================
  // 12. MARTINGALE PERSONALIZADO, ASSOCIAÇÕES, CONSULTAS, RECUPERAÇÃO E WORKSPACE ADMIN
  // =========================================================================

  function getOwnerKey(auth: AuthContext): string {
    return auth.subjectType === 'admin' ? 'admin' : `user:${auth.userId}`;
  }

  function mapCustomMartingaleRow(r: any) {
    return {
      id: r.id,
      ownerKey: r.owner_key,
      name: r.name,
      contractFamily: r.contract_family || 'DIGITS',
      referenceStake: Number(r.reference_stake || 0.35),
      levelsCount: Number(r.levels_count || 5),
      steps: parseJsonSafe<number[]>(r.steps_json, []),
      calcMethod: r.calc_method || 'proportional',
      onMaxLevel: r.on_max_level || 'cap',
      description: r.description || '',
      version: Number(r.version || 1),
      versionHistory: parseJsonSafe<any[]>(r.version_history_json, []),
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
  }

  function mapAuthorizationRow(r: any) {
    return {
      id: r.id,
      ownerKey: r.owner_key,
      martingaleId: r.martingale_id,
      martingaleVersion: Number(r.martingale_version || 1),
      strategyId: r.strategy_id,
      strategyName: r.strategy_name || '',
      strategyVersion: Number(r.strategy_version || 1),
      contractSignature: r.contract_signature,
      contract: parseJsonSafe<Record<string, any>>(r.contract_json, {}),
      strategyBaseStake: Number(r.strategy_base_stake || 0.35),
      referenceStake: Number(r.reference_stake || 0.35),
      scaleFactor: Number(r.scale_factor || 1),
      adaptedSteps: parseJsonSafe<number[]>(r.adapted_steps_json, []),
      consultedLevels: Number(r.consulted_levels || 0),
      consultationSessionId: r.consultation_session_id || null,
      status: r.status || 'authorized',
      invalidationReason: r.invalidation_reason || null,
      authorizedAt: r.authorized_at,
      updatedAt: r.updated_at
    };
  }

  function mapConsultationRow(r: any) {
    return {
      id: r.id,
      sessionId: r.session_id,
      ownerKey: r.owner_key,
      martingaleId: r.martingale_id,
      martingaleName: r.martingale_name || '',
      martingaleVersion: Number(r.martingale_version || 1),
      strategyId: r.strategy_id || null,
      strategyName: r.strategy_name || '',
      strategyVersion: Number(r.strategy_version || 1),
      levelIndex: Number(r.level_index || 1),
      contract: parseJsonSafe<Record<string, any>>(r.contract_json, {}),
      originalStake: Number(r.original_stake || 0),
      adaptedStake: Number(r.adapted_stake || 0),
      payout: r.payout !== null && r.payout !== undefined ? Number(r.payout) : null,
      netProfit: r.net_profit !== null && r.net_profit !== undefined ? Number(r.net_profit) : null,
      accumulatedLoss: r.accumulated_loss !== null && r.accumulated_loss !== undefined ? Number(r.accumulated_loss) : null,
      exposure: r.exposure !== null && r.exposure !== undefined ? Number(r.exposure) : null,
      possibleResult: r.possible_result !== null && r.possible_result !== undefined ? Number(r.possible_result) : null,
      proposalId: r.proposal_id || null,
      dateExpiry: r.date_expiry !== null && r.date_expiry !== undefined ? Number(r.date_expiry) : null,
      rawSummary: parseJsonSafe<Record<string, any>>(r.raw_summary_json, {}),
      status: r.status || 'ok',
      errorMessage: r.error_message || null,
      createdAt: r.created_at
    };
  }

  function validateCustomStepsInput(levelsCountRaw: unknown, stepsRaw: unknown) {
    const levelsCount = Math.round(Number(levelsCountRaw));
    if (!Number.isInteger(levelsCount) || levelsCount < 1 || levelsCount > 15) {
      return { ok: false as const, error: 'A quantidade de degraus (G1–G15) deve estar entre 1 e 15.' };
    }
    if (!Array.isArray(stepsRaw) || stepsRaw.length < levelsCount) {
      return { ok: false as const, error: `Informe todas as ${levelsCount} stakes de G1 até G${levelsCount}.` };
    }
    const cleanSteps: number[] = [];
    for (let i = 0; i < levelsCount; i++) {
      const n = Number(stepsRaw[i]);
      if (!Number.isFinite(n) || n < 0.35 || n > 100000) {
        return { ok: false as const, error: `Degrau G${i + 1} inválido (mínimo Deriv: $0.35).` };
      }
      const rounded = Math.round(n * 100) / 100;
      if (Math.abs(n - rounded) > 1e-6) {
        return { ok: false as const, error: `Degrau G${i + 1} deve ter no máximo 2 casas decimais.` };
      }
      cleanSteps.push(rounded);
    }
    return { ok: true as const, levelsCount, steps: cleanSteps };
  }

  router.get('/custom-martingales', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const mgRows = db.prepare(`
        SELECT * FROM custom_martingales
        WHERE owner_key = ? AND deleted_at IS NULL
        ORDER BY updated_at DESC
      `).all(ownerKey) as any[];

      const authRows = db.prepare(`
        SELECT * FROM martingale_authorizations
        WHERE owner_key = ?
        ORDER BY updated_at DESC
        LIMIT 200
      `).all(ownerKey) as any[];

      const consultRows = db.prepare(`
        SELECT * FROM martingale_consultations
        WHERE owner_key = ?
        ORDER BY created_at DESC, level_index ASC
        LIMIT 300
      `).all(ownerKey) as any[];

      const recRows = db.prepare(`
        SELECT * FROM martingale_recovery_sessions
        WHERE owner_key = ?
        ORDER BY updated_at DESC
        LIMIT 50
      `).all(ownerKey) as any[];

      return res.json({
        ok: true,
        items: mgRows.map(mapCustomMartingaleRow),
        authorizations: authRows.map(mapAuthorizationRow),
        consultations: consultRows.map(mapConsultationRow),
        recoverySessions: recRows.map(r => ({
          id: r.id,
          screen: r.screen,
          strategyId: r.strategy_id,
          martingaleId: r.martingale_id,
          martingaleVersion: r.martingale_version,
          authorizationId: r.authorization_id,
          state: parseJsonSafe(r.state_json, {}),
          status: r.status,
          createdAt: r.created_at,
          updatedAt: r.updated_at
        }))
      });
    } catch (err: any) {
      return res.status(500).json({ error: 'Falha ao carregar Martingales Personalizados.' });
    }
  });

  router.post('/custom-martingales', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const body = req.body || {};
      const name = String(body.name || '').trim().slice(0, 120);
      if (name.length < 2) {
        return res.status(400).json({ error: 'Informe um nome válido para o Martingale Personalizado.' });
      }
      const referenceStake = Number(body.referenceStake);
      if (!Number.isFinite(referenceStake) || referenceStake < 0.35 || referenceStake > 100000) {
        return res.status(400).json({ error: 'Stake de referência inválida (mínimo Deriv: $0.35).' });
      }
      const stepsCheck = validateCustomStepsInput(body.levelsCount, body.steps);
      if (!stepsCheck.ok) {
        return res.status(400).json({ error: stepsCheck.error });
      }
      const contractFamily = String(body.contractFamily || 'DIGITS').trim().slice(0, 40) || 'DIGITS';
      const calcMethod = ['proportional', 'exact_steps', 'fixed_adapted'].includes(String(body.calcMethod || ''))
        ? String(body.calcMethod)
        : 'proportional';
      const onMaxLevel = ['cap', 'reset', 'stop'].includes(String(body.onMaxLevel || ''))
        ? String(body.onMaxLevel)
        : 'cap';
      const description = String(body.description || '').trim().slice(0, 400);
      const nowIso = new Date().toISOString();
      const id = body.id && String(body.id).startsWith('cmg-')
        ? String(body.id).trim().slice(0, 100)
        : `cmg-${crypto.randomUUID()}`;

      const existing = db.prepare('SELECT id FROM custom_martingales WHERE id = ? AND owner_key = ? AND deleted_at IS NULL').get(id, ownerKey);
      if (existing) {
        return res.status(409).json({ error: 'Já existe um Martingale com este identificador. Utilize PUT para editar.' });
      }

      const history = [{
        version: 1,
        updatedAt: nowIso,
        name,
        referenceStake: Math.round(referenceStake * 100) / 100,
        levelsCount: stepsCheck.levelsCount,
        steps: stepsCheck.steps,
        note: 'Criação inicial'
      }];

      db.prepare(`
        INSERT INTO custom_martingales (
          id, owner_key, name, contract_family, reference_stake, levels_count, steps_json,
          calc_method, on_max_level, description, version, version_history_json, deleted_at, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, ?)
      `).run(
        id,
        ownerKey,
        name,
        contractFamily,
        Math.round(referenceStake * 100) / 100,
        stepsCheck.levelsCount,
        JSON.stringify(stepsCheck.steps),
        calcMethod,
        onMaxLevel,
        description,
        JSON.stringify(history),
        nowIso,
        nowIso
      );

      const created = db.prepare('SELECT * FROM custom_martingales WHERE id = ?').get(id);
      return res.json({ ok: true, item: mapCustomMartingaleRow(created) });
    } catch (err: any) {
      return res.status(500).json({ error: 'Falha ao guardar Martingale Personalizado.' });
    }
  });

  router.get('/custom-martingales/authorizations', requireAuth, (req: Request, res: Response) => {
    const ownerKey = getOwnerKey(req.auth!);
    const rows = db.prepare(`
      SELECT * FROM martingale_authorizations WHERE owner_key = ? ORDER BY updated_at DESC LIMIT 200
    `).all(ownerKey) as any[];
    return res.json({ ok: true, items: rows.map(mapAuthorizationRow) });
  });

  router.post('/custom-martingales/authorizations', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const body = req.body || {};
      const martingaleId = String(body.martingaleId || '').trim();
      const strategyId = String(body.strategyId || '').trim();
      const status = body.status === 'rejected' ? 'rejected' : 'authorized';

      if (!martingaleId || !strategyId) {
        return res.status(400).json({ error: 'Martingale e Estratégia são obrigatórios para registo de associação.' });
      }

      const mgRow = db.prepare('SELECT * FROM custom_martingales WHERE id = ? AND owner_key = ? AND deleted_at IS NULL').get(martingaleId, ownerKey) as any;
      if (!mgRow) {
        return res.status(404).json({ error: 'Martingale Personalizado não encontrado.' });
      }

      const reqVersion = Number(body.martingaleVersion || mgRow.version);
      if (status === 'authorized' && reqVersion !== Number(mgRow.version)) {
        return res.status(409).json({
          error: `O Martingale está na versão v${mgRow.version}, mas a consulta era da v${reqVersion}. Realize nova consulta antes de autorizar.`
        });
      }

      const strategyBaseStake = Number(body.strategyBaseStake);
      const referenceStake = Number(mgRow.reference_stake);
      if (!Number.isFinite(strategyBaseStake) || strategyBaseStake < 0.35) {
        return res.status(400).json({ error: 'Stake inicial da estratégia inválida (mínimo $0.35).' });
      }

      const adaptedSteps = Array.isArray(body.adaptedSteps)
        ? body.adaptedSteps.map((n: any) => Math.round(Number(n) * 100) / 100).filter((n: number) => Number.isFinite(n) && n >= 0.35)
        : [];
      if (status === 'authorized' && adaptedSteps.length !== Number(mgRow.levels_count)) {
        return res.status(400).json({
          error: `Todos os ${mgRow.levels_count} níveis adaptados (G1–G${mgRow.levels_count}) devem estar válidos e consultados antes de autorizar.`
        });
      }

      const nowIso = new Date().toISOString();
      const authId = `mga-${crypto.randomUUID()}`;
      const contractObj = body.contract && typeof body.contract === 'object' ? body.contract : {};
      const contractSignature = String(body.contractSignature || '').trim().slice(0, 300);
      if (!contractSignature) {
        return res.status(400).json({ error: 'Assinatura de contrato da estratégia em falta.' });
      }

      if (status === 'authorized') {
        // Supersede any older active authorizations for the same (martingaleId, strategyId)
        db.prepare(`
          UPDATE martingale_authorizations
          SET status = 'invalidated',
              invalidation_reason = 'Substituída por nova autorização atualizada.',
              updated_at = ?
          WHERE owner_key = ? AND martingale_id = ? AND strategy_id = ? AND status = 'authorized'
        `).run(nowIso, ownerKey, martingaleId, strategyId);
      }

      const scaleFactor = Number(body.scaleFactor || (strategyBaseStake / referenceStake));
      db.prepare(`
        INSERT INTO martingale_authorizations (
          id, owner_key, martingale_id, martingale_version, strategy_id, strategy_name, strategy_version,
          contract_signature, contract_json, strategy_base_stake, reference_stake, scale_factor,
          adapted_steps_json, consulted_levels, consultation_session_id, status, invalidation_reason, authorized_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        authId,
        ownerKey,
        martingaleId,
        Number(mgRow.version),
        strategyId,
        String(body.strategyName || '').trim().slice(0, 140),
        Math.max(1, Math.round(Number(body.strategyVersion || 1))),
        contractSignature,
        JSON.stringify(contractObj),
        Math.round(strategyBaseStake * 100) / 100,
        Math.round(referenceStake * 100) / 100,
        Math.round(scaleFactor * 1000000) / 1000000,
        JSON.stringify(adaptedSteps),
        Math.max(0, Math.round(Number(body.consultedLevels || adaptedSteps.length))),
        body.consultationSessionId ? String(body.consultationSessionId).slice(0, 120) : null,
        status,
        status === 'rejected' ? String(body.reason || 'Recusado pelo utilizador na consulta.').slice(0, 300) : null,
        nowIso,
        nowIso
      );

      const created = db.prepare('SELECT * FROM martingale_authorizations WHERE id = ?').get(authId);
      return res.json({ ok: true, item: mapAuthorizationRow(created) });
    } catch (err: any) {
      return res.status(500).json({ error: 'Falha ao registar autorização do Martingale.' });
    }
  });

  router.post('/custom-martingales/authorizations/invalidate', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const body = req.body || {};
      const nowIso = new Date().toISOString();
      const reason = String(body.reason || 'Alteração de estratégia ou revogação manual.').trim().slice(0, 300);
      let changes = 0;

      if (body.id) {
        const r = db.prepare(`
          UPDATE martingale_authorizations SET status = 'invalidated', invalidation_reason = ?, updated_at = ?
          WHERE id = ? AND owner_key = ? AND status = 'authorized'
        `).run(reason, nowIso, String(body.id), ownerKey);
        changes = Number(r.changes || 0);
      } else if (body.strategyId) {
        const keepSig = body.contractSignature ? String(body.contractSignature) : null;
        if (keepSig) {
          const r = db.prepare(`
            UPDATE martingale_authorizations SET status = 'invalidated', invalidation_reason = ?, updated_at = ?
            WHERE owner_key = ? AND strategy_id = ? AND status = 'authorized' AND contract_signature != ?
          `).run(reason, nowIso, ownerKey, String(body.strategyId), keepSig);
          changes = Number(r.changes || 0);
        } else {
          const r = db.prepare(`
            UPDATE martingale_authorizations SET status = 'invalidated', invalidation_reason = ?, updated_at = ?
            WHERE owner_key = ? AND strategy_id = ? AND status = 'authorized'
          `).run(reason, nowIso, ownerKey, String(body.strategyId));
          changes = Number(r.changes || 0);
        }
      }
      return res.json({ ok: true, invalidated: changes });
    } catch {
      return res.status(500).json({ error: 'Falha ao invalidar autorizações.' });
    }
  });

  router.get('/custom-martingales/consultations', requireAuth, (req: Request, res: Response) => {
    const ownerKey = getOwnerKey(req.auth!);
    const rows = db.prepare(`
      SELECT * FROM martingale_consultations WHERE owner_key = ? ORDER BY created_at DESC, level_index ASC LIMIT 300
    `).all(ownerKey) as any[];
    return res.json({ ok: true, items: rows.map(mapConsultationRow) });
  });

  router.post('/custom-martingales/consultations', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const body = req.body || {};
      const entries = Array.isArray(body.entries) ? body.entries : [body];
      const sessionId = String(body.sessionId || `cs-${crypto.randomUUID()}`).trim().slice(0, 120);
      const nowIso = new Date().toISOString();
      const inserted: any[] = [];

      const stmt = db.prepare(`
        INSERT INTO martingale_consultations (
          id, session_id, owner_key, martingale_id, martingale_name, martingale_version,
          strategy_id, strategy_name, strategy_version, level_index, contract_json,
          original_stake, adapted_stake, payout, net_profit, accumulated_loss, exposure,
          possible_result, proposal_id, date_expiry, raw_summary_json, status, error_message, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const item of entries.slice(0, 30)) {
        if (!item || typeof item !== 'object') continue;
        const cid = `mc-${crypto.randomUUID()}`;
        stmt.run(
          cid,
          sessionId,
          ownerKey,
          String(item.martingaleId || 'individual').slice(0, 100),
          String(item.martingaleName || '').slice(0, 120),
          Math.max(1, Math.round(Number(item.martingaleVersion || 1))),
          item.strategyId ? String(item.strategyId).slice(0, 120) : null,
          String(item.strategyName || '').slice(0, 140),
          Math.max(1, Math.round(Number(item.strategyVersion || 1))),
          Math.max(0, Math.round(Number(item.levelIndex ?? 1))),
          JSON.stringify(item.contract && typeof item.contract === 'object' ? item.contract : {}),
          Number(item.originalStake || 0),
          Number(item.adaptedStake || 0),
          item.payout !== undefined && item.payout !== null ? Number(item.payout) : null,
          item.netProfit !== undefined && item.netProfit !== null ? Number(item.netProfit) : null,
          item.accumulatedLoss !== undefined && item.accumulatedLoss !== null ? Number(item.accumulatedLoss) : null,
          item.exposure !== undefined && item.exposure !== null ? Number(item.exposure) : null,
          item.possibleResult !== undefined && item.possibleResult !== null ? Number(item.possibleResult) : null,
          item.proposalId ? String(item.proposalId).slice(0, 140) : null,
          item.dateExpiry !== undefined && item.dateExpiry !== null ? Math.round(Number(item.dateExpiry)) : null,
          JSON.stringify(item.rawSummary && typeof item.rawSummary === 'object' ? item.rawSummary : {}),
          String(item.status || 'ok').slice(0, 32),
          item.errorMessage ? String(item.errorMessage).slice(0, 300) : null,
          nowIso
        );
        inserted.push(cid);
      }

      // Manter últimas 400 linhas por utilizador
      db.prepare(`
        DELETE FROM martingale_consultations
        WHERE owner_key = ?
          AND id NOT IN (SELECT id FROM martingale_consultations WHERE owner_key = ? ORDER BY created_at DESC, level_index ASC LIMIT 400)
      `).run(ownerKey, ownerKey);

      return res.json({ ok: true, sessionId, insertedCount: inserted.length });
    } catch {
      return res.status(500).json({ error: 'Falha ao registar histórico de consultas.' });
    }
  });

  router.get('/custom-martingales/recovery-sessions', requireAuth, (req: Request, res: Response) => {
    const ownerKey = getOwnerKey(req.auth!);
    const rows = db.prepare('SELECT * FROM martingale_recovery_sessions WHERE owner_key = ? ORDER BY updated_at DESC LIMIT 50').all(ownerKey) as any[];
    return res.json({
      ok: true,
      items: rows.map(r => ({
        id: r.id,
        screen: r.screen,
        strategyId: r.strategy_id,
        martingaleId: r.martingale_id,
        martingaleVersion: r.martingale_version,
        authorizationId: r.authorization_id,
        state: parseJsonSafe(r.state_json, {}),
        status: r.status,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      }))
    });
  });

  router.put('/custom-martingales/recovery-sessions', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const body = req.body || {};
      const screen = String(body.screen || 'dashboard').trim().slice(0, 40);
      const strategyId = String(body.strategyId || 'default').trim().slice(0, 120);
      const id = `${ownerKey}::${screen}::${strategyId}`;
      const nowIso = new Date().toISOString();
      const existing = db.prepare('SELECT created_at FROM martingale_recovery_sessions WHERE id = ?').get(id) as any;

      db.prepare(`
        INSERT OR REPLACE INTO martingale_recovery_sessions (
          id, owner_key, screen, strategy_id, martingale_id, martingale_version,
          authorization_id, state_json, status, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        ownerKey,
        screen,
        strategyId,
        body.martingaleId ? String(body.martingaleId).slice(0, 120) : null,
        body.martingaleVersion ? Math.round(Number(body.martingaleVersion)) : null,
        body.authorizationId ? String(body.authorizationId).slice(0, 120) : null,
        JSON.stringify(body.state && typeof body.state === 'object' ? body.state : {}),
        String(body.status || 'active').slice(0, 30),
        existing?.created_at || nowIso,
        nowIso
      );
      return res.json({ ok: true, id, updatedAt: nowIso });
    } catch {
      return res.status(500).json({ error: 'Falha ao guardar estado de recuperação.' });
    }
  });

  router.delete('/custom-martingales/recovery-sessions/:strategyId', requireAuth, (req: Request, res: Response) => {
    const ownerKey = getOwnerKey(req.auth!);
    const strategyId = String(req.params.strategyId || '').trim();
    const screen = String(req.query?.screen || 'dashboard').trim();
    const id = `${ownerKey}::${screen}::${strategyId}`;
    db.prepare('DELETE FROM martingale_recovery_sessions WHERE id = ? AND owner_key = ?').run(id, ownerKey);
    return res.json({ ok: true });
  });

  router.put('/custom-martingales/:id', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const id = String(req.params.id || '').trim();
      const existing = db.prepare('SELECT * FROM custom_martingales WHERE id = ? AND owner_key = ? AND deleted_at IS NULL').get(id, ownerKey) as any;
      if (!existing) {
        return res.status(404).json({ error: 'Martingale Personalizado não encontrado.' });
      }

      const body = req.body || {};
      const name = String(body.name ?? existing.name).trim().slice(0, 120);
      if (name.length < 2) {
        return res.status(400).json({ error: 'Informe um nome válido para o Martingale Personalizado.' });
      }
      const referenceStake = Number(body.referenceStake ?? existing.reference_stake);
      if (!Number.isFinite(referenceStake) || referenceStake < 0.35 || referenceStake > 100000) {
        return res.status(400).json({ error: 'Stake de referência inválida (mínimo Deriv: $0.35).' });
      }
      const stepsCheck = validateCustomStepsInput(body.levelsCount ?? existing.levels_count, body.steps ?? parseJsonSafe(existing.steps_json, []));
      if (!stepsCheck.ok) {
        return res.status(400).json({ error: stepsCheck.error });
      }
      const contractFamily = String(body.contractFamily ?? existing.contract_family ?? 'DIGITS').trim().slice(0, 40) || 'DIGITS';
      const calcMethod = ['proportional', 'exact_steps', 'fixed_adapted'].includes(String(body.calcMethod ?? existing.calc_method))
        ? String(body.calcMethod ?? existing.calc_method)
        : 'proportional';
      const onMaxLevel = ['cap', 'reset', 'stop'].includes(String(body.onMaxLevel ?? existing.on_max_level))
        ? String(body.onMaxLevel ?? existing.on_max_level)
        : 'cap';
      const description = String(body.description ?? existing.description ?? '').trim().slice(0, 400);

      const nowIso = new Date().toISOString();
      const nextVersion = Number(existing.version || 1) + 1;
      const history = parseJsonSafe<any[]>(existing.version_history_json, []);
      history.unshift({
        version: nextVersion,
        updatedAt: nowIso,
        name,
        referenceStake: Math.round(referenceStake * 100) / 100,
        levelsCount: stepsCheck.levelsCount,
        steps: stepsCheck.steps,
        note: 'Edição do utilizador'
      });

      db.prepare(`
        UPDATE custom_martingales
        SET name = ?, contract_family = ?, reference_stake = ?, levels_count = ?, steps_json = ?,
            calc_method = ?, on_max_level = ?, description = ?, version = ?, version_history_json = ?, updated_at = ?
        WHERE id = ? AND owner_key = ?
      `).run(
        name,
        contractFamily,
        Math.round(referenceStake * 100) / 100,
        stepsCheck.levelsCount,
        JSON.stringify(stepsCheck.steps),
        calcMethod,
        onMaxLevel,
        description,
        nextVersion,
        JSON.stringify(history.slice(0, 30)),
        nowIso,
        id,
        ownerKey
      );

      // Invalidar automaticamente todas as autorizações da versão anterior
      const invRes = db.prepare(`
        UPDATE martingale_authorizations
        SET status = 'invalidated',
            invalidation_reason = ?,
            updated_at = ?
        WHERE owner_key = ? AND martingale_id = ? AND status = 'authorized'
      `).run(
        `Martingale "${name}" editado para v${nextVersion}. Nova consulta e autorização obrigatórias.`,
        nowIso,
        ownerKey,
        id
      );

      const updated = db.prepare('SELECT * FROM custom_martingales WHERE id = ?').get(id);
      return res.json({
        ok: true,
        item: mapCustomMartingaleRow(updated),
        invalidatedAuthorizations: Number(invRes.changes || 0)
      });
    } catch (err: any) {
      return res.status(500).json({ error: 'Falha ao atualizar Martingale Personalizado.' });
    }
  });

  router.post('/custom-martingales/:id/duplicate', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const id = String(req.params.id || '').trim();
      const existing = db.prepare('SELECT * FROM custom_martingales WHERE id = ? AND owner_key = ? AND deleted_at IS NULL').get(id, ownerKey) as any;
      if (!existing) {
        return res.status(404).json({ error: 'Martingale Personalizado não encontrado.' });
      }
      const nowIso = new Date().toISOString();
      const copyId = `cmg-${crypto.randomUUID()}`;
      const copyName = String(req.body?.name || `${existing.name} (Cópia)`).trim().slice(0, 120);
      const steps = parseJsonSafe<number[]>(existing.steps_json, []);
      const history = [{
        version: 1,
        updatedAt: nowIso,
        name: copyName,
        referenceStake: Number(existing.reference_stake),
        levelsCount: Number(existing.levels_count),
        steps,
        note: `Duplicado de "${existing.name}" (v${existing.version})`
      }];

      db.prepare(`
        INSERT INTO custom_martingales (
          id, owner_key, name, contract_family, reference_stake, levels_count, steps_json,
          calc_method, on_max_level, description, version, version_history_json, deleted_at, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, ?)
      `).run(
        copyId,
        ownerKey,
        copyName,
        existing.contract_family,
        existing.reference_stake,
        existing.levels_count,
        existing.steps_json,
        existing.calc_method,
        existing.on_max_level,
        existing.description,
        JSON.stringify(history),
        nowIso,
        nowIso
      );

      const created = db.prepare('SELECT * FROM custom_martingales WHERE id = ?').get(copyId);
      return res.json({ ok: true, item: mapCustomMartingaleRow(created) });
    } catch {
      return res.status(500).json({ error: 'Falha ao duplicar Martingale Personalizado.' });
    }
  });

  router.delete('/custom-martingales/:id', requireAuth, (req: Request, res: Response) => {
    try {
      const ownerKey = getOwnerKey(req.auth!);
      const id = String(req.params.id || '').trim();
      const nowIso = new Date().toISOString();
      const delRes = db.prepare(`
        UPDATE custom_martingales SET deleted_at = ?, updated_at = ? WHERE id = ? AND owner_key = ? AND deleted_at IS NULL
      `).run(nowIso, nowIso, id, ownerKey);
      if (!delRes.changes) {
        return res.status(404).json({ error: 'Martingale Personalizado não encontrado.' });
      }
      db.prepare(`
        UPDATE martingale_authorizations
        SET status = 'invalidated', invalidation_reason = 'Martingale eliminado pelo utilizador.', updated_at = ?
        WHERE owner_key = ? AND martingale_id = ? AND status = 'authorized'
      `).run(nowIso, ownerKey, id);
      return res.json({ ok: true });
    } catch {
      return res.status(500).json({ error: 'Falha ao eliminar Martingale Personalizado.' });
    }
  });

  // Persistência permanente do Admin (workspace + credenciais Deriv encriptadas)
  router.get('/admin/workspace', requireAdmin, (_req: Request, res: Response) => {
    const row = db.prepare('SELECT payload_json, updated_at FROM owner_workspaces WHERE owner_key = ?').get('admin') as any;
    const payload = row ? parseJsonSafe(row.payload_json, null) : null;
    return res.json({ ok: true, workspace: payload, updatedAt: row?.updated_at || null });
  });

  router.put('/admin/workspace', requireAdmin, (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const nowIso = new Date().toISOString();
      const sanitized = {
        ...body,
        strategies: Array.isArray(body.strategies) ? body.strategies.map((s: any) => sanitizeStrategyNoInternalMartingaleServer(s)) : [],
        trash: Array.isArray(body.trash) ? body.trash.slice(0, 100).map((s: any) => sanitizeStrategyNoInternalMartingaleServer(s)) : [],
        runtimeRisk: sanitizeRuntimeRiskNoStrategyServer(body.runtimeRisk || null)
      };
      const serialized = JSON.stringify(sanitized);
      if (serialized.length > 3_500_000) {
        return res.status(413).json({ error: 'Workspace administrativo excede o tamanho máximo suportado.' });
      }
      db.prepare(`
        INSERT OR REPLACE INTO owner_workspaces (owner_key, payload_json, updated_at)
        VALUES ('admin', ?, ?)
      `).run(serialized, nowIso);
      return res.json({ ok: true, updatedAt: nowIso });
    } catch {
      return res.status(500).json({ error: 'Falha ao guardar workspace administrativo.' });
    }
  });

  router.get('/admin/deriv-credentials', requireAdmin, (_req: Request, res: Response) => {
    const row = db.prepare('SELECT encrypted_pat, account_type, account_id, connected, updated_at FROM owner_deriv_credentials WHERE owner_key = ?').get('admin') as any;
    if (!row) return res.json({ ok: true, hasCredentials: false, pat: null });
    const pat = decryptSensitiveToken(row.encrypted_pat);
    if (!pat) return res.json({ ok: true, hasCredentials: false, pat: null });
    return res.json({
      ok: true,
      hasCredentials: true,
      pat,
      accountType: row.account_type,
      accountId: row.account_id,
      connected: Boolean(row.connected),
      updatedAt: row.updated_at
    });
  });

  router.put('/admin/deriv-credentials', requireAdmin, (req: Request, res: Response) => {
    const pat = String(req.body?.pat || '').trim();
    const accountType = req.body?.accountType === 'real' ? 'real' : 'demo';
    const accountId = req.body?.accountId ? String(req.body.accountId).trim().slice(0, 64) : null;
    const connected = req.body?.connected !== false;
    if (!pat || pat.length < 6) {
      return res.status(400).json({ error: 'Token PAT inválido.' });
    }
    const nowIso = new Date().toISOString();
    const encrypted = encryptSensitiveToken(pat);
    db.prepare(`
      INSERT OR REPLACE INTO owner_deriv_credentials (owner_key, encrypted_pat, account_type, account_id, connected, updated_at)
      VALUES ('admin', ?, ?, ?, ?, ?)
    `).run(encrypted, accountType, accountId, connected ? 1 : 0, nowIso);
    return res.json({ ok: true, connected, accountType, accountId });
  });

  router.delete('/admin/deriv-credentials', requireAdmin, (_req: Request, res: Response) => {
    db.prepare('DELETE FROM owner_deriv_credentials WHERE owner_key = ?').run('admin');
    return res.json({ ok: true });
  });

  return router;
}
