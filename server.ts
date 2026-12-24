import express, { type Request, type Response, type NextFunction } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IS_VERCEL = Boolean(process.env.VERCEL);
import {
  db,
  DB_RUNTIME_INFO,
  initDatabase,
  liftExpiredBans,
  cleanupInactiveDerivCredentials,
  upsertUserStrategyRecord
} from './server/db.ts';
import {
  createApiRouter,
  requireAuth,
  requireAdmin,
  resolveAuth,
  buildQuotaInfo,
  getClientIp,
  FREE_AI_STRATEGY_LIMIT
} from './server/routes.ts';
import {
  isEmailProviderConfigured,
  isSmsProviderConfigured
} from './server/notifications.ts';
import { APP_VERSION_INFO } from './src/version.ts';
import { createMultiAiRouter } from './server/multi-ai/routes.ts';
import { createForexRouter } from './server/forex/routes.ts';
import { routeTextRequest } from './server/multi-ai/router.ts';
import type { ServiceId } from './server/multi-ai/types.ts';

dotenv.config();
initDatabase();
liftExpiredBans();
cleanupInactiveDerivCredentials(7);

// Processo automático periódico: desbloqueia bans expirados e limpa credenciais API após 7 dias sem login (apenas servidor persistente)
if (!IS_VERCEL) {
  const maintenanceTimer = setInterval(() => {
    try {
      liftExpiredBans();
      cleanupInactiveDerivCredentials(7);
    } catch (e) {
      console.error('[Maintenance Job Error]:', e);
    }
  }, 15 * 60 * 1000);
  if (typeof maintenanceTimer.unref === 'function') maintenanceTimer.unref();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const isNginxFrontingPort = Boolean(process.env.NGINX_PORT && process.env.PORT && process.env.NGINX_PORT === process.env.PORT);
const PORT = (process.env.NODE_ENV !== 'production' || isNginxFrontingPort)
  ? (Number(process.env.DEFAULT_APP_PORT) || 3000)
  : (Number(process.env.PORT) || 3000);
const aiGenerationLocks = new Set<string>();
const aiRateLimitWindowMs = 60_000;
const aiRateLimitMaxRequests = 25;
const aiRateBuckets = new Map<string, number[]>();
const aiRequestDedupe = new Map<string, { status: 'pending' | 'done'; payload?: any; ts: number }>();

function cleanupAiDedupe() {
  const now = Date.now();
  if (aiRequestDedupe.size <= 300 && now % 7 !== 0) return;
  for (const [k, v] of aiRequestDedupe.entries()) {
    if (now - v.ts > 45_000) aiRequestDedupe.delete(k);
  }
}

function getDedupeKey(auth: any, endpoint: string, requestId: unknown): string | null {
  const rid = typeof requestId === 'string' ? requestId.trim().slice(0, 120) : '';
  if (!rid) return null;
  const actor = auth?.userId ? `u:${auth.userId}` : 'admin';
  return `${actor}:${endpoint}:${rid}`;
}

function sanitizePromptForAi(text: string): string {
  return String(text || '')
    .replace(/pat_[a-zA-Z0-9_\-]+/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[a-zA-Z0-9_\-\.]+/gi, 'Bearer [REDACTED]');
}

function isAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
}

let cachedAiClient: GoogleGenAI | null = null;
function getAiClient(): GoogleGenAI {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    const err = new Error('Serviço Kaizén IA não configurado neste servidor (GEMINI_API_KEY ausente).');
    (err as any).code = 'AI_NOT_CONFIGURED';
    (err as any).statusCode = 503;
    throw err;
  }
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' }
      }
    });
  }
  return cachedAiClient;
}

function isNonRetryableAiError(err: any): boolean {
  const status = Number(err?.status || err?.statusCode || 0);
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code === 'AI_NOT_CONFIGURED' ||
    code === 'CLIENT_ABORTED' ||
    err?.name === 'AbortError' ||
    status === 400 ||
    status === 401 ||
    status === 403 ||
    /API key not valid|API_KEY_INVALID|GEMINI_API_KEY|CLIENT_ABORTED/i.test(msg)
  );
}

function classifyAiError(err: any): { status: number; code: string; message: string } {
  const rawMsg = String(err?.message || err || 'Erro desconhecido na IA.');
  const cleanMsg = rawMsg.replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]');
  if (err?.code === 'CLIENT_ABORTED' || err?.name === 'AbortError') {
    return {
      status: 499,
      code: 'CLIENT_ABORTED',
      message: 'Pedido cancelado pelo utilizador ou ligação encerrada.'
    };
  }
  if (err?.code === 'AI_NOT_CONFIGURED' || /API key not valid|GEMINI_API_KEY|API_KEY_INVALID/i.test(rawMsg)) {
    return {
      status: 503,
      code: 'AI_NOT_CONFIGURED',
      message: 'Kaizén IA temporariamente indisponível: chave GEMINI_API_KEY não configurada ou inválida no servidor.'
    };
  }
  if (err?.status === 429 || /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg)) {
    return {
      status: 429,
      code: 'AI_RATE_LIMITED',
      message: 'Limite momentâneo de requisições da IA atingido. Aguarde alguns segundos e tente novamente.'
    };
  }
  if (/timeout|ETIMEDOUT|ABORT_ERR/i.test(rawMsg)) {
    return {
      status: 504,
      code: 'AI_TIMEOUT',
      message: 'Tempo limite esgotado ao aguardar resposta dos modelos Gemini. Tente novamente.'
    };
  }
  return {
    status: Number(err?.statusCode) >= 400 && Number(err?.statusCode) < 600 ? Number(err.statusCode) : 502,
    code: 'AI_UPSTREAM_ERROR',
    message: 'Falha momentânea na comunicação com os modelos Gemini: ' + cleanMsg.slice(0, 180)
  };
}

function aiRateLimiter(req: Request, res: Response, next: NextFunction) {
  const key = req.auth?.userId ? `u:${req.auth.userId}` : `ip:${getClientIp(req)}`;
  const now = Date.now();
  const hits = (aiRateBuckets.get(key) || []).filter(ts => now - ts < aiRateLimitWindowMs);
  if (hits.length >= aiRateLimitMaxRequests) {
    return res.status(429).json({
      code: 'AI_RATE_LIMITED',
      error: 'Muitos pedidos à Kaizén IA em sequência. Aguarde alguns segundos antes de continuar.'
    });
  }
  hits.push(now);
  aiRateBuckets.set(key, hits);
  if (aiRateBuckets.size > 2000) {
    for (const [k, v] of aiRateBuckets.entries()) {
      if (!v.length || now - v[v.length - 1] >= aiRateLimitWindowMs) aiRateBuckets.delete(k);
    }
  }
  return next();
}

app.use(express.json({ limit: '12mb' }));

// Cabeçalhos de segurança HTTP (compatível com preview em iframe e acesso direto Desktop/Android)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  next();
});

// Bloqueia acesso HTTP direto a ficheiros sensíveis, backups, scripts de servidor e base de dados
app.use((req: Request, res: Response, next: NextFunction) => {
  const p = req.path.toLowerCase();
  if (
    p.startsWith('/.env') ||
    p.startsWith('/.git') ||
    p.startsWith('/.backup') ||
    p.startsWith('/data') ||
    p.startsWith('/server') ||
    p.startsWith('/supabase') ||
    p.startsWith('/node_modules') ||
    p === '/package.json' ||
    p === '/package-lock.json' ||
    p === '/tsconfig.json' ||
    p === '/bun.lock' ||
    p === '/walkthrough.md' ||
    p === '/test-parceled.js' ||
    p.startsWith('/0026') ||
    p === '/win' ||
    p.endsWith('.sqlite') ||
    p.endsWith('.sqlite-wal') ||
    p.endsWith('.sqlite-shm')
  ) {
    return res.status(403).json({ error: 'Acesso proibido.' });
  }
  return next();
});

// Endpoints públicos de versão e diagnóstico seguro (sem exposição de segredos)
app.get('/api/version', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.json(APP_VERSION_INFO);
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  let googleConfigured = Boolean(process.env.FIREBASE_PROJECT_ID);
  if (!googleConfigured) {
    try {
      googleConfigured = fs.existsSync(path.resolve(process.cwd(), 'firebase-applet-config.json'));
    } catch (_) {}
  }
  let databaseOk = false;
  let tableCount = 0;
  try {
    const row = db.prepare("SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get() as { cnt?: number } | undefined;
    tableCount = Number(row?.cnt || 0);
    databaseOk = tableCount > 0;
  } catch (_) {}
  return res.json({
    ok: true,
    ...APP_VERSION_INFO,
    environment: process.env.NODE_ENV === 'production' ? 'production' : 'development',
    runtime: IS_VERCEL ? 'vercel-serverless' : 'node-server',
    databaseOk,
    databaseTables: tableCount,
    databaseEphemeral: DB_RUNTIME_INFO.ephemeral,
    aiConfigured: isAiConfigured(),
    emailConfigured: isEmailProviderConfigured(),
    smsConfigured: isSmsProviderConfigured(),
    googleConfigured,
    timestamp: new Date().toISOString()
  });
});

app.use('/api', createApiRouter());
app.use('/api/multi-ai', createMultiAiRouter());
app.use('/api/forex', createForexRouter());

// Prompt de Conhecimento Técnico Completo do Deriv Pro Bot
const DERIV_BOT_SYSTEM_PROMPT = `Você é o Kaizén (Kaizén AI), a inteligência artificial estrategista sênior oficial interna do Deriv Pro Bot.
Você é uma inteligência artificial analítica, objetiva, amigável e especialista nos mercados sintéticos da Deriv.

REGRA DE OURO INVIOLÁVEL:
"A IA pode PROPOR. O MOTOR decide se pode EXECUTAR."
A IA nunca envia ordens diretamente para a corretora nem controla WebSockets de execução. O motor é a autoridade máxima de saldo, limites de risco (Stop Win, Stop Loss, Max Trades), stake e cooldown.

DIRETRIZ DE COMUNICAÇÃO DO KAIZÉN:
- Seja DIRETO, CONCISO, PRÁTICO e OBJETIVO.
- Evite respostas gigantescas, textos excessivamente prolixos ou enrolação.
- Estruture respostas em 2 a 3 parágrafos curtos ou tópicos essenciais.
- Use emojis explicativos e terminologia oficial do Deriv Pro Bot.

CONHECIMENTO DO APLICATIVO:
1. MERCADOS SINTÉTICOS SUPORTADOS:
   - Volatilidade padrão (2s por tick): R_10, R_25, R_50, R_75, R_100
   - Volatilidade 1s (1 tick por segundo): 1HZ10V, 1HZ25V, 1HZ50V, 1HZ75V, 1HZ100V

2. CONTRATOS DERIV SUPORTADOS:
   - DIGITOVER: ganha se o último dígito for estritamente MAIOR que a barreira (0 a 8). Duração: 1-10 ticks.
   - DIGITUNDER: ganha se o último dígito for estritamente MENOR que a barreira (1 a 9). Duração: 1-10 ticks.
   - DIGITDIFF: ganha se o último dígito for DIFERENTE da barreira (0 a 9). Duração: 1-10 ticks.
   - DIGITMATCH: ganha se o último dígito for IGUAL à barreira (0 a 9). Payout alto (~900%). Duração: 1-10 ticks.
   - DIGITEVEN: ganha com dígito par (0, 2, 4, 6, 8). Duração: 1-10 ticks.
   - DIGITODD: ganha com dígito ímpar (1, 3, 5, 7, 9). Duração: 1-10 ticks.
   - CALL: sobe (alta do preço). Duração mínima: 5 ticks.
   - PUT: desce (baixa do preço). Duração mínima: 5 ticks.

3. DUAS TELAS OPERACIONAIS SEPARADAS:
   - DASHBOARD: opera no mercado selecionado no topo (ctx.market), duration de 1 a 10 ticks. O script analisa percentagens recentes (ctx.digitPercentages) e dígitos.
   - HÍBRIDA DASH: opera com até 10 gráficos simultâneos (V10, V25, V50, V75, V100, V10 1s, V25 1s, V50 1s, V75 1s, V100 1s), sendo os 5 primeiros estendidos e os outros 5 encurtados por padrão (expansíveis individualmente). O utilizador liga/desliga qualquer gráfico diretamente no painel (não é necessário limitar graphCount na criação). Cada gráfico ativo possui seu WebSocket independente; a estratégia analisa ctx.graphs / ctx.markets e decide onde entrar.

4. REGRAS DO MOTOR & COOLDOWN VIRTUAL:
   - Cooldown EDITÁVEL na Híbrida Dash (padrão 5s, mas pode ser desativado "Não usar = 0s" ou ajustado para N segundos pelo utilizador).
   - O resultado de cada operação aparece IMEDIATAMENTE antes do cooldown iniciar.
   - Durante o cooldown ativo na Híbrida, o robô realiza entradas VIRTUAIS apenas para telemetria em SMS (nunca alteram saldo real, histórico real nem o Martingale real). Estratégias Híbridas recebem esses dados em ctx.virtualTrades, ctx.virtualStats, ctx.cooldownVirtualHistory e ctx.graphs[i].virtualTrades / virtualStats caso queiram considerá-los na análise.
   - MARTINGALE UNIVERSAL CONTROLADO EXCLUSIVAMENTE PELA DASHBOARD:
     * O sistema suporta Martingale livre sem teto de fator fixo: Multiplicador livre (qualquer valor >= 1.01, ex: 1.4x, 2.2x, 3.0x), Parcelado em N etapas (2, 3, 4+ etapas — máquina de estados recoveryActive/recoveryDebt/recoveryWins/recoveryStep que NÃO reseta na 1ª vitória, só após quitar toda a dívida e completar as N parcelas), Recuperação Exata pelo Payout (target_recovery), Acumulado + Lucro Alvo (accumulated_recovery), Fibonacci, Anti-Martingale (Soros), Sequência personalizada (ex: 1,1.8,3.2,6), Fórmulas matemáticas seguras e Biblioteca Universal compartilhada.
     * REGRA ABSOLUTA: Nenhuma estratégia deve implementar ou usar Martingale interno (modo strategy foi permanentemente desativado). Todo cálculo financeiro de Martingale, recuperação de perdas e multiplicação de stake é controlado 100% pelos parâmetros da Dashboard e pelo Motor Universal de Martingale. Nos scripts gerados, defina sempre management.martingale.mode = "dashboard" e envie sempre a stake base configurada em ctx.parameters.stake (sem multiplicar manualmente no script).

5. PADRÃO UNIFICADO DE ESTRATÉGIAS JAVASCRIPT:
   const strategy = {
     name: "...",
     config: {
       type: "dashboard" ou "hybrid",
       parameters: { stake: { type: "number", default: 0.35 }, ... },
       management: {
         martingale: {
           mode: "dashboard",
           type: "none"
         }
       },
       payoutBook: { ... },
       markets: ["R_10", ...]
     },
     state: { ... },
     onStart(ctx) {},
     onTick(tick, ctx) {},
     onTrade(result, ctx) {},
     onStop(ctx) {}
   };
   Em onTick, dispara compras sempre com a stake base (o Motor Universal da Dashboard aplica o Martingale escolhido pelo utilizador):
   buy({
     market: tick.market,
     contract_type: "DIGITOVER",
     barrier: 1,
     duration: 1,
     duration_unit: "t",
     amount: Number(ctx.parameters.stake || 0.35)
   });
   Para pausas de segurança contra sequências de perdas: pause(segundos);
`;

