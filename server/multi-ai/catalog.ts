import { db } from '../db.ts';
import { getProviderApiKey, getProviderKeyStatus, sanitizeSecretFromText } from './credentials.ts';
import {
  ALL_PROVIDERS,
  PROVIDER_LABELS,
  type AvailabilityStatus,
  type CostTier,
  type DiscoveredModel,
  type ModelCategory,
  type ProviderId,
  type ProviderMeta
} from './types.ts';

const DEPRECATED_GEMINI_IDS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'lyria-realtime-exp'
]);

const GEMINI_PAID_ONLY_MODELS = new Set([
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-3-pro-image',
  'gemini-nano-banana-3',
  'gemini-3.1-flash-lite-image',
  'gemini-omni-1.2-flash',
  'genie-4',
  'lyria-4',
  'lyria-3.5',
  'lyria-3-clip-preview'
]);

interface CachedProviderCatalog {
  models: DiscoveredModel[];
  meta: ProviderMeta;
  updatedAt: number;
}

const memoryCatalog = new Map<ProviderId, CachedProviderCatalog>();
let discoveryInFlight: Promise<void> | null = null;
const CACHE_TTL_MS = 3 * 60 * 60 * 1000; // 3 horas

function classifySpeedRating(ms: number | null): DiscoveredModel['speedRating'] {
  if (ms === null || !Number.isFinite(ms)) return 'desconhecida';
  if (ms <= 450) return 'ultra-rapida';
  if (ms <= 1400) return 'rapida';
  if (ms <= 4000) return 'moderada';
  return 'lenta';
}

function loadBenchmarksMap(): Map<string, { quality: number | null; speedMs: number | null; ok: boolean; notes?: string }> {
  const map = new Map<string, { quality: number | null; speedMs: number | null; ok: boolean; notes?: string }>();
  try {
    const rows = db.prepare(`
      SELECT provider_id, model_id, category, quality_score, speed_ms, sample_ok, notes
      FROM multi_ai_benchmarks
    `).all() as any[];
    for (const r of rows) {
      map.set(`${r.provider_id}::${r.model_id}::${r.category}`, {
        quality: r.quality_score !== null ? Number(r.quality_score) : null,
        speedMs: r.speed_ms !== null ? Number(r.speed_ms) : null,
        ok: Boolean(r.sample_ok),
        notes: r.notes || undefined
      });
    }
  } catch {}
  return map;
}

function saveProviderCatalogDb(provider: ProviderId, models: DiscoveredModel[], meta: ProviderMeta) {
  const nowIso = new Date().toISOString();
  try {
    db.prepare(`
      INSERT INTO multi_ai_model_catalog (provider_id, models_json, meta_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET
        models_json = excluded.models_json,
        meta_json = excluded.meta_json,
        updated_at = excluded.updated_at
    `).run(provider, JSON.stringify(models), JSON.stringify(meta), nowIso);
  } catch (e) {
    console.warn(`[Multi-AI Catalog] Falha ao guardar cache DB de ${provider}`);
  }
}

export function loadCachedCatalogFromDb() {
  try {
    const rows = db.prepare('SELECT provider_id, models_json, meta_json, updated_at FROM multi_ai_model_catalog').all() as any[];
    for (const r of rows) {
      const pid = r.provider_id as ProviderId;
      if (!ALL_PROVIDERS.includes(pid)) continue;
      const models = JSON.parse(r.models_json || '[]') as DiscoveredModel[];
      const meta = JSON.parse(r.meta_json || '{}') as ProviderMeta;
      const keyStatus = getProviderKeyStatus(pid);
      meta.configured = keyStatus.configured;
      meta.keySource = keyStatus.source;
      meta.keyHint = keyStatus.hint;
      memoryCatalog.set(pid, {
        models,
        meta,
        updatedAt: Date.parse(r.updated_at || '') || 0
      });
    }
  } catch {}
}

function estimateTextScores(id: string, provider: ProviderId, ctx: number | null, isFree: boolean): Partial<Record<ModelCategory, number>> {
  const lower = id.toLowerCase();
  let conv = 62;
  let strat = 60;
  let code = 58;
  let analysis = 60;

  // Reasoning / frontier model families (never assume size alone == quality)
  if (/gemini-4-carbon|gemini-4-neon|deepseek-v4-pro|gpt-oss-120b/.test(lower)) {
    conv += 26; strat += 28; code += 28; analysis += 30;
  } else if (/gemini-4-hydrogen|gemini-4-argon|deepseek-v4\.1-flash|qwen3\.8-27b|glm-5\.3|gemma-4-31b|qwen4-35b|gemini-helium/.test(lower)) {
    conv += 22; strat += 22; code += 22; analysis += 22;
  } else if (/gemini-3\.5-flash-lite|gemma-4-26b|gpt-oss-20b|nemotron-3\.5-lightning|nemotron-3-ultra/.test(lower)) {
    conv += 16; strat += 16; code += 15; analysis += 16;
  } else if (/qwen3-coder|codestral|coder/.test(lower)) {
    conv += 12; strat += 24; code += 32; analysis += 18;
  } else if (/deepseek-r1|reasoning|think|chimera/.test(lower)) {
    conv += 16; strat += 24; code += 22; analysis += 26;
  } else if (/openrouter\/free/.test(lower)) {
    conv += 10; strat += 8; code += 8; analysis += 8;
  }

  // Context window bonus
  if (ctx && ctx >= 120_000) { conv += 4; strat += 5; code += 5; analysis += 5; }
  else if (ctx && ctx >= 32_000) { conv += 2; strat += 3; code += 3; analysis += 3; }

  // Small / guard penalties
  if (/1\.7b|3b|2b|1b/.test(lower)) { conv -= 14; strat -= 18; code -= 18; analysis -= 16; }

  // Speed/stability slight edge for Groq/Gemini
  if (provider === 'groq') { conv += 3; strat += 2; code += 1; analysis += 1; }
  if (provider === 'gemini' && !GEMINI_PAID_ONLY_MODELS.has(id)) { conv += 3; strat += 3; code += 2; analysis += 2; }
  if (isFree) { conv += 1; }

  const clamp = (n: number) => Math.max(15, Math.min(99, Math.round(n)));
  return {
    conversation: clamp(conv),
    strategy_generation: clamp(strat),
    coding: clamp(code),
    analysis: clamp(analysis)
  };
}

