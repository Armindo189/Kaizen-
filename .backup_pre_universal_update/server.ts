import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import {
  db,
  initDatabase,
  liftExpiredBans,
  cleanupInactiveDerivCredentials
} from './server/db.js';
import {
  createApiRouter,
  requireAuth,
  requireAdmin,
  resolveAuth,
  buildQuotaInfo,
  FREE_AI_STRATEGY_LIMIT
} from './server/routes.js';

dotenv.config();
initDatabase();
liftExpiredBans();
cleanupInactiveDerivCredentials(7);

// Processo automático periódico: desbloqueia bans expirados e limpa credenciais API após 7 dias sem login
const maintenanceTimer = setInterval(() => {
  try {
    liftExpiredBans();
    cleanupInactiveDerivCredentials(7);
  } catch (e) {
    console.error('[Maintenance Job Error]:', e);
  }
}, 15 * 60 * 1000);
if (typeof maintenanceTimer.unref === 'function') maintenanceTimer.unref();

const app = express();
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
const aiGenerationLocks = new Set<string>();

function sanitizePromptForAi(text: string): string {
  return String(text || '')
    .replace(/pat_[a-zA-Z0-9_\-]+/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[a-zA-Z0-9_\-\.]+/gi, 'Bearer [REDACTED]');
}

app.use(express.json({ limit: '12mb' }));

// Bloqueia acesso HTTP direto a ficheiros sensíveis e base de dados
app.use((req: Request, res: Response, next) => {
  const p = req.path.toLowerCase();
  if (
    p.startsWith('/.env') ||
    p.startsWith('/data') ||
    p.startsWith('/server') ||
    p.startsWith('/supabase') ||
    p.endsWith('.sqlite') ||
    p.endsWith('.sqlite-wal') ||
    p.endsWith('.sqlite-shm')
  ) {
    return res.status(403).json({ error: 'Acesso proibido.' });
  }
  return next();
});

app.use('/api', createApiRouter());

// Inicializar Google Gen AI SDK
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' }
  }
});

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
   - HÍBRIDA DASH: opera com 1 a 6 gráficos simultâneos (definido na criação da estratégia em graphCount). Cada gráfico ativo possui seu próprio WebSocket independente. A estratégia analisa todos os gráficos em ctx.markets e decide em qual mercado/gráfico emitir a ordem (tick.market). Gráficos fora do limite graphCount ficam inativos.

4. REGRAS DO MOTOR:
   - Cooldown obrigatório de 5 segundos entre entradas reais (o resultado da operação aparece imediatamente assim que a Deriv responde, sem esperar o cooldown).
   - Dois modos de Martingale:
     * 'strategy': a própria estratégia ajusta a stake no callback onTrade(result, ctx) via parâmetros.
     * 'dashboard': o motor do Dashboard controla a progressão do multiplicador após perdas.
     * NUNCA misturar os dois modos.

5. PADRÃO UNIFICADO DE ESTRATÉGIAS JAVASCRIPT:
   const strategy = {
     name: "...",
     config: {
       type: "dashboard" ou "hybrid",
       parameters: { stake: { type: "number", default: 0.35 }, ... },
       management: { martingale: { mode: "strategy" ou "dashboard" } },
       payoutBook: { ... },
       markets: ["R_10", ...] // se híbrida
     },
     state: { ... },
     onStart(ctx) {},
     onTick(tick, ctx) {},
     onTrade(result, ctx) {},
     onStop(ctx) {}
   };
   Em onTick, dispara compras através de:
   buy({
     market: tick.market,
     contract_type: "DIGITOVER",
     barrier: 1, // se aplicável
     duration: 1,
     duration_unit: "t",
     amount: stake
   });
   Para pausas de segurança contra sequências de perdas: pause(segundos);