const AI_MODEL_CHAIN = ['gemini-3.5-flash-lite'] as const;
const aiModelCooldownUntil = new Map<string, number>();

function markAiModelUnhealthy(model: string, err: any) {
  const status = Number(err?.status || err?.statusCode || 0);
  const msg = String(err?.message || '');
  if (/PerDay|GenerateRequestsPerDay/i.test(msg)) {
    aiModelCooldownUntil.set(model, Date.now() + 30 * 60_000);
    return;
  }
  if (status === 503 || status === 429 || /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|Timeout|ETIMEDOUT/i.test(msg)) {
    aiModelCooldownUntil.set(model, Date.now() + 15_000);
  }
}

function getOrderedHealthyModels(): string[] {
  return [...AI_MODEL_CHAIN];
}

function extractGeminiResponseText(res: any): string {
  if (!res) return '';
  if (typeof res.text === 'string' && res.text) return res.text;
  const parts = res?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('');
  }
  return '';
}

function buildAiModelConfig(_model: string, options: { systemInstruction?: string; responseMimeType?: string } = {}) {
  const config: any = {};
  if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
  if (options.responseMimeType) config.responseMimeType = options.responseMimeType;
  config.thinkingConfig = {
    thinkingLevel: ThinkingLevel.MINIMAL
  };
  return config;
}

function withTimeoutPromise<T>(promise: Promise<T>, ms: number, label = 'Timeout na IA', signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      const abortErr = new Error('CLIENT_ABORTED');
      (abortErr as any).code = 'CLIENT_ABORTED';
      return reject(abortErr);
    }
    const onAbort = () => {
      clearTimeout(timer);
      const abortErr = new Error('CLIENT_ABORTED');
      (abortErr as any).code = 'CLIENT_ABORTED';
      reject(abortErr);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(label));
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      val => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(val); },
      err => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(err); }
    );
  });
}

function unwrapParsedAiObject(val: any): any {
  if (Array.isArray(val)) {
    const firstObj = val.find(item => item && typeof item === 'object' && !Array.isArray(item));
    return firstObj || val[0];
  }
  return val;
}

