import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type Request, type Response } from 'express';
import { db } from '../db.ts';
import { requireAuth } from '../routes.ts';
import { geminiAdapter, huggingfaceAdapter, openrouterAdapter, type AdapterImageResult } from './adapters.ts';
import { sanitizeSecretFromText } from './credentials.ts';
import {
  findDiscoveredModel,
  getCatalogByCategories,
  getModelsByCategory,
  getProvidersStatus,
  recordModelBenchmark,
  refreshAllProviderCatalogs,
  refreshProviderCatalog
} from './catalog.ts';
import { getFullSystemKnowledgeSummary } from './knowledge.ts';
import {
  getMultiAiUsageSummary,
  getUserMultiAiPreferences,
  routeSttRequest,
  routeTextRequest,
  routeTtsRequest,
  saveUserMultiAiPreferences
} from './router.ts';
import {
  ALL_PROVIDERS,
  CATEGORY_LABELS,
  SERVICE_LABELS,
  type ProviderId
} from './types.ts';

function resolveOwnerKey(req: Request): string {
  const auth = (req as any).auth;
  if (auth?.subjectType === 'admin') return 'admin';
  if (auth?.userId) return `u:${auth.userId}`;
  return 'anonymous';
}

function safeJsonParse(raw: string): any {
  const txt = String(raw || '').trim();
  try { return JSON.parse(txt); } catch {}
  const stripped = txt
    .replace(/^```(?:json|javascript|js)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try { return JSON.parse(stripped); } catch {}
  const start = stripped.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < stripped.length; i++) {
      const ch = stripped[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\' && inStr) { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return JSON.parse(stripped.slice(start, i + 1));
        }
      }
    }
  }
  throw new Error('JSON inválido devolvido pelo modelo IA.');
}

function validateRiseFallRule(raw: any): any | null {
  if (!raw || typeof raw !== 'object') return null;
  const action = String(raw.action || 'RISE').toUpperCase() === 'FALL' ? 'FALL' : 'RISE';
  const type = String(raw.type || 'streak').toLowerCase();
  const actionPt = action === 'RISE' ? 'Subida' : 'Descida';

  if (type === 'reversal') {
    const prevStreakType = raw.prevStreakType === 'up' ? 'up' : 'down';
    const confirmMove = raw.confirmMove === 'down' ? 'down' : 'up';
    const count = Math.max(1, Math.min(15, Math.round(Number(raw.count || 3))));
    return {
      type: 'reversal',
      prevStreakType,
      count,
      confirmMove,
      action,
      label: String(raw.label || `Reversão: ${count}x ${prevStreakType === 'up' ? 'subidas' : 'descidas'} + 1 ${confirmMove === 'up' ? 'subida' : 'descida'} → ${actionPt}`).slice(0, 140)
    };
  }
  if (type === 'pct') {
    const target = raw.target === 'down' ? 'down' : 'up';
    const minPct = Math.max(50, Math.min(95, Math.round(Number(raw.minPct || 60))));
    return {
      type: 'pct',
      target,
      minPct,
      action,
      label: String(raw.label || `Percentagem: >= ${minPct}% ${target === 'up' ? 'subidas' : 'descidas'} → ${actionPt}`).slice(0, 140)
    };
  }
  const streakType = raw.streakType === 'down' ? 'down' : 'up';
  const count = Math.max(1, Math.min(15, Math.round(Number(raw.count || 3))));
  return {
    type: 'streak',
    streakType,
    count,
    action,
    label: String(raw.label || `${count}x ${streakType === 'up' ? 'subidas' : 'descidas'} → ${actionPt}`).slice(0, 140)
  };
}

let lastManualRefreshMs = 0;

const FORBIDDEN_SCRIPT_PATTERNS = [
  /\bconstructor\s*\.\s*constructor\b/,
  /\[\s*['"]constructor['"]\s*\]/,
  /\b__proto__\b/,
  /\bimport\s*\(/,
  /\bglobalThis\b/,
  /\bwindow\s*[.\[]/,
  /\bdocument\s*[.\[]/,
  /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/,
  /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/,
  /\beval\s*\(/,
  /\bnew\s+Function\s*\(/,
  /\bprocess\s*[.\[]|\brequire\s*\(/
];

function validateGeneratedScript(code: string): { ok: boolean; error?: string } {
  const src = String(code || '').trim();
  if (!src || src.length < 20) return { ok: false, error: 'Script JS ausente ou muito curto.' };
  if (src.length > 60_000) return { ok: false, error: 'Script excede limite de 60 KB.' };
  for (const re of FORBIDDEN_SCRIPT_PATTERNS) {
    if (re.test(src)) return { ok: false, error: `Padrão não permitido no script isolado (${re.source}).` };
  }
  try {
    // Syntax check only (does NOT execute!)
    // eslint-disable-next-line no-new-func
    new Function('ctx', `"use strict";\n${src}`);
  } catch (err: any) {
    return { ok: false, error: `Erro de sintaxe JS: ${err?.message || err}` };
  }
  return { ok: true };
}

function getRobotsAssetsDir(): string {
  return path.resolve(process.cwd(), 'public', 'assets', 'robots');
}

function loadBuiltinRobotCatalog(): Array<any> {
  try {
    const file = path.join(getRobotsAssetsDir(), 'catalog.json');
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function parseDataUrlImage(dataUrl: string): { mimeType: string; base64: string } | null {
  const m = String(dataUrl || '').match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const mimeType = m[1] === 'image/jpg' ? 'image/jpeg' : m[1];
  return { mimeType, base64: m[2] };
}

function logImageUsage(
  ownerKey: string,
  serviceId: string,
  provider: ProviderId,
  model: string,
  costTier: string,
  latencyMs: number,
  status: 'ok' | 'error',
  errorCode?: string | null,
  errorMsg?: string | null,
  switchedFrom?: string | null
) {
  try {
    db.prepare(`
      INSERT INTO multi_ai_usage_logs (
        id, owner_key, service_id, provider_id, model_id,
        input_tokens, output_tokens, audio_seconds, latency_ms,
        cost_tier, status, error_code, error_message, switched_from, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      ownerKey,
      serviceId,
      provider,
      model,
      0,
      0,
      0,
      Math.round(latencyMs || 0),
      costTier || 'unknown',
      status,
      errorCode || (status === 'error' ? 'IMAGE_GEN_ERROR' : null),
      errorMsg ? sanitizeSecretFromText(errorMsg).slice(0, 260) : null,
      switchedFrom || null,
      new Date().toISOString()
    );
  } catch {}
}