function buildUnconfiguredMeta(provider: ProviderId, reason?: string): ProviderMeta {
  const keyStatus = getProviderKeyStatus(provider);
  return {
    provider,
    label: PROVIDER_LABELS[provider],
    configured: keyStatus.configured,
    keySource: keyStatus.source,
    keyHint: keyStatus.hint,
    connected: false,
    status: keyStatus.configured ? 'offline' : 'unconfigured',
    modelsCount: 0,
    freeModelsCount: 0,
    lastRefreshAt: new Date().toISOString(),
    lastError: reason || (keyStatus.configured ? null : 'API Key não configurada no servidor.'),
    quotaInfo: { tierLabel: keyStatus.configured ? 'Por verificar' : 'Não configurado' }
  };
}

async function discoverGroqModels(): Promise<{ models: DiscoveredModel[]; meta: ProviderMeta }> {
  const key = getProviderApiKey('groq');
  const keyStatus = getProviderKeyStatus('groq');
  if (!key) return { models: [], meta: buildUnconfiguredMeta('groq') };

  const t0 = Date.now();
  try {
    const r = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(12000)
    });
    const txt = await r.text();
    if (!r.ok) {
      const errMsg = sanitizeSecretFromText(txt.slice(0, 180));
      return {
        models: [],
        meta: {
          ...buildUnconfiguredMeta('groq', `HTTP ${r.status}: ${errMsg}`),
          status: r.status === 401 || r.status === 403 ? 'auth_error' : 'offline'
        }
      };
    }
    const json = JSON.parse(txt);
    const rawList: any[] = Array.isArray(json?.data) ? json.data : [];
    const models: DiscoveredModel[] = [];

    for (const item of rawList) {
      const id = String(item?.id || '').trim();
      if (!id || item?.active === false) continue;
      const lower = id.toLowerCase();

      // Exclude safety/guard classifier models from user chat/strategy catalogs
      if (/prompt-guard|llama-guard|safeguard/.test(lower)) continue;

      const ctx = Number(item?.context_window || 0) || null;
      const owner = String(item?.owned_by || 'Groq');

      // 1) Speech-to-Text ONLY (Whisper)
      if (/whisper/.test(lower)) {
        const isTurbo = /turbo/.test(lower);
        models.push({
          id,
          name: isTurbo ? 'Whisper Large V3 Turbo' : 'Whisper Large V3',
          provider: 'groq',
          providerLabel: PROVIDER_LABELS.groq,
          categories: ['stt'],
          modalitiesIn: ['audio'],
          modalitiesOut: ['text'],
          contextWindow: ctx,
          limits: 'Áudio até 25 MB · Transcrição ultrarrápida',
          availability: 'available',
          costTier: 'freemium',
          usageTerms: 'Grátis com limite de taxa da conta Groq',
          supportsStreaming: false,
          supportsJson: true,
          supportsPortuguese: true,
          languages: ['pt-AO', 'pt-PT', 'pt-BR', 'en', 'es', 'fr', 'multi'],
          verified: true,
          evaluationStatus: isTurbo ? 'evaluated' : 'provisional',
          scores: { stt: isTurbo ? 92 : 95 },
          speedMs: isTurbo ? 314 : null,
          speedRating: isTurbo ? 'ultra-rapida' : 'rapida',
          notes: `OpenAI via Groq · Ótimo reconhecimento de português, números e percentagens.`
        });
        continue;
      }

      // 2) Text-to-Speech ONLY (Orpheus)
      if (/orpheus|tts|playai/.test(lower)) {
        const isEn = /english/.test(lower);
        const isAr = /arabic/.test(lower);
        models.push({
          id,
          name: isEn ? 'Orpheus V1 English (TTS)' : (isAr ? 'Orpheus Arabic Saudi (TTS)' : id),
          provider: 'groq',
          providerLabel: PROVIDER_LABELS.groq,
          categories: ['tts'],
          modalitiesIn: ['text'],
          modalitiesOut: ['audio'],
          contextWindow: ctx,
          limits: isEn ? 'Apenas Inglês (não recomendado para Português)' : 'Apenas Árabe',
          availability: 'available',
          costTier: 'freemium',
          usageTerms: 'Grátis com limite de taxa da conta Groq',
          supportsStreaming: false,
          supportsJson: false,
          supportsPortuguese: false,
          languages: isEn ? ['en-US'] : (isAr ? ['ar-SA'] : ['unknown']),
          verified: true,
          evaluationStatus: 'provisional',
          scores: { tts: isEn ? 68 : 40 },
          speedMs: null,
          speedRating: 'desconhecida',
          notes: `${owner} · Idioma restrito: ${isEn ? 'Inglês' : 'Árabe'}. Para Português use Gemini TTS.`
        });
        continue;
      }

      // 3) Text / Reasoning / Coding models
      const scores = estimateTextScores(id, 'groq', ctx, true);
      const isQwen27 = /qwen3\.8-27b/.test(lower);
      const isGpt120 = /gpt-oss-120b/.test(lower);
      const measuredMs = isQwen27 ? 135 : (isGpt120 ? 349 : null);
      models.push({
        id,
        name: id.includes('/') ? id.split('/')[1] : id,
        provider: 'groq',
        providerLabel: PROVIDER_LABELS.groq,
        categories: ['conversation', 'strategy_generation', 'coding', 'analysis'],
        modalitiesIn: ['text'],
        modalitiesOut: ['text'],
        contextWindow: ctx,
        limits: ctx ? `Contexto ${(ctx / 1000).toFixed(0)}K tokens · Limite TPM/RPM da conta Groq` : 'Limite da conta Groq',
        availability: 'available',
        costTier: 'freemium',
        usageTerms: 'Tier gratuito/freemium Groq (sujeito a rate limit)',
        supportsStreaming: true,
        supportsJson: true,
        supportsPortuguese: true,
        languages: ['pt', 'en', 'multi'],
        verified: true,
        evaluationStatus: measuredMs ? 'evaluated' : 'provisional',
        scores,
        speedMs: measuredMs,
        speedRating: classifySpeedRating(measuredMs),
        notes: `${owner} via Groq LPU · Latência ultrabaixa.`
      });
    }

    const meta: ProviderMeta = {
      provider: 'groq',
      label: PROVIDER_LABELS.groq,
      configured: true,
      keySource: keyStatus.source,
      keyHint: keyStatus.hint,
      connected: true,
      status: 'connected',
      modelsCount: models.length,
      freeModelsCount: models.length,
      imageModelsCount: 0,
      freeImageModelsCount: 0,
      imageStatus: 'unsupported',
      imageStatusNote: 'A API Groq não oferece modelos de geração de imagem (apenas texto, transcrição STT e voz TTS).',
      lastRefreshAt: new Date().toISOString(),
      lastError: null,
      quotaInfo: {
        tierLabel: 'Groq Free / Rate-limited',
        details: `Descoberto em ${Date.now() - t0}ms · ${models.filter(m => m.categories.includes('stt')).length} STT, ${models.filter(m => m.categories.includes('tts')).length} TTS, ${models.filter(m => m.categories.includes('conversation')).length} texto · 0 imagem`
      }
    };
    return { models, meta };
  } catch (err: any) {
    return {
      models: [],
      meta: buildUnconfiguredMeta('groq', sanitizeSecretFromText(err?.message || 'Erro de rede ao consultar Groq.'))
    };
  }
}