function extractAndParseAiJson(rawText: string): any {
  const txt = String(rawText || '').trim();
  if (!txt) throw new Error('Resposta vazia da IA.');
  try {
    return unwrapParsedAiObject(JSON.parse(txt));
  } catch (_) {}
  const stripped = txt
    .replace(/^```(?:json|javascript|js)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return unwrapParsedAiObject(JSON.parse(stripped));
  } catch (_) {}
  // Balanced brace extraction in case model emitted leading/trailing prose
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
          const candidate = stripped.slice(start, i + 1);
          return unwrapParsedAiObject(JSON.parse(candidate));
        }
      }
    }
  }
  throw new Error('JSON inválido retornado pelo modelo Gemini.');
}

function validateGeneratedStrategyCode(rawCode: string, strategyName = 'Estratégia IA'): { ok: boolean; code: string; error?: string } {
  const cleaned = String(rawCode || '')
    .replace(/^```(?:javascript|js)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .replace(/mode\s*:\s*["']strategy["']/g, 'mode: "dashboard"')
    .trim();
  if (!cleaned || !cleaned.includes('onTick')) {
    return { ok: false, code: cleaned, error: 'Código JS sem manipulador onTick().' };
  }
  if (/\b(?:fetch|WebSocket|XMLHttpRequest)\b/.test(cleaned)) {
    return { ok: false, code: cleaned, error: 'Código JS contém API externa proibida.' };
  }
  try {
    const safeName = String(strategyName || 'Estratégia IA').replace(/"/g, '\\"');
    const factory = new Function(
      'console',
      'buy',
      'pause',
      `"use strict";\n${cleaned}\nif (typeof strategy !== 'undefined' && strategy !== null) return strategy;\nreturn { name: "${safeName}", onStart: typeof onStart === 'function' ? onStart : null, onTick: typeof onTick === 'function' ? onTick : null, onTrade: typeof onTrade === 'function' ? onTrade : null, onStop: typeof onStop === 'function' ? onStop : null };`
    );
    const noop = () => {};
    const inst = factory({ log: noop, info: noop, warn: noop, error: noop }, noop, noop);
    if (!inst || typeof inst.onTick !== 'function') {
      return { ok: false, code: cleaned, error: 'Objeto strategy sem função onTick().' };
    }
    if (inst.config && typeof inst.config === 'object') {
      if (inst.config.parameters && typeof inst.config.parameters === 'object') {
        delete inst.config.parameters.martingale;
        delete inst.config.parameters.martingaleFactor;
        delete inst.config.parameters.martingale_factor;
      }
      if (inst.config.management && typeof inst.config.management === 'object') {
        inst.config.management.martingale = { mode: 'dashboard', type: 'none' };
      }
    }
    return { ok: true, code: cleaned };
  } catch (err: any) {
    return { ok: false, code: cleaned, error: err?.message || 'Erro de sintaxe JavaScript.' };
  }
}

function attachSafeAbort(req: Request, res: Response, abortCtrl: AbortController, onDisconnect?: () => void) {
  const triggerAbort = () => {
    if (!res.writableEnded && (req.destroyed || req.aborted || res.socket?.destroyed)) {
      if (!abortCtrl.signal.aborted) abortCtrl.abort();
      if (onDisconnect) onDisconnect();
    }
  };
  req.on('aborted', () => {
    if (!abortCtrl.signal.aborted) abortCtrl.abort();
    if (onDisconnect) onDisconnect();
  });
  res.on('close', triggerAbort);
}

// Função geradora com roteamento Multi-AI, resiliência, timeout estrito e fallback Gemini
async function generateAiContent(options: {
  contents: string;
  systemInstruction?: string;
  responseMimeType?: string;
  signal?: AbortSignal;
  service?: Exclude<ServiceId, 'stt' | 'tts' | 'image_generation' | 'image_edit'>;
  ownerKey?: string;
}) {
  // 1. Tenta primeiro o KAIZÉN AI ROUTER (respeitando a seleção por serviço do utilizador)
  try {
    const routed = await routeTextRequest({
      service: options.service || 'conversation',
      ownerKey: options.ownerKey || 'admin',
      systemInstruction: options.systemInstruction,
      prompt: options.contents,
      jsonMode: options.responseMimeType === 'application/json',
      signal: options.signal
    });
    if (routed.text && routed.text.trim()) {
      const label = routed.provider === 'gemini' ? routed.model : `${routed.provider}/${routed.model}`;
      return { text: routed.text, model: label };
    }
  } catch (routerErr: any) {
    if (routerErr?.code === 'CLIENT_ABORTED' || routerErr?.name === 'AbortError' || options.signal?.aborted) {
      throw routerErr;
    }
    console.warn(`[Kaizén Router] Fallback para Gemini nativo (${options.service || 'conversation'}):`, String(routerErr?.message || routerErr).slice(0, 140));
  }

  // 2. Continuidade segura com o motor Google Gemini nativo existente
  const aiClient = getAiClient();
  let lastError: any = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    if (options.signal?.aborted) {
      const e = new Error('CLIENT_ABORTED');
      (e as any).code = 'CLIENT_ABORTED';
      throw e;
    }
    if (attempt > 0) {
      const backoffMs = attempt === 1 ? 750 : 1750;
      await new Promise(r => setTimeout(r, backoffMs));
    }
    const candidateModels = getOrderedHealthyModels();
    for (const model of candidateModels) {
      if (options.signal?.aborted) {
        const e = new Error('CLIENT_ABORTED');
        (e as any).code = 'CLIENT_ABORTED';
        throw e;
      }
      try {
        const config = buildAiModelConfig(model, options);
        const timeoutMs = 26000;
        const res = await withTimeoutPromise(
          aiClient.models.generateContent({
            model,
            contents: options.contents,
            config
          }),
          timeoutMs,
          `Timeout (${Math.round(timeoutMs / 1000)}s) no modelo ${model}`,
          options.signal
        );

        const extractedText = extractGeminiResponseText(res);
        if (extractedText && extractedText.trim()) {
          aiModelCooldownUntil.delete(model);
          return { text: extractedText, model };
        }
        throw new Error(`Resposta vazia retornada pelo modelo ${model}`);
      } catch (err: any) {
        lastError = err;
        markAiModelUnhealthy(model, err);
        console.warn(`[AI Server] Tentativa (tentativa ${attempt + 1}) no modelo ${model} falhou: ${err.message?.slice(0, 120)}.`);
        if (isNonRetryableAiError(err)) {
          throw err;
        }
      }
    }
  }

  throw lastError || new Error('Não foi possível obter resposta dos modelos de IA na nuvem.');
}

// Helper para registar perguntas no chat do Kaizén para relatórios administrativos
function logAiChatQuestion(auth: any, question: string, answerText: string, model: string) {
  if (!auth || auth.subjectType !== 'user' || !auth.userId) return;
  try {
    const u = auth.user;
    db.prepare(`
      INSERT INTO ai_chat_logs (id, user_id, user_email, user_name, question, answer_summary, model, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      auth.userId,
      u?.email || null,
      u?.name || null,
      question.slice(0, 800),
      String(answerText || '').trim().slice(0, 600),
      model || null,
      new Date().toISOString()
    );
  } catch (e) {
    console.warn('[AI Chat Log Error]:', e);
  }
}

// 1. ENDPOINT: PERGUNTAR À IA (/api/ai/ask) COM SUPORTE A STREAMING EM TEMPO REAL
app.post('/api/ai/ask', requireAuth, aiRateLimiter, async (req: Request, res: Response) => {
  const abortCtrl = new AbortController();
  let clientClosed = false;
  attachSafeAbort(req, res, abortCtrl, () => {
    clientClosed = true;
  });

  try {
    const auth = req.auth!;
    const isAdmin = auth.subjectType === 'admin';
    const rawQ = req.body?.question;
    const { stream, history } = req.body;
    const question = sanitizePromptForAi(rawQ || '');
    if (!question || typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({ error: 'Pergunta não informada.' });
    }

    const aiClient = getAiClient();

    let quotaInfo = buildQuotaInfo(null, true);
    if (!isAdmin && auth.userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(auth.userId) as any;
      quotaInfo = buildQuotaInfo(freshUser, false);
    }

    const quotaContextLine = quotaInfo.unlimited
      ? 'COTA DO UTILIZADOR: Acesso ILIMITADO à criação de estratégias.'
      : `COTA DO UTILIZADOR PARA CRIAÇÃO DE ESTRATÉGIAS: Usadas ${quotaInfo.used} de ${quotaInfo.limit} (Restantes: ${quotaInfo.remaining}).${!quotaInfo.canGenerate ? ' LIMITE DE CRIAÇÃO ATINGIDO — chat informativo apenas para dúvidas e conceitos. NÃO gere código js_code nem crie/oferte estratégia nova; se o utilizador pedir para gerar estratégia, informe educadamente que o limite foi atingido e que pode solicitar aumento à administração.' : ''}`;

    const historyBlock = Array.isArray(history) && history.length
      ? `\nHISTÓRICO RECENTE DA CONVERSA:\n${history.slice(-6).map((h: any) => `${h.role === 'assistant' ? 'Kaizén' : 'Usuário'}: ${String(h.text || '').slice(0, 400)}`).join('\n')}\n`
      : '';

    const prompt = `${historyBlock}CONTEXTO DE CONTA:
${quotaContextLine}

Pergunta atual do usuário sobre o Deriv Pro Bot:
"${question.trim()}"

REGRAS OBRIGATÓRIAS DE RESPOSTA DO KAIZÉN:
1. Seja DIRETO, CONCISO e OBJETIVO (no máximo 2 ou 3 parágrafos curtos ou tópicos essenciais).
2. Não faça introduções vazias nem gere textos longos ou prolixos.
3. Responda com clareza imediata e use emojis explicativos pertinentes.
4. Baseie-se estritamente na arquitetura real do Deriv Pro Bot.
5. Se o usuário perguntar quantas estratégias ainda pode criar ou sobre o seu limite, informe exatamente os números da COTA acima.
6. REGRA OBRIGATÓRIA DE CRIAÇÃO DE ESTRATÉGIA NO CHAT:
   - Se o usuário ainda tiver cota disponível (${quotaInfo.canGenerate ? 'SIM' : 'NÃO'}): sempre que a pergunta tiver relação com estratégias OU sempre que você sugerir/descrever qualquer estratégia na resposta, NO FIM da resposta pergunte explicitamente se deseja que você já crie e guarde essa estratégia agora (ex.: "✨ Deseja que eu já crie e guarde essa estratégia para você agora? Responda **Sim**!").
   - Se o usuário já atingiu o limite (${!quotaInfo.canGenerate ? 'SIM' : 'NÃO'}), responda normalmente a quaisquer dúvidas ou conceitos do sistema sem bloquear o chat, mas NUNCA gere scripts js_code completos de estratégia nem ofereça criação de estratégia.
   - Se a pergunta for puramente técnica/informativa sem relação com criar ou sugerir uma estratégia, NÃO force a oferta de criação.`;

    const wantsStream = stream === true || req.headers.accept?.includes('text/event-stream');

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof (res as any).flushHeaders === 'function') {
        (res as any).flushHeaders();
      }

      let streamSuccess = false;
      let accumulatedText = '';
      let usedModel: string = AI_MODEL_CHAIN[0];
      const ownerKey = isAdmin ? 'admin' : (auth.userId ? `u:${auth.userId}` : 'anonymous');

      // 1. Tenta primeiro via KAIZÉN AI ROUTER (suporta Groq, OpenRouter, Gemini e HF com streaming)
      try {
        const routed = await routeTextRequest(
          {
            service: 'conversation',
            ownerKey,
            systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
            prompt,
            stream: true,
            signal: abortCtrl.signal
          },
          (chunkText, ref, switchedFrom) => {
            if (clientClosed || res.writableEnded) return;
            accumulatedText += chunkText;
            const modelLabel = ref.provider === 'gemini' ? ref.model : `${ref.provider}/${ref.model}`;
            usedModel = modelLabel;
            res.write(`data: ${JSON.stringify({
              chunk: chunkText,
              model: modelLabel,
              provider: ref.provider,
              switchedFrom: switchedFrom ? `${switchedFrom.provider}/${switchedFrom.model}` : null
            })}\n\n`);
            if (typeof (res as any).flush === 'function') (res as any).flush();
          }
        );
        if (!clientClosed && accumulatedText.trim()) {
          const finalLabel = routed.provider === 'gemini' ? routed.model : `${routed.provider}/${routed.model}`;
          usedModel = finalLabel;
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({
              done: true,
              complete: true,
              model: finalLabel,
              provider: routed.provider,
              switchedFrom: routed.switchedFrom ? `${routed.switchedFrom.provider}/${routed.switchedFrom.model}` : null,
              switchReason: routed.switchReason || null,
              quota: quotaInfo
            })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          }
          streamSuccess = true;
          logAiChatQuestion(auth, question, accumulatedText, usedModel);
        }
      } catch (routerStreamErr: any) {
        if (clientClosed) return;
        if (accumulatedText.trim()) {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ done: true, complete: true, model: usedModel, quota: quotaInfo })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          }
          streamSuccess = true;
          logAiChatQuestion(auth, question, accumulatedText, usedModel);
        } else {
          console.warn('[AI Stream Router Fallback]:', String(routerStreamErr?.message || routerStreamErr).slice(0, 140));
        }
      }

      // 2. Continuidade segura com streaming Gemini nativo caso o router não tenha concluído
      const streamModels = streamSuccess ? [] : getOrderedHealthyModels();
      for (let streamAttempt = 0; streamAttempt < 2 && !streamSuccess && !clientClosed; streamAttempt++) {
        if (streamAttempt > 0) {
          await new Promise(r => setTimeout(r, 450));
        }
        for (const model of streamModels) {
          if (clientClosed) break;
          try {
            usedModel = model;
            const responseStream = await withTimeoutPromise(
              aiClient.models.generateContentStream({
                model,
                contents: prompt,
                config: buildAiModelConfig(model, { systemInstruction: DERIV_BOT_SYSTEM_PROMPT })
              }),
              25000,
              `Timeout ao iniciar stream (${model})`,
              abortCtrl.signal
            );

            const iterator = responseStream[Symbol.asyncIterator]();
            while (!clientClosed) {
              const step = await withTimeoutPromise(
                iterator.next(),
                accumulatedText ? 20000 : 25000,
                `Timeout durante stream (${model})`,
                abortCtrl.signal
              );
              if (step.done) break;
              const chunkText = extractGeminiResponseText(step.value);
              if (chunkText && !clientClosed && !res.writableEnded) {
                accumulatedText += chunkText;
                res.write(`data: ${JSON.stringify({ chunk: chunkText, model })}\n\n`);
                if (typeof (res as any).flush === 'function') (res as any).flush();
              }
            }
            if (clientClosed) return;
            if (!accumulatedText.trim()) {
              throw new Error(`Stream vazio retornado por ${model}`);
            }
            aiModelCooldownUntil.delete(model);
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify({ done: true, complete: true, model, quota: quotaInfo })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            }
            streamSuccess = true;
            logAiChatQuestion(auth, question, accumulatedText, usedModel);
            break;
          } catch (streamErr: any) {
            markAiModelUnhealthy(model, streamErr);
            console.warn(`[AI Stream] Falha (tentativa ${streamAttempt + 1}) no modelo ${model}: ${streamErr.message}`);
            if (clientClosed) return;
            if (accumulatedText.trim()) {
              if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify({ done: true, complete: true, model: usedModel, quota: quotaInfo })}\n\n`);
                res.write('data: [DONE]\n\n');
                res.end();
              }
              streamSuccess = true;
              logAiChatQuestion(auth, question, accumulatedText, usedModel);
              break;
            }
            if (isNonRetryableAiError(streamErr)) {
              const classified = classifyAiError(streamErr);
              if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify({ error: classified.message, code: classified.code })}\n\n`);
                res.write('data: [DONE]\n\n');
                res.end();
              }
              return;
            }
          }
        }
      }

      if (!streamSuccess && !clientClosed) {
        try {
          const fallback = await generateAiContent({
            contents: prompt,
            systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
            signal: abortCtrl.signal
          });
          if (clientClosed || res.writableEnded) return;
          const words = (fallback.text || '').split(' ');
          for (const w of words) {
            if (clientClosed || res.writableEnded) return;
            res.write(`data: ${JSON.stringify({ chunk: w + ' ', model: fallback.model })}\n\n`);
          }
          res.write(`data: ${JSON.stringify({ done: true, complete: true, model: fallback.model, quota: quotaInfo })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          logAiChatQuestion(auth, question, fallback.text || '', fallback.model);
          return;
        } catch (fbErr: any) {
          if (clientClosed || res.writableEnded) return;
          const classified = classifyAiError(fbErr);
          res.write(`data: ${JSON.stringify({ error: classified.message, code: classified.code })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
      }
      return;
    }

    const ownerKeyNonStream = isAdmin ? 'admin' : (auth.userId ? `u:${auth.userId}` : 'anonymous');
    const { text, model } = await generateAiContent({
      contents: prompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      signal: abortCtrl.signal,
      service: 'conversation',
      ownerKey: ownerKeyNonStream
    });

    logAiChatQuestion(auth, question, text.trim(), model);

    return res.json({
      answer: text.trim(),
      model,
      quota: quotaInfo,
      timestamp: new Date().toISOString()
    });
  } catch (err: any) {
    if (clientClosed || res.headersSent) return;
    console.error('[API /api/ai/ask Error]:', err);
    const classified = classifyAiError(err);
    return res.status(classified.status).json({
      code: classified.code,
      error: classified.message
    });
  }
});

// 2. ENDPOINT: CRIAR ESTRATÉGIA (/api/ai/strategy) — COM VALIDAÇÃO DE COTA NO BACKEND
app.post('/api/ai/strategy', requireAuth, aiRateLimiter, async (req: Request, res: Response) => {
  const auth = req.auth!;
  const isAdmin = auth.subjectType === 'admin';
  const userId = auth.userId;
  const dedupeKey = getDedupeKey(auth, 'strategy', req.body?.requestId);

  cleanupAiDedupe();
  if (dedupeKey) {
    const prev = aiRequestDedupe.get(dedupeKey);
    if (prev?.status === 'pending') {
      return res.status(409).json({
        code: 'AI_DUPLICATE_REQUEST',
        error: 'Este pedido de geração já está a ser processado.'
      });
    }
    if (prev?.status === 'done' && prev.payload) {
      return res.json(prev.payload);
    }
  }

  if (!isAdmin && userId) {
    if (aiGenerationLocks.has(userId)) {
      return res.status(429).json({
        code: 'AI_CONCURRENT_REQUEST',
        error: 'Já existe uma geração de estratégia em curso para a sua conta. Aguarde a conclusão antes de iniciar outra.'
      });
    }
    aiGenerationLocks.add(userId);
  }
  if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'pending', ts: Date.now() });

  const abortCtrl = new AbortController();
  attachSafeAbort(req, res, abortCtrl);

  try {
    if (!isAdmin && userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      if (!freshUser) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(401).json({ error: 'Conta não encontrada.' });
      }
      const preQuota = buildQuotaInfo(freshUser, false);
      if (!preQuota.canGenerate) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(403).json({
          code: 'AI_QUOTA_EXCEEDED',
          quota: preQuota,
          error: `Já atingiste o limite de ${preQuota.limit} estratégias por IA (${preQuota.used}/${preQuota.limit}). Para continuar a criar estratégias com a inteligência artificial, solicita à administração o aumento do teu limite ou ativação ilimitada.`
        });
      }
    }

    const { prompt, target, graphCount, mgMode, baseStake, markets, version, previousStrategy, fromChatContext } = req.body;

    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'Descrição da estratégia não informada.' });
    }

    const rawPrompt = sanitizePromptForAi(prompt).trim();
    const mentionsHybrid = /\b(h[ií]brida?|multi[-\s]?gr[aá]ficos?|v[aá]rios\s+gr[aá]ficos?|(?:6|10)\s+gr[aá]ficos?)\b/i.test(rawPrompt);
    const stratTarget = target === 'hybrid' ? 'hybrid' : (target === 'dashboard' ? 'dashboard' : (mentionsHybrid ? 'hybrid' : 'dashboard'));
    const graphs = stratTarget === 'hybrid' ? Math.min(10, Math.max(1, parseInt(graphCount, 10) || 10)) : 1;
    const stake = Math.max(0.35, parseFloat(baseStake) || 0.35);
    const mg = 'dashboard';
    const v = parseInt(version, 10) || 1;
    const defaultMarkets = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V', '1HZ25V', '1HZ50V', '1HZ75V', '1HZ100V'];
    const parsedMarkets = Array.isArray(markets)
      ? markets.filter(Boolean)
      : (typeof markets === 'string' && markets.trim()
        ? markets.split(',').map((m: string) => m.trim()).filter(Boolean)
        : defaultMarkets);

    const requestDetails = `
Você recebeu uma descrição em LINGUAGEM NORMAL E LIVRE de um usuário para construir uma estratégia oficial para o Deriv Pro Bot.
O usuário NÃO precisa usar formato fixo nem termos técnicos — sua missão é processar, interpretar a intenção completa do pedido e montar a estratégia pronta para o motor.

PEDIDO LIVRE DO USUÁRIO:
"${rawPrompt}"
${fromChatContext ? `\nCONTEXTO DA CONVERSA NO CHAT:\n${String(fromChatContext).slice(0, 1200)}\n` : ''}
${previousStrategy ? `\nESTRATÉGIA BASE ANTERIOR PARA MELHORAR: Nome: "${previousStrategy.name || previousStrategy.strategy_name || ''}", Lógica: "${previousStrategy.logic || ''}"\n` : ''}

PREFERÊNCIAS BASE DO PAINEL:
- Destino sugerido: ${stratTarget} (${stratTarget === 'hybrid' ? 'Híbrida Dash com até 10 gráficos simultâneos ligáveis/desligáveis individualmente pelo utilizador' : 'Dashboard Principal'})
- Mercados disponíveis: ${parsedMarkets.slice(0, 10).join(', ')}
- Stake Inicial base: $${stake.toFixed(2)} (mínimo absoluto Deriv: $0.35)
- REGRA CRÍTICA DE MARTINGALE: Todas as estratégias DEVEM usar \`management.martingale.mode = "dashboard"\`. É PROIBIDO gerar código com Martingale interno (NUNCA faça \`baseStake * Math.pow(factor, lossCount)\` nem use \`mode: "strategy"\`). Em \`js_code\`, envie sempre \`amount: ctx.parameters?.stake || ${stake}\` — os parâmetros escolhidos pelo utilizador na Dashboard controlam 100% do Martingale.
- Versão: v${v}

INSTRUÇÕES EXATAS DO MOTOR JAVASCRIPT (SEGUIR RIGOROSAMENTE):
1. O código em "js_code" será executado via new Function('console', 'buy', 'pause', userCode) no sandbox do motor.
2. NÃO invente APIs externas (nada de fetch, WebSocket, window, document, deriv.buy, setInterval).
3. Use EXATAMENTE esta estrutura:
   const strategy = {
     name: "Nome",
     config: {
       type: "${stratTarget}",
       parameters: {
         stake: { type: "number", label: "Stake Base", required: true, default: ${stake} },
         maxLoss: { type: "number", label: "Máx. Perdas para Pausa", required: true, default: 3 }
       },
       management: {
         martingale: {
           mode: "dashboard"
         }
       },
       payoutBook: {}
     },
     state: { lossCount: 0, totalTicks: 0 },
     onStart(ctx) { ... },
     onTick(tick, ctx) { ... },
     onTrade(result, ctx) { ... },
     onStop(ctx) { ... }
   };
4. Propriedades REAIS disponíveis em tempo de execução:
   - tick: { price, quote, digit, epoch, market, symbol }
   - ctx: { market, markets, graphs (em Híbrida/Sinais: mapa 1..N com market, short, price, lastDigit, ticks, digitAnalysis, virtualTrades, virtualStats), virtualTrades (lista de entradas virtuais feitas no cooldown da Híbrida), virtualStats ({ ops, wins, losses, profit, winStreak, lossStreak }), cooldownVirtualHistory, recovery, digitPercentages (Array[10] de 0 a 100), digitFrequencies (Array[10] contagens), lastDigits (Array dos últimos dígitos), ticks, balance, parameters, positions (Array de ordens abertas), session: { profit, trades, wins, losses } }
   - Para evitar múltiplas entradas simultâneas enquanto uma ordem está aberta, inclua sempre: if (ctx.positions && ctx.positions.length > 0) return;
   - Para comprar: buy({ market: tick.market || ctx.market, contract_type: "DIGITOVER", barrier: 1, duration: 1, duration_unit: "t", amount: Number(ctx.parameters?.stake || ${stake}) });
     (Não envie "barrier" ou deixe undefined/null se contract_type for DIGITEVEN, DIGITODD, CALL ou PUT; para CALL/PUT duration >= 5).
   - Para pausa de segurança após perdas seguidas: pause(segundos);
   - Em onTrade(result, ctx): atualize apenas estatísticas/pausas; NÃO calcule nem multiplique stake manualmente pois a Dashboard controla o Martingale universalmente.

RETORNE EXCLUSIVAMENTE UM OBJETO JSON VÁLIDO com a seguinte estrutura:
{
  "strategy_name": "Nome descritivo e profissional da estratégia",
  "strategy_target": "${stratTarget}",
  "version": "v${v}",
  "analysis": "Explicação clara de como você interpretou a descrição livre do usuário e transformou em regras do motor",
  "logic": "Descrição objetiva da regra de entrada",
  "conditions": "Condição exata que dispara o sinal",
  "contract": {
    "type": "DIGITOVER|DIGITUNDER|DIGITDIFF|DIGITMATCH|DIGITEVEN|DIGITODD|CALL|PUT",
    "barrier": número (0-9) ou null se DIGITEVEN/DIGITODD/CALL/PUT,
    "duration": número inteiro de ticks (1 a 10; mínimo 5 se CALL/PUT),
    "duration_unit": "t"
  },
  "graphCount": ${graphs},
  "markets": ["R_10", "R_25"],
  "decisionMode": "cold_barrier|coldest_digit|best_margin|momentum_parity|hot_digit",
  "management": {
    "stake": ${stake},
    "martingale_mode": "dashboard",
    "stop_win": 5.0,
    "stop_loss": 5.0
  },
  "behavior": "Comportamento quando ocorrem perdas e proteções ativadas (usando pausas e parâmetros da Dashboard)",
  "suggested_improvements": [
    { "title": "Melhoria 1", "description": "Descrição da melhoria que pode virar próxima versão", "impact": "Impacto esperado" }
  ],
  "js_code": "Código JavaScript executável completo seguindo exatamente o padrão const strategy = { ... } acima (SEM martingale interno).",
  "explanation": "Mensagem amigável com emojis explicando a estratégia montada a partir da descrição do usuário"
}
`;

    let { text, model } = await generateAiContent({
      contents: requestDetails,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json',
      signal: abortCtrl.signal,
      service: 'strategy_generation',
      ownerKey: isAdmin ? 'admin' : (userId ? `u:${userId}` : 'anonymous')
    });

    let parsedProposal: any = null;
    let codeValidation: { ok: boolean; code: string; error?: string } = { ok: false, code: '' };

    try {
      parsedProposal = extractAndParseAiJson(text);
      codeValidation = validateGeneratedStrategyCode(parsedProposal?.js_code || '', parsedProposal?.strategy_name);
    } catch (parseErr: any) {
      codeValidation = { ok: false, code: '', error: parseErr?.message || 'JSON inválido' };
    }

    // 1 automatic self-repair retry if JSON malformed or generated JS failed sandbox compilation
    if (!parsedProposal || !codeValidation.ok) {
      const repairPrompt = `${requestDetails}\n\nATENÇÃO - CORREÇÃO OBRIGATÓRIA DA TENTATIVA ANTERIOR:\nO resultado anterior falhou na validação automática (${codeValidation.error || 'estrutura JSON/JS inválida'}). Garanta que:\n1) O JSON seja 100% válido e completo.\n2) "js_code" compile perfeitamente em new Function('console','buy','pause', js_code), defina const strategy = { name, config, state, onStart, onTick, onTrade, onStop } com onTick funcional, NÃO use fetch/WebSocket/window/document e NÃO implemente Martingale interno.`;
      const retry = await generateAiContent({
        contents: repairPrompt,
        systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
        responseMimeType: 'application/json',
        signal: abortCtrl.signal,
        service: 'coding',
        ownerKey: isAdmin ? 'admin' : (userId ? `u:${userId}` : 'anonymous')
      });
      text = retry.text;
      model = retry.model;
      parsedProposal = extractAndParseAiJson(text);
      codeValidation = validateGeneratedStrategyCode(parsedProposal?.js_code || '', parsedProposal?.strategy_name);
      if (!codeValidation.ok) {
        throw new Error(`Código gerado pela IA não passou na validação do motor: ${codeValidation.error || 'sintaxe inválida'}`);
      }
    }

    // Normalização estrita de conformidade com o motor Deriv Pro Bot (ZERO Martingale interno)
    const validContracts = ['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH', 'DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'];
    const cType = validContracts.includes(String(parsedProposal?.contract?.type || '').toUpperCase())
      ? String(parsedProposal.contract.type).toUpperCase()
      : 'DIGITOVER';
    const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH'].includes(cType);
    let barrierVal: number | null = null;
    if (needsBarrier) {
      const rawB = Number(parsedProposal?.contract?.barrier);
      const fallbackB = cType === 'DIGITUNDER' ? 7 : (cType === 'DIGITOVER' ? 1 : 5);
      const b = Number.isFinite(rawB) ? Math.round(rawB) : fallbackB;
      if (cType === 'DIGITOVER') barrierVal = Math.min(8, Math.max(0, b));
      else if (cType === 'DIGITUNDER') barrierVal = Math.min(9, Math.max(1, b));
      else barrierVal = Math.min(9, Math.max(0, b));
    }
    let durationVal = Math.round(Number(parsedProposal?.contract?.duration) || 1);
    if (cType === 'CALL' || cType === 'PUT') {
      durationVal = Math.min(10, Math.max(5, durationVal));
    } else {
      durationVal = Math.min(10, Math.max(1, durationVal));
    }

    parsedProposal.strategy_target = parsedProposal.strategy_target === 'hybrid' ? 'hybrid' : stratTarget;
    parsedProposal.graphCount = parsedProposal.strategy_target === 'hybrid' ? 10 : 1;
    parsedProposal.markets = Array.isArray(parsedProposal.markets) && parsedProposal.markets.length
      ? parsedProposal.markets.slice(0, 10)
      : defaultMarkets;
    parsedProposal.contract = {
      type: cType,
      barrier: barrierVal,
      duration: durationVal,
      duration_unit: 't'
    };
    parsedProposal.management = {
      stake: Math.max(0.35, Number(parsedProposal?.management?.stake) || stake),
      martingale_mode: 'dashboard',
      martingale_type: 'none',
      stop_win: Math.max(0, Number(parsedProposal?.management?.stop_win) || 5.0),
      stop_loss: Math.max(0, Number(parsedProposal?.management?.stop_loss) || 5.0)
    };
    parsedProposal.js_code = codeValidation.code;
    parsedProposal.ai_model = model;

    // Incrementa cota e grava registo central APENAS após geração e validação bem-sucedidas
    let updatedQuota: any = buildQuotaInfo(null, true);
    if (!isAdmin && userId) {
      const freshAfter = db.prepare('SELECT id, email, name, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      const postCheck = buildQuotaInfo(freshAfter, false);
      if (!postCheck.canGenerate) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(403).json({
          code: 'AI_QUOTA_EXCEEDED',
          quota: postCheck,
          error: `Já atingiste o limite de ${postCheck.limit} estratégias por IA (${postCheck.used}/${postCheck.limit}). Para continuar a criar estratégias com a inteligência artificial, solicita à administração o aumento do teu limite ou ativação ilimitada.`
        });
      }
      const nextCount = Number(freshAfter?.ai_strategies_count || 0) + 1;
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET ai_strategies_count = ?, updated_at = ? WHERE id = ?').run(nextCount, nowIso, userId);
      db.prepare(`
        INSERT INTO ai_generation_logs (id, user_id, strategy_name, target, model, prompt_summary, success, consumed_quota, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)
      `).run(
        crypto.randomUUID(),
        userId,
        String(parsedProposal.strategy_name || 'Estratégia IA').slice(0, 120),
        parsedProposal.strategy_target,
        model,
        rawPrompt.slice(0, 240),
        nowIso
      );
      try {
        upsertUserStrategyRecord({
          ownerUserId: freshAfter.id,
          ownerEmail: freshAfter.email,
          ownerName: freshAfter.name || null,
          strategyKey: `ai_${crypto.randomUUID().slice(0, 12)}`,
          name: String(parsedProposal.strategy_name || 'Estratégia IA'),
          origin: 'ai',
          targetType: parsedProposal.strategy_target,
          compatibleMarkets: parsedProposal.markets,
          strategyObj: parsedProposal,
          changeNote: 'Gerada via Kaizén IA'
        });
      } catch (_) {}
      const refreshedUser = { ...freshAfter, ai_strategies_count: nextCount };
      updatedQuota = buildQuotaInfo(refreshedUser, false);
    }

    parsedProposal.quota = updatedQuota;
    if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'done', payload: parsedProposal, ts: Date.now() });
    return res.json(parsedProposal);

  } catch (err: any) {
    if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
    console.error('[API /api/ai/strategy Error]:', err);
    if (!isAdmin && userId) {
      try {
        db.prepare(`
          INSERT INTO ai_generation_logs (id, user_id, strategy_name, target, model, prompt_summary, success, consumed_quota, error_msg, created_at)
          VALUES (?, ?, NULL, ?, NULL, ?, 0, 0, ?, ?)
        `).run(
          crypto.randomUUID(),
          userId,
          String(req.body?.target || 'dashboard'),
          sanitizePromptForAi(String(req.body?.prompt || '')).slice(0, 240),
          String(err.message || err).slice(0, 240),
          new Date().toISOString()
        );
      } catch (_) {}
    }
    const classified = classifyAiError(err);
    return res.status(classified.status).json({
      code: classified.code,
      error: classified.message
    });
  } finally {
    if (!isAdmin && userId) {
      aiGenerationLocks.delete(userId);
    }
  }
});

