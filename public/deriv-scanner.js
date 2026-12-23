/**
 * ============================================================================
 * DERIV AI SCANNER — ECRÃ INDEPENDENTE DE ANÁLISE MULTI-MERCADO E MULTI-JANELA
 * Arquitetura modular desacoplada (13 submódulos) · 100% Simulação Virtual Isolada
 * - Histórico real da Deriv (30m..1m) + continuação WebSocket ao vivo sem duplicados
 * - Isolamento estrito por tela de origem (Dashboard, Híbrida, Sinais, Multi-Real, Estratégias)
 * - Nunca executa ordens reais, nunca altera banca real nem estratégias originais.
 * ============================================================================
 */
(function (window) {
  'use strict';

  const DEFAULT_MARKETS = [
    { id: 'R_10', short: 'V10', name: 'Volatility 10 Index', pip: 3 },
    { id: 'R_25', short: 'V25', name: 'Volatility 25 Index', pip: 3 },
    { id: 'R_50', short: 'V50', name: 'Volatility 50 Index', pip: 4 },
    { id: 'R_75', short: 'V75', name: 'Volatility 75 Index', pip: 4 },
    { id: 'R_100', short: 'V100', name: 'Volatility 100 Index', pip: 2 },
    { id: '1HZ10V', short: 'V10(1s)', name: 'Volatility 10 (1s) Index', pip: 2 },
    { id: '1HZ25V', short: 'V25(1s)', name: 'Volatility 25 (1s) Index', pip: 2 },
    { id: '1HZ50V', short: 'V50(1s)', name: 'Volatility 50 (1s) Index', pip: 2 },
    { id: '1HZ75V', short: 'V75(1s)', name: 'Volatility 75 (1s) Index', pip: 2 },
    { id: '1HZ100V', short: 'V100(1s)', name: 'Volatility 100 (1s) Index', pip: 2 }
  ];

  const TIME_WINDOWS = [
    { id: '30m', label: '30 minutos', short: '30m', seconds: 1800, minTicks: 250 },
    { id: '20m', label: '20 minutos', short: '20m', seconds: 1200, minTicks: 180 },
    { id: '10m', label: '10 minutos', short: '10m', seconds: 600, minTicks: 90 },
    { id: '5m', label: '5 minutos', short: '5m', seconds: 300, minTicks: 45 },
    { id: '1m', label: '1 minuto', short: '1m', seconds: 60, minTicks: 12 }
  ];

  const SCREEN_LABELS = {
    dashboard: 'Dashboard Principal',
    'hibrida-dash': 'Híbrida Dash',
    'rise-fall': 'Kaizén Rise & Fall',
    sinais: 'Sinais Virtuais',
    'multi-real': 'Multi-Real',
    strategies: 'Estratégias Guardadas'
  };

  const COMPATIBLE_SCREENS = new Set(['dashboard', 'hibrida-dash', 'rise-fall', 'sinais', 'multi-real', 'strategies']);
  const MIN_OPS_RANKING = 5;
  const MAX_CONCURRENT_WS_REQUESTS = 3;
  const WS_REQUEST_TIMEOUT_MS = 12000;
  const VIRTUAL_START_BANKROLL = 100;
  const LIVE_RECOMPUTE_INTERVAL_MS = 2600;
  const MAX_LIVE_WINDOW_SEC = 1900;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cloneDeep(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function yieldToUi() {
    return new Promise(resolve => {
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => setTimeout(resolve, 0));
      } else {
        setTimeout(resolve, 0);
      }
    });
  }

  function getLastDigitLocal(price, pipSize) {
    if (typeof window.getLastDigit === 'function') {
      return window.getLastDigit(price, pipSize);
    }
    const p = Math.min(8, Math.max(0, Number(pipSize ?? 2)));
    const fixed = Number(price).toFixed(p);
    return Number(fixed.replace('.', '').slice(-1));
  }

  function counts10Local(digits) {
    if (typeof window.counts10 === 'function') {
      return window.counts10(digits);
    }
    const c = new Array(10).fill(0);
    for (let i = 0; i < digits.length; i++) {
      const d = Number(digits[i]);
      if (d >= 0 && d <= 9) c[d]++;
    }
    return c;
  }

  function resolvePayoutRatioLocal(strategy, marketId, contract) {
    const cType = String(contract?.type || strategy?.contract?.type || 'DIGITOVER').toUpperCase();
    const barrier = contract?.barrier ?? strategy?.contract?.barrier;
    if (typeof window.resolveStrategyPayoutRatio === 'function') {
      try {
        const res = window.resolveStrategyPayoutRatio(strategy, marketId, contract);
        if (res && Number.isFinite(Number(res.ratio)) && Number(res.ratio) > 1) {
          return Number(res.ratio);
        }
      } catch (_) {}
    }
    if (typeof window.getDerivContractPayoutRatio === 'function') {
      try {
        const r = Number(window.getDerivContractPayoutRatio(cType, barrier));
        if (Number.isFinite(r) && r > 1) return r;
      } catch (_) {}
    }
    if (cType === 'DIGITDIFF') return 1.098;
    if (cType === 'DIGITMATCH') return 9.0;
    if (cType === 'DIGITOVER') {
      const b = Number(barrier ?? 1);
      const winCount = Math.max(1, 9 - b);
      return +(Math.max(1.08, (10 / winCount) * 0.96)).toFixed(3);
    }
    if (cType === 'DIGITUNDER') {
      const b = Number(barrier ?? 8);
      const winCount = Math.max(1, b);
      return +(Math.max(1.08, (10 / winCount) * 0.96)).toFixed(3);
    }
    if (cType === 'DIGITEVEN' || cType === 'DIGITODD') return 1.96;
    return 1.95;
  }

  function formatDurationSeconds(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem ? `${m}m ${rem}s` : `${m}m`;
  }

  function compareOp(val, op, target) {
    const a = Number(val);
    const b = Number(target);
    switch (op) {
      case '==': return Number.isFinite(a) && Number.isFinite(b) ? a === b : String(val) === String(target);
      case '!=': return Number.isFinite(a) && Number.isFinite(b) ? a !== b : String(val) !== String(target);
      case '>': return a > b;
      case '>=': return a >= b;
      case '<': return a < b;
      case '<=': return a <= b;
      default: return false;
    }
  }

  // =========================================================================
  // 1. StrategyRegistry — Isolamento estrito de catálogo por tela
  // =========================================================================
  const StrategyRegistry = {
    isStrategyLocked(s) {
      if (!s) return false;
      if (typeof window.isStrategyLockedForUser === 'function') {
        return Boolean(window.isStrategyLockedForUser(s));
      }
      return false;
    },

    isHybrid(s) {
      if (!s) return false;
      if (typeof window.isHybridStrategy === 'function') return Boolean(window.isHybridStrategy(s));
      return Boolean(s.type === 'hybrid' || s.hybrid === true || s.config?.type === 'hybrid');
    },

    isRiseFall(s) {
      if (!s || typeof s !== 'object') return false;
      return Boolean(s.type === 'rise_fall' || s.id === 'rf-momentum' || s.id === 'rf-reversal');
    },

    isDashboard(s) {
      if (!s) return false;
      if (typeof window.isDashboardStrategy === 'function') return Boolean(window.isDashboardStrategy(s));
      return !this.isHybrid(s) && !this.isRiseFall(s);
    },

    isAi(s) {
      if (!s) return false;
      if (typeof window.isAiGeneratedStrategy === 'function' && window.isAiGeneratedStrategy(s)) return true;
      const id = String(s.id || '');
      return Boolean(
        s.createdByAI ||
        s.aiGenerated ||
        s.aiSource === 'kaizen' ||
        s.origin === 'ai' ||
        id.startsWith('kaizen-') ||
        id.startsWith('ai-') ||
        id.startsWith('rf-ai-')
      );
    },

    hasExecutableLogic(s) {
      if (!s || typeof s !== 'object') return false;
      const hasCode = Boolean(s.code || s.script?.code);
      if (hasCode) return true;
      if (this.isRiseFall(s)) {
        return s.id === 'rf-momentum' || s.id === 'rf-reversal' || (Array.isArray(s.rules) && s.rules.length > 0);
      }
      if (this.isHybrid(s)) {
        return Boolean(s.contract?.type || s.decisionMode || s.hybrid?.strategies?.length || s.hybrid?.script);
      }
      const logic = s.logic || s.entry;
      if (logic && (logic.mode || (Array.isArray(logic.rules) && logic.rules.length))) return true;
      if (s.contract?.type) return true;
      return false;
    },

    _readRiseFallStoredStrategies() {
      try {
        const raw = localStorage.getItem('deriv_pro_rise_fall_strategies_v2');
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        return [];
      }
    },

    getCatalogForScreen(screenId, overrideList = null) {
      let source = [];
      if (Array.isArray(overrideList)) {
        source = overrideList;
      } else if (screenId === 'rise-fall') {
        const rfList = window.RiseFallEngine?.strategies;
        source = (Array.isArray(rfList) && rfList.length) ? rfList : this._readRiseFallStoredStrategies();
      } else {
        source = window.state?.strategies || [];
      }
      const clean = source.filter(s => s && !s.deleted);

      let scoped = [];
      if (screenId === 'dashboard') {
        scoped = clean.filter(s => this.isDashboard(s));
      } else if (screenId === 'hibrida-dash') {
        scoped = clean.filter(s => this.isHybrid(s));
      } else if (screenId === 'rise-fall') {
        scoped = clean.filter(s => this.isRiseFall(s));
      } else if (screenId === 'sinais' || screenId === 'multi-real' || screenId === 'strategies') {
        scoped = clean;
      } else {
        scoped = [];
      }

      const eligible = [];
      const skipped = [];

      scoped.forEach(raw => {
        const s = cloneDeep(raw);
        if (this.isStrategyLocked(s)) {
          skipped.push({
            strategyId: s.id,
            name: s.name || s.id,
            reason: 'Chave Premium (bloqueado pela administração)'
          });
          return;
        }
        if (!this.hasExecutableLogic(s)) {
          skipped.push({
            strategyId: s.id,
            name: s.name || s.id,
            reason: 'Sem lógica/contrato compatível com simulação'
          });
          return;
        }
        eligible.push(s);
      });

      return {
        screenId,
        screenLabel: SCREEN_LABELS[screenId] || screenId,
        totalInScreen: scoped.length,
        eligible,
        skipped
      };
    }
  };

  // =========================================================================
  // 2. MarketManager — Gestão das 10 volatilidades Deriv
  // =========================================================================
  const MarketManager = {
    getMarkets() {
      if (Array.isArray(window.HIBRIDA_MARKETS_DEF) && window.HIBRIDA_MARKETS_DEF.length) {
        return window.HIBRIDA_MARKETS_DEF.map(m => ({
          id: m.id,
          short: m.short,
          name: m.name,
          pip: Number(m.pip ?? 2)
        }));
      }
      return DEFAULT_MARKETS.map(m => ({ ...m }));
    },

    getMarket(marketId) {
      return this.getMarkets().find(m => m.id === marketId) || {
        id: marketId,
        short: marketId,
        name: marketId,
        pip: 2
      };
    },

    formatShort(marketId) {
      return this.getMarket(marketId).short || marketId;
    }
  };

  // =========================================================================
  // 3. TimeWindowManager — 5 janelas temporais independentes (30m..1m)
  // =========================================================================
  const TimeWindowManager = {
    getWindows() {
      return TIME_WINDOWS.map(w => ({ ...w }));
    },

    getWindow(id) {
      return TIME_WINDOWS.find(w => w.id === id) || null;
    },

    sliceTicksForWindow(allTicksChrono, windowDef, anchorEpochOverride = null) {
      if (!Array.isArray(allTicksChrono) || !allTicksChrono.length) {
        return {
          ticks: [],
          windowId: windowDef.id,
          startEpoch: 0,
          endEpoch: 0,
          actualSpanSec: 0,
          coverageRatio: 0,
          insufficientData: true,
          reason: `Sem ticks históricos devolvidos pela Deriv para janela de ${windowDef.label}.`
        };
      }

      const lastEp = Number(allTicksChrono[allTicksChrono.length - 1].epoch);
      const anchorEpoch = Number.isFinite(Number(anchorEpochOverride)) ? Number(anchorEpochOverride) : lastEp;
      const startEpoch = anchorEpoch - windowDef.seconds;

      const sliced = allTicksChrono.filter(t => t.epoch >= startEpoch && t.epoch <= anchorEpoch);
      if (!sliced.length) {
        return {
          ticks: [],
          windowId: windowDef.id,
          startEpoch,
          endEpoch: anchorEpoch,
          actualSpanSec: 0,
          coverageRatio: 0,
          insufficientData: true,
          reason: `Nenhum tick real na janela ${windowDef.label}.`
        };
      }

      const firstEp = sliced[0].epoch;
      const lastSliceEp = sliced[sliced.length - 1].epoch;
      const actualSpanSec = Math.max(0, lastSliceEp - firstEp);
      const coverageRatio = Math.min(1, actualSpanSec / Math.max(1, windowDef.seconds * 0.9));
      const insufficientData = sliced.length < Math.min(12, windowDef.minTicks) || coverageRatio < 0.35;

      let reason = '';
      if (sliced.length < Math.min(12, windowDef.minTicks)) {
        reason = `Apenas ${sliced.length} ticks reais obtidos na Deriv (insuficiente para ${windowDef.label}).`;
      } else if (coverageRatio < 0.35) {
        reason = `Histórico parcial Deriv: cobertura de ${formatDurationSeconds(actualSpanSec)} (${sliced.length} ticks) para janela de ${windowDef.label}.`;
      }

      return {
        ticks: sliced,
        windowId: windowDef.id,
        startEpoch,
        endEpoch: anchorEpoch,
        actualSpanSec,
        coverageRatio: +coverageRatio.toFixed(2),
        insufficientData,
        reason
      };
    }
  };

  // =========================================================================
  // 4. DataProvider — Recolha histórica real da Deriv com fila & proteção
  // =========================================================================
  class DataProvider {
    constructor(opts = {}) {
      this.wsFactory = typeof opts.wsFactory === 'function' ? opts.wsFactory : null;
      this.maxConcurrent = opts.maxConcurrent || MAX_CONCURRENT_WS_REQUESTS;
      this.timeoutMs = opts.timeoutMs || WS_REQUEST_TIMEOUT_MS;
      this.activeSockets = new Set();
      this.reqSeq = 10000;
    }

    _getWsUrl() {
      return window.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
    }

    _createSocket(url) {
      if (this.wsFactory) return this.wsFactory(url);
      return new window.WebSocket(url);
    }

    closeAll() {
      this.activeSockets.forEach(ws => {
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ forget_all: 'ticks', req_id: ++this.reqSeq }));
          }
        } catch (_) {}
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch (_) {}
      });
      this.activeSockets.clear();
    }

    async fetchMarketHistory30m(marketDef, sessionGuard) {
      if (sessionGuard && sessionGuard.isCancelled()) {
        return { marketId: marketDef.id, ticks: [], insufficientData: true, cancelled: true, error: 'Sessão cancelada.' };
      }

      const targetSeconds = 1800;
      const nowEpoch = Math.floor(Date.now() / 1000);
      const startEpoch = nowEpoch - targetSeconds - 10;

      const attemptFetch = () => new Promise((resolve, reject) => {
        if (sessionGuard && sessionGuard.isCancelled()) {
          reject(new Error('Sessão cancelada'));
          return;
        }

        let ws;
        try {
          ws = this._createSocket(this._getWsUrl());
        } catch (err) {
          reject(new Error(`Falha ao abrir WebSocket público: ${err.message || err}`));
          return;
        }

        this.activeSockets.add(ws);
        let settled = false;
        let timeoutTimer = null;
        const collected = [];
        const seen = new Set();
        let pipSize = marketDef.pip || 2;
        let currentEnd = 'latest';
        let batchCount = 0;
        let currentReqId = null;

        const cleanup = () => {
          if (timeoutTimer) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          this.activeSockets.delete(ws);
          try {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onerror = null;
            ws.onclose = null;
            ws.close();
          } catch (_) {}
        };

        const fail = msg => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error(msg));
        };

        const succeed = (partialReason = '') => {
          if (settled) return;
          settled = true;
          cleanup();
          collected.sort((a, b) => a.epoch - b.epoch);
          resolve({
            marketId: marketDef.id,
            short: marketDef.short,
            pipSize,
            ticks: collected,
            seenKeys: seen,
            anchorEpoch: collected.length ? collected[collected.length - 1].epoch : nowEpoch,
            partialReason,
            insufficientData: collected.length < 15
          });
        };

        const sendBatch = () => {
          if (settled) return;
          if (sessionGuard && sessionGuard.isCancelled()) {
            fail('Sessão cancelada');
            return;
          }
          if (!ws || ws.readyState !== 1) {
            fail(`WebSocket fechado ao consultar ${marketDef.short}`);
            return;
          }
          currentReqId = ++this.reqSeq;
          if (timeoutTimer) clearTimeout(timeoutTimer);
          timeoutTimer = setTimeout(() => {
            fail(`Timeout na Deriv API para ${marketDef.short}`);
          }, this.timeoutMs);

          try {
            ws.send(JSON.stringify({
              ticks_history: marketDef.id,
              end: currentEnd === 'latest' ? 'latest' : Math.floor(Number(currentEnd)),
              count: 5000,
              style: 'ticks',
              req_id: currentReqId
            }));
          } catch (e) {
            fail(e.message || `Erro ao enviar pedido para ${marketDef.short}`);
          }
        };

        ws.onopen = () => {
          if (settled || (sessionGuard && sessionGuard.isCancelled())) {
            fail('Sessão cancelada');
            return;
          }
          sendBatch();
        };

        ws.onmessage = ev => {
          if (settled) return;
          if (sessionGuard && sessionGuard.isCancelled()) {
            fail('Sessão cancelada');
            return;
          }
          let d;
          try {
            d = JSON.parse(ev.data);
          } catch (_) {
            return;
          }
          if (!d || typeof d !== 'object') return;
          if (d.req_id != null && currentReqId != null && d.req_id !== currentReqId) return;

          if (d.error) {
            fail(d.error.message || d.error.code || `Erro Deriv para ${marketDef.short}`);
            return;
          }

          if (d.msg_type === 'history' && d.history) {
            if (d.pip_size != null && Number.isFinite(Number(d.pip_size))) {
              pipSize = Number(d.pip_size);
            }
            const prices = d.history.prices || [];
            const times = d.history.times || [];
            if (!prices.length || !times.length) {
              succeed(collected.length ? '' : `Sem ticks históricos devolvidos para ${marketDef.short}`);
              return;
            }

            let minBatchEp = Infinity;
            let reachedStart = false;
            let added = 0;

            for (let i = 0; i < prices.length; i++) {
              const quote = Number(prices[i]);
              const epoch = Number(times[i]);
              if (!Number.isFinite(quote) || !Number.isFinite(epoch)) continue;
              if (epoch < minBatchEp) minBatchEp = epoch;
              if (epoch < startEpoch) {
                reachedStart = true;
                continue;
              }
              const key = `${epoch}_${quote}`;
              if (seen.has(key)) continue;
              seen.add(key);
              collected.push({
                market: marketDef.id,
                symbol: marketDef.id,
                price: quote,
                quote,
                epoch,
                digit: getLastDigitLocal(quote, pipSize),
                pip_size: pipSize,
                tickId: `${marketDef.id}_${key}`,
                dedupKey: key
              });
              added++;
            }

            batchCount++;
            if (reachedStart || minBatchEp <= startEpoch || prices.length < 4800 || added === 0 || batchCount >= 3) {
              const reason = !reachedStart && minBatchEp > startEpoch + 120
                ? `Deriv disponibilizou ${collected.length} ticks para ${marketDef.short}.`
                : '';
              succeed(reason);
            } else {
              currentEnd = minBatchEp - 1;
              sendBatch();
            }
          }
        };

        ws.onerror = () => {
          fail(`Erro WebSocket ao carregar ${marketDef.short}`);
        };

        ws.onclose = () => {
          if (!settled) {
            fail(`Ligação WebSocket encerrada antes de concluir ${marketDef.short}`);
          }
        };
      });

      let lastErr = null;
      for (let retry = 0; retry < 2; retry++) {
        if (sessionGuard && sessionGuard.isCancelled()) {
          return { marketId: marketDef.id, ticks: [], insufficientData: true, cancelled: true, error: 'Sessão cancelada.' };
        }
        try {
          return await attemptFetch();
        } catch (err) {
          lastErr = err;
          if (sessionGuard && sessionGuard.isCancelled()) {
            return { marketId: marketDef.id, ticks: [], insufficientData: true, cancelled: true, error: 'Sessão cancelada.' };
          }
          if (retry === 0) {
            await new Promise(r => setTimeout(r, 350));
          }
        }
      }

      return {
        marketId: marketDef.id,
        short: marketDef.short,
        pipSize: marketDef.pip || 2,
        ticks: [],
        seenKeys: new Set(),
        anchorEpoch: nowEpoch,
        insufficientData: true,
        error: lastErr?.message || `Falha ao obter dados reais de ${marketDef.short}`
      };
    }

    async fetchAllMarketsHistory30m(markets, sessionGuard, onMarketDone) {
      const results = new Map();
      const queue = [...markets];

      const worker = async () => {
        while (queue.length > 0) {
          if (sessionGuard && sessionGuard.isCancelled()) return;
          if (sessionGuard && sessionGuard.waitIfPaused) {
            const ok = await sessionGuard.waitIfPaused();
            if (!ok) return;
          }
          const m = queue.shift();
          if (!m) return;
          const data = await this.fetchMarketHistory30m(m, sessionGuard);
          if (sessionGuard && sessionGuard.isCancelled()) return;
          results.set(m.id, data);
          if (typeof onMarketDone === 'function') {
            onMarketDone(m, data, results.size, markets.length);
          }
        }
      };

      const workers = [];
      const count = Math.min(this.maxConcurrent, markets.length);
      for (let i = 0; i < count; i++) workers.push(worker());
      await Promise.all(workers);
      return results;
    }
  }

  // =========================================================================
  // 5. SimulationEngine — Execução isolada determinística em memória
  // =========================================================================
  function evalNodeIsolatedLocal(node, ticks, pipSize, strat) {
    if (!node) return false;
    if (Array.isArray(node.rules)) {
      const fn = node.op === 'OR' ? 'some' : 'every';
      return node.rules[fn](r => evalNodeIsolatedLocal(r, ticks, pipSize, strat));
    }

    const w = Math.max(1, Number(node.window || 25));
    const sub = ticks.slice(-w);
    if (!sub.length) return false;

    const digits = sub.map(t => (t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize)));
    const curDigit = digits[digits.length - 1];
    const counts = counts10Local(digits);
    const freqPct = counts.map(c => (c / digits.length) * 100);
    const target = node.value === 'current' ? curDigit : node.value;
    const digitIdx = node.digit === 'current'
      ? curDigit
      : (node.digit !== undefined ? Number(node.digit) : (Number.isInteger(Number(target)) ? Number(target) : curDigit));

    if (node.type === 'last_digit') return compareOp(curDigit, node.op, target);
    if (node.type === 'frequency') return compareOp(counts[digitIdx] || 0, node.op, target);
    if (node.type === 'frequency_pct') return compareOp(freqPct[digitIdx] || 0, node.op, target);

    if (node.type === 'hot_digit') {
      let best = 0;
      for (let d = 1; d < 10; d++) if (counts[d] > counts[best]) best = d;
      return compareOp(best, node.op || '==', target);
    }

    if (node.type === 'cold_digit') {
      let best = 0;
      for (let d = 1; d < 10; d++) if (counts[d] < counts[best]) best = d;
      return compareOp(best, node.op || '==', target);
    }

    if (node.type === 'even_odd') {
      const wantEven = node.value === 'even' || target === 'even';
      return wantEven ? curDigit % 2 === 0 : curDigit % 2 !== 0;
    }

    if (node.type === 'sequence' || node.type === 'streak') {
      const needed = Math.max(1, Number(node.value || 2));
      let streak = 1;
      for (let i = digits.length - 2; i >= 0; i--) {
        if (digits[i] === curDigit) streak++;
        else break;
      }
      return compareOp(streak, node.op || '>=', needed);
    }

    if (node.type === 'quote') return compareOp(sub[sub.length - 1].price, node.op, target);
    if (node.type === 'change') {
      const ch = sub.length > 1 ? sub[sub.length - 1].price - sub[sub.length - 2].price : 0;
      return compareOp(ch, node.op, target);
    }

    if (node.type === 'percent_guard') {
      const cType = String(strat?.contract?.type || 'DIGITOVER').toUpperCase();
      const threshold = Number(node.threshold ?? 8);
      const pctMode = node.pctMode === 'above' ? 'above' : 'below';
      const relevant = typeof window.contractRelevantDigits === 'function'
        ? window.contractRelevantDigits(cType, node.barrier ?? strat?.contract?.barrier)
        : [0, 1, 2];

      if (cType === 'CALL' || cType === 'PUT') {
        const first = sub[0].price;
        const last = sub[sub.length - 1].price;
        const movePct = first > 0 ? Math.abs((last - first) / first) * 100 : 0;
        const dirOk = cType === 'CALL' ? last > first : last < first;
        return dirOk && movePct >= threshold;
      }
      if (cType === 'DIGITEVEN' || cType === 'DIGITODD') {
        const groupSum = relevant.reduce((sum, d) => sum + (freqPct[d] || 0), 0);
        return pctMode === 'above' ? groupSum >= threshold : groupSum <= threshold;
      }
      if (cType === 'DIGITDIFF' || cType === 'DIGITMATCH') {
        const b = Number(node.barrier ?? strat?.contract?.barrier ?? 0);
        const p = freqPct[b] || 0;
        return pctMode === 'above' ? p >= threshold : p <= threshold;
      }
      const grp = relevant.length ? relevant : [0, 1];
      return grp.every(d => (pctMode === 'above' ? (freqPct[d] || 0) >= threshold : (freqPct[d] || 0) <= threshold));
    }

    if (node.type === 'price_move') {
      if (sub.length < 2) return false;
      const first = sub[0].price;
      const last = sub[sub.length - 1].price;
      const movePct = first > 0 ? Math.abs((last - first) / first) * 100 : 0;
      return node.direction === 'down'
        ? (last < first && movePct >= Number(node.threshold || 0))
        : (last > first && movePct >= Number(node.threshold || 0));
    }

    return false;
  }

  function evalHybridDecisionModeLocal(strategy, ticks, pipSize) {
    if (!Array.isArray(ticks) || ticks.length < 10) return null;
    const contract = strategy.contract || { type: 'DIGITOVER', barrier: 1, duration: 1, duration_unit: 't' };
    const contractType = String(contract.type || 'DIGITOVER').toUpperCase();
    const configuredBarrier = (contract.barrier !== undefined && contract.barrier !== null)
      ? Number(contract.barrier)
      : (contractType === 'DIGITUNDER' ? 7 : (contractType === 'DIGITOVER' ? 1 : 5));
    const recent = ticks.slice(-25);
    const counts = new Array(10).fill(0);
    recent.forEach(t => counts[t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize)]++);
    const totalTicks = Math.max(1, recent.length);

    if (contractType === 'DIGITOVER') {
      let winT = 0;
      for (let d = configuredBarrier + 1; d <= 9; d++) winT += counts[d];
      const pct = Math.round((winT / totalTicks) * 100);
      return pct >= 40 ? { contract_type: 'DIGITOVER', barrier: configuredBarrier } : null;
    }
    if (contractType === 'DIGITUNDER') {
      let winT = 0;
      for (let d = 0; d < configuredBarrier; d++) winT += counts[d];
      const pct = Math.round((winT / totalTicks) * 100);
      return pct >= 40 ? { contract_type: 'DIGITUNDER', barrier: configuredBarrier } : null;
    }
    if (contractType === 'DIGITDIFF') {
      let minD = 0, minC = 999;
      for (let d = 0; d < 10; d++) if (counts[d] < minC) { minC = counts[d]; minD = d; }
      const targetD = strategy.decisionMode === 'coldest_digit' ? minD : configuredBarrier;
      return counts[targetD] <= Math.ceil(totalTicks * 0.12) ? { contract_type: 'DIGITDIFF', barrier: targetD } : null;
    }
    if (contractType === 'DIGITMATCH') {
      let maxD = 0, maxC = -1;
      for (let d = 0; d < 10; d++) if (counts[d] > maxC) { maxC = counts[d]; maxD = d; }
      const targetD = strategy.decisionMode === 'hot_digit' ? maxD : configuredBarrier;
      return counts[targetD] >= Math.max(3, Math.floor(totalTicks * 0.16)) ? { contract_type: 'DIGITMATCH', barrier: targetD } : null;
    }
    if (contractType === 'DIGITEVEN') {
      const evens = counts[0] + counts[2] + counts[4] + counts[6] + counts[8];
      return Math.round((evens / totalTicks) * 100) >= 48 ? { contract_type: 'DIGITEVEN' } : null;
    }
    if (contractType === 'DIGITODD') {
      const odds = counts[1] + counts[3] + counts[5] + counts[7] + counts[9];
      return Math.round((odds / totalTicks) * 100) >= 48 ? { contract_type: 'DIGITODD' } : null;
    }
    if (contractType === 'CALL' || contractType === 'PUT') {
      const first = recent[0].price;
      const last = recent[recent.length - 1].price;
      if (contractType === 'CALL' && last > first) return { contract_type: 'CALL' };
      if (contractType === 'PUT' && last < first) return { contract_type: 'PUT' };
    }
    return null;
  }

  function settleContractLocal(contractType, barrier, entryTick, exitTick, pipSize) {
    const type = String(contractType || 'DIGITOVER').toUpperCase();
    const b = Number(barrier ?? 0);
    const d1 = exitTick.digit !== undefined ? exitTick.digit : getLastDigitLocal(exitTick.price, pipSize);
    switch (type) {
      case 'DIGITDIFF': return d1 !== b;
      case 'DIGITMATCH': return d1 === b;
      case 'DIGITOVER': return d1 > b;
      case 'DIGITUNDER': return d1 < b;
      case 'DIGITEVEN': return d1 % 2 === 0;
      case 'DIGITODD': return d1 % 2 !== 0;
      case 'CALL': return exitTick.price > entryTick.price;
      case 'PUT': return exitTick.price < entryTick.price;
      default: return false;
    }
  }

  function computeRiseFallWindowStatsLocal(ticks, rfWindow = 25) {
    const recent = ticks.slice(-Math.max(5, Number(rfWindow || 25)));
    let ups = 0;
    let downs = 0;
    for (let i = 0; i < recent.length; i++) {
      const m = recent[i].move;
      if (m === 'up') ups++;
      else if (m === 'down') downs++;
    }
    const totalValid = ups + downs;
    const upPct = totalValid > 0 ? Math.round((ups / totalValid) * 100) : 50;
    const downPct = totalValid > 0 ? Math.round((downs / totalValid) * 100) : 50;

    let streakType = 'none';
    let streakCount = 0;
    for (let i = recent.length - 1; i >= 0; i--) {
      const m = recent[i].move;
      if (m === 'flat') continue;
      if (streakType === 'none') {
        streakType = m;
        streakCount = 1;
      } else if (m === streakType) {
        streakCount++;
      } else {
        break;
      }
    }
    return { recent, upPct, downPct, streak: { type: streakType, count: streakCount } };
  }

  function evalRiseFallStrategyLocal(strategy, rollingTicks, rfWindow = 25) {
    if (!strategy || !Array.isArray(rollingTicks) || rollingTicks.length < 3) return null;
    const st = computeRiseFallWindowStatsLocal(rollingTicks, rfWindow);
    const { recent, upPct, downPct, streak } = st;

    if (strategy.id === 'rf-momentum') {
      if (streak.type === 'up' && streak.count >= 3) {
        return { action: 'RISE', contract_type: 'CALL', score: streak.count * 10 };
      }
      if (streak.type === 'down' && streak.count >= 3) {
        return { action: 'FALL', contract_type: 'PUT', score: streak.count * 10 };
      }
      return null;
    }

    if (strategy.id === 'rf-reversal') {
      if (recent.length >= 4) {
        const last = recent[recent.length - 1];
        const prev3 = recent.slice(-4, -1);
        if (prev3.every(t => t.move === 'down') && last.move === 'up') {
          return { action: 'RISE', contract_type: 'CALL', score: 40 };
        }
        if (prev3.every(t => t.move === 'up') && last.move === 'down') {
          return { action: 'FALL', contract_type: 'PUT', score: 40 };
        }
      }
      return null;
    }

    if (Array.isArray(strategy.rules)) {
      for (const r of strategy.rules) {
        if (!r || !r.action || !['RISE', 'FALL'].includes(r.action)) continue;
        const cType = r.action === 'RISE' ? 'CALL' : 'PUT';
        if (r.type === 'streak') {
          const need = Math.max(1, Number(r.count || 3));
          if (streak.type === r.streakType && streak.count >= need) {
            return { action: r.action, contract_type: cType, score: streak.count * 10 };
          }
        } else if (r.type === 'reversal') {
          const need = Math.max(1, Number(r.count || 3));
          if (recent.length >= (need + 1)) {
            const last = recent[recent.length - 1];
            const prev = recent.slice(-(need + 1), -1);
            if (prev.every(t => t.move === r.prevStreakType) && last.move === r.confirmMove) {
              return { action: r.action, contract_type: cType, score: 40 };
            }
          }
        } else if (r.type === 'pct') {
          const minPct = Number(r.minPct || 60);
          if (r.target === 'up' && upPct >= minPct) {
            return { action: r.action, contract_type: cType, score: upPct };
          }
          if (r.target === 'down' && downPct >= minPct) {
            return { action: r.action, contract_type: cType, score: downPct };
          }
        }
      }
    }
    return null;
  }

  const SimulationEngine = {
    async simulateCombination({ strategy, marketDef, windowDef, ticks, pipSize, sessionGuard }) {
      const s = cloneDeep(strategy);
      const isRf = StrategyRegistry.isRiseFall(s);
      const isHyb = StrategyRegistry.isHybrid(s);
      const hasJs = Boolean(!isRf && (s.engine === 'unified-js-v1' || s.type === 'js-ai' || s.code || s.script?.code));
      const valRes = typeof window.validateStrategyParameters === 'function' ? window.validateStrategyParameters(s) : { ok: true, parameters: {} };
      const params = valRes.parameters || s.parameterValues || {};
      const rfRisk = isRf ? (window.RiseFallEngine?.risk || {}) : {};
      const baseStake = isRf
        ? Math.max(0.35, Number(rfRisk.stake ?? s.stake ?? 0.35) || 0.35)
        : Math.max(0.35, Number(params.stake ?? s.stake ?? s.risk?.stake ?? 0.35) || 0.35);
      const maxStake = isRf
        ? Math.max(baseStake, Number(rfRisk.maxStake ?? 25) || 25)
        : Math.max(baseStake, Number(s.risk?.maxStake ?? params.maxStake ?? 25) || 25);
      const rfMgType = rfRisk.martingaleType || 'classic';
      const mgFactor = isRf
        ? (rfMgType === 'none' ? 1 : Number(rfRisk.martingaleFactor ?? 2.1))
        : Number(params.martingale ?? s.risk?.martingale ?? 1);
      const useInternalMg = false;
      const cooldownSec = isRf
        ? (window.RiseFallEngine
            ? (window.RiseFallEngine.cooldownEnabled ? Math.max(0, Number(window.RiseFallEngine.cooldownSeconds ?? 5)) : 0)
            : Math.max(0, Number(s.cooldown ?? 5)))
        : Math.max(0, Number(s.cooldown || 0));
      const windowSize = isRf
        ? Math.max(5, Number(window.RiseFallEngine?.globalWindow || s.digitWindow || 25))
        : Math.max(10, Number(s.digitWindow || 25));

      let currentEpoch = ticks.length ? ticks[0].epoch : 0;
      let sandbox = null;
      let sandboxError = null;

      if (hasJs && typeof window.buildUnifiedStrategySandbox === 'function') {
        try {
          const code = s.code || s.script?.code || '';
          sandbox = window.buildUnifiedStrategySandbox(code, {
            name: s.name,
            market: marketDef.id,
            silent: true,
            getNowMs: () => (currentEpoch ? currentEpoch * 1000 : Date.now())
          });
          if (typeof sandbox.onStart === 'function') {
            sandbox.onStart({
              market: marketDef.id,
              markets: [marketDef.id],
              tickInterval: windowSize,
              digitPercentages: new Array(10).fill(0),
              digitFrequencies: {},
              digitCounts: {},
              totalTicks: 0,
              ticks: [],
              lastDigits: [],
              balance: VIRTUAL_START_BANKROLL,
              strategy: s,
              config: { ...(s.config || {}), ...params, baseStake, stake: baseStake },
              parameters: params,
              orders: [],
              positions: [],
              session: { profit: 0, trades: 0, wins: 0, losses: 0 },
              isSimulated: true,
              isScanner: true
            });
          }
        } catch (err) {
          sandboxError = err.message || 'Erro de compilação na sandbox JS';
          sandbox = null;
        }
      }

      if (hasJs && sandboxError) {
        return {
          trades: [],
          ticksAnalyzed: ticks.length,
          droppedPendingCount: 0,
          error: sandboxError
        };
      }

      const rollingTicks = [];
      const trades = [];
      let pending = null;
      let signalQueue = null;
      let rfContCount = 0;
      let rfContOrder = null;
      let lastTradeEpoch = 0;
      let currentStake = baseStake;
      let lossStreak = 0;
      let virtualBalance = VIRTUAL_START_BANKROLL;
      let netProfit = 0;
      let ops = 0;
      let wins = 0;
      let losses = 0;

      for (let i = 0; i < ticks.length; i++) {
        if (i > 0 && i % 400 === 0) {
          if (sessionGuard && sessionGuard.isCancelled()) {
            if (sandbox && typeof sandbox.onStop === 'function') { try { sandbox.onStop({}); } catch (_) {} }
            return { trades: [], ticksAnalyzed: i, droppedPendingCount: pending ? 1 : 0, cancelled: true };
          }
          if (sessionGuard && sessionGuard.waitIfPaused) {
            const ok = await sessionGuard.waitIfPaused();
            if (!ok) {
              if (sandbox && typeof sandbox.onStop === 'function') { try { sandbox.onStop({}); } catch (_) {} }
              return { trades: [], ticksAnalyzed: i, droppedPendingCount: pending ? 1 : 0, cancelled: true };
            }
          }
          await yieldToUi();
        }

        const t = ticks[i];
        currentEpoch = t.epoch;
        const curPrice = Number(t.price);
        const prevTick = rollingTicks.length ? rollingTicks[rollingTicks.length - 1] : null;
        let move = 'flat';
        if (prevTick) {
          if (curPrice > prevTick.price) move = 'up';
          else if (curPrice < prevTick.price) move = 'down';
        }
        const normTick = {
          market: marketDef.id,
          symbol: marketDef.id,
          price: curPrice,
          quote: curPrice,
          epoch: Number(t.epoch),
          move,
          digit: t.digit !== undefined ? t.digit : getLastDigitLocal(curPrice, pipSize),
          pip_size: pipSize,
          tickId: t.tickId || `${marketDef.id}_${t.epoch}_${curPrice}_${i}`
        };

        rollingTicks.push(normTick);
        if (rollingTicks.length > 300) rollingTicks.shift();

        if (pending && normTick.tickId !== pending.entryTickId && normTick.epoch >= pending.entryEpoch) {
          pending.remaining--;
          if (pending.remaining <= 0) {
            const win = settleContractLocal(pending.contractType, pending.barrier, pending.entryTick, normTick, pipSize);
            const profit = +(win ? (pending.payout - pending.stake) : -pending.stake).toFixed(2);
            virtualBalance = +(virtualBalance + (win ? pending.payout : 0)).toFixed(2);
            netProfit = +(netProfit + profit).toFixed(2);
            ops++;
            if (win) {
              wins++;
              lossStreak = 0;
              currentStake = baseStake;
            } else {
              losses++;
              lossStreak++;
              if (isRf && rfMgType === 'custom' && rfRisk.martingaleCustom) {
                const seq = String(rfRisk.martingaleCustom).split(',').map(x => Number(x.trim())).filter(x => Number.isFinite(x) && x > 0);
                currentStake = +Math.min(maxStake, Math.max(0.35, seq[Math.min(seq.length - 1, lossStreak - 1)] || baseStake)).toFixed(2);
              } else if (!useInternalMg && mgFactor > 1) {
                currentStake = +Math.min(maxStake, Math.max(0.35, baseStake * Math.pow(mgFactor, lossStreak))).toFixed(2);
              } else {
                currentStake = baseStake;
              }
            }

            trades.push({
              win,
              stake: pending.stake,
              payout: pending.payout,
              profit,
              entryEpoch: pending.entryEpoch,
              exitEpoch: normTick.epoch,
              contractType: pending.contractType,
              barrier: pending.barrier,
              balanceAfter: virtualBalance
            });

            if (isRf && s.continueOnLoss?.enabled) {
              const maxCont = Math.max(1, Math.min(50, Number(s.continueOnLoss.maxTicks || 1)));
              if (!win && rfContCount < maxCont) {
                rfContCount++;
                const prevAction = pending.contractType === 'CALL' ? 'RISE' : 'FALL';
                const nextAction = s.continueOnLoss.direction === 'reverse'
                  ? (prevAction === 'RISE' ? 'FALL' : 'RISE')
                  : prevAction;
                rfContOrder = {
                  contract_type: nextAction === 'RISE' ? 'CALL' : 'PUT',
                  duration: pending.duration,
                  isContinuation: true
                };
              } else {
                rfContCount = 0;
                rfContOrder = null;
              }
            } else {
              rfContCount = 0;
              rfContOrder = null;
            }

            if (sandbox && typeof sandbox.onTrade === 'function') {
              try {
                sandbox.onTrade({
                  market: marketDef.id,
                  profit,
                  win,
                  payout: pending.payout,
                  stake: pending.stake,
                  contract: { type: pending.contractType, barrier: pending.barrier }
                }, {
                  market: marketDef.id,
                  balance: virtualBalance,
                  parameters: params,
                  session: { profit: netProfit, trades: ops, wins, losses }
                });
              } catch (_) {}
            }

            pending = null;
          }
        }

        if (pending) continue;

        let triggeredOrder = null;
        if (rfContOrder) {
          // Continuação opcional pós-perda no Rise & Fall ignora cooldown
          triggeredOrder = rfContOrder;
          rfContOrder = null;
          signalQueue = null;
        } else {
          if (cooldownSec > 0 && lastTradeEpoch && normTick.epoch - lastTradeEpoch < cooldownSec) continue;

          if (signalQueue) {
            const tickAdvanced = signalQueue.triggerTickId
              ? normTick.tickId !== signalQueue.triggerTickId
              : normTick.epoch !== signalQueue.triggerEpoch;
            if (tickAdvanced) {
              signalQueue.waited++;
              if (signalQueue.waited >= signalQueue.waitTicks) {
                triggeredOrder = signalQueue.order || {};
                signalQueue = null;
              }
            }
          } else if (isRf) {
            const rfHit = evalRiseFallStrategyLocal(s, rollingTicks, windowSize);
            if (rfHit) {
              const waitTicks = Math.max(0, Math.min(15, Math.round(Number(s.waitTicks ?? 0) || 0)));
              if (waitTicks > 0) {
                signalQueue = { triggerEpoch: normTick.epoch, triggerTickId: normTick.tickId, waitTicks, waited: 0, order: rfHit };
                continue;
              }
              triggeredOrder = rfHit;
            }
          } else if (hasJs && sandbox) {
            if (sandbox.isPaused && sandbox.isPaused()) continue;
            const subWin = rollingTicks.slice(-windowSize);
            const lDigits = subWin.map(x => x.digit);
            const cnt = counts10Local(lDigits);
            const tot = lDigits.length || 1;
            const pctArr = [];
            const freqObj = {};
            const cntObj = {};
            for (let d = 0; d <= 9; d++) {
              const p = Number(((cnt[d] / tot) * 100).toFixed(2));
              pctArr[d] = p;
              freqObj[d] = p;
              cntObj[d] = cnt[d];
            }
            try {
              sandbox.clearOrders();
              sandbox.onTick(normTick, {
                market: marketDef.id,
                markets: [marketDef.id],
                tickInterval: windowSize,
                digitPercentages: pctArr,
                digitFrequencies: freqObj,
                digitCounts: cntObj,
                totalTicks: subWin.length,
                ticks: subWin,
                lastDigits: lDigits,
                analysis: {
                  market: marketDef.id,
                  tickInterval: windowSize,
                  ticks: subWin,
                  digitFrequencies: freqObj,
                  digitPercentages: pctArr,
                  digitCounts: cntObj,
                  totalTicks: subWin.length,
                  lastDigits: lDigits
                },
                balance: virtualBalance,
                strategy: s,
                config: { ...(s.config || {}), ...params, baseStake, stake: currentStake },
                parameters: params,
                orders: [],
                positions: [],
                session: { profit: netProfit, trades: ops, wins, losses },
                isSimulated: true,
                isScanner: true
              });
              const orders = sandbox.getOrders();
              if (orders && orders.length) {
                triggeredOrder = { ...orders[0] };
              }
            } catch (_) {}
          } else if (isHyb && !s.entry && !s.logic && !s.hybrid?.script) {
            const hit = evalHybridDecisionModeLocal(s, rollingTicks, pipSize);
            if (hit) triggeredOrder = hit;
          } else if (rollingTicks.length >= 8) {
            let hit = false;
            if (s.hybrid?.script?.engine === 'free-v2' && Array.isArray(s.hybrid.script.strategies)) {
              const hits = s.hybrid.script.strategies.map(sub =>
                evalNodeIsolatedLocal(sub.logic || sub.entry, rollingTicks, pipSize, { ...s, contract: sub.contract || s.contract })
              );
              const mode = String(s.hybrid.script.entryMode || 'majority').toLowerCase();
              hit = mode === 'all' ? hits.every(Boolean) : (mode === 'any' ? hits.some(Boolean) : hits.filter(Boolean).length >= Math.ceil(hits.length / 2));
            } else {
              hit = evalNodeIsolatedLocal(s.logic || s.entry, rollingTicks, pipSize, s);
            }

            if (hit) {
              const waitTicks = Math.max(0, Number(s.logic?.waitTicks ?? s.entry?.waitTicks ?? s.waitTicks ?? 0));
              if (waitTicks > 0) {
                signalQueue = { triggerEpoch: normTick.epoch, triggerTickId: normTick.tickId, waitTicks, waited: 0, order: {} };
                continue;
              }
              triggeredOrder = {};
            }
          }
        }

        if (triggeredOrder) {
          const cType = String(triggeredOrder.contract_type || s.contract?.type || (isRf ? 'CALL' : 'DIGITOVER')).toUpperCase();
          const barrier = triggeredOrder.barrier !== undefined
            ? Number(triggeredOrder.barrier)
            : (['CALL', 'PUT', 'DIGITEVEN', 'DIGITODD'].includes(cType) ? undefined : Number(s.contract?.barrier ?? 1));
          const rfDefaultDur = isRf ? Math.max(1, Math.min(10, Number(s.contractDuration || rfRisk.duration || 1))) : (['CALL', 'PUT'].includes(cType) ? 5 : 1);
          const duration = Math.max(1, Number(triggeredOrder.duration || (isRf ? rfDefaultDur : (s.contract?.duration || rfDefaultDur))));

          let reqStake = triggeredOrder.amount !== undefined && Number.isFinite(Number(triggeredOrder.amount))
            ? Number(triggeredOrder.amount)
            : currentStake;
          reqStake = +Math.min(maxStake, Math.max(0.35, reqStake)).toFixed(2);
          if (virtualBalance < reqStake) {
            virtualBalance = VIRTUAL_START_BANKROLL;
          }

          const payoutRatio = resolvePayoutRatioLocal(s, marketDef.id, { type: cType, barrier, duration });
          const payout = +(reqStake * payoutRatio).toFixed(2);
          virtualBalance = +(virtualBalance - reqStake).toFixed(2);
          lastTradeEpoch = normTick.epoch;

          pending = {
            entryTick: normTick,
            entryEpoch: normTick.epoch,
            entryTickId: normTick.tickId,
            remaining: duration,
            duration,
            stake: reqStake,
            payout,
            contractType: cType,
            barrier
          };
        }
      }

      if (sandbox && typeof sandbox.onStop === 'function') {
        try {
          sandbox.onStop({
            market: marketDef.id,
            balance: virtualBalance,
            session: { profit: netProfit, trades: ops, wins, losses },
            isSimulated: true,
            isScanner: true
          });
        } catch (_) {}
      }

      const droppedPendingCount = pending ? 1 : 0;

      return {
        trades,
        ticksAnalyzed: ticks.length,
        droppedPendingCount,
        error: null
      };
    }
  };

  // =========================================================================
  // 6. StatisticsEngine — Cálculo rigoroso de métricas isoladas
  // =========================================================================
  const StatisticsEngine = {
    compute({ session_id, screen_id, strategy, marketDef, windowDef, simResult, sliceMeta }) {
      const trades = Array.isArray(simResult?.trades) ? simResult.trades : [];
      const totalOps = trades.length;
      let wins = 0;
      let losses = 0;
      let netProfit = 0;
      let curWinStreak = 0;
      let curLossStreak = 0;
      let maxWinStreak = 0;
      let maxLossStreak = 0;
      let equity = 0;
      let peakEquity = 0;
      let maxDrawdown = 0;
      let favorableDurationSec = 0;

      trades.forEach(tr => {
        const isWin = Boolean(tr.win);
        const pl = Number(tr.profit || 0);
        netProfit += pl;
        equity += pl;
        if (equity > peakEquity) peakEquity = equity;
        const dd = peakEquity - equity;
        if (dd > maxDrawdown) maxDrawdown = dd;

        if (isWin) {
          wins++;
          curWinStreak++;
          curLossStreak = 0;
          if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
          favorableDurationSec += Math.max(1, Number(tr.exitEpoch || 0) - Number(tr.entryEpoch || 0));
        } else {
          losses++;
          curLossStreak++;
          curWinStreak = 0;
          if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
        }
      });

      const winRate = totalOps > 0 ? +((wins / totalOps) * 100).toFixed(2) : 0;
      const lossRate = totalOps > 0 ? +((losses / totalOps) * 100).toFixed(2) : 0;
      const minutes = Math.max(1, windowDef.seconds / 60);
      const entriesPerMinute = +(totalOps / minutes).toFixed(2);
      const maxDrawdownUsd = +maxDrawdown.toFixed(2);
      const sampleCount = Number(simResult?.ticksAnalyzed ?? sliceMeta?.ticks?.length ?? 0);
      const insufficientData = Boolean(sliceMeta?.insufficientData || simResult?.error);
      const lowSample = totalOps < MIN_OPS_RANKING;

      const isRf = StrategyRegistry.isRiseFall(strategy);
      const rfDuration = Number(strategy.contractDuration || window.RiseFallEngine?.risk?.duration || 1);

      return {
        session_id: session_id || null,
        screen_id: screen_id || null,
        strategy_id: strategy.id,
        strategyName: strategy.name || strategy.id,
        isAi: StrategyRegistry.isAi(strategy),
        isHybrid: StrategyRegistry.isHybrid(strategy),
        isRiseFall: isRf,
        contractType: isRf ? 'CALL / PUT' : (strategy.contract?.type || 'DIGITOVER'),
        barrier: strategy.contract?.barrier,
        contractDuration: isRf ? rfDuration : Number(strategy.contract?.duration || 1),
        market_id: marketDef.id,
        marketShort: marketDef.short,
        marketName: marketDef.name,
        time_window_id: windowDef.id,
        windowLabel: windowDef.label,
        windowSeconds: windowDef.seconds,
        totalOps,
        wins,
        losses,
        winRate,
        lossRate,
        netProfit: +netProfit.toFixed(2),
        maxWinStreak,
        maxLossStreak,
        entriesPerMinute,
        maxDrawdown: maxDrawdownUsd,
        favorableDurationSec,
        sampleCount,
        droppedPendingCount: Number(simResult?.droppedPendingCount || 0),
        insufficientData,
        lowSample,
        error: simResult?.error || null,
        limitationReason: simResult?.error || sliceMeta?.reason || ''
      };
    }
  };

  // =========================================================================
  // 7. RankingEngine — 3 Rankings independentes com proteção anti-ruído
  // =========================================================================
  function wilsonLowerBound(wins, total) {
    if (!total || total <= 0) return 0;
    const z = 1.645;
    const p = wins / total;
    const denom = 1 + (z * z) / total;
    const centre = p + (z * z) / (2 * total);
    const margin = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
    return Math.max(0, (centre - margin) / denom);
  }

  const RankingEngine = {
    computeRankings(statsList) {
      const withOps = (statsList || []).filter(s => s && s.totalOps > 0 && !s.error);
      if (!withOps.length) {
        return {
          mostAccurate: [],
          mostConsistent: [],
          mostProfitable: []
        };
      }

      const scoredAccurate = withOps.map(st => {
        const lb = wilsonLowerBound(st.wins, st.totalOps) * 100;
        const samplePenalty = st.totalOps >= MIN_OPS_RANKING ? 1 : (0.45 + 0.1 * st.totalOps);
        const precisionScore = +(lb * samplePenalty).toFixed(2);
        return { ...st, precisionScore };
      }).sort((a, b) => {
        const qA = a.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        const qB = b.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        if (qA !== qB) return qB - qA;
        if (b.precisionScore !== a.precisionScore) return b.precisionScore - a.precisionScore;
        if (b.winRate !== a.winRate) return b.winRate - a.winRate;
        return b.totalOps - a.totalOps;
      });

      const scoredConsistent = withOps.map(st => {
        const qualified = st.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        const ddPenalty = st.maxDrawdown * 4.5;
        const streakPenalty = st.maxLossStreak * 5.0;
        const wrTerm = st.winRate * 0.75;
        const plTerm = Math.max(-25, Math.min(25, st.netProfit * 2.5));
        const volTerm = Math.min(12, Math.log2(st.totalOps + 1) * 2.5);
        const consistencyScore = +((wrTerm + plTerm + volTerm - ddPenalty - streakPenalty) * (qualified ? 1 : 0.4)).toFixed(2);
        return { ...st, consistencyScore };
      }).sort((a, b) => {
        const qA = a.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        const qB = b.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        if (qA !== qB) return qB - qA;
        if (b.consistencyScore !== a.consistencyScore) return b.consistencyScore - a.consistencyScore;
        if (a.maxDrawdown !== b.maxDrawdown) return a.maxDrawdown - b.maxDrawdown;
        return a.maxLossStreak - b.maxLossStreak;
      });

      const scoredProfitable = withOps.map(st => {
        const qualified = st.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        const riskAdjusted = +(st.netProfit - st.maxDrawdown * 0.3).toFixed(2);
        const profitScore = +(qualified ? riskAdjusted : (riskAdjusted > 0 ? riskAdjusted * 0.35 : riskAdjusted)).toFixed(2);
        return { ...st, profitScore };
      }).sort((a, b) => {
        const qA = a.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        const qB = b.totalOps >= MIN_OPS_RANKING ? 1 : 0;
        if (qA !== qB) return qB - qA;
        if (b.profitScore !== a.profitScore) return b.profitScore - a.profitScore;
        if (b.netProfit !== a.netProfit) return b.netProfit - a.netProfit;
        return b.winRate - a.winRate;
      });

      return {
        mostAccurate: scoredAccurate.slice(0, 15),
        mostConsistent: scoredConsistent.slice(0, 15),
        mostProfitable: scoredProfitable.slice(0, 15)
      };
    }
  };

  // =========================================================================
  // 8. RecommendationEngine — Recomendações honestas sem promessas irreais
  // =========================================================================
  const RecommendationEngine = {
    generate(statsList) {
      const valid = (statsList || []).filter(s => s && s.totalOps > 0 && !s.error);
      if (!valid.length) return [];

      const byStrategy = new Map();
      valid.forEach(st => {
        const qBonus = st.totalOps >= MIN_OPS_RANKING ? 1000 : 0;
        const composite = qBonus + wilsonLowerBound(st.wins, st.totalOps) * 65 + Math.max(-20, Math.min(35, st.netProfit * 3)) - st.maxDrawdown * 3 - st.maxLossStreak * 3.5;
        const cur = byStrategy.get(st.strategy_id);
        if (!cur || composite > cur._composite) {
          byStrategy.set(st.strategy_id, { ...st, _composite: composite });
        }
      });

      return Array.from(byStrategy.values())
        .sort((a, b) => b._composite - a._composite)
        .map(best => {
          let confidence = 'Baixa';
          if (best.totalOps >= 12 && !best.insufficientData && best.winRate >= 58 && best.netProfit > 0 && best.maxLossStreak <= 3) {
            confidence = 'Alta';
          } else if (best.totalOps >= MIN_OPS_RANKING && best.winRate >= 50 && best.maxDrawdown <= 5) {
            confidence = 'Média';
          }

          const rawLimit = Math.round(Math.max(4, Math.min(25, best.entriesPerMinute * 8)));
          const suggestedEntryLimit = best.maxLossStreak >= 4 ? Math.max(3, Math.floor(rawLimit * 0.6)) : rawLimit;
          const suggestedDuration = `${best.windowLabel} (janela analisada) · ${best.contractDuration || 1} tick(s)/op`;

          return {
            strategyId: best.strategy_id,
            strategyName: best.strategyName,
            isAi: best.isAi,
            isHybrid: best.isHybrid,
            isRiseFall: Boolean(best.isRiseFall),
            contractType: best.contractType,
            bestMarket: best.market_id,
            bestMarketShort: best.marketShort,
            bestPeriod: best.time_window_id,
            bestPeriodLabel: best.windowLabel,
            winRate: best.winRate,
            lossRate: best.lossRate,
            totalOps: best.totalOps,
            wins: best.wins,
            losses: best.losses,
            netProfit: best.netProfit,
            maxWinStreak: best.maxWinStreak,
            maxLossStreak: best.maxLossStreak,
            maxDrawdown: best.maxDrawdown,
            entriesPerMinute: best.entriesPerMinute,
            favorableDurationSec: best.favorableDurationSec,
            sampleCount: best.sampleCount,
            insufficientData: best.insufficientData,
            lowSample: best.lowSample,
            suggestedEntryLimit,
            suggestedDuration,
            confidence,
            disclaimer: 'Estatística observada em histórico real Deriv. Não constitui garantia de retorno futuro.'
          };
        });
    }
  };

  // =========================================================================
  // 9. HistoryManager — Persistência independente em SQLite + cache local isolado
  // =========================================================================
  const HistoryManager = {
    _localKey() {
      const userId = window.AuthSystem?.subjectType === 'admin'
        ? 'admin'
        : (window.AuthSystem?.user?.id || 'guest');
      return `deriv_scanner_history_${userId}`;
    },

    _authHeaders() {
      const hdrs = { 'Content-Type': 'application/json' };
      if (window.AuthSystem && typeof window.AuthSystem.getSessionHeaders === 'function') {
        Object.assign(hdrs, window.AuthSystem.getSessionHeaders());
      }
      return hdrs;
    },

    _readLocal() {
      try {
        const raw = JSON.parse(localStorage.getItem(this._localKey()) || '[]');
        return Array.isArray(raw) ? raw : [];
      } catch (_) {
        return [];
      }
    },

    _writeLocal(items) {
      try {
        localStorage.setItem(this._localKey(), JSON.stringify((items || []).slice(0, 30)));
      } catch (_) {}
    },

    async saveSession(session) {
      if (!session) return null;
      const topRec = session.recommendations?.[0] || null;
      const record = {
        session_id: session.session_id,
        screen_id: session.screen_id,
        status: session.status,
        strategiesCount: session.eligibleStrategies.length,
        marketsCount: session.markets.length,
        bestStrategyName: topRec?.strategyName || null,
        bestMarket: topRec?.bestMarketShort || null,
        bestPeriod: topRec?.bestPeriod || null,
        createdAt: session.finishedAt || new Date().toISOString(),
        errors: session.errors.slice(0, 30),
        payload: {
          screenLabel: session.screenLabel,
          periods: session.windows.map(w => w.id),
          liveTicksAdded: Number(session.liveTicksAdded || 0),
          rankings: {
            mostAccurate: (session.rankings?.mostAccurate || []).slice(0, 10),
            mostConsistent: (session.rankings?.mostConsistent || []).slice(0, 10),
            mostProfitable: (session.rankings?.mostProfitable || []).slice(0, 10)
          },
          recommendations: (session.recommendations || []).slice(0, 20),
          statsSummary: (session.stats || []).slice(0, 150),
          skippedStrategies: session.skippedStrategies || []
        }
      };

      const curLocal = this._readLocal().filter(x => x.session_id !== record.session_id);
      curLocal.unshift(record);
      this._writeLocal(curLocal);

      if (window.AuthSystem?.authenticated) {
        try {
          await fetch('/api/scanner/history', {
            method: 'POST',
            credentials: 'same-origin',
            headers: this._authHeaders(),
            body: JSON.stringify(record)
          });
        } catch (_) {}
      }
      return record;
    },

    async listSessions(screenId = null) {
      if (window.AuthSystem?.authenticated) {
        try {
          const url = screenId ? `/api/scanner/history?screenId=${encodeURIComponent(screenId)}` : '/api/scanner/history';
          const res = await fetch(url, {
            method: 'GET',
            credentials: 'same-origin',
            headers: this._authHeaders()
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.items)) return data.items;
          }
        } catch (_) {}
      }
      const local = this._readLocal();
      return screenId ? local.filter(x => x.screen_id === screenId) : local;
    },

    async deleteSession(sessionId) {
      const next = this._readLocal().filter(x => x.session_id !== sessionId);
      this._writeLocal(next);
      if (window.AuthSystem?.authenticated) {
        try {
          await fetch(`/api/scanner/history/${encodeURIComponent(sessionId)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: this._authHeaders()
          });
        } catch (_) {}
      }
    },

    async clearHistory(screenId = null) {
      const local = this._readLocal();
      this._writeLocal(screenId ? local.filter(x => x.screen_id !== screenId) : []);
      if (window.AuthSystem?.authenticated) {
        try {
          const url = screenId ? `/api/scanner/history?screenId=${encodeURIComponent(screenId)}` : '/api/scanner/history';
          await fetch(url, {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: this._authHeaders()
          });
        } catch (_) {}
      }
    }
  };

  // =========================================================================
  // 10. LiveStreamCoordinator — Continuação WebSocket ao vivo sem duplicados
  // =========================================================================
  class LiveStreamCoordinator {
    constructor(session, opts = {}) {
      this.session = session;
      this.wsFactory = typeof opts.wsFactory === 'function' ? opts.wsFactory : null;
      this.ws = null;
      this.active = false;
      this.dirtyMarkets = new Set();
      this.timer = null;
      this.recomputing = false;
      this.reqSeq = 30000;
    }

    _getWsUrl() {
      return window.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
    }

    _createSocket(url) {
      if (this.wsFactory) return this.wsFactory(url);
      return new window.WebSocket(url);
    }

    start() {
      if (this.active || this.session.isCancelled() || this.session.isPaused()) return false;
      if (!this.session.eligibleStrategies.length) return false;
      this.active = true;
      this.session.liveStreamActive = true;

      try {
        this.ws = this._createSocket(this._getWsUrl());
      } catch (err) {
        this.active = false;
        this.session.liveStreamActive = false;
        return false;
      }

      const wsRef = this.ws;
      wsRef.onopen = () => {
        if (!this.active || this.session.isCancelled() || wsRef !== this.ws) {
          this.stop();
          return;
        }
        this.session.markets.forEach(mkt => {
          try {
            if (wsRef.readyState === 1) {
              wsRef.send(JSON.stringify({ ticks: mkt.id, subscribe: 1, req_id: ++this.reqSeq }));
            }
          } catch (_) {}
        });
      };

      wsRef.onmessage = ev => {
        if (!this.active || this.session.isCancelled() || wsRef !== this.ws) return;
        let d;
        try {
          d = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (d && d.msg_type === 'tick' && d.tick) {
          this.ingestTick(d.tick);
        }
      };

      wsRef.onerror = () => {};
      wsRef.onclose = () => {
        if (wsRef === this.ws) {
          this.active = false;
          this.session.liveStreamActive = false;
        }
      };

      if (this.timer) clearInterval(this.timer);
      this.timer = setInterval(() => {
        this.flushDirtyRecompute();
      }, LIVE_RECOMPUTE_INTERVAL_MS);

      this.session._emitProgress();
      return true;
    }

    ingestTick(rawTick) {
      if (!rawTick || !rawTick.symbol) return false;
      const symbol = String(rawTick.symbol);
      const quote = Number(rawTick.quote ?? rawTick.price);
      const epoch = Number(rawTick.epoch);
      if (!Number.isFinite(quote) || !Number.isFinite(epoch)) return false;

      const hist = this.session.marketHistories.get(symbol);
      const mktDef = MarketManager.getMarket(symbol);
      const pipSize = Number(rawTick.pip_size ?? hist?.pipSize ?? mktDef.pip ?? 2);
      const dedupKey = `${epoch}_${quote}`;

      let targetHist = hist;
      if (!targetHist) {
        targetHist = {
          marketId: symbol,
          short: mktDef.short,
          pipSize,
          ticks: [],
          seenKeys: new Set(),
          anchorEpoch: epoch,
          insufficientData: true
        };
        this.session.marketHistories.set(symbol, targetHist);
      }
      if (!(targetHist.seenKeys instanceof Set)) {
        targetHist.seenKeys = new Set(targetHist.ticks.map(t => t.dedupKey || `${t.epoch}_${t.price}`));
      }

      if (targetHist.seenKeys.has(dedupKey)) {
        return false; // Deduplicação estrita sem repetir ticks
      }

      targetHist.seenKeys.add(dedupKey);
      targetHist.pipSize = pipSize;
      targetHist.ticks.push({
        market: symbol,
        symbol,
        price: quote,
        quote,
        epoch,
        digit: getLastDigitLocal(quote, pipSize),
        pip_size: pipSize,
        tickId: `${symbol}_${dedupKey}`,
        dedupKey
      });
      if (targetHist.ticks.length > 1 && targetHist.ticks[targetHist.ticks.length - 2].epoch > epoch) {
        targetHist.ticks.sort((a, b) => a.epoch - b.epoch);
      }
      targetHist.anchorEpoch = targetHist.ticks[targetHist.ticks.length - 1].epoch;

      // Limpeza deslizante acima de 30m + margem
      const minKeepEpoch = targetHist.anchorEpoch - MAX_LIVE_WINDOW_SEC;
      while (targetHist.ticks.length > 0 && targetHist.ticks[0].epoch < minKeepEpoch) {
        const dropped = targetHist.ticks.shift();
        if (dropped?.dedupKey) targetHist.seenKeys.delete(dropped.dedupKey);
      }

      this.session.liveTicksAdded = Number(this.session.liveTicksAdded || 0) + 1;
      this.session.lastLiveTickEpoch = epoch;
      this.dirtyMarkets.add(symbol);
      return true;
    }

    async flushDirtyRecompute() {
      if (!this.active || this.recomputing || !this.dirtyMarkets.size) return;
      if (this.session.isCancelled() || this.session.isPaused()) return;

      this.recomputing = true;
      const dirtyList = Array.from(this.dirtyMarkets);
      this.dirtyMarkets.clear();

      try {
        const updatedMap = new Map();
        const guard = {
          isCancelled: () => this.session.isCancelled() || !this.active,
          waitIfPaused: () => Promise.resolve(!this.session.isCancelled() && this.active)
        };

        for (const mktId of dirtyList) {
          if (this.session.isCancelled() || !this.active) break;
          const mkt = MarketManager.getMarket(mktId);
          const histData = this.session.marketHistories.get(mktId);
          if (!histData) continue;

          for (const strat of this.session.eligibleStrategies) {
            for (const winDef of this.session.windows) {
              if (this.session.isCancelled() || !this.active) break;
              const sliceMeta = TimeWindowManager.sliceTicksForWindow(histData.ticks, winDef, histData.anchorEpoch);
              let simResult;
              if (!sliceMeta.ticks.length) {
                simResult = { trades: [], ticksAnalyzed: 0, droppedPendingCount: 0, error: sliceMeta.reason || 'Sem ticks na janela' };
              } else {
                simResult = await SimulationEngine.simulateCombination({
                  strategy: strat,
                  marketDef: mkt,
                  windowDef: winDef,
                  ticks: sliceMeta.ticks,
                  pipSize: histData.pipSize || mkt.pip,
                  sessionGuard: guard
                });
              }
              if (simResult?.cancelled || this.session.isCancelled()) break;

              const stat = StatisticsEngine.compute({
                session_id: this.session.session_id,
                screen_id: this.session.screen_id,
                strategy: strat,
                marketDef: mkt,
                windowDef: winDef,
                simResult,
                sliceMeta
              });
              updatedMap.set(`${strat.id}::${mktId}::${winDef.id}`, stat);
            }
          }
        }

        if (updatedMap.size > 0 && !this.session.isCancelled()) {
          const nextStats = this.session.stats.map(st => {
            const key = `${st.strategy_id}::${st.market_id}::${st.time_window_id}`;
            return updatedMap.get(key) || st;
          });
          this.session.stats = nextStats;
          this.session.rankings = RankingEngine.computeRankings(nextStats);
          this.session.recommendations = RecommendationEngine.generate(nextStats);
          this.session.progress.message = `Ao vivo (${this.session.liveTicksAdded} ticks reais sem duplicados) · Janelas atualizadas.`;
          this.session._emitProgress();
        }
      } finally {
        this.recomputing = false;
      }
    }

    stop() {
      this.active = false;
      this.session.liveStreamActive = false;
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (this.ws) {
        try {
          if (this.ws.readyState === 1) {
            this.ws.send(JSON.stringify({ forget_all: 'ticks', req_id: ++this.reqSeq }));
          }
        } catch (_) {}
        try {
          this.ws.onopen = null;
          this.ws.onmessage = null;
          this.ws.onerror = null;
          this.ws.onclose = null;
          this.ws.close();
        } catch (_) {}
        this.ws = null;
      }
      this.dirtyMarkets.clear();
    }
  }

  // =========================================================================
  // 11. ScannerSession — Ciclo de execução isolado com pausa/cancelamento seguro
  // =========================================================================
  class ScannerSession {
    constructor({ screenId, epochToken, overrideStrategies = null, wsFactory = null, onProgress = null }) {
      this.session_id = `scan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      this.screen_id = screenId;
      this.screenLabel = SCREEN_LABELS[screenId] || screenId;
      this.epochToken = epochToken;
      this.status = 'idle'; // idle | running | paused | completed | cancelled | error
      this.createdAt = new Date().toISOString();
      this.finishedAt = null;
      this.onProgress = typeof onProgress === 'function' ? onProgress : null;
      this.wsFactory = wsFactory;

      const catalog = StrategyRegistry.getCatalogForScreen(screenId, overrideStrategies);
      this.eligibleStrategies = catalog.eligible;
      this.skippedStrategies = catalog.skipped;
      this.totalInScreen = catalog.totalInScreen;

      this.markets = MarketManager.getMarkets();
      this.windows = TimeWindowManager.getWindows();
      this.dataProvider = new DataProvider({ wsFactory });
      this.liveCoordinator = null;

      this.marketHistories = new Map();
      this.stats = [];
      this.rankings = { mostAccurate: [], mostConsistent: [], mostProfitable: [] };
      this.recommendations = [];
      this.errors = [];
      this.liveStreamActive = false;
      this.liveTicksAdded = 0;
      this.lastLiveTickEpoch = 0;
      this.userPausedLive = false;

      this.progress = {
        phase: 'idle',
        message: 'Pronto para iniciar análise.',
        pct: 0,
        marketsDone: 0,
        marketsTotal: this.markets.length,
        combosDone: 0,
        combosTotal: this.eligibleStrategies.length * this.markets.length * this.windows.length
      };

      this._paused = false;
      this._cancelled = false;
      this._pauseWaiters = [];
    }

    isCancelled() {
      return this._cancelled;
    }

    isPaused() {
      return this._paused;
    }

    pause() {
      if (this.status === 'completed' && this.liveCoordinator && this.liveStreamActive) {
        this.userPausedLive = true;
        this.liveCoordinator.stop();
        this.progress.message = 'Stream ao vivo pausado pelo utilizador.';
        this._emitProgress();
        return true;
      }
      if (this.status !== 'running') return false;
      this._paused = true;
      this.status = 'paused';
      this.progress.message = 'Análise pausada pelo utilizador.';
      this._emitProgress();
      return true;
    }

    resume() {
      if (this.status === 'completed' && this.liveCoordinator && !this.liveStreamActive) {
        this.userPausedLive = false;
        this.liveCoordinator.start();
        this.progress.message = 'Stream ao vivo retomado.';
        this._emitProgress();
        return true;
      }
      if (this.status !== 'paused') return false;
      this._paused = false;
      this.status = 'running';
      this.progress.message = 'Retomando análise...';
      this._pauseWaiters.splice(0).forEach(fn => fn(true));
      this._emitProgress();
      return true;
    }

    stopLiveOnly() {
      if (this.liveCoordinator) {
        this.liveCoordinator.stop();
      }
    }

    startLiveIfEligible() {
      if (this.status !== 'completed' || this._cancelled || this.userPausedLive) return false;
      if (!this.liveCoordinator) {
        this.liveCoordinator = new LiveStreamCoordinator(this, { wsFactory: this.wsFactory });
      }
      return this.liveCoordinator.start();
    }

    cancel() {
      if (this._cancelled) return;
      this._cancelled = true;
      this._paused = false;
      this.status = 'cancelled';
      if (this.liveCoordinator) this.liveCoordinator.stop();
      this.dataProvider.closeAll();
      this._pauseWaiters.splice(0).forEach(fn => fn(false));
      this._emitProgress();
    }

    waitIfPaused() {
      if (this._cancelled) return Promise.resolve(false);
      if (!this._paused) return Promise.resolve(true);
      return new Promise(resolve => {
        this._pauseWaiters.push(resolve);
      });
    }

    _emitProgress() {
      if (this.onProgress && !this._cancelled) {
        try { this.onProgress(this); } catch (_) {}
      }
    }

    async run() {
      if (!COMPATIBLE_SCREENS.has(this.screen_id)) {
        this.status = 'error';
        this.errors.push(`Tela "${this.screen_id}" não suporta scanner de estratégias.`);
        this._emitProgress();
        return this;
      }

      if (!this.eligibleStrategies.length) {
        this.status = 'error';
        this.progress.message = 'Nenhum robô elegível encontrado nesta tela.';
        this.errors.push(
          this.skippedStrategies.length
            ? `Os robôs desta tela foram ignorados: ${this.skippedStrategies.map(s => `${s.name} (${s.reason})`).join('; ')}`
            : `Crie ou desbloqueie pelo menos 1 estratégia compatível com ${this.screenLabel}.`
        );
        this._emitProgress();
        return this;
      }

      this.status = 'running';
      this.progress = {
        ...this.progress,
        phase: 'fetching',
        pct: 3,
        message: `A obter ticks históricos reais da Deriv (${this.markets.length} volatilidades)...`
      };
      this._emitProgress();

      const guard = {
        isCancelled: () => this.isCancelled(),
        waitIfPaused: () => this.waitIfPaused()
      };

      const histories = await this.dataProvider.fetchAllMarketsHistory30m(
        this.markets,
        guard,
        (mkt, data, doneCount, totalCount) => {
          if (this.isCancelled()) return;
          this.marketHistories.set(mkt.id, data);
          if (data.error) {
            this.errors.push(`${mkt.short}: ${data.error}`);
          } else if (data.partialReason) {
            this.errors.push(data.partialReason);
          }
          const fetchPct = Math.round((doneCount / Math.max(1, totalCount)) * 35);
          this.progress.marketsDone = doneCount;
          this.progress.pct = Math.min(35, Math.max(4, fetchPct));
          this.progress.message = `Histórico Deriv: ${doneCount}/${totalCount} mercados carregados (${mkt.short}: ${data.ticks.length} ticks)...`;
          this._emitProgress();
        }
      );

      if (this.isCancelled()) return this;

      this.marketHistories = histories;
      this.progress.phase = 'simulating';
      this.progress.message = `A simular ${this.eligibleStrategies.length} robô(s) × ${this.markets.length} mercados × ${this.windows.length} períodos...`;
      this._emitProgress();

      const allStats = [];
      let doneCombos = 0;
      const totalCombos = Math.max(1, this.eligibleStrategies.length * this.markets.length * this.windows.length);

      for (const strat of this.eligibleStrategies) {
        for (const mkt of this.markets) {
          const histData = this.marketHistories.get(mkt.id) || { ticks: [], pipSize: mkt.pip, anchorEpoch: null, error: 'Sem histórico' };

          for (const winDef of this.windows) {
            if (this.isCancelled()) return this;
            const okPause = await this.waitIfPaused();
            if (!okPause || this.isCancelled()) return this;

            const sliceMeta = TimeWindowManager.sliceTicksForWindow(histData.ticks, winDef, histData.anchorEpoch);
            let simResult;
            if (histData.error && !histData.ticks.length) {
              simResult = { trades: [], ticksAnalyzed: 0, droppedPendingCount: 0, error: histData.error };
            } else if (!sliceMeta.ticks.length) {
              simResult = { trades: [], ticksAnalyzed: 0, droppedPendingCount: 0, error: sliceMeta.reason || 'Sem ticks na janela' };
            } else {
              simResult = await SimulationEngine.simulateCombination({
                strategy: strat,
                marketDef: mkt,
                windowDef: winDef,
                ticks: sliceMeta.ticks,
                pipSize: histData.pipSize || mkt.pip,
                sessionGuard: guard
              });
            }

            if (simResult?.cancelled || this.isCancelled()) return this;

            const stat = StatisticsEngine.compute({
              session_id: this.session_id,
              screen_id: this.screen_id,
              strategy: strat,
              marketDef: mkt,
              windowDef: winDef,
              simResult,
              sliceMeta
            });
            allStats.push(stat);

            doneCombos++;
            this.progress.combosDone = doneCombos;
            this.progress.pct = Math.min(98, 35 + Math.round((doneCombos / totalCombos) * 63));
            if (doneCombos % 10 === 0 || doneCombos === totalCombos) {
              this.progress.message = `Simulação: ${doneCombos}/${totalCombos} (${strat.name} · ${mkt.short} · ${winDef.id})`;
              this._emitProgress();
              await yieldToUi();
            }
          }
        }
      }

      if (this.isCancelled()) return this;

      this.stats = allStats;
      this.rankings = RankingEngine.computeRankings(allStats);
      this.recommendations = RecommendationEngine.generate(allStats);
      this.status = 'completed';
      this.finishedAt = new Date().toISOString();
      this.progress.phase = 'completed';
      this.progress.pct = 100;
      this.progress.message = `Análise concluída (${allStats.length} combinações avaliadas com dados reais Deriv).`;
      this._emitProgress();
      return this;
    }
  }

  // =========================================================================
  // 12. ScannerManager — Orquestração global e prevenção de concorrência/duplicados
  // =========================================================================
  const ScannerManager = {
    currentScreenId: 'dashboard',
    sessionsByScreen: new Map(),
    epochCounter: 0,
    listeners: new Set(),

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    },

    _notify(session) {
      this.listeners.forEach(fn => {
        try { fn(session); } catch (_) {}
      });
    },

    getActiveSession(screenId = this.currentScreenId) {
      return this.sessionsByScreen.get(screenId) || null;
    },

    createPreparedSession(screenId, opts = {}) {
      const prev = this.sessionsByScreen.get(screenId);
      if (prev) {
        if (prev.status === 'running' || prev.status === 'paused') {
          prev.cancel();
        } else {
          prev.stopLiveOnly();
        }
      }
      const nextEpoch = ++this.epochCounter;
      const session = new ScannerSession({
        screenId,
        epochToken: nextEpoch,
        overrideStrategies: opts.overrideStrategies || null,
        wsFactory: opts.wsFactory || null,
        onProgress: sess => {
          const cur = this.sessionsByScreen.get(screenId);
          if (cur && cur.session_id === sess.session_id && cur.epochToken === nextEpoch) {
            this._notify(sess);
          }
        }
      });
      this.sessionsByScreen.set(screenId, session);
      this._notify(session);
      return session;
    },

    async start(screenId = this.currentScreenId, opts = {}) {
      // Garantir que nenhuma outra tela deixa WebSocket ao vivo aberto
      this.stopAllLiveStreams();
      const session = this.createPreparedSession(screenId, opts);
      await session.run();
      const cur = this.sessionsByScreen.get(screenId);
      if (cur && cur.session_id === session.session_id && cur.epochToken === session.epochToken && session.status === 'completed') {
        await HistoryManager.saveSession(session);
        if (!opts.skipLive && UIController.isOpen) {
          session.startLiveIfEligible();
        }
        this._notify(session);
      }
      return session;
    },

    pause(screenId = this.currentScreenId) {
      const s = this.getActiveSession(screenId);
      return s ? s.pause() : false;
    },

    resume(screenId = this.currentScreenId) {
      const s = this.getActiveSession(screenId);
      return s ? s.resume() : false;
    },

    async restart(screenId = this.currentScreenId, opts = {}) {
      return this.start(screenId, opts);
    },

    stopAllLiveStreams() {
      this.sessionsByScreen.forEach(sess => {
        try { sess.stopLiveOnly(); } catch (_) {}
      });
    },

    cancelAll() {
      this.sessionsByScreen.forEach(sess => {
        try { sess.cancel(); } catch (_) {}
      });
    }
  };

  // =========================================================================
  // 13. UIController — Ecrã Completo Independente (#screen-scanner)
  // =========================================================================
  const UIController = {
    isOpen: false,
    activeTab: 'rankings', // rankings | individual | analysis | history
    screenId: 'dashboard',
    selectedHistoryItem: null,
    cachedHistory: [],
    filterStrategy: 'ALL',
    filterMarket: 'ALL',
    filterWindow: 'ALL',
    pendingConfirmRec: null,
    _unsub: null,
    _renderQueued: false,

    init() {
      if (!this._unsub) {
        this._unsub = ScannerManager.subscribe(sess => {
          if (this.isOpen && sess && sess.screen_id === this.screenId) {
            this.scheduleRender();
          }
        });
      }
      this.ensureDom();
    },

    ensureDom() {
      const container = document.getElementById('scannerScreenContainer');
      if (!container) return;
      if (document.getElementById('scannerTitleHeading')) return;

      container.innerHTML = `
        <div class="scanner-page-shell" role="region" aria-labelledby="scannerTitleHeading">
          <div class="scanner-header">
            <div class="scanner-header-left">
              <div class="scanner-badge-row">
                <span class="scanner-ai-pill">🔍 DERIV AI SCANNER</span>
                <span class="scanner-screen-pill" id="scannerOriginBadge">DASHBOARD</span>
                <span class="scanner-status-pill" id="scannerStatusBadge">PRONTO</span>
                <span class="scanner-live-pill" id="scannerLiveBadge" style="display:none">● AO VIVO (SEM DUPLICADOS)</span>
              </div>
              <h2 id="scannerTitleHeading">Scanner Inteligente de Estratégias</h2>
              <div class="scanner-sub" id="scannerSubtitle">Avaliação isolada em 10 volatilidades × 5 janelas com ticks reais da Deriv.</div>
              <div class="scanner-origin-bar" id="scannerOriginSwitcher">
                ${Array.from(COMPATIBLE_SCREENS).map(sid => `
                  <button type="button" class="scanner-origin-chip ${sid === this.screenId ? 'active' : ''}" data-scn-origin="${sid}" onclick="window.DerivScanner.selectOrigin('${sid}')">${esc(SCREEN_LABELS[sid] || sid)}</button>
                `).join('')}
              </div>
            </div>
            <div class="scanner-controls">
              <button type="button" class="btn small primary" id="scnStartBtn" onclick="window.DerivScanner.uiStart()">▶ INICIAR</button>
              <button type="button" class="btn small" id="scnPauseBtn" onclick="window.DerivScanner.uiPause()" style="display:none">⏸ PAUSAR</button>
              <button type="button" class="btn small primary" id="scnResumeBtn" onclick="window.DerivScanner.uiResume()" style="display:none">▶ CONTINUAR</button>
              <button type="button" class="btn small" id="scnRestartBtn" onclick="window.DerivScanner.uiRestart()">↺ REINICIAR</button>
              <button type="button" class="btn small" id="scnHistoryBtn" onclick="window.DerivScanner.switchTab('history')">📜 HISTÓRICO</button>
              <button type="button" class="btn small" id="scnBackOriginBtn" onclick="window.DerivScanner.close()">← Voltar</button>
            </div>
          </div>

          <div class="scanner-progress-wrap">
            <div class="scanner-progress-meta">
              <span id="scannerProgressText">Aguardando início da análise.</span>
              <b id="scannerProgressPct">0%</b>
            </div>
            <div class="scanner-progress-track"><div class="scanner-progress-bar" id="scannerProgressBar" style="width:0%"></div></div>
          </div>

          <div class="scanner-kpi-strip" id="scannerKpiStrip"></div>

          <div class="scanner-tabs">
            <button type="button" class="scanner-tab-btn active" data-scn-tab="rankings" onclick="window.DerivScanner.switchTab('rankings')">🏆 Rankings &amp; Recomendações</button>
            <button type="button" class="scanner-tab-btn" data-scn-tab="individual" onclick="window.DerivScanner.switchTab('individual')">📊 Resultados Individuais</button>
            <button type="button" class="scanner-tab-btn" data-scn-tab="analysis" onclick="window.DerivScanner.switchTab('analysis')">🔬 Análise &amp; Limitações</button>
            <button type="button" class="scanner-tab-btn" data-scn-tab="history" onclick="window.DerivScanner.switchTab('history')">📜 Histórico Independente</button>
          </div>

          <div id="scannerConfirmBanner" class="scanner-confirm-banner" style="display:none"></div>
          <div class="scanner-body" id="scannerBody"></div>
        </div>
      `;
    },

    open(screenId) {
      this.init();
      const targetScreen = COMPATIBLE_SCREENS.has(screenId)
        ? screenId
        : (COMPATIBLE_SCREENS.has(this.screenId) ? this.screenId : this._detectOriginFallback());

      ScannerManager.stopAllLiveStreams();
      this.screenId = targetScreen;
      ScannerManager.currentScreenId = targetScreen;
      this.selectedHistoryItem = null;
      this.pendingConfirmRec = null;
      this.filterStrategy = 'ALL';
      this.filterMarket = 'ALL';
      this.filterWindow = 'ALL';

      if (!ScannerManager.getActiveSession(targetScreen)) {
        ScannerManager.createPreparedSession(targetScreen);
      }

      this.isOpen = true;
      const curScr = this._detectCurrentScreen();
      if (curScr !== 'scanner' && typeof window.go === 'function') {
        window.go('scanner');
      } else {
        this.onScreenActivated();
      }
      return true;
    },

    selectOrigin(screenId) {
      if (!COMPATIBLE_SCREENS.has(screenId)) return;
      ScannerManager.stopAllLiveStreams();
      this.screenId = screenId;
      ScannerManager.currentScreenId = screenId;
      this.selectedHistoryItem = null;
      this.pendingConfirmRec = null;
      this.filterStrategy = 'ALL';
      this.filterMarket = 'ALL';
      this.filterWindow = 'ALL';

      if (!ScannerManager.getActiveSession(screenId)) {
        ScannerManager.createPreparedSession(screenId);
      } else {
        const sess = ScannerManager.getActiveSession(screenId);
        if (sess && sess.status === 'completed' && !sess.userPausedLive) {
          sess.startLiveIfEligible();
        }
      }
      this.loadHistory();
      this.render();
    },

    onScreenActivated() {
      this.init();
      this.isOpen = true;
      if (!COMPATIBLE_SCREENS.has(this.screenId)) {
        this.screenId = 'dashboard';
      }
      if (!ScannerManager.getActiveSession(this.screenId)) {
        ScannerManager.createPreparedSession(this.screenId);
      } else {
        const sess = ScannerManager.getActiveSession(this.screenId);
        if (sess && sess.status === 'completed' && !sess.userPausedLive) {
          sess.startLiveIfEligible();
        }
      }
      this.loadHistory();
      this.render();
    },

    onScreenDeactivated() {
      this.isOpen = false;
      ScannerManager.stopAllLiveStreams();
      const sess = ScannerManager.getActiveSession(this.screenId);
      if (sess && sess.status === 'running') {
        sess.pause();
      }
    },

    close() {
      this.onScreenDeactivated();
      const target = COMPATIBLE_SCREENS.has(this.screenId) ? this.screenId : 'dashboard';
      if (typeof window.go === 'function') {
        window.go(target);
      }
    },

    _detectCurrentScreen() {
      const active = document.querySelector('.screen.active');
      if (!active || !active.id) return 'dashboard';
      return active.id.replace(/^screen-/, '');
    },

    _detectOriginFallback() {
      const cur = this._detectCurrentScreen();
      return COMPATIBLE_SCREENS.has(cur) ? cur : 'dashboard';
    },

    switchTab(tab) {
      this.activeTab = tab;
      document.querySelectorAll('.scanner-tab-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.scnTab === tab);
      });
      if (tab === 'history') {
        this.loadHistory();
      }
      this.render();
    },

    async loadHistory() {
      this.cachedHistory = await HistoryManager.listSessions(this.screenId);
      if (this.isOpen && this.activeTab === 'history') this.render();
    },

    scheduleRender() {
      if (this._renderQueued) return;
      this._renderQueued = true;
      setTimeout(() => {
        this._renderQueued = false;
        if (this.isOpen) this.render();
      }, 80);
    },

    async uiStart() {
      this.selectedHistoryItem = null;
      this.pendingConfirmRec = null;
      await ScannerManager.start(this.screenId);
      this.loadHistory();
    },

    uiPause() {
      ScannerManager.pause(this.screenId);
      this.render();
    },

    uiResume() {
      ScannerManager.resume(this.screenId);
      this.render();
    },

    async uiRestart() {
      this.selectedHistoryItem = null;
      this.pendingConfirmRec = null;
      await ScannerManager.restart(this.screenId);
      this.loadHistory();
    },

    useRecommendation(strategyId, marketId, periodId) {
      const session = this.selectedHistoryItem
        ? {
            recommendations: this.selectedHistoryItem.payload?.recommendations || [],
            stats: this.selectedHistoryItem.payload?.statsSummary || []
          }
        : ScannerManager.getActiveSession(this.screenId);

      const rec = (session?.recommendations || []).find(
        r => r.strategyId === strategyId && (!marketId || r.bestMarket === marketId)
      ) || (session?.recommendations || []).find(r => r.strategyId === strategyId);

      if (!rec) {
        if (typeof window.toast === 'function') window.toast('Recomendação não encontrada.');
        return;
      }

      const catalog = StrategyRegistry.getCatalogForScreen(this.screenId);
      if (!catalog.eligible.some(s => s.id === rec.strategyId)) {
        if (typeof window.toast === 'function') {
          window.toast('Esta estratégia está bloqueada ou não pertence a esta tela.');
        }
        return;
      }

      this.pendingConfirmRec = rec;
      this._prepareOnOriginScreen(this.screenId, rec);
      this.render();
    },

    _prepareOnOriginScreen(screenId, rec) {
      if (screenId === 'dashboard' || screenId === 'strategies') {
        if (window.state?.running) {
          if (typeof window.toast === 'function') window.toast('Pare o robô do Dashboard antes de aplicar uma nova estratégia.');
          return;
        }
        if (typeof window.activateStrategy === 'function') {
          window.activateStrategy(rec.strategyId);
        }
        const mktSel = document.getElementById('marketSelect');
        if (mktSel && rec.bestMarket) {
          mktSel.value = rec.bestMarket;
          if (window.state) {
            window.state.market = rec.bestMarket;
            window.state.signalQueue = null;
            window.state.pendingPaper = null;
            window.state.pendingProposal = null;
          }
          if (typeof window.connectPublic === 'function') window.connectPublic();
          if (typeof window.saveState === 'function') window.saveState();
        }
        const actEl = document.getElementById('botActivity');
        if (actEl) {
          actEl.textContent = `🔍 Scanner preparou "${rec.strategyName}" em ${rec.bestMarketShort} (${rec.winRate}% em ${rec.totalOps} ops · limite sugerido ${rec.suggestedEntryLimit} ops). Clique em ▶ START para iniciar manualmente.`;
        }
        if (typeof window.toast === 'function') {
          window.toast(`✓ "${rec.strategyName}" preparada em ${rec.bestMarketShort}. Confirme manualmente no ▶ START.`);
        }
        return;
      }

      if (screenId === 'hibrida-dash') {
        if (window.HybridStrategyEngine) {
          if (window.HybridStrategyEngine.running) {
            if (typeof window.toast === 'function') window.toast('Pare a Híbrida Dash antes de preparar outra estratégia.');
            return;
          }
          window.HybridStrategyEngine.selectStrategy(rec.strategyId);
          if (typeof window.HybridStrategyEngine.onMarketChanged === 'function' && rec.bestMarket) {
            window.HybridStrategyEngine.onMarketChanged(0, rec.bestMarket);
          }
        }
        if (typeof window.toast === 'function') {
          window.toast(`✓ "${rec.strategyName}" preparada na Híbrida Dash (${rec.bestMarketShort}). Inicie manualmente no ▶ START.`);
        }
        return;
      }

      if (screenId === 'rise-fall') {
        if (window.RiseFallEngine) {
          if (window.RiseFallEngine.running) {
            if (typeof window.toast === 'function') window.toast('Pare o robô Kaizén Rise & Fall antes de preparar outra estratégia.');
            return;
          }
          if (typeof window.RiseFallEngine.applyScannerSelection === 'function') {
            window.RiseFallEngine.applyScannerSelection({
              strategyId: rec.strategyId,
              marketId: rec.bestMarket,
              winRate: rec.winRate,
              totalOps: rec.totalOps
            });
          } else {
            window.RiseFallEngine.selectStrategy(rec.strategyId);
          }
        }
        if (typeof window.toast === 'function') {
          window.toast(`✓ "${rec.strategyName}" preparada em Kaizén Rise & Fall (${rec.bestMarketShort}). Inicie manualmente no ▶ START ROBÔ.`);
        }
        return;
      }

      if (screenId === 'sinais') {
        if (window.SinaisEngine && typeof window.SinaisEngine.openPicker === 'function') {
          this.close();
          window.SinaisEngine.openPicker('add');
          const mktSel = document.getElementById('sinPickMarket');
          const endMode = document.getElementById('sinPickEndMode');
          const minInp = document.getElementById('sinPickMinutes');
          if (mktSel && rec.bestMarket) mktSel.value = rec.bestMarket;
          const mins = parseInt(String(rec.bestPeriod || '30m'), 10);
          if (endMode && Number.isFinite(mins)) {
            endMode.value = 'minutes';
            if (minInp) minInp.value = String(mins);
            if (typeof window.SinaisEngine.onPickerEndModeChange === 'function') {
              window.SinaisEngine.onPickerEndModeChange();
            }
          }
          const preview = document.getElementById('sinPickPreview');
          if (preview) {
            preview.innerHTML += `<div style="margin-top:6px;color:#00f5a0;font-weight:700">🔍 Scanner recomenda: ${esc(rec.strategyName)} · ${esc(rec.bestMarketShort)} (${rec.winRate}% | ${rec.totalOps} ops). Clique em Adicionar na estratégia desejada.</div>`;
          }
        }
        return;
      }

      if (screenId === 'multi-real') {
        if (window.MultiRealEngine && typeof window.MultiRealEngine.openPicker === 'function') {
          this.close();
          window.MultiRealEngine.openPicker('add');
          const mktSel = document.getElementById('mrPickMarket');
          const swInp = document.getElementById('mrPickStopWin');
          const slInp = document.getElementById('mrPickStopLoss');
          if (mktSel && rec.bestMarket) mktSel.value = rec.bestMarket;
          if (swInp) swInp.value = String(Math.max(1, +(rec.netProfit > 0 ? rec.netProfit : 2).toFixed(2)));
          if (slInp) slInp.value = String(Math.max(1, +(rec.maxDrawdown > 0 ? Math.min(10, rec.maxDrawdown * 1.5) : 3).toFixed(2)));
          if (typeof window.toast === 'function') {
            window.toast(`🔍 Multi-Real pré-preenchido com ${rec.bestMarketShort} para "${rec.strategyName}". Confirme manualmente antes de iniciar.`);
          }
        }
      }
    },

    render() {
      if (!this.isOpen) return;
      this.ensureDom();
      const session = ScannerManager.getActiveSession(this.screenId);
      const isHistView = Boolean(this.selectedHistoryItem);
      const displaySession = isHistView
        ? {
            session_id: this.selectedHistoryItem.session_id,
            screen_id: this.selectedHistoryItem.screen_id,
            screenLabel: this.selectedHistoryItem.payload?.screenLabel || SCREEN_LABELS[this.selectedHistoryItem.screen_id] || this.screenId,
            status: 'completed',
            eligibleStrategies: [],
            skippedStrategies: this.selectedHistoryItem.payload?.skippedStrategies || [],
            totalInScreen: this.selectedHistoryItem.strategiesCount || 0,
            markets: MarketManager.getMarkets(),
            windows: TimeWindowManager.getWindows(),
            stats: this.selectedHistoryItem.payload?.statsSummary || [],
            rankings: this.selectedHistoryItem.payload?.rankings || { mostAccurate: [], mostConsistent: [], mostProfitable: [] },
            recommendations: this.selectedHistoryItem.payload?.recommendations || [],
            errors: this.selectedHistoryItem.errors || [],
            liveStreamActive: false,
            liveTicksAdded: this.selectedHistoryItem.payload?.liveTicksAdded || 0,
            progress: { pct: 100, message: `Histórico de ${new Date(this.selectedHistoryItem.createdAt).toLocaleString('pt-PT')}` }
          }
        : session;

      const originBadge = document.getElementById('scannerOriginBadge');
      const statusBadge = document.getElementById('scannerStatusBadge');
      const liveBadge = document.getElementById('scannerLiveBadge');
      const subtitle = document.getElementById('scannerSubtitle');
      const backBtn = document.getElementById('scnBackOriginBtn');

      if (originBadge) originBadge.textContent = (SCREEN_LABELS[this.screenId] || this.screenId).toUpperCase();
      if (backBtn) backBtn.textContent = `← Voltar para ${SCREEN_LABELS[this.screenId] || this.screenId}`;
      document.querySelectorAll('.scanner-origin-chip').forEach(ch => {
        ch.classList.toggle('active', ch.dataset.scnOrigin === this.screenId);
      });

      if (statusBadge && displaySession) {
        const stLabels = {
          idle: 'PRONTO',
          running: 'A ANALISAR',
          paused: 'PAUSADO',
          completed: isHistView ? 'HISTÓRICO' : 'CONCLUÍDO',
          cancelled: 'CANCELADO',
          error: 'ERRO / LIMITE'
        };
        statusBadge.textContent = stLabels[displaySession.status] || displaySession.status;
        statusBadge.className = `scanner-status-pill ${displaySession.status}`;
      }
      if (liveBadge) {
        const isLive = Boolean(!isHistView && session?.liveStreamActive);
        liveBadge.style.display = isLive ? 'inline-flex' : 'none';
        liveBadge.textContent = `● AO VIVO (+${session?.liveTicksAdded || 0} ticks)`;
      }
      if (subtitle) {
        subtitle.textContent = `Catálogo exclusivo de ${SCREEN_LABELS[this.screenId] || this.screenId} · 10 volatilidades × 5 janelas temporais · Histórico + Tempo Real (100% Virtual).`;
      }

      const startBtn = document.getElementById('scnStartBtn');
      const pauseBtn = document.getElementById('scnPauseBtn');
      const resumeBtn = document.getElementById('scnResumeBtn');
      const st = session?.status || 'idle';
      const liveOn = Boolean(session?.status === 'completed' && session?.liveStreamActive);
      const livePaused = Boolean(session?.status === 'completed' && !session?.liveStreamActive && session?.userPausedLive);
      if (startBtn) startBtn.style.display = (st === 'idle' || st === 'error' || st === 'cancelled') ? '' : 'none';
      if (pauseBtn) pauseBtn.style.display = (st === 'running' || liveOn) ? '' : 'none';
      if (resumeBtn) resumeBtn.style.display = (st === 'paused' || livePaused) ? '' : 'none';

      const progBar = document.getElementById('scannerProgressBar');
      const progTxt = document.getElementById('scannerProgressText');
      const progPct = document.getElementById('scannerProgressPct');
      if (displaySession) {
        if (progBar) progBar.style.width = `${displaySession.progress.pct}%`;
        if (progTxt) progTxt.textContent = displaySession.progress.message || '';
        if (progPct) progPct.textContent = `${displaySession.progress.pct}%`;
      }

      this._renderKpiStrip(displaySession);
      this._renderConfirmBanner();

      const body = document.getElementById('scannerBody');
      if (!body) return;
      if (this.activeTab === 'rankings') body.innerHTML = this._renderRankingsTab(displaySession);
      else if (this.activeTab === 'individual') body.innerHTML = this._renderIndividualTab(displaySession);
      else if (this.activeTab === 'analysis') body.innerHTML = this._renderAnalysisTab(displaySession);
      else body.innerHTML = this._renderHistoryTab();
    },

    _renderKpiStrip(sess) {
      const strip = document.getElementById('scannerKpiStrip');
      if (!strip || !sess) return;
      const catalog = StrategyRegistry.getCatalogForScreen(this.screenId);
      const validStats = (sess.stats || []).filter(x => x.totalOps > 0 && !x.error);
      strip.innerHTML = `
        <div class="scanner-kpi"><label>Robôs da Tela</label><b>${catalog.eligible.length} <small>(${catalog.skipped.length} ignorados)</small></b></div>
        <div class="scanner-kpi"><label>Mercados Deriv</label><b>${sess.markets.length}</b></div>
        <div class="scanner-kpi"><label>Janelas</label><b>${sess.windows.length} <small>(30m..1m)</small></b></div>
        <div class="scanner-kpi"><label>Combinações c/ Ops</label><b>${validStats.length} / ${(sess.stats || []).length}</b></div>
      `;
    },

    _renderConfirmBanner() {
      const el = document.getElementById('scannerConfirmBanner');
      if (!el) return;
      const rec = this.pendingConfirmRec;
      if (!rec) {
        el.style.display = 'none';
        el.innerHTML = '';
        return;
      }
      el.style.display = 'flex';
      el.innerHTML = `
        <div>
          <b>✓ Estratégia preparada em ${esc(SCREEN_LABELS[this.screenId])}:</b>
          <span>${esc(rec.strategyName)} · Volatilidade ${esc(rec.bestMarketShort)} · Win Rate ${rec.winRate}% (${rec.totalOps} ops) · Confiança ${esc(rec.confidence)}.</span>
          <small style="display:block;color:#a7f3d0;margin-top:2px">Nenhuma operação foi iniciada automaticamente. Revise o risco e clique em START manualmente quando estiver pronto.</small>
        </div>
        <button type="button" class="btn small primary" onclick="window.DerivScanner.close()">Ir para ${esc(SCREEN_LABELS[this.screenId])}</button>
      `;
    },

    _renderVisualChart(recs) {
      const top = (recs || []).slice(0, 6);
      if (!top.length) return '';
      const bars = top.map(r => {
        const wr = Math.min(100, Math.max(0, Number(r.winRate || 0)));
        const plTone = r.netProfit >= 0 ? 'var(--green)' : 'var(--red)';
        return `
          <div class="scanner-vchart-row">
            <div class="scanner-vchart-lbl">
              <b>${esc(r.strategyName)}</b>
              <small>${esc(r.bestMarketShort)} · ${esc(r.bestPeriod)} · ${r.totalOps} ops</small>
            </div>
            <div class="scanner-vchart-track">
              <div class="scanner-vchart-fill" style="width:${wr}%"></div>
            </div>
            <div class="scanner-vchart-val">
              <b>${wr.toFixed(1)}%</b>
              <small style="color:${plTone}">${r.netProfit >= 0 ? '+' : '-'}$${Math.abs(r.netProfit).toFixed(2)}</small>
            </div>
          </div>
        `;
      }).join('');
      return `
        <div class="scanner-vchart-card">
          <div class="scanner-vchart-head">
            <b>📈 Comparativo Visual de Desempenho (Win Rate &amp; P/L Virtual)</b>
            <small>Baseado exclusivamente em ticks reais Deriv</small>
          </div>
          <div class="scanner-vchart-body">${bars}</div>
        </div>
      `;
    },

    _renderRankingsTab(sess) {
      if (!sess) return '<div class="notice">Clique em ▶ INICIAR para analisar as estratégias desta tela.</div>';
      if (sess.status === 'idle') {
        const cat = StrategyRegistry.getCatalogForScreen(this.screenId);
        return `
          <div class="notice ok">
            <b>Scanner pronto para ${esc(SCREEN_LABELS[this.screenId])}.</b><br>
            <span>Encontrados <b>${cat.eligible.length}</b> robô(s) elegível(is) exclusivamente desta tela${cat.skipped.length ? ` (${cat.skipped.length} bloqueado(s)/incompatível(is))` : ''}. Clique em <b>▶ INICIAR</b> para avaliar ticks históricos reais da Deriv e manter atualização contínua em tempo real sem duplicados.</span>
          </div>
          ${cat.eligible.length ? `
            <div class="scanner-preview-list">
              ${cat.eligible.map(s => `<span class="scanner-chip">${StrategyRegistry.isAi(s) ? '✨' : (StrategyRegistry.isRiseFall(s) ? '📈' : (StrategyRegistry.isHybrid(s) ? '⚡' : '🤖'))} ${esc(s.name)}</span>`).join('')}
            </div>
          ` : ''}
        `;
      }

      const recs = sess.recommendations || [];
      const rk = sess.rankings || { mostAccurate: [], mostConsistent: [], mostProfitable: [] };

      if (!recs.length && sess.status === 'running') {
        return `<div class="notice">⏳ A recolher ticks reais da Deriv e simular estratégias... Os rankings aparecem assim que o processamento concluir.</div>`;
      }

      if (!recs.length) {
        return `
          <div class="notice warn">
            <b>Nenhuma operação simulada gerada nas combinações avaliadas.</b><br>
            <span>As estratégias podem exigir condições raras nos últimos 30 minutos ou os dados históricos retornados foram insuficientes. Verifique a aba <b>Análise &amp; Limitações</b>.</span>
          </div>
        `;
      }

      const renderRankList = (title, icon, list, metricFn) => `
        <div class="scanner-rank-card">
          <h4>${icon} ${title}</h4>
          ${list.length ? list.slice(0, 5).map((item, idx) => `
            <div class="scanner-rank-row">
              <div class="scanner-rank-pos">${idx + 1}º</div>
              <div class="scanner-rank-info">
                <b>${esc(item.strategyName)}</b>
                <small>${esc(item.marketShort)} · ${esc(item.time_window_id)} · ${item.wins}W/${item.losses}L (${item.totalOps} ops)</small>
              </div>
              <div class="scanner-rank-metric">${metricFn(item)}</div>
            </div>
          `).join('') : '<div class="scanner-empty-mini">Sem amostras suficientes</div>'}
        </div>
      `;

      const recCards = recs.slice(0, 8).map(r => {
        const confCls = r.confidence === 'Alta' ? 'high' : (r.confidence === 'Média' ? 'med' : 'low');
        const icon = r.isAi ? '✨' : (r.isRiseFall ? '📈' : (r.isHybrid ? '⚡' : '🤖'));
        return `
          <div class="scanner-rec-card">
            <div class="scanner-rec-head">
              <div>
                <div class="scanner-rec-title">${icon} <b>${esc(r.strategyName)}</b></div>
                <div class="scanner-rec-sub">Melhor mercado: <b>${esc(r.bestMarketShort)}</b> · Melhor janela: <b>${esc(r.bestPeriodLabel)}</b>${r.isRiseFall ? ' · Contrato: <b>CALL / PUT</b>' : ''}</div>
              </div>
              <span class="scanner-conf-badge ${confCls}">Confiança ${esc(r.confidence)}</span>
            </div>
            <div class="scanner-rec-grid">
              <div><span>Win Rate</span><b class="${r.winRate >= 55 ? 'profit' : ''}">${r.winRate}%</b></div>
              <div><span>Operações</span><b>${r.totalOps} (${r.wins}W/${r.losses}L)</b></div>
              <div><span>P/L Virtual</span><b class="${r.netProfit >= 0 ? 'profit' : 'loss'}">${r.netProfit >= 0 ? '+' : '-'}$${Math.abs(r.netProfit).toFixed(2)}</b></div>
              <div><span>Seq. Máx W/L</span><b>${r.maxWinStreak}W / ${r.maxLossStreak}L</b></div>
              <div><span>Drawdown</span><b class="loss">$${r.maxDrawdown.toFixed(2)}</b></div>
              <div><span>Limite Sugerido</span><b>${r.suggestedEntryLimit} ops</b></div>
            </div>
            <div class="scanner-rec-foot">
              <small title="${esc(r.disclaimer)}">⏱ ${esc(r.suggestedDuration)} · ${r.sampleCount} ticks reais</small>
              <button type="button" class="btn small primary" onclick="window.DerivScanner.useRecommendation('${esc(r.strategyId)}', '${esc(r.bestMarket)}', '${esc(r.bestPeriod)}')">⚡ UTILIZAR ESTA ESTRATÉGIA</button>
            </div>
          </div>
        `;
      }).join('');

      return `
        ${this._renderVisualChart(recs)}
        <div class="scanner-rankings-grid">
          ${renderRankList('Mais Preciso', '🎯', rk.mostAccurate || [], x => `<span class="profit">${x.winRate}%</span><small>${x.totalOps} ops</small>`)}
          ${renderRankList('Mais Consistente', '🛡️', rk.mostConsistent || [], x => `<span>DD $${x.maxDrawdown.toFixed(2)}</span><small>${x.maxLossStreak}L máx</small>`)}
          ${renderRankList('Maior Rentabilidade', '💰', rk.mostProfitable || [], x => `<span class="${x.netProfit >= 0 ? 'profit' : 'loss'}">${x.netProfit >= 0 ? '+' : '-'}$${Math.abs(x.netProfit).toFixed(2)}</span><small>${x.winRate}% WR</small>`)}
        </div>
        <h4 style="margin:14px 0 8px;font-size:13px;color:#cdeee4">🎯 Recomendações por Estratégia (Baseadas em Histórico Real)</h4>
        <div class="scanner-recs-grid">${recCards}</div>
      `;
    },

    _renderIndividualTab(sess) {
      const stats = sess?.stats || [];
      if (!stats.length) {
        return '<div class="notice">Execute o Scanner para consultar os resultados individuais por estratégia, volatilidade e janela temporal.</div>';
      }

      const uniqueStrats = Array.from(new Map(stats.map(s => [s.strategy_id, s.strategyName])).entries());
      const markets = MarketManager.getMarkets();
      const windows = TimeWindowManager.getWindows();

      const filtered = stats.filter(st => {
        if (this.filterStrategy !== 'ALL' && st.strategy_id !== this.filterStrategy) return false;
        if (this.filterMarket !== 'ALL' && st.market_id !== this.filterMarket) return false;
        if (this.filterWindow !== 'ALL' && st.time_window_id !== this.filterWindow) return false;
        return true;
      }).sort((a, b) => (b.winRate - a.winRate) || (b.netProfit - a.netProfit));

      const rows = filtered.slice(0, 120).map(st => `
        <tr>
          <td><b>${esc(st.strategyName)}</b></td>
          <td>${esc(st.marketShort)}</td>
          <td>${esc(st.time_window_id)}</td>
          <td>${st.totalOps}</td>
          <td><span class="profit">${st.wins}</span> / <span class="loss">${st.losses}</span></td>
          <td><b>${st.winRate}%</b> / <small>${st.lossRate}%</small></td>
          <td class="${st.netProfit >= 0 ? 'profit' : 'loss'}">${st.netProfit >= 0 ? '+' : '-'}$${Math.abs(st.netProfit).toFixed(2)}</td>
          <td>${st.maxWinStreak}W / ${st.maxLossStreak}L</td>
          <td>${st.entriesPerMinute}/min</td>
          <td class="loss">$${st.maxDrawdown.toFixed(2)}</td>
          <td>${formatDurationSeconds(st.favorableDurationSec)}</td>
          <td>${st.sampleCount} ${st.insufficientData ? '<span title="Amostra parcial/insuficiente">⚠</span>' : ''}</td>
        </tr>
      `).join('') || '<tr><td colspan="12" style="text-align:center;color:var(--muted);padding:16px">Nenhuma combinação corresponde ao filtro selecionado.</td></tr>';

      const mobileCards = filtered.slice(0, 60).map(st => `
        <details class="scanner-ind-card">
          <summary>
            <div class="scanner-ind-sum-l">
              <b>${esc(st.strategyName)}</b>
              <small>${esc(st.marketShort)} · ${esc(st.time_window_id)} · ${st.totalOps} ops</small>
            </div>
            <div class="scanner-ind-sum-r">
              <b class="${st.winRate >= 55 ? 'profit' : ''}">${st.winRate}%</b>
              <small class="${st.netProfit >= 0 ? 'profit' : 'loss'}">${st.netProfit >= 0 ? '+' : '-'}$${Math.abs(st.netProfit).toFixed(2)}</small>
            </div>
          </summary>
          <div class="scanner-ind-details">
            <div><span>Vitórias / Derrotas</span><b>${st.wins}W / ${st.losses}L</b></div>
            <div><span>Loss Rate</span><b>${st.lossRate}%</b></div>
            <div><span>Seq. W / L</span><b>${st.maxWinStreak}W / ${st.maxLossStreak}L</b></div>
            <div><span>Drawdown Máx.</span><b class="loss">$${st.maxDrawdown.toFixed(2)}</b></div>
            <div><span>Entradas/min</span><b>${st.entriesPerMinute}/min</b></div>
            <div><span>Amostras</span><b>${st.sampleCount} ticks ${st.insufficientData ? '⚠' : ''}</b></div>
          </div>
        </details>
      `).join('') || '<div class="notice">Nenhuma combinação corresponde ao filtro selecionado.</div>';

      return `
        <div class="scanner-filters">
          <select onchange="window.DerivScanner.setFilter('strategy', this.value)">
            <option value="ALL">Todas as estratégias (${uniqueStrats.length})</option>
            ${uniqueStrats.map(([id, name]) => `<option value="${esc(id)}" ${this.filterStrategy === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}
          </select>
          <select onchange="window.DerivScanner.setFilter('market', this.value)">
            <option value="ALL">Todas volatilidades (10)</option>
            ${markets.map(m => `<option value="${esc(m.id)}" ${this.filterMarket === m.id ? 'selected' : ''}>${esc(m.short)}</option>`).join('')}
          </select>
          <select onchange="window.DerivScanner.setFilter('window', this.value)">
            <option value="ALL">Todos períodos (5)</option>
            ${windows.map(w => `<option value="${esc(w.id)}" ${this.filterWindow === w.id ? 'selected' : ''}>${esc(w.label)}</option>`).join('')}
          </select>
        </div>
        <div class="tablewrap scanner-desktop-table" style="max-height:420px">
          <table>
            <thead>
              <tr>
                <th>Estratégia</th><th>Mercado</th><th>Janela</th><th>Ops</th><th>W / L</th>
                <th>Win / Loss %</th><th>P/L Virtual</th><th>Seq W/L</th><th>Entr./min</th>
                <th>Drawdown</th><th>Dur. Fav.</th><th>Amostras</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="scanner-mobile-cards">${mobileCards}</div>
      `;
    },

    setFilter(kind, val) {
      if (kind === 'strategy') this.filterStrategy = val || 'ALL';
      if (kind === 'market') this.filterMarket = val || 'ALL';
      if (kind === 'window') this.filterWindow = val || 'ALL';
      this.render();
    },

    _renderAnalysisTab(sess) {
      if (!sess) return '<div class="notice">Nenhuma análise realizada ainda nesta sessão.</div>';
      const skipped = sess.skippedStrategies || [];
      const errors = sess.errors || [];
      const insStats = (sess.stats || []).filter(s => s.insufficientData);
      return `
        <div class="notice ok" style="margin-bottom:10px">
          <b>Sessão:</b> <code>${esc(sess.session_id)}</code> · <b>Tela:</b> ${esc(sess.screenLabel)} · <b>Estado:</b> ${esc(sess.status.toUpperCase())}${sess.liveTicksAdded ? ` · <b>Ticks ao vivo:</b> +${sess.liveTicksAdded}` : ''}<br>
          <span>Operações ainda pendentes no limite de uma janela temporal são automaticamente descartadas para não distorcer os resultados. Estatísticas observadas em dados reais nunca garantem retorno futuro.</span>
        </div>
        ${skipped.length ? `
          <div class="scanner-info-box warn">
            <b>🔒 Robôs ignorados nesta tela (${skipped.length})</b>
            <ul>${skipped.map(s => `<li><b>${esc(s.name)}:</b> ${esc(s.reason)}</li>`).join('')}</ul>
          </div>
        ` : ''}
        ${errors.length ? `
          <div class="scanner-info-box err">
            <b>⚠ Registos e limitações de dados Deriv (${errors.length})</b>
            <ul>${errors.slice(0, 20).map(e => `<li>${esc(e)}</li>`).join('')}</ul>
          </div>
        ` : '<div class="notice">Sem falhas de WebSocket ou erros de execução registados.</div>'}
        ${insStats.length ? `
          <div class="notice warn" style="margin-top:10px">
            <b>ℹ Amostras parciais:</b> ${insStats.length} combinações tiveram cobertura reduzida na resposta da Deriv (os dados não foram fabricados).
          </div>
        ` : ''}
      `;
    },

    _renderHistoryTab() {
      const items = this.cachedHistory || [];
      if (!items.length) {
        return '<div class="notice">Sem análises guardadas para esta tela no histórico independente do Scanner.</div>';
      }
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;flex-wrap:wrap">
          <span class="label">Registos guardados para ${esc(SCREEN_LABELS[this.screenId] || this.screenId)} (independente do histórico real/simulado)</span>
          <button type="button" class="btn small danger" onclick="window.DerivScanner.clearHistory()">🗑 Limpar Histórico do Scanner</button>
        </div>
        <div class="scanner-history-list">
          ${items.map(it => `
            <div class="scanner-hist-item">
              <div>
                <b>${esc(it.bestStrategyName || 'Análise Scanner')}</b>
                <div class="scanner-hist-meta">${new Date(it.createdAt).toLocaleString('pt-PT')} · ${it.strategiesCount} robôs · ${it.marketsCount} mercados${it.bestMarket ? ` · Top: ${esc(it.bestMarket)} (${esc(it.bestPeriod || '')})` : ''}</div>
              </div>
              <div style="display:flex;gap:6px">
                <button type="button" class="btn small primary" onclick="window.DerivScanner.inspectHistory('${esc(it.session_id)}')">👁 Ver</button>
                <button type="button" class="btn small danger" onclick="window.DerivScanner.deleteHistory('${esc(it.session_id)}')">🗑</button>
              </div>
            </div>
          `).join('')}
        </div>
      `;
    },

    inspectHistory(sessionId) {
      const item = (this.cachedHistory || []).find(x => x.session_id === sessionId);
      if (!item) return;
      this.selectedHistoryItem = item;
      this.switchTab('rankings');
    },

    async deleteHistory(sessionId) {
      await HistoryManager.deleteSession(sessionId);
      if (this.selectedHistoryItem?.session_id === sessionId) {
        this.selectedHistoryItem = null;
      }
      await this.loadHistory();
    },

    async clearHistory() {
      await HistoryManager.clearHistory(this.screenId);
      this.selectedHistoryItem = null;
      await this.loadHistory();
    }
  };

  window.ScannerModules = {
    StrategyRegistry,
    MarketManager,
    TimeWindowManager,
    DataProvider,
    LiveStreamCoordinator,
    SimulationEngine,
    StatisticsEngine,
    RankingEngine,
    RecommendationEngine,
    HistoryManager,
    ScannerSession,
    ScannerManager,
    UIController,
    wilsonLowerBound,
    evalRuleNode: evalNodeIsolatedLocal,
    evalHybridDecisionMode: evalHybridDecisionModeLocal
  };

  window.DerivScanner = {
    init: () => UIController.init(),
    open: screenId => UIController.open(screenId),
    selectOrigin: screenId => UIController.selectOrigin(screenId),
    onScreenActivated: () => UIController.onScreenActivated(),
    onScreenDeactivated: () => UIController.onScreenDeactivated(),
    close: () => UIController.close(),
    switchTab: tab => UIController.switchTab(tab),
    setFilter: (k, v) => UIController.setFilter(k, v),
    uiStart: () => UIController.uiStart(),
    uiPause: () => UIController.uiPause(),
    uiResume: () => UIController.uiResume(),
    uiRestart: () => UIController.uiRestart(),
    useRecommendation: (id, mkt, per) => UIController.useRecommendation(id, mkt, per),
    inspectHistory: id => UIController.inspectHistory(id),
    deleteHistory: id => UIController.deleteHistory(id),
    clearHistory: () => UIController.clearHistory(),
    cancelAll: () => {
      ScannerManager.cancelAll();
      UIController.isOpen = false;
    },
    getManager: () => ScannerManager
  };
})(window);