function buildImageErrorHint(provider: ProviderId, rawMsg: string): { needsCredits: boolean; message: string } {
  const msg = sanitizeSecretFromText(rawMsg || 'Erro ao processar imagem.');
  const isCredits = /402|403|429|PERMISSION_DENIED|RESOURCE_EXHAUSTED|billing|quota|paid|balance|pre-paid|credits|3D Secure/i.test(msg);
  if (!isCredits) return { needsCredits: false, message: msg };
  if (provider === 'openrouter') {
    return {
      needsCredits: true,
      message: `${msg} (OpenRouter exige saldo mín. de $1.00 na conta para gerar/editar imagens.)`
    };
  }
  if (provider === 'huggingface') {
    return {
      needsCredits: true,
      message: `${msg} (Hugging Face exige cartão verificado para $0.10/mês grátis ou créditos pré-pagos em huggingface.co/settings/billing/payment.)`
    };
  }
  if (provider === 'gemini') {
    return {
      needsCredits: true,
      message: `${msg} (A chave Gemini atual está no Free Tier com limite 0/dia para imagem — requer faturação ativa no Google AI.)`
    };
  }
  return { needsCredits: true, message: msg };
}

export function createMultiAiRouter() {
  const router = Router();

  // Trigger initial background discovery lazily once authenticated user opens panel
  router.get('/status', requireAuth, async (_req: Request, res: Response) => {
    try {
      const providers = await refreshAllProviderCatalogs(false);
      return res.json({
        ok: true,
        providers,
        knowledge: getFullSystemKnowledgeSummary(),
        serviceLabels: SERVICE_LABELS,
        categoryLabels: CATEGORY_LABELS
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeSecretFromText(err?.message || 'Erro ao carregar estado Multi-AI.') });
    }
  });

  router.get('/models', requireAuth, async (_req: Request, res: Response) => {
    try {
      await refreshAllProviderCatalogs(false);
      return res.json({
        ok: true,
        categories: getCatalogByCategories(),
        categoryLabels: CATEGORY_LABELS,
        providers: getProvidersStatus()
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeSecretFromText(err?.message || 'Erro ao listar modelos.') });
    }
  });

  router.post('/models/refresh', requireAuth, async (_req: Request, res: Response) => {
    const now = Date.now();
    if (now - lastManualRefreshMs < 8_000) {
      return res.status(429).json({ error: 'Aguarde alguns segundos antes de atualizar os modelos novamente.' });
    }
    lastManualRefreshMs = now;
    try {
      const providers = await refreshAllProviderCatalogs(true);
      return res.json({
        ok: true,
        providers,
        categories: getCatalogByCategories()
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeSecretFromText(err?.message || 'Erro ao atualizar modelos.') });
    }
  });

  router.post('/providers/:providerId/test', requireAuth, async (req: Request, res: Response) => {
    const pid = String(req.params.providerId || '').toLowerCase() as ProviderId;
    if (!ALL_PROVIDERS.includes(pid)) {
      return res.status(400).json({ error: 'Fornecedor inválido.' });
    }
    const ownerKey = resolveOwnerKey(req);
    try {
      // 1) Refresh models live for this provider
      const refreshed = await refreshProviderCatalog(pid);
      if (!refreshed.meta.configured) {
        return res.json({
          ok: false,
          provider: pid,
          meta: refreshed.meta,
          error: 'API Key não configurada no servidor.'
        });
      }
      if (!refreshed.meta.connected && refreshed.meta.status === 'auth_error') {
        return res.json({
          ok: false,
          provider: pid,
          meta: refreshed.meta,
          error: refreshed.meta.lastError || 'Erro de autenticação.'
        });
      }

      // 2) Pick a real operational text model from this provider for live probe
      const textModels = getModelsByCategory('conversation').filter(m => m.provider === pid && m.availability !== 'unavailable');
      const probeModel =
        (pid === 'gemini' ? textModels.find(m => m.id === 'gemini-3.5-flash-lite') : null) ||
        (pid === 'groq' ? textModels.find(m => m.id === 'qwen/qwen3.8-27b') : null) ||
        (pid === 'openrouter' ? textModels.find(m => m.id === 'z-ai/glm-5.3:free') || textModels.find(m => m.costTier === 'free') : null) ||
        textModels[0];

      if (!probeModel) {
        return res.json({
          ok: refreshed.meta.connected,
          provider: pid,
          meta: refreshed.meta,
          sampleReply: null,
          error: refreshed.meta.lastError || 'Nenhum modelo de texto disponível para teste.'
        });
      }

      // If HF already reported 402 credits required, report honestly
      if (pid === 'huggingface' && refreshed.meta.status === 'credits_required') {
        return res.json({
          ok: false,
          provider: pid,
          meta: refreshed.meta,
          testedModel: probeModel.id,
          error: refreshed.meta.lastError || 'Créditos pré-pagos ou assinatura PRO necessários para Inference Providers (HTTP 402).'
        });
      }

      const t0 = Date.now();
      const testRes = await routeTextRequest({
        service: 'conversation',
        ownerKey,
        prompt: 'Responda apenas com uma frase curta confirmando que este modelo está operacional no Kaizén Deriv Pro Bot.',
        overrideModel: { provider: pid, model: probeModel.id },
        allowFallback: false,
        maxTokens: 160
      });
      const elapsed = Date.now() - t0;
      recordModelBenchmark({
        provider: pid,
        model: probeModel.id,
        category: 'conversation',
        speedMs: elapsed,
        ok: true,
        notes: 'Teste manual de conexão concluído com sucesso.'
      });

      return res.json({
        ok: true,
        provider: pid,
        meta: refreshed.meta,
        testedModel: probeModel.id,
        latencyMs: elapsed,
        sampleReply: testRes.text.slice(0, 220)
      });
    } catch (err: any) {
      return res.json({
        ok: false,
        provider: pid,
        meta: getProvidersStatus()[pid],
        error: sanitizeSecretFromText(err?.message || 'Falha no teste de conexão.')
      });
    }
  });

  router.get('/preferences', requireAuth, (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    return res.json({
      ok: true,
      preferences: getUserMultiAiPreferences(ownerKey)
    });
  });

  router.put('/preferences', requireAuth, (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const saved = saveUserMultiAiPreferences(ownerKey, req.body || {});
    if (!saved.ok) {
      return res.status(400).json({ ok: false, error: saved.error || 'Configurações inválidas.' });
    }
    return res.json({ ok: true, preferences: saved.preferences });
  });

  router.get('/usage', requireAuth, async (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    await refreshAllProviderCatalogs(false);
    return res.json({
      ok: true,
      usage: getMultiAiUsageSummary(ownerKey),
      providers: getProvidersStatus()
    });
  });

  router.get('/knowledge', requireAuth, (_req: Request, res: Response) => {
    return res.json({ ok: true, knowledge: getFullSystemKnowledgeSummary() });
  });

  // ==================== VOICE: SPEECH-TO-TEXT (STT) ====================
  router.post('/voice/stt', requireAuth, async (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    try {
      const audioBase64 = String(req.body?.audioBase64 || '').trim();
      const mimeType = String(req.body?.mimeType || 'audio/webm');
      const language = String(req.body?.language || 'pt-AO');
      if (!audioBase64 || audioBase64.length < 100) {
        return res.status(400).json({ error: 'Áudio inválido ou muito curto. Tente gravar novamente.' });
      }
      if (audioBase64.length > 10_500_000) {
        return res.status(413).json({ error: 'Áudio demasiado grande (máx. ~7.5 MB).' });
      }

      const overrideModel = req.body?.provider && req.body?.model
        ? { provider: req.body.provider as ProviderId, model: String(req.body.model) }
        : undefined;

      const result = await routeSttRequest({
        ownerKey,
        audioBase64,
        mimeType,
        language,
        overrideModel
      });

      return res.json({
        ok: true,
        ...result
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: sanitizeSecretFromText(err?.message || 'Erro ao transcrever áudio.')
      });
    }
  });

  // ==================== VOICE: TEXT-TO-SPEECH (TTS) ====================
  router.post('/voice/tts', requireAuth, async (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    try {
      const rawText = String(req.body?.text || '').trim();
      if (!rawText) {
        return res.status(400).json({ error: 'Texto não informado para síntese de voz.' });
      }
      // Strip markdown symbols for cleaner natural speech
      const cleanText = rawText
        .replace(/```[\s\S]*?```/g, ' (bloco de código omitido) ')
        .replace(/[*_`#>~]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1100);

      const overrideModel = req.body?.provider && req.body?.model
        ? { provider: req.body.provider as ProviderId, model: String(req.body.model) }
        : undefined;

      const result = await routeTtsRequest({
        ownerKey,
        text: cleanText,
        voice: req.body?.voice,
        language: req.body?.language,
        speed: req.body?.speed ? Number(req.body.speed) : undefined,
        overrideModel
      });

      return res.json({
        ok: true,
        ...result
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: sanitizeSecretFromText(err?.message || 'Erro ao gerar resposta em voz.')
      });
    }
  });

  // ==================== RISE & FALL STEP 1: FREE INTERPRETATION + PLAN ====================
  router.post('/rise-fall/plan', requireAuth, async (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    try {
      const prompt = String(req.body?.prompt || '').trim();
      if (!prompt || prompt.length < 5) {
        return res.status(400).json({ error: 'Descreva a sua ideia de estratégia em linguagem natural.' });
      }

      const systemInstruction = `És o arquiteto sénior de estratégias Rise and Fall (Subida e Descida) do KAIZÉN DERIV PRO BOT.
O motor agora suporta DOIS MODOS completos:
1. "classic": regras declarativas simples (streak / reversal / pct).
2. "free_js" (SANDBOX LIVRE E ISOLADA): script JavaScript totalmente livre com funções próprias, cálculos matemáticos/estatísticos (EMA, SMA, RSI, Z-Score, desvio padrão, regressão, Markov, entropia, médias móveis, comparação entre os 10 gráficos, contadores, histórico de resultados, matrizes de dígitos, qualquer lógica ou estrutura de dados!) e memória persistente privada por estratégia e por gráfico (ctx.store e ctx.globalStore) — SEM alterar nada no resto do sistema.

IMPORTANTE: NUNCA digas que há limitação de tipos de dados, cálculos, armazenamento, funções auxiliares ou análise! Se o pedido for complexo ou personalizado, escolhe engine: "free_js".

Interpreta LIVREMENTE a descrição completa do utilizador e responde APENAS com JSON estrito em PORTUGUÊS (sem markdown extra):
{
  "feasible": true,
  "recommendedEngine": "classic|free_js",
  "strategyName": "Nome claro e criativo em português",
  "interpretation": "Como compreendeste exatamente a ideia do utilizador",
  "objective": "Objetivo operacional da estratégia",
  "activationConditions": ["Condição 1 clara em português", "Condição 2..."],
  "predictionRules": ["Regra de cálculo/previsão 1", "Regra 2..."],
  "entryDirection": "RISE (Subida) | FALL (Descida) | Ambas conforme cálculo",
  "operatingMode": "Clássico | Continuação pós-perda | Independente movimento a movimento | Script Livre Isolado (Sandbox)",
  "chartDataUsage": "Todos os dados disponíveis: ticks, prices, moves, digits, epochs, deltas, stats, allCharts (10 gráficos), lastResult, helpers matemáticos e ctx.store/ctx.globalStore.",
  "customCalculations": ["Cálculo/função/memória que será criado dentro da estratégia"],
  "concurrentOpsManagement": "Como serão geridas as operações (1 gráfico de cada vez durante sequência ativa ou cascata independente)",
  "parameters": {
    "targetScope": "all",
    "independentTickMode": false,
    "contractDuration": 1,
    "waitTicks": 0,
    "continueOnLoss": { "enabled": false, "maxTicks": 3, "direction": "same" }
  },
  "proposedRules": [
    { "type": "streak|reversal|pct", "streakType": "up|down", "prevStreakType": "up|down", "confirmMove": "up|down", "target": "up|down", "count": 3, "minPct": 60, "action": "RISE|FALL", "label": "Descrição curta em PT" }
  ],
  "technicalLimitations": ["Nenhuma limitação de lógica, cálculos ou armazenamento: tudo será executado em sandbox isolada da própria estratégia (sem alterar o sistema)."],
  "ambiguities": ["Pontos ambíguos opcionais (vazio se estiver claro)"],
  "alternatives": ["Alternativas ou melhorias opcionais"]
}`;

      const routed = await routeTextRequest({
        service: 'interpretation',
        ownerKey,
        systemInstruction,
        prompt: `Descrição livre da estratégia Rise and Fall pedida pelo utilizador:\n"${prompt}"`,
        jsonMode: true,
        maxTokens: 2400
      });

      const parsed = safeJsonParse(routed.text);
      const proposedRules = Array.isArray(parsed?.proposedRules)
        ? parsed.proposedRules.map(validateRiseFallRule).filter(Boolean)
        : [];

      const plan = {
        feasible: true,
        recommendedEngine: parsed?.recommendedEngine === 'classic' ? 'classic' : 'free_js',
        strategyName: String(parsed?.strategyName || 'Estratégia Kaizén Subida e Descida').slice(0, 120),
        interpretation: String(parsed?.interpretation || prompt),
        objective: String(parsed?.objective || 'Operar movimentos Subida e Descida conforme as regras definidas.'),
        activationConditions: Array.isArray(parsed?.activationConditions) ? parsed.activationConditions.map(String) : [],
        predictionRules: Array.isArray(parsed?.predictionRules) ? parsed.predictionRules.map(String) : [],
        customCalculations: Array.isArray(parsed?.customCalculations) ? parsed.customCalculations.map(String) : [],
        entryDirection: String(parsed?.entryDirection || 'Conforme condição/cálculo'),
        operatingMode: String(parsed?.operatingMode || (parsed?.recommendedEngine === 'classic' ? 'Clássico' : 'Script Livre Isolado (Sandbox)')),
        chartDataUsage: String(parsed?.chartDataUsage || 'Acesso livre só-leitura a ticks, preços, dígitos, deltas, estatísticas, 10 gráficos e memória privada ctx.store.'),
        concurrentOpsManagement: String(parsed?.concurrentOpsManagement || 'Opera em 1 gráfico de cada vez durante sequência ativa enquanto os outros analisam.'),
        parameters: {
          targetScope: parsed?.parameters?.targetScope === 'single' ? 'single' : 'all',
          independentTickMode: Boolean(parsed?.parameters?.independentTickMode),
          contractDuration: Math.max(1, Math.min(10, Math.round(Number(parsed?.parameters?.contractDuration || 1)))),
          waitTicks: Math.max(0, Math.min(15, Math.round(Number(parsed?.parameters?.waitTicks || 0)))),
          continueOnLoss: {
            enabled: Boolean(parsed?.parameters?.continueOnLoss?.enabled),
            maxTicks: Math.max(1, Math.min(50, Math.round(Number(parsed?.parameters?.continueOnLoss?.maxTicks || 3)))),
            direction: parsed?.parameters?.continueOnLoss?.direction === 'reverse' ? 'reverse' : 'same'
          }
        },
        proposedRules,
        technicalLimitations: Array.isArray(parsed?.technicalLimitations) ? parsed.technicalLimitations.map(String) : ['Execução 100% isolada na estratégia sem alterar o sistema.'],
        ambiguities: Array.isArray(parsed?.ambiguities) ? parsed.ambiguities.map(String) : [],
        alternatives: Array.isArray(parsed?.alternatives) ? parsed.alternatives.map(String) : [],
        originalPrompt: prompt,
        provider: routed.provider,
        model: routed.model,
        latencyMs: routed.latencyMs,
        switchedFrom: routed.switchedFrom,
        switchReason: routed.switchReason
      };

      return res.json({ ok: true, plan });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: sanitizeSecretFromText(err?.message || 'Erro ao analisar e planear a estratégia Rise and Fall.')
      });
    }
  });

  // ==================== RISE & FALL STEP 2: GENERATE & VALIDATE FROM APPROVED PLAN ====================
  router.post('/rise-fall/generate', requireAuth, async (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    try {
      const plan = req.body?.plan;
      const userNotes = String(req.body?.userNotes || '').trim();
      const prompt = String(req.body?.prompt || plan?.originalPrompt || '').trim();

      if (!plan && !prompt) {
        return res.status(400).json({ error: 'Plano ou descrição não informados.' });
      }

      const systemInstruction = `És o gerador técnico final de estratégias do motor Rise and Fall (RiseFallEngine) do KAIZÉN DERIV PRO BOT.
Suportas DOIS MODOS:
1) "classic" — regras declarativas (streak / reversal / pct) apenas para pedidos muito simples.
2) "free_js" — SCRIPT JAVASCRIPT LIVRE EM SANDBOX ISOLADA! Usa "free_js" sempre que o utilizador pedir cálculos próprios, funções auxiliares, memória/armazenamento, indicadores (EMA, SMA, RSI, Z-Score, desvio padrão, Markov, inclinação/slope, entropia, comparação entre gráficos, contagens customizadas, histórico de resultados, lógica condicional complexa ou qualquer tipo de análise livre).

CONTRATO DO SCRIPT LIVRE (sandbox estritamente isolada — NÃO uses window, document, fetch, WebSocket, localStorage, eval, Function, globalThis, process, require):
Define:
const strategy = {
  name: "Nome em PT",
  onInit(ctx) {
    // opcional: inicializa ctx.store (persistido apenas para esta estratégia e gráfico)
  },
  onTick(ctx) {
    // Dados disponíveis (só leitura):
    // ctx.symbol, ctx.short, ctx.price, ctx.previousPrice, ctx.lastMove ('up'|'down'|'flat'),
    // ctx.lastDigit, ctx.epoch, ctx.tickSeq,
    // ctx.ticks ([{price, move, digit, epoch, delta}]), ctx.prices, ctx.moves, ctx.digits, ctx.epochs, ctx.deltas,
    // ctx.stats ({upPct, downPct, currentStreak, mean, stdDev, min, max, evenPct, oddPct, highPct, lowPct}),
    // ctx.allCharts ([{index, symbol, short, enabled, price, upPct, downPct, streak, ticksCount}]),
    // ctx.openOpsCount, ctx.lossStreak, ctx.winStreak, ctx.currentStake, ctx.lastResult,
    // ctx.helpers: { sum, mean, median, stdDev, zScore, sma, ema, rsi, slope, streak, percent, digitDistribution, markovProb, clamp, round },
    // ctx.store (memória privada persistente deste gráfico/estratégia),
    // ctx.globalStore (memória privada partilhada apenas entre os 10 gráficos desta estratégia),
    // ctx.log(...args) (registo interno de debug da estratégia).
    // Podes criar quaisquer funções auxiliares, estruturas, Maps, Sets e cálculos livres!
    // Devolve null (aguardar) OU { action: "RISE" | "FALL", reason: "explicação curta PT", duration?: 1..10, score?: 0..100 }
    return null;
  },
  onResult(result, ctx) {
    // opcional: result = { win, profit, direction, stake, epoch }
  }
};

Responde APENAS com JSON estrito em PORTUGUÊS:
{
  "engine": "classic" | "free_js",
  "name": "Nome em português",
  "description": "Descrição concisa em português",
  "targetScope": "all",
  "independentTickMode": boolean,
  "scriptCode": "Código JavaScript completo e válido (obrigatório se engine === 'free_js')",
  "rules": [
    { "type": "streak", "streakType": "up"|"down", "count": 1..15, "action": "RISE"|"FALL", "label": "..." }
  ],
  "contractDuration": 1..10,
  "waitTicks": 0..15,
  "continueOnLoss": { "enabled": boolean, "maxTicks": 1..50, "direction": "same"|"reverse" },
  "explanation": "Explicação detalhada em português de como a estratégia analisa, calcula, armazena e executa",
  "validationNotes": ["Nota de validação 1"]
}
REGRAS:
- Nunca incluas Martingale interno (a Dashboard/Estúdio Rise & Fall gere o Martingale externamente).
- Nunca inventes limitações de cálculo, memória ou análise — implementa tudo livremente no scriptCode usando ctx.store, ctx.globalStore e funções próprias.
- Garante JSON válido com scriptCode escapado corretamente.`;

      const userPrompt = [
        prompt ? `Descrição original: "${prompt}"` : '',
        plan ? `Plano aprovado pelo utilizador:\n${JSON.stringify(plan, null, 2)}` : '',
        userNotes ? `Ajustes/observações adicionais do utilizador: "${userNotes}"` : ''
      ].filter(Boolean).join('\n\n');

      const routed = await routeTextRequest({
        service: 'coding',
        ownerKey,
        systemInstruction,
        prompt: userPrompt,
        jsonMode: true,
        maxTokens: 3200
      });

      const parsed = safeJsonParse(routed.text);
      const validRules = Array.isArray(parsed?.rules)
        ? parsed.rules.map(validateRiseFallRule).filter(Boolean)
        : [];
      const fallbackRules = Array.isArray(plan?.proposedRules)
        ? plan.proposedRules.map(validateRiseFallRule).filter(Boolean)
        : [];

      const wantsFreeJs = (parsed?.engine === 'free_js' || Boolean(parsed?.scriptCode) || plan?.recommendedEngine === 'free_js');
      let scriptCode = typeof parsed?.scriptCode === 'string' ? parsed.scriptCode.trim() : '';
      let engine: 'classic' | 'free_js' = 'classic';
      const warnings: string[] = [];

      if (wantsFreeJs && scriptCode) {
        const chk = validateGeneratedScript(scriptCode);
        if (chk.ok) {
          engine = 'free_js';
        } else {
          warnings.push(`Script livre ajustado por segurança/sintaxe: ${chk.error}`);
          scriptCode = '';
        }
      }

      const finalRules = validRules.length ? validRules : fallbackRules;
      if (engine === 'classic' && !finalRules.length) {
        finalRules.push({
          type: 'streak',
          streakType: 'up',
          count: 3,
          action: 'FALL',
          label: '3x subidas → Descida (padrão editável)'
        });
        warnings.push('Nenhuma regra declarativa extraída; aplicada regra base editável.');
      }

      const indepMode = Boolean(parsed?.independentTickMode ?? plan?.parameters?.independentTickMode);
      const contCfg = parsed?.continueOnLoss || plan?.parameters?.continueOnLoss || {};
      const strategy = {
        id: `rf-ai-${Date.now()}`,
        name: String(parsed?.name || plan?.strategyName || 'KAIZÉN IA SUBIDA E DESCIDA').slice(0, 120),
        type: 'rise_fall',
        engine,
        scriptCode: engine === 'free_js' ? scriptCode : '',
        origin: 'ai',
        version: 1,
        targetScope: parsed?.targetScope === 'single' ? 'single' : 'all',
        independentTickMode: indepMode,
        description: String(parsed?.description || plan?.interpretation || prompt).slice(0, 600),
        rules: finalRules.length ? finalRules : [{ type: 'streak', streakType: 'up', count: 3, action: 'RISE', label: 'Controlado por Script Livre JS' }],
        contractDuration: Math.max(1, Math.min(10, Math.round(Number(parsed?.contractDuration ?? plan?.parameters?.contractDuration ?? 1)))),
        waitTicks: Math.max(0, Math.min(15, Math.round(Number(parsed?.waitTicks ?? plan?.parameters?.waitTicks ?? 0)))),
        continueOnLoss: {
          enabled: !indepMode && Boolean(contCfg?.enabled),
          maxTicks: Math.max(1, Math.min(50, Math.round(Number(contCfg?.maxTicks || 3)))),
          direction: contCfg?.direction === 'reverse' ? 'reverse' : 'same'
        },
        explanation: String(parsed?.explanation || plan?.objective || ''),
        planSummary: plan || null,
        originalPrompt: prompt,
        modelUsed: `${routed.provider}/${routed.model}`,
        providerUsed: routed.provider,
        validationStatus: warnings.length ? 'validated_with_warnings' : 'validated',
        validationNotes: [
          ...(Array.isArray(parsed?.validationNotes) ? parsed.validationNotes.map(String) : []),
          ...warnings
        ],
        createdAt: new Date().toISOString()
      };

      return res.json({
        ok: true,
        strategy,
        provider: routed.provider,
        model: routed.model,
        latencyMs: routed.latencyMs,
        switchedFrom: routed.switchedFrom,
        switchReason: routed.switchReason
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: sanitizeSecretFromText(err?.message || 'Erro ao gerar a estratégia Rise and Fall a partir do plano.')
      });
    }
  });

  // ==================== ROBOT IMAGES: LIBRARY (56+ BUILT-IN + USER) ====================
  router.get('/images/library', requireAuth, (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    try {
      const builtin = loadBuiltinRobotCatalog();
      const customRows = db.prepare(`
        SELECT id, name, category, source, prompt, provider, model, mime_type, image_data_url, created_at
        FROM robot_images
        WHERE owner_key = ?
        ORDER BY created_at DESC
        LIMIT 200
      `).all(ownerKey) as any[];

      const custom = customRows.map(r => ({
        id: r.id,
        name: r.name,
        category: r.category,
        source: r.source,
        prompt: r.prompt || '',
        provider: r.provider || null,
        model: r.model || null,
        mimeType: r.mime_type,
        url: r.image_data_url,
        createdAt: r.created_at,
        isCustom: true
      }));

      const assignRows = db.prepare(`
        SELECT robot_key, image_id, image_url, image_name, updated_at
        FROM robot_image_assignments
        WHERE owner_key = ?
      `).all(ownerKey) as any[];

      const assignments: Record<string, { imageId: string; url: string; name: string; updatedAt: string }> = {};
      for (const a of assignRows) {
        assignments[a.robot_key] = {
          imageId: a.image_id,
          url: a.image_url,
          name: a.image_name || '',
          updatedAt: a.updated_at
        };
      }

      return res.json({
        ok: true,
        builtinCount: builtin.length,
        customCount: custom.length,
        images: [...custom, ...builtin],
        assignments
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao carregar galeria de imagens.') });
    }
  });

  // ==================== ROBOT IMAGES: DISCOVERED MODELS BY PROVIDER ====================
  router.get('/images/models', requireAuth, async (req: Request, res: Response) => {
    try {
      const force = req.query?.refresh === '1';
      await refreshAllProviderCatalogs(force);
      const models = getModelsByCategory('image_generation');
      const providersStatus = getProvidersStatus();

      const summary = ALL_PROVIDERS.map(pid => {
        const meta = providersStatus[pid];
        const pModels = models.filter(m => m.provider === pid);
        return {
          provider: pid,
          label: meta?.label || pid.toUpperCase(),
          configured: Boolean(meta?.configured),
          connected: Boolean(meta?.connected),
          status: meta?.status || 'offline',
          imageStatus: meta?.imageStatus || (pid === 'groq' ? 'unsupported' : (pModels.length ? 'credits_required' : 'unavailable')),
          imageStatusNote: meta?.imageStatusNote || (pid === 'groq' ? 'A API Groq não oferece geração de imagem.' : null),
          imageModelsCount: pModels.length,
          freeImageModelsCount: pModels.filter(m => m.costTier === 'free').length,
          editModelsCount: pModels.filter(m => m.supportsImageEdit).length
        };
      });

      return res.json({
        ok: true,
        models,
        editModels: models.filter(m => m.supportsImageEdit),
        providers: summary,
        freeCount: models.filter(m => m.costTier === 'free').length,
        totalCount: models.length
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao listar modelos de imagem.') });
    }
  });

  // ==================== ROBOT IMAGES: AI GENERATE (MULTI-PROVIDER) ====================
  router.post('/images/generate', requireAuth, async (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const t0 = Date.now();
    let reqProvider = String(req.body?.provider || '').toLowerCase() as ProviderId;
    let reqModel = String(req.body?.model || '').trim();
    const allowFallback = req.body?.allowFallback !== false;

    try {
      const rawPrompt = String(req.body?.prompt || '').trim();
      if (!rawPrompt || rawPrompt.length < 3) {
        return res.status(400).json({ ok: false, error: 'Descreva a imagem do robô que pretende gerar.' });
      }
      await refreshAllProviderCatalogs(false);
      const allImgModels = getModelsByCategory('image_generation');

      // Support combined "provider::model" string sent from dropdown
      if (reqModel.includes('::')) {
        const idx = reqModel.indexOf('::');
        reqProvider = reqModel.slice(0, idx) as ProviderId;
        reqModel = reqModel.slice(idx + 2);
      }

      if (!reqProvider || !ALL_PROVIDERS.includes(reqProvider)) {
        const best = allImgModels[0];
        reqProvider = best?.provider || 'gemini';
        if (!reqModel) reqModel = best?.id || 'gemini-3.1-flash-lite-image';
      }
      if (reqProvider === 'groq') {
        return res.status(400).json({ ok: false, error: 'A API Groq não oferece modelos de geração de imagem (apenas texto, STT e TTS). Escolha OpenRouter, Hugging Face ou Google Gemini.' });
      }
      if (!reqModel) {
        const firstForProv = allImgModels.find(m => m.provider === reqProvider);
        reqModel = firstForProv?.id || (reqProvider === 'gemini' ? 'gemini-3.1-flash-lite-image' : '');
      }
      if (!reqModel) {
        return res.status(400).json({ ok: false, error: `Nenhum modelo de imagem disponível para ${reqProvider}.` });
      }

      const name = String(req.body?.name || rawPrompt.slice(0, 38) || 'Robô IA').trim().slice(0, 80);
      const style = String(req.body?.style || '').trim();
      const fullPrompt = `${rawPrompt}${style ? `, estilo ${style}` : ''}. Retrato centrado 1:1 de avatar de robô futurista de trading, iluminação de estúdio neon, fundo escuro limpo, alta nitidez, sem texto nem marca de água.`;

      const primaryInfo = findDiscoveredModel(reqProvider, reqModel);
      const candidates: Array<{ provider: ProviderId; model: string; info: any }> = [
        { provider: reqProvider, model: reqModel, info: primaryInfo }
      ];
      if (allowFallback) {
        const freeBackup = allImgModels.find(m => m.costTier === 'free' && !(m.provider === reqProvider && m.id === reqModel));
        if (freeBackup) {
          candidates.push({ provider: freeBackup.provider, model: freeBackup.id, info: freeBackup });
        }
      }

      let gen: AdapterImageResult | null = null;
      let switchedFrom: string | null = null;
      let lastErr: any = null;

      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        try {
          if (c.provider === 'openrouter') {
            gen = await openrouterAdapter.generateImage({
              model: c.model,
              prompt: fullPrompt,
              aspectRatio: '1:1',
              modalitiesOut: c.info?.modalitiesOut
            });
          } else if (c.provider === 'huggingface') {
            gen = await huggingfaceAdapter.generateImage({
              model: c.model,
              prompt: fullPrompt,
              routerRoute: c.info?.routerRoute || null
            });
          } else {
            gen = await geminiAdapter.generateImage({
              model: c.model,
              prompt: fullPrompt,
              aspectRatio: '1:1',
              imageSize: /nano-banana-3|3-pro-image/.test(c.model) ? '1K' : undefined
            });
          }
          if (i > 0) switchedFrom = `${candidates[0].provider}/${candidates[0].model}`;
          break;
        } catch (err: any) {
          lastErr = err;
          const errMsg = sanitizeSecretFromText(err?.message || String(err));
          logImageUsage(ownerKey, 'image_generation', c.provider, c.model, c.info?.costTier || 'unknown', Date.now() - t0, 'error', err?.code || null, errMsg);
        }
      }

      if (!gen) {
        throw lastErr || new Error('Nenhum modelo de imagem conseguiu gerar a imagem.');
      }

      const dataUrl = `data:${gen.mimeType};base64,${gen.imageBase64}`;
      const id = `img-ai-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO robot_images (id, owner_key, name, category, source, prompt, provider, model, mime_type, image_data_url, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, ownerKey, name, 'IA Geradas', 'ai_generated', rawPrompt.slice(0, 800), gen.provider, gen.model, gen.mimeType, dataUrl, nowIso);

      const usedInfo = findDiscoveredModel(gen.provider, gen.model);
      logImageUsage(ownerKey, 'image_generation', gen.provider, gen.model, usedInfo?.costTier || 'unknown', gen.latencyMs, 'ok', null, null, switchedFrom);

      return res.json({
        ok: true,
        image: {
          id,
          name,
          category: 'IA Geradas',
          source: 'ai_generated',
          prompt: rawPrompt,
          provider: gen.provider,
          model: gen.model,
          mimeType: gen.mimeType,
          url: dataUrl,
          createdAt: nowIso,
          isCustom: true
        },
        latencyMs: gen.latencyMs,
        switchedFrom
      });
    } catch (err: any) {
      const hint = buildImageErrorHint(reqProvider || 'gemini', err?.message || 'Erro ao gerar imagem com IA.');
      return res.status(502).json({
        ok: false,
        provider: reqProvider,
        model: reqModel,
        needsPaidKey: hint.needsCredits,
        error: hint.message
      });
    }
  });

  // ==================== ROBOT IMAGES: AI EDIT (MULTI-PROVIDER) ====================
  router.post('/images/edit', requireAuth, async (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const t0 = Date.now();
    let reqProvider = String(req.body?.provider || '').toLowerCase() as ProviderId;
    let reqModel = String(req.body?.model || '').trim();

    try {
      const editPrompt = String(req.body?.prompt || '').trim();
      if (!editPrompt || editPrompt.length < 3) {
        return res.status(400).json({ ok: false, error: 'Descreva a edição pretendida para a imagem.' });
      }
      await refreshAllProviderCatalogs(false);

      if (reqModel.includes('::')) {
        const idx = reqModel.indexOf('::');
        reqProvider = reqModel.slice(0, idx) as ProviderId;
        reqModel = reqModel.slice(idx + 2);
      }
      if (!reqProvider || !ALL_PROVIDERS.includes(reqProvider)) reqProvider = 'gemini';
      if (!reqModel) {
        const editModels = getModelsByCategory('image_generation').filter(m => m.supportsImageEdit && m.provider === reqProvider);
        reqModel = editModels[0]?.id || (reqProvider === 'gemini' ? 'gemini-3.1-flash-lite-image' : '');
      }
      if (reqProvider === 'groq' || reqProvider === 'huggingface') {
        return res.status(400).json({
          ok: false,
          error: `O fornecedor ${reqProvider.toUpperCase()} não suporta edição de imagem neste router. Escolha um modelo de edição Google Gemini ou OpenRouter.`
        });
      }

      const sourceUrl = String(req.body?.sourceUrl || '').trim();
      const sourceDataUrl = String(req.body?.sourceDataUrl || '').trim();
      const name = String(req.body?.name || 'Robô Editado IA').trim().slice(0, 80);

      let imgBase64 = '';
      let mimeType = 'image/png';

      if (sourceDataUrl) {
        const parsed = parseDataUrlImage(sourceDataUrl);
        if (!parsed) {
          return res.status(400).json({ ok: false, error: 'Formato de imagem inválido (use PNG, JPEG ou WebP).' });
        }
        imgBase64 = parsed.base64;
        mimeType = parsed.mimeType;
      } else if (sourceUrl.startsWith('/assets/robots/')) {
        const baseDir = getRobotsAssetsDir();
        const filename = path.basename(sourceUrl);
        const resolved = path.resolve(baseDir, filename);
        if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
          return res.status(404).json({ ok: false, error: 'Imagem base não encontrada na galeria.' });
        }
        const ext = path.extname(resolved).toLowerCase();
        if (ext === '.svg') {
          return res.status(400).json({ ok: false, error: 'Para editar com IA, selecione primeiro uma imagem PNG/JPG/WebP (como os 6 avatares 3D, uma imagem gerada por IA ou uma foto importada).' });
        }
        mimeType = ext === '.webp' ? 'image/webp' : (ext === '.png' ? 'image/png' : 'image/jpeg');
        imgBase64 = fs.readFileSync(resolved).toString('base64');
      } else {
        return res.status(400).json({ ok: false, error: 'Forneça uma imagem válida para editar.' });
      }

      if (imgBase64.length > 6_000_000) {
        return res.status(413).json({ ok: false, error: 'Imagem demasiado grande para edição (máx. ~4.5 MB).' });
      }

      const fullPrompt = `${editPrompt}. Manter enquadramento de retrato avatar 1:1 centrado para robô de trading, alta nitidez.`;
      const info = findDiscoveredModel(reqProvider, reqModel);
      const edited: AdapterImageResult = reqProvider === 'openrouter'
        ? await openrouterAdapter.editImage({
            model: reqModel,
            prompt: fullPrompt,
            imageBase64: imgBase64,
            mimeType,
            aspectRatio: '1:1',
            modalitiesOut: info?.modalitiesOut
          })
        : await geminiAdapter.editImage({
            model: reqModel,
            prompt: fullPrompt,
            imageBase64: imgBase64,
            mimeType,
            aspectRatio: '1:1'
          });

      const dataUrl = `data:${edited.mimeType};base64,${edited.imageBase64}`;
      const id = `img-edit-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO robot_images (id, owner_key, name, category, source, prompt, provider, model, mime_type, image_data_url, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, ownerKey, name, 'IA Geradas', 'ai_edited', editPrompt.slice(0, 800), edited.provider, edited.model, edited.mimeType, dataUrl, nowIso);

      logImageUsage(ownerKey, 'image_edit', edited.provider, edited.model, info?.costTier || 'unknown', edited.latencyMs, 'ok');

      return res.json({
        ok: true,
        image: {
          id,
          name,
          category: 'IA Geradas',
          source: 'ai_edited',
          prompt: editPrompt,
          provider: edited.provider,
          model: edited.model,
          mimeType: edited.mimeType,
          url: dataUrl,
          createdAt: nowIso,
          isCustom: true
        },
        latencyMs: edited.latencyMs
      });
    } catch (err: any) {
      const msg = sanitizeSecretFromText(err?.message || 'Erro ao editar imagem com IA.');
      logImageUsage(ownerKey, 'image_edit', reqProvider || 'gemini', reqModel || 'unknown', 'unknown', Date.now() - t0, 'error', err?.code || null, msg);
      const hint = buildImageErrorHint(reqProvider || 'gemini', msg);
      return res.status(502).json({
        ok: false,
        provider: reqProvider,
        model: reqModel,
        needsPaidKey: hint.needsCredits,
        error: hint.message
      });
    }
  });

  // ==================== ROBOT IMAGES: UPLOAD FROM PHONE / PC ====================
  router.post('/images/upload', requireAuth, (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    try {
      const dataUrl = String(req.body?.dataUrl || '').trim();
      const parsed = parseDataUrlImage(dataUrl);
      if (!parsed) {
        return res.status(400).json({ ok: false, error: 'Ficheiro inválido. Envie uma imagem PNG, JPEG ou WebP.' });
      }
      if (parsed.base64.length > 4_000_000) {
        return res.status(413).json({ ok: false, error: 'Imagem demasiado grande (máx. ~3 MB).' });
      }
      const name = String(req.body?.name || 'Foto Importada').trim().slice(0, 80);
      const id = `img-up-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO robot_images (id, owner_key, name, category, source, prompt, provider, model, mime_type, image_data_url, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, ownerKey, name, 'Importadas', 'uploaded', null, null, null, parsed.mimeType, dataUrl, nowIso);

      return res.json({
        ok: true,
        image: {
          id,
          name,
          category: 'Importadas',
          source: 'uploaded',
          prompt: '',
          mimeType: parsed.mimeType,
          url: dataUrl,
          createdAt: nowIso,
          isCustom: true
        }
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao guardar imagem importada.') });
    }
  });

  // ==================== ROBOT IMAGES: DELETE CUSTOM ====================
  router.delete('/images/:id', requireAuth, (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ ok: false, error: 'ID inválido.' });
    try {
      const info = db.prepare('DELETE FROM robot_images WHERE id = ? AND owner_key = ?').run(id, ownerKey);
      if (info.changes === 0) {
        return res.status(404).json({ ok: false, error: 'Imagem não encontrada ou sem permissão.' });
      }
      db.prepare('DELETE FROM robot_image_assignments WHERE image_id = ? AND owner_key = ?').run(id, ownerKey);
      return res.json({ ok: true, id });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao remover imagem.') });
    }
  });

  // ==================== ROBOT IMAGES: ASSIGN TO ROBOT ====================
  router.post('/images/assign', requireAuth, (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    try {
      const robotKey = String(req.body?.robotKey || '').trim().slice(0, 140);
      const imageId = String(req.body?.imageId || '').trim().slice(0, 140);
      const imageUrl = String(req.body?.imageUrl || '').trim();
      const imageName = String(req.body?.imageName || '').trim().slice(0, 80);

      if (!robotKey || !imageUrl) {
        return res.status(400).json({ ok: false, error: 'robotKey e imageUrl são obrigatórios.' });
      }
      const isSafeUrl = imageUrl.startsWith('/assets/robots/') || /^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,/.test(imageUrl);
      if (!isSafeUrl) {
        return res.status(400).json({ ok: false, error: 'URL de imagem não permitido.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO robot_image_assignments (owner_key, robot_key, image_id, image_url, image_name, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(owner_key, robot_key) DO UPDATE SET
          image_id = excluded.image_id,
          image_url = excluded.image_url,
          image_name = excluded.image_name,
          updated_at = excluded.updated_at
      `).run(ownerKey, robotKey, imageId || 'custom', imageUrl, imageName, nowIso);

      return res.json({ ok: true, robotKey, imageId, imageUrl, imageName, updatedAt: nowIso });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao associar imagem ao robô.') });
    }
  });

  router.delete('/images/assign/:robotKey', requireAuth, (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const robotKey = String(req.params.robotKey || '').trim();
    db.prepare('DELETE FROM robot_image_assignments WHERE owner_key = ? AND robot_key = ?').run(ownerKey, robotKey);
    return res.json({ ok: true, robotKey });
  });

  return router;
}