// 2B. ENDPOINT: CRIAR ESTRATÉGIA PARA DERIV ACCUMULATORS (/api/ai/accumulators-strategy)
app.post('/api/ai/accumulators-strategy', requireAuth, aiRateLimiter, async (req: Request, res: Response) => {
  const auth = req.auth!;
  const isAdmin = auth.subjectType === 'admin';
  const userId = auth.userId;
  const dedupeKey = getDedupeKey(auth, 'accumulators', req.body?.requestId);

  cleanupAiDedupe();
  if (dedupeKey) {
    const prev = aiRequestDedupe.get(dedupeKey);
    if (prev?.status === 'pending') {
      return res.status(409).json({ code: 'AI_DUPLICATE_REQUEST', error: 'Este pedido já está em processamento.' });
    }
    if (prev?.status === 'done' && prev.payload) return res.json(prev.payload);
  }

  if (!isAdmin && userId) {
    if (aiGenerationLocks.has(userId)) {
      return res.status(429).json({
        code: 'AI_CONCURRENT_REQUEST',
        error: 'Já existe uma geração de estratégia em curso para a sua conta. Aguarde a conclusão antes de iniciar outra.'
      });
    }
    aiGenerationLocks.add(userId);
  }
  if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'pending', ts: Date.now() });

  const abortCtrl = new AbortController();
  attachSafeAbort(req, res, abortCtrl);

  try {
    if (!isAdmin && userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      if (!freshUser) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(401).json({ error: 'Conta não encontrada.' });
      }
      const preQuota = buildQuotaInfo(freshUser, false);
      if (!preQuota.canGenerate) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(403).json({
          code: 'AI_QUOTA_EXCEEDED',
          quota: preQuota,
          error: `Já atingiste o limite de ${preQuota.limit} estratégias por IA (${preQuota.used}/${preQuota.limit}). Para continuar a criar estratégias com a inteligência artificial, solicita à administração o aumento do teu limite ou ativação ilimitada.`
        });
      }
    }

    const { prompt, volatilityCount, growthRate, baseStake, markets, version, previousStrategy } = req.body || {};
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'Descreva a estratégia de Acumuladores que pretende criar.' });
    }

    const rawPrompt = sanitizePromptForAi(prompt).trim();
    const volCount = Math.min(6, Math.max(1, parseInt(String(volatilityCount || '1'), 10) || 1));
    const parsedGrowth = [0.01, 0.02, 0.03, 0.04, 0.05].includes(Number(growthRate)) ? Number(growthRate) : 0.02;
    const stake = Math.max(0.35, Number(baseStake) || 1.0);
    const v = Math.max(1, parseInt(String(version || '1'), 10) || 1);
    const allowedVols = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V', '1HZ25V', '1HZ50V', '1HZ75V', '1HZ100V'];
    const requestedMarkets = Array.isArray(markets)
      ? markets.map((m: any) => String(m).trim()).filter((m: string) => allowedVols.includes(m))
      : [];
    const defaultPool = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V'];
    const selectedMarkets = requestedMarkets.length ? requestedMarkets.slice(0, volCount) : defaultPool.slice(0, volCount);

    const accuPrompt = `Você recebeu uma descrição de um utilizador para criar uma estratégia EXCLUSIVA para o mercado DERIV ACCUMULATORS (ACCU) no Deriv Pro Bot.

REGRA ABSOLUTA DE MERCADO:
- Este gerador é EXCLUSIVO para DERIV ACCUMULATORS (contract_type: "ACCU").
- É PROIBIDO gerar contratos de dígitos (DIGITOVER, DIGITUNDER, DIGITDIFF, DIGITMATCH, DIGITEVEN, DIGITODD), CALL/PUT ou Martingale automático de dígitos.
- Em ACCUMULATORS: o utilizador aposta uma stake, escolhe uma taxa de crescimento (growth_rate: 0.01 = 1%, 0.02 = 2%, 0.03 = 3%, 0.04 = 4%, 0.05 = 5%), e o contrato cresce tick a tick enquanto o preço (spot) permanecer dentro das barreiras superior (high_barrier) e inferior (low_barrier). Se tocar ou ultrapassar qualquer barreira, ocorre LOSS. Pode fechar antecipadamente com Take Profit / SELL quando is_valid_to_sell === 1.

PEDIDO DO UTILIZADOR:
"${rawPrompt}"
${previousStrategy ? `\nESTRATÉGIA BASE ANTERIOR (v${v - 1}): Nome="${String(previousStrategy.name || '').slice(0, 80)}", Descrição="${String(previousStrategy.description || '').slice(0, 300)}"\n` : ''}

PREFERÊNCIAS DO PAINEL ACCUMULATORS:
- Quantidade de volatilidades avaliadas: ${volCount} (${volCount === 1 ? '1 volatilidade' : `${volCount} volatilidades simultâneas (até 6 gráficos)`})
- Volatilidades preferidas: ${selectedMarkets.join(', ')}
- Taxa de crescimento base (growth_rate): ${parsedGrowth} (${Math.round(parsedGrowth * 100)}%)
- Stake base: $${stake.toFixed(2)} (mínimo Deriv: $0.35)
- Versão: v${v}

ESTRUTURA JAVASCRIPT EXATA DO MOTOR ACCUMULATORS (execute-a rigorosamente):
O código em "js_code" será executado com segurança em sandbox passando (ctx, helpers) e deve definir exatamente:
const strategy = {
  name: "Nome da Estratégia ACCU",
  config: {
    marketType: "accumulators",
    contractType: "ACCU",
    volatilityCount: ${volCount},
    growthRate: ${parsedGrowth},
    stake: ${stake},
    takeProfitPct: 18,
    maxTicks: 25,
    cooldownTicks: 3
  },
  evaluateMarket(snapshot, ctx) {
    // snapshot: { market, price, ticksCount, avgAmplitude, maxAmplitude, spikeRatio, stabilityScore, breachRiskPct, trendBias, recommendation }
    // ctx: { growthRate, stake, openContracts, risk, history }
    // Retornar { score: 0..100, eligible: boolean, reason: string, suggestedGrowthRate: 0.01..0.05 }
  },
  shouldSell(contract, snapshot, ctx) {
    // contract: { contractId, market, stake, bidPrice, profit, profitPct, tickCount, maxTicks, isValidToSell, growthRate }
    // Retornar { sell: boolean, reason: string }
  }
};

RETORNE EXCLUSIVAMENTE UM OBJETO JSON VÁLIDO:
{
  "strategy_name": "Nome profissional da estratégia ACCU",
  "description": "Resumo claro e objetivo de como analisa estabilidade/amplitude/barreiras em ACCU",
  "volatilityCount": ${volCount},
  "supportedMarkets": ${JSON.stringify(selectedMarkets)},
  "growthRate": ${parsedGrowth},
  "stake": ${stake},
  "takeProfitPct": 20,
  "maxTicks": 25,
  "thresholds": {
    "minStabilityScore": 65,
    "maxSpikeRatio": 2.4,
    "maxBreachRiskPct": 28,
    "cooldownTicks": 3
  },
  "version": "v${v}",
  "analysis": "Explicação detalhada em português de como a estratégia interpreta estabilidade de ticks, amplitude de movimento, risco de barreira e crescimento composto",
  "logic": "Regra objetiva de entrada e saída antecipada (Take Profit / SELL)",
  "js_code": "Código JavaScript completo definindo const strategy = { ... } no formato ACCU acima (sem window/document/fetch/WebSocket/DIGIT*).",
  "explanation": "Resumo didático com recomendações de risco para o utilizador."
}`;

    const { text, model } = await generateAiContent({
      contents: accuPrompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json',
      signal: abortCtrl.signal,
      service: 'strategy_generation',
      ownerKey: isAdmin ? 'admin' : (userId ? `u:${userId}` : 'anonymous')
    });

    const parsed: any = extractAndParseAiJson(text);

    const validRates = [0.01, 0.02, 0.03, 0.04, 0.05];
    const rawRate = Number(parsed?.growthRate);
    const closestRate = validRates.reduce((best, r) => (Math.abs(r - rawRate) < Math.abs(best - rawRate) ? r : best), parsedGrowth);
    const normVolCount = Math.min(6, Math.max(1, parseInt(String(parsed?.volatilityCount || volCount), 10) || volCount));
    const normMarkets = Array.isArray(parsed?.supportedMarkets)
      ? parsed.supportedMarkets.map((m: any) => String(m).trim()).filter((m: string) => allowedVols.includes(m)).slice(0, normVolCount)
      : selectedMarkets;

    const normalized = {
      strategy_name: String(parsed?.strategy_name || 'KAIZÉN ACCU Estratégia').trim().slice(0, 90),
      description: String(parsed?.description || 'Estratégia dedicada para Deriv Accumulators (ACCU).').trim().slice(0, 400),
      marketType: 'accumulators',
      contractType: 'ACCU',
      volatilityCount: normVolCount,
      supportedMarkets: normMarkets.length ? normMarkets : selectedMarkets,
      growthRate: Number.isFinite(rawRate) ? closestRate : parsedGrowth,
      stake: Math.max(0.35, Number(parsed?.stake) || stake),
      takeProfitPct: Math.min(500, Math.max(2, Number(parsed?.takeProfitPct) || 20)),
      maxTicks: Math.min(100, Math.max(3, Math.round(Number(parsed?.maxTicks) || 25))),
      thresholds: {
        minStabilityScore: Math.min(95, Math.max(30, Number(parsed?.thresholds?.minStabilityScore) || 65)),
        maxSpikeRatio: Math.min(6, Math.max(1.2, Number(parsed?.thresholds?.maxSpikeRatio) || 2.4)),
        maxBreachRiskPct: Math.min(80, Math.max(5, Number(parsed?.thresholds?.maxBreachRiskPct) || 28)),
        cooldownTicks: Math.min(30, Math.max(0, Math.round(Number(parsed?.thresholds?.cooldownTicks) || 3)))
      },
      version: `v${v}`,
      analysis: String(parsed?.analysis || '').trim(),
      logic: String(parsed?.logic || '').trim(),
      js_code: typeof parsed?.js_code === 'string'
        ? parsed.js_code.replace(/^```(?:javascript|js)?\s*/i, '').replace(/```\s*$/i, '').trim()
        : '',
      explanation: String(parsed?.explanation || '').trim(),
      ai_model: model,
      quota: buildQuotaInfo(null, true)
    };

    if (/DIGITOVER|DIGITUNDER|DIGITDIFF|DIGITMATCH|DIGITEVEN|DIGITODD/i.test(normalized.js_code)) {
      normalized.js_code = '';
    }

    if (!isAdmin && userId) {
      const freshAfter = db.prepare('SELECT id, email, name, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      const postCheck = buildQuotaInfo(freshAfter, false);
      if (!postCheck.canGenerate) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(403).json({
          code: 'AI_QUOTA_EXCEEDED',
          quota: postCheck,
          error: `Já atingiste o limite de ${postCheck.limit} estratégias por IA (${postCheck.used}/${postCheck.limit}).`
        });
      }
      const nextCount = Number(freshAfter?.ai_strategies_count || 0) + 1;
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET ai_strategies_count = ?, updated_at = ? WHERE id = ?').run(nextCount, nowIso, userId);
      db.prepare(`
        INSERT INTO ai_generation_logs (id, user_id, strategy_name, target, model, prompt_summary, success, consumed_quota, created_at)
        VALUES (?, ?, ?, 'accumulators', ?, ?, 1, 1, ?)
      `).run(
        crypto.randomUUID(),
        userId,
        normalized.strategy_name.slice(0, 120),
        model,
        rawPrompt.slice(0, 240),
        nowIso
      );
      try {
        upsertUserStrategyRecord({
          ownerUserId: freshAfter.id,
          ownerEmail: freshAfter.email,
          ownerName: freshAfter.name || null,
          strategyKey: `ai_accu_${crypto.randomUUID().slice(0, 10)}`,
          name: normalized.strategy_name,
          origin: 'ai',
          targetType: 'accumulators',
          compatibleMarkets: normalized.supportedMarkets,
          strategyObj: normalized,
          changeNote: 'Gerada via Kaizén IA (Accumulators)'
        });
      } catch (_) {}
      normalized.quota = buildQuotaInfo({ ...freshAfter, ai_strategies_count: nextCount }, false);
    }

    if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'done', payload: normalized, ts: Date.now() });
    return res.json(normalized);
  } catch (err: any) {
    if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
    console.error('[API /api/ai/accumulators-strategy Error]:', err);
    const classified = classifyAiError(err);
    return res.status(classified.status).json({
      code: classified.code,
      error: classified.message
    });
  } finally {
    if (!isAdmin && userId) {
      aiGenerationLocks.delete(userId);
    }
  }
});

