/**
 * DERIV PRO BOT — MÓDULO SINAIS (100% SIMULAÇÃO VIRTUAL)
 * Monitorização e simulação automática simultânea de até 10 estratégias
 * com análise isolada de todas as 10 volatilidades, replay histórico (1H / 5H / 1 DIA)
 * e banca virtual independente de $100 USD por robô.
 *
 * REGRA DE SEGURANÇA CRÍTICA:
 * Este módulo é EXCLUSIVAMENTE de simulação virtual.
 * Nunca envia ordens reais ("buy"), nunca usa authWs e nunca altera banca real.
 */

(function (window) {
  'use strict';

  const MAX_ROBOTS = 10;
  const INITIAL_BANKROLL = 100.0;
  const MIN_MARKET_SAMPLES = 5;
  const PERIODS = {
    '1H': { id: '1H', label: '1H', desc: 'Última 1 hora' },
    '5H': { id: '5H', label: '5H', desc: 'Últimas 5 horas' },
    '1D': { id: '1D', label: '1 DIA', desc: 'Desde as 00:00 de hoje' }
  };

  const DEFAULT_MARKETS = [
    { id: 'R_10', short: 'V10', name: 'Volatility 10 Index', pip: 3 },
    { id: 'R_25', short: 'V25', name: 'Volatility 25 Index', pip: 3 },
    { id: 'R_50', short: 'V50', name: 'Volatility 50 Index', pip: 4 },
    { id: 'R_75', short: 'V75', name: 'Volatility 75 Index', pip: 4 },
    { id: 'R_100', short: 'V100', name: 'Volatility 100 Index', pip: 2 },
    { id: '1HZ10V', short: 'V10 1s', name: 'Volatility 10 (1s) Index', pip: 2 },
    { id: '1HZ25V', short: 'V25 1s', name: 'Volatility 25 (1s) Index', pip: 2 },
    { id: '1HZ50V', short: 'V50 1s', name: 'Volatility 50 (1s) Index', pip: 4 },
    { id: '1HZ75V', short: 'V75 1s', name: 'Volatility 75 (1s) Index', pip: 4 },
    { id: '1HZ100V', short: 'V100 1s', name: 'Volatility 100 (1s) Index', pip: 2 }
  ];

  function getMarketsDef() {
    if (Array.isArray(window.HIBRIDA_MARKETS_DEF) && window.HIBRIDA_MARKETS_DEF.length) {
      return window.HIBRIDA_MARKETS_DEF.map(m => ({
        id: m.id,
        short: m.short || m.id,
        name: m.name || m.id,
        pip: Number.isFinite(Number(m.pip)) ? Number(m.pip) : 2
      }));
    }
    return DEFAULT_MARKETS;
  }

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getLastDigitLocal(price, pip) {
    if (typeof window.getLastDigit === 'function') return window.getLastDigit(price, pip);
    const s = String(price);
    if (pip != null) {
      const fixed = Number(price).toFixed(Math.min(8, pip));
      return +fixed.replace('.', '').slice(-1);
    }
    const parts = s.split('.');
    return +(parts[1] ? parts[1].slice(-1) : parts[0].slice(-1));
  }

  function counts10Local(arr) {
    if (typeof window.counts10 === 'function') return window.counts10(arr);
    const c = Array(10).fill(0);
    for (let i = 0; i < arr.length; i++) {
      const x = arr[i];
      if (Number.isInteger(x) && x >= 0 && x <= 9) c[x]++;
    }
    return c;
  }

  function contractRelevantDigitsLocal(contract) {
    if (typeof window.contractRelevantDigits === 'function') return window.contractRelevantDigits(contract);
    const c = contract || {};
    const type = String(c.type || '').toUpperCase();
    const b = Math.max(0, Math.min(9, Number(c.barrier) || 0));
    if (type === 'DIGITOVER') return Array.from({ length: b + 1 }, (_, i) => i);
    if (type === 'DIGITUNDER') return Array.from({ length: 10 - b }, (_, i) => b + i);
    if (type === 'DIGITDIFF' || type === 'DIGITMATCH') return [b];
    if (type === 'DIGITEVEN') return [0, 2, 4, 6, 8];
    if (type === 'DIGITODD') return [1, 3, 5, 7, 9];
    return [];
  }

  function resolvePayoutRatioLocal(strategy, marketId, contract) {
    if (typeof window.resolveStrategyPayoutRatio === 'function') {
      const r = window.resolveStrategyPayoutRatio(strategy, marketId, contract);
      if (Number.isFinite(r) && r > 0) return r;
    }
    if (typeof window.getDerivContractPayoutRatio === 'function') {
      return window.getDerivContractPayoutRatio(contract?.type, contract?.barrier);
    }
    const cType = String(contract?.type || 'DIGITOVER').toUpperCase();
    const b = Number(contract?.barrier ?? 0);
    if (cType === 'DIGITDIFF') return 1.098;
    if (cType === 'DIGITMATCH') return 9.0;
    if (cType === 'DIGITEVEN' || cType === 'DIGITODD') return 1.96;
    if (cType === 'CALL' || cType === 'PUT') return 1.95;
    if (cType === 'DIGITOVER') return +(0.95 / ((9 - Math.min(8, Math.max(0, b))) / 10)).toFixed(3);
    if (cType === 'DIGITUNDER') return +(0.95 / (Math.min(9, Math.max(1, b)) / 10)).toFixed(3);
    return 1.95;
  }

  function isAiStrat(s) {
    if (typeof window.isAiGeneratedStrategy === 'function') return window.isAiGeneratedStrategy(s);
    if (!s) return false;
    if (s.createdByAI === true || s.aiGenerated === true || s.aiSource === 'kaizen') return true;
    const idStr = String(s.id || '');
    return idStr.startsWith('kaizen-') || idStr.startsWith('ai-');
  }

  function aiIcon(size = 15) {
    if (typeof window.getAiSvgIcon === 'function') return window.getAiSvgIcon(size);
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" style="vertical-align:middle;flex-shrink:0" aria-label="IA"><path d="M12 2L14.4 7.6L20 10L14.4 12.4L12 18L9.6 12.4L4 10L9.6 7.6L12 2Z" fill="#a855f7" stroke="#e9d5ff" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
  }

  function isHybridStrat(s) {
    if (typeof window.isHybridStrategy === 'function') return window.isHybridStrategy(s);
    return !!(s && (s.type === 'hybrid' || s.hybrid === true || s.config?.type === 'hybrid'));
  }

  function isInternalMg(s) {
    if (typeof window.isInternalMartingale === 'function') return window.isInternalMartingale(s);
    if (!s) return false;
    if (s.config?.management?.martingale?.mode === 'strategy') return true;
    if (s.management?.martingale?.mode === 'strategy') return true;
    return false;
  }

  function validateParamsLocal(s) {
    if (typeof window.validateStrategyParameters === 'function') return window.validateStrategyParameters(s);
    const params = s?.config?.parameters || {};
    const resolved = {};
    Object.keys(params).forEach(k => {
      const def = params[k] || {};
      resolved[k] = s.parameterValues?.[k] ?? def.default ?? def.value;
    });
    return { ok: true, parameters: resolved };
  }

  function formatContract(contract) {
    const c = contract || {};
    const type = String(c.type || 'DIGITOVER').toUpperCase();
    const b = c.barrier;
    const names = {
      DIGITOVER: 'OVER',
      DIGITUNDER: 'UNDER',
      DIGITDIFF: 'DIFF',
      DIGITMATCH: 'MATCH',
      DIGITEVEN: 'PAR',
      DIGITODD: 'ÍMPAR',
      CALL: 'CALL',
      PUT: 'PUT'
    };
    const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH'].includes(type);
    return `${names[type] || type}${needsBarrier && b !== undefined && b !== null ? ' ' + b : ''}`;
  }

  function formatTime(epochSec) {
    if (!epochSec) return '—';
    try {
      return new Date(Number(epochSec) * 1000).toLocaleTimeString('pt-PT', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch (_) {
      return '—';
    }
  }

  function formatDurationMs(ms) {
    const sec = Math.max(0, Math.floor((ms || 0) / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
    return `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  }

  function computePeriodStartEpoch(period, nowEpochSec) {
    const now = Number.isFinite(nowEpochSec) ? nowEpochSec : Math.floor(Date.now() / 1000);
    if (period === '1H') return now - 3600;
    if (period === '5H') return now - 18000;
    // 1D: Início do dia atual no fuso horário configurado do utilizador
    const d = new Date(now * 1000);
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  }

  function normalizeEndConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return { mode: 'none' };
    if (cfg.mode === 'minutes') {
      const mins = Math.max(1, Math.min(1440, Math.round(Number(cfg.minutes) || 0)));
      if (!Number.isFinite(mins) || mins < 1) return { mode: 'none' };
      return { mode: 'minutes', minutes: mins };
    }
    if (cfg.mode === 'time') {
      const timeStr = String(cfg.timeStr || '').trim();
      if (!/^\d{1,2}:\d{2}$/.test(timeStr)) return { mode: 'none' };
      return { mode: 'time', timeStr };
    }
    return { mode: 'none' };
  }

  function computeWindowEndEpoch(endConfig, startEpoch, nowEpochSec) {
    const norm = normalizeEndConfig(endConfig);
    if (norm.mode === 'minutes') {
      return Math.floor(startEpoch + norm.minutes * 60);
    }
    if (norm.mode === 'time') {
      const m = norm.timeStr.match(/^(\d{1,2}):(\d{2})$/);
      if (!m) return null;
      const hh = Math.min(23, Math.max(0, parseInt(m[1], 10)));
      const mm = Math.min(59, Math.max(0, parseInt(m[2], 10)));
      const base = new Date((Number.isFinite(nowEpochSec) ? nowEpochSec : Math.floor(Date.now() / 1000)) * 1000);
      base.setHours(hh, mm, 0, 0);
      return Math.floor(base.getTime() / 1000);
    }
    return null;
  }

  function formatEndBadge(endConfig, windowEndEpoch) {
    const norm = normalizeEndConfig(endConfig);
    if (norm.mode === 'minutes') return `⏱ ${norm.minutes}m`;
    if (norm.mode === 'time') return `⏱ Até ${norm.timeStr}`;
    if (windowEndEpoch) return `⏱ Até ${formatTime(windowEndEpoch)}`;
    return '';
  }

  /**
   * Avaliação PURA e ISOLADA de nós de regras (nunca lê window.state.ticks ou window.state.pipSize).
   */
  function compareIsolated(a, op, b, currentDigit) {
    const rhs = b === 'current' ? currentDigit : b;
    switch (op) {
      case '==': return a == rhs;
      case '!=': return a != rhs;
      case '>': return a > rhs;
      case '>=': return a >= rhs;
      case '<': return a < rhs;
      case '<=': return a <= rhs;
      default: return false;
    }
  }

  function evalNodeIsolated(node, ticks, pipSize) {
    if (!node || !Array.isArray(ticks) || !ticks.length) return false;
    if (node.op === 'AND') return (node.rules || []).every(r => evalNodeIsolated(r, ticks, pipSize));
    if (node.op === 'OR') return (node.rules || []).some(r => evalNodeIsolated(r, ticks, pipSize));
    const last = ticks[ticks.length - 1];
    if (!last) return false;
    const digit = last.digit !== undefined ? last.digit : getLastDigitLocal(last.price, pipSize);
    const winN = Math.max(1, Number(node.window) || 20);
    const recentSlice = ticks.slice(-winN);
    const recent = recentSlice.map(t => (t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize)));

    switch (node.type) {
      case 'last_digit':
        return compareIsolated(digit, node.op, node.value, digit);
      case 'digit_at': {
        const idx = Math.max(0, ticks.length - 1 - (Number(node.offset) || 0));
        const tk = ticks[idx];
        const td = tk ? (tk.digit !== undefined ? tk.digit : getLastDigitLocal(tk.price, pipSize)) : digit;
        return compareIsolated(td, node.op, node.value, digit);
      }
      case 'frequency': {
        const d = node.digit === 'current' ? digit : Number(node.digit);
        return compareIsolated(recent.filter(x => x === d).length, node.op, Number(node.value), digit);
      }
      case 'frequency_pct': {
        const d = node.digit === 'current' ? digit : Number(node.digit);
        const pct = recent.length ? (recent.filter(x => x === d).length / recent.length) * 100 : 0;
        return compareIsolated(pct, node.op, Number(node.value), digit);
      }
      case 'hot_digit': {
        const counts = counts10Local(recent);
        const hot = counts.indexOf(Math.max(...counts));
        return compareIsolated(hot, node.op, node.value === 'current' ? digit : Number(node.value), digit);
      }
      case 'cold_digit': {
        const counts = counts10Local(recent);
        const cold = counts.indexOf(Math.min(...counts));
        return node.value === 'current'
          ? cold === digit
          : compareIsolated(cold, node.op, Number(node.value), digit);
      }
      case 'sequence': {
        const seq = String(node.value || '').replace(/[^0-9]/g, '').split('').map(Number);
        if (!seq.length) return false;
        const a = recent.slice(-seq.length);
        return a.length === seq.length && a.every((v, i) => v === seq[i]);
      }
      case 'streak': {
        const n = Math.max(2, Number(node.value) || 2);
        if (recent.length < n) return false;
        const z = recent.slice(-n);
        return z.every(v => v === z[0]);
      }
      case 'even_odd':
        return node.value === 'even' ? digit % 2 === 0 : digit % 2 !== 0;
      case 'quote':
        return compareIsolated(last.price, node.op, Number(node.value), digit);
      case 'change': {
        const off = Math.max(1, Number(node.window) || 1);
        if (ticks.length <= off) return false;
        return compareIsolated(last.price - ticks[ticks.length - 1 - off].price, node.op, Number(node.value), digit);
      }
      default:
        return false;
    }
  }

  function evalConditionIsolated(strat, ticks, pipSize, allStrategies) {
    if (!strat || !Array.isArray(ticks) || !ticks.length) return false;
    const logic = strat.logic || strat.entry;
    if (logic?.type === 'percent_guard') {
      const winN = Math.max(1, Number(logic.window) || 15);
      const recent = ticks.slice(-winN).map(t => (t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize)));
      const counts = counts10Local(recent);
      const pct = counts.map(c => (recent.length ? Number(((c / recent.length) * 100).toFixed(2)) : 0));
      const digits = Array.isArray(logic.digits) && logic.digits.length ? logic.digits : contractRelevantDigitsLocal(strat.contract);
      if (!digits.length) return false;
      const threshold = Number(logic.threshold);
      const tests = digits.map(d => (logic.mode === 'above' ? pct[d] > threshold : pct[d] < threshold));
      return logic.require === 'any' ? tests.some(Boolean) : tests.every(Boolean);
    }
    if (logic?.type === 'price_move') {
      const n = Math.max(1, Number(logic.window) || 3);
      if (ticks.length <= n) return false;
      const a = ticks[ticks.length - 1 - n]?.price;
      const b = ticks[ticks.length - 1]?.price;
      if (!Number.isFinite(a) || !Number.isFinite(b) || a === 0) return false;
      const change = ((b - a) / Math.abs(a)) * 100;
      const threshold = Number(logic.threshold) || 0;
      return String(strat.contract?.type || '').toUpperCase() === 'CALL' ? change >= threshold : change <= -threshold;
    }
    if (logic) {
      return evalNodeIsolated(logic, ticks, pipSize);
    }
    if (strat.hybrid && Array.isArray(strat.hybrid.strategies)) {
      const members = strat.hybrid.strategies
        .map(id => (allStrategies || []).find(x => x.id === id))
        .filter(Boolean);
      if (!members.length) return false;
      const hits = members.map(m => evalConditionIsolated(m, ticks, pipSize, allStrategies));
      const mode = strat.hybrid.mode || 'majority';
      if (mode === 'all') return hits.every(Boolean);
      if (mode === 'any') return hits.some(Boolean);
      return hits.filter(Boolean).length >= Math.ceil(hits.length / 2);
    }
    return false;
  }

  /**
   * =========================================================================
   * SinaisMarketHub — Pool WebSocket Isolado por Mercado (Somente Leitura)
   * Usa 2 ligações WebSocket públicas partilhadas (5 mercados por ligação),
   * com filas, buffers, histórico e deduplicação rigorosamente isolados por símbolo.
   * =========================================================================
   */
  class SinaisMarketHub {
    constructor() {
      this.markets = new Map();
      this.sockets = [];
      this.reqSeq = 10000;
      this.pendingHistory = new Map(); // req_id -> { symbol, resolve, reject, timer }
      this.pendingSubs = new Map(); // req_id -> symbol
      this._inflightHistory = new Map(); // symbol -> { startEpoch, promise }
      this.listeners = new Set();
      this.wsFactory = null;
      this.started = false;
      this.reconnectTimers = [null, null];

      this._initMarkets();
    }

    _initMarkets() {
      const defs = getMarketsDef();
      defs.forEach(m => {
        if (!this.markets.has(m.id)) {
          this.markets.set(m.id, {
            id: m.id,
            short: m.short,
            name: m.name,
            pipSize: m.pip,
            ticks: [], // últimos 600 ticks reais isolados deste símbolo
            seenKeys: new Set(),
            seenOrder: [],
            replayBuffer: [], // ticks históricos prontos
            liveBufferDuringReplay: [], // fila isolada de ticks live que chegam durante download/replay
            isFetchingHistory: false,
            historyStatus: 'idle', // idle | loading | ready | partial | error
            historyNotice: '',
            historyCount: 0,
            earliestEpoch: null,
            latestHistoryEpoch: null,
            lastTickEpoch: null,
            lastPrice: null,
            lastDigit: null,
            subId: null,
            subscribed: false,
            error: null
          });
        }
      });
    }

    setWsFactory(fn) {
      this.wsFactory = typeof fn === 'function' ? fn : null;
    }

    subscribeListener(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    _emit(type, payload) {
      this.listeners.forEach(fn => {
        try {
          fn(type, payload);
        } catch (_) {}
      });
    }

    _getWsUrl() {
      return window.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
    }

    _createSocket(url) {
      if (this.wsFactory) return this.wsFactory(url);
      return new window.WebSocket(url);
    }

    startConnections() {
      if (this.started) {
        this._ensurePoolsConnected();
        return;
      }
      this.started = true;
      const defs = getMarketsDef();
      const mid = Math.ceil(defs.length / 2);
      const groups = [defs.slice(0, mid).map(m => m.id), defs.slice(mid).map(m => m.id)];
      this.sockets = groups.map((symbols, poolIdx) => ({
        poolIdx,
        symbols,
        ws: null,
        connected: false,
        connecting: false,
        readyWaiters: []
      }));
      this._ensurePoolsConnected();
    }

    stopConnections() {
      this.started = false;
      this.reconnectTimers.forEach((t, i) => {
        if (t) clearTimeout(t);
        this.reconnectTimers[i] = null;
      });
      this.sockets.forEach(pool => {
        if (Array.isArray(pool.readyWaiters) && pool.readyWaiters.length) {
          pool.readyWaiters.splice(0).forEach(fn => fn(false));
        }
        if (pool.ws) {
          try {
            pool.symbols.forEach(sym => {
              const mkt = this.markets.get(sym);
              if (mkt?.subId && pool.ws.readyState === 1) {
                pool.ws.send(JSON.stringify({ forget: mkt.subId }));
              }
            });
            pool.ws.onopen = null;
            pool.ws.onmessage = null;
            pool.ws.onerror = null;
            pool.ws.onclose = null;
            pool.ws.close();
          } catch (_) {}
          pool.ws = null;
          pool.connected = false;
          pool.connecting = false;
        }
      });
      this.markets.forEach(mkt => {
        mkt.subscribed = false;
        mkt.subId = null;
      });
    }

    _getPoolForSymbol(symbol) {
      return this.sockets.find(p => p.symbols.includes(symbol)) || this.sockets[0] || null;
    }

    _ensurePoolsConnected() {
      if (!this.started) return;
      this.sockets.forEach(pool => {
        if (!pool.ws || (pool.ws.readyState !== 0 && pool.ws.readyState !== 1)) {
          this._connectPool(pool);
        }
      });
    }

    _connectPool(pool) {
      if (!this.started || pool.connecting) return;
      pool.connecting = true;
      pool.connected = false;
      const url = this._getWsUrl();
      let ws;
      try {
        ws = this._createSocket(url);
      } catch (e) {
        pool.connecting = false;
        this._scheduleReconnect(pool);
        return;
      }
      pool.ws = ws;

      ws.onopen = () => {
        pool.connecting = false;
        pool.connected = true;
        if (Array.isArray(pool.readyWaiters) && pool.readyWaiters.length) {
          pool.readyWaiters.splice(0).forEach(fn => fn(true));
        }
        pool.symbols.forEach(sym => {
          const m = this.markets.get(sym);
          if (m) m.error = null;
          this._subscribeSymbol(pool, sym);
        });
        this._emit('hub_status', this.getHubHealth());
      };

      ws.onmessage = ev => {
        try {
          const data = JSON.parse(ev.data);
          this._handleMessage(data);
        } catch (_) {}
      };

      ws.onerror = () => {
        pool.connecting = false;
        pool.connected = false;
        pool.symbols.forEach(sym => {
          const m = this.markets.get(sym);
          if (m) m.error = 'Erro de ligação WebSocket';
        });
        this._emit('hub_status', this.getHubHealth());
      };

      ws.onclose = () => {
        pool.connecting = false;
        pool.connected = false;
        pool.symbols.forEach(sym => {
          const m = this.markets.get(sym);
          if (m) {
            m.subscribed = false;
            m.subId = null;
          }
        });
        // Rejeitar requests pendentes deste pool
        for (const [reqId, w] of this.pendingHistory.entries()) {
          if (pool.symbols.includes(w.symbol)) {
            if (w.timer) clearTimeout(w.timer);
            this.pendingHistory.delete(reqId);
            w.reject(new Error(`Ligação fechada ao obter histórico de ${w.symbol}`));
          }
        }
        this._emit('hub_status', this.getHubHealth());
        if (this.started) this._scheduleReconnect(pool);
      };
    }

    _scheduleReconnect(pool) {
      const idx = pool.poolIdx;
      if (this.reconnectTimers[idx]) clearTimeout(this.reconnectTimers[idx]);
      this.reconnectTimers[idx] = setTimeout(() => {
        this.reconnectTimers[idx] = null;
        if (this.started) this._connectPool(pool);
      }, 2800 + idx * 500);
    }

    _subscribeSymbol(pool, symbol) {
      if (!pool?.ws || pool.ws.readyState !== 1) return;
      const m = this.markets.get(symbol);
      if (!m || m.subscribed) return;
      const req_id = ++this.reqSeq;
      this.pendingSubs.set(req_id, symbol);
      try {
        pool.ws.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id }));
      } catch (_) {}
    }

    _handleMessage(d) {
      if (!d || typeof d !== 'object') return;

      if (d.error) {
        const hw = this.pendingHistory.get(d.req_id);
        if (hw) {
          if (hw.timer) clearTimeout(hw.timer);
          this.pendingHistory.delete(d.req_id);
          hw.reject(new Error(d.error.message || d.error.code || 'Erro Deriv API'));
          return;
        }
        const subSym = this.pendingSubs.get(d.req_id);
        if (subSym) {
          this.pendingSubs.delete(d.req_id);
          const m = this.markets.get(subSym);
          if (m) {
            m.error = d.error.message || 'Erro de subscrição';
            m.subscribed = false;
          }
        }
        return;
      }

      if (d.msg_type === 'history' && d.history) {
        const hw = this.pendingHistory.get(d.req_id);
        if (hw) {
          if (hw.timer) clearTimeout(hw.timer);
          this.pendingHistory.delete(d.req_id);
          hw.resolve(d);
        }
        return;
      }

      if (d.msg_type === 'tick' && d.tick) {
        const tickSymbol = d.tick.symbol;
        const mkt = this.markets.get(tickSymbol);
        // Isolamento estrito: ignora qualquer tick sem símbolo válido correspondente
        if (!mkt || tickSymbol !== mkt.id) return;

        if (d.subscription?.id) {
          mkt.subId = d.subscription.id;
          mkt.subscribed = true;
          this.pendingSubs.delete(d.req_id);
        }
        const quote = Number(d.tick.quote);
        const epoch = Number(d.tick.epoch);
        if (!Number.isFinite(quote) || !Number.isFinite(epoch)) return;

        const pipSize = d.tick.pip_size != null ? Number(d.tick.pip_size) : mkt.pipSize;
        mkt.pipSize = pipSize;
        const dedupKey = `${epoch}_${quote}`;
        if (mkt.seenKeys.has(dedupKey)) return; // Prevenção de ticks duplicados

        this._recordSeenKey(mkt, dedupKey);
        const digit = getLastDigitLocal(quote, pipSize);
        const tickObj = {
          market: tickSymbol,
          symbol: tickSymbol,
          price: quote,
          quote,
          epoch,
          digit,
          pip_size: pipSize,
          tickId: `${tickSymbol}_${dedupKey}`,
          isLive: true
        };

        mkt.lastTickEpoch = epoch;
        mkt.lastPrice = quote;
        mkt.lastDigit = digit;
        mkt.ticks.push(tickObj);
        if (mkt.ticks.length > 600) mkt.ticks.shift();

        if (mkt.isFetchingHistory) {
          mkt.liveBufferDuringReplay.push(tickObj);
        } else {
          this._emit('tick', tickObj);
        }
      }
    }

    _recordSeenKey(mkt, key) {
      mkt.seenKeys.add(key);
      mkt.seenOrder.push(key);
      if (mkt.seenOrder.length > 30000) {
        const drop = mkt.seenOrder.splice(0, 5000);
        drop.forEach(k => mkt.seenKeys.delete(k));
      }
    }

    /**
     * Injeta um tick externo/sintético APENAS em testes controlados (ou replays externos).
     */
    ingestTickDirect(rawTick) {
      if (!rawTick || !rawTick.symbol) return false;
      this._handleMessage({ msg_type: 'tick', tick: rawTick });
      return true;
    }

    _requestHistoryChunk(symbol, endEpoch, count = 5000) {
      return new Promise((resolve, reject) => {
        const pool = this._getPoolForSymbol(symbol);
        if (!pool || !pool.ws || pool.ws.readyState !== 1) {
          reject(new Error(`WebSocket indisponível para histórico de ${symbol}`));
          return;
        }
        const req_id = ++this.reqSeq;
        const timer = setTimeout(() => {
          this.pendingHistory.delete(req_id);
          reject(new Error(`Timeout ao carregar histórico de ${symbol}`));
        }, 12000);

        this.pendingHistory.set(req_id, { symbol, resolve, reject, timer });
        try {
          pool.ws.send(JSON.stringify({
            ticks_history: symbol,
            end: endEpoch === 'latest' ? 'latest' : Math.floor(Number(endEpoch)),
            count: Math.min(5000, Math.max(1, count)),
            style: 'ticks',
            req_id
          }));
        } catch (err) {
          clearTimeout(timer);
          this.pendingHistory.delete(req_id);
          reject(err);
        }
      });
    }

    /**
     * Busca histórico real na Deriv desde startEpoch até o momento atual,
     * respeitando limites por requisição (5000 ticks), paginação reversa controlada
     * e garantindo ordem cronológica sem duplicados.
     */
    invalidateHistoryCache() {
      this._inflightHistory.clear();
      this.markets.forEach(mkt => {
        mkt.lastFetchAtMs = 0;
        mkt.fetchedStartEpoch = null;
      });
    }

    async fetchHistoricalRange(symbol, startEpoch, maxBatches = 4) {
      const mkt = this.markets.get(symbol);
      if (!mkt) throw new Error(`Mercado desconhecido: ${symbol}`);

      // Reutiliza cache recente se cobrir o mesmo ponto inicial (evita sobrecarga ao adicionar múltiplos robôs)
      if (mkt.replayBuffer?.length && mkt.lastFetchAtMs && (Date.now() - mkt.lastFetchAtMs) < 12000 && Math.abs((mkt.fetchedStartEpoch || 0) - startEpoch) <= 20) {
        const latestEp = mkt.replayBuffer[mkt.replayBuffer.length - 1]?.epoch || 0;
        const extraLive = (mkt.ticks || []).filter(tk => tk.epoch > latestEp);
        return {
          symbol,
          ticks: extraLive.length ? [...mkt.replayBuffer, ...extraLive] : mkt.replayBuffer,
          partial: mkt.historyStatus === 'partial',
          notice: mkt.historyNotice,
          earliestEpoch: mkt.earliestEpoch
        };
      }

      const inflight = this._inflightHistory.get(symbol);
      if (inflight && Math.abs(inflight.startEpoch - startEpoch) <= 20) {
        return inflight.promise;
      }

      const promise = this._executeFetchHistoricalRange(mkt, symbol, startEpoch, maxBatches);
      this._inflightHistory.set(symbol, { startEpoch, promise });
      try {
        return await promise;
      } finally {
        const cur = this._inflightHistory.get(symbol);
        if (cur && cur.promise === promise) this._inflightHistory.delete(symbol);
      }
    }

    async _executeFetchHistoricalRange(mkt, symbol, startEpoch, maxBatches = 4) {
      // Marca imediatamente como a carregar ANTES de abrir/aguardar WS para nenhum tick live furar antes do replay
      mkt.isFetchingHistory = true;
      mkt.historyStatus = 'loading';
      mkt.historyNotice = '';
      mkt.liveBufferDuringReplay = [];

      this.startConnections();
      const pool = this._getPoolForSymbol(symbol);
      if (pool && (!pool.ws || pool.ws.readyState !== 1)) {
        await this._waitForPoolReady(pool, 6500);
      }

      const collected = [];
      const localSeen = new Set();
      let cursorEnd = 'latest';
      let reachedStart = false;
      let hitApiLimit = false;
      let pipSize = mkt.pipSize;

      try {
        for (let batch = 0; batch < maxBatches; batch++) {
          const resp = await this._requestHistoryChunk(symbol, cursorEnd, 5000);
          if (resp.pip_size != null) {
            pipSize = Number(resp.pip_size);
            mkt.pipSize = pipSize;
          }
          const prices = resp.history?.prices || [];
          const times = resp.history?.times || [];
          if (!prices.length || !times.length) {
            hitApiLimit = batch === 0;
            break;
          }

          let minBatchEpoch = Infinity;
          let addedInBatch = 0;
          for (let i = 0; i < prices.length; i++) {
            const p = Number(prices[i]);
            const ep = Number(times[i]);
            if (!Number.isFinite(p) || !Number.isFinite(ep)) continue;
            if (ep < minBatchEpoch) minBatchEpoch = ep;
            if (ep < startEpoch) {
              reachedStart = true;
              continue;
            }
            const k = `${ep}_${p}`;
            if (localSeen.has(k)) continue;
            localSeen.add(k);
            collected.push({
              market: symbol,
              symbol,
              price: p,
              quote: p,
              epoch: ep,
              digit: getLastDigitLocal(p, pipSize),
              pip_size: pipSize,
              tickId: `${symbol}_${k}`,
              isLive: false
            });
            addedInBatch++;
          }

          if (reachedStart || minBatchEpoch <= startEpoch) {
            reachedStart = true;
            break;
          }
          if (prices.length < 4900 || addedInBatch === 0) {
            hitApiLimit = minBatchEpoch > startEpoch;
            break;
          }
          cursorEnd = minBatchEpoch - 1;
          if (batch === maxBatches - 1 && minBatchEpoch > startEpoch) {
            hitApiLimit = true;
          }
        }

        // Ordenar estritamente em ordem cronológica crescente
        collected.sort((a, b) => a.epoch - b.epoch);
        collected.forEach(tk => {
          const k = `${tk.epoch}_${tk.price}`;
          this._recordSeenKey(mkt, k);
        });

        mkt.replayBuffer = collected;
        mkt.lastFetchAtMs = Date.now();
        mkt.fetchedStartEpoch = startEpoch;
        mkt.historyCount = collected.length;
        mkt.earliestEpoch = collected.length ? collected[0].epoch : null;
        mkt.latestHistoryEpoch = collected.length ? collected[collected.length - 1].epoch : null;

        if (collected.length) {
          mkt.ticks = collected.slice(-600);
          const last = collected[collected.length - 1];
          mkt.lastTickEpoch = last.epoch;
          mkt.lastPrice = last.price;
          mkt.lastDigit = last.digit;
        }

        if (!collected.length) {
          mkt.historyStatus = 'partial';
          mkt.historyNotice = `Deriv sem ticks históricos devolvidos para ${mkt.short}; iniciando em tempo real.`;
        } else if (hitApiLimit && mkt.earliestEpoch > startEpoch + 60) {
          mkt.historyStatus = 'partial';
          mkt.historyNotice = `Limite da API Deriv (${collected.length} ticks de ${mkt.short} desde ${formatTime(mkt.earliestEpoch)}). Simulação iniciada com dados reais disponíveis.`;
        } else {
          mkt.historyStatus = 'ready';
          mkt.historyNotice = '';
        }

        return {
          symbol,
          ticks: collected,
          partial: mkt.historyStatus === 'partial',
          notice: mkt.historyNotice,
          earliestEpoch: mkt.earliestEpoch
        };
      } catch (err) {
        mkt.historyStatus = 'error';
        mkt.historyNotice = err.message || `Falha ao obter histórico de ${mkt.short}`;
        return {
          symbol,
          ticks: [],
          partial: true,
          notice: mkt.historyNotice,
          error: mkt.historyNotice
        };
      }
    }

    finishMarketReplay(symbol) {
      const mkt = this.markets.get(symbol);
      if (!mkt) return [];
      mkt.isFetchingHistory = false;
      const queued = mkt.liveBufferDuringReplay.splice(0);
      queued.sort((a, b) => a.epoch - b.epoch);
      return queued;
    }

    _waitForPoolReady(pool, timeoutMs) {
      return new Promise(resolve => {
        if (pool.ws && pool.ws.readyState === 1) {
          resolve(true);
          return;
        }
        let done = false;
        const finish = ok => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        if (!Array.isArray(pool.readyWaiters)) pool.readyWaiters = [];
        pool.readyWaiters.push(finish);
      });
    }

    getMarketSnapshot(symbol) {
      return this.markets.get(symbol) || null;
    }

    getAllMarketSnapshots() {
      return Array.from(this.markets.values());
    }

    getHubHealth() {
      const pools = this.sockets.length;
      const onlinePools = this.sockets.filter(p => p.connected).length;
      const subscribedCount = Array.from(this.markets.values()).filter(m => m.subscribed).length;
      return {
        pools,
        onlinePools,
        subscribedCount,
        totalMarkets: this.markets.size,
        allOnline: pools > 0 && onlinePools === pools
      };
    }
  }

  /**
   * =========================================================================
   * SinaisStrategyAdapter — Integração Fiel ao Motor Existente (Zero Efeitos Colaterais)
   * Adapta estratégias Manuais, JS/IA e Híbridas para execução isolada por mercado.
   * =========================================================================
   */
  function buildEvaluationContext(strategy, marketId, evalObj, ticks, pipSize) {
    const windowSize = Math.max(10, Number(strategy?.digitWindow || 25));
    const windowTicks = ticks.slice(-windowSize);
    const lastDigits = windowTicks.map(t => (t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize)));
    const counts = counts10Local(lastDigits);
    const totalTicks = lastDigits.length;
    const digitFrequencies = {};
    const digitPercentages = [];
    const digitCounts = {};
    for (let d = 0; d <= 9; d++) {
      const pct = totalTicks > 0 ? Number(((counts[d] / totalTicks) * 100).toFixed(2)) : 0;
      digitCounts[d] = counts[d];
      digitFrequencies[d] = pct;
      digitPercentages[d] = pct;
    }

    const valRes = validateParamsLocal(strategy);
    const resolvedParams = valRes.parameters || strategy?.parameterValues || {};
    const baseStake = resolvedParams.stake !== undefined ? Number(resolvedParams.stake) : Number(strategy?.stake || 0.35);

    let hotDigit = 0, hotCount = -1, coldDigit = 0, coldCount = 9999;
    for (let d = 0; d < 10; d++) {
      if (digitCounts[d] > hotCount) { hotCount = digitCounts[d]; hotDigit = d; }
      if (digitCounts[d] < coldCount) { coldCount = digitCounts[d]; coldDigit = d; }
    }
    const evenCount = digitCounts[0] + digitCounts[2] + digitCounts[4] + digitCounts[6] + digitCounts[8];
    const oddCount = digitCounts[1] + digitCounts[3] + digitCounts[5] + digitCounts[7] + digitCounts[9];
    const latestTick = windowTicks[windowTicks.length - 1] || {};
    const latestPrice = Number(latestTick.price || 0);
    const latestDigit = latestTick.digit !== undefined ? Number(latestTick.digit) : getLastDigitLocal(latestPrice, pipSize);

    const singleGraphObj = {
      index: 1,
      graphIndex: 0,
      market: marketId,
      short: evalObj.short || marketId,
      price: latestPrice,
      timestamp: Number(latestTick.epoch || 0),
      lastDigit: latestDigit,
      ticks: windowTicks,
      position: evalObj.pendingPosition ? 'open' : 'none',
      stake: Number(evalObj.martingale?.currentStake || baseStake || 0.35),
      martingale: { ...(evalObj.martingale || {}) },
      digitAnalysis: {
        counts: digitCounts,
        percentages: digitPercentages,
        hotDigit,
        coldDigit,
        evenCount,
        oddCount,
        evenPct: +(evenCount / totalTicks * 100).toFixed(1),
        oddPct: +(oddCount / totalTicks * 100).toFixed(1)
      }
    };

    return {
      market: marketId,
      markets: [marketId],
      graphs: { 1: singleGraphObj },
      tickInterval: windowSize,
      digitPercentages,
      digitFrequencies,
      digitCounts,
      totalTicks,
      ticks: windowTicks,
      lastDigits,
      analysis: {
        market: marketId,
        tickInterval: windowSize,
        ticks: windowTicks,
        digitFrequencies,
        digitPercentages,
        digitCounts,
        totalTicks,
        lastDigits
      },
      balance: Number(evalObj.bankroll.current || 0),
      strategy,
      config: {
        ...(strategy?.config || {}),
        ...resolvedParams,
        baseStake,
        stake: evalObj.martingale.currentStake
      },
      parameters: resolvedParams,
      orders: evalObj.pendingPosition ? [evalObj.pendingPosition] : [],
      positions: evalObj.pendingPosition ? [evalObj.pendingPosition] : [],
      session: {
        profit: Number(evalObj.netProfit || 0),
        trades: evalObj.ops,
        wins: evalObj.wins,
        losses: evalObj.losses
      },
      recovery: evalObj.universalMg
        ? evalObj.universalMg.getSnapshot()
        : (evalObj.parceledMgr
          ? evalObj.parceledMgr.getSnapshot()
          : {
            recoveryActive: Boolean(evalObj.martingale?.recoveryActive),
            recoveryDebt: Number(evalObj.martingale?.recoveryDebt || 0),
            recoveryWins: Number(evalObj.martingale?.recoveryWins || 0),
            recoveryStep: Number(evalObj.martingale?.recoveryStep || 0),
            stages: Number(evalObj.martingale?.mgStages || 2),
            currentStake: Number(evalObj.martingale?.currentStake || baseStake || 0.35)
          }),
      isSimulated: true,
      isSinais: true
    };
  }

  function evaluateHybridDecisionMode(strategy, ticks, pipSize) {
    if (!Array.isArray(ticks) || ticks.length < 15) return null;
    const contract = strategy.contract || { type: 'DIGITOVER', barrier: 1, duration: 1, duration_unit: 't' };
    const contractType = String(contract.type || 'DIGITOVER').toUpperCase();
    const configuredBarrier = (contract.barrier !== undefined && contract.barrier !== null)
      ? Number(contract.barrier)
      : (contractType === 'DIGITUNDER' ? 7 : (contractType === 'DIGITOVER' ? 1 : 5));
    const counts = new Array(10).fill(0);
    const recent = ticks.slice(-25);
    const digits = recent.map(t => (t.digit !== undefined ? Number(t.digit) : getLastDigitLocal(t.price, pipSize)));
    digits.forEach(d => { if (d >= 0 && d <= 9) counts[d]++; });
    const totalTicks = Math.max(1, recent.length);
    const lastDigit = digits[digits.length - 1];
    const prevDigit = digits[digits.length - 2];

    if (contractType === 'DIGITOVER') {
      let winningTicks = 0;
      for (let d = configuredBarrier + 1; d <= 9; d++) winningTicks += counts[d];
      const winPct = Math.round((winningTicks / totalTicks) * 100);
      const baseProb = ((9 - configuredBarrier) / 10) * 100;
      const edgeReq = Math.min(92, Math.max(58, Math.round(baseProb + 8)));
      const recent5Wins = digits.slice(-5).filter(d => d > configuredBarrier).length;
      const isPullbackBounce = winPct >= Math.max(45, baseProb - 4) && lastDigit <= configuredBarrier && prevDigit > configuredBarrier;
      if ((winPct >= edgeReq && recent5Wins >= 4) || isPullbackBounce) {
        return { contract_type: contractType, barrier: configuredBarrier, reason: `Over ${configuredBarrier} (${winPct}% · gatilho seletivo)` };
      }
      return null;
    }
    if (contractType === 'DIGITUNDER') {
      let winningTicks = 0;
      for (let d = 0; d < configuredBarrier; d++) winningTicks += counts[d];
      const winPct = Math.round((winningTicks / totalTicks) * 100);
      const baseProb = (configuredBarrier / 10) * 100;
      const edgeReq = Math.min(92, Math.max(58, Math.round(baseProb + 8)));
      const recent5Wins = digits.slice(-5).filter(d => d < configuredBarrier).length;
      const isPullbackBounce = winPct >= Math.max(45, baseProb - 4) && lastDigit >= configuredBarrier && prevDigit < configuredBarrier;
      if ((winPct >= edgeReq && recent5Wins >= 4) || isPullbackBounce) {
        return { contract_type: contractType, barrier: configuredBarrier, reason: `Under ${configuredBarrier} (${winPct}% · gatilho seletivo)` };
      }
      return null;
    }
    if (contractType === 'DIGITDIFF') {
      let minDigit = 0, minCount = 999;
      for (let d = 0; d < 10; d++) {
        if (counts[d] < minCount) { minCount = counts[d]; minDigit = d; }
      }
      const targetD = strategy.decisionMode === 'coldest_digit' ? minDigit : configuredBarrier;
      if (counts[targetD] <= Math.floor(totalTicks * 0.08) && lastDigit !== targetD) {
        return { contract_type: contractType, barrier: targetD, reason: `Dígito frio ${targetD} (${counts[targetD]}/${totalTicks})` };
      }
      return null;
    }
    if (contractType === 'DIGITMATCH') {
      let maxDigit = 0, maxCount = -1;
      for (let d = 0; d < 10; d++) {
        if (counts[d] > maxCount) { maxCount = counts[d]; maxDigit = d; }
      }
      const targetD = strategy.decisionMode === 'hot_digit' ? maxDigit : configuredBarrier;
      if (counts[targetD] >= Math.max(4, Math.ceil(totalTicks * 0.20))) {
        return { contract_type: contractType, barrier: targetD, reason: `Dígito quente ${targetD} (${counts[targetD]}/${totalTicks})` };
      }
      return null;
    }
    if (contractType === 'DIGITEVEN') {
      const evens = counts[0] + counts[2] + counts[4] + counts[6] + counts[8];
      const pct = Math.round((evens / totalTicks) * 100);
      if (pct >= 58) return { contract_type: 'DIGITEVEN', reason: `Pares ${pct}%` };
      return null;
    }
    if (contractType === 'DIGITODD') {
      const odds = counts[1] + counts[3] + counts[5] + counts[7] + counts[9];
      const pct = Math.round((odds / totalTicks) * 100);
      if (pct >= 58) return { contract_type: 'DIGITODD', reason: `Ímpares ${pct}%` };
      return null;
    }
    if (contractType === 'CALL' || contractType === 'PUT') {
      const first = recent[0]?.price || recent[recent.length - 1].price;
      const mid = recent[Math.max(0, recent.length - 4)]?.price || first;
      const last = recent[recent.length - 1].price;
      if (contractType === 'CALL' && last > first && last > mid) return { contract_type: 'CALL', reason: 'Tendência alta confirmada' };
      if (contractType === 'PUT' && last < first && last < mid) return { contract_type: 'PUT', reason: 'Tendência baixa confirmada' };
    }
    return null;
  }

  /**
   * Calcula liquidação de contrato exatamente pelas regras reais do motor principal.
   */
  function settleContractOutcome(contractType, barrier, entryTick, exitTick, pipSize) {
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

  /**
   * =========================================================================
   * SinaisRobot — Entidade Independente por Slot (Banca $100 USD + 10 Volatilidades)
   * =========================================================================
   */
  function normalizePickerMgConfig(rawCfg) {
    if (!rawCfg || typeof rawCfg !== 'object') return { type: 'strategy_default', stages: 2 };
    const t = String(rawCfg.type || 'strategy_default');
    const tLow = t.toLowerCase();
    let type = 'strategy_default';
    if (t.startsWith('lib:') || t.startsWith('ai:')) {
      type = t;
    } else if (['strategy_default', 'parcels', 'classic', 'none', 'target_recovery', 'accumulated_recovery', 'fibonacci', 'anti', 'custom', 'custom_formula'].includes(tLow)) {
      type = tLow;
    }
    const rawStages = Math.round(Number(rawCfg.stages ?? rawCfg.parts ?? 2));
    const stages = (Number.isFinite(rawStages) && rawStages >= 2) ? Math.min(20, rawStages) : 2;
    const rawFactor = Number(rawCfg.factor ?? rawCfg.mgFactor);
    const out = { type, stages };
    if (Number.isFinite(rawFactor) && rawFactor > 1) out.factor = +rawFactor.toFixed(4);
    if (rawCfg.sequence) out.sequence = rawCfg.sequence;
    if (rawCfg.formula) out.formula = rawCfg.formula;
    return out;
  }

  function resolveUniversalMethodForSinais(strategy, fin) {
    const um = window.UniversalMartingale;
    if (!um) return null;
    const t = String(fin.mgType || 'none');
    if (t.startsWith('lib:') || t.startsWith('ai:')) {
      const lid = t.startsWith('lib:') ? t.slice(4) : t.slice(3);
      return um.library.getById(lid) || um.normalizeMethodConfig({ type: 'none' });
    }
    if (t === 'parcels') return um.normalizeMethodConfig({ type: 'parceled', stages: fin.mgStages });
    if (t === 'classic') return um.normalizeMethodConfig({ type: 'multiplier', factor: fin.mgFactor });
    if (t === 'target_recovery') return um.normalizeMethodConfig({ type: 'target_recovery', recoveryPct: 100 });
    if (t === 'accumulated_recovery') return um.normalizeMethodConfig({ type: 'accumulated_recovery', recoveryPct: 100, targetProfitPct: 20 });
    if (t === 'fibonacci') return um.normalizeMethodConfig({ type: 'fibonacci' });
    if (t === 'anti') return um.normalizeMethodConfig({ type: 'anti', factor: fin.mgFactor });
    if (t === 'custom') return um.normalizeMethodConfig({ type: 'sequence', sequence: fin.mgSequence || '1,2,3,5,8' });
    if (t === 'custom_formula') return um.normalizeMethodConfig({ type: 'custom_formula', formula: fin.mgFormula || 'baseStake' });
    if (t === 'strategy' || fin.useInternalMartingale) return um.extractStrategyMartingaleConfig(strategy);
    return um.normalizeMethodConfig({ type: 'none' });
  }

  function resolveBaseFinancialConfig(strategy, mgOverride) {
    const valRes = validateParamsLocal(strategy);
    const params = valRes.parameters || {};
    const risk = strategy?.risk || {};
    const stratMg = strategy?.config?.management?.martingale || strategy?.management?.martingale || {};
    const baseStake = Math.max(0.35, Number(params.stake ?? strategy?.stake ?? 0.35) || 0.35);
    const maxStake = Math.max(baseStake, Number(risk.maxStake ?? params.maxStake ?? 50) || 50);
    let mgFactor = Number(params.martingale ?? risk.martingale ?? 1);
    const stratMgTypeRaw = String(stratMg.type || stratMg.style || risk.martingaleType || '').toLowerCase();
    const stratStagesRaw = Math.round(Number(stratMg.stages ?? stratMg.parts ?? params.stages ?? risk.martingaleStages ?? 2));
    const stratStages = (Number.isFinite(stratStagesRaw) && stratStagesRaw >= 2) ? Math.min(20, stratStagesRaw) : 2;
    const override = normalizePickerMgConfig(mgOverride);
    const overrideActive = override.type !== 'strategy_default';

    let useInternal = isInternalMg(strategy);
    let mgType = useInternal ? 'strategy' : (mgFactor > 1 ? 'classic' : 'none');
    let mgStages = stratStages;

    if (overrideActive) {
      useInternal = false;
      mgType = override.type;
      if (override.factor && override.factor > 1) {
        mgFactor = override.factor;
      }
      if (override.type === 'parcels') {
        mgStages = override.stages;
      } else if (override.type.startsWith('lib:') && window.UniversalMartingale?.library) {
        const libCfg = window.UniversalMartingale.library.getById(override.type.slice(4));
        if (libCfg?.type === 'parceled') mgStages = libCfg.stages || 2;
      }
    } else if (stratMgTypeRaw === 'parcels' || stratMgTypeRaw === 'parcelado' || stratMgTypeRaw === 'parceled') {
      mgType = 'parcels';
      mgStages = stratStages;
    }

    return {
      baseStake: +baseStake.toFixed(2),
      maxStake: +maxStake.toFixed(2),
      useInternalMartingale: useInternal,
      mgType,
      mgStages,
      mgFactor: mgFactor > 1 ? mgFactor : 2.0,
      mgSequence: override.sequence || stratMg.sequence,
      mgFormula: override.formula || stratMg.formula,
      mgOverrideActive: overrideActive
    };
  }

  function createMarketEvalState(strategy, marketDef, initialBankroll = INITIAL_BANKROLL, mgConfig = null) {
    const fin = resolveBaseFinancialConfig(strategy, mgConfig);
    const startBankroll = Math.max(1, Number(initialBankroll) || INITIAL_BANKROLL);
    const um = window.UniversalMartingale;
    const umCfg = um ? resolveUniversalMethodForSinais(strategy, fin) : null;
    const useUniversal = Boolean(um && umCfg && !fin.useInternalMartingale);
    const universalMg = useUniversal
      ? new um.UniversalMartingaleInstance({
        instanceKey: `sinais_mkt::${strategy?.id || 's'}::${marketDef.id}`,
        screen: 'sinais',
        instanceId: strategy?.id || 's',
        market: marketDef.id,
        mode: fin.mgType === 'none' ? 'none' : ((fin.mgType.startsWith('lib:') || fin.mgType.startsWith('ai:')) ? 'library' : 'library'),
        baseStake: fin.baseStake,
        maxStake: fin.maxStake,
        config: umCfg,
        autoPersist: false
      })
      : null;
    const parceledMgr = universalMg?._parceledMgr || ((window.ParceledMartingaleManager && fin.mgType === 'parcels')
      ? new window.ParceledMartingaleManager({
        baseStake: fin.baseStake,
        stages: fin.mgStages,
        maxStake: fin.maxStake
      })
      : null);
    return {
      marketId: marketDef.id,
      short: marketDef.short,
      name: marketDef.name,
      pipSize: marketDef.pip,
      ticks: [],
      ops: 0,
      wins: 0,
      losses: 0,
      netProfit: 0,
      accumulatedProfit: 0,
      accumulatedLoss: 0,
      curWinStreak: 0,
      curLossStreak: 0,
      maxWinStreak: 0,
      maxLossStreak: 0,
      recentOutcomes: [], // últimos 12 resultados (true/false)
      bankroll: {
        initial: startBankroll,
        current: startBankroll,
        cycle: 1,
        resetCount: 0,
        lastResetReason: null
      },
      martingale: {
        ...fin,
        lossStreak: 0,
        currentStake: fin.baseStake,
        recoveryActive: false,
        recoveryDebt: 0,
        recoveryWins: 0,
        recoveryStep: 0
      },
      universalMg,
      parceledMgr,
      pendingPosition: null,
      signalQueue: null,
      lastTradeEpoch: 0,
      lastProcessedEpoch: 0,
      currentTickEpoch: 0,
      pausedUntilEpoch: 0,
      sandbox: null,
      sandboxFailed: false,
      lastSignal: '—',
      lastOperation: '—',
      lastResult: null,
      lastEntryEpoch: null,
      equityCurve: [startBankroll],
      ticksAnalyzed: 0,
      tradesLog: [], // histórico recente desse mercado (últimos 60)
      pendingTickOutcomes: []
    };
  }

  function computeMarketScore(evalObj) {
    const ops = evalObj.ops || 0;
    if (ops === 0) return -9999;
    const baseInit = Math.max(1, evalObj.bankroll?.initial || INITIAL_BANKROLL);
    const winRate = (evalObj.wins / ops) * 100;
    const sampleWeight = Math.min(1, ops / MIN_MARKET_SAMPLES);
    const volumeBonus = Math.min(10, Math.log2(ops + 1) * 2.4);
    const profitFactor = Math.max(-40, Math.min(40, (evalObj.netProfit / baseInit) * 35));
    const recent = evalObj.recentOutcomes || [];
    const recentWr = recent.length ? (recent.filter(Boolean).length / recent.length) * 100 : winRate;
    const lossStreakPenalty = Math.min(25, (evalObj.maxLossStreak || 0) * 3.2);
    const winStreakBonus = Math.min(12, (evalObj.maxWinStreak || 0) * 1.5);
    const resetPenalty = (evalObj.bankroll?.resetCount || 0) * 18;

    const baseScore = (winRate * 0.55) + (recentWr * 0.25) + profitFactor + volumeBonus + winStreakBonus - lossStreakPenalty - resetPenalty;
    const qualifiedMultiplier = ops >= MIN_MARKET_SAMPLES ? 1 : 0.35 * sampleWeight;
    return Number((baseScore * qualifiedMultiplier).toFixed(2));
  }

  class SinaisRobot {
    constructor(opts) {
      this.id = opts.id || ('sin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6));
      this.strategyId = opts.strategyId;
      this.strategySnapshot = JSON.parse(JSON.stringify(opts.strategy));
      this.onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
      this.startedAtMs = opts.startedAtMs || Date.now();
      this.paused = Boolean(opts.paused);
      this.completed = Boolean(opts.completed);

      this.initialBankroll = Math.max(1, +Number(opts.initialBankroll ?? opts.bankroll?.initial ?? INITIAL_BANKROLL).toFixed(2) || INITIAL_BANKROLL);
      this.marketMode = opts.marketMode === 'manual' ? 'manual' : 'auto';
      this.lockedMarket = this.marketMode === 'manual' ? (opts.lockedMarket || opts.selectedMarket || null) : null;
      this.selectedMarket = this.lockedMarket || opts.selectedMarket || this.strategySnapshot.market || '1HZ100V';
      this.bestMarketQualified = Boolean(opts.bestMarketQualified) || this.marketMode === 'manual';

      this.endConfig = normalizeEndConfig(opts.endConfig);
      this.windowStartEpoch = opts.windowStartEpoch || null;
      this.windowEndEpoch = opts.windowEndEpoch || null;
      this.mgConfig = opts.mgConfig ? normalizePickerMgConfig(opts.mgConfig) : null;

      this.status = this.completed ? 'CONCLUÍDO' : (this.paused ? 'PAUSADO' : 'A ANALISAR');

      const fin = resolveBaseFinancialConfig(this.strategySnapshot, this.mgConfig);
      this.bankroll = opts.bankroll ? {
        initial: this.initialBankroll,
        current: +Number(opts.bankroll.current ?? this.initialBankroll).toFixed(2),
        cycle: opts.bankroll.cycle || 1,
        resetCount: opts.bankroll.resetCount || 0,
        accumulatedProfit: +Number(opts.bankroll.accumulatedProfit || 0).toFixed(2),
        accumulatedLoss: +Number(opts.bankroll.accumulatedLoss || 0).toFixed(2),
        lastResetAt: opts.bankroll.lastResetAt || null,
        baseStake: opts.bankroll.baseStake || fin.baseStake,
        maxStake: opts.bankroll.maxStake || fin.maxStake
      } : {
        initial: this.initialBankroll,
        current: this.initialBankroll,
        cycle: 1,
        resetCount: 0,
        accumulatedProfit: 0,
        accumulatedLoss: 0,
        lastResetAt: null,
        baseStake: fin.baseStake,
        maxStake: fin.maxStake
      };
      this.martingale = opts.martingale ? {
        ...fin,
        ...opts.martingale,
        mgType: opts.martingale.mgType || fin.mgType,
        mgStages: opts.martingale.mgStages || fin.mgStages
      } : {
        ...fin,
        lossStreak: 0,
        currentStake: fin.baseStake,
        recoveryActive: false,
        recoveryDebt: 0,
        recoveryWins: 0,
        recoveryStep: 0
      };
      const um = window.UniversalMartingale;
      const umCfg = um ? resolveUniversalMethodForSinais(this.strategySnapshot, this.martingale) : null;
      const useUnivPrimary = Boolean(um && umCfg && !this.martingale.useInternalMartingale);
      this.universalMg = useUnivPrimary
        ? new um.UniversalMartingaleInstance({
          instanceKey: `sinais::${this.id}::PRIMARY`,
          screen: 'sinais',
          instanceId: this.id,
          market: 'PRIMARY',
          mode: this.martingale.mgType === 'none' ? 'none' : 'library',
          baseStake: this.martingale.baseStake,
          maxStake: this.martingale.maxStake,
          config: umCfg,
          state: opts.universalMgState || undefined
        })
        : null;
      this.parceledMgr = this.universalMg?._parceledMgr || ((window.ParceledMartingaleManager && this.martingale.mgType === 'parcels')
        ? new window.ParceledMartingaleManager({
          baseStake: this.martingale.baseStake,
          stages: this.martingale.mgStages,
          maxStake: this.martingale.maxStake,
          state: opts.parceledState || undefined
        })
        : null);
      if (this.universalMg) {
        const snap = this.universalMg.getSnapshot();
        this.martingale.currentStake = snap.currentStake;
        this.martingale.recoveryActive = snap.recoveryActive;
        this.martingale.recoveryDebt = snap.recoveryDebt;
        this.martingale.recoveryWins = snap.recoveryWins;
        this.martingale.recoveryStep = snap.recoveryStep;
        this.martingale.lossStreak = snap.lossStreak;
      } else if (this.parceledMgr) {
        const snap = this.parceledMgr.getSnapshot();
        this.martingale.currentStake = snap.currentStake;
        this.martingale.recoveryActive = snap.recoveryActive;
        this.martingale.recoveryDebt = snap.recoveryDebt;
        this.martingale.recoveryWins = snap.recoveryWins;
        this.martingale.recoveryStep = snap.recoveryStep;
        this.martingale.lossStreak = snap.lossStreak;
      }
      this.processedTradeIds = new Set(Array.isArray(opts.processedTradeIds) ? opts.processedTradeIds : []);

      this.ops = opts.ops || 0;
      this.wins = opts.wins || 0;
      this.losses = opts.losses || 0;
      this.netProfit = opts.netProfit || 0;
      this.curWinStreak = opts.curWinStreak || 0;
      this.curLossStreak = opts.curLossStreak || 0;
      this.maxWinStreak = opts.maxWinStreak || 0;
      this.maxLossStreak = opts.maxLossStreak || 0;

      this.lastSignal = opts.lastSignal || 'Aguardando sinal';
      this.lastOperation = opts.lastOperation || '—';
      this.lastResult = opts.lastResult || null; // { win: boolean, profit: number, stake: number, marketShort: string, contract: string, epoch: number }
      this.lastEntryEpoch = opts.lastEntryEpoch || null;
      this.nextAnalysisText = this.completed
        ? `Análise concluída (${formatTime(this.windowEndEpoch)})`
        : (this.paused
          ? 'Pausado pelo utilizador'
          : (this.marketMode === 'manual' ? `Focado exclusivamente em ${this.selectedMarket}` : 'Analisando todos os 10 mercados'));
      this.resetBanner = opts.resetBanner || null;
      this.equityCurve = Array.isArray(opts.equityCurve) && opts.equityCurve.length ? opts.equityCurve : [this.initialBankroll];
      this.history = Array.isArray(opts.history) ? opts.history : [];
      this.periodArchives = Array.isArray(opts.periodArchives) ? opts.periodArchives : [];

      this.marketEvals = {};
      this.initMarketEvals(opts.restoredMarketSummaries);
    }

    initMarketEvals(restoredSummaries) {
      this.stopSandboxes();
      this.marketEvals = {};
      const defs = getMarketsDef();
      defs.forEach(m => {
        if (window.DerivTickOutcomeMatcher) {
          window.DerivTickOutcomeMatcher.resetSession(`sinais_${this.id}`, m.id);
        }
        const ev = createMarketEvalState(this.strategySnapshot, m, this.initialBankroll, this.mgConfig);
        const saved = restoredSummaries?.[m.id];
        if (saved) {
          ev.ops = saved.ops || 0;
          ev.wins = saved.wins || 0;
          ev.losses = saved.losses || 0;
          ev.netProfit = saved.netProfit || 0;
          ev.maxWinStreak = saved.maxWinStreak || 0;
          ev.maxLossStreak = saved.maxLossStreak || 0;
          ev.bankroll.current = saved.bankrollCurrent ?? this.initialBankroll;
          ev.bankroll.cycle = saved.cycle ?? 1;
          ev.bankroll.resetCount = saved.resetCount ?? 0;
          if (saved.parceledState && ev.parceledMgr) {
            ev.parceledMgr.restoreState(saved.parceledState);
            const snap = ev.parceledMgr.getSnapshot();
            ev.martingale.currentStake = snap.currentStake;
            ev.martingale.recoveryActive = snap.recoveryActive;
            ev.martingale.recoveryDebt = snap.recoveryDebt;
            ev.martingale.recoveryWins = snap.recoveryWins;
            ev.martingale.recoveryStep = snap.recoveryStep;
            ev.martingale.lossStreak = snap.lossStreak;
          }
        }
        this.marketEvals[m.id] = ev;
      });
    }

    stopSandboxes() {
      Object.values(this.marketEvals || {}).forEach(ev => {
        if (ev.sandbox && typeof ev.sandbox.onStop === 'function') {
          try {
            ev.sandbox.onStop({
              market: ev.marketId,
              balance: ev.bankroll.current,
              session: { profit: ev.netProfit, trades: ev.ops, wins: ev.wins, losses: ev.losses },
              isSimulated: true,
              isSinais: true
            });
          } catch (_) {}
        }
        ev.sandbox = null;
      });
    }

    _ensureSandbox(ev, ticks) {
      if (ev.sandbox || ev.sandboxFailed) return ev.sandbox;
      const code = this.strategySnapshot.code || this.strategySnapshot.script?.code;
      if (!code || typeof window.buildUnifiedStrategySandbox !== 'function') return null;
      try {
        const inst = window.buildUnifiedStrategySandbox(code, {
          name: this.strategySnapshot.name,
          market: ev.marketId,
          silent: true,
          stake: ev.martingale?.baseStake,
          maxStake: ev.martingale?.maxStake,
          stages: ev.martingale?.mgStages || 2,
          forceParceled: ev.martingale?.mgType === 'parcels',
          isMgOverridden: () => {
            const mt = this.mgConfig?.type || ev.martingale?.mgType || 'strategy_default';
            return Boolean(mt && mt !== 'strategy_default' && mt !== 'strategy');
          },
          hasOpenPosition: () => Boolean(ev.pendingPosition),
          getPayoutRatio: () => resolvePayoutRatioLocal(this.strategySnapshot, ev.marketId, this.strategySnapshot.contract),
          getNowMs: () => (ev.currentTickEpoch ? ev.currentTickEpoch * 1000 : Date.now())
        });
        const ctx = buildEvaluationContext(this.strategySnapshot, ev.marketId, ev, ticks, ev.pipSize);
        if (typeof inst.onStart === 'function') inst.onStart(ctx);
        ev.sandbox = inst;
        return inst;
      } catch (err) {
        ev.sandboxFailed = true;
        return null;
      }
    }

    _computeNextExternalStake(mgState) {
      if (mgState.useInternalMartingale || mgState.mgType === 'none' || mgState.lossStreak <= 0) {
        return mgState.baseStake;
      }
      const next = mgState.baseStake * Math.pow(Math.max(1, mgState.mgFactor), mgState.lossStreak);
      return +Math.min(mgState.maxStake, Math.max(0.35, next)).toFixed(2);
    }

    _resetSandboxFinancialSequence(ev) {
      if (!ev) return;
      if (ev.sandbox && typeof ev.sandbox.onStart === 'function') {
        try {
          const ctx = buildEvaluationContext(this.strategySnapshot, ev.marketId, ev, ev.ticks, ev.pipSize);
          ev.sandbox.onStart(ctx);
        } catch (_) {}
      }
    }

    _checkAndAutoResetBankroll(bankrollObj, mgObj, requiredStake, statsSource, epochSec, marketShort, isPrimaryLedger) {
      if (bankrollObj.current > 0 && bankrollObj.current >= requiredStake) return false;

      const resetTarget = Math.max(1, Number(bankrollObj.initial || this.initialBankroll || INITIAL_BANKROLL));
      const balanceBefore = +Number(bankrollObj.current).toFixed(2);
      const prevCycle = bankrollObj.cycle || 1;
      bankrollObj.cycle = prevCycle + 1;
      bankrollObj.resetCount = (bankrollObj.resetCount || 0) + 1;
      bankrollObj.current = resetTarget;
      bankrollObj.lastResetAt = epochSec || Math.floor(Date.now() / 1000);

      // Reinicia gestão de martingale deste ciclo
      mgObj.lossStreak = 0;
      mgObj.currentStake = mgObj.baseStake;
      mgObj.recoveryActive = false;
      mgObj.recoveryDebt = 0;
      mgObj.recoveryWins = 0;
      mgObj.recoveryStep = 0;
      if (isPrimaryLedger && this.universalMg) {
        this.universalMg.reset();
      } else if (!isPrimaryLedger && statsSource?.universalMg) {
        statsSource.universalMg.reset();
      }
      if (isPrimaryLedger && this.parceledMgr) {
        this.parceledMgr.reset();
      } else if (!isPrimaryLedger && statsSource?.parceledMgr) {
        statsSource.parceledMgr.reset();
      }

      if (!isPrimaryLedger && statsSource && statsSource.sandbox) {
        this._resetSandboxFinancialSequence(statsSource);
      }

      if (isPrimaryLedger) {
        const activeEv = this.marketEvals[this.selectedMarket];
        if (activeEv) this._resetSandboxFinancialSequence(activeEv);

        const msg = `Banca insuficiente ($${balanceBefore.toFixed(2)} < $${Number(requiredStake).toFixed(2)}). Ciclo #${prevCycle} encerrado → Banca reiniciada para $${resetTarget.toFixed(2)} USD.`;
        this.resetBanner = {
          cycle: bankrollObj.cycle,
          resetCount: bankrollObj.resetCount,
          balanceBefore,
          time: formatTime(bankrollObj.lastResetAt),
          message: msg
        };
        const evtItem = {
          kind: 'BANKROLL_RESET',
          epoch: bankrollObj.lastResetAt,
          time: formatTime(bankrollObj.lastResetAt),
          market: marketShort || '—',
          contract: 'RESET BANCA',
          stake: requiredStake,
          profit: 0,
          win: null,
          cycle: bankrollObj.cycle,
          balanceBefore,
          balanceAfter: resetTarget,
          message: msg
        };
        this.history.unshift(evtItem);
        if (this.history.length > 250) this.history.pop();
        this.equityCurve.push(resetTarget);
        if (this.equityCurve.length > 80) this.equityCurve.shift();

        if (this.onEvent) {
          this.onEvent({
            kind: 'BANKROLL_RESET',
            robotId: this.id,
            strategyName: this.strategySnapshot.name,
            market: marketShort || '—',
            contract: `RESET BANCA ($${balanceBefore.toFixed(2)} → $${resetTarget.toFixed(0)})`,
            stake: requiredStake,
            profit: 0,
            win: null,
            cycle: bankrollObj.cycle,
            message: msg
          });
        }
      }
      return true;
    }

    finalizeWindowIfElapsed(nowEpochSec) {
      if (!this.windowEndEpoch) return false;
      const refNow = Number.isFinite(nowEpochSec) ? nowEpochSec : Math.floor(Date.now() / 1000);
      if (refNow < this.windowEndEpoch) return false;

      const activeEv = this.marketEvals[this.selectedMarket];
      if (activeEv && activeEv.pendingPosition && refNow < this.windowEndEpoch + 5) {
        return false;
      }

      if (!this.completed) {
        // Devolve eventual stake retida em posição pendente sem tick de encerramento dentro da janela
        Object.values(this.marketEvals).forEach(ev => {
          if (ev.pendingPosition) {
            ev.bankroll.current = +(ev.bankroll.current + ev.pendingPosition.stake).toFixed(2);
            if (ev.marketId === this.selectedMarket) {
              this.bankroll.current = +ev.bankroll.current.toFixed(2);
            }
            ev.pendingPosition = null;
          }
        });
        this.completed = true;
        this.status = 'CONCLUÍDO';
        this.nextAnalysisText = `Análise concluída (${formatTime(this.windowStartEpoch)} → ${formatTime(this.windowEndEpoch)})`;
        this.stopSandboxes();
      }
      return true;
    }

    /**
     * Processa exatamente 1 tick isolado de um mercado específico.
     */
    processTick(tick, opts = {}) {
      const symbol = tick.market || tick.symbol;
      if (this.marketMode === 'manual' && this.lockedMarket && symbol !== this.lockedMarket) {
        return { settledTrade: null };
      }
      if (this.completed) return { settledTrade: null };

      const ev = this.marketEvals[symbol];
      if (!ev) return null;

      // Garante ordem estritamente cronológica e evita tick repetido por mercado
      if (ev.lastProcessedEpoch && tick.epoch < ev.lastProcessedEpoch) return null;
      if (ev.ticks.length) {
        const prev = ev.ticks[ev.ticks.length - 1];
        if (prev.epoch === tick.epoch && Math.abs(prev.price - tick.price) < 1e-9) return null;
      }

      const pastWindowLimit = Boolean(this.windowEndEpoch && tick.epoch > this.windowEndEpoch);
      if (pastWindowLimit && !ev.pendingPosition) {
        if (!opts.replayBatch) {
          this.finalizeWindowIfElapsed(tick.epoch);
        }
        return { settledTrade: null };
      }

      ev.lastProcessedEpoch = tick.epoch;
      ev.currentTickEpoch = tick.epoch;
      if (tick.pip_size != null) ev.pipSize = Number(tick.pip_size);
      const digit = tick.digit !== undefined ? tick.digit : getLastDigitLocal(tick.price, ev.pipSize);
      const normTick = {
        market: symbol,
        symbol,
        price: Number(tick.price),
        quote: Number(tick.price),
        epoch: Number(tick.epoch),
        digit,
        pip_size: ev.pipSize,
        tickId: tick.tickId || `${symbol}_${tick.epoch}_${tick.price}`,
        outcome: null
      };

      const matcher = window.DerivTickOutcomeMatcher;
      const scope = `sinais_${this.id}`;
      if (!Array.isArray(ev.pendingTickOutcomes)) ev.pendingTickOutcomes = [];
      if (matcher) {
        matcher.applyPendingToTick({
          scope,
          sessionId: matcher.getSessionId(scope, symbol),
          marketId: symbol,
          tick: normTick,
          pendingQueue: ev.pendingTickOutcomes
        });
      }

      ev.ticks.push(normTick);
      if (ev.ticks.length > 300) ev.ticks.shift();
      ev.ticksAnalyzed++;

      let settledTrade = null;

      // 1. Liquida posição aberta neste mercado (mesmo se o robô tiver sido pausado enquanto estava aberta!)
      if (ev.pendingPosition) {
        const pos = ev.pendingPosition;
        if (normTick.tickId !== pos.entryTickId && normTick.epoch >= pos.entryEpoch) {
          pos.remaining--;
          if (pos.remaining <= 0) {
            ev.pendingPosition = null;
            const win = settleContractOutcome(pos.contractType, pos.barrier, pos.entryTick, normTick, ev.pipSize);
            const payout = pos.payout;
            const pl = +(win ? payout - pos.stake : -pos.stake).toFixed(2);
            const tradeId = `sin_${this.id}_${symbol}_${pos.entryTick?.epoch || 0}_${normTick.epoch}`;
            if (win) ev.bankroll.current = +(ev.bankroll.current + payout).toFixed(2);

            if (matcher) {
              matcher.matchOrQueue({
                scope,
                sessionId: matcher.getSessionId(scope, symbol),
                contractId: tradeId,
                marketId: symbol,
                ticks: ev.ticks,
                settlement: { tickId: normTick.tickId, epoch: normTick.epoch, price: normTick.price },
                entryEpoch: Number(pos.entryTick?.epoch || 0),
                win,
                pendingQueue: ev.pendingTickOutcomes,
                createIfMissing: true,
                pipSize: ev.pipSize,
                maxTicks: 300
              });
            } else {
              normTick.outcome = win ? 'win' : 'loss';
            }

            ev.ops++;
            ev.netProfit = +(ev.netProfit + pl).toFixed(2);
            if (win) {
              ev.wins++;
              ev.accumulatedProfit = +(ev.accumulatedProfit + pl).toFixed(2);
              ev.curWinStreak++;
              ev.curLossStreak = 0;
              if (ev.curWinStreak > ev.maxWinStreak) ev.maxWinStreak = ev.curWinStreak;
            } else {
              ev.losses++;
              ev.accumulatedLoss = +(ev.accumulatedLoss + Math.abs(pl)).toFixed(2);
              ev.curLossStreak++;
              ev.curWinStreak = 0;
              if (ev.curLossStreak > ev.maxLossStreak) ev.maxLossStreak = ev.curLossStreak;
            }

            if (ev.universalMg) {
              const snap = ev.universalMg.recordTrade({
                tradeId,
                win,
                stake: pos.stake,
                profit: pl,
                payout,
                payoutRatio: pos.payoutRatio
              }, { maxStake: ev.martingale.maxStake, payoutRatio: pos.payoutRatio });
              ev.martingale.lossStreak = snap.lossStreak;
              ev.martingale.currentStake = snap.currentStake;
              ev.martingale.recoveryActive = snap.recoveryActive;
              ev.martingale.recoveryDebt = snap.recoveryDebt;
              ev.martingale.recoveryWins = snap.recoveryWins;
              ev.martingale.recoveryStep = snap.recoveryStep;
            } else if (ev.martingale.mgType === 'parcels' && ev.parceledMgr) {
              const snap = ev.parceledMgr.recordTrade({
                tradeId,
                win,
                stake: pos.stake,
                profit: pl,
                payout,
                payoutRatio: pos.payoutRatio
              });
              ev.martingale.lossStreak = snap.lossStreak;
              ev.martingale.currentStake = snap.currentStake;
              ev.martingale.recoveryActive = snap.recoveryActive;
              ev.martingale.recoveryDebt = snap.recoveryDebt;
              ev.martingale.recoveryWins = snap.recoveryWins;
              ev.martingale.recoveryStep = snap.recoveryStep;
            } else if (win) {
              ev.martingale.lossStreak = 0;
              ev.martingale.currentStake = ev.martingale.baseStake;
            } else {
              ev.martingale.lossStreak++;
              ev.martingale.currentStake = this._computeNextExternalStake(ev.martingale);
            }
            ev.recentOutcomes.push(win);
            if (ev.recentOutcomes.length > 12) ev.recentOutcomes.shift();

            const cLabel = formatContract({ type: pos.contractType, barrier: pos.barrier });
            ev.lastResult = {
              win,
              profit: pl,
              stake: pos.stake,
              marketShort: ev.short,
              contract: cLabel,
              epoch: normTick.epoch,
              digit
            };
            ev.lastOperation = `${cLabel} (${ev.short})`;
            ev.equityCurve.push(ev.bankroll.current);
            if (ev.equityCurve.length > 60) ev.equityCurve.shift();

            // Verificar auto-reset na avaliação desse mercado
            this._checkAndAutoResetBankroll(ev.bankroll, ev.martingale, ev.martingale.currentStake, ev, normTick.epoch, ev.short, false);

            // Notifica onTrade no sandbox isolado desse mercado
            if (ev.sandbox && typeof ev.sandbox.onTrade === 'function') {
              try {
                const ctx = buildEvaluationContext(this.strategySnapshot, symbol, ev, ev.ticks, ev.pipSize);
                ev.sandbox.onTrade({
                  contractId: tradeId,
                  market: symbol,
                  profit: pl,
                  win,
                  payout,
                  payoutRatio: pos.payoutRatio,
                  stake: pos.stake,
                  contract: { type: pos.contractType, barrier: pos.barrier }
                }, ctx);
              } catch (_) {}
            }

            settledTrade = {
              tradeId,
              marketId: symbol,
              marketShort: ev.short,
              contract: cLabel,
              contractType: pos.contractType,
              barrier: pos.barrier,
              stake: pos.stake,
              payout,
              payoutRatio: pos.payoutRatio,
              profit: pl,
              win,
              epoch: normTick.epoch,
              entryPrice: pos.entryTick.price,
              exitPrice: normTick.price,
              cycle: ev.bankroll.cycle
            };

            ev.tradesLog.unshift(settledTrade);
            if (ev.tradesLog.length > 60) ev.tradesLog.pop();

            // Se este mercado é o mercado ativo selecionado no robô (fora do replay em batch), aplica ao ledger principal
            if (!opts.replayBatch && symbol === this.selectedMarket) {
              this._applyTradeToPrimaryLedger(settledTrade, normTick.epoch);
            }
          }
        }
      }

      // 2. Se atingiu o limite temporal opcional deste robô após liquidar a op. aberta, conclui e NÃO abre nova entrada
      if (pastWindowLimit) {
        if (!opts.replayBatch) {
          this.finalizeWindowIfElapsed(normTick.epoch);
        }
        return { settledTrade };
      }

      // 3. Se estiver PAUSADO pelo utilizador, NÃO abre novas entradas
      if (this.paused) {
        this.status = 'PAUSADO';
        this.nextAnalysisText = ev.pendingPosition ? 'Pausado (aguardando encerramento da op. aberta)' : 'Pausado pelo utilizador';
        return { settledTrade };
      }

      // 3. Não abre nova operação enquanto já houver posição pendente nesse mercado
      if (ev.pendingPosition) return { settledTrade };

      // Respeita cooldown da estratégia
      const cooldownSec = Math.max(0, Number(this.strategySnapshot.cooldown || 0));
      if (cooldownSec > 0 && ev.lastTradeEpoch && normTick.epoch - ev.lastTradeEpoch < cooldownSec) {
        return { settledTrade };
      }

      // Verifica fila de espera de ticks (waitTicks)
      let triggeredOrder = null;
      let signalDesc = null;

      if (ev.signalQueue) {
        if (normTick.epoch !== ev.signalQueue.triggerEpoch) {
          ev.signalQueue.waited++;
          if (ev.signalQueue.waited >= ev.signalQueue.waitTicks) {
            triggeredOrder = ev.signalQueue.order || {};
            signalDesc = ev.signalQueue.desc || 'Sinal confirmado após espera';
            ev.signalQueue = null;
          }
        }
      } else {
        // Avalia sinal conforme tipo da estratégia
        const s = this.strategySnapshot;
        const hasJsCode = Boolean(s.engine === 'unified-js-v1' || s.type === 'js-ai' || s.code || s.script?.engine === 'free-js-v1');

        if (hasJsCode) {
          const inst = this._ensureSandbox(ev, ev.ticks);
          if (inst) {
            if (inst.isPaused && inst.isPaused()) {
              return { settledTrade };
            }
            try {
              inst.clearOrders();
              const ctx = buildEvaluationContext(s, symbol, ev, ev.ticks, ev.pipSize);
              inst.onTick(normTick, ctx);
              const orders = inst.getOrders();
              if (orders && orders.length) {
                triggeredOrder = { ...orders[0] };
                signalDesc = `Sinal JS (${ev.short}) · ${formatContract({ type: triggeredOrder.contract_type || s.contract?.type, barrier: triggeredOrder.barrier ?? s.contract?.barrier })}`;
              }
            } catch (_) {}
          }
        } else if (isHybridStrat(s) && !s.entry && !s.logic && !s.hybrid?.strategies?.length && !s.hybrid?.script) {
          const hit = evaluateHybridDecisionMode(s, ev.ticks, ev.pipSize);
          if (hit) {
            triggeredOrder = { contract_type: hit.contract_type, barrier: hit.barrier };
            signalDesc = `${hit.reason} (${ev.short})`;
          }
        } else {
          // Estratégia Manual (Regras / percent_guard / price_move) ou Híbrida composta
          if (ev.ticks.length >= 8) {
            const allStrats = window.state?.strategies || [];
            let hit = false;
            if (s.hybrid?.script?.engine === 'free-v2' && Array.isArray(s.hybrid.script.strategies)) {
              const hits = s.hybrid.script.strategies.map(sub =>
                evalConditionIsolated({ contract: sub.contract || s.contract, logic: sub.logic || sub.entry }, ev.ticks, ev.pipSize, allStrats)
              );
              const mode = String(s.hybrid.script.entryMode || 'majority').toLowerCase();
              hit = mode === 'all' ? hits.every(Boolean) : (mode === 'any' ? hits.some(Boolean) : hits.filter(Boolean).length >= Math.ceil(hits.length / 2));
            } else {
              hit = evalConditionIsolated(s, ev.ticks, ev.pipSize, allStrats);
            }

            if (hit) {
              const waitTicks = Math.max(0, Number(s.logic?.waitTicks ?? s.entry?.waitTicks ?? s.waitTicks ?? 0));
              const desc = `Padrão ${formatContract(s.contract)} (${ev.short})`;
              if (waitTicks > 0) {
                ev.signalQueue = { triggerEpoch: normTick.epoch, waitTicks, waited: 0, order: {}, desc };
                if (symbol === this.selectedMarket && !opts.replayBatch) {
                  this.lastSignal = `${desc} · aguardando ${waitTicks}t`;
                }
                return { settledTrade };
              }
              triggeredOrder = {};
              signalDesc = desc;
            }
          }
        }
      }

      // 4. Abre posição virtual simulada se houver sinal
      if (triggeredOrder) {
        const s = this.strategySnapshot;
        const cType = String(triggeredOrder.contract_type || s.contract?.type || 'DIGITOVER').toUpperCase();
        const barrier = ['CALL', 'PUT', 'DIGITEVEN', 'DIGITODD'].includes(cType)
          ? undefined
          : (triggeredOrder.barrier !== undefined ? Number(triggeredOrder.barrier) : Number(s.contract?.barrier ?? 1));
        const rawDur = Math.max(1, Number(triggeredOrder.duration || s.contract?.duration || 1));
        const duration = ['CALL', 'PUT'].includes(cType) ? Math.max(5, rawDur) : rawDur;

        const payoutRatio = resolvePayoutRatioLocal(s, symbol, { type: cType, barrier, duration });

        // Calcula stake respeitando gestão interna APENAS quando o utilizador NÃO sobrepôs o Martingale
        const allowInternalEval = ev.martingale.useInternalMartingale && !ev.martingale.mgOverrideActive;
        let reqStake = allowInternalEval && triggeredOrder.amount !== undefined && Number.isFinite(Number(triggeredOrder.amount))
          ? Number(triggeredOrder.amount)
          : (ev.universalMg
            ? ev.universalMg.getStake({ payoutRatio, maxStake: ev.martingale.maxStake })
            : (ev.martingale.mgType === 'parcels' && ev.parceledMgr
              ? ev.parceledMgr.getStake({ payoutRatio, maxStake: ev.martingale.maxStake })
              : ev.martingale.currentStake));
        reqStake = +Math.min(ev.martingale.maxStake, Math.max(0.35, reqStake)).toFixed(2);

        // Auto-reset se banca insuficiente para esta entrada (no eval de mercado)
        this._checkAndAutoResetBankroll(ev.bankroll, ev.martingale, reqStake, ev, normTick.epoch, ev.short, false);

        // Para JS/IA com martingale interno, reajusta stake caso tenha acabado de resetar
        if (ev.bankroll.current < reqStake) {
          reqStake = ev.martingale.baseStake;
        }

        // Verifica também no ledger principal se este é o mercado selecionado em tempo real
        if (!opts.replayBatch && symbol === this.selectedMarket) {
          const allowInternalPri = this.martingale.useInternalMartingale && !this.martingale.mgOverrideActive && !this.parceledMgr?.recoveryActive && !this.universalMg;
          let primaryStake = (allowInternalPri && triggeredOrder.amount !== undefined)
            ? +Math.min(this.martingale.maxStake, Math.max(0.35, Number(triggeredOrder.amount))).toFixed(2)
            : (this.universalMg
              ? this.universalMg.getStake({ payoutRatio, maxStake: this.martingale.maxStake })
              : (this.martingale.mgType === 'parcels' && this.parceledMgr
                ? this.parceledMgr.getStake({ payoutRatio, maxStake: this.martingale.maxStake })
                : this.martingale.currentStake));
          this._checkAndAutoResetBankroll(this.bankroll, this.martingale, primaryStake, this, normTick.epoch, ev.short, true);
          this.lastSignal = signalDesc || formatContract({ type: cType, barrier });
          this.lastEntryEpoch = normTick.epoch;
          this.status = 'ATIVO';
          this.nextAnalysisText = `Operação em curso · ${formatContract({ type: cType, barrier })} (${ev.short})`;
        }

        const totalPayout = +(reqStake * payoutRatio).toFixed(2);

        ev.bankroll.current = +(ev.bankroll.current - reqStake).toFixed(2);
        ev.lastTradeEpoch = normTick.epoch;
        ev.lastSignal = signalDesc || formatContract({ type: cType, barrier });
        ev.lastEntryEpoch = normTick.epoch;

        ev.pendingPosition = {
          entryTick: normTick,
          entryEpoch: normTick.epoch,
          entryTickId: normTick.tickId,
          remaining: duration,
          duration,
          stake: reqStake,
          payout: totalPayout,
          payoutRatio,
          contractType: cType,
          barrier
        };
      } else if (!opts.replayBatch && symbol === this.selectedMarket && !ev.pendingPosition) {
        if (ev.ticksAnalyzed >= 30 && this.ops === 0) {
          this.status = 'SEM SINAL';
          this.nextAnalysisText = `Sem oportunidade ainda (${ev.ticksAnalyzed} ticks analisados em ${ev.short})`;
        } else {
          this.status = this.ops > 0 ? 'ATIVO' : 'A ANALISAR';
          this.nextAnalysisText = `Monitorizando ${ev.short} e +9 volatilidades em tempo real`;
        }
      }

      return { settledTrade };
    }

    _applyTradeToPrimaryLedger(trade, epochSec) {
      const primaryTradeId = trade.tradeId || `pri_${this.id}_${trade.marketId}_${epochSec}`;
      if (this.processedTradeIds.has(primaryTradeId)) return null;
      this.processedTradeIds.add(primaryTradeId);
      if (this.processedTradeIds.size > 300) {
        const oldest = this.processedTradeIds.values().next().value;
        this.processedTradeIds.delete(oldest);
      }

      const ratio = trade.stake > 0 ? (trade.payout / trade.stake) : (trade.payoutRatio || 1.95);
      // Calcula P/L respeitando estritamente o Martingale escolhido manualmente no robô (ou o interno apenas se Padrão da Estratégia)
      const allowInternalPriLedger = this.martingale.useInternalMartingale && !this.martingale.mgOverrideActive && !this.parceledMgr?.recoveryActive && !this.universalMg;
      let stakeToUse = allowInternalPriLedger
        ? +Math.min(this.martingale.maxStake, Math.max(0.35, trade.stake)).toFixed(2)
        : (this.universalMg
          ? this.universalMg.getStake({ payoutRatio: ratio, maxStake: this.martingale.maxStake })
          : (this.martingale.mgType === 'parcels' && this.parceledMgr
            ? this.parceledMgr.getStake({ payoutRatio: ratio, maxStake: this.martingale.maxStake })
            : this.martingale.currentStake));

      if (this._checkAndAutoResetBankroll(this.bankroll, this.martingale, stakeToUse, this, epochSec, trade.marketShort, true)) {
        stakeToUse = this.martingale.currentStake;
      }

      const effectiveStake = Math.min(stakeToUse, this.bankroll.current);
      const effectivePayout = +(effectiveStake * ratio).toFixed(2);
      const pl = +(trade.win ? (effectivePayout - effectiveStake) : -effectiveStake).toFixed(2);

      this.bankroll.current = +(this.bankroll.current + pl).toFixed(2);
      this.ops++;
      this.netProfit = +(this.netProfit + pl).toFixed(2);

      if (trade.win) {
        this.wins++;
        this.bankroll.accumulatedProfit = +(this.bankroll.accumulatedProfit + pl).toFixed(2);
        this.curWinStreak++;
        this.curLossStreak = 0;
        if (this.curWinStreak > this.maxWinStreak) this.maxWinStreak = this.curWinStreak;
      } else {
        this.losses++;
        this.bankroll.accumulatedLoss = +(this.bankroll.accumulatedLoss + Math.abs(pl)).toFixed(2);
        this.curLossStreak++;
        this.curWinStreak = 0;
        if (this.curLossStreak > this.maxLossStreak) this.maxLossStreak = this.curLossStreak;
      }

      if (this.universalMg) {
        const snap = this.universalMg.recordTrade({
          tradeId: primaryTradeId,
          win: Boolean(trade.win),
          stake: effectiveStake,
          profit: pl,
          payout: effectivePayout,
          payoutRatio: ratio
        }, { maxStake: this.martingale.maxStake, payoutRatio: ratio });
        this.martingale.lossStreak = snap.lossStreak;
        this.martingale.currentStake = snap.currentStake;
        this.martingale.recoveryActive = snap.recoveryActive;
        this.martingale.recoveryDebt = snap.recoveryDebt;
        this.martingale.recoveryWins = snap.recoveryWins;
        this.martingale.recoveryStep = snap.recoveryStep;
      } else if (this.martingale.mgType === 'parcels' && this.parceledMgr) {
        const snap = this.parceledMgr.recordTrade({
          tradeId: primaryTradeId,
          win: Boolean(trade.win),
          stake: effectiveStake,
          profit: pl,
          payout: effectivePayout,
          payoutRatio: ratio
        });
        this.martingale.lossStreak = snap.lossStreak;
        this.martingale.currentStake = snap.currentStake;
        this.martingale.recoveryActive = snap.recoveryActive;
        this.martingale.recoveryDebt = snap.recoveryDebt;
        this.martingale.recoveryWins = snap.recoveryWins;
        this.martingale.recoveryStep = snap.recoveryStep;
      } else if (trade.win) {
        this.martingale.lossStreak = 0;
        this.martingale.currentStake = this.martingale.baseStake;
      } else {
        this.martingale.lossStreak++;
        this.martingale.currentStake = this._computeNextExternalStake(this.martingale);
      }

      this.lastOperation = `${trade.contract} (${trade.marketShort})`;
      this.lastEntryEpoch = this.lastEntryEpoch || epochSec;
      this.lastResult = {
        win: trade.win,
        profit: pl,
        stake: effectiveStake,
        marketShort: trade.marketShort,
        contract: trade.contract,
        epoch: epochSec
      };
      this.status = this.paused ? 'PAUSADO' : 'ATIVO';
      const recInfo = (this.martingale.mgType === 'parcels' && this.martingale.recoveryActive)
        ? ` · Rec. ${this.martingale.recoveryWins}/${this.martingale.mgStages}`
        : '';
      this.nextAnalysisText = this.paused
        ? 'Pausado pelo utilizador'
        : `Último: ${trade.win ? 'WIN' : 'LOSS'}${recInfo} · Próxima stake $${this.martingale.currentStake.toFixed(2)}`;

      this.equityCurve.push(this.bankroll.current);
      if (this.equityCurve.length > 80) this.equityCurve.shift();

      const item = {
        kind: 'TRADE',
        epoch: epochSec,
        time: formatTime(epochSec),
        market: trade.marketShort,
        marketId: trade.marketId,
        contract: trade.contract,
        stake: effectiveStake,
        profit: pl,
        win: trade.win,
        cycle: this.bankroll.cycle,
        balanceAfter: this.bankroll.current
      };
      this.history.unshift(item);
      if (this.history.length > 250) this.history.pop();

      // Verifica se a banca acabou de ficar zerada ou insuficiente para a próxima entrada
      this._checkAndAutoResetBankroll(this.bankroll, this.martingale, this.martingale.currentStake, this, epochSec, trade.marketShort, true);
      return item;
    }

    /**
     * Avalia todas as 10 volatilidades e seleciona automaticamente o mercado mais vantajoso,
     * respeitando amostra mínima (MIN_MARKET_SAMPLES) antes de declarar mercado qualificado.
     */
    evaluateBestMarket(options = {}) {
      const evals = Object.values(this.marketEvals);
      const ranked = evals.map(ev => ({
        marketId: ev.marketId,
        short: ev.short,
        ops: ev.ops,
        wins: ev.wins,
        losses: ev.losses,
        winRate: ev.ops ? Math.round((ev.wins / ev.ops) * 100) : 0,
        netProfit: ev.netProfit,
        maxWinStreak: ev.maxWinStreak,
        maxLossStreak: ev.maxLossStreak,
        score: computeMarketScore(ev),
        qualified: ev.ops >= MIN_MARKET_SAMPLES,
        ev
      })).sort((a, b) => {
        if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
        return b.score - a.score;
      });

      // Modo volatilidade fixa escolhida pelo utilizador
      if (this.marketMode === 'manual' && this.lockedMarket && this.marketEvals[this.lockedMarket]) {
        this.selectedMarket = this.lockedMarket;
        this.bestMarketQualified = true;
        if (options.adoptWinningLedger) {
          this._syncPrimaryLedgerFromEval(this.marketEvals[this.lockedMarket], options.periodLabel);
        }
        return { selectedMarket: this.selectedMarket, switched: false, ranked };
      }

      const best = ranked[0];
      if (!best || best.ops === 0) {
        return { selectedMarket: this.selectedMarket, switched: false, ranked };
      }

      const currentRank = ranked.find(r => r.marketId === this.selectedMarket);
      let shouldSwitch = false;

      if (options.adoptWinningLedger) {
        // Após replay histórico, adota diretamente o melhor mercado descoberto
        shouldSwitch = best.marketId !== this.selectedMarket || !this.bestMarketQualified;
        this.selectedMarket = best.marketId;
        this.bestMarketQualified = best.qualified;
        this._syncPrimaryLedgerFromEval(best.ev, options.periodLabel);
        return { selectedMarket: this.selectedMarket, switched: shouldSwitch, ranked };
      }

      // Em tempo real: evita trocar por ruído (exige qualificação e margem de vantagem >= 4 pts)
      if (best.qualified) {
        if (!currentRank || !currentRank.qualified || (best.marketId !== this.selectedMarket && best.score >= currentRank.score + 4)) {
          const prevMkt = currentRank?.short || this.selectedMarket;
          this.selectedMarket = best.marketId;
          this.bestMarketQualified = true;
          shouldSwitch = true;

          // Preserva TODO o histórico anterior e regista troca de mercado
          const nowEp = Math.floor(Date.now() / 1000);
          this.history.unshift({
            kind: 'MARKET_SWITCH',
            epoch: nowEp,
            time: formatTime(nowEp),
            market: best.short,
            contract: 'AUTO-MERCADO',
            stake: 0,
            profit: 0,
            win: null,
            cycle: this.bankroll.cycle,
            message: `Melhor volatilidade atualizada: ${prevMkt} → ${best.short} (${best.winRate}% em ${best.ops} ops)`
          });
          if (this.history.length > 250) this.history.pop();
          if (this.onEvent) {
            this.onEvent({
              kind: 'MARKET_SWITCH',
              robotId: this.id,
              strategyName: this.strategySnapshot.name,
              market: best.short,
              contract: 'AUTO-MERCADO',
              stake: 0,
              profit: 0,
              win: null,
              cycle: this.bankroll.cycle,
              message: `Melhor volatilidade: ${prevMkt} → ${best.short} (${best.winRate}% em ${best.ops} ops)`
            });
          }
        }
      }
      return { selectedMarket: this.selectedMarket, switched: shouldSwitch, ranked };
    }

    _syncPrimaryLedgerFromEval(ev, periodLabel) {
      if (!ev) return;
      this.ops = ev.ops;
      this.wins = ev.wins;
      this.losses = ev.losses;
      this.netProfit = +ev.netProfit.toFixed(2);
      this.curWinStreak = ev.curWinStreak;
      this.curLossStreak = ev.curLossStreak;
      this.maxWinStreak = ev.maxWinStreak;
      this.maxLossStreak = ev.maxLossStreak;

      this.bankroll.current = +ev.bankroll.current.toFixed(2);
      this.bankroll.cycle = ev.bankroll.cycle;
      this.bankroll.resetCount = ev.bankroll.resetCount;
      this.bankroll.accumulatedProfit = +ev.accumulatedProfit.toFixed(2);
      this.bankroll.accumulatedLoss = +ev.accumulatedLoss.toFixed(2);

      this.martingale = { ...ev.martingale };
      if (this.universalMg && ev.universalMg) {
        this.universalMg.restoreState(ev.universalMg.exportState());
        this.parceledMgr = this.universalMg._parceledMgr || this.parceledMgr;
      } else if (this.parceledMgr && ev.parceledMgr) {
        this.parceledMgr.restoreState(ev.parceledMgr.exportState());
      }
      this.lastSignal = ev.lastSignal || this.lastSignal;
      this.lastOperation = ev.lastOperation || this.lastOperation;
      this.lastResult = ev.lastResult || this.lastResult;
      this.lastEntryEpoch = ev.lastEntryEpoch || this.lastEntryEpoch;
      this.equityCurve = ev.equityCurve.length ? [...ev.equityCurve] : [this.initialBankroll];

      // Regista operações do replay histórico no histórico do robô sem apagar arquivos anteriores
      const replayItems = (ev.tradesLog || []).map(tr => ({
        kind: 'TRADE',
        epoch: tr.epoch,
        time: formatTime(tr.epoch),
        market: tr.marketShort,
        marketId: tr.marketId,
        contract: tr.contract,
        stake: tr.stake,
        profit: tr.profit,
        win: tr.win,
        cycle: tr.cycle,
        period: periodLabel || 'REPLAY'
      }));
      this.history = replayItems.concat(this.history.filter(h => h.kind !== 'TRADE')).slice(0, 250);

      if (ev.bankroll.resetCount > 0) {
        this.resetBanner = {
          cycle: ev.bankroll.cycle,
          resetCount: ev.bankroll.resetCount,
          balanceBefore: 0,
          time: formatTime(ev.lastTradeEpoch || Math.floor(Date.now() / 1000)),
          message: `Banca reiniciada ${ev.bankroll.resetCount}x para $${this.initialBankroll.toFixed(2)} USD durante ${periodLabel || 'análise'} (Ciclo #${ev.bankroll.cycle}).`
        };
      }
      if (this.completed) {
        this.status = 'CONCLUÍDO';
        this.nextAnalysisText = `Análise concluída (${formatTime(this.windowStartEpoch)} → ${formatTime(this.windowEndEpoch)})`;
      } else if (!this.paused) {
        this.status = this.ops > 0 ? 'ATIVO' : (ev.ticksAnalyzed >= 30 ? 'SEM SINAL' : 'A ANALISAR');
        if (this.windowEndEpoch) {
          this.nextAnalysisText = `${this.marketMode === 'manual' ? ev.short + ' fixo' : 'Melhor: ' + ev.short} · Até ${formatTime(this.windowEndEpoch)}`;
        } else {
          this.nextAnalysisText = `${this.marketMode === 'manual' ? 'Mercado fixo: ' : 'Melhor mercado: '}${ev.short} (${ev.ops} ops) · Monitorizando ao vivo`;
        }
      }
    }

    getWinRate() {
      return this.ops > 0 ? Math.round((this.wins / this.ops) * 100) : 0;
    }

    getRankedVolatilities() {
      return Object.values(this.marketEvals)
        .map(ev => ({
          marketId: ev.marketId,
          short: ev.short,
          name: ev.name,
          ops: ev.ops,
          wins: ev.wins,
          losses: ev.losses,
          winRate: ev.ops ? Math.round((ev.wins / ev.ops) * 100) : 0,
          netProfit: +ev.netProfit.toFixed(2),
          maxWinStreak: ev.maxWinStreak,
          maxLossStreak: ev.maxLossStreak,
          cycle: ev.bankroll.cycle,
          bankrollCurrent: +ev.bankroll.current.toFixed(2),
          score: computeMarketScore(ev),
          qualified: ev.ops >= MIN_MARKET_SAMPLES,
          isSelected: ev.marketId === this.selectedMarket
        }))
        .sort((a, b) => {
          if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
          return b.score - a.score;
        });
    }

    exportData() {
      const mktSummaries = {};
      Object.keys(this.marketEvals).forEach(k => {
        const ev = this.marketEvals[k];
        mktSummaries[k] = {
          ops: ev.ops,
          wins: ev.wins,
          losses: ev.losses,
          netProfit: ev.netProfit,
          maxWinStreak: ev.maxWinStreak,
          maxLossStreak: ev.maxLossStreak,
          bankrollCurrent: ev.bankroll.current,
          cycle: ev.bankroll.cycle,
          resetCount: ev.bankroll.resetCount,
          parceledState: ev.parceledMgr ? ev.parceledMgr.exportState() : null
        };
      });
      return {
        id: this.id,
        strategyId: this.strategyId,
        strategy: this.strategySnapshot,
        startedAtMs: this.startedAtMs,
        paused: this.paused,
        completed: this.completed,
        initialBankroll: this.initialBankroll,
        marketMode: this.marketMode,
        lockedMarket: this.lockedMarket,
        endConfig: this.endConfig,
        windowStartEpoch: this.windowStartEpoch,
        windowEndEpoch: this.windowEndEpoch,
        mgConfig: this.mgConfig,
        parceledState: this.parceledMgr ? this.parceledMgr.exportState() : null,
        selectedMarket: this.selectedMarket,
        bestMarketQualified: this.bestMarketQualified,
        bankroll: this.bankroll,
        martingale: this.martingale,
        ops: this.ops,
        wins: this.wins,
        losses: this.losses,
        netProfit: this.netProfit,
        curWinStreak: this.curWinStreak,
        curLossStreak: this.curLossStreak,
        maxWinStreak: this.maxWinStreak,
        maxLossStreak: this.maxLossStreak,
        lastSignal: this.lastSignal,
        lastOperation: this.lastOperation,
        lastResult: this.lastResult,
        lastEntryEpoch: this.lastEntryEpoch,
        resetBanner: this.resetBanner,
        equityCurve: this.equityCurve.slice(-60),
        history: this.history.slice(0, 120),
        periodArchives: this.periodArchives.slice(0, 15),
        restoredMarketSummaries: mktSummaries
      };
    }
  }

  /**
   * =========================================================================
   * SinaisEngine — Orquestrador Principal da Tela SINAIS
   * =========================================================================
   */
  const SinaisEngine = {
    MAX_ROBOTS,
    INITIAL_BANKROLL,
    MIN_MARKET_SAMPLES,
    PERIODS,
    period: '1H', // '1H' | '5H' | '1D'
    robots: [],
    generalHistory: [],
    archivedPeriodRuns: [],
    hub: new SinaisMarketHub(),
    initialized: false,
    replayStatus: { active: false, progressPct: 0, message: '', partialNotices: [] },
    pickerMode: 'add', // 'add' | 'replace'
    replaceTargetRobotId: null,
    detailRobotId: null,
    _renderTimer: null,
    _clockTimer: null,
    _unsubHub: null,
    _replayNonce: 0,

    init(savedData) {
      if (this.initialized) return;
      this.initialized = true;

      if (savedData && typeof savedData === 'object') {
        if (PERIODS[savedData.period]) this.period = savedData.period;
        if (Array.isArray(savedData.generalHistory)) {
          this.generalHistory = savedData.generalHistory.slice(0, 300);
        }
        if (Array.isArray(savedData.archivedPeriodRuns)) {
          this.archivedPeriodRuns = savedData.archivedPeriodRuns.slice(0, 30);
        }
        if (Array.isArray(savedData.robots)) {
          const seenStratIds = new Set();
          savedData.robots.slice(0, MAX_ROBOTS).forEach(r => {
            if (!r || !r.strategyId || !r.strategy || seenStratIds.has(r.strategyId)) return;
            seenStratIds.add(r.strategyId);
            this.robots.push(new SinaisRobot({ ...r, onEvent: evt => this._recordGeneralEvent(evt) }));
          });
        }
      }

      if (window.UniversalMartingale?.library?.subscribe) {
        window.UniversalMartingale.library.subscribe(() => {
          this._syncPickerMgOptions();
        });
      }

      this._unsubHub = this.hub.subscribeListener((type, payload) => {
        if (type === 'tick') {
          this._onLiveTick(payload);
        } else if (type === 'hub_status') {
          this.scheduleRender();
        }
      });

      this._startClock();
      this.renderAll();

      // Se já houver robôs restaurados após F5, inicia ligações e apanha ticks ao vivo
      if (this.robots.length > 0) {
        this.hub.startConnections();
        this.runHistoricalReplayForAll({ preserveExistingTrades: true });
      }
    },

    onScreenActivated() {
      if (!this.initialized) this.init(window.state?.sinais);
      this.hub.startConnections();
      this.renderAll();
    },

    _startClock() {
      if (this._clockTimer) clearInterval(this._clockTimer);
      this._clockTimer = setInterval(() => {
        const nowEpoch = Math.floor(Date.now() / 1000);
        let anyCompleted = false;
        this.robots.forEach(r => {
          if (!r.completed && r.windowEndEpoch && nowEpoch >= r.windowEndEpoch) {
            if (r.finalizeWindowIfElapsed(nowEpoch)) {
              anyCompleted = true;
            }
          }
          const scr = document.getElementById('screen-sinais');
          if (scr && scr.classList.contains('active') && !r.completed) {
            const el = document.getElementById(`sinExecTime_${r.id}`);
            if (el) el.textContent = formatDurationMs(Date.now() - r.startedAtMs);
          }
        });
        if (anyCompleted) {
          this._persist();
          this.renderAll();
        }
      }, 1000);
    },

    hasActiveStrategy(strategyId) {
      return this.robots.some(r => r.strategyId === strategyId);
    },

    _resolveRobotCreationConfig(options = {}) {
      const initialBankroll = Math.max(1, +Number(options.initialBankroll ?? INITIAL_BANKROLL).toFixed(2) || INITIAL_BANKROLL);
      const rawMarket = String(options.market || 'AUTO').trim();
      const validMkt = getMarketsDef().find(m => m.id === rawMarket);
      const marketMode = validMkt ? 'manual' : 'auto';
      const lockedMarket = validMkt ? validMkt.id : null;
      const endConfig = normalizeEndConfig(options.endConfig);
      const mgConfig = normalizePickerMgConfig(options.mgConfig);
      const startEpoch = computePeriodStartEpoch(this.period);
      const nowEpoch = Math.floor(Date.now() / 1000);
      const windowEndEpoch = computeWindowEndEpoch(endConfig, startEpoch, nowEpoch);
      return { initialBankroll, marketMode, lockedMarket, endConfig, mgConfig, startEpoch, windowEndEpoch };
    },

    addRobot(strategyId, options = {}) {
      if (this.robots.length >= MAX_ROBOTS) {
        const msg = `Limite máximo de ${MAX_ROBOTS} robôs simultâneos na tela SINAIS atingido.`;
        if (typeof window.toast === 'function') window.toast(msg);
        return { ok: false, error: msg };
      }
      if (this.hasActiveStrategy(strategyId)) {
        const msg = 'Esta estratégia já está ativa na tela SINAIS. Não é permitido duplicá-la simultaneamente.';
        if (typeof window.toast === 'function') window.toast(msg);
        return { ok: false, error: msg };
      }
      const strat = (window.state?.strategies || []).find(s => s.id === strategyId);
      if (!strat) {
        return { ok: false, error: 'Estratégia não encontrada.' };
      }
      if (typeof window.isStrategyLockedForUser === 'function' && window.isStrategyLockedForUser(strat)) {
        const msg = '🔑 Chave Premium: este robô encontra-se fechado pela administração.';
        if (typeof window.toast === 'function') window.toast(msg);
        return { ok: false, error: msg };
      }

      const cfg = this._resolveRobotCreationConfig(options);
      if (cfg.endConfig.mode === 'time' && cfg.windowEndEpoch && cfg.windowEndEpoch <= cfg.startEpoch) {
        const msg = `A hora final (${cfg.endConfig.timeStr}) deve ser posterior ao início do período (${formatTime(cfg.startEpoch)}).`;
        if (typeof window.toast === 'function') window.toast(msg);
        return { ok: false, error: msg };
      }

      const robot = new SinaisRobot({
        strategyId: strat.id,
        strategy: strat,
        initialBankroll: cfg.initialBankroll,
        marketMode: cfg.marketMode,
        lockedMarket: cfg.lockedMarket,
        selectedMarket: cfg.lockedMarket || strat.market || '1HZ100V',
        endConfig: cfg.endConfig,
        mgConfig: cfg.mgConfig,
        windowStartEpoch: cfg.startEpoch,
        windowEndEpoch: cfg.windowEndEpoch,
        onEvent: evt => this._recordGeneralEvent(evt)
      });
      this.robots.push(robot);

      const mktLabel = cfg.marketMode === 'manual'
        ? (getMarketsDef().find(m => m.id === cfg.lockedMarket)?.short || cfg.lockedMarket)
        : 'AUTO (10 Volatilidades)';
      const endLabel = formatEndBadge(cfg.endConfig, cfg.windowEndEpoch) || 'Contínuo';

      this._recordGeneralEvent({
        kind: 'ROBOT_ADDED',
        robotId: robot.id,
        strategyName: strat.name,
        market: mktLabel,
        contract: formatContract(strat.contract),
        stake: 0,
        profit: 0,
        win: null,
        cycle: 1,
        message: `Robô adicionado · Banca $${cfg.initialBankroll.toFixed(2)} USD · ${mktLabel} · ${PERIODS[this.period].label} (${endLabel})`
      });

      this._persist();
      this.hub.startConnections();
      this.renderAll();

      // Inicia análise histórica do período atual para este robô
      this.runHistoricalReplayForRobots([robot]);
      return { ok: true, robot };
    },

    replaceRobot(robotId, newStrategyId, options = {}) {
      const idx = this.robots.findIndex(r => r.id === robotId);
      if (idx === -1) return { ok: false, error: 'Robô não encontrado.' };
      const oldRobot = this.robots[idx];

      if (this.robots.some(r => r.id !== robotId && r.strategyId === newStrategyId)) {
        const msg = 'A estratégia escolhida já está em execução noutro cartão do SINAIS.';
        if (typeof window.toast === 'function') window.toast(msg);
        return { ok: false, error: msg };
      }

      const newStrat = (window.state?.strategies || []).find(s => s.id === newStrategyId);
      if (!newStrat) return { ok: false, error: 'Nova estratégia não encontrada.' };
      if (typeof window.isStrategyLockedForUser === 'function' && window.isStrategyLockedForUser(newStrat)) {
        const msg = '🔑 Chave Premium: este robô encontra-se fechado pela administração.';
        if (typeof window.toast === 'function') window.toast(msg);
        return { ok: false, error: msg };
      }

      const cfg = this._resolveRobotCreationConfig(options);
      if (cfg.endConfig.mode === 'time' && cfg.windowEndEpoch && cfg.windowEndEpoch <= cfg.startEpoch) {
        const msg = `A hora final (${cfg.endConfig.timeStr}) deve ser posterior ao início do período (${formatTime(cfg.startEpoch)}).`;
        if (typeof window.toast === 'function') window.toast(msg);
        return { ok: false, error: msg };
      }

      // 1. Encerra instância anterior com segurança e arquiva resumo
      oldRobot.stopSandboxes();
      if (window.DerivTickOutcomeMatcher) {
        getMarketsDef().forEach(m => window.DerivTickOutcomeMatcher.resetSession(`sinais_${oldRobot.id}`, m.id));
      }
      this._recordGeneralEvent({
        kind: 'ROBOT_REPLACED',
        robotId: oldRobot.id,
        strategyName: oldRobot.strategySnapshot.name,
        market: oldRobot.selectedMarket,
        contract: `${oldRobot.ops} ops (${oldRobot.wins}W/${oldRobot.losses}L)`,
        stake: 0,
        profit: oldRobot.netProfit,
        win: null,
        cycle: oldRobot.bankroll.cycle,
        message: `Substituído por "${newStrat.name}". Histórico anterior preservado.`
      });

      // 2. Cria novo robô independente com as configurações escolhidas no mesmo slot
      const replacement = new SinaisRobot({
        strategyId: newStrat.id,
        strategy: newStrat,
        initialBankroll: cfg.initialBankroll,
        marketMode: cfg.marketMode,
        lockedMarket: cfg.lockedMarket,
        selectedMarket: cfg.lockedMarket || newStrat.market || '1HZ100V',
        endConfig: cfg.endConfig,
        mgConfig: cfg.mgConfig,
        windowStartEpoch: cfg.startEpoch,
        windowEndEpoch: cfg.windowEndEpoch,
        onEvent: evt => this._recordGeneralEvent(evt)
      });
      this.robots[idx] = replacement;

      this._persist();
      this.hub.startConnections();
      this.renderAll();
      this.runHistoricalReplayForRobots([replacement]);
      if (typeof window.toast === 'function') window.toast(`Robô substituído por ${newStrat.name} ($${cfg.initialBankroll.toFixed(2)} USD)`);
      return { ok: true, robot: replacement };
    },

    togglePauseRobot(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      if (!r || r.completed) return false;
      r.paused = !r.paused;
      r.status = r.paused ? 'PAUSADO' : (r.ops > 0 ? 'ATIVO' : 'A ANALISAR');
      const hasOpen = Object.values(r.marketEvals).some(ev => ev.pendingPosition);
      r.nextAnalysisText = r.paused
        ? (hasOpen ? 'Pausado (finalizando op. aberta sem novas entradas)' : 'Pausado pelo utilizador')
        : 'Retomando análise';
      this._persist();
      this.renderAll();
      return true;
    },

    restartRobot(robotId) {
      const idx = this.robots.findIndex(x => x.id === robotId);
      if (idx === -1) return false;
      const r = this.robots[idx];
      if (r.ops > 0) {
        this._recordGeneralEvent({
          kind: 'ROBOT_RESTARTED',
          robotId: r.id,
          strategyName: r.strategySnapshot.name,
          market: r.selectedMarket,
          contract: `Ciclo #${r.bankroll.cycle} (${r.ops} ops)`,
          stake: 0,
          profit: r.netProfit,
          win: null,
          cycle: r.bankroll.cycle,
          message: `Robô reiniciado manualmente pelo utilizador.`
        });
      }
      r.stopSandboxes();
      const startEpoch = computePeriodStartEpoch(this.period);
      const fresh = new SinaisRobot({
        id: r.id,
        strategyId: r.strategyId,
        strategy: r.strategySnapshot,
        initialBankroll: r.initialBankroll,
        marketMode: r.marketMode,
        lockedMarket: r.lockedMarket,
        selectedMarket: r.lockedMarket || r.selectedMarket,
        endConfig: r.endConfig,
        mgConfig: r.mgConfig,
        windowStartEpoch: startEpoch,
        windowEndEpoch: computeWindowEndEpoch(r.endConfig, startEpoch),
        onEvent: evt => this._recordGeneralEvent(evt)
      });
      // Preserva arquivos de períodos anteriores ao reiniciar se houver
      fresh.periodArchives = r.periodArchives.slice(0, 10);
      if (r.history.length) {
        fresh.periodArchives.unshift({
          archivedAt: new Date().toLocaleTimeString(),
          period: this.period,
          ops: r.ops,
          wins: r.wins,
          losses: r.losses,
          netProfit: r.netProfit,
          history: r.history.slice(0, 50)
        });
      }
      this.robots[idx] = fresh;
      this._persist();
      this.renderAll();
      this.runHistoricalReplayForRobots([fresh]);
      if (typeof window.toast === 'function') window.toast(`${fresh.strategySnapshot.name} reiniciado ($${fresh.initialBankroll.toFixed(2)} USD)`);
      return true;
    },

    removeRobot(robotId) {
      const idx = this.robots.findIndex(x => x.id === robotId);
      if (idx === -1) return false;
      const r = this.robots[idx];
      r.stopSandboxes();
      if (window.DerivTickOutcomeMatcher) {
        getMarketsDef().forEach(m => window.DerivTickOutcomeMatcher.resetSession(`sinais_${r.id}`, m.id));
      }
      this._recordGeneralEvent({
        kind: 'ROBOT_REMOVED',
        robotId: r.id,
        strategyName: r.strategySnapshot.name,
        market: r.selectedMarket,
        contract: `${r.ops} ops`,
        stake: 0,
        profit: r.netProfit,
        win: null,
        cycle: r.bankroll.cycle,
        message: `Robô removido do painel SINAIS.`
      });
      this.robots.splice(idx, 1);
      if (this.detailRobotId === robotId) {
        this.detailRobotId = null;
        if (typeof window.closeModal === 'function') window.closeModal('sinaisDetailModal');
      }
      this._persist();
      this.renderAll();
      return true;
    },

    setPeriod(newPeriod) {
      if (!PERIODS[newPeriod] || this.period === newPeriod) return;
      const oldPeriod = this.period;
      const newStartEpoch = computePeriodStartEpoch(newPeriod);

      // Arquiva os históricos atuais por período antes de reiniciar a análise
      if (this.robots.length > 0) {
        const snapshot = {
          archivedAt: new Date().toLocaleTimeString(),
          period: oldPeriod,
          robotsCount: this.robots.length,
          summary: this.robots.map(r => ({
            strategyName: r.strategySnapshot.name,
            market: r.selectedMarket,
            ops: r.ops,
            wins: r.wins,
            losses: r.losses,
            netProfit: r.netProfit,
            cycle: r.bankroll.cycle
          }))
        };
        this.archivedPeriodRuns.unshift(snapshot);
        if (this.archivedPeriodRuns.length > 30) this.archivedPeriodRuns.pop();

        this.robots = this.robots.map(r => {
          r.stopSandboxes();
          const archives = [...r.periodArchives];
          if (r.ops > 0 || r.history.length > 0) {
            archives.unshift({
              archivedAt: new Date().toLocaleTimeString(),
              period: oldPeriod,
              ops: r.ops,
              wins: r.wins,
              losses: r.losses,
              netProfit: r.netProfit,
              bestMarket: r.selectedMarket,
              history: r.history.slice(0, 60)
            });
          }
          return new SinaisRobot({
            id: r.id,
            strategyId: r.strategyId,
            strategy: r.strategySnapshot,
            paused: r.paused,
            initialBankroll: r.initialBankroll,
            marketMode: r.marketMode,
            lockedMarket: r.lockedMarket,
            selectedMarket: r.lockedMarket || r.selectedMarket,
            endConfig: r.endConfig,
            mgConfig: r.mgConfig,
            windowStartEpoch: newStartEpoch,
            windowEndEpoch: computeWindowEndEpoch(r.endConfig, newStartEpoch),
            periodArchives: archives.slice(0, 15),
            onEvent: evt => this._recordGeneralEvent(evt)
          });
        });
      }

      this.period = newPeriod;
      this.hub.invalidateHistoryCache();
      this._recordGeneralEvent({
        kind: 'PERIOD_CHANGE',
        robotId: 'SYSTEM',
        strategyName: 'Sistema SINAIS',
        market: 'ALL',
        contract: PERIODS[newPeriod].label,
        stake: 0,
        profit: 0,
        win: null,
        cycle: 1,
        message: `Período alterado: ${PERIODS[oldPeriod].label} → ${PERIODS[newPeriod].label}. Análise reiniciada desde o novo ponto inicial.`
      });

      this._persist();
      this.renderAll();

      if (this.robots.length > 0) {
        this.runHistoricalReplayForAll();
      }
    },

    /**
     * Executa o fetch histórico real da Deriv e reproduz ticks em ordem cronológica
     * para os mercados necessários isoladamente, sem bloquear a UI e sem duplicar na transição ao vivo.
     */
    async runHistoricalReplayForAll(options = {}) {
      return this.runHistoricalReplayForRobots(this.robots, options);
    },

    async runHistoricalReplayForRobots(targetRobots, options = {}) {
      if (!targetRobots || !targetRobots.length) return;
      const runRobots = [...targetRobots];
      const uiNonce = ++this._replayNonce;
      const robotTokens = new Map();
      const startEpoch = computePeriodStartEpoch(this.period);
      const nowEpoch = Math.floor(Date.now() / 1000);

      runRobots.forEach(r => {
        const nextTok = (r._replayToken || 0) + 1;
        r._replayToken = nextTok;
        robotTokens.set(r.id, nextTok);
        r.windowStartEpoch = startEpoch;
        r.windowEndEpoch = computeWindowEndEpoch(r.endConfig, startEpoch, nowEpoch);
        if (!options.preserveExistingTrades) {
          r.completed = false;
          r.status = r.paused ? 'PAUSADO' : 'A ANALISAR';
        }
      });

      const activeRunRobots = () => runRobots.filter(r => r._replayToken === robotTokens.get(r.id) && this.robots.includes(r));

      const allMarketDefs = getMarketsDef();
      const needsAllMarkets = runRobots.some(r => r.marketMode !== 'manual' || !r.lockedMarket);
      const lockedSet = new Set(runRobots.map(r => r.lockedMarket).filter(Boolean));
      const marketDefs = needsAllMarkets
        ? allMarketDefs
        : allMarketDefs.filter(m => lockedSet.has(m.id));

      this.replayStatus = {
        active: true,
        progressPct: 5,
        message: `A carregar ticks históricos reais (${PERIODS[this.period].label}) em ${marketDefs.length} mercado(s)...`,
        partialNotices: []
      };
      this.renderHeaderAndSummary();

      const partialNotices = [];
      let completedMkts = 0;

      // Garante conexões WS ativas antes de solicitar histórico
      this.hub.startConnections();

      // Carrega histórico em paralelo por mercado (partilhando promessas no Hub sem duplicar chamadas)
      const historyResults = await Promise.all(marketDefs.map(async mDef => {
        const res = await this.hub.fetchHistoricalRange(mDef.id, startEpoch, this.period === '1D' ? 4 : (this.period === '5H' ? 4 : 2));
        completedMkts++;
        if (uiNonce === this._replayNonce) {
          this.replayStatus.progressPct = Math.min(55, Math.round((completedMkts / Math.max(1, marketDefs.length)) * 55));
          this.replayStatus.message = `Histórico carregado: ${completedMkts}/${marketDefs.length} mercados (${PERIODS[this.period].label})...`;
          this.renderHeaderAndSummary();
        }
        if (res.partial && res.notice) partialNotices.push(res.notice);
        return res;
      }));

      if (!activeRunRobots().length) return;

      // Reproduz cronologicamente cada mercado em chunks assíncronos apenas para os robôs deste lote que continuam válidos
      for (let i = 0; i < historyResults.length; i++) {
        const curRobots = activeRunRobots().filter(r => r.marketMode !== 'manual' || r.lockedMarket === historyResults[i].symbol);
        if (!curRobots.length) continue;
        const { symbol, ticks } = historyResults[i];

        // Limpa eventual tick isolado que tenha chegado durante a conexão inicial antes do histórico
        if (!options.preserveExistingTrades && ticks && ticks.length) {
          const mDef = allMarketDefs.find(m => m.id === symbol);
          if (mDef) {
            curRobots.forEach(r => {
              if (r.marketEvals[symbol] && r.marketEvals[symbol].ops === 0) {
                r.marketEvals[symbol] = createMarketEvalState(r.strategySnapshot, mDef, r.initialBankroll, r.mgConfig);
              }
            });
          }
        }

        if (ticks && ticks.length) {
          await this._replayMarketTicksChunked(symbol, ticks, curRobots, robotTokens, options);
        }
        // Drena quaisquer ticks live que chegaram durante o download/replay deste mercado
        const liveBacklog = this.hub.finishMarketReplay(symbol);
        if (liveBacklog.length) {
          const lastHistEp = ticks.length ? ticks[ticks.length - 1].epoch : 0;
          const validNow = activeRunRobots().filter(r => r.marketMode !== 'manual' || r.lockedMarket === symbol);
          liveBacklog
            .filter(tk => tk.epoch > lastHistEp)
            .forEach(tk => {
              validNow.forEach(r => r.processTick(tk, { replayBatch: true }));
            });
        }

        if (uiNonce === this._replayNonce) {
          this.replayStatus.progressPct = 55 + Math.round(((i + 1) / Math.max(1, historyResults.length)) * 40);
          this.replayStatus.message = `A simular ${i + 1}/${historyResults.length} volatilidade(s) (${PERIODS[this.period].label})...`;
          this.renderHeaderAndSummary();
        }
      }

      const finalRobots = activeRunRobots();
      if (!finalRobots.length) return;

      const finishEpoch = Math.floor(Date.now() / 1000);
      // Seleciona o melhor mercado (ou adota mercado fixo escolhido) para cada robô e sincroniza estado
      finalRobots.forEach(r => {
        if (!options.preserveExistingTrades || r.ops === 0) {
          r.evaluateBestMarket({ adoptWinningLedger: true, periodLabel: PERIODS[this.period].label });
        } else {
          r.evaluateBestMarket({ adoptWinningLedger: false });
        }
        r.finalizeWindowIfElapsed(finishEpoch);
      });

      if (uiNonce === this._replayNonce) {
        this.replayStatus = {
          active: false,
          progressPct: 100,
          message: '',
          partialNotices: partialNotices.slice(0, 3)
        };
      }

      this._persist();
      this.renderAll();
    },

    _replayMarketTicksChunked(symbol, ticks, targetRobots, robotTokens) {
      return new Promise(resolve => {
        const CHUNK = 450;
        let cursor = 0;
        const step = () => {
          const valid = targetRobots.filter(r => r._replayToken === robotTokens.get(r.id) && this.robots.includes(r));
          if (!valid.length) {
            resolve();
            return;
          }
          const end = Math.min(ticks.length, cursor + CHUNK);
          for (let j = cursor; j < end; j++) {
            const tk = ticks[j];
            for (let ri = 0; ri < valid.length; ri++) {
              valid[ri].processTick(tk, { replayBatch: true });
            }
          }
          cursor = end;
          if (cursor < ticks.length) {
            setTimeout(step, 0);
          } else {
            resolve();
          }
        };
        step();
      });
    },

    _onLiveTick(tick) {
      if (!this.robots.length) return;
      let shouldPersist = false;

      for (let i = 0; i < this.robots.length; i++) {
        const robot = this.robots[i];
        const wasCompleted = robot.completed;
        const res = robot.processTick(tick, { replayBatch: false });
        if (res?.settledTrade) {
          shouldPersist = true;
          if (res.settledTrade.marketId === robot.selectedMarket) {
            this._recordGeneralEvent({
              kind: 'TRADE',
              robotId: robot.id,
              strategyName: robot.strategySnapshot.name,
              market: res.settledTrade.marketShort,
              contract: res.settledTrade.contract,
              stake: res.settledTrade.stake,
              profit: res.settledTrade.profit,
              win: res.settledTrade.win,
              cycle: robot.bankroll.cycle,
              message: `Banca: $${robot.bankroll.current.toFixed(2)}`
            });
          }
          robot.evaluateBestMarket({ adoptWinningLedger: false });
        }
        if (!wasCompleted && robot.completed) {
          shouldPersist = true;
        }
      }

      if (shouldPersist) this._persist();
      this.scheduleRender();
    },

    _recordGeneralEvent(evt) {
      this.generalHistory.unshift({
        id: 'gh-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
        time: new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        ...evt
      });
      if (this.generalHistory.length > 300) this.generalHistory.pop();
    },

    _persist() {
      if (window.state) {
        window.state.sinais = this.exportState();
      }
      if (typeof window.saveState === 'function') {
        try {
          window.saveState();
        } catch (_) {}
      }
    },

    exportState() {
      return {
        period: this.period,
        robots: this.robots.map(r => r.exportData()),
        generalHistory: this.generalHistory.slice(0, 200),
        archivedPeriodRuns: this.archivedPeriodRuns.slice(0, 20)
      };
    },

    /**
     * =========================================================================
     * RENDERIZAÇÃO DE INTERFACE PREMIUM (THROTTLED)
     * =========================================================================
     */
    scheduleRender() {
      if (this._renderTimer) return;
      this._renderTimer = setTimeout(() => {
        this._renderTimer = null;
        this.renderAll();
      }, 180);
    },

    renderAll() {
      this.renderHeaderAndSummary();
      this.renderRobotCards();
      this.renderGeneralHistory();
      if (this.detailRobotId && document.getElementById('sinaisDetailModal')?.classList.contains('show')) {
        this.renderDetailModal(this.detailRobotId);
      }
      if (document.getElementById('sinaisCompareModal')?.classList.contains('show')) {
        this.renderCompareModal();
      }
    },

    renderHeaderAndSummary() {
      const periodBtns = document.querySelectorAll('.sin-period-btn');
      periodBtns.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.period === this.period);
      });

      const countEl = document.getElementById('sinaisActiveCount');
      if (countEl) countEl.textContent = `${this.robots.length} / ${MAX_ROBOTS}`;

      const addBtn = document.getElementById('sinaisAddBtn');
      if (addBtn) {
        addBtn.disabled = this.robots.length >= MAX_ROBOTS;
        addBtn.title = this.robots.length >= MAX_ROBOTS ? `Limite máximo de ${MAX_ROBOTS} robôs atingido` : 'Adicionar estratégia para simular';
      }

      const health = this.hub.getHubHealth();
      const statusBadge = document.getElementById('sinaisSysBadge');
      const statusText = document.getElementById('sinaisSysStatusText');
      if (statusBadge && statusText) {
        if (this.replayStatus.active) {
          statusBadge.className = 'sin-sys-pill loading';
          statusText.textContent = `REPLAY ${this.replayStatus.progressPct}%`;
        } else if (this.robots.length === 0) {
          statusBadge.className = 'sin-sys-pill idle';
          statusText.textContent = 'AGUARDANDO ROBÔS';
        } else if (health.onlinePools > 0) {
          statusBadge.className = 'sin-sys-pill live';
          statusText.textContent = `LIVE · ${health.subscribedCount}/10 MERCADOS`;
        } else {
          statusBadge.className = 'sin-sys-pill warn';
          statusText.textContent = 'A RECONECTAR WS...';
        }
      }

      const replayBar = document.getElementById('sinaisReplayNotice');
      if (replayBar) {
        if (this.replayStatus.active) {
          replayBar.style.display = 'flex';
          replayBar.className = 'sin-notice info';
          replayBar.innerHTML = `<span class="sin-spinner"></span><span>${esc(this.replayStatus.message)}</span><b style="margin-left:auto">${this.replayStatus.progressPct}%</b>`;
        } else if (this.replayStatus.partialNotices?.length) {
          replayBar.style.display = 'flex';
          replayBar.className = 'sin-notice warn';
          replayBar.innerHTML = `<span>⚠ ${esc(this.replayStatus.partialNotices[0])}</span><button class="sin-mini-close" onclick="window.SinaisEngine.dismissNotice()">×</button>`;
        } else {
          replayBar.style.display = 'none';
        }
      }

      // Resumo Geral
      const totalOps = this.robots.reduce((acc, r) => acc + r.ops, 0);
      const totalWins = this.robots.reduce((acc, r) => acc + r.wins, 0);
      const totalLosses = this.robots.reduce((acc, r) => acc + r.losses, 0);
      const totalProfit = this.robots.reduce((acc, r) => acc + r.netProfit, 0);
      const avgWr = totalOps > 0 ? Math.round((totalWins / totalOps) * 100) : 0;
      const topRobot = [...this.robots].sort((a, b) => (b.netProfit - a.netProfit) || (b.getWinRate() - a.getWinRate()))[0];

      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('sinSumActive', `${this.robots.filter(r => !r.paused).length}/${this.robots.length}`);
      setTxt('sinSumOps', String(totalOps));
      setTxt('sinSumWinsLosses', `${totalWins}W / ${totalLosses}L`);
      setTxt('sinSumWinRate', `${avgWr}%`);

      const plEl = document.getElementById('sinSumProfit');
      if (plEl) {
        plEl.textContent = `${totalProfit >= 0 ? '+' : '-'}$${Math.abs(totalProfit).toFixed(2)}`;
        plEl.className = `sin-sum-val ${totalProfit >= 0 ? 'profit' : 'loss'}`;
      }
      setTxt('sinSumBestRobot', topRobot && topRobot.ops > 0 ? `${topRobot.strategySnapshot.name} (${topRobot.getWinRate()}%)` : '—');
    },

    dismissNotice() {
      this.replayStatus.partialNotices = [];
      this.renderHeaderAndSummary();
    },

    _buildSparklineSvg(values, baseline = INITIAL_BANKROLL) {
      const pts = Array.isArray(values) && values.length >= 2 ? values : [baseline, baseline];
      const w = 180;
      const h = 34;
      const min = Math.min(...pts);
      const max = Math.max(...pts);
      const span = Math.max(1, max - min);
      const coords = pts.map((v, i) => {
        const x = (i / (pts.length - 1)) * (w - 4) + 2;
        const y = h - 4 - ((v - min) / span) * (h - 8);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(' ');
      const last = pts[pts.length - 1];
      const color = last >= baseline ? '#00f5a0' : '#ff5570';
      return `<svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polyline fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${coords}" /></svg>`;
    },

    renderRobotCards() {
      const grid = document.getElementById('sinaisCardsGrid');
      if (!grid) return;

      if (!this.robots.length) {
        grid.innerHTML = `
          <div class="sin-empty-state">
            <div class="sin-empty-icon">📡</div>
            <h3>Nenhum robô em simulação no painel SINAIS</h3>
            <p>Adicione até <b>10 estratégias simultâneas</b> com <b>banca editável</b>, <b>volatilidade fixa ou automática</b> e <b>limite opcional de minutos/hora final</b> em modo <b>100% virtual</b>.</p>
            <button class="btn primary" onclick="window.SinaisEngine.openPicker('add')">＋ Adicionar Primeira Estratégia</button>
          </div>
        `;
        return;
      }

      grid.innerHTML = this.robots.map((r, idx) => {
        const mktDef = getMarketsDef().find(m => m.id === r.selectedMarket) || { short: r.selectedMarket };
        const winRate = r.getWinRate();
        const isAi = isAiStrat(r.strategySnapshot);
        const typeBadge = isAi
          ? `<span class="sin-type-badge ai">${aiIcon(13)} IA</span>`
          : (isHybridStrat(r.strategySnapshot)
            ? `<span class="sin-type-badge hyb">⚡ Híbrida</span>`
            : `<span class="sin-type-badge std">🤖 Padrão</span>`);

        const statusCls = r.status === 'CONCLUÍDO'
          ? 'concluido'
          : (r.status === 'ATIVO'
            ? 'ativo'
            : (r.status === 'PAUSADO' ? 'pausado' : (r.status === 'SEM SINAL' ? 'semsinal' : 'analisar')));

        const lastResHtml = r.lastResult
          ? `<span class="sin-res-pill ${r.lastResult.win ? 'win' : 'loss'}">${r.lastResult.win ? '✓ WIN' : '✗ LOSS'} ${r.lastResult.profit >= 0 ? '+' : '-'}$${Math.abs(r.lastResult.profit).toFixed(2)}</span>`
          : `<span class="sin-res-pill neutral">Sem ops</span>`;

        const resetBannerHtml = r.resetBanner
          ? `<div class="sin-reset-alert"><span>↺ Reinício automático para $${r.bankroll.initial.toFixed(2)} USD (Ciclo #${r.bankroll.cycle})</span><button onclick="window.SinaisEngine.clearResetBanner('${esc(r.id)}')" title="Ocultar aviso">×</button></div>`
          : '';

        const sampleBadge = r.marketMode === 'manual'
          ? `<span class="sin-mkt-pill locked" title="Volatilidade fixa selecionada pelo utilizador">📌 ${esc(mktDef.short)} (FIXO)</span>`
          : (r.bestMarketQualified
            ? `<span class="sin-mkt-pill best" title="Melhor volatilidade validada por amostra mínima (${MIN_MARKET_SAMPLES}+ ops)">★ ${esc(mktDef.short)}</span>`
            : `<span class="sin-mkt-pill sampling" title="A validar volatilidades (mínimo ${MIN_MARKET_SAMPLES} ops)">◎ ${esc(mktDef.short)}</span>`);

        const endBadgeStr = formatEndBadge(r.endConfig, r.windowEndEpoch);
        const endChipHtml = endBadgeStr ? `<span class="sin-window-chip">${esc(endBadgeStr)}</span>` : '';

        const selTicks = (r.marketEvals?.[r.selectedMarket]?.ticks || []).slice(-10);
        const ticksStripHtml = Array.from({ length: 10 }, (_, i) => {
          if (i >= selTicks.length) {
            return `<div class="h-tick-box">—</div>`;
          }
          const tk = selTicks[i];
          const isLast = i === selTicks.length - 1;
          let cls = 'h-tick-box';
          let marker = '';
          if (tk.outcome === 'win') {
            cls += ' win-digit';
            marker = '<span class="h-tick-marker win">✓</span>';
          } else if (tk.outcome === 'loss') {
            cls += ' loss-digit';
            marker = '<span class="h-tick-marker loss">✗</span>';
          } else if (isLast) {
            cls += ' latest';
          }
          return `<div class="${cls}">${tk.digit}${marker}</div>`;
        }).join('');

        return `
          <article class="sin-card ${r.paused ? 'paused' : ''}" data-robot-id="${esc(r.id)}">
            <div class="sin-card-head">
              <div class="sin-card-title-col">
                <div class="sin-card-badges">
                  <span class="sin-slot-num">#${idx + 1}</span>
                  ${typeBadge}
                  <span class="sin-status-pill ${statusCls}">${esc(r.status)}</span>
                  ${endChipHtml}
                </div>
                <h3 class="sin-card-name" title="${esc(r.strategySnapshot.name)}">${esc(r.strategySnapshot.name)}</h3>
              </div>
              <div class="sin-card-mkt-col">
                ${sampleBadge}
                <span class="sin-contract-chip">${esc(formatContract(r.strategySnapshot.contract))}</span>
              </div>
            </div>

            ${resetBannerHtml}

            <div class="sin-bankroll-strip">
              <div>
                <span class="sin-micro-lbl">BANCA VIRTUAL (BASE $${r.bankroll.initial.toFixed(0)} · C#${r.bankroll.cycle})</span>
                <div class="sin-bankroll-val">$${r.bankroll.current.toFixed(2)} <small>USD</small></div>
              </div>
              <div style="text-align:right">
                <span class="sin-micro-lbl">LUCRO / PREJUÍZO</span>
                <div class="sin-pl-val ${r.netProfit >= 0 ? 'profit' : 'loss'}">${r.netProfit >= 0 ? '+' : '-'}$${Math.abs(r.netProfit).toFixed(2)}</div>
              </div>
            </div>

            <div class="sin-sparkline">${this._buildSparklineSvg(r.equityCurve, r.bankroll.initial)}</div>

            <div>
              <div class="sin-micro-lbl" style="margin-bottom:4px">TICKS AO VIVO (${esc(mktDef.short)})</div>
              <div class="h-ticks-row">${ticksStripHtml}</div>
            </div>

            <div class="sin-stats-grid">
              <div class="sin-stat"><label>Operações</label><b>${r.ops}</b></div>
              <div class="sin-stat win"><label>WIN</label><b>${r.wins}</b></div>
              <div class="sin-stat loss"><label>LOSS</label><b>${r.losses}</b></div>
              <div class="sin-stat"><label>Win Rate</label><b class="${winRate >= 55 ? 'profit' : (winRate > 0 && winRate < 45 ? 'loss' : '')}">${winRate}%</b></div>
              <div class="sin-stat"><label>Seq. WIN</label><b class="profit">${r.maxWinStreak}</b></div>
              <div class="sin-stat"><label>Seq. LOSS</label><b class="loss">${r.maxLossStreak}</b></div>
            </div>

            <div class="sin-activity-box">
              <div class="sin-act-row"><span>Último sinal</span><b>${esc(r.lastSignal)}</b></div>
              <div class="sin-act-row"><span>Última op.</span><b>${esc(r.lastOperation)}</b></div>
              <div class="sin-act-row"><span>Último resultado</span>${lastResHtml}</div>
              <div class="sin-act-row"><span>Hora última entrada</span><b>${formatTime(r.lastEntryEpoch)}</b></div>
              <div class="sin-act-row"><span>Execução</span><b id="sinExecTime_${esc(r.id)}">${r.completed ? 'Finalizado' : formatDurationMs(Date.now() - r.startedAtMs)}</b></div>
              <div class="sin-act-next">${esc(r.nextAnalysisText)}</div>
            </div>

            <div class="sin-card-actions">
              <button class="btn small ${r.paused ? 'primary' : ''}" ${r.completed ? 'disabled' : ''} onclick="window.SinaisEngine.togglePauseRobot('${esc(r.id)}')">${r.paused ? '▶ Retomar' : '⏸ Pausar'}</button>
              <button class="btn small" onclick="window.SinaisEngine.restartRobot('${esc(r.id)}')" title="Reiniciar banca para $${r.bankroll.initial.toFixed(2)} USD">↺ Reiniciar</button>
              <button class="btn small" onclick="window.SinaisEngine.openPicker('replace', '${esc(r.id)}')" title="Substituir estratégia">⇄ Substituir</button>
              <button class="btn small" onclick="window.SinaisEngine.openRobotDetail('${esc(r.id)}')" title="Histórico e volatilidades">📊 Detalhes</button>
              <button class="btn small danger" onclick="window.SinaisEngine.removeRobot('${esc(r.id)}')" title="Remover robô">🗑</button>
            </div>
          </article>
        `;
      }).join('');
    },

    clearResetBanner(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      if (r) {
        r.resetBanner = null;
        this.renderRobotCards();
      }
    },

    renderGeneralHistory() {
      const tbody = document.getElementById('sinaisGeneralHistoryBody');
      if (!tbody) return;
      if (!this.generalHistory.length) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:18px">Ainda sem operações ou eventos registados no módulo SINAIS.</td></tr>`;
        return;
      }
      tbody.innerHTML = this.generalHistory.slice(0, 80).map(item => {
        const resCell = item.win === true
          ? `<span class="h-tag-win">WIN +$${Math.abs(Number(item.profit || 0)).toFixed(2)}</span>`
          : (item.win === false
            ? `<span class="h-tag-loss">LOSS -$${Math.abs(Number(item.profit || 0)).toFixed(2)}</span>`
            : `<span style="color:var(--muted)">${esc(item.message || 'Evento')}</span>`);
        return `
          <tr>
            <td>${esc(item.time)}</td>
            <td><b>${esc(item.strategyName)}</b></td>
            <td>${esc(item.market)}</td>
            <td>${esc(item.contract)}</td>
            <td>${item.stake ? '$' + Number(item.stake).toFixed(2) : '—'}</td>
            <td>#${item.cycle || 1}</td>
            <td>${resCell}</td>
          </tr>
        `;
      }).join('');
    },

    _syncPickerMgOptions() {
      const mgTypeSel = document.getElementById('sinPickMgType');
      if (!mgTypeSel) return;
      const cur = mgTypeSel.value || 'strategy_default';
      const libs = window.UniversalMartingale?.library ? window.UniversalMartingale.library.getAll() : [];
      mgTypeSel.innerHTML = `
        <option value="strategy_default">Padrão da Estratégia</option>
        <option value="parcels">Parcelado (N etapas)</option>
        <option value="classic">Clássico (Multiplicador)</option>
        <option value="target_recovery">Recuperação Exata (Payout)</option>
        <option value="accumulated_recovery">Acumulado + Lucro Alvo</option>
        <option value="fibonacci">Fibonacci</option>
        <option value="anti">Anti-Martingale</option>
        <option value="custom">Sequência Personalizada</option>
        <option value="none">Não usar (Stake fixa)</option>
        ${libs.length ? `<optgroup label="📚 Biblioteca Universal">${libs.map(m => `<option value="lib:${esc(m.id)}">${m.aiGenerated ? '✨ ' : (m.type === 'parceled' ? '⚖ ' : '📘 ')}${esc(m.name)}</option>`).join('')}</optgroup>` : ''}
      `;
      if (Array.from(mgTypeSel.options || []).some(o => o.value === cur)) {
        mgTypeSel.value = cur;
      }
    },

    _populatePickerConfig(replaceRobot) {
      const bankInput = document.getElementById('sinPickBankroll');
      const mktSelect = document.getElementById('sinPickMarket');
      this._syncPickerMgOptions();
      const mgTypeSel = document.getElementById('sinPickMgType');
      const mgStagesSel = document.getElementById('sinPickMgStages');
      const endModeSel = document.getElementById('sinPickEndMode');
      const minInput = document.getElementById('sinPickMinutes');
      const timeInput = document.getElementById('sinPickEndTime');

      if (mktSelect) {
        const defs = getMarketsDef();
        mktSelect.innerHTML = `<option value="AUTO">⚡ Automática (Todas 10 volatilidades)</option>` +
          defs.map(m => `<option value="${esc(m.id)}">${esc(m.short)} — ${esc(m.name)}</option>`).join('');
      }

      if (replaceRobot) {
        if (bankInput) bankInput.value = String(replaceRobot.initialBankroll || INITIAL_BANKROLL);
        if (mktSelect) mktSelect.value = replaceRobot.marketMode === 'manual' && replaceRobot.lockedMarket ? replaceRobot.lockedMarket : 'AUTO';
        if (mgTypeSel) mgTypeSel.value = replaceRobot.mgConfig?.type || 'strategy_default';
        if (mgStagesSel) mgStagesSel.value = String(replaceRobot.mgConfig?.stages || 2);
        if (endModeSel) endModeSel.value = replaceRobot.endConfig?.mode || 'none';
        if (minInput && replaceRobot.endConfig?.minutes) minInput.value = String(replaceRobot.endConfig.minutes);
        if (timeInput && replaceRobot.endConfig?.timeStr) timeInput.value = replaceRobot.endConfig.timeStr;
      } else {
        if (bankInput && !bankInput.value) bankInput.value = String(INITIAL_BANKROLL);
        if (mgTypeSel) mgTypeSel.value = 'strategy_default';
        if (mgStagesSel) mgStagesSel.value = '2';
        if (endModeSel) endModeSel.value = 'none';
      }

      this.onPickerMgTypeChange();
      this.onPickerEndModeChange();
    },

    onPickerMgTypeChange() {
      const mgType = document.getElementById('sinPickMgType')?.value || 'strategy_default';
      const wrap = document.getElementById('sinPickMgStagesWrap');
      if (wrap) wrap.style.display = mgType === 'parcels' ? 'block' : 'none';
      this.updatePickerPreview();
    },

    onPickerEndModeChange() {
      const mode = document.getElementById('sinPickEndMode')?.value || 'none';
      const minWrap = document.getElementById('sinPickMinutesWrap');
      const timeWrap = document.getElementById('sinPickTimeWrap');
      if (minWrap) minWrap.style.display = mode === 'minutes' ? 'block' : 'none';
      if (timeWrap) timeWrap.style.display = mode === 'time' ? 'block' : 'none';
      if (mode === 'time') {
        const timeInput = document.getElementById('sinPickEndTime');
        if (timeInput && !timeInput.value) {
          const d = new Date();
          timeInput.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        }
      }
      this.updatePickerPreview();
    },

    updatePickerPreview() {
      const previewEl = document.getElementById('sinPickPreview');
      if (!previewEl) return;
      const opts = this._readPickerConfig();
      const nowSec = Math.floor(Date.now() / 1000);
      const startEpoch = computePeriodStartEpoch(this.period, nowSec);
      const mktTxt = opts.market === 'AUTO'
        ? '10 volatilidades (AUTO)'
        : (getMarketsDef().find(m => m.id === opts.market)?.short || opts.market);
      const mgTxt = opts.mgConfig?.type === 'parcels'
        ? `Parcelado ${opts.mgConfig.stages}x`
        : (opts.mgConfig?.type === 'classic' ? 'Clássico' : (opts.mgConfig?.type === 'none' ? 'Sem MG' : 'Padrão'));

      if (opts.endConfig.mode === 'none') {
        previewEl.innerHTML = `<span>Banca: <b>$${opts.initialBankroll.toFixed(2)}</b> · Mercado: <b>${esc(mktTxt)}</b> · MG: <b>${esc(mgTxt)}</b></span><span>Janela: <b>${formatTime(startEpoch)} → Contínuo</b></span>`;
        return;
      }
      const endEpoch = computeWindowEndEpoch(opts.endConfig, startEpoch, nowSec);
      const immediate = endEpoch && endEpoch <= nowSec;
      const desc = immediate ? 'Resultado imediato do histórico' : 'Replay + ao vivo até encerrar';
      previewEl.innerHTML = `<span>Banca: <b>$${opts.initialBankroll.toFixed(2)}</b> · Mercado: <b>${esc(mktTxt)}</b> · MG: <b>${esc(mgTxt)}</b></span><span>Janela: <b>${formatTime(startEpoch)} → ${formatTime(endEpoch)}</b> (${desc})</span>`;
    },

    _readPickerConfig() {
      const rawBank = Number(document.getElementById('sinPickBankroll')?.value);
      const initialBankroll = Number.isFinite(rawBank) && rawBank >= 1 ? +rawBank.toFixed(2) : INITIAL_BANKROLL;
      const market = document.getElementById('sinPickMarket')?.value || 'AUTO';
      const mgType = document.getElementById('sinPickMgType')?.value || 'strategy_default';
      const mgStagesRaw = Math.round(Number(document.getElementById('sinPickMgStages')?.value || 2));
      const mgStages = [2, 3, 4].includes(mgStagesRaw) ? mgStagesRaw : 2;
      const endMode = document.getElementById('sinPickEndMode')?.value || 'none';
      let endConfig = { mode: 'none' };
      if (endMode === 'minutes') {
        const mins = Math.max(1, Math.min(1440, Math.round(Number(document.getElementById('sinPickMinutes')?.value) || 30)));
        endConfig = { mode: 'minutes', minutes: mins };
      } else if (endMode === 'time') {
        const timeStr = String(document.getElementById('sinPickEndTime')?.value || '').trim();
        if (/^\d{1,2}:\d{2}$/.test(timeStr)) {
          endConfig = { mode: 'time', timeStr };
        }
      }
      return { initialBankroll, market, endConfig, mgConfig: normalizePickerMgConfig({ type: mgType, stages: mgStages }) };
    },

    openPicker(mode = 'add', replaceRobotId = null) {
      if (mode === 'add' && this.robots.length >= MAX_ROBOTS) {
        if (typeof window.toast === 'function') window.toast(`Limite máximo de ${MAX_ROBOTS} robôs simultâneos atingido.`);
        return;
      }
      this.pickerMode = mode;
      this.replaceTargetRobotId = replaceRobotId;

      const titleEl = document.getElementById('sinaisPickerTitle');
      if (titleEl) {
        titleEl.textContent = mode === 'replace' ? '⇄ Substituir Estratégia no SINAIS' : '＋ Adicionar Estratégia ao SINAIS';
      }

      const repRobot = replaceRobotId ? this.robots.find(r => r.id === replaceRobotId) : null;
      this._populatePickerConfig(repRobot);

      const listEl = document.getElementById('sinaisPickerList');
      const strategies = window.state?.strategies || [];
      if (listEl) {
        if (!strategies.length) {
          listEl.innerHTML = '<div class="notice warn">Nenhuma estratégia disponível. Crie uma em Estratégias primeiro.</div>';
        } else {
          listEl.innerHTML = strategies.map(s => {
            const isActiveElsewhere = this.robots.some(r => r.strategyId === s.id && r.id !== replaceRobotId);
            const isCurrentSlot = replaceRobotId && this.robots.some(r => r.id === replaceRobotId && r.strategyId === s.id);
            const isLocked = typeof window.isStrategyLockedForUser === 'function' && window.isStrategyLockedForUser(s);
            const isAi = isAiStrat(s);
            const isHyb = isHybridStrat(s);
            const icon = isAi ? aiIcon(16) : (isHyb ? '⚡' : '🤖');
            const kindLabel = isAi ? 'IA Kaizén' : (isHyb ? 'Híbrida' : 'Padrão');
            const disabled = isLocked || isActiveElsewhere || isCurrentSlot;
            const actionLabel = isLocked
              ? '🔑 Chave Premium'
              : (isActiveElsewhere
                ? 'Já em execução'
                : (isCurrentSlot ? 'Atual neste slot' : (mode === 'replace' ? 'Substituir' : 'Adicionar')));

            return `
              <div class="sin-picker-item ${disabled ? 'disabled' : ''}">
                <div class="sin-picker-meta">
                  <div class="sin-picker-title">${icon} <b>${esc(s.name)}</b> ${isLocked ? '<span class="premium-lock-badge">🔑 Chave Premium</span>' : ''}</div>
                  <div class="sin-picker-sub">${esc(kindLabel)} · ${esc(formatContract(s.contract))} · Stake base $${Number(s.stake || 0.35).toFixed(2)}</div>
                </div>
                <button class="btn small ${disabled ? '' : 'primary'}" ${disabled ? 'disabled' : ''} onclick="window.SinaisEngine.confirmPickerSelection('${esc(s.id)}')">${actionLabel}</button>
              </div>
            `;
          }).join('');
        }
      }

      if (typeof window.openModal === 'function') window.openModal('sinaisPickerModal');
    },

    confirmPickerSelection(strategyId) {
      const pickerOpts = this._readPickerConfig();
      if (this.pickerMode === 'replace' && this.replaceTargetRobotId) {
        const res = this.replaceRobot(this.replaceTargetRobotId, strategyId, pickerOpts);
        if (res.ok && typeof window.closeModal === 'function') window.closeModal('sinaisPickerModal');
      } else {
        const res = this.addRobot(strategyId, pickerOpts);
        if (res.ok && typeof window.closeModal === 'function') window.closeModal('sinaisPickerModal');
      }
    },

    openRobotDetail(robotId) {
      this.detailRobotId = robotId;
      this.renderDetailModal(robotId);
      if (typeof window.openModal === 'function') window.openModal('sinaisDetailModal');
    },

    renderDetailModal(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      const body = document.getElementById('sinaisDetailBody');
      const title = document.getElementById('sinaisDetailTitle');
      if (!r || !body) return;
      if (title) title.textContent = `📊 ${r.strategySnapshot.name} · Detalhes e Volatilidades`;

      const ranked = r.getRankedVolatilities();
      const volRows = ranked.map(v => `
        <tr class="${v.isSelected ? 'sin-row-best' : ''}">
          <td><b>${esc(v.short)}</b> ${v.isSelected ? '<span class="sin-best-tag">SELECIONADO</span>' : ''}</td>
          <td>${v.ops} ${v.qualified ? '' : `<small style="color:var(--muted)">(min ${MIN_MARKET_SAMPLES})</small>`}</td>
          <td class="profit">${v.wins}</td>
          <td class="loss">${v.losses}</td>
          <td><b>${v.winRate}%</b></td>
          <td class="${v.netProfit >= 0 ? 'profit' : 'loss'}">${v.netProfit >= 0 ? '+' : '-'}$${Math.abs(v.netProfit).toFixed(2)}</td>
          <td>$${v.bankrollCurrent.toFixed(2)} (C#${v.cycle})</td>
          <td>${v.maxWinStreak}W / ${v.maxLossStreak}L</td>
          <td><b>${v.ops > 0 ? v.score : '—'}</b></td>
        </tr>
      `).join('');

      const histRows = r.history.length
        ? r.history.slice(0, 80).map(h => {
            if (h.kind === 'BANKROLL_RESET' || h.kind === 'MARKET_SWITCH') {
              return `<tr class="sin-row-event"><td>${esc(h.time)}</td><td>${esc(h.market)}</td><td><b>${esc(h.contract)}</b></td><td>#${h.cycle}</td><td colspan="2">${esc(h.message)}</td></tr>`;
            }
            return `
              <tr>
                <td>${esc(h.time)}</td>
                <td>${esc(h.market)}</td>
                <td>${esc(h.contract)}</td>
                <td>#${h.cycle || 1}</td>
                <td>$${Number(h.stake || 0).toFixed(2)}</td>
                <td class="${h.win ? 'profit' : 'loss'}">${h.win ? 'WIN' : 'LOSS'} (${h.profit >= 0 ? '+' : '-'}$${Math.abs(Number(h.profit || 0)).toFixed(2)})</td>
              </tr>
            `;
          }).join('')
        : '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:16px">Sem histórico registado para este robô ainda.</td></tr>';

      const detailMktDef = getMarketsDef().find(m => m.id === r.selectedMarket) || { short: r.selectedMarket };
      const detailTicks = (r.marketEvals?.[r.selectedMarket]?.ticks || []).slice(-10);
      const detailTicksHtml = Array.from({ length: 10 }, (_, i) => {
        if (i >= detailTicks.length) return `<div class="h-tick-box">—</div>`;
        const tk = detailTicks[i];
        const isLast = i === detailTicks.length - 1;
        let cls = 'h-tick-box';
        let marker = '';
        if (tk.outcome === 'win') {
          cls += ' win-digit';
          marker = '<span class="h-tick-marker win">✓</span>';
        } else if (tk.outcome === 'loss') {
          cls += ' loss-digit';
          marker = '<span class="h-tick-marker loss">✗</span>';
        } else if (isLast) {
          cls += ' latest';
        }
        return `<div class="${cls}">${tk.digit}${marker}</div>`;
      }).join('');

      body.innerHTML = `
        <div class="sin-detail-kpis">
          <div class="sin-stat"><label>Banca Atual</label><b>$${r.bankroll.current.toFixed(2)}</b></div>
          <div class="sin-stat"><label>Ciclo / Resets</label><b>#${r.bankroll.cycle} (${r.bankroll.resetCount} resets)</b></div>
          <div class="sin-stat"><label>Lucro Acum.</label><b class="profit">+$${r.bankroll.accumulatedProfit.toFixed(2)}</b></div>
          <div class="sin-stat"><label>Prejuízo Acum.</label><b class="loss">-$${r.bankroll.accumulatedLoss.toFixed(2)}</b></div>
        </div>

        <div style="margin-top:12px">
          <div class="sin-micro-lbl" style="margin-bottom:5px">TICKS AO VIVO — ${esc(detailMktDef.short)} (ÚLTIMOS 10)</div>
          <div class="h-ticks-row">${detailTicksHtml}</div>
        </div>

        <h4 style="margin:14px 0 8px">Desempenho por Volatilidade (10 Mercados Isolados)</h4>
        <div class="tablewrap" style="max-height:240px">
          <table>
            <thead><tr><th>Mercado</th><th>Ops</th><th>WIN</th><th>LOSS</th><th>Acerto</th><th>P/L</th><th>Banca</th><th>Seq.</th><th>Score</th></tr></thead>
            <tbody>${volRows}</tbody>
          </table>
        </div>

        <h4 style="margin:16px 0 8px">Histórico Individual & Ciclos de Banca</h4>
        <div class="tablewrap" style="max-height:240px">
          <table>
            <thead><tr><th>Hora</th><th>Mercado</th><th>Contrato</th><th>Ciclo</th><th>Stake</th><th>Resultado / Evento</th></tr></thead>
            <tbody>${histRows}</tbody>
          </table>
        </div>
      `;
    },

    openCompareModal() {
      this.renderCompareModal();
      if (typeof window.openModal === 'function') window.openModal('sinaisCompareModal');
    },

    renderCompareModal() {
      const body = document.getElementById('sinaisCompareBody');
      if (!body) return;
      if (!this.robots.length) {
        body.innerHTML = '<div class="notice">Adicione pelo menos 1 robô ao SINAIS para comparar desempenhos.</div>';
        return;
      }

      const sorted = [...this.robots].sort((a, b) => (b.netProfit - a.netProfit) || (b.getWinRate() - a.getWinRate()));
      body.innerHTML = `
        <div class="tablewrap" style="max-height:420px">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Estratégia</th>
                <th>Melhor Mercado</th>
                <th>Estado</th>
                <th>Ops</th>
                <th>WIN / LOSS</th>
                <th>Win Rate</th>
                <th>Banca (Ciclo)</th>
                <th>P/L Virtual</th>
                <th>Máx. Seq.</th>
              </tr>
            </thead>
            <tbody>
              ${sorted.map((r, i) => {
                const mktDef = getMarketsDef().find(m => m.id === r.selectedMarket) || { short: r.selectedMarket };
                const wr = r.getWinRate();
                return `
                  <tr class="${i === 0 && r.ops > 0 ? 'sin-row-best' : ''}">
                    <td><b>${i + 1}º</b></td>
                    <td><b>${esc(r.strategySnapshot.name)}</b></td>
                    <td><span class="sin-mkt-pill best">${esc(mktDef.short)}</span></td>
                    <td>${esc(r.status)}</td>
                    <td>${r.ops}</td>
                    <td><span class="profit">${r.wins}</span> / <span class="loss">${r.losses}</span></td>
                    <td><b>${wr}%</b></td>
                    <td>$${r.bankroll.current.toFixed(2)} (C#${r.bankroll.cycle})</td>
                    <td class="${r.netProfit >= 0 ? 'profit' : 'loss'}"><b>${r.netProfit >= 0 ? '+' : '-'}$${Math.abs(r.netProfit).toFixed(2)}</b></td>
                    <td>${r.maxWinStreak}W / ${r.maxLossStreak}L</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    }
  };

  window.SinaisEngine = SinaisEngine;
  window.SinaisMarketHub = SinaisMarketHub;
  window.SinaisRobot = SinaisRobot;
  window.sinaisSettleContract = settleContractOutcome;
  window.sinaisEvalNodeIsolated = evalNodeIsolated;
})(window);