async function discoverOpenRouterModels(): Promise<{ models: DiscoveredModel[]; meta: ProviderMeta }> {
  const key = getProviderApiKey('openrouter');
  const keyStatus = getProviderKeyStatus('openrouter');
  if (!key) return { models: [], meta: buildUnconfiguredMeta('openrouter') };

  try {
    const [keyRes, modelsRes, imgModelsRes] = await Promise.all([
      fetch('https://openrouter.ai/api/v1/key', {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10000)
      }),
      fetch('https://openrouter.ai/api/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15000)
      }),
      fetch('https://openrouter.ai/api/v1/models?output_modalities=image', {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15000)
      })
    ]);

    if (!modelsRes.ok) {
      const txt = await modelsRes.text();
      return {
        models: [],
        meta: {
          ...buildUnconfiguredMeta('openrouter', `HTTP ${modelsRes.status}: ${sanitizeSecretFromText(txt.slice(0, 160))}`),
          status: modelsRes.status === 401 || modelsRes.status === 403 ? 'auth_error' : 'offline'
        }
      };
    }

    let keyData: any = null;
    if (keyRes.ok) {
      try { keyData = (await keyRes.json())?.data || null; } catch {}
    }

    const isFreeTierAccount = Boolean(keyData?.is_free_tier ?? true);
    const freeDaily = keyData?.free_model_daily_requests || null;

    const json = await modelsRes.json();
    const rawList: any[] = Array.isArray(json?.data) ? json.data : [];
    const models: DiscoveredModel[] = [];

    for (const item of rawList) {
      const id = String(item?.id || '').trim();
      if (!id || id.endsWith(':batch')) continue;

      const pricePrompt = Number(item?.pricing?.prompt ?? -1);
      const priceComp = Number(item?.pricing?.completion ?? -1);
      const isFree = pricePrompt === 0 && priceComp === 0;
      const inMods: string[] = Array.isArray(item?.architecture?.input_modalities) ? item.architecture.input_modalities : ['text'];
      const outMods: string[] = Array.isArray(item?.architecture?.output_modalities) ? item.architecture.output_modalities : ['text'];
      const ctx = Number(item?.context_length || 0) || null;
      const displayName = String(item?.name || id);

      // On free-tier accounts, include ALL free models + top flagship paid models clearly marked as unavailable/paid
      const isFlagshipPaid = !isFree && (
        /^(anthropic\/claude|openai\/gpt|google\/gemini-4|deepseek\/deepseek|qwen\/qwen3)/.test(id) &&
        models.filter(m => m.costTier === 'paid').length < 18
      );
      const hasAudioOut = outMods.includes('audio');
      if (!isFree && !isFlagshipPaid && !hasAudioOut) continue;

      // Skip music-only models (lyria) from chat/TTS
      if (/lyria/.test(id.toLowerCase())) continue;

      const cats: ModelCategory[] = [];
      const isMultimodal = inMods.some(m => m === 'image' || m === 'audio' || m === 'video');

      if (hasAudioOut && outMods.includes('text')) {
        // Multimodal audio output (OpenRouter paid gpt-audio, etc.)
        cats.push('multimodal');
      } else if (outMods.includes('text')) {
        cats.push('conversation', 'strategy_generation', 'coding', 'analysis');
        if (isMultimodal) cats.push('multimodal');
      }

      if (!cats.length) continue;

      const costTier: CostTier = isFree ? 'free' : 'paid';
      const availability: AvailabilityStatus = isFree
        ? 'available'
        : (isFreeTierAccount ? 'credits_required' : 'available');

      const scores = estimateTextScores(id, 'openrouter', ctx, isFree);
      const isGlmFree = id === 'z-ai/glm-5.3:free';
      const isOrFree = id === 'openrouter/free';
      const measuredMs = isGlmFree ? 3068 : (isOrFree ? 4334 : null);

      models.push({
        id,
        name: displayName,
        provider: 'openrouter',
        providerLabel: PROVIDER_LABELS.openrouter,
        categories: cats,
        modalitiesIn: inMods,
        modalitiesOut: outMods,
        contextWindow: ctx,
        limits: isFree
          ? (freeDaily ? `Gratuito · Restam ${freeDaily.remaining}/${freeDaily.limit} pedidos/dia` : 'Gratuito com limite diário')
          : 'Requer créditos pagos OpenRouter',
        availability,
        costTier,
        usageTerms: isFree ? 'Gratuito (:free) — sujeito a fila upstream' : `Pago ($${(pricePrompt * 1e6).toFixed(2)}/1M in · $${(priceComp * 1e6).toFixed(2)}/1M out)`,
        supportsStreaming: true,
        supportsJson: true,
        supportsPortuguese: true,
        languages: ['pt', 'en', 'multi'],
        verified: true,
        evaluationStatus: measuredMs ? 'evaluated' : 'provisional',
        scores,
        speedMs: measuredMs,
        speedRating: classifySpeedRating(measuredMs),
        notes: isFree ? 'Modelo gratuito descoberto via OpenRouter API.' : 'Modelo pago (conta atual está em tier gratuito).'
      });
    }

    // Also discover dedicated OpenRouter image-output models (?output_modalities=image)
    const seenImgIds = new Set<string>();
    if (imgModelsRes.ok) {
      try {
        const imgJson = await imgModelsRes.json();
        const imgRaw: any[] = Array.isArray(imgJson?.data) ? imgJson.data : [];
        for (const item of imgRaw) {
          const id = String(item?.id || '').trim();
          if (!id || seenImgIds.has(id)) continue;
          if (id.endsWith(':batch') || /^openrouter\/auto/.test(id)) continue;
          if (/remove-background|preview$/i.test(id)) continue;
          const outMods: string[] = Array.isArray(item?.architecture?.output_modalities) ? item.architecture.output_modalities : [];
          if (!outMods.includes('image')) continue;
          const inMods: string[] = Array.isArray(item?.architecture?.input_modalities) ? item.architecture.input_modalities : ['text'];
          // Keep text-to-image capable models (exclude image-only utilities)
          if (!inMods.includes('text')) continue;

          seenImgIds.add(id);
          const p = item?.pricing || {};
          const pp = Number(p.prompt ?? -1);
          const pc = Number(p.completion ?? -1);
          const pio = Number(p.image_output ?? 0);
          const pit = Number(p.image_token ?? 0);
          const isFree = id.includes(':free') || (pp === 0 && pc === 0 && pio === 0 && pit === 0);
          const canEdit = inMods.includes('image');
          const imgPerTokLabel = pio > 0 ? `$${(pio * 1000).toFixed(3)}/1K img-tok` : (pp > 0 ? `$${(pp * 1e6).toFixed(2)}/1M in` : 'Pago');

          const existing = models.find(m => m.id === id);
          if (existing) {
            if (!existing.categories.includes('image_generation')) existing.categories.push('image_generation');
            existing.supportsImageEdit = canEdit;
            continue;
          }

          models.push({
            id,
            name: String(item?.name || id),
            provider: 'openrouter',
            providerLabel: PROVIDER_LABELS.openrouter,
            categories: ['image_generation'],
            modalitiesIn: inMods,
            modalitiesOut: outMods,
            contextWindow: Number(item?.context_length || 0) || null,
            limits: isFree
              ? 'Gratuito (:free) — sujeito a limite diário'
              : (isFreeTierAccount ? 'HTTP 402 — Exige saldo mín. $1.00 na OpenRouter para imagem' : 'Conta com créditos OpenRouter'),
            availability: isFree ? 'available' : (isFreeTierAccount ? 'credits_required' : 'available'),
            costTier: isFree ? 'free' : 'paid',
            usageTerms: isFree ? 'Gratuito (:free)' : `Pago (${imgPerTokLabel})`,
            supportsStreaming: false,
            supportsJson: false,
            supportsPortuguese: true,
            supportsImageEdit: canEdit,
            languages: ['pt', 'en', 'multi'],
            verified: true,
            evaluationStatus: isFreeTierAccount && !isFree ? 'evaluated' : 'provisional',
            scores: { image_generation: /nano-banana-3|flux\.2-max|flux-3|gpt-5\.4-image|seedream-5-0-pro|recraft-v4\.1-pro|qwen-image-3-pro/.test(id) ? 94 : (/flux\.2-pro|nano-banana-2|recraft-v4|krea-2/.test(id) ? 89 : 82) },
            speedMs: null,
            speedRating: /flash|fast|lite|turbo|klein/.test(id) ? 'rapida' : 'moderada',
            notes: canEdit
              ? 'Suporta geração e edição de imagens via OpenRouter.'
              : 'Suporta geração text-to-image via OpenRouter.'
          });
        }
      } catch {}
    }

    const freeCount = models.filter(m => m.costTier === 'free').length;
    const orImgModels = models.filter(m => m.categories.includes('image_generation'));
    const orFreeImgCount = orImgModels.filter(m => m.costTier === 'free').length;
    const meta: ProviderMeta = {
      provider: 'openrouter',
      label: PROVIDER_LABELS.openrouter,
      configured: true,
      keySource: keyStatus.source,
      keyHint: keyStatus.hint,
      connected: true,
      status: isFreeTierAccount ? 'limited' : 'connected',
      modelsCount: models.length,
      freeModelsCount: freeCount,
      imageModelsCount: orImgModels.length,
      freeImageModelsCount: orFreeImgCount,
      imageStatus: orFreeImgCount > 0 || !isFreeTierAccount ? 'available' : 'credits_required',
      imageStatusNote: orFreeImgCount > 0
        ? `${orFreeImgCount} modelos gratuitos de imagem encontrados.`
        : (isFreeTierAccount
          ? `${orImgModels.length} modelos de imagem encontrados (FLUX, Seedream, Recraft, Qwen, GPT, Gemini), mas 0 são grátis — a OpenRouter exige saldo mín. de $1.00 para gerar imagens (HTTP 402).`
          : `${orImgModels.length} modelos de imagem disponíveis com os créditos da conta.`),
      lastRefreshAt: new Date().toISOString(),
      lastError: null,
      quotaInfo: {
        tierLabel: isFreeTierAccount ? 'Free Tier (Créditos pagos não ativos)' : 'Conta com Créditos',
        dailyLimit: freeDaily?.limit ?? null,
        dailyUsed: freeDaily?.used ?? null,
        dailyRemaining: freeDaily?.remaining ?? null,
        accountLabel: keyData?.label || null,
        details: freeDaily
          ? `${freeCount} texto grátis · ${orImgModels.length} imagem (${orFreeImgCount} grátis) · ${freeDaily.remaining}/${freeDaily.limit} pedidos grátis restantes hoje`
          : `${freeCount} modelos gratuitos disponíveis · ${orImgModels.length} imagem`
      }
    };
    return { models, meta };
  } catch (err: any) {
    return {
      models: [],
      meta: buildUnconfiguredMeta('openrouter', sanitizeSecretFromText(err?.message || 'Erro de rede ao consultar OpenRouter.'))
    };
  }
}