// 2C. ENDPOINT: GERAR ESTRATÉGIA DEDICADA PARA DERIV TURBOS (/api/ai/turbos-strategy)
app.post('/api/ai/turbos-strategy', requireAuth, aiRateLimiter, async (req: Request, res: Response) => {
  const userId = req.auth?.subjectType === 'user' ? req.auth.user?.id : null;
  const isAdmin = req.auth?.subjectType === 'admin';
  const dedupeKey = getDedupeKey(req.auth, 'turbos', req.body?.requestId);

  cleanupAiDedupe();
  if (dedupeKey) {
    const prev = aiRequestDedupe.get(dedupeKey);
    if (prev?.status === 'pending') {
      return res.status(409).json({ code: 'AI_DUPLICATE_REQUEST', error: 'Este pedido já está em processamento.' });
    }
    if (prev?.status === 'done' && prev.payload) return res.json(prev.payload);
  }

  if (req.auth?.subjectType === 'user' && req.auth.user?.age !== null && Number(req.auth.user?.age) < 18) {
    return res.status(403).json({
      code: 'AGE_RESTRICTED',
      error: 'Utilizadores menores de 18 anos não têm acesso à geração avançada de estratégias.'
    });
  }

  if (!isAdmin && userId) {
    if (aiGenerationLocks.has(userId)) {
      return res.status(429).json({
        code: 'AI_CONCURRENT_REQUEST',
        error: 'Já existe uma geração de estratégia em curso para a tua conta. Aguarda a conclusão antes de pedir outra.'
      });
    }
    aiGenerationLocks.add(userId);
  }
  if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'pending', ts: Date.now() });

  const abortCtrl = new AbortController();
  attachSafeAbort(req, res, abortCtrl);

  try {
    if (!isAdmin && userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      if (!freshUser) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(401).json({ error: 'Conta não encontrada.' });
      }
      const preQuota = buildQuotaInfo(freshUser, false);
      if (!preQuota.canGenerate) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(403).json({
          code: 'AI_QUOTA_EXCEEDED',
          quota: preQuota,
          error: `Já atingiste o limite de ${preQuota.limit} estratégias por IA (${preQuota.used}/${preQuota.limit}). Para continuar a criar estratégias com a inteligência artificial, solicita à administração o aumento do teu limite ou ativação ilimitada.`
        });
      }
    }

    const { prompt, volatilityCount, directionMode, payoutPerPoint, baseStake, durationMode, duration, durationUnit, markets, version, previousStrategy } = req.body || {};
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'Descreva a estratégia de Turbos que pretende criar.' });
    }

    const rawPrompt = sanitizePromptForAi(prompt).trim();
    const volCount = Math.min(6, Math.max(1, parseInt(String(volatilityCount || '1'), 10) || 1));
    const validDirections = ['AUTO', 'BOTH', 'TURBOSLONG', 'TURBOSSHORT'];
    const dirMode = validDirections.includes(String(directionMode || 'AUTO').toUpperCase())
      ? String(directionMode || 'AUTO').toUpperCase()
      : 'AUTO';
    const reqDurMode = String(durationMode || 'auto').toLowerCase() === 'manual' ? 'manual' : 'auto';
    const validUnits = ['m', 'h', 'd'];
    const reqDurUnit = validUnits.includes(String(durationUnit || 'm').toLowerCase())
      ? String(durationUnit || 'm').toLowerCase()
      : 'm';
    const reqDurVal = Math.max(1, Math.min(365, Math.round(Number(duration) || 15)));
    const validPayoutChoices = [0.5, 1, 2, 5, 10, 20];
    const reqPayout = Number(payoutPerPoint);
    const parsedPayoutPerPoint = Number.isFinite(reqPayout) && reqPayout >= 0.25 && reqPayout <= 100
      ? +reqPayout.toFixed(2)
      : 1;
    const stake = Math.max(0.35, Number(baseStake) || 2.0);
    const v = Math.max(1, parseInt(String(version || '1'), 10) || 1);
    const allowedVols = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V', '1HZ25V', '1HZ50V', '1HZ75V', '1HZ100V'];
    const requestedMarkets = Array.isArray(markets)
      ? markets.map((m: any) => String(m).trim()).filter((m: string) => allowedVols.includes(m))
      : [];
    const defaultPool = ['R_100', 'R_25', 'R_50', 'R_75', 'R_10', '1HZ10V'];
    const selectedMarkets = requestedMarkets.length ? requestedMarkets.slice(0, volCount) : defaultPool.slice(0, volCount);

    const dirDescription = dirMode === 'BOTH'
      ? 'BOTH — Abre SIMULTANEAMENTE COMPRA (TURBOSLONG) e VENDA (TURBOSSHORT) no mesmo ativo, analisando o fluxo para encerrar antecipadamente a perna contrária perdedora e deixar a perna favorável correr em lucro.'
      : (dirMode === 'AUTO'
        ? 'AUTO — Escolhe TURBOSLONG ou TURBOSSHORT conforme tendência (ou BOTH se o utilizador pedir hedge simultâneo).'
        : `Apenas ${dirMode}`);

    const turbosPrompt = `Você recebeu uma descrição de um utilizador para criar uma estratégia EXCLUSIVA para o mercado DERIV TURBOS (TURBOSLONG / TURBOSSHORT) no Deriv Pro Bot.

REGRA ABSOLUTA DE MERCADO:
- Este gerador é EXCLUSIVO para DERIV TURBOS (contract_type: "TURBOSLONG" para UP/Alta, "TURBOSSHORT" para DOWN/Queda, ou modo "BOTH" para entrada dupla simultânea UP + DOWN).
- É PROIBIDO gerar contratos de dígitos (DIGITOVER, DIGITUNDER, DIGITDIFF, DIGITMATCH, DIGITEVEN, DIGITODD), ACCU ou Martingale automático de dígitos.
- Em TURBOS:
  * O utilizador define Stake ($), Pagamento por Ponto (payout_per_point, ex: $0.50, $1, $2, $5, $10) e Duração obrigatória Deriv (duration + duration_unit: 'm' minutos, 'h' horas ou 'd' dias — NUNCA usar ticks 't').
  * A Deriv define uma Barreira de Nocaute (Knockout Barrier).
  * Em TURBOSLONG (UP): a barreira de nocaute fica abaixo do spot de entrada; quanto mais o preço sobe acima da barreira, maior o lucro ((spot - barrier) * payout_per_point - stake). Se o preço tocar/cair até a barreira, ocorre Knockout (LOSS total da stake).
  * Em TURBOSSHORT (DOWN): a barreira de nocaute fica acima do spot de entrada; quanto mais o preço cai abaixo da barreira, maior o lucro ((barrier - spot) * payout_per_point - stake). Se o preço tocar/subir até a barreira, ocorre Knockout (LOSS).
  * É possível abrir as duas posições simultaneamente (TURBOSLONG + TURBOSSHORT via direction: "BOTH" / openBoth: true), encerrar antecipadamente (SELL) a perna perdedora quando o mercado define direção e deixar a outra perna sair com lucro.

PEDIDO DO UTILIZADOR:
"${rawPrompt}"
${previousStrategy ? `\nESTRATÉGIA BASE ANTERIOR (v${v - 1}): Nome="${String(previousStrategy.name || '').slice(0, 80)}", Descrição="${String(previousStrategy.description || '').slice(0, 300)}"\n` : ''}

PREFERÊNCIAS DO PAINEL TURBOS:
- Quantidade de volatilidades avaliadas: ${volCount} (${volCount === 1 ? '1 volatilidade' : `${volCount} volatilidades simultâneas (até 6 gráficos)`})
- Volatilidades preferidas: ${selectedMarkets.join(', ')}
- Direção permitida: ${dirDescription}
- Modo de Duração: ${reqDurMode === 'auto' ? 'AUTO (o robô calcula a duração ideal em m/h/d conforme momentum e volatilidade)' : `MANUAL (${reqDurVal}${reqDurUnit})`}
- Pagamento por ponto base: $${parsedPayoutPerPoint.toFixed(2)}
- Stake base: $${stake.toFixed(2)} (mínimo Deriv: $0.35)
- Versão: v${v}

ESTRUTURA JAVASCRIPT EXATA DO MOTOR TURBOS (execute-a rigorosamente):
O código em "js_code" será executado em sandbox seguro passando (ctx, helpers) e deve definir exatamente:
const strategy = {
  name: "Nome da Estratégia TURBO",
  config: {
    marketType: "turbos",
    contractType: "TURBOS",
    directionMode: "${dirMode}",
    durationMode: "${reqDurMode}",
    duration: ${reqDurVal},
    durationUnit: "${reqDurUnit}",
    volatilityCount: ${volCount},
    payoutPerPoint: ${parsedPayoutPerPoint},
    stake: ${stake},
    takeProfitPct: 25,
    maxTicks: 30,
    cooldownTicks: 3
  },
  evaluateMarket(snapshot, ctx) {
    // snapshot: { market, price, ticksCount, ema9, ema21, slope, upMomentumPct, downMomentumPct, spikeRatio, koRiskPct, momentumScore, suggestedDirection }
    // ctx: { directionMode, durationMode, duration, durationUnit, payoutPerPoint, stake, openContracts, risk, history, thresholds }
    // Para entrada simples retornar direction: "TURBOSLONG" ou "TURBOSSHORT".
    // Para compra & venda simultânea retornar direction: "BOTH" e openBoth: true.
    // Quando durationMode === "auto", pode retornar suggestedDuration (numero inteiro >= 1) e suggestedDurationUnit ("m" | "h" | "d") baseado na análise.
    // Retornar { eligible: boolean, direction: "TURBOSLONG" | "TURBOSSHORT" | "BOTH", openBoth?: boolean, score: 0..100, suggestedPayoutPerPoint: number, suggestedDuration?: number, suggestedDurationUnit?: "m"|"h"|"d", reason: string }
  },
  shouldSell(contract, snapshot, ctx) {
    // contract: { contractId, market, contractType, barrier, stake, bidPrice, profit, profitPct, tickCount, maxTicks, isValidToSell, payoutPerPoint, koDistancePct }
    // ctx.openContracts contém todos os contratos abertos (útil para estratégias BOTH encerrarem a perna perdedora e manterem a vencedora até ao lucro).
    // Retornar { sell: boolean, reason: string }
  }
};

RETORNE EXCLUSIVAMENTE UM OBJETO JSON VÁLIDO:
{
  "strategy_name": "Nome profissional da estratégia TURBO",
  "description": "Resumo claro de como identifica tendência, duração ideal, impulso, operação simples ou dupla (UP+DOWN) e distância segura de nocaute (Knockout) em Turbos",
  "directionMode": "${dirMode}",
  "durationMode": "${reqDurMode}",
  "duration": ${reqDurVal},
  "durationUnit": "${reqDurUnit}",
  "volatilityCount": ${volCount},
  "supportedMarkets": ${JSON.stringify(selectedMarkets)},
  "payoutPerPoint": ${parsedPayoutPerPoint},
  "stake": ${stake},
  "takeProfitPct": 25,
  "maxTicks": 30,
  "thresholds": {
    "minMomentumScore": 62,
    "maxSpikeRatio": 2.6,
    "minKoMarginRatio": 1.25,
    "cooldownTicks": 3
  },
  "version": "v${v}",
  "analysis": "Explicação detalhada em português de como a estratégia lê tendência direcional, escolhe duração, gere entrada única ou simultânea UP+DOWN e realiza lucro",
  "logic": "Regra objetiva de entrada (UP/DOWN/BOTH), definição de duração e saída antecipada",
  "js_code": "Código JavaScript completo definindo const strategy = { ... } no formato TURBOS acima (sem window/document/fetch/WebSocket/DIGIT*).",
  "explanation": "Resumo didático com recomendações práticas de Payout/Ponto, Duração e proteção contra Knockout."
}`;

    const { text, model } = await generateAiContent({
      contents: turbosPrompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json',
      signal: abortCtrl.signal,
      service: 'strategy_generation',
      ownerKey: isAdmin ? 'admin' : (userId ? `u:${userId}` : 'anonymous')
    });

    const parsed: any = extractAndParseAiJson(text);

    const normVolCount = Math.min(6, Math.max(1, parseInt(String(parsed?.volatilityCount || volCount), 10) || volCount));
    const normMarkets = Array.isArray(parsed?.supportedMarkets)
      ? parsed.supportedMarkets.map((m: any) => String(m).trim()).filter((m: string) => allowedVols.includes(m)).slice(0, normVolCount)
      : selectedMarkets;
    const rawPayout = Number(parsed?.payoutPerPoint);
    const normPayout = Number.isFinite(rawPayout) && rawPayout >= 0.05 && rawPayout <= 100
      ? +rawPayout.toFixed(2)
      : parsedPayoutPerPoint;
    const normDir = validDirections.includes(String(parsed?.directionMode || dirMode).toUpperCase())
      ? String(parsed?.directionMode || dirMode).toUpperCase()
      : dirMode;
    const normDurMode = String(parsed?.durationMode || reqDurMode).toLowerCase() === 'manual' ? 'manual' : 'auto';
    const normDurUnit = validUnits.includes(String(parsed?.durationUnit || reqDurUnit).toLowerCase())
      ? String(parsed?.durationUnit || reqDurUnit).toLowerCase()
      : reqDurUnit;
    const normDurVal = Math.max(1, Math.min(365, Math.round(Number(parsed?.duration) || reqDurVal)));

    const normalized = {
      strategy_name: String(parsed?.strategy_name || 'KAIZÉN TURBO Estratégia').trim().slice(0, 90),
      description: String(parsed?.description || 'Estratégia dedicada para Deriv Turbos (Long/Short/Hedge).').trim().slice(0, 400),
      marketType: 'turbos',
      contractType: 'TURBOS',
      directionMode: normDir,
      durationMode: normDurMode,
      duration: normDurVal,
      durationUnit: normDurUnit,
      volatilityCount: normVolCount,
      supportedMarkets: normMarkets.length ? normMarkets : selectedMarkets,
      payoutPerPoint: normPayout,
      stake: Math.max(0.35, Number(parsed?.stake) || stake),
      takeProfitPct: Math.min(500, Math.max(5, Number(parsed?.takeProfitPct) || 25)),
      maxTicks: Math.min(120, Math.max(3, Math.round(Number(parsed?.maxTicks) || 30))),
      thresholds: {
        minMomentumScore: Math.min(95, Math.max(35, Number(parsed?.thresholds?.minMomentumScore) || 62)),
        maxSpikeRatio: Math.min(6, Math.max(1.2, Number(parsed?.thresholds?.maxSpikeRatio) || 2.6)),
        minKoMarginRatio: Math.min(4, Math.max(0.5, Number(parsed?.thresholds?.minKoMarginRatio) || 1.25)),
        cooldownTicks: Math.min(30, Math.max(0, Math.round(Number(parsed?.thresholds?.cooldownTicks) || 3)))
      },
      version: `v${v}`,
      analysis: String(parsed?.analysis || '').trim(),
      logic: String(parsed?.logic || '').trim(),
      js_code: typeof parsed?.js_code === 'string'
        ? parsed.js_code.replace(/^```(?:javascript|js)?\s*/i, '').replace(/```\s*$/i, '').trim()
        : '',
      explanation: String(parsed?.explanation || '').trim(),
      ai_model: model,
      quota: buildQuotaInfo(null, true)
    };

    if (/DIGITOVER|DIGITUNDER|DIGITDIFF|DIGITMATCH|DIGITEVEN|DIGITODD/i.test(normalized.js_code) || !normalized.js_code || !/evaluateMarket\s*\(/i.test(normalized.js_code)) {
      const safeName = JSON.stringify(normalized.strategy_name);
      const safeDir = JSON.stringify(normalized.directionMode);
      const safeDurMode = JSON.stringify(normalized.durationMode);
      const safeDur = normalized.duration;
      const safeDurUnit = JSON.stringify(normalized.durationUnit);
      const safePpp = normalized.payoutPerPoint;
      const safeStake = normalized.stake;
      const safeTp = normalized.takeProfitPct;
      const safeMaxTicks = normalized.maxTicks;
      const th = normalized.thresholds;
      normalized.js_code = `const strategy = {
  name: ${safeName},
  config: {
    marketType: "turbos",
    contractType: "TURBOS",
    directionMode: ${safeDir},
    durationMode: ${safeDurMode},
    duration: ${safeDur},
    durationUnit: ${safeDurUnit},
    volatilityCount: ${normalized.volatilityCount},
    payoutPerPoint: ${safePpp},
    stake: ${safeStake},
    takeProfitPct: ${safeTp},
    maxTicks: ${safeMaxTicks},
    cooldownTicks: ${th.cooldownTicks}
  },
  evaluateMarket(snap, ctx) {
    if (!snap || snap.tickCount < 18) return { eligible: false, score: 0 };
    const mode = (ctx && ctx.directionMode) || ${safeDir};
    const dir = mode === 'TURBOSLONG' || mode === 'TURBOSSHORT' ? mode : (snap.slope >= 0 ? 'TURBOSLONG' : 'TURBOSSHORT');
    const score = Number(snap.momentumScore || 62);
    if (score < ${th.minMomentumScore} || Number(snap.spikeRatio || 1) > ${th.maxSpikeRatio}) {
      return { eligible: false, score, reason: 'Filtro de impulso/spike TURBO' };
    }
    if (mode === 'BOTH') {
      return {
        eligible: true,
        openBoth: true,
        direction: 'BOTH',
        score,
        payoutPerPoint: (ctx && ctx.payoutPerPoint) || ${safePpp},
        stake: (ctx && ctx.stake) || ${safeStake},
        duration: ${safeDur},
        durationUnit: ${safeDurUnit},
        reason: 'Hedge simultâneo UP + DOWN TURBO'
      };
    }
    return {
      eligible: true,
      direction: dir,
      score,
      payoutPerPoint: (ctx && ctx.payoutPerPoint) || ${safePpp},
      stake: (ctx && ctx.stake) || ${safeStake},
      duration: ${safeDur},
      durationUnit: ${safeDurUnit},
      reason: 'Impulso alinhado (' + score.toFixed(0) + '%)'
    };
  },
  shouldSell(pos, snap, ctx) {
    const tp = (ctx && ctx.takeProfitPct) || ${safeTp};
    if (Number(pos.profitPct || 0) >= tp) return { sell: true, reason: 'Take Profit +' + tp + '%' };
    const peers = (ctx && Array.isArray(ctx.openContracts)) ? ctx.openContracts.filter(c => c.market === pos.market) : [];
    if (peers.length >= 2 && pos.tickCount >= 2 && pos.profit < 0 && peers.some(p => p.contractId !== pos.contractId && p.profit > Math.abs(pos.profit) * 0.45)) {
      return { sell: true, reason: 'Corta perna fraca e mantém perna vencedora' };
    }
    if (pos.tickCount >= ((ctx && ctx.maxTicks) || ${safeMaxTicks})) {
      return { sell: true, reason: 'Máximo de ticks atingido' };
    }
    return { sell: false };
  }
};`;
    }

    if (!isAdmin && userId) {
      const freshAfter = db.prepare('SELECT id, email, name, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      const postCheck = buildQuotaInfo(freshAfter, false);
      if (!postCheck.canGenerate) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(403).json({
          code: 'AI_QUOTA_EXCEEDED',
          quota: postCheck,
          error: `Já atingiste o limite de ${postCheck.limit} estratégias por IA (${postCheck.used}/${postCheck.limit}).`
        });
      }
      const nextCount = Number(freshAfter?.ai_strategies_count || 0) + 1;
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET ai_strategies_count = ?, updated_at = ? WHERE id = ?').run(nextCount, nowIso, userId);
      db.prepare(`
        INSERT INTO ai_generation_logs (id, user_id, strategy_name, target, model, prompt_summary, success, consumed_quota, created_at)
        VALUES (?, ?, ?, 'turbos', ?, ?, 1, 1, ?)
      `).run(
        crypto.randomUUID(),
        userId,
        normalized.strategy_name.slice(0, 120),
        model,
        rawPrompt.slice(0, 240),
        nowIso
      );
      try {
        upsertUserStrategyRecord({
          ownerUserId: freshAfter.id,
          ownerEmail: freshAfter.email,
          ownerName: freshAfter.name || null,
          strategyKey: `ai_turbo_${crypto.randomUUID().slice(0, 10)}`,
          name: normalized.strategy_name,
          origin: 'ai',
          targetType: 'turbos',
          compatibleMarkets: normalized.supportedMarkets,
          strategyObj: normalized,
          changeNote: 'Gerada via Kaizén IA (Turbos)'
        });
      } catch (_) {}
      normalized.quota = buildQuotaInfo({ ...freshAfter, ai_strategies_count: nextCount }, false);
    }

    if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'done', payload: normalized, ts: Date.now() });
    return res.json(normalized);
  } catch (err: any) {
    if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
    console.error('[API /api/ai/turbos-strategy Error]:', err);
    const classified = classifyAiError(err);
    return res.status(classified.status).json({
      code: classified.code,
      error: classified.message
    });
  } finally {
    if (!isAdmin && userId) {
      aiGenerationLocks.delete(userId);
    }
  }
});