`;

const AI_MODEL_CHAIN = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

function buildAiModelConfig(model: string, options: { systemInstruction?: string; responseMimeType?: string } = {}) {
  const config: any = {};
  if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
  if (options.responseMimeType) config.responseMimeType = options.responseMimeType;
  // gemini-4-hydrogen requer LOW (não suporta MINIMAL); gemini-3.1-flash-lite aceita MINIMAL
  config.thinkingConfig = {
    thinkingLevel: model.includes('hydrogen') ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL
  };
  return config;
}

function withTimeoutPromise<T>(promise: Promise<T>, ms: number, label = 'Timeout na IA'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      val => { clearTimeout(timer); resolve(val); },
      err => { clearTimeout(timer); reject(err); }
    );
  });
}

// Função geradora com resiliência, timeout estrito e fallback automático entre modelos
async function generateAiContent(options: {
  contents: string;
  systemInstruction?: string;
  responseMimeType?: string;
}) {
  let lastError: any = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise(r => setTimeout(r, 500));
    }
    for (const model of AI_MODEL_CHAIN) {
      try {
        const config = buildAiModelConfig(model, options);
        const res = await withTimeoutPromise(
          ai.models.generateContent({
            model,
            contents: options.contents,
            config
          }),
          18000 > 0 ? 28000 : 28000,
          `Timeout (28s) no modelo ${model}`
        );

        if (res && res.text) {
          return { text: res.text, model };
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[AI Server] Tentativa (tentativa ${attempt + 1}) no modelo ${model} falhou: ${err.message?.slice(0, 120)}.`);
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
app.post('/api/ai/ask', requireAuth, async (req: Request, res: Response) => {
  try {
    const auth = req.auth!;
    const isAdmin = auth.subjectType === 'admin';
    const rawQ = req.body?.question;
    const { stream, history } = req.body;
    const question = sanitizePromptForAi(rawQ || '');
    if (!question || typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({ error: 'Pergunta não informada.' });
    }

    let quotaInfo = buildQuotaInfo(null, true);
    if (!isAdmin && auth.userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(auth.userId) as any;
      quotaInfo = buildQuotaInfo(freshUser, false);
    }

    const quotaContextLine = quotaInfo.unlimited
      ? 'COTA DO UTILIZADOR: Acesso ILIMITADO à criação de estratégias.'
      : `COTA DO UTILIZADOR PARA CRIAÇÃO DE ESTRATÉGIAS: Usadas ${quotaInfo.used} de ${quotaInfo.limit} (Restantes: ${quotaInfo.remaining}).${!quotaInfo.canGenerate ? ' LIMITE DE CRIAÇÃO ATINGIDO — ainda podes responder normalmente a dúvidas, análises e explicações no chat, mas NÃO oferte criar estratégia nova (informa educadamente que atingiu o limite e pode solicitar aumento à administração).' : ''}`;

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
   - Se o usuário ainda tiver cota disponível (${quotaInfo.canGenerate ? 'SIM' : 'NÃO'}): sempre que a pergunta tiver relação com estratégias (ex: pedir uma estratégia, ideias de entrada, qual contrato operar, gerenciamento, sugestão de setup, como operar determinado dígito/tendência) OU sempre que você sugerir/descrever qualquer estratégia na resposta, NO FIM da resposta pergunte explicitamente se deseja que você já crie e guarde essa estratégia agora (ex.: "✨ Deseja que eu já crie e guarde essa estratégia para você agora? Responda **Sim** (e informe se prefere para **Dashboard** ou **Híbrida**, ou apenas **Sim**)!").
   - Se o usuário já atingiu o limite (${!quotaInfo.canGenerate ? 'SIM' : 'NÃO'}), responda normalmente a quaisquer dúvidas ou conceitos do sistema, sem bloquear o chat, e apenas avise se ele pedir para criar uma nova estratégia.
   - Se a pergunta for puramente técnica/informativa sem relação com criar ou sugerir uma estratégia (ex: "como funciona o cooldown de 5s?"), NÃO force a oferta de criação.`;

    const wantsStream = stream === true || req.headers.accept?.includes('text/event-stream');

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (typeof (res as any).flushHeaders === 'function') {
        (res as any).flushHeaders();
      }

      let streamSuccess = false;
      let accumulatedText = '';
      let usedModel: string = AI_MODEL_CHAIN[0];

      for (const model of AI_MODEL_CHAIN) {
        try {
          usedModel = model;
          const responseStream = await withTimeoutPromise(
            ai.models.generateContentStream({
              model,
              contents: prompt,
              config: buildAiModelConfig(model, { systemInstruction: DERIV_BOT_SYSTEM_PROMPT })
            }),
            16000,
            `Timeout ao iniciar stream (${model})`
          );

          const iterator = responseStream[Symbol.asyncIterator]();
          while (true) {
            const step = await withTimeoutPromise(
              iterator.next(),
              accumulatedText ? 14000 : 16000,
              `Timeout durante stream (${model})`
            );
            if (step.done) break;
            const chunkText = step.value?.text || '';
            if (chunkText) {
              accumulatedText += chunkText;
              res.write(`data: ${JSON.stringify({ chunk: chunkText, model })}\n\n`);
              if (typeof (res as any).flush === 'function') (res as any).flush();
            }
          }
          if (!accumulatedText.trim()) {
            throw new Error(`Stream vazio retornado por ${model}`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
          streamSuccess = true;
          logAiChatQuestion(auth, question, accumulatedText, usedModel);
          break;
        } catch (streamErr: any) {
          console.warn(`[AI Stream] Falha no modelo ${model}: ${streamErr.message}`);
          if (accumulatedText.trim()) {
            res.write('data: [DONE]\n\n');
            res.end();
            streamSuccess = true;
            logAiChatQuestion(auth, question, accumulatedText, usedModel);
            break;
          }
        }
      }

      if (!streamSuccess) {
        try {
          const fallback = await generateAiContent({
            contents: prompt,
            systemInstruction: DERIV_BOT_SYSTEM_PROMPT
          });
          const words = (fallback.text || '').split(' ');
          for (const w of words) {
            res.write(`data: ${JSON.stringify({ chunk: w + ' ', model: fallback.model })}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
          logAiChatQuestion(auth, question, fallback.text || '', fallback.model);
          return;
        } catch (fbErr: any) {
          res.write(`data: ${JSON.stringify({ error: fbErr.message || 'Erro ao gerar resposta com a IA.' })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
      }
      return;
    }

    const { text, model } = await generateAiContent({
      contents: prompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT
    });

    logAiChatQuestion(auth, question, text.trim(), model);

    return res.json({
      answer: text.trim(),
      model,
      quota: quotaInfo,
      timestamp: new Date().toISOString()
    });
  } catch (err: any) {
    console.error('[API /api/ai/ask Error]:', err);
    return res.status(500).json({
      error: 'Erro na comunicação com a IA na nuvem: ' + (err.message || String(err))
    });
  }
});

// 2. ENDPOINT: CRIAR ESTRATÉGIA (/api/ai/strategy) — COM VALIDAÇÃO DE COTA NO BACKEND
app.post('/api/ai/strategy', requireAuth, async (req: Request, res: Response) => {
  const auth = req.auth!;
  const isAdmin = auth.subjectType === 'admin';
  const userId = auth.userId;

  if (!isAdmin && userId) {
    if (aiGenerationLocks.has(userId)) {
      return res.status(429).json({
        code: 'AI_CONCURRENT_REQUEST',
        error: 'Já existe uma geração de estratégia em curso para a sua conta. Aguarde a conclusão antes de iniciar outra.'
      });
    }
    aiGenerationLocks.add(userId);
  }

  try {
    if (!isAdmin && userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      if (!freshUser) {
        return res.status(401).json({ error: 'Conta não encontrada.' });
      }
      const preQuota = buildQuotaInfo(freshUser, false);
      if (!preQuota.canGenerate) {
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
    const mg = mgMode === 'dashboard' ? 'dashboard' : 'strategy';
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

PREFERÊNCIAS BASE DO PAINEL (respeite estas preferências, MAS se o usuário pediu explicitamente valores diferentes no texto como outra stake, outro martingale ou outro mercado, priorize o que o usuário descreveu no texto):
- Destino sugerido: ${stratTarget} (${stratTarget === 'hybrid' ? 'Híbrida Dash com até 10 gráficos simultâneos; o utilizador liga/desliga individualmente cada gráfico no painel' : 'Dashboard Principal'})
- Mercados disponíveis: ${parsedMarkets.slice(0, 10).join(', ')}
- Stake Inicial base: $${stake.toFixed(2)} (mínimo absoluto Deriv: $0.35)
- Modo de Martingale base: "${mg}" ('strategy' = a própria estratégia calcula a próxima stake em onTrade sem teto forçado; 'dashboard' = o motor do Dashboard calcula após perda; NUNCA misture os dois)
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
         martingale: { type: "number", label: "Multiplicador Martingale", required: true, default: 2.0 },
         maxLoss: { type: "number", label: "Máx. Perdas para Pausa", required: true, default: 3 }
       },
       management: { martingale: { mode: "${mg}" } },
       payoutBook: {}
     },
     state: { lossCount: 0, totalTicks: 0, currentStake: ${stake} },
     onStart(ctx) { ... },
     onTick(tick, ctx) { ... },
     onTrade(result, ctx) { ... },
     onStop(ctx) { ... }
   };
4. Propriedades REAIS disponíveis em tempo de execução:
   - tick: { price, quote, digit, epoch, market, symbol }
   - ctx: { market, markets, digitPercentages (Array[10] de 0 a 100), digitFrequencies (Array[10] contagens), lastDigits (Array dos últimos dígitos), ticks, balance, parameters, positions (Array de ordens abertas), session: { profit, trades, wins, losses } }
   - Para evitar múltiplas entradas simultâneas enquanto uma ordem está aberta, inclua sempre: if (ctx.positions && ctx.positions.length > 0) return;
   - Para comprar: buy({ market: tick.market || ctx.market, contract_type: "DIGITOVER", barrier: 1, duration: 1, duration_unit: "t", amount: stakeAtual });
     (Não envie "barrier" ou deixe undefined/null se contract_type for DIGITEVEN, DIGITODD, CALL ou PUT; para CALL/PUT duration >= 5).
   - Para pausa de segurança após perdas seguidas: pause(segundos);
   - Em onTrade(result, ctx): result possui { win (boolean), profit (number), stake (number), payout (number), market (string) }.
     Se martingale.mode === "strategy", atualize this.state.currentStake em onTrade (dobra/multiplica na perda com limite seguro, reseta para ctx.parameters.stake no win). Se mode === "dashboard", mantenha a stake fixa em ctx.parameters.stake pois o motor controla o martingale.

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
    "martingale_mode": "${mg}",
    "martingale_factor": 2.0,
    "stop_win": 5.0,
    "stop_loss": 5.0
  },
  "behavior": "Comportamento quando ocorrem perdas e proteções ativadas",
  "suggested_improvements": [
    { "title": "Melhoria 1", "description": "Descrição da melhoria que pode virar próxima versão", "impact": "Impacto esperado" }
  ],
  "js_code": "Código JavaScript executável completo seguindo exatamente o padrão const strategy = { ... } acima.",
  "explanation": "Mensagem amigável com emojis explicando a estratégia montada a partir da descrição do usuário"
}
`;

    const { text, model } = await generateAiContent({
      contents: requestDetails,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json'
    });

    let parsedProposal: any;
    try {
      parsedProposal = JSON.parse(text);
    } catch (_) {
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      parsedProposal = JSON.parse(cleaned);
    }

    // Normalização estrita de conformidade com o motor Deriv Pro Bot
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
      martingale_mode: parsedProposal?.management?.martingale_mode === 'dashboard' ? 'dashboard' : (parsedProposal?.management?.martingale_mode === 'strategy' ? 'strategy' : mg),
      martingale_factor: Math.max(1, Number(parsedProposal?.management?.martingale_factor) || 2.0),
      stop_win: Math.max(0, Number(parsedProposal?.management?.stop_win) || 5.0),
      stop_loss: Math.max(0, Number(parsedProposal?.management?.stop_loss) || 5.0)
    };
    if (typeof parsedProposal.js_code === 'string') {
      parsedProposal.js_code = parsedProposal.js_code
        .replace(/^```(?:javascript|js)?\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();
    }

    parsedProposal.ai_model = model;

    // Incrementa cota e grava registo APENAS após geração e validação bem-sucedidas
    let updatedQuota: any = buildQuotaInfo(null, true);
    if (!isAdmin && userId) {
      const freshAfter = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      const postCheck = buildQuotaInfo(freshAfter, false);
      if (!postCheck.canGenerate) {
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
      const refreshedUser = { ...freshAfter, ai_strategies_count: nextCount };
      updatedQuota = buildQuotaInfo(refreshedUser, false);
    }

    parsedProposal.quota = updatedQuota;
    return res.json(parsedProposal);

  } catch (err: any) {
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
    return res.status(500).json({
      error: 'Falha ao gerar estratégia com a IA: ' + (err.message || String(err))
    });
  } finally {
    if (!isAdmin && userId) {
      aiGenerationLocks.delete(userId);
    }
  }
});

// 2B. ENDPOINT: CRIAR ESTRATÉGIA PARA DERIV ACCUMULATORS (/api/ai/accumulators-strategy)
app.post('/api/ai/accumulators-strategy', requireAuth, async (req: Request, res: Response) => {
  const auth = req.auth!;
  const isAdmin = auth.subjectType === 'admin';
  const userId = auth.userId;

  if (!isAdmin && userId) {
    if (aiGenerationLocks.has(userId)) {
      return res.status(429).json({
        code: 'AI_CONCURRENT_REQUEST',
        error: 'Já existe uma geração de estratégia em curso para a sua conta. Aguarde a conclusão antes de iniciar outra.'
      });
    }
    aiGenerationLocks.add(userId);
  }

  try {
    if (!isAdmin && userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      if (!freshUser) {
        return res.status(401).json({ error: 'Conta não encontrada.' });
      }
      const preQuota = buildQuotaInfo(freshUser, false);
      if (!preQuota.canGenerate) {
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
      responseMimeType: 'application/json'
    });

    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      parsed = JSON.parse(cleaned);
    }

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

    // Bloqueio defensivo se o código gerado mencionar contratos proibidos de dígitos
    if (/DIGITOVER|DIGITUNDER|DIGITDIFF|DIGITMATCH|DIGITEVEN|DIGITODD/i.test(normalized.js_code)) {
      normalized.js_code = '';
    }

    if (!isAdmin && userId) {
      const freshAfter = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      const postCheck = buildQuotaInfo(freshAfter, false);
      if (!postCheck.canGenerate) {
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
      normalized.quota = buildQuotaInfo({ ...freshAfter, ai_strategies_count: nextCount }, false);
    }

    return res.json(normalized);
  } catch (err: any) {
    console.error('[API /api/ai/accumulators-strategy Error]:', err);
    return res.status(500).json({
      error: 'Falha ao gerar estratégia de Acumuladores com a IA: ' + (err.message || String(err))
    });
  } finally {
    if (!isAdmin && userId) {
      aiGenerationLocks.delete(userId);
    }
  }
});

// 2C. ENDPOINT: GERAR ESTRATÉGIA DEDICADA PARA DERIV TURBOS (/api/ai/turbos-strategy)
app.post('/api/ai/turbos-strategy', requireAuth, async (req: Request, res: Response) => {
  const userId = req.auth?.subjectType === 'user' ? req.auth.user?.id : null;
  const isAdmin = req.auth?.subjectType === 'admin';

  if (req.auth?.subjectType === 'user' && req.auth.user?.age !== null && Number(req.auth.user?.age) < 18) {
    return res.status(403).json({
      code: 'AGE_RESTRICTED',
      error: 'Utilizadores menores de 18 anos não têm acesso à geração avançada de estratégias.'
    });
  }

  if (!isAdmin && userId) {
    if (aiGenerationLocks.has(userId)) {
      return res.status(429).json({
        error: 'Já existe uma geração de estratégia em curso para a tua conta. Aguarda a conclusão antes de pedir outra.'
      });
    }
    aiGenerationLocks.add(userId);
  }

  try {
    if (!isAdmin && userId) {
      const freshUser = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      if (!freshUser) {
        return res.status(401).json({ error: 'Conta não encontrada.' });
      }
      const preQuota = buildQuotaInfo(freshUser, false);
      if (!preQuota.canGenerate) {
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
      responseMimeType: 'application/json'
    });

    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      parsed = JSON.parse(cleaned);
    }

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
      const freshAfter = db.prepare('SELECT id, ai_access_tier, ai_strategies_count, ai_strategy_limit FROM users WHERE id = ?').get(userId) as any;
      const postCheck = buildQuotaInfo(freshAfter, false);
      if (!postCheck.canGenerate) {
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
      normalized.quota = buildQuotaInfo({ ...freshAfter, ai_strategies_count: nextCount }, false);
    }

    return res.json(normalized);
  } catch (err: any) {
    console.error('[API /api/ai/turbos-strategy Error]:', err);
    return res.status(500).json({
      error: 'Falha ao gerar estratégia de Turbos com a IA: ' + (err.message || String(err))
    });
  } finally {
    if (!isAdmin && userId) {
      aiGenerationLocks.delete(userId);
    }
  }
});

// 3. ENDPOINT: ANALISAR ESTRATÉGIA EXISTENTE (/api/ai/analyze)
app.post('/api/ai/analyze', requireAuth, async (req: Request, res: Response) => {
  try {
    const { strategyCode, strategyName, question, isHybrid } = req.body;

    const prompt = `Analise detalhadamente a seguinte estratégia do Deriv Pro Bot:
Nome: "${strategyName || 'Estratégia'}"
Tipo: ${isHybrid ? 'Híbrida Multi-Gráficos' : 'Dashboard'}
Pergunta/Objetivo: "${question || 'Análise geral de risco e oportunidades de melhoria'}"

Código/Configuração:
\`\`\`javascript
${strategyCode || '// Sem código explícito'}
\`\`\`

Responda em formato JSON estruturado com:
{
  "diagnostic": "Diagnóstico aprofundado do funcionamento e dos riscos da estratégia",
  "strengths": ["Ponto forte 1", "Ponto forte 2"],
  "weaknesses": ["Ponto de atenção ou vulnerabilidade 1", "Vulnerabilidade 2"],
  "suggestions": ["Sugestão de melhoria 1", "Sugestão de melhoria 2"],
  "riskRating": "BAIXO|MODERADO|ALTO",
  "recommendedAction": "Ação recomendada para o usuário"
}`;

    const { text, model } = await generateAiContent({
      contents: prompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json'
    });

    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      parsed = JSON.parse(cleaned);
    }

    parsed.ai_model = model;
    return res.json(parsed);

  } catch (err: any) {
    console.error('[API /api/ai/analyze Error]:', err);
    return res.status(500).json({
      error: 'Falha ao analisar estratégia com a IA: ' + (err.message || String(err))
    });
  }
});

// 3B. ENDPOINT: GERAR MARTINGALE PERSONALIZADO KAIZÉN IA (/api/ai/kaizen-gale)
app.post('/api/ai/kaizen-gale', requireAuth, async (req: Request, res: Response) => {
  try {
    const rawPrompt = sanitizePromptForAi(String(req.body?.prompt || '')).trim();
    if (!rawPrompt) {
      return res.status(400).json({ error: 'Descreva como deseja que o seu Martingale/Gale funcione.' });
    }
    const baseStake = Math.max(0.35, Number(req.body?.baseStake || 0.5));

    const galePrompt = `Você recebeu uma descrição em linguagem livre de um usuário para criar uma REGRA DE MARTINGALE (GALE) personalizada para o módulo Kaizén Autonomous do Deriv Pro Bot.
No Kaizén Autonomous, quando ocorre perda, o motor reanalisa e escolhe um "Robô de Gale" (estratégia com alta taxa de retorno, mais acertos e menos perdas consecutivas) e aplica a progressão de stake definida por esta regra até recuperar o prejuízo do ciclo.

PEDIDO DO USUÁRIO:
"${rawPrompt}"

Stake base atual da sessão: $${baseStake.toFixed(2)}

RETORNE EXCLUSIVAMENTE UM OBJETO JSON VÁLIDO com a estrutura exata:
{
  "gale_name": "Nome curto e claro do Martingale (máx. 40 caracteres)",
  "description": "Resumo objetivo de 1 frase",
  "explanation": "Explicação detalhada e didática em português (2 a 4 parágrafos curtos com tópicos) explicando como este Martingale opera na prática após perdas, qual a progressão de stakes, como protege a banca e quando retorna ao valor base.",
  "rule": {
    "mode": "multiplier | sequence | target_recovery | parcels",
    "factor": 2.0,
    "sequence": [1, 2, 4, 8],
    "maxSteps": 5,
    "delayStartLoss": 1,
    "recoveryPctPerWin": 100,
    "maxStakeMultiplier": 12
  }
}

Regras dos campos em "rule":
- "mode":
  * "multiplier": multiplica a stake base pelo "factor" elevado ao degrau (após delayStartLoss perdas).
  * "sequence": usa os multiplicadores exatos do array "sequence" (ex: [1, 1.5, 2.5, 4.0]).
  * "target_recovery" ou "recover_all": calcula dinamicamente a stake para recuperar "recoveryPctPerWin"% da perda acumulada do ciclo usando o payout real do Robô de Gale escolhido (recuperar tudo num acerto).
  * "parcels": divide a recuperação gradualmente ao longo das parcelas/degraus sem saltos bruscos.
- "factor": número >= 1.05 (livre, sem teto artificial).
- "sequence": array de 2 a 12 números positivos (ex: [1, 1.8, 3.2, 5.5]).
- "maxSteps": inteiro >= 1 (0 = ilimitado).
- "delayStartLoss": inteiro >= 1 (1 = ativa gale logo após a 1ª perda; 2 = espera 2 perdas antes de multiplicar, etc.).
- "recoveryPctPerWin": número >= 10 (100 = recupera 100% da perda num acerto).
- "maxStakeMultiplier": número >= 0 (0 = sem limite de stake; > 0 = multiplicador máximo relativo à stake base).`;

    const { text, model } = await generateAiContent({
      contents: galePrompt,
      systemInstruction: DERIV_BOT_SYSTEM_PROMPT,
      responseMimeType: 'application/json'
    });

    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      parsed = JSON.parse(cleaned);
    }

    const validModes = ['multiplier', 'sequence', 'target_recovery', 'recover_all', 'parcels'];
    const r = parsed?.rule || {};
    const mode = validModes.includes(String(r.mode)) ? (String(r.mode) === 'recover_all' ? 'target_recovery' : String(r.mode)) : 'multiplier';
    const factor = Math.max(1.05, Number(r.factor) || 2.0);
    const maxSteps = Math.max(1, Math.round(Number(r.maxSteps) || 5));
    const delayStartLoss = Math.max(1, Math.round(Number(r.delayStartLoss) || 1));
    const recoveryPctPerWin = Math.max(10, Number(r.recoveryPctPerWin) || 100);
    const rawMaxMult = Number(r.maxStakeMultiplier);
    const maxStakeMultiplier = Number.isFinite(rawMaxMult) && rawMaxMult <= 0 ? 0 : Math.max(1, rawMaxMult || 0);
    const rawSeq = Array.isArray(r.sequence) ? r.sequence.map(Number).filter((n: number) => Number.isFinite(n) && n > 0) : [];
    const sequence = rawSeq.length >= 2
      ? rawSeq.slice(0, 12).map((n: number) => +(maxStakeMultiplier > 0 ? Math.min(maxStakeMultiplier, Math.max(0.5, n)) : Math.max(0.5, n)).toFixed(2))
      : Array.from({ length: maxSteps }, (_, i) => +(maxStakeMultiplier > 0 ? Math.min(maxStakeMultiplier, Math.pow(factor, i)) : Math.pow(factor, i)).toFixed(2));

    const rule = {
      mode,
      factor: +factor.toFixed(2),
      sequence,
      maxSteps,
      delayStartLoss,
      recoveryPctPerWin: +recoveryPctPerWin.toFixed(0),
      maxStakeMultiplier: +maxStakeMultiplier.toFixed(1)
    };

    const previewStakes: number[] = [];
    for (let lossIdx = 0; lossIdx <= Math.min(5, maxSteps); lossIdx++) {
      let mult = 1;
      if (lossIdx >= delayStartLoss) {
        const effStep = lossIdx - delayStartLoss + 1;
        if (mode === 'sequence') {
          mult = sequence[Math.min(effStep, sequence.length - 1)] || 1;
        } else if (mode === 'parcels') {
          mult = +(1 + effStep * Math.max(0.35, (factor - 1) * 0.7)).toFixed(2);
        } else if (mode === 'target_recovery') {
          mult = +Math.pow(Math.max(1.25, factor * 0.85), effStep).toFixed(2);
        } else {
          mult = +Math.pow(factor, effStep).toFixed(2);
        }
      }
      if (maxStakeMultiplier > 0) mult = Math.min(maxStakeMultiplier, mult);
      previewStakes.push(+(Math.max(0.35, baseStake * mult)).toFixed(2));
    }

    return res.json({
      ok: true,
      gale_name: String(parsed?.gale_name || 'Gale Kaizén IA').trim().slice(0, 60),
      description: String(parsed?.description || 'Martingale personalizado gerado pelo Kaizén IA.').trim(),
      explanation: String(parsed?.explanation || 'Regra de Martingale configurada pelo Kaizén IA para recuperação inteligente com Robô de Gale.').trim(),
      rule,
      preview_stakes: previewStakes,
      ai_model: model
    });
  } catch (err: any) {
    console.error('[API /api/ai/kaizen-gale Error]:', err);
    return res.status(500).json({
      error: 'Falha ao gerar Martingale com o Kaizén IA: ' + (err.message || String(err))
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
      systemInstruction: 'Você é o módulo de inteligência analítica administrativa do Deriv Pro Bot. Gere relatórios claros, acionáveis e concisos em português.'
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
    return res.status(500).json({
      error: 'Falha ao gerar relatório administrativo Kaizén: ' + (err.message || String(err))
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
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.send(text);
  } catch (err: any) {
    console.error('[Deriv Proxy Error]:', err);
    return res.status(502).json({
      error: 'Erro no proxy com a API da Deriv: ' + (err.message || String(err))
    });
  }
});

// Inicialização do servidor com Vite em modo middleware
async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Deriv Pro Bot] Servidor Full-Stack rodando na porta ${PORT}`);
  });
}

startServer().catch(err => {
  console.error('[Server Start Error]:', err);
});
