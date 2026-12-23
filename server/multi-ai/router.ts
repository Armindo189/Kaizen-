import crypto from 'crypto';
import { db } from '../db.ts';
import { geminiAdapter, groqAdapter, huggingfaceAdapter, openrouterAdapter } from './adapters.ts';
import { findDiscoveredModel, recordModelBenchmark } from './catalog.ts';
import { sanitizeSecretFromText } from './credentials.ts';
import { getRelevantKnowledge } from './knowledge.ts';
import {
  ALL_SERVICES,
  serviceToCategory,
  type CostTier,
  type ModelRef,
  type MultiAiPreferences,
  type ProviderId,
  type RouterSttRequest,
  type RouterSttResponse,
  type RouterTextRequest,
  type RouterTextResponse,
  type RouterTtsRequest,
  type RouterTtsResponse,
  type ServiceId
} from './types.ts';

export function buildDefaultPreferences(): MultiAiPreferences {
  return {
    services: {
      conversation: {
        primary: { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
        secondary: { provider: 'groq', model: 'qwen/qwen3.8-27b' },
        fallback: { provider: 'openrouter', model: 'z-ai/glm-5.3:free' },
        enableFallback: true
      },
      strategy_generation: {
        primary: { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
        secondary: { provider: 'groq', model: 'openai/gpt-oss-120b' },
        fallback: { provider: 'openrouter', model: 'z-ai/glm-5.3:free' },
        enableFallback: true
      },
      coding: {
        primary: { provider: 'groq', model: 'openai/gpt-oss-120b' },
        secondary: { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
        fallback: { provider: 'openrouter', model: 'z-ai/glm-5.3:free' },
        enableFallback: true
      },
      analysis: {
        primary: { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
        secondary: { provider: 'groq', model: 'openai/gpt-oss-120b' },
        fallback: { provider: 'openrouter', model: 'z-ai/glm-5.3:free' },
        enableFallback: true
      },
      interpretation: {
        primary: { provider: 'groq', model: 'qwen/qwen3.8-27b' },
        secondary: { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
        fallback: { provider: 'openrouter', model: 'z-ai/glm-5.3:free' },
        enableFallback: true
      },
      stt: {
        primary: { provider: 'groq', model: 'whisper-large-v3-turbo' },
        secondary: { provider: 'gemini', model: 'gemini-3.5-transcribe' },
        fallback: null,
        enableFallback: true
      },
      tts: {
        primary: { provider: 'gemini', model: 'gemini-3.8-flash-lite-tts' },
        secondary: { provider: 'gemini', model: 'gemini-3.8-flash-tts' },
        fallback: null,
        enableFallback: false
      },
      image_generation: {
        primary: { provider: 'openrouter', model: 'google/gemini-nano-banana-3' },
        secondary: { provider: 'huggingface', model: 'black-forest-labs/FLUX.1-schnell' },
        fallback: { provider: 'gemini', model: 'gemini-3.1-flash-lite-image' },
        enableFallback: true
      },
      image_edit: {
        primary: { provider: 'gemini', model: 'gemini-3.1-flash-lite-image' },
        secondary: { provider: 'openrouter', model: 'google/gemini-nano-banana-3' },
        fallback: null,
        enableFallback: true
      }
    },
    voice: {
      ttsMode: 'text_only',
      ttsVoice: 'Kore',
      ttsLanguage: 'pt-BR',
      ttsSpeed: 1.0,
      ttsVolume: 0.9,
      sttLanguage: 'pt-AO',
      autoSpeakShortReplies: false
    },
    budget: {
      monthlyBudgetUsd: null,
      warnAtPercent: 80,
      disabledProviders: [],
      blockPaidModels: false
    },
    autoRefreshHours: 6,
    updatedAt: new Date().toISOString()
  };
}

export function getUserMultiAiPreferences(ownerKey: string): MultiAiPreferences {
  const defaults = buildDefaultPreferences();
  try {
    const row = db
      .prepare('SELECT preferences_json FROM multi_ai_user_preferences WHERE owner_key = ?')
      .get(ownerKey) as { preferences_json?: string } | undefined;
    if (row?.preferences_json) {
      const saved = JSON.parse(row.preferences_json);
      return {
        services: {
          ...defaults.services,
          ...(saved.services || {})
        },
        voice: {
          ...defaults.voice,
          ...(saved.voice || {})
        },
        budget: {
          ...defaults.budget,
          ...(saved.budget || {})
        },
        autoRefreshHours: Number(saved.autoRefreshHours || defaults.autoRefreshHours),
        updatedAt: saved.updatedAt || defaults.updatedAt
      };
    }
  } catch {}
  return defaults;
}

export function validateServiceSelectionCompatibility(service: ServiceId, ref: ModelRef | null | undefined): { ok: boolean; error?: string } {
  if (!ref) return { ok: true };
  const validProviders: ProviderId[] = ['groq', 'openrouter', 'gemini', 'huggingface'];
  if (!validProviders.includes(ref.provider) || !ref.model) {
    return { ok: false, error: `Modelo inválido para ${service}.` };
  }
  const cat = serviceToCategory(service);
  const found = findDiscoveredModel(ref.provider, ref.model);
  if (found && !found.categories.includes(cat)) {
    return {
      ok: false,
      error: `O modelo "${found.name}" (${ref.provider}) não é compatível com a categoria "${cat}". Nunca misture modelos de voz/transcrição com texto.`
    };
  }
  return { ok: true };
}

export function saveUserMultiAiPreferences(ownerKey: string, partial: Partial<MultiAiPreferences>): { ok: boolean; preferences?: MultiAiPreferences; error?: string } {
  const current = getUserMultiAiPreferences(ownerKey);
  const next: MultiAiPreferences = {
    services: { ...current.services },
    voice: { ...current.voice, ...(partial.voice || {}) },
    budget: { ...current.budget, ...(partial.budget || {}) },
    autoRefreshHours: Number(partial.autoRefreshHours ?? current.autoRefreshHours) || 6,
    updatedAt: new Date().toISOString()
  };

  if (partial.services && typeof partial.services === 'object') {
    for (const sid of ALL_SERVICES) {
      const incoming = partial.services[sid];
      if (!incoming) continue;
      for (const slot of ['primary', 'secondary', 'fallback'] as const) {
        const ref = incoming[slot];
        if (ref) {
          const check = validateServiceSelectionCompatibility(sid, ref);
          if (!check.ok) return { ok: false, error: check.error };
        }
      }
      next.services[sid] = {
        primary: incoming.primary || current.services[sid].primary,
        secondary: incoming.secondary !== undefined ? incoming.secondary : current.services[sid].secondary,
        fallback: incoming.fallback !== undefined ? incoming.fallback : current.services[sid].fallback,
        enableFallback: typeof incoming.enableFallback === 'boolean' ? incoming.enableFallback : current.services[sid].enableFallback
      };
    }
  }

  // Sanitize numeric voice values
  next.voice.ttsSpeed = Math.max(0.7, Math.min(1.5, Number(next.voice.ttsSpeed) || 1.0));
  next.voice.ttsVolume = Math.max(0, Math.min(1, Number(next.voice.ttsVolume) || 0.9));
  next.budget.warnAtPercent = Math.max(10, Math.min(100, Number(next.budget.warnAtPercent) || 80));
  if (!Array.isArray(next.budget.disabledProviders)) next.budget.disabledProviders = [];

  db.prepare(`
    INSERT INTO multi_ai_user_preferences (owner_key, preferences_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(owner_key) DO UPDATE SET
      preferences_json = excluded.preferences_json,
      updated_at = excluded.updated_at
  `).run(ownerKey, JSON.stringify(next), next.updatedAt);

  return { ok: true, preferences: next };
}

function logUsage(params: {
  ownerKey: string;
  serviceId: ServiceId;
  providerId: ProviderId;
  modelId: string;
  inputTokens?: number;
  outputTokens?: number;
  audioSeconds?: number;
  latencyMs?: number;
  costTier?: CostTier;
  status: 'ok' | 'error';
  errorCode?: string | null;
  errorMessage?: string | null;
  switchedFrom?: ModelRef | null;
}) {
  try {
    db.prepare(`
      INSERT INTO multi_ai_usage_logs (
        id, owner_key, service_id, provider_id, model_id,
        input_tokens, output_tokens, audio_seconds, latency_ms,
        cost_tier, status, error_code, error_message, switched_from, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      params.ownerKey,
      params.serviceId,
      params.providerId,
      params.modelId,
      Math.round(params.inputTokens || 0),
      Math.round(params.outputTokens || 0),
      Number(params.audioSeconds || 0),
      Math.round(params.latencyMs || 0),
      params.costTier || 'unknown',
      params.status,
      params.errorCode || null,
      params.errorMessage ? sanitizeSecretFromText(params.errorMessage).slice(0, 260) : null,
      params.switchedFrom ? `${params.switchedFrom.provider}/${params.switchedFrom.model}` : null,
      new Date().toISOString()
    );
  } catch {}
}

function resolveCandidateChain(prefs: MultiAiPreferences, service: ServiceId, overrideModel?: ModelRef, allowFallback = true): ModelRef[] {
  const sel = prefs.services[service];
  const raw: Array<ModelRef | null | undefined> = overrideModel
    ? [overrideModel]
    : [sel?.primary, ...(sel?.enableFallback && allowFallback ? [sel?.secondary, sel?.fallback] : [])];

  const seen = new Set<string>();
  const out: ModelRef[] = [];
  for (const ref of raw) {
    if (!ref || !ref.provider || !ref.model) continue;
    if (prefs.budget.disabledProviders.includes(ref.provider)) continue;
    const found = findDiscoveredModel(ref.provider, ref.model);
    if (prefs.budget.blockPaidModels && found?.costTier === 'paid') continue;
    const key = `${ref.provider}::${ref.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

function callTextAdapter(ref: ModelRef, params: Parameters<typeof groqAdapter.chat>[0]) {
  switch (ref.provider) {
    case 'groq':
      return groqAdapter.chat({ ...params, model: ref.model });
    case 'openrouter':
      return openrouterAdapter.chat({ ...params, model: ref.model });
    case 'huggingface':
      return huggingfaceAdapter.chat({ ...params, model: ref.model });
    case 'gemini':
    default:
      return geminiAdapter.chat({ ...params, model: ref.model });
  }
}

export async function routeTextRequest(
  req: RouterTextRequest,
  onChunk?: (chunk: string, ref: ModelRef, switchedFrom: ModelRef | null) => void
): Promise<RouterTextResponse> {
  const prefs = getUserMultiAiPreferences(req.ownerKey);
  const candidates = resolveCandidateChain(prefs, req.service, req.overrideModel, req.allowFallback !== false);

  if (!candidates.length) {
    throw new Error('Nenhum modelo compatível ativo para este serviço (verifique fornecedores desativados ou restrição de modelos pagos).');
  }

  // Enrich with centralized KAIZÉN technical knowledge respecting context limits
  const firstModelInfo = findDiscoveredModel(candidates[0].provider, candidates[0].model);
  const maxKnowledgeChars = firstModelInfo?.contextWindow && firstModelInfo.contextWindow < 8000 ? 2200 : 6200;
  const knowledge = getRelevantKnowledge(req.service, req.prompt, maxKnowledgeChars);
  const systemInstruction = req.systemInstruction
    ? `${knowledge}\n\nINSTRUÇÃO ESPECÍFICA DO SERVIÇO:\n${req.systemInstruction}`
    : knowledge;

  let lastErr: any = null;
  const primaryRef = candidates[0];
  let firstErrorMsg: string | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const ref = candidates[i];
    const switchedFrom = i > 0 ? primaryRef : null;
    const info = findDiscoveredModel(ref.provider, ref.model);
    let emittedAny = false;

    try {
      const result = await callTextAdapter(ref, {
        model: ref.model,
        systemInstruction,
        prompt: req.prompt,
        history: req.history,
        jsonMode: req.jsonMode,
        jsonSchema: req.jsonSchema,
        maxTokens: req.maxTokens,
        signal: req.signal,
        onChunk: onChunk
          ? (chunk) => {
              emittedAny = true;
              onChunk(chunk, ref, switchedFrom);
            }
          : undefined
      });

      logUsage({
        ownerKey: req.ownerKey,
        serviceId: req.service,
        providerId: ref.provider,
        modelId: ref.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        latencyMs: result.latencyMs,
        costTier: info?.costTier || 'unknown',
        status: 'ok',
        switchedFrom
      });
      recordModelBenchmark({
        provider: ref.provider,
        model: ref.model,
        category: serviceToCategory(req.service),
        speedMs: result.latencyMs,
        ok: true
      });

      return {
        text: result.text,
        provider: ref.provider,
        model: ref.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        latencyMs: result.latencyMs,
        costTier: info?.costTier || 'unknown',
        switchedFrom,
        switchReason: switchedFrom ? firstErrorMsg : null
      };
    } catch (err: any) {
      lastErr = err;
      const errMsg = sanitizeSecretFromText(err?.message || String(err));
      if (!firstErrorMsg) firstErrorMsg = errMsg;

      logUsage({
        ownerKey: req.ownerKey,
        serviceId: req.service,
        providerId: ref.provider,
        modelId: ref.model,
        costTier: info?.costTier || 'unknown',
        status: 'error',
        errorCode: err?.code || 'ERR',
        errorMessage: errMsg
      });

      // Never silently switch mid-stream after emitting chunks, nor on client abort
      if (emittedAny || err?.code === 'CLIENT_ABORTED' || err?.name === 'AbortError' || req.signal?.aborted) {
        throw err;
      }
      console.warn(`[Kaizén Router] Falha em ${ref.provider}/${ref.model} (${req.service}): ${errMsg.slice(0, 140)}`);
    }
  }

  throw lastErr || new Error('Todos os modelos configurados falharam.');
}

export async function routeSttRequest(req: RouterSttRequest): Promise<RouterSttResponse> {
  const prefs = getUserMultiAiPreferences(req.ownerKey);
  const candidates = resolveCandidateChain(prefs, 'stt', req.overrideModel, true);
  if (!candidates.length) {
    throw new Error('Nenhum modelo Speech-to-Text (STT) ativo configurado.');
  }

  const primaryRef = candidates[0];
  let firstErrorMsg: string | null = null;
  let lastErr: any = null;

  for (let i = 0; i < candidates.length; i++) {
    const ref = candidates[i];
    const switchedFrom = i > 0 ? primaryRef : null;
    try {
      const res = ref.provider === 'groq'
        ? await groqAdapter.transcribe({
            model: ref.model,
            audioBase64: req.audioBase64,
            mimeType: req.mimeType,
            language: req.language || prefs.voice.sttLanguage,
            promptHint: req.promptHint,
            signal: req.signal
          })
        : await geminiAdapter.transcribe({
            model: ref.model,
            audioBase64: req.audioBase64,
            mimeType: req.mimeType,
            language: req.language || prefs.voice.sttLanguage,
            promptHint: req.promptHint,
            signal: req.signal
          });

      logUsage({
        ownerKey: req.ownerKey,
        serviceId: 'stt',
        providerId: ref.provider,
        modelId: ref.model,
        audioSeconds: res.audioSeconds,
        latencyMs: res.latencyMs,
        costTier: 'freemium',
        status: 'ok',
        switchedFrom
      });
      recordModelBenchmark({
        provider: ref.provider,
        model: ref.model,
        category: 'stt',
        speedMs: res.latencyMs,
        ok: true
      });

      return {
        ...res,
        provider: ref.provider,
        model: ref.model,
        switchedFrom,
        switchReason: switchedFrom ? firstErrorMsg : null
      };
    } catch (err: any) {
      lastErr = err;
      const errMsg = sanitizeSecretFromText(err?.message || String(err));
      if (!firstErrorMsg) firstErrorMsg = errMsg;
      logUsage({
        ownerKey: req.ownerKey,
        serviceId: 'stt',
        providerId: ref.provider,
        modelId: ref.model,
        status: 'error',
        errorCode: err?.code || 'ERR',
        errorMessage: errMsg
      });
    }
  }

  throw lastErr || new Error('Falha em todos os modelos de transcrição (STT).');
}

export async function routeTtsRequest(req: RouterTtsRequest): Promise<RouterTtsResponse> {
  const prefs = getUserMultiAiPreferences(req.ownerKey);
  const candidates = resolveCandidateChain(prefs, 'tts', req.overrideModel, true);
  if (!candidates.length) {
    throw new Error('Nenhum modelo Text-to-Speech (TTS) ativo configurado.');
  }

  const primaryRef = candidates[0];
  let firstErrorMsg: string | null = null;
  let lastErr: any = null;

  for (let i = 0; i < candidates.length; i++) {
    const ref = candidates[i];
    const switchedFrom = i > 0 ? primaryRef : null;
    try {
      const res = ref.provider === 'groq'
        ? await groqAdapter.synthesize({
            model: ref.model,
            text: req.text,
            voice: req.voice || prefs.voice.ttsVoice,
            language: req.language || prefs.voice.ttsLanguage,
            speed: req.speed || prefs.voice.ttsSpeed,
            signal: req.signal
          })
        : await geminiAdapter.synthesize({
            model: ref.model,
            text: req.text,
            voice: req.voice || prefs.voice.ttsVoice,
            language: req.language || prefs.voice.ttsLanguage,
            speed: req.speed || prefs.voice.ttsSpeed,
            signal: req.signal
          });

      logUsage({
        ownerKey: req.ownerKey,
        serviceId: 'tts',
        providerId: ref.provider,
        modelId: ref.model,
        audioSeconds: Math.max(1, req.text.length / 15),
        latencyMs: res.latencyMs,
        costTier: 'freemium',
        status: 'ok',
        switchedFrom
      });
      recordModelBenchmark({
        provider: ref.provider,
        model: ref.model,
        category: 'tts',
        speedMs: res.latencyMs,
        ok: true
      });

      return {
        ...res,
        provider: ref.provider,
        model: ref.model,
        switchedFrom,
        switchReason: switchedFrom ? firstErrorMsg : null
      };
    } catch (err: any) {
      lastErr = err;
      const errMsg = sanitizeSecretFromText(err?.message || String(err));
      if (!firstErrorMsg) firstErrorMsg = errMsg;
      logUsage({
        ownerKey: req.ownerKey,
        serviceId: 'tts',
        providerId: ref.provider,
        modelId: ref.model,
        status: 'error',
        errorCode: err?.code || 'ERR',
        errorMessage: errMsg
      });
    }
  }

  throw lastErr || new Error('Falha em todos os modelos de síntese de voz (TTS).');
}

export function getMultiAiUsageSummary(ownerKey: string) {
  try {
    const totals = db.prepare(`
      SELECT
        COUNT(*) as total_requests,
        SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) as ok_requests,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_requests,
        SUM(input_tokens) as input_tokens,
        SUM(output_tokens) as output_tokens,
        SUM(audio_seconds) as audio_seconds,
        SUM(CASE WHEN switched_from IS NOT NULL THEN 1 ELSE 0 END) as fallback_switches
      FROM multi_ai_usage_logs
      WHERE owner_key = ?
    `).get(ownerKey) as any;

    const byProvider = db.prepare(`
      SELECT
        provider_id,
        COUNT(*) as requests,
        SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) as ok_requests,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_requests,
        SUM(input_tokens) as input_tokens,
        SUM(output_tokens) as output_tokens,
        SUM(audio_seconds) as audio_seconds,
        AVG(CASE WHEN status = 'ok' THEN latency_ms ELSE NULL END) as avg_latency_ms
      FROM multi_ai_usage_logs
      WHERE owner_key = ?
      GROUP BY provider_id
    `).all(ownerKey) as any[];

    const recentErrors = db.prepare(`
      SELECT service_id, provider_id, model_id, error_code, error_message, created_at
      FROM multi_ai_usage_logs
      WHERE owner_key = ? AND status = 'error'
      ORDER BY created_at DESC LIMIT 8
    `).all(ownerKey) as any[];

    return {
      totals: {
        totalRequests: Number(totals?.total_requests || 0),
        okRequests: Number(totals?.ok_requests || 0),
        errorRequests: Number(totals?.error_requests || 0),
        inputTokens: Number(totals?.input_tokens || 0),
        outputTokens: Number(totals?.output_tokens || 0),
        audioSeconds: Math.round(Number(totals?.audio_seconds || 0) * 10) / 10,
        fallbackSwitches: Number(totals?.fallback_switches || 0)
      },
      byProvider: byProvider.map(r => ({
        provider: r.provider_id,
        requests: Number(r.requests || 0),
        okRequests: Number(r.ok_requests || 0),
        errorRequests: Number(r.error_requests || 0),
        inputTokens: Number(r.input_tokens || 0),
        outputTokens: Number(r.output_tokens || 0),
        audioSeconds: Math.round(Number(r.audio_seconds || 0) * 10) / 10,
        avgLatencyMs: r.avg_latency_ms ? Math.round(Number(r.avg_latency_ms)) : null
      })),
      recentErrors
    };
  } catch {
    return {
      totals: { totalRequests: 0, okRequests: 0, errorRequests: 0, inputTokens: 0, outputTokens: 0, audioSeconds: 0, fallbackSwitches: 0 },
      byProvider: [],
      recentErrors: []
    };
  }
}