// 3. ENDPOINT: ANALISAR ESTRATÉGIA EXISTENTE (/api/ai/analyze)
app.post('/api/ai/analyze', requireAuth, aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const { strategyCode, strategyName, question, isHybrid } = req.body;

    const prompt = `Analise detalhadamente a seguinte estratégia do Deriv Pro Bot (considerando também Martingale Livre/Universal — fator livre, Parcelado em N etapas, Recuperação por payout, Sequência, Fórmula, precedência manual e uso de ctx.virtualTrades no cooldown da Híbrida se aplicável):
Nome: "${strategyName || 'Estratégia'}"
Tipo: ${isHybrid ? 'Híbrida Multi-Gráficos (até 10 gráficos)' : 'Dashboard'}
Pergunta/Objetivo: "${question || 'Análise geral de risco e oportunidades de melhoria'}"

Código/Configuração:
\`\`\`javascript
${strategyCode || '// Sem código explícito'}
\`\`\`

Responda em formato JSON estruturado com:
{
  "diagnostic": "Diagnóstico aprofundado do funcionamento, método de Martingale e riscos da estratégia",
  "strengths": ["Ponto forte 1", "Ponto forte 2"],
  "weaknesses": ["Ponto de atenção ou vulnerabilidade 1", "Vulnerabilidade 2"],
  "suggestions": ["Sugestão de melhoria 1", "Sugestão de melhoria 2"],
  "riskRating": "BAIXO|MODERADO|ALTO",
  "recommendedAction": "Ação recomendada para o usuário"
}`;

    const analyzeOwnerKey = req.auth?.subjectType === 'admin' ? 'admin' : (req.auth?.userId ? `u:${req.auth.userId}` : 'anonymous');
    const { text, model } = await generateAiContent({
      contents: prompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json',
      service: 'analysis',
      ownerKey: analyzeOwnerKey
    });

    const parsed: any = extractAndParseAiJson(text);

    parsed.ai_model = model;
    return res.json(parsed);

  } catch (err: any) {
    console.error('[API /api/ai/analyze Error]:', err);
    const classified = classifyAiError(err);
    return res.status(classified.status).json({
      code: classified.code,
      error: classified.message
    });
  }
});