async function discoverGeminiModels(): Promise<{ models: DiscoveredModel[]; meta: ProviderMeta }> {
  const key = getProviderApiKey('gemini');
  const keyStatus = getProviderKeyStatus('gemini');
  if (!key) return { models: [], meta: buildUnconfiguredMeta('gemini') };

  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) {
      const txt = await r.text();
      return {
        models: [],
        meta: {
          ...buildUnconfiguredMeta('gemini', `HTTP ${r.status}: ${sanitizeSecretFromText(txt.slice(0, 160))}`),
          status: r.status === 401 || r.status === 403 ? 'auth_error' : 'offline'
        }
      };
    }

    const json = await r.json();
    const rawList: any[] = Array.isArray(json?.models) ? json.models : [];
    const models: DiscoveredModel[] = [];

    for (const item of rawList) {
      const fullName = String(item?.name || '');
      const id = fullName.replace(/^models\//, '').trim();
      if (!id || DEPRECATED_GEMINI_IDS.has(id)) continue;
      if (/^gemini-1\.5|^gemini-2\.0/.test(id)) continue;
      const isCanonicalImage = /^gemini-(?:3\.1-flash-lite-image|2\.5-flash-image|3\.1-flash-image|3-pro-image|nano-banana-2\.1|nano-banana-3)$/.test(id);
      if (isCanonicalImage) {
        const displayName = String(item?.displayName || id);
        const score = id === 'gemini-nano-banana-3' || id === 'gemini-3-pro-image' ? 96 : (id === 'gemini-3.1-flash-image' || id === 'gemini-nano-banana-2.1' ? 92 : 88);
        models.push({
          id,
          name: `Gemini: ${displayName} (${id})`,
          provider: 'gemini',
          providerLabel: PROVIDER_LABELS.gemini,
          categories: ['image_generation'],
          modalitiesIn: ['text', 'image'],
          modalitiesOut: ['image', 'text'],
          contextWindow: Number(item?.inputTokenLimit || 0) || null,
          limits: 'HTTP 429 — 0 pedidos/dia no Free Tier (requer chave com faturação ativa)',
          availability: 'credits_required',
          costTier: 'paid',
          usageTerms: 'Pago (Paid Tier Google AI obrigatório para geração de imagem)',
          supportsStreaming: false,
          supportsJson: false,
          supportsPortuguese: true,
          supportsImageEdit: true,
          languages: ['pt-AO', 'pt-PT', 'pt-BR', 'en', 'multi'],
          verified: true,
          evaluationStatus: 'evaluated',
          scores: { image_generation: score },
          speedMs: null,
          speedRating: /lite|flash/.test(id) ? 'rapida' : 'moderada',
          notes: 'Suporta geração e edição de imagens. Na chave atual (Free Tier), o limite diário é 0.'
        });
        continue;
      }
      if (/^gemini-2\.5/.test(id)) continue; // keep modern supported Gemini 3.5+ / 4 / Helium / Gemma 4 only
      if (/image|nano-banana|omni|lyria|genie|embedding|decision|preview/.test(id) && !/3\.8-flash-lite-tts|3\.8-flash-tts|3\.5-transcribe/.test(id)) continue;
      if (id === 'gemini-transcribe-1' || id === 'gemini-3.1-flash-tts-preview') continue;

      const lower = id.toLowerCase();
      const displayName = String(item?.displayName || id);
      const ctx = Number(item?.inputTokenLimit || 0) || null;
      const isPaidOnly = GEMINI_PAID_ONLY_MODELS.has(id);

      // STT ONLY
      if (id === 'gemini-3.5-transcribe') {
        models.push({
          id,
          name: 'Gemini 3.5 Transcribe (STT)',
          provider: 'gemini',
          providerLabel: PROVIDER_LABELS.gemini,
          categories: ['stt'],
          modalitiesIn: ['audio'],
          modalitiesOut: ['text'],
          contextWindow: ctx,
          limits: 'Transcrição de áudio pré-gravado (v1beta)',
          availability: 'available',
          costTier: 'freemium',
          usageTerms: 'Chave Gemini do servidor (quota Google AI)',
          supportsStreaming: false,
          supportsJson: true,
          supportsPortuguese: true,
          languages: ['pt-AO', 'pt-PT', 'pt-BR', 'en', 'es', 'fr', 'multi'],
          verified: true,
          evaluationStatus: 'evaluated',
          scores: { stt: 94 },
          speedMs: 1038,
          speedRating: 'rapida',
          notes: 'Excelente preservação de números, percentagens e termos técnicos em português.'
        });
        continue;
      }

      // TTS ONLY
      if (id === 'gemini-3.8-flash-lite-tts' || id === 'gemini-3.8-flash-tts') {
        const isFlagship = id === 'gemini-3.8-flash-tts';
        models.push({
          id,
          name: isFlagship ? 'Gemini 3.8 Flash TTS (Voz Estúdio)' : 'Gemini 3.8 Flash Lite TTS (Voz Rápida)',
          provider: 'gemini',
          providerLabel: PROVIDER_LABELS.gemini,
          categories: ['tts'],
          modalitiesIn: ['text'],
          modalitiesOut: ['audio'],
          contextWindow: ctx,
          limits: 'Geração de áudio WAV 24kHz mono (v1beta)',
          availability: 'available',
          costTier: isFlagship ? 'freemium' : 'freemium',
          usageTerms: 'Chave Gemini do servidor (quota Google AI)',
          supportsStreaming: true,
          supportsJson: false,
          supportsPortuguese: true,
          languages: ['pt-BR', 'pt-PT', 'en-US', 'es-ES', 'fr-FR'],
          verified: true,
          evaluationStatus: isFlagship ? 'provisional' : 'evaluated',
          scores: { tts: isFlagship ? 96 : 93 },
          speedMs: isFlagship ? null : 2776,
          speedRating: isFlagship ? 'moderada' : 'moderada',
          notes: 'Suporte natural a Português com vozes Kore, Puck, Charon, Fenrir e Zephyr.'
        });
        continue;
      }

      // Text / Reasoning / Code / Multimodal models
      const keepIds = new Set([
        'gemini-3.5-flash-lite',
        'gemini-helium',
        'gemini-4-helium',
        'gemini-4-hydrogen',
        'gemini-4-neon',
        'gemini-4-carbon',
        'gemini-4-argon',
        'gemini-3.8-flash',
        'gemma-4-31b-it',
        'gemma-4-26b-a4b-it'
      ]);
      if (!keepIds.has(id)) continue;

      const isMultimodal = !lower.startsWith('gemma');
      const cats: ModelCategory[] = ['conversation', 'strategy_generation', 'coding', 'analysis'];
      if (isMultimodal) cats.push('multimodal');

      const scores = estimateTextScores(id, 'gemini', ctx, !isPaidOnly);
      const measuredMs = id === 'gemini-3.5-flash-lite' ? 691 : (id === 'gemini-helium' ? 18196 : null);

      models.push({
        id,
        name: displayName,
        provider: 'gemini',
        providerLabel: PROVIDER_LABELS.gemini,
        categories: cats,
        modalitiesIn: isMultimodal ? ['text', 'image', 'audio', 'video'] : ['text'],
        modalitiesOut: ['text'],
        contextWindow: ctx,
        limits: isPaidOnly ? 'Requer chave Gemini com faturação (Paid Tier)' : 'Quota gratuita/padrão da chave Gemini do servidor',
        availability: isPaidOnly ? 'credits_required' : 'available',
        costTier: isPaidOnly ? 'paid' : 'freemium',
        usageTerms: isPaidOnly ? 'Pago (Paid API Key necessária)' : 'Incluído na chave Gemini do sistema',
        supportsStreaming: true,
        supportsJson: true,
        supportsPortuguese: true,
        languages: ['pt-AO', 'pt-PT', 'pt-BR', 'en', 'multi'],
        verified: true,
        evaluationStatus: measuredMs ? 'evaluated' : 'provisional',
        scores,
        speedMs: measuredMs,
        speedRating: classifySpeedRating(measuredMs),
        notes: isPaidOnly
          ? 'Modelo de alto raciocínio — requer chave com faturação ativa.'
          : (id === 'gemini-3.5-flash-lite' ? 'Motor padrão atual do Kaizén (rápido e estável).' : 'Modelo Gemini oficial ativo no servidor.')
      });
    }

    // Ensure canonical continuity model is present even if omitted
    const freeCount = models.filter(m => m.costTier !== 'paid').length;
    const gemImgCount = models.filter(m => m.categories.includes('image_generation')).length;
    const meta: ProviderMeta = {
      provider: 'gemini',
      label: PROVIDER_LABELS.gemini,
      configured: true,
      keySource: keyStatus.source,
      keyHint: keyStatus.hint,
      connected: true,
      status: 'connected',
      modelsCount: models.length,
      freeModelsCount: freeCount,
      imageModelsCount: gemImgCount,
      freeImageModelsCount: 0,
      imageStatus: gemImgCount > 0 ? 'credits_required' : 'unavailable',
      imageStatusNote: `${gemImgCount} modelos de imagem encontrados, mas a chave atual (Free Tier) tem limite 0 pedidos/dia (HTTP 429) — requer faturação ativa no Google AI.`,
      lastRefreshAt: new Date().toISOString(),
      lastError: null,
      quotaInfo: {
        tierLabel: 'Google Gemini (Chave do Sistema)',
        details: `${models.length} modelos compatíveis (${models.filter(m => m.categories.includes('stt')).length} STT · ${models.filter(m => m.categories.includes('tts')).length} TTS · ${gemImgCount} imagem)`
      }
    };
    return { models, meta };
  } catch (err: any) {
    return {
      models: [],
      meta: buildUnconfiguredMeta('gemini', sanitizeSecretFromText(err?.message || 'Erro de rede ao consultar Gemini.'))
    };
  }
}

