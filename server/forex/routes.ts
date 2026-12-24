import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { db } from '../db.ts';
import { requireAuth } from '../routes.ts';
import { sanitizeSecretFromText } from '../multi-ai/credentials.ts';
import { routeTextRequest } from '../multi-ai/router.ts';
import type { ProviderId } from '../multi-ai/types.ts';

function resolveOwnerKey(req: Request): string {
  const auth = (req as any).auth;
  if (auth?.subjectType === 'admin') return 'admin';
  if (auth?.userId) return `u:${auth.userId}`;
  return 'anonymous';
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function extractAiJsonObject(raw: string): any | null {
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
          try { return JSON.parse(stripped.slice(start, i + 1)); } catch { return null; }
        }
      }
    }
  }
  return null;
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function cleanStr(v: unknown, maxLen: number, fallback = ''): string {
  if (typeof v !== 'string') return fallback;
  return v.trim().slice(0, maxLen);
}

function cleanStringArray(v: unknown, maxItems = 40, maxLen = 40): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((item) => cleanStr(item, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function isValidProvider(v: unknown): v is ProviderId {
  return v === 'groq' || v === 'openrouter' || v === 'gemini' || v === 'huggingface';
}

function mapTradeRow(r: any) {
  return {
    id: r.id,
    executionMode: r.execution_mode,
    symbol: r.symbol,
    pairName: r.pair_name || r.symbol,
    direction: r.direction,
    sourceType: r.source_type,
    sourceId: r.source_id || null,
    sourceName: r.source_name || null,
    strategyId: r.strategy_id || null,
    aiId: r.ai_id || null,
    robotId: r.robot_id || null,
    signalId: r.signal_id || null,
    timeframe: r.timeframe,
    volume: Number(r.volume) || 0,
    entryPrice: Number(r.entry_price) || 0,
    exitPrice: r.exit_price !== null && r.exit_price !== undefined ? Number(r.exit_price) : null,
    bidAtEntry: r.bid_at_entry !== null && r.bid_at_entry !== undefined ? Number(r.bid_at_entry) : null,
    askAtEntry: r.ask_at_entry !== null && r.ask_at_entry !== undefined ? Number(r.ask_at_entry) : null,
    spreadAtEntry: r.spread_at_entry !== null && r.spread_at_entry !== undefined ? Number(r.spread_at_entry) : null,
    priceSource: r.price_source || 'quote',
    slPrice: r.sl_price !== null && r.sl_price !== undefined ? Number(r.sl_price) : null,
    tpPrice: r.tp_price !== null && r.tp_price !== undefined ? Number(r.tp_price) : null,
    pnl: Number(r.pnl) || 0,
    outcome: r.outcome,
    status: r.status,
    openedAt: r.opened_at,
    closedAt: r.closed_at || null,
    durationSec: Number(r.duration_sec) || 0,
    notes: r.notes || '',
    updatedAt: r.updated_at
  };
}

function mapStrategyRow(r: any) {
  return {
    id: r.id,
    name: r.name,
    mode: r.mode,
    description: r.description || '',
    config: safeJsonParse<Record<string, any>>(r.config_json, {}),
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapAiProfileRow(r: any) {
  return {
    id: r.id,
    name: r.name,
    specialty: r.specialty,
    description: r.description || '',
    provider: r.provider || null,
    model: r.model || null,
    objective: r.objective || '',
    pairs: safeJsonParse<string[]>(r.pairs_json, []),
    timeframes: safeJsonParse<string[]>(r.timeframes_json, []),
    indicators: safeJsonParse<string[]>(r.indicators_json, []),
    rulesText: r.rules_text || '',
    params: safeJsonParse<Record<string, any>>(r.params_json, {}),
    status: r.status,
    stats: safeJsonParse<Record<string, any>>(r.stats_json, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapRobotRow(r: any) {
  return {
    id: r.id,
    name: r.name,
    strategyId: r.strategy_id || null,
    aiId: r.ai_id || null,
    pairs: safeJsonParse<string[]>(r.pairs_json, []),
    timeframe: r.timeframe || '1m',
    volume: Number(r.volume) || 1,
    slValue: Number(r.sl_value) || 0,
    tpValue: Number(r.tp_value) || 0,
    maxOps: Number(r.max_ops) || 10,
    maxLoss: Number(r.max_loss) || 25,
    maxExposure: Number(r.max_exposure) || 10,
    executionMode: 'SIMULADOR',
    status: r.status || 'PARADO',
    stats: safeJsonParse<Record<string, any>>(r.stats_json, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

function mapSignalRow(r: any) {
  return {
    id: r.id,
    symbol: r.symbol,
    timeframe: r.timeframe,
    sourceType: r.source_type,
    sourceId: r.source_id || null,
    sourceName: r.source_name || null,
    direction: r.direction,
    confidence: Number(r.confidence) || 0,
    reason: r.reason || '',
    halfWindow: r.half_window || null,
    halfStatus: r.half_status || 'ATIVA',
    priceAtSignal: r.price_at_signal !== null && r.price_at_signal !== undefined ? Number(r.price_at_signal) : null,
    priceAtResolve: r.price_at_resolve !== null && r.price_at_resolve !== undefined ? Number(r.price_at_resolve) : null,
    targetCloseEpoch: r.target_close_epoch !== null && r.target_close_epoch !== undefined ? Number(r.target_close_epoch) : null,
    outcome: r.outcome || 'PENDENTE',
    createdAt: r.created_at,
    resolvedAt: r.resolved_at || null
  };
}

interface BucketStat {
  key: string;
  total: number;
  wins: number;
  losses: number;
  neutral: number;
  winRate: number;
  pnl: number;
}

export function computeForexStats(trades: ReturnType<typeof mapTradeRow>[]) {
  const closed = trades
    .filter((t) => t.status !== 'ABERTA')
    .sort((a, b) => (a.closedAt || a.openedAt).localeCompare(b.closedAt || b.openedAt));
  const open = trades.filter((t) => t.status === 'ABERTA');

  let wins = 0;
  let losses = 0;
  let neutral = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let curWinStreak = 0;
  let curLossStreak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;

  const byPair: Record<string, BucketStat> = {};
  const byTimeframe: Record<string, BucketStat> = {};
  const byStrategy: Record<string, BucketStat> = {};
  const byAi: Record<string, BucketStat> = {};
  const byRobot: Record<string, BucketStat> = {};

  function addBucket(map: Record<string, BucketStat>, key: string | null | undefined, t: ReturnType<typeof mapTradeRow>) {
    const k = key || '—';
    if (!map[k]) map[k] = { key: k, total: 0, wins: 0, losses: 0, neutral: 0, winRate: 0, pnl: 0 };
    const b = map[k];
    b.total += 1;
    b.pnl += t.pnl;
    if (t.outcome === 'WIN') b.wins += 1;
    else if (t.outcome === 'LOSS') b.losses += 1;
    else b.neutral += 1;
  }

  for (const t of closed) {
    const pnl = Number(t.pnl) || 0;
    equity += pnl;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDrawdown) maxDrawdown = dd;

    if (t.outcome === 'WIN' || (t.outcome !== 'LOSS' && pnl > 0)) {
      wins += 1;
      grossProfit += Math.max(0, pnl);
      curWinStreak += 1;
      curLossStreak = 0;
      if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
    } else if (t.outcome === 'LOSS' || pnl < 0) {
      losses += 1;
      grossLoss += Math.abs(Math.min(0, pnl));
      curLossStreak += 1;
      curWinStreak = 0;
      if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
    } else {
      neutral += 1;
      curWinStreak = 0;
      curLossStreak = 0;
    }

    addBucket(byPair, t.pairName || t.symbol, t);
    addBucket(byTimeframe, t.timeframe, t);
    addBucket(byStrategy, t.strategyId || 'Manual', t);
    addBucket(byAi, t.aiId || 'Sem IA', t);
    addBucket(byRobot, t.robotId || 'Manual', t);
  }

  const finalize = (map: Record<string, BucketStat>) =>
    Object.values(map)
      .map((b) => ({
        ...b,
        pnl: Number(b.pnl.toFixed(4)),
        winRate: b.wins + b.losses > 0 ? Number(((b.wins / (b.wins + b.losses)) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.pnl - a.pnl);

  const decided = wins + losses;
  return {
    totalTrades: closed.length,
    openTrades: open.length,
    wins,
    losses,
    neutral,
    winRate: decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0,
    grossProfit: Number(grossProfit.toFixed(4)),
    grossLoss: Number(grossLoss.toFixed(4)),
    netPnl: Number((grossProfit - grossLoss).toFixed(4)),
    maxDrawdown: Number(maxDrawdown.toFixed(4)),
    maxWinStreak,
    maxLossStreak,
    byPair: finalize(byPair),
    byTimeframe: finalize(byTimeframe),
    byStrategy: finalize(byStrategy),
    byAi: finalize(byAi),
    byRobot: finalize(byRobot)
  };
}

export function createForexRouter() {
  const router = Router();
  router.use(requireAuth);

  // ── BOOTSTRAP ─────────────────────────────────────────────────────────────
  router.get('/bootstrap', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const tradesRaw = db.prepare('SELECT * FROM forex_trades WHERE owner_key = ? ORDER BY opened_at DESC LIMIT 500').all(ownerKey) as any[];
      const strategiesRaw = db.prepare('SELECT * FROM forex_strategies WHERE owner_key = ? ORDER BY updated_at DESC').all(ownerKey) as any[];
      const aiRaw = db.prepare('SELECT * FROM forex_ai_profiles WHERE owner_key = ? ORDER BY updated_at DESC').all(ownerKey) as any[];
      const robotsRaw = db.prepare('SELECT * FROM forex_robots WHERE owner_key = ? ORDER BY updated_at DESC').all(ownerKey) as any[];
      const signalsRaw = db.prepare('SELECT * FROM forex_signals_log WHERE owner_key = ? ORDER BY created_at DESC LIMIT 200').all(ownerKey) as any[];

      const trades = tradesRaw.map(mapTradeRow);
      return res.json({
        ok: true,
        executionMode: 'SIMULADOR',
        realExecutionEnabled: false,
        trades,
        strategies: strategiesRaw.map(mapStrategyRow),
        aiProfiles: aiRaw.map(mapAiProfileRow),
        robots: robotsRaw.map(mapRobotRow),
        signals: signalsRaw.map(mapSignalRow),
        stats: computeForexStats(trades)
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao carregar módulo Forex.') });
    }
  });

  // ── STATS ─────────────────────────────────────────────────────────────────
  router.get('/stats', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const mode = cleanStr(req.query.executionMode, 20);
      const rows = mode
        ? (db.prepare('SELECT * FROM forex_trades WHERE owner_key = ? AND execution_mode = ? ORDER BY opened_at DESC LIMIT 1000').all(ownerKey, mode) as any[])
        : (db.prepare('SELECT * FROM forex_trades WHERE owner_key = ? ORDER BY opened_at DESC LIMIT 1000').all(ownerKey) as any[]);
      return res.json({ ok: true, stats: computeForexStats(rows.map(mapTradeRow)) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao calcular estatísticas.') });
    }
  });

  // ── TRADES (SIMULADOR / FUTURO REAL SEPARADO) ─────────────────────────────
  router.get('/trades', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const statusFilter = cleanStr(req.query.status, 20);
      const rows = statusFilter
        ? (db.prepare('SELECT * FROM forex_trades WHERE owner_key = ? AND status = ? ORDER BY opened_at DESC LIMIT 500').all(ownerKey, statusFilter) as any[])
        : (db.prepare('SELECT * FROM forex_trades WHERE owner_key = ? ORDER BY opened_at DESC LIMIT 500').all(ownerKey) as any[]);
      return res.json({ ok: true, trades: rows.map(mapTradeRow) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao listar operações.') });
    }
  });

  router.post('/trades', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const b = req.body || {};
      const symbol = cleanStr(b.symbol, 32);
      const direction = cleanStr(b.direction, 10).toUpperCase();
      const entryPrice = Number(b.entryPrice);
      const volume = clampNum(b.volume, 0.01, 100000, 0);

      if (!symbol || !/^[A-Za-z0-9_]+$/.test(symbol)) {
        return res.status(400).json({ ok: false, error: 'Símbolo Forex inválido.' });
      }
      if (direction !== 'BUY' && direction !== 'SELL') {
        return res.status(400).json({ ok: false, error: 'Direção inválida (use BUY ou SELL).' });
      }
      if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
        return res.status(400).json({ ok: false, error: 'Preço de entrada real obrigatório.' });
      }
      if (volume <= 0) {
        return res.status(400).json({ ok: false, error: 'Volume/stake deve ser maior que zero.' });
      }

      // Execução REAL só é aceite no histórico quando vier acompanhada de contractId real devolvido pela Deriv e confirmação explícita
      const requestedMode = cleanStr(b.executionMode, 20, 'SIMULADOR').toUpperCase();
      const derivContractId = cleanStr(b.contractId, 100);
      const isVerifiedReal = requestedMode === 'REAL' && Boolean(derivContractId) && b.confirmedReal === true;
      if (requestedMode === 'REAL' && !isVerifiedReal) {
        return res.status(403).json({
          ok: false,
          code: 'REAL_CONTRACT_REQUIRED',
          error: 'Operação REAL requer confirmação explícita e contract_id real retornado pela Deriv.'
        });
      }
      const effectiveMode = isVerifiedReal ? 'REAL' : 'SIMULADOR';

      const signalId = cleanStr(b.signalId, 120) || (derivContractId ? `deriv_${derivContractId}` : null);
      if (signalId) {
        const dup = db.prepare('SELECT id FROM forex_trades WHERE owner_key = ? AND signal_id = ?').get(ownerKey, signalId) as any;
        if (dup) {
          return res.status(409).json({ ok: false, code: 'DUPLICATE_SIGNAL', error: 'Este sinal já originou uma operação registada.' });
        }
      }

      const id = cleanStr(b.id, 100) || makeId('fxtr');
      const now = new Date().toISOString();
      const bid = Number.isFinite(Number(b.bidAtEntry)) ? Number(b.bidAtEntry) : null;
      const ask = Number.isFinite(Number(b.askAtEntry)) ? Number(b.askAtEntry) : null;
      const spread = (bid !== null && ask !== null && ask >= bid) ? Number((ask - bid).toFixed(8)) : null;
      const slPrice = b.slPrice !== null && b.slPrice !== undefined && Number.isFinite(Number(b.slPrice)) ? Number(b.slPrice) : null;
      const tpPrice = b.tpPrice !== null && b.tpPrice !== undefined && Number.isFinite(Number(b.tpPrice)) ? Number(b.tpPrice) : null;

      db.prepare(`
        INSERT INTO forex_trades (
          id, owner_key, execution_mode, symbol, pair_name, direction,
          source_type, source_id, source_name, strategy_id, ai_id, robot_id, signal_id,
          timeframe, volume, entry_price, exit_price, bid_at_entry, ask_at_entry, spread_at_entry,
          price_source, sl_price, tp_price, pnl, outcome, status, opened_at, closed_at, duration_sec, notes, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, NULL, ?, ?, ?,
          ?, ?, ?, 0, 'OPEN', 'ABERTA', ?, NULL, 0, ?, ?
        )
      `).run(
        id,
        ownerKey,
        effectiveMode,
        symbol,
        cleanStr(b.pairName, 32, symbol),
        direction,
        cleanStr(b.sourceType, 20, 'MANUAL').toUpperCase(),
        cleanStr(b.sourceId, 100) || null,
        cleanStr(b.sourceName, 100) || null,
        cleanStr(b.strategyId, 100) || null,
        cleanStr(b.aiId, 100) || null,
        cleanStr(b.robotId, 100) || null,
        signalId,
        cleanStr(b.timeframe, 12, '1m'),
        volume,
        entryPrice,
        bid,
        ask,
        spread,
        cleanStr(b.priceSource, 32, bid !== null && ask !== null ? 'bid_ask' : 'quote_only'),
        slPrice,
        tpPrice,
        cleanStr(b.openedAt, 40, now),
        cleanStr(b.notes, 400),
        now
      );

      const saved = db.prepare('SELECT * FROM forex_trades WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.status(201).json({ ok: true, trade: mapTradeRow(saved) });
    } catch (err: any) {
      if (String(err?.message || '').includes('UNIQUE constraint')) {
        return res.status(409).json({ ok: false, code: 'DUPLICATE_TRADE', error: 'Operação ou sinal duplicado.' });
      }
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao registar operação.') });
    }
  });

  // Atualização IN-PLACE da operação existente (ABERTA -> WIN / LOSS / NEUTRO, sem duplicação)
  router.patch('/trades/:id', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const id = cleanStr(req.params.id, 100);
      const existing = db.prepare('SELECT * FROM forex_trades WHERE id = ? AND owner_key = ?').get(id, ownerKey) as any;
      if (!existing) {
        return res.status(404).json({ ok: false, error: 'Operação não encontrada.' });
      }

      const b = req.body || {};
      const now = new Date().toISOString();
      const exitPrice = b.exitPrice !== undefined && Number.isFinite(Number(b.exitPrice)) ? Number(b.exitPrice) : existing.exit_price;
      const pnl = b.pnl !== undefined && Number.isFinite(Number(b.pnl)) ? Number(Number(b.pnl).toFixed(4)) : Number(existing.pnl);
      const slPrice = b.slPrice !== undefined ? (b.slPrice === null ? null : (Number.isFinite(Number(b.slPrice)) ? Number(b.slPrice) : existing.sl_price)) : existing.sl_price;
      const tpPrice = b.tpPrice !== undefined ? (b.tpPrice === null ? null : (Number.isFinite(Number(b.tpPrice)) ? Number(b.tpPrice) : existing.tp_price)) : existing.tp_price;
      const allowedOutcomes = new Set(['OPEN', 'WIN', 'LOSS', 'NEUTRAL']);
      const rawOutcome = cleanStr(b.outcome, 16, existing.outcome).toUpperCase();
      const outcome = allowedOutcomes.has(rawOutcome) ? rawOutcome : existing.outcome;
      const status = outcome === 'OPEN' ? 'ABERTA' : (cleanStr(b.status, 20, outcome === 'WIN' ? 'WIN' : outcome === 'LOSS' ? 'LOSS' : 'FECHADA').toUpperCase());
      const closedAt = outcome === 'OPEN' ? null : (existing.closed_at || cleanStr(b.closedAt, 40, now));
      const durationSec = b.durationSec !== undefined && Number.isFinite(Number(b.durationSec))
        ? Math.max(0, Math.round(Number(b.durationSec)))
        : (closedAt ? Math.max(0, Math.round((new Date(closedAt).getTime() - new Date(existing.opened_at).getTime()) / 1000)) : Number(existing.duration_sec) || 0);
      const notes = b.notes !== undefined ? cleanStr(b.notes, 400) : existing.notes;

      db.prepare(`
        UPDATE forex_trades
        SET exit_price = ?, pnl = ?, outcome = ?, status = ?, sl_price = ?, tp_price = ?,
            closed_at = ?, duration_sec = ?, notes = ?, updated_at = ?
        WHERE id = ? AND owner_key = ?
      `).run(exitPrice, pnl, outcome, status, slPrice, tpPrice, closedAt, durationSec, notes, now, id, ownerKey);

      const updated = db.prepare('SELECT * FROM forex_trades WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.json({ ok: true, trade: mapTradeRow(updated) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao atualizar operação.') });
    }
  });

  // ── STRATEGIES (BIBLIOTECA EXCLUSIVA FOREX) ───────────────────────────────
  router.get('/strategies', (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const rows = db.prepare('SELECT * FROM forex_strategies WHERE owner_key = ? ORDER BY updated_at DESC').all(ownerKey) as any[];
    return res.json({ ok: true, strategies: rows.map(mapStrategyRow) });
  });

  router.post('/strategies', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const b = req.body || {};
      const name = cleanStr(b.name, 100);
      if (!name) return res.status(400).json({ ok: false, error: 'Nome da estratégia é obrigatório.' });
      const mode = ['simple', 'pro', 'ai'].includes(String(b.mode)) ? String(b.mode) : 'simple';
      const id = cleanStr(b.id, 100) || makeId('fxst');
      const now = new Date().toISOString();
      const configJson = JSON.stringify(b.config && typeof b.config === 'object' ? b.config : {});

      db.prepare(`
        INSERT INTO forex_strategies (id, owner_key, name, mode, description, config_json, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, ownerKey, name, mode, cleanStr(b.description, 500), configJson, cleanStr(b.status, 20, 'active'), now, now);

      const saved = db.prepare('SELECT * FROM forex_strategies WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.status(201).json({ ok: true, strategy: mapStrategyRow(saved) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao guardar estratégia Forex.') });
    }
  });

  router.put('/strategies/:id', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const id = cleanStr(req.params.id, 100);
      const existing = db.prepare('SELECT * FROM forex_strategies WHERE id = ? AND owner_key = ?').get(id, ownerKey) as any;
      if (!existing) return res.status(404).json({ ok: false, error: 'Estratégia Forex não encontrada.' });
      const b = req.body || {};
      const now = new Date().toISOString();
      const name = cleanStr(b.name, 100, existing.name);
      const mode = ['simple', 'pro', 'ai'].includes(String(b.mode)) ? String(b.mode) : existing.mode;
      const desc = b.description !== undefined ? cleanStr(b.description, 500) : existing.description;
      const configJson = b.config && typeof b.config === 'object' ? JSON.stringify(b.config) : existing.config_json;
      const status = cleanStr(b.status, 20, existing.status);

      db.prepare(`
        UPDATE forex_strategies SET name = ?, mode = ?, description = ?, config_json = ?, status = ?, updated_at = ?
        WHERE id = ? AND owner_key = ?
      `).run(name, mode, desc, configJson, status, now, id, ownerKey);

      const updated = db.prepare('SELECT * FROM forex_strategies WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.json({ ok: true, strategy: mapStrategyRow(updated) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao atualizar estratégia.') });
    }
  });

  router.delete('/strategies/:id', (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const id = cleanStr(req.params.id, 100);
    const r = db.prepare('DELETE FROM forex_strategies WHERE id = ? AND owner_key = ?').run(id, ownerKey);
    return res.json({ ok: true, deleted: r.changes > 0 });
  });

  // Gerador de Estratégia Forex com IA (retorna APENAS pré-visualização — nunca guarda automaticamente)
  router.post('/strategies/ai-plan', async (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const b = req.body || {};
      const promptText = cleanStr(b.prompt, 8000);
      if (!promptText) return res.status(400).json({ ok: false, error: 'Descreva a estratégia Forex pretendida.' });

      const overrideProvider = isValidProvider(b.provider) ? b.provider : null;
      const overrideModel = cleanStr(b.model, 160);
      const override = overrideProvider && overrideModel ? { provider: overrideProvider, model: overrideModel } : undefined;

      const systemInstruction = `És um arquiteto sénior de estratégias Forex quantitativas sem limitações artificiais de análise para o módulo FOREX AI TRADE (KAIZÉN DERIV PRO BOT).
O utilizador tem total liberdade para pedir qualquer lógica, cálculo matemático, análise de ticks, sombras, sequências, zonas S/R, médias, RSI, MACD, ATR, Bollinger, volatilidade, sessões, múltiplos filtros ou regras personalizadas — tudo fica isolado DENTRO da estratégia e nunca altera o motor do sistema.
Responde APENAS em JSON válido (sem markdown) em Português:
{
  "name": "Nome claro da estratégia",
  "summary": "Explicação concisa e fiel da lógica completa pedida",
  "mode": "ai",
  "timeframe": "1m|5m|15m|30m|1h|4h|1d",
  "pairs": ["frxEURUSD"],
  "indicators": ["Lista livre de indicadores e cálculos usados"],
  "entryRules": {
    "buy": ["Condições objetivas para COMPRA"],
    "sell": ["Condições objetivas para VENDA"]
  },
  "exitRules": ["Regras objetivas de saída / TP / SL / invalidação"],
  "filters": ["Filtros de mercado / volatilidade / lateralização / spread"],
  "riskNotes": ["Risco e proteção"],
  "customAnalysisSpec": "Descrição detalhada dos cálculos livres e estados internos exclusivos desta estratégia",
  "config": {
    "emaFast": 9,
    "emaSlow": 21,
    "rsiPeriod": 14,
    "rsiOversold": 30,
    "rsiOverbought": 70,
    "requireSrProximity": false,
    "srMaxDistancePips": 8,
    "minPressurePct": 55,
    "minWickRejectRatio": 0,
    "consecutiveCandles": 0,
    "streakAction": "continuation",
    "avoidSidewaysAtrRatio": 0,
    "minConfluence": 2,
    "defaultSlPips": 12,
    "defaultTpPips": 24,
    "riskReward": 2.0,
    "customRulesText": "Resumo técnico executável das regras livres"
  }
}
Regras obrigatórias: nunca inclua martingale automático; nunca prometa lucro garantido; baseie todas as regras em dados reais.`;

      const aiRes = await routeTextRequest({
        ownerKey,
        service: 'strategy_generation',
        systemInstruction,
        prompt: `Cria uma estratégia Forex livre e completa com base neste pedido do utilizador:\n"${promptText}"\nContexto opcional: par=${cleanStr(b.symbol, 24, 'frxEURUSD')}, timeframe=${cleanStr(b.timeframe, 12, '1m')}.`,
        jsonMode: true,
        maxTokens: 1800,
        overrideModel: override,
        allowFallback: true
      });

      const parsed = extractAiJsonObject(aiRes.text);
      if (!parsed || !parsed.name || !parsed.config) {
        return res.status(502).json({
          ok: false,
          error: 'A IA não devolveu uma estrutura JSON válida de estratégia. Tente reformular o pedido.',
          rawPreview: sanitizeSecretFromText(aiRes.text).slice(0, 600)
        });
      }

      return res.json({
        ok: true,
        autoSaved: false,
        preview: parsed,
        provider: aiRes.provider,
        model: aiRes.model,
        latencyMs: aiRes.latencyMs
      });
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao gerar estratégia Forex com IA.') });
    }
  });

  // ── AI SIGNAL STUDIO (PERFIS DE IA FOREX) ─────────────────────────────────
  router.get('/ai-profiles', (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const rows = db.prepare('SELECT * FROM forex_ai_profiles WHERE owner_key = ? ORDER BY updated_at DESC').all(ownerKey) as any[];
    return res.json({ ok: true, aiProfiles: rows.map(mapAiProfileRow) });
  });

  router.post('/ai-profiles', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const b = req.body || {};
      const name = cleanStr(b.name, 100);
      if (!name) return res.status(400).json({ ok: false, error: 'Nome da IA é obrigatório.' });
      const id = cleanStr(b.id, 100) || makeId('fxai');
      const now = new Date().toISOString();

      db.prepare(`
        INSERT INTO forex_ai_profiles (
          id, owner_key, name, specialty, description, provider, model, objective,
          pairs_json, timeframes_json, indicators_json, rules_text, params_json, status, stats_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        ownerKey,
        name,
        cleanStr(b.specialty, 40, 'hybrid'),
        cleanStr(b.description, 500),
        isValidProvider(b.provider) ? b.provider : null,
        cleanStr(b.model, 160) || null,
        cleanStr(b.objective, 400),
        JSON.stringify(cleanStringArray(b.pairs, 40, 24)),
        JSON.stringify(cleanStringArray(b.timeframes, 12, 12)),
        JSON.stringify(cleanStringArray(b.indicators, 24, 32)),
        cleanStr(b.rulesText, 2000),
        JSON.stringify(b.params && typeof b.params === 'object' ? b.params : {}),
        cleanStr(b.status, 20, 'active'),
        JSON.stringify({}),
        now,
        now
      );

      const saved = db.prepare('SELECT * FROM forex_ai_profiles WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.status(201).json({ ok: true, aiProfile: mapAiProfileRow(saved) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao criar perfil de IA.') });
    }
  });

  router.put('/ai-profiles/:id', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const id = cleanStr(req.params.id, 100);
      const existing = db.prepare('SELECT * FROM forex_ai_profiles WHERE id = ? AND owner_key = ?').get(id, ownerKey) as any;
      if (!existing) return res.status(404).json({ ok: false, error: 'Perfil de IA não encontrado.' });
      const b = req.body || {};
      const now = new Date().toISOString();

      db.prepare(`
        UPDATE forex_ai_profiles
        SET name = ?, specialty = ?, description = ?, provider = ?, model = ?, objective = ?,
            pairs_json = ?, timeframes_json = ?, indicators_json = ?, rules_text = ?, params_json = ?, status = ?, updated_at = ?
        WHERE id = ? AND owner_key = ?
      `).run(
        cleanStr(b.name, 100, existing.name),
        cleanStr(b.specialty, 40, existing.specialty),
        b.description !== undefined ? cleanStr(b.description, 500) : existing.description,
        b.provider !== undefined ? (isValidProvider(b.provider) ? b.provider : null) : existing.provider,
        b.model !== undefined ? (cleanStr(b.model, 160) || null) : existing.model,
        b.objective !== undefined ? cleanStr(b.objective, 400) : existing.objective,
        Array.isArray(b.pairs) ? JSON.stringify(cleanStringArray(b.pairs, 40, 24)) : existing.pairs_json,
        Array.isArray(b.timeframes) ? JSON.stringify(cleanStringArray(b.timeframes, 12, 12)) : existing.timeframes_json,
        Array.isArray(b.indicators) ? JSON.stringify(cleanStringArray(b.indicators, 24, 32)) : existing.indicators_json,
        b.rulesText !== undefined ? cleanStr(b.rulesText, 2000) : existing.rules_text,
        b.params && typeof b.params === 'object' ? JSON.stringify(b.params) : existing.params_json,
        cleanStr(b.status, 20, existing.status),
        now,
        id,
        ownerKey
      );

      const updated = db.prepare('SELECT * FROM forex_ai_profiles WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.json({ ok: true, aiProfile: mapAiProfileRow(updated) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao atualizar perfil de IA.') });
    }
  });

  router.delete('/ai-profiles/:id', (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const id = cleanStr(req.params.id, 100);
    const r = db.prepare('DELETE FROM forex_ai_profiles WHERE id = ? AND owner_key = ?').run(id, ownerKey);
    return res.json({ ok: true, deleted: r.changes > 0 });
  });

  // Gerador LIVRE de IA de Sinais (idêntico à criação de estratégia, apenas gera sinais!)
  router.post('/ai-profiles/ai-plan', async (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const b = req.body || {};
      const promptText = cleanStr(b.prompt, 8000);
      if (!promptText) return res.status(400).json({ ok: false, error: 'Descreva a IA de sinais desejada.' });

      const overrideProvider = isValidProvider(b.provider) ? b.provider : null;
      const overrideModel = cleanStr(b.model, 160);
      const override = overrideProvider && overrideModel ? { provider: overrideProvider, model: overrideModel } : undefined;

      const systemInstruction = `És um arquiteto sénior de agentes de SINAIS FOREX sem limitações artificiais de análise para o módulo FOREX AI TRADE.
Esta IA serve EXCLUSIVAMENTE para gerar sinais analíticos e sugestões de entrada (nunca executa ordens automaticamente e nunca altera o motor do sistema).
O utilizador é totalmente livre para pedir qualquer combinação de análises, indicadores, cálculos, padrões de ticks, sombras, suporte/resistência, pressão, sequências ou regras próprias.
Responde APENAS em JSON válido (sem markdown) em Português:
{
  "name": "Nome da IA de Sinais",
  "specialty": "trend|reversal|sr|momentum|candles|hybrid|custom",
  "description": "Explicação fiel da lógica de análise desta IA",
  "objective": "Objetivo direto dos sinais emitidos",
  "timeframes": ["1m", "5m"],
  "pairs": ["frxEURUSD"],
  "indicators": ["Lista livre de indicadores e cálculos"],
  "rulesText": "Regras detalhadas de quando emitir BUY, SELL ou NEUTRO e como sugerir entrada/TP/SL",
  "params": {
    "emaFast": 9,
    "emaSlow": 21,
    "rsiPeriod": 14,
    "rsiOversold": 30,
    "rsiOverbought": 70,
    "requireSrProximity": false,
    "srMaxDistancePips": 8,
    "minPressurePct": 55,
    "consecutiveCandles": 0,
    "streakAction": "continuation",
    "minConfluence": 2,
    "defaultSlPips": 12,
    "defaultTpPips": 24,
    "avoidSidewaysAtrRatio": 0
  }
}
Nunca inclua martingale automático; nunca prometa lucro garantido; baseie todas as regras em dados reais.`;

      const aiRes = await routeTextRequest({
        ownerKey,
        service: 'strategy_generation',
        systemInstruction,
        prompt: `Cria uma IA de Sinais Forex livre e completa para este pedido:\n"${promptText}"\nContexto: par=${cleanStr(b.symbol, 24, 'frxEURUSD')}, timeframe=${cleanStr(b.timeframe, 12, '1m')}.`,
        jsonMode: true,
        maxTokens: 1600,
        overrideModel: override,
        allowFallback: true
      });

      const parsed = extractAiJsonObject(aiRes.text);
      if (!parsed || !parsed.name) {
        return res.status(502).json({
          ok: false,
          error: 'A IA não devolveu uma estrutura JSON válida de IA de Sinais.',
          rawPreview: sanitizeSecretFromText(aiRes.text).slice(0, 600)
        });
      }

      return res.json({
        ok: true,
        autoSaved: false,
        preview: parsed,
        provider: aiRes.provider,
        model: aiRes.model,
        latencyMs: aiRes.latencyMs
      });
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao gerar IA de Sinais.') });
    }
  });

  // Gera sinal Forex REAL via KAIZÉN MULTI-AI usando APENAS resumo técnico compacto (não ticks brutos!)
  router.post('/ai-profiles/:id/analyze', async (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const id = cleanStr(req.params.id, 100);
      const row = db.prepare('SELECT * FROM forex_ai_profiles WHERE id = ? AND owner_key = ?').get(id, ownerKey) as any;
      if (!row) return res.status(404).json({ ok: false, error: 'Perfil de IA Forex não encontrado.' });

      const profile = mapAiProfileRow(row);
      const summary = req.body?.contextSummary;
      if (!summary || typeof summary !== 'object') {
        return res.status(400).json({ ok: false, error: 'Resumo técnico real obrigatório para análise da IA.' });
      }

      const compactJson = JSON.stringify(summary).slice(0, 4500);
      const systemInstruction = `És o agente especializado "${profile.name}" (especialidade: ${profile.specialty}) do FOREX AI TRADE.
Objetivo: ${profile.objective || 'Gerar sinais objetivos baseados em evidência técnica real'}.
Indicadores prioritários: ${(profile.indicators || []).join(', ') || 'EMA, RSI, MACD, S/R, Pressão, Sombras'}.
Regras próprias: ${profile.rulesText || 'Priorize clareza e devolva NEUTRO quando não houver confluência suficiente.'}.

Responde EXCLUSIVAMENTE em JSON válido (sem markdown), em Português:
{
  "direction": "BUY" | "SELL" | "NEUTRO",
  "confidence": 0-100,
  "firstHalf": "BUY" | "SELL" | "NEUTRO",
  "secondHalf": "BUY" | "SELL" | "NEUTRO",
  "suggestedSlPips": 12,
  "suggestedTpPips": 24,
  "exitCondition": "Quando sair ou invalidar a ideia (ex.: fechar abaixo do suporte ou atingir TP/SL)",
  "reason": "Explicação curta e objetiva em 1-2 frases baseada nos números recebidos"
}
Nunca invente preços fora do resumo técnico recebido. Nunca dê certeza de lucro.`;

      const override = profile.provider && profile.model && isValidProvider(profile.provider)
        ? { provider: profile.provider as ProviderId, model: profile.model }
        : undefined;

      const aiRes = await routeTextRequest({
        ownerKey,
        service: 'analysis',
        systemInstruction,
        prompt: `Analisa este resumo técnico REAL e compacto do par Forex e devolve o sinal:\n${compactJson}`,
        jsonMode: true,
        maxTokens: 380,
        overrideModel: override,
        allowFallback: true
      });

      const parsed = extractAiJsonObject(aiRes.text) || {};
      const normDir = (v: unknown) => {
        const s = String(v || '').toUpperCase();
        if (s === 'BUY' || s === 'COMPRA' || s === 'CALL') return 'BUY';
        if (s === 'SELL' || s === 'VENDA' || s === 'PUT') return 'SELL';
        return 'NEUTRO';
      };

      const direction = normDir(parsed.direction);
      const confidence = Math.round(clampNum(parsed.confidence, 0, 100, direction === 'NEUTRO' ? 35 : 55));
      const firstHalf = normDir(parsed.firstHalf);
      const secondHalf = normDir(parsed.secondHalf);
      const reason = sanitizeSecretFromText(cleanStr(parsed.reason, 400, 'Análise concluída com base no contexto técnico atual.'));
      const signalId = makeId('fxsig');
      const now = new Date().toISOString();
      const symbol = cleanStr((summary as any).symbol, 32, 'UNKNOWN');
      const timeframe = cleanStr((summary as any).timeframe, 12, '1m');
      const price = Number.isFinite(Number((summary as any).price)) ? Number((summary as any).price) : null;
      const targetCloseEpoch = Number.isFinite(Number((summary as any).candleCloseEpoch)) ? Number((summary as any).candleCloseEpoch) : null;

      db.prepare(`
        INSERT INTO forex_signals_log (
          id, owner_key, symbol, timeframe, source_type, source_id, source_name,
          direction, confidence, reason, half_window, half_status, price_at_signal,
          target_close_epoch, outcome, created_at
        ) VALUES (?, ?, ?, ?, 'IA', ?, ?, ?, ?, ?, ?, 'ATIVA', ?, ?, 'PENDENTE', ?)
      `).run(
        signalId,
        ownerKey,
        symbol,
        timeframe,
        profile.id,
        profile.name,
        direction,
        confidence,
        reason,
        `${firstHalf}/${secondHalf}`,
        price,
        targetCloseEpoch,
        now
      );

      return res.json({
        ok: true,
        signal: {
          id: signalId,
          symbol,
          timeframe,
          sourceType: 'IA',
          sourceId: profile.id,
          sourceName: profile.name,
          direction,
          confidence,
          firstHalf,
          secondHalf,
          suggestedSlPips: Number.isFinite(Number(parsed.suggestedSlPips)) && Number(parsed.suggestedSlPips) > 0 ? Number(parsed.suggestedSlPips) : 12,
          suggestedTpPips: Number.isFinite(Number(parsed.suggestedTpPips)) && Number(parsed.suggestedTpPips) > 0 ? Number(parsed.suggestedTpPips) : 24,
          exitCondition: sanitizeSecretFromText(cleanStr(parsed.exitCondition, 280, 'Sair no alvo TP, proteção SL ou se o candle fechar contra a direção.')),
          reason,
          priceAtSignal: price,
          targetCloseEpoch,
          provider: aiRes.provider,
          model: aiRes.model,
          latencyMs: aiRes.latencyMs,
          createdAt: now
        }
      });
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao executar análise da IA Forex.') });
    }
  });

  // ── ROBÔS FOREX ───────────────────────────────────────────────────────────
  router.get('/robots', (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const rows = db.prepare('SELECT * FROM forex_robots WHERE owner_key = ? ORDER BY updated_at DESC').all(ownerKey) as any[];
    return res.json({ ok: true, robots: rows.map(mapRobotRow) });
  });

  router.post('/robots', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const b = req.body || {};
      const name = cleanStr(b.name, 100);
      if (!name) return res.status(400).json({ ok: false, error: 'Nome do robô é obrigatório.' });
      const id = cleanStr(b.id, 100) || makeId('fxrob');
      const now = new Date().toISOString();

      db.prepare(`
        INSERT INTO forex_robots (
          id, owner_key, name, strategy_id, ai_id, pairs_json, timeframe, volume,
          sl_value, tp_value, max_ops, max_loss, max_exposure, execution_mode, status, stats_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SIMULADOR', ?, '{}', ?, ?)
      `).run(
        id,
        ownerKey,
        name,
        cleanStr(b.strategyId, 100) || null,
        cleanStr(b.aiId, 100) || null,
        JSON.stringify(cleanStringArray(b.pairs, 20, 24)),
        cleanStr(b.timeframe, 12, '1m'),
        clampNum(b.volume, 0.01, 10000, 1),
        clampNum(b.slValue, 0, 10000, 10),
        clampNum(b.tpValue, 0, 10000, 20),
        Math.round(clampNum(b.maxOps, 1, 500, 10)),
        clampNum(b.maxLoss, 0, 100000, 25),
        clampNum(b.maxExposure, 0.01, 100000, 10),
        cleanStr(b.status, 24, 'PARADO'),
        now,
        now
      );

      const saved = db.prepare('SELECT * FROM forex_robots WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.status(201).json({ ok: true, robot: mapRobotRow(saved) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao criar robô Forex.') });
    }
  });

  router.put('/robots/:id', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const id = cleanStr(req.params.id, 100);
      const existing = db.prepare('SELECT * FROM forex_robots WHERE id = ? AND owner_key = ?').get(id, ownerKey) as any;
      if (!existing) return res.status(404).json({ ok: false, error: 'Robô não encontrado.' });
      const b = req.body || {};
      const now = new Date().toISOString();

      db.prepare(`
        UPDATE forex_robots
        SET name = ?, strategy_id = ?, ai_id = ?, pairs_json = ?, timeframe = ?, volume = ?,
            sl_value = ?, tp_value = ?, max_ops = ?, max_loss = ?, max_exposure = ?,
            execution_mode = 'SIMULADOR', status = ?, stats_json = ?, updated_at = ?
        WHERE id = ? AND owner_key = ?
      `).run(
        cleanStr(b.name, 100, existing.name),
        b.strategyId !== undefined ? (cleanStr(b.strategyId, 100) || null) : existing.strategy_id,
        b.aiId !== undefined ? (cleanStr(b.aiId, 100) || null) : existing.ai_id,
        Array.isArray(b.pairs) ? JSON.stringify(cleanStringArray(b.pairs, 20, 24)) : existing.pairs_json,
        cleanStr(b.timeframe, 12, existing.timeframe),
        b.volume !== undefined ? clampNum(b.volume, 0.01, 10000, existing.volume) : existing.volume,
        b.slValue !== undefined ? clampNum(b.slValue, 0, 10000, existing.sl_value) : existing.sl_value,
        b.tpValue !== undefined ? clampNum(b.tpValue, 0, 10000, existing.tp_value) : existing.tp_value,
        b.maxOps !== undefined ? Math.round(clampNum(b.maxOps, 1, 500, existing.max_ops)) : existing.max_ops,
        b.maxLoss !== undefined ? clampNum(b.maxLoss, 0, 100000, existing.max_loss) : existing.max_loss,
        b.maxExposure !== undefined ? clampNum(b.maxExposure, 0.01, 100000, existing.max_exposure) : existing.max_exposure,
        cleanStr(b.status, 24, existing.status),
        b.stats && typeof b.stats === 'object' ? JSON.stringify(b.stats) : existing.stats_json,
        now,
        id,
        ownerKey
      );

      const updated = db.prepare('SELECT * FROM forex_robots WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.json({ ok: true, robot: mapRobotRow(updated) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao atualizar robô.') });
    }
  });

  router.delete('/robots/:id', (req: Request, res: Response) => {
    const ownerKey = resolveOwnerKey(req);
    const id = cleanStr(req.params.id, 100);
    const r = db.prepare('DELETE FROM forex_robots WHERE id = ? AND owner_key = ?').run(id, ownerKey);
    return res.json({ ok: true, deleted: r.changes > 0 });
  });

  // ── SIGNALS LOG (PREVISÕES E HISTÓRICO) ───────────────────────────────────
  router.post('/signals', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const b = req.body || {};
      const id = cleanStr(b.id, 100) || makeId('fxsig');
      const now = new Date().toISOString();

      db.prepare(`
        INSERT OR IGNORE INTO forex_signals_log (
          id, owner_key, symbol, timeframe, source_type, source_id, source_name,
          direction, confidence, reason, half_window, half_status, price_at_signal,
          target_close_epoch, outcome, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDENTE', ?)
      `).run(
        id,
        ownerKey,
        cleanStr(b.symbol, 32, 'UNKNOWN'),
        cleanStr(b.timeframe, 12, '1m'),
        cleanStr(b.sourceType, 20, 'TECNICO').toUpperCase(),
        cleanStr(b.sourceId, 100) || null,
        cleanStr(b.sourceName, 100) || null,
        cleanStr(b.direction, 10, 'NEUTRO').toUpperCase(),
        clampNum(b.confidence, 0, 100, 0),
        cleanStr(b.reason, 400),
        cleanStr(b.halfWindow, 40) || null,
        cleanStr(b.halfStatus, 20, 'ATIVA').toUpperCase(),
        Number.isFinite(Number(b.priceAtSignal)) ? Number(b.priceAtSignal) : null,
        Number.isFinite(Number(b.targetCloseEpoch)) ? Number(b.targetCloseEpoch) : null,
        now
      );

      const saved = db.prepare('SELECT * FROM forex_signals_log WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.status(201).json({ ok: true, signal: saved ? mapSignalRow(saved) : null });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao registar sinal.') });
    }
  });

  router.patch('/signals/:id', (req: Request, res: Response) => {
    try {
      const ownerKey = resolveOwnerKey(req);
      const id = cleanStr(req.params.id, 100);
      const existing = db.prepare('SELECT * FROM forex_signals_log WHERE id = ? AND owner_key = ?').get(id, ownerKey) as any;
      if (!existing) return res.status(404).json({ ok: false, error: 'Sinal não encontrado.' });
      const b = req.body || {};
      const now = new Date().toISOString();
      const allowedHalf = new Set(['ATIVA', 'CONCLUÍDA', 'INVALIDADA', 'EXPIRADA']);
      const hs = cleanStr(b.halfStatus, 20, existing.half_status).toUpperCase();
      const halfStatus = allowedHalf.has(hs) ? hs : existing.half_status;

      db.prepare(`
        UPDATE forex_signals_log
        SET half_status = ?, price_at_resolve = ?, outcome = ?, resolved_at = ?
        WHERE id = ? AND owner_key = ?
      `).run(
        halfStatus,
        Number.isFinite(Number(b.priceAtResolve)) ? Number(b.priceAtResolve) : existing.price_at_resolve,
        cleanStr(b.outcome, 20, existing.outcome).toUpperCase(),
        halfStatus === 'ATIVA' ? null : now,
        id,
        ownerKey
      );

      const updated = db.prepare('SELECT * FROM forex_signals_log WHERE id = ? AND owner_key = ?').get(id, ownerKey);
      return res.json({ ok: true, signal: mapSignalRow(updated) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: sanitizeSecretFromText(err?.message || 'Erro ao atualizar sinal.') });
    }
  });

  return router;
}