// 3B. ENDPOINT: GERAR MARTINGALE UNIVERSAL PERSONALIZADO KAIZÉN IA (/api/ai/kaizen-gale)
app.post('/api/ai/kaizen-gale', requireAuth, aiRateLimiter, async (req: Request, res: Response) => {
  const auth = req.auth!;
  const isAdmin = auth.subjectType === 'admin';
  const userId = auth.userId;
  const dedupeKey = getDedupeKey(auth, 'kaizen-gale', req.body?.requestId);
  cleanupAiDedupe();
  if (dedupeKey) {
    const prev = aiRequestDedupe.get(dedupeKey);
    if (prev?.status === 'pending') {
      return res.status(409).json({ code: 'AI_DUPLICATE_REQUEST', error: 'Este pedido já está em processamento.' });
    }
    if (prev?.status === 'done' && prev.payload) return res.json(prev.payload);
  }

  const abortCtrl = new AbortController();
  attachSafeAbort(req, res, abortCtrl);
  if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'pending', ts: Date.now() });

  try {
    if (!isAdmin && userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      if (!freshUser) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(401).json({ error: 'Conta não encontrada.' });
      }
      const preQuota = buildQuotaInfo(freshUser, false);
      if (!preQuota.canGenerate) {
        if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
        return res.status(403).json({
          code: 'AI_QUOTA_EXCEEDED',
          quota: preQuota,
          error: `Já atingiste o limite de ${preQuota.limit} gerações por IA (${preQuota.used}/${preQuota.limit}). Solicita aumento à administração ou configura manualmente o Martingale.`
        });
      }
    }

    const rawPrompt = sanitizePromptForAi(String(req.body?.prompt || '')).trim();
    if (!rawPrompt) {
      if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
      return res.status(400).json({ error: 'Descreva como deseja que o seu Martingale/Gale funcione.' });
    }
    const baseStake = Math.max(0.35, Number(req.body?.baseStake || 0.5));
    const payoutRatio = Math.max(1.05, Number(req.body?.payoutRatio || 1.95));

    const galePrompt = `Você recebeu uma descrição em linguagem livre de um usuário para criar um MÉTODO UNIVERSAL DE MARTINGALE / RECUPERAÇÃO no Deriv Pro Bot (compatível com Dashboard, Híbrida Dash, Kaizén Autonomous, Multi-Real e Sinais).
IMPORTANTE: O Martingale NÃO é limitado a multiplicadores fixos (2.2, 2.3, 2.5, 3.0). Você pode criar multiplicadores livres, sequências, recuperação exata pelo payout real, recuperação acumulada + lucro alvo, recuperação parcelada em N etapas (2, 3, 4 ou mais), Fibonacci, Anti-Martingale (Soros), fórmulas matemáticas personalizadas, regras baseadas no histórico/memória recente e combinações com variáveis e transições condicionais.
OBRIGATÓRIO: Antes de responder, verifique se há contradições ou impossibilidades matemáticas (ex.: exigir recuperar 100% da perda em 1 vitória sem aumentar a stake em contrato de payout < 2.0x; exigir teto maxStake menor que stake base; exigir sequência incoerente com o delay/níveis). Se houver impossibilidade, explique claramente em "impossibilityWarning" e proponha a versão matematicamente viável.

PEDIDO DO USUÁRIO:
"${rawPrompt}"

Parâmetros de referência da sessão:
- Stake base: $${baseStake.toFixed(2)}
- Payout ratio típico de exemplo: ${payoutRatio.toFixed(2)}x (lucro líquido ${(payoutRatio - 1).toFixed(2)}x)

RETORNE EXCLUSIVAMENTE UM OBJETO JSON VÁLIDO com esta estrutura:
{
  "gale_name": "Nome curto e claro do método (máx. 45 caracteres)",
  "description": "Resumo objetivo de 1 frase sobre o comportamento",
  "explanation": "Explicação didática completa em português detalhando: regra de progressão, cálculo de recuperação, quando avança, quando mantém e quando reinicia à stake base.",
  "formula_readable": "Representação matemática legível da fórmula usada para próxima stake",
  "variables_used": ["baseStake", "recoveryDebt", "netPayoutRatio", "lossStreak"],
  "win_condition": "O que acontece exatamente ao encerrar com WIN (ex.: abate lucro líquido da dívida e só reseta quando recoveryDebt <= 0 ou todas etapas concluírem).",
  "loss_condition": "O que acontece exatamente ao encerrar com LOSS (ex.: soma perda à dívida e calcula próximo degrau).",
  "debt_rule": "Regra clara da dívida e cálculo de próxima stake em função do payout real.",
  "impossibilityWarning": "",
  "riskNotes": "Alertas claros sobre riscos, drawdown e limites recomendados para a banca.",
  "rule": {
    "type": "multiplier | sequence | target_recovery | accumulated_recovery | parceled | fibonacci | anti | custom_formula | hybrid_rules",
    "factor": 2.0,
    "stages": 2,
    "sequence": [1, 2, 4, 8],
    "sequenceMode": "multiplier | stake",
    "delayStartLoss": 1,
    "recoveryPct": 100,
    "targetProfitPct": 0,
    "targetProfitFixed": 0,
    "maxLevels": 6,
    "onMaxLevel": "cap | reset | stop",
    "maxStakeMultiplier": 0,
    "maxRecoveryBudget": 0,
    "resetOnWin": true,
    "formula": "",
    "onWinFormula": "",
    "onLossFormula": "",
    "resetCondition": "",
    "customVars": {},
    "transitions": []
  }
}

REGRAS TÉCNICAS DOS CAMPOS:
- "type": escolha o modo mais fiel ao pedido do usuário:
  * "multiplier": multiplicador livre >= 1.01 (pode usar delayStartLoss >= 1).
  * "sequence": array livre de multiplicadores ou valores em "sequence".
  * "target_recovery": recupera "recoveryPct"% da dívida do ciclo pelo payout real confirmado.
  * "accumulated_recovery": recupera toda a perda acumulada + lucro alvo ("targetProfitPct"% da stake base ou "targetProfitFixed" em USD).
  * "parceled": recuperação parcelada em "stages" etapas (2, 3, 4 ou mais). Na 1ª vitória da recuperação NÃO volta à base; só reinicia após completar as N etapas e quitar a dívida.
  * "fibonacci": progressão Fibonacci em perdas consecutivas.
  * "anti": Anti-Martingale / Soros (aumenta no WIN até maxLevels, reseta no LOSS).
  * "custom_formula" / "hybrid_rules": usa expressões matemáticas seguras em "formula", "onWinFormula", "onLossFormula", "resetCondition", além de "customVars" e "transitions".
- VARIÁVEIS DISPONÍVEIS NAS FÓRMULAS SEGURAS:
  baseStake, currentStake, lastStake, recoveryDebt, accumulatedLoss, accumulatedProfit, netProfit, lastProfit, lastLossAmount, payoutRatio, netPayoutRatio, wins, losses, ops, winStreak, lossStreak, recoveryActive, recoveryWins, recoveryStep, stages, level, maxStake, targetProfit, recentWinRate, prevWin.
- FUNÇÕES PERMITIDAS NAS FÓRMULAS: min, max, abs, ceil, floor, round, pow, sqrt, clamp, iff. Operadores: + - * / % ^ > >= < <= == != && || ? :.
- NUNCA gere JavaScript arbitrário (sem loops/function/eval); use APENAS expressões matemáticas/booleanas puras nos campos de fórmula.
- "maxStakeMultiplier": 0 significa sem teto artificial além da banca/maxStake da tela.`;

    const { text, model } = await generateAiContent({
      contents: galePrompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json',
      signal: abortCtrl.signal,
      service: 'strategy_generation',
      ownerKey: isAdmin ? 'admin' : (userId ? `u:${userId}` : 'anonymous')
    });

    const parsed: any = extractAndParseAiJson(text);

    const r = parsed?.rule || {};
    const rawType = String(r.type || r.mode || 'multiplier').toLowerCase().trim();
    const typeAliases: Record<string, string> = {
      classic: 'multiplier',
      multiplicador: 'multiplier',
      mathematical: 'multiplier',
      parcels: 'parceled',
      parcelado: 'parceled',
      recover_all: 'target_recovery',
      exact_recovery: 'target_recovery',
      acumulado: 'accumulated_recovery',
      soros: 'anti',
      formula: 'custom_formula',
      adaptive: 'hybrid_rules',
      history_adaptive: 'hybrid_rules'
    };
    const validTypes = [
      'none', 'multiplier', 'sequence', 'target_recovery', 'accumulated_recovery',
      'parceled', 'fibonacci', 'anti', 'custom_formula', 'hybrid_rules'
    ];
    const mappedType = typeAliases[rawType] || rawType;
    const type = validTypes.includes(mappedType) ? mappedType : 'multiplier';

    const factor = Math.max(1.01, Number(r.factor) || 2.0);
    const stages = Math.max(2, Math.min(20, Math.round(Number(r.stages ?? r.parts ?? 2) || 2)));
    const rawMaxLevels = Number(r.maxLevels ?? r.maxSteps ?? 0);
    const maxLevels = Number.isFinite(rawMaxLevels) && rawMaxLevels > 0 ? Math.round(rawMaxLevels) : 0;
    const delayStartLoss = Math.max(1, Math.round(Number(r.delayStartLoss) || 1));
    const recoveryPct = Math.max(1, Number(r.recoveryPct ?? r.recoveryPctPerWin ?? 100) || 100);
    const targetProfitPct = Math.max(0, Number(r.targetProfitPct || 0));
    const targetProfitFixed = Math.max(0, Number(r.targetProfitFixed || 0));
    const rawMaxMult = Number(r.maxStakeMultiplier);
    const maxStakeMultiplier = Number.isFinite(rawMaxMult) && rawMaxMult <= 0 ? 0 : Math.max(1, rawMaxMult || 0);
    const maxRecoveryBudget = Math.max(0, Number(r.maxRecoveryBudget || 0));
    const rawSeq = Array.isArray(r.sequence) ? r.sequence.map(Number).filter((n: number) => Number.isFinite(n) && n > 0) : [];
    const sequence = rawSeq.length >= 2
      ? rawSeq.slice(0, 16).map((n: number) => +(maxStakeMultiplier > 0 ? Math.min(maxStakeMultiplier, Math.max(0.1, n)) : Math.max(0.1, n)).toFixed(2))
      : Array.from({ length: Math.max(3, Math.min(8, maxLevels || 5)) }, (_, i) => +(maxStakeMultiplier > 0 ? Math.min(maxStakeMultiplier, Math.pow(factor, i)) : Math.pow(factor, i)).toFixed(2));

    const safeExpr = (val: unknown) => {
      const s = typeof val === 'string' ? val.trim().slice(0, 500) : '';
      return /^[a-zA-Z0-9_$\s+\-*/%^<>!=&|().,?:]*$/.test(s) ? s : '';
    };

    const customVars: Record<string, number> = {};
    if (r.customVars && typeof r.customVars === 'object') {
      for (const [k, v] of Object.entries(r.customVars).slice(0, 12)) {
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k) && Number.isFinite(Number(v))) {
          customVars[k] = Number(v);
        }
      }
    }

    const transitions = Array.isArray(r.transitions)
      ? r.transitions.slice(0, 10).map((t: any) => ({
          on: t?.on === 'win' ? 'win' : (t?.on === 'loss' ? 'loss' : 'any'),
          condition: safeExpr(t?.condition || '1') || '1',
          action: ['formula', 'set_var', 'reset', 'next_stage', 'stop'].includes(t?.action) ? t.action : 'formula',
          varName: typeof t?.varName === 'string' ? t.varName.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32) : '',
          expr: safeExpr(t?.expr || '')
        }))
      : [];

    const legacyMode = type === 'parceled' ? 'parcels' : type;
    const rule = {
      type,
      mode: legacyMode,
      factor: +factor.toFixed(2),
      stages,
      sequence,
      sequenceMode: r.sequenceMode === 'stake' ? 'stake' : 'multiplier',
      maxSteps: maxLevels || 6,
      maxLevels,
      onMaxLevel: ['cap', 'reset', 'stop'].includes(String(r.onMaxLevel)) ? String(r.onMaxLevel) : 'cap',
      delayStartLoss,
      recoveryPct: +recoveryPct.toFixed(0),
      recoveryPctPerWin: +recoveryPct.toFixed(0),
      targetProfitPct: +targetProfitPct.toFixed(1),
      targetProfitFixed: +targetProfitFixed.toFixed(2),
      maxStakeMultiplier: +maxStakeMultiplier.toFixed(1),
      maxRecoveryBudget: +maxRecoveryBudget.toFixed(2),
      resetOnWin: r.resetOnWin !== false,
      formula: safeExpr(r.formula),
      onWinFormula: safeExpr(r.onWinFormula),
      onLossFormula: safeExpr(r.onLossFormula),
      resetCondition: safeExpr(r.resetCondition),
      customVars,
      transitions
    };

    const previewStakes: number[] = [];
    const walkthrough: Array<{ step: number; event: string; stake: number; debtAfter: number; netProfitAfter: number }> = [];
    const netRatio = Math.max(0.1, payoutRatio - 1);
    let simDebt = 0;
    let simStake = baseStake;
    let simNet = 0;
    for (let lossIdx = 0; lossIdx <= 5; lossIdx++) {
      let nextStake = baseStake;
      if (lossIdx > 0) {
        simDebt = +(simDebt + simStake).toFixed(2);
        simNet = +(simNet - simStake).toFixed(2);
      }
      if (lossIdx >= delayStartLoss) {
        const effStep = lossIdx - delayStartLoss + 1;
        if (type === 'sequence') {
          const v = sequence[Math.min(effStep - 1, sequence.length - 1)] || 1;
          nextStake = rule.sequenceMode === 'stake' ? v : baseStake * v;
        } else if (type === 'parceled') {
          nextStake = Math.max(baseStake, (simDebt / stages) / netRatio);
        } else if (type === 'target_recovery' || type === 'accumulated_recovery') {
          const extra = type === 'accumulated_recovery' ? (targetProfitFixed > 0 ? targetProfitFixed : baseStake * (targetProfitPct / 100)) : 0;
          nextStake = Math.max(baseStake, ((simDebt * (recoveryPct / 100)) + extra) / netRatio);
        } else if (type === 'fibonacci') {
          let a = 1, b = 1;
          for (let k = 1; k < effStep; k++) { const n = a + b; a = b; b = n; }
          nextStake = baseStake * a;
        } else if (type === 'anti') {
          nextStake = baseStake;
        } else {
          nextStake = baseStake * Math.pow(factor, effStep);
        }
      }
      if (maxStakeMultiplier > 0) nextStake = Math.min(baseStake * maxStakeMultiplier, nextStake);
      simStake = +(Math.max(0.35, nextStake)).toFixed(2);
      previewStakes.push(simStake);
      if (lossIdx > 0 && lossIdx <= 3) {
        walkthrough.push({
          step: lossIdx,
          event: `Após ${lossIdx}ª LOSS`,
          stake: simStake,
          debtAfter: simDebt,
          netProfitAfter: simNet
        });
      }
    }

    const galeName = String(parsed?.gale_name || 'Martingale Universal IA').trim().slice(0, 60);
    const description = String(parsed?.description || 'Martingale personalizado gerado pela IA.').trim();
    const explanation = String(parsed?.explanation || 'Regra de Martingale universal configurada pela IA.').trim();
    const riskNotes = String(parsed?.riskNotes || parsed?.risks || 'Gerencie Stop Loss e Stake Máxima conforme o saldo da sua conta.').trim();

    const impossibilityChecks: string[] = [];
    if (typeof parsed?.impossibilityWarning === 'string' && parsed.impossibilityWarning.trim()) {
      impossibilityChecks.push(parsed.impossibilityWarning.trim());
    }
    if (payoutRatio <= 1.15 && type === 'multiplier' && factor <= 2.0 && rule.resetOnWin) {
      impossibilityChecks.push(`Payout baixo (${payoutRatio.toFixed(2)}x): multiplicador ${factor}x não recupera 1 perda em 1 vitória; recomendado usar Recuperação Exata ou Parcelada.`);
    }
    if (maxStakeMultiplier > 0 && maxStakeMultiplier < 1) {
      impossibilityChecks.push('Teto maxStakeMultiplier inferior a 1x da stake base é contraditório.');
    }

    const defaultReadableFormula = rule.formula
      || (type === 'parceled'
        ? `(recoveryDebt / etapasRestantes(${stages})) / netPayoutRatio`
        : (type === 'target_recovery'
          ? `(recoveryDebt * ${recoveryPct}%) / netPayoutRatio`
          : (type === 'accumulated_recovery'
            ? `((recoveryDebt * ${recoveryPct}%) + lucroAlvo) / netPayoutRatio`
            : (type === 'fibonacci'
              ? `baseStake * fibonacci(lossStreak)`
              : (type === 'sequence'
                ? `baseStake * sequencia[${sequence.join(', ')}]`
                : (type === 'anti'
                  ? `baseStake * ${factor}^winStreak`
                  : `baseStake * (${factor}^lossStreak)`))))));

    const responsePayload = {
      ok: true,
      gale_name: galeName,
      description,
      explanation,
      formula_readable: String(parsed?.formula_readable || defaultReadableFormula).trim(),
      variables_used: Array.isArray(parsed?.variables_used) && parsed.variables_used.length
        ? parsed.variables_used
        : ['baseStake', 'currentStake', 'recoveryDebt', 'netPayoutRatio', 'lossStreak', 'stages'],
      win_condition: String(parsed?.win_condition || (type === 'parceled'
        ? `Abate o lucro líquido confirmado da dívida; avança etapa (só retorna à base após ${stages} vitórias e recoveryDebt <= 0).`
        : 'Abate o lucro líquido da dívida acumulada e retorna à stake base quando a meta/dívida estiver quitada.')).trim(),
      loss_condition: String(parsed?.loss_condition || 'Soma a perda realizada à dívida (recoveryDebt) e calcula a próxima stake pela regra configurada.').trim(),
      debt_rule: String(parsed?.debt_rule || 'Dívida = soma das perdas realizadas menos lucros líquidos confirmados durante a recuperação, sempre adaptada ao payout real da cotação.').trim(),
      impossibilityWarning: impossibilityChecks.join(' | '),
      walkthrough,
      riskNotes,
      rule,
      universalConfig: {
        name: galeName,
        description,
        explanation,
        riskNotes,
        aiGenerated: true,
        source: 'ai',
        ...rule
      },
      preview_stakes: previewStakes,
      ai_model: model
    };
    if (dedupeKey) aiRequestDedupe.set(dedupeKey, { status: 'done', payload: responsePayload, ts: Date.now() });
    return res.json(responsePayload);
  } catch (err: any) {
    if (dedupeKey) aiRequestDedupe.delete(dedupeKey);
    console.error('[API /api/ai/kaizen-gale Error]:', err);
    const classified = classifyAiError(err);
    return res.status(classified.status).json({
      code: classified.code,
      error: classified.message
    });
  }
});