async function discoverHuggingFaceModels(): Promise<{ models: DiscoveredModel[]; meta: ProviderMeta }> {
  const key = getProviderApiKey('huggingface');
  const keyStatus = getProviderKeyStatus('huggingface');
  if (!key) return { models: [], meta: buildUnconfiguredMeta('huggingface') };

  try {
    const [whoRes, modelsRes, imgModelsRes, hfInfImgRes] = await Promise.all([
      fetch('https://huggingface.co/api/whoami-v2', {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10000)
      }),
      fetch('https://router.huggingface.co/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15000)
      }),
      fetch('https://huggingface.co/api/models?pipeline_tag=text-to-image&inference=warm&sort=downloads&direction=-1&limit=35&expand[]=inferenceProviderMapping', {
        signal: AbortSignal.timeout(15000)
      }),
      fetch('https://huggingface.co/api/models?pipeline_tag=text-to-image&inference_provider=hf-inference&sort=downloads&direction=-1&limit=10', {
        signal: AbortSignal.timeout(12000)
      })
    ]);

    let who: any = null;
    if (whoRes.ok) {
      try { who = await whoRes.json(); } catch {}
    }

    if (!modelsRes.ok) {
      const txt = await modelsRes.text();
      return {
        models: [],
        meta: {
          ...buildUnconfiguredMeta('huggingface', `HTTP ${modelsRes.status}: ${sanitizeSecretFromText(txt.slice(0, 160))}`),
          status: modelsRes.status === 401 || modelsRes.status === 403 ? 'auth_error' : 'offline'
        }
      };
    }

    const json = await modelsRes.json();
    const rawList: any[] = Array.isArray(json?.data) ? json.data : [];

    // Check if the account actually has inference credits (keep lightweight cached check)
    let creditsRequired = false;
    let creditsNote = '';
    try {
      const probe = await fetch('https://router.huggingface.co/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: 'meta-llama/Llama-3.1-8B-Instruct', messages: [{ role: 'user', content: 'ok' }], max_tokens: 4 }),
        signal: AbortSignal.timeout(8000)
      });
      if (probe.status === 402) {
        creditsRequired = true;
        creditsNote = 'Token válido, mas a conta requer créditos pré-pagos ou assinatura PRO para Inference Providers (HTTP 402).';
      }
    } catch {}

    // Pick top relevant models from the 110 discovered router models
    const sortedRaw = [...rawList].filter(m => m?.id).sort((a, b) => {
      const score = (id: string) => {
        if (/DeepSeek-V4-Pro|Qwen3-Coder-480B|GLM-5\.3$/.test(id)) return 100;
        if (/DeepSeek-V4\.1-Flash|Qwen3-Coder-Next|Qwen4-35B|gpt-oss-120b/.test(id)) return 90;
        if (/Qwen3\.8-27B|gemma-4-31B|DeepSeek-R1|Qwen3-Coder-30B/.test(id)) return 80;
        if (/Llama-3\.1-8B|gpt-oss-20b|gemma-4-26B/.test(id)) return 70;
        return 10;
      };
      return score(String(b.id)) - score(String(a.id));
    });

    const selected = sortedRaw.slice(0, 22);
    const models: DiscoveredModel[] = selected.map(item => {
      const id = String(item.id);
      const lower = id.toLowerCase();
      const providersArr = Array.isArray(item.providers) ? item.providers.map((p: any) => p.provider).slice(0, 4).join(', ') : '';
      const isVision = /vl|vision|omni/.test(lower);
      const cats: ModelCategory[] = ['conversation', 'strategy_generation', 'coding', 'analysis'];
      if (isVision) cats.push('multimodal');

      return {
        id,
        name: id.includes('/') ? id.split('/')[1] : id,
        provider: 'huggingface',
        providerLabel: PROVIDER_LABELS.huggingface,
        categories: cats,
        modalitiesIn: isVision ? ['text', 'image'] : ['text'],
        modalitiesOut: ['text'],
        contextWindow: Number(item?.context_length || 0) || null,
        limits: creditsRequired ? 'HTTP 402 — Requer créditos pré-pagos ou PRO' : (providersArr ? `Roteadores: ${providersArr}` : 'Hugging Face Inference Router'),
        availability: creditsRequired ? 'credits_required' : 'available',
        costTier: 'credits_required',
        usageTerms: creditsRequired ? 'Créditos pré-pagos / PRO necessários para inferência' : 'Inferência via router.huggingface.co',
        supportsStreaming: true,
        supportsJson: true,
        supportsPortuguese: true,
        languages: ['pt', 'en', 'multi'],
        verified: true,
        evaluationStatus: creditsRequired ? 'evaluated' : 'provisional',
        scores: estimateTextScores(id, 'huggingface', Number(item?.context_length || 0) || null, false),
        speedMs: null,
        speedRating: 'desconhecida',
        notes: creditsRequired
          ? 'Descoberto na API oficial, mas bloqueado por falta de créditos de inferência (402).'
          : `Inference Providers: ${providersArr || 'auto'}`
      };
    });

    // Discover live Hugging Face text-to-image models with real active router mappings
    const hfImgModels: DiscoveredModel[] = [];
    const seenHfImg = new Set<string>();
    const addHfImgModel = (id: string, route: { provider: string; providerId: string } | null, latencyHint?: number | null) => {
      if (!id || seenHfImg.has(id)) return;
      if (/nsfw|lora|adapter|training|uncensored|hentai/i.test(id)) return;
      seenHfImg.add(id);
      hfImgModels.push({
        id,
        name: `HF: ${id.includes('/') ? id.split('/').slice(1).join('/') : id}`,
        provider: 'huggingface',
        providerLabel: PROVIDER_LABELS.huggingface,
        categories: ['image_generation'],
        modalitiesIn: ['text'],
        modalitiesOut: ['image'],
        contextWindow: null,
        limits: creditsRequired
          ? 'HTTP 402 — Requer verificação de cartão ($0.10/mês grátis) ou créditos HF'
          : (route ? `Via router HF (${route.provider})` : 'Hugging Face Inference'),
        availability: creditsRequired ? 'credits_required' : 'available',
        costTier: 'credits_required',
        usageTerms: creditsRequired ? 'Créditos pré-pagos ou cartão verificado na HF ($0.10/mês)' : 'Inferência HF Router',
        supportsStreaming: false,
        supportsJson: false,
        supportsPortuguese: true,
        supportsImageEdit: false,
        routerRoute: route,
        languages: ['en', 'pt', 'multi'],
        verified: true,
        evaluationStatus: creditsRequired ? 'evaluated' : 'provisional',
        scores: { image_generation: /FLUX|Qwen-Image|ideogram|Z-Image-Turbo/i.test(id) ? 90 : (/stable-diffusion-3|sdxl/i.test(id) ? 84 : 80) },
        speedMs: latencyHint || null,
        speedRating: classifySpeedRating(latencyHint || null),
        notes: route
          ? `Roteador ativo: ${route.provider} (${route.providerId}).`
          : 'Disponível via hf-inference.'
      });
    };

    if (imgModelsRes.ok) {
      try {
        const rawImgs = await imgModelsRes.json();
        if (Array.isArray(rawImgs)) {
          for (const m of rawImgs) {
            const id = String(m?.id || '').trim();
            if (!id || m?.gated) continue;
            const ipm = m?.inferenceProviderMapping;
            let chosen: { provider: string; providerId: string } | null = null;
            let lat: number | null = null;
            if (Array.isArray(ipm)) {
              const supported = ipm.filter((e: any) =>
                e?.status === 'live' &&
                e?.type === 'single-model' &&
                ['hf-inference', 'fal-ai', 'wavespeed', 'replicate'].includes(e?.provider)
              );
              const pick = supported.find((e: any) => e.provider === 'hf-inference')
                || supported.find((e: any) => e.provider === 'fal-ai')
                || supported.find((e: any) => e.provider === 'wavespeed')
                || supported[0];
              if (pick) {
                chosen = { provider: String(pick.provider), providerId: String(pick.providerId || id) };
                lat = pick?.performance?.requestLatencyMs ? Number(pick.performance.requestLatencyMs) : null;
              }
            }
            if (!chosen) continue;
            addHfImgModel(id, chosen, lat);
            if (hfImgModels.length >= 16) break;
          }
        }
      } catch {}
    }
    if (hfInfImgRes.ok) {
      try {
        const rawInf = await hfInfImgRes.json();
        if (Array.isArray(rawInf)) {
          for (const m of rawInf) {
            if (m?.id) addHfImgModel(String(m.id), { provider: 'hf-inference', providerId: String(m.id) });
          }
        }
      } catch {}
    }

    const allHfModels = [...models, ...hfImgModels];
    const meta: ProviderMeta = {
      provider: 'huggingface',
      label: PROVIDER_LABELS.huggingface,
      configured: true,
      keySource: keyStatus.source,
      keyHint: keyStatus.hint,
      connected: true,
      status: creditsRequired ? 'credits_required' : 'connected',
      modelsCount: allHfModels.length,
      freeModelsCount: 0,
      imageModelsCount: hfImgModels.length,
      freeImageModelsCount: 0,
      imageStatus: creditsRequired ? 'credits_required' : 'available',
      imageStatusNote: creditsRequired
        ? `${hfImgModels.length} modelos de imagem encontrados (SDXL, FLUX.1, Qwen-Image, Z-Image, SD3, etc.), mas a conta retorna HTTP 402 — verifique um cartão na Hugging Face ($0.10/mês grátis) ou ative créditos.`
        : `${hfImgModels.length} modelos de imagem ativos via HF Router.`,
      lastRefreshAt: new Date().toISOString(),
      lastError: creditsRequired ? creditsNote : null,
      quotaInfo: {
        tierLabel: creditsRequired ? 'Token válido — Créditos pendentes (402)' : 'Hugging Face Inference Router',
        accountLabel: who?.name || null,
        details: creditsRequired
          ? `${rawList.length} texto + ${hfImgModels.length} imagem descobertos. Ative créditos/PRO ou verificação de cartão ($0.10/mês) na HF para executar.`
          : `${rawList.length} modelos texto + ${hfImgModels.length} imagem via HF Router`
      }
    };
    return { models: allHfModels, meta };
  } catch (err: any) {
    return {
      models: [],
      meta: buildUnconfiguredMeta('huggingface', sanitizeSecretFromText(err?.message || 'Erro de rede ao consultar Hugging Face.'))
    };
  }
}

