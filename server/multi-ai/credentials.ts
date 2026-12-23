import { db, encryptSensitiveToken, decryptSensitiveToken } from '../db.ts';
import type { ProviderId } from './types.ts';

function readEnvKey(provider: ProviderId): string {
  switch (provider) {
    case 'gemini':
      return String(process.env.GEMINI_API_KEY || '').trim();
    case 'groq':
      return String(process.env.GROQ_API_KEY || '').trim();
    case 'openrouter':
      return String(process.env.OPENROUTER_API_KEY || '').trim();
    case 'huggingface':
      return String(process.env.HUGGINGFACE_API_KEY || process.env.HF_API_KEY || '').trim();
    default:
      return '';
  }
}

export function maskKeyHint(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= 10) return '••••';
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

export function sanitizeSecretFromText(text: string): string {
  return String(text || '')
    .replace(/gsk_[a-zA-Z0-9_\-]{12,}/g, '[REDACTED_GROQ_KEY]')
    .replace(/sk-or-v1-[a-zA-Z0-9_\-]{12,}/g, '[REDACTED_OPENROUTER_KEY]')
    .replace(/hf_[a-zA-Z0-9_\-]{12,}/g, '[REDACTED_HF_KEY]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/pat_[a-zA-Z0-9_\-]{12,}/g, '[REDACTED_PAT]')
    .replace(/Bearer\s+[a-zA-Z0-9_\-\.]{16,}/gi, 'Bearer [REDACTED]');
}

export function getProviderApiKey(provider: ProviderId): string {
  // Priority 1: environment variable (server-side only)
  const envVal = readEnvKey(provider);
  if (envVal) return envVal;

  // Priority 2: encrypted SQLite vault (AES-256-GCM)
  try {
    const row = db
      .prepare('SELECT encrypted_key FROM multi_ai_provider_keys WHERE provider_id = ?')
      .get(provider) as { encrypted_key?: string } | undefined;
    if (row?.encrypted_key) {
      const decrypted = decryptSensitiveToken(row.encrypted_key);
      if (decrypted && decrypted.trim()) return decrypted.trim();
    }
  } catch (err) {
    console.warn(`[Multi-AI Credentials] Erro ao ler cofre para ${provider}`);
  }
  return '';
}

export function getProviderKeyStatus(provider: ProviderId): {
  configured: boolean;
  source: 'env' | 'vault' | 'none';
  hint: string | null;
} {
  const envVal = readEnvKey(provider);
  if (envVal) {
    return { configured: true, source: 'env', hint: maskKeyHint(envVal) };
  }
  try {
    const row = db
      .prepare('SELECT encrypted_key, key_hint FROM multi_ai_provider_keys WHERE provider_id = ?')
      .get(provider) as { encrypted_key?: string; key_hint?: string } | undefined;
    if (row?.encrypted_key) {
      const dec = decryptSensitiveToken(row.encrypted_key);
      if (dec && dec.trim()) {
        return { configured: true, source: 'vault', hint: row.key_hint || maskKeyHint(dec) };
      }
    }
  } catch {}
  return { configured: false, source: 'none', hint: null };
}

export function saveProviderApiKey(provider: ProviderId, rawKey: string, updatedBy = 'admin'): void {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) {
    db.prepare('DELETE FROM multi_ai_provider_keys WHERE provider_id = ?').run(provider);
    return;
  }
  const encrypted = encryptSensitiveToken(trimmed);
  const hint = maskKeyHint(trimmed);
  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT INTO multi_ai_provider_keys (provider_id, encrypted_key, key_hint, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(provider_id) DO UPDATE SET
      encrypted_key = excluded.encrypted_key,
      key_hint = excluded.key_hint,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(provider, encrypted, hint, updatedBy, nowIso);
}