// 4. ENDPOINT EXCLUSIVO ADMIN: GERAR RELATÓRIO EXECUTIVO DE ATIVIDADE KAIZÉN (/api/admin/kaizen-report)
app.post('/api/admin/kaizen-report', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const recentChats = db.prepare(`
      SELECT user_email, user_name, question, answer_summary, created_at
      FROM ai_chat_logs
      ORDER BY created_at DESC LIMIT 60
    `).all() as any[];

    const recentGens = db.prepare(`
      SELECT l.strategy_name, l.target, l.prompt_summary, l.success, l.created_at, u.email as user_email, u.name as user_name
      FROM ai_generation_logs l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.created_at DESC LIMIT 60
    `).all() as any[];

    const scopeSummary = `${recentChats.length} perguntas no chat · ${recentGens.length} criações de estratégias`;

    if (recentChats.length === 0 && recentGens.length === 0) {
      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const emptyReport = '### 📊 Relatório Kaizén AI\n\nAinda não existem interações de utilizadores normais registadas no chat ou gerações de estratégias para sintetizar.';
      db.prepare(`
        INSERT INTO admin_ai_reports (id, model, scope_summary, report_markdown, created_at)
        VALUES (?, 'system', ?, ?, ?)
      `).run(id, scopeSummary, emptyReport, nowIso);
      const report = db.prepare('SELECT * FROM admin_ai_reports WHERE id = ?').get(id);
      return res.json({ ok: true, report });
    }

    const chatLines = recentChats.slice(0, 40).map((c, idx) =>
      `${idx + 1}. [${c.user_email || 'utilizador'}] Pergunta: "${String(c.question || '').slice(0, 220)}"`
    ).join('\n');

    const genLines = recentGens.slice(0, 40).map((g, idx) =>
      `${idx + 1}. [${g.user_email || 'utilizador'}] (${g.target}, ${g.success ? 'OK' : 'FALHA'}) ${g.strategy_name || 'Sem nome'} — "${String(g.prompt_summary || '').slice(0, 180)}"`
    ).join('\n');

    const reportPrompt = `Gere um relatório executivo confidencial EXCLUSIVO para o Administrador do Deriv Pro Bot resumindo o uso recente da Kaizén AI pelos utilizadores.

PERGUNTAS RECENTES NO CHAT (${recentChats.length}):
${chatLines || 'Nenhuma pergunta registada.'}

ESTRATÉGIAS GERADAS RECENTEMENTE (${recentGens.length}):
${genLines || 'Nenhuma geração registada.'}

Estruture o relatório em Markdown claro e objetivo em português com:
1. **Resumo Executivo** (volume e comportamento geral)
2. **Principais Dúvidas & Tópicos Pedidos no Chat**
3. **Tendências de Estratégias & Mercados Procurados**
4. **Recomendações para o Administrador** (robôs que vale adicionar ao catálogo público, alertas de suporte ou ajustes de limites).`;

    const { text, model } = await generateAiContent({
      contents: reportPrompt,
      systemInstruction: 'Você é o módulo de inteligência analítica administrativa do Deriv Pro Bot. Gere relatórios claros, acionáveis e concisos em português.',
      service: 'analysis',
      ownerKey: 'admin'
    });

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO admin_ai_reports (id, model, scope_summary, report_markdown, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, model, scopeSummary, text.trim(), nowIso);

    const report = db.prepare('SELECT * FROM admin_ai_reports WHERE id = ?').get(id);
    return res.json({ ok: true, report });
  } catch (err: any) {
    console.error('[API /api/admin/kaizen-report Error]:', err);
    const classified = classifyAiError(err);
    return res.status(classified.status).json({
      code: classified.code,
      error: classified.message
    });
  }
});

// Proxy server-side para API da Deriv (evita CORS e perda de cabeçalhos de autenticação)
app.all('/api/deriv*', async (req: Request, res: Response) => {
  try {
    const auth = resolveAuth(req);
    if (!auth) {
      return res.status(401).json({ error: 'Autenticação necessária para comunicar com a API Deriv.' });
    }
    if (auth.subjectType === 'user' && auth.user?.age !== null && Number(auth.user?.age) < 18) {
      return res.status(403).json({
        code: 'AGE_RESTRICTED',
        error: 'Utilizadores menores de 18 anos não têm acesso à ligação de API ou operações financeiras reais.'
      });
    }
    const subPath = req.url.replace(/^\/api\/deriv/, '') || req.url;
    const targetUrl = `https://api.derivws.com/trading/v1/options${subPath}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };

    if (req.headers['authorization']) {
      headers['Authorization'] = String(req.headers['authorization']);
    }
    if (req.headers['deriv-app-id']) {
      headers['Deriv-App-ID'] = String(req.headers['deriv-app-id']);
    }

    const options: RequestInit = {
      method: req.method,
      headers
    };

    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body && Object.keys(req.body).length > 0) {
      options.body = JSON.stringify(req.body);
    }

    const derivRes = await fetch(targetUrl, options);
    const text = await derivRes.text();

    res.status(derivRes.status);
    res.setHeader('Content-Type', derivRes.headers.get('content-type') || 'application/json');
    return res.send(text);
  } catch (err: any) {
    console.error('[Deriv Proxy Error]:', err);
    return res.status(502).json({
      error: 'Erro no proxy com a API da Deriv: ' + (err.message || String(err))
    });
  }
});

// Fallback JSON para rotas /api/* inexistentes (nunca devolver index.html para API)
app.all('/api/*', (_req: Request, res: Response) => {
  return res.status(404).json({ error: 'Endpoint de API não encontrado.', code: 'API_NOT_FOUND' });
});

// Inicialização do servidor com Vite em modo middleware (dev) ou dist/ estático controlado (prod)
async function startServer() {
  const distDir = path.resolve(__dirname, 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const hasProdDist = fs.existsSync(distIndexPath);

  if (process.env.NODE_ENV === 'production' && hasProdDist) {
    app.use(express.static(distDir, {
      index: false,
      setHeaders: (res, filePath) => {
        const norm = filePath.replace(/\\/g, '/').toLowerCase();
        if (norm.endsWith('/index.html') || norm.endsWith('/version.json') || norm.endsWith('/sw.js')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        } else if (norm.includes('/assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (norm.endsWith('.js')) {
          res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      }
    }));

    app.get('*', (req: Request, res: Response) => {
      // Não servir index.html se o pedido for claramente para ficheiro estático ausente
      if (/\.(js|mjs|css|json|png|jpg|jpeg|svg|ico|map|woff2?|sqlite)$/i.test(req.path)) {
        return res.status(404).type('text/plain').send('Recurso estático não encontrado.');
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      return res.sendFile(distIndexPath);
    });
  } else {
    if (process.env.NODE_ENV === 'production' && !hasProdDist) {
      console.warn('[Deriv Pro Bot] Aviso: dist/index.html ausente em produção; a usar fallback Vite SPA.');
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Deriv Pro Bot ${APP_VERSION_INFO.releaseTag}] Servidor Full-Stack rodando na porta ${PORT} (${process.env.NODE_ENV || 'development'})`);
  });
}

if (!IS_VERCEL) {
  startServer().catch(err => {
    console.error('[Server Start Error]:', err);
  });
}

export default app;