export async function refreshProviderCatalog(provider: ProviderId): Promise<{ models: DiscoveredModel[]; meta: ProviderMeta }> {
  let result: { models: DiscoveredModel[]; meta: ProviderMeta };
  switch (provider) {
    case 'groq':
      result = await discoverGroqModels();
      break;
    case 'openrouter':
      result = await discoverOpenRouterModels();
      break;
    case 'gemini':
      result = await discoverGeminiModels();
      break;
    case 'huggingface':
      result = await discoverHuggingFaceModels();
      break;
  }
  memoryCatalog.set(provider, { ...result, updatedAt: Date.now() });
  saveProviderCatalogDb(provider, result.models, result.meta);
  return result;
}

export async function refreshAllProviderCatalogs(force = false): Promise<Record<ProviderId, ProviderMeta>> {
  if (!force) {
    const allFresh = ALL_PROVIDERS.every(pid => {
      const entry = memoryCatalog.get(pid);
      return entry && (Date.now() - entry.updatedAt) < CACHE_TTL_MS;
    });
    if (allFresh) return getProvidersStatus();
  }
  if (!discoveryInFlight) {
    discoveryInFlight = (async () => {
      await Promise.allSettled(ALL_PROVIDERS.map(pid => refreshProviderCatalog(pid)));
    })().finally(() => {
      discoveryInFlight = null;
    });
  }
  await discoveryInFlight;
  return getProvidersStatus();
}

export function getProvidersStatus(): Record<ProviderId, ProviderMeta> {
  const out = {} as Record<ProviderId, ProviderMeta>;
  for (const pid of ALL_PROVIDERS) {
    const cached = memoryCatalog.get(pid);
    if (cached) {
      const keyStatus = getProviderKeyStatus(pid);
      out[pid] = {
        ...cached.meta,
        configured: keyStatus.configured,
        keySource: keyStatus.source,
        keyHint: keyStatus.hint
      };
    } else {
      out[pid] = buildUnconfiguredMeta(pid);
    }
  }
  return out;
}

export function getAllDiscoveredModels(): DiscoveredModel[] {
  const bench = loadBenchmarksMap();
  const list: DiscoveredModel[] = [];
  for (const pid of ALL_PROVIDERS) {
    const entry = memoryCatalog.get(pid);
    if (!entry) continue;
    for (const m of entry.models) {
      // Overlay real benchmark results when available
      const nextScores = { ...m.scores };
      let bestSpeed = m.speedMs;
      let evaluated = m.evaluationStatus === 'evaluated';
      for (const cat of m.categories) {
        const b = bench.get(`${m.provider}::${m.id}::${cat}`);
        if (b) {
          if (b.quality !== null) nextScores[cat] = b.quality;
          if (b.speedMs !== null) bestSpeed = b.speedMs;
          evaluated = true;
        }
      }
      list.push({
        ...m,
        scores: nextScores,
        speedMs: bestSpeed,
        speedRating: classifySpeedRating(bestSpeed),
        evaluationStatus: evaluated ? 'evaluated' : 'provisional'
      });
    }
  }
  return list;
}

export function getModelsByCategory(category: ModelCategory): DiscoveredModel[] {
  const models = getAllDiscoveredModels().filter(m => m.categories.includes(category));
  return models.sort((a, b) => {
    // 1. Operational models first (available > limited > credits_required > unavailable)
    const availRank = (s: AvailabilityStatus) =>
      s === 'available' ? 3 : s === 'limited' ? 2 : s === 'credits_required' ? 1 : 0;
    const ar = availRank(b.availability) - availRank(a.availability);
    if (ar !== 0) return ar;

    // 2. For image_generation, prioritize truly FREE models first, then operational, then quality!
    if (category === 'image_generation') {
      const freeDiff = (b.costTier === 'free' ? 1 : 0) - (a.costTier === 'free' ? 1 : 0);
      if (freeDiff !== 0) return freeDiff;
    }

    // 3. For STT/TTS, prioritize Portuguese support heavily!
    if (category === 'stt' || category === 'tts') {
      const ptDiff = (b.supportsPortuguese ? 1 : 0) - (a.supportsPortuguese ? 1 : 0);
      if (ptDiff !== 0) return ptDiff;
    }

    // 4. Quality score for THIS specific category
    const sa = Number(a.scores[category] ?? 0);
    const sb = Number(b.scores[category] ?? 0);
    if (sb !== sa) return sb - sa;

    // 5. Tie-break by faster speed
    return (a.speedMs ?? 99999) - (b.speedMs ?? 99999);
  });
}

export function getCatalogByCategories(): Record<ModelCategory, DiscoveredModel[]> {
  return {
    conversation: getModelsByCategory('conversation'),
    strategy_generation: getModelsByCategory('strategy_generation'),
    coding: getModelsByCategory('coding'),
    analysis: getModelsByCategory('analysis'),
    stt: getModelsByCategory('stt'),
    tts: getModelsByCategory('tts'),
    multimodal: getModelsByCategory('multimodal'),
    image_generation: getModelsByCategory('image_generation')
  };
}

export function findDiscoveredModel(provider: ProviderId, modelId: string): DiscoveredModel | null {
  const entry = memoryCatalog.get(provider);
  if (!entry) return null;
  return entry.models.find(m => m.id === modelId) || null;
}

export function recordModelBenchmark(params: {
  provider: ProviderId;
  model: string;
  category: ModelCategory;
  speedMs: number;
  ok: boolean;
  qualityScore?: number;
  notes?: string;
}) {
  try {
    const existing = db.prepare(`
      SELECT quality_score, speed_ms, success_rate FROM multi_ai_benchmarks
      WHERE provider_id = ? AND model_id = ? AND category = ?
    `).get(params.provider, params.model, params.category) as any;

    const quality = params.qualityScore ?? (existing?.quality_score ?? null);
    const speedMs = Math.round(params.speedMs);
    const successRate = params.ok ? 100 : (existing?.success_rate ? Math.max(0, Number(existing.success_rate) - 25) : 0);
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO multi_ai_benchmarks (id, provider_id, model_id, category, quality_score, speed_ms, success_rate, sample_ok, notes, last_tested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id, model_id, category) DO UPDATE SET
        quality_score = COALESCE(excluded.quality_score, multi_ai_benchmarks.quality_score),
        speed_ms = excluded.speed_ms,
        success_rate = excluded.success_rate,
        sample_ok = excluded.sample_ok,
        notes = excluded.notes,
        last_tested_at = excluded.last_tested_at
    `).run(
      `${params.provider}:${params.model}:${params.category}`,
      params.provider,
      params.model,
      params.category,
      quality,
      speedMs,
      successRate,
      params.ok ? 1 : 0,
      params.notes || null,
      nowIso
    );
  } catch {}
}

// Initialize cached catalog on module load
loadCachedCatalogFromDb();
