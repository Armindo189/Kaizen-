/**
 * ============================================================================
 * KAIZÉN AUTONOMOUS — SISTEMA DE EXECUÇÃO ESTATÍSTICA AUTÓNOMA (FASE 3)
 * - 100% Determinístico & Estatístico Local (ZERO dependência de Gemini / LLMs)
 * - Arquitetura de 10 Módulos Coesos:
 *   1. StrategyDiscovery         6. RiskGuardian
 *   2. MarketIntelligence        7. ContractManager
 *   3. StatisticalBrain          8. ExecutionController + LiveExecutionSafetyGateway
 *   4. DecisionEngine            9. SessionManager
 *   5. StrategyRotationController 10. OperationalMemory (+ Replay)
 * - Toda execução REAL reutiliza exclusivamente window.DerivCentralExecutionGateway
 *   (state.authWs + handlePublic + handleDerivOpenContract).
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

  const SUPPORTED_DERIV_CONTRACTS = new Set([
    'DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH', 'DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'
  ]);

  const RISK_PROFILES = {
    Conservador: {
      label: 'Conservador',
      minWinRate: 85,
      minOosWinRate: 78,
      minSampleApproval: 14,
      minOosOps: 4,
      minWinsRequired: 10,
      minMaxWinStreak: 2,
      minExpectancy: 0.03,
      maxDrawdownRatio: 0.16,
      maxLossStreakAllowed: 2,
      maxOosDecay: 14,
      minPayoutRatio: 1.08,
      maxMartingaleRuinProb: 0.03,
      defaultStakePct: 0.01,
      maxStakePct: 0.03,
      defaultMaxExposurePct: 0.15,
      hysteresisMargin: 9,
      recMinWinRate: 87,
      recMinOosWinRate: 80,
      recMinSample: 14,
      recMaxLossStreak: 2,
      recMaxDrawdownRatio: 0.14,
      recMaxOosDecay: 12,
      recMinExpectancy: 0.04
    },
    Equilibrado: {
      label: 'Equilibrado',
      minWinRate: 52,
      minOosWinRate: 48,
      minSampleApproval: 8,
      minOosOps: 3,
      minWinsRequired: 4,
      minMaxWinStreak: 1,
      minExpectancy: 0.01,
      maxDrawdownRatio: 0.35,
      maxLossStreakAllowed: 4,
      maxOosDecay: 20,
      minPayoutRatio: 1.10,
      maxMartingaleRuinProb: 0.08,
      defaultStakePct: 0.02,
      maxStakePct: 0.05,
      defaultMaxExposurePct: 0.28,
      hysteresisMargin: 6,
      recMinWinRate: 55,
      recMinOosWinRate: 50,
      recMinSample: 8,
      recMaxLossStreak: 4,
      recMaxDrawdownRatio: 0.32,
      recMaxOosDecay: 18,
      recMinExpectancy: 0.015
    },
    Agressivo: {
      label: 'Agressivo',
      minWinRate: 35,
      minOosWinRate: 32,
      minSampleApproval: 7,
      minOosOps: 3,
      minWinsRequired: 3,
      minMaxWinStreak: 1,
      minExpectancy: 0.005,
      maxDrawdownRatio: 0.50,
      maxLossStreakAllowed: 6,
      maxOosDecay: 24,
      minPayoutRatio: 1.15,
      preferredMinPayoutRatio: 1.45,
      maxMartingaleRuinProb: 0.13,
      defaultStakePct: 0.035,
      maxStakePct: 0.08,
      defaultMaxExposurePct: 0.45,
      hysteresisMargin: 5,
      recMinWinRate: 40,
      recMinOosWinRate: 36,
      recMinSample: 7,
      recMaxLossStreak: 5,
      recMaxDrawdownRatio: 0.45,
      recMaxOosDecay: 22,
      recMinExpectancy: 0.01
    }
  };

  const SESSION_STATES = {
    IDLE: 'IDLE',
    ANALYSING: 'ANALYSING',
    AWAITING_FILTER_OVERRIDE: 'AWAITING_FILTER_OVERRIDE',
    OPERATING: 'OPERATING',
    PAUSED: 'PAUSED',
    STOPPING: 'STOPPING',
    EMERGENCY_STOPPING: 'EMERGENCY_STOPPING',
    RECOVERING: 'RECOVERING',
    COMPLETED: 'COMPLETED',
    ERROR: 'ERROR'
  };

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

  function nowIso() {
    return new Date().toISOString();
  }

  function getLastDigitLocal(price, pipSize) {
    if (typeof window.getLastDigit === 'function') return window.getLastDigit(price, pipSize);
    const p = Math.min(8, Math.max(0, Number(pipSize ?? 2)));
    return Number(Number(price).toFixed(p).replace('.', '').slice(-1));
  }

  function counts10Local(digits) {
    if (typeof window.counts10 === 'function') return window.counts10(digits);
    const c = new Array(10).fill(0);
    for (let i = 0; i < digits.length; i++) {
      const d = Number(digits[i]);
      if (d >= 0 && d <= 9) c[d]++;
    }
    return c;
  }

  function wilsonLowerBound(wins, total) {
    if (!total || total <= 0) return 0;
    const z = 1.645;
    const p = wins / total;
    const denom = 1 + (z * z) / total;
    const centre = p + (z * z) / (2 * total);
    const margin = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
    return Math.max(0, (centre - margin) / denom);
  }

  function resolvePayoutRatioLocal(strategy, marketId, contract) {
    const c = contract || strategy?.contract || {};
    const cType = String(c.type || 'DIGITOVER').toUpperCase();
    const barrier = Number(c.barrier ?? (cType === 'DIGITUNDER' ? 7 : 1));
    const book = strategy?.config?.payoutBook || strategy?.payoutBook;
    if (book && typeof book === 'object') {
      const dur = c.duration || 1;
      const bVal = c.barrier !== undefined ? c.barrier : '';
      const k1 = `${marketId}|${cType}|${bVal}|${dur}|USD`;
      const k2 = `${marketId}|${cType}|${bVal}|${dur}`;
      const k3 = `${marketId}|${cType}`;
      const found = book[k1] ?? book[k2] ?? book[k3];
      if (Number.isFinite(Number(found)) && Number(found) > 1) return Number(found);
    }
    const cfg = strategy?.payoutConfig;
    if (cfg && cfg.mode === 'online' && Number.isFinite(Number(cfg.value)) && Number(cfg.value) > 100) {
      return Number(cfg.value) / 100;
    }
    if (typeof window.getDerivContractPayoutRatio === 'function') {
      try {
        const r = Number(window.getDerivContractPayoutRatio(cType, barrier));
        if (Number.isFinite(r) && r > 1) return r;
      } catch (_) {}
    }
    if (cType === 'DIGITDIFF') return 1.098;
    if (cType === 'DIGITMATCH') return 9.0;
    if (cType === 'DIGITOVER') return +(Math.max(1.08, (10 / Math.max(1, 9 - barrier)) * 0.96)).toFixed(3);
    if (cType === 'DIGITUNDER') return +(Math.max(1.08, (10 / Math.max(1, barrier)) * 0.96)).toFixed(3);
    if (cType === 'DIGITEVEN' || cType === 'DIGITODD') return 1.96;
    return 1.95;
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

  // =========================================================================
  // MÓDULO 1 — StrategyDiscovery (Descoberta, Auditoria & Sandboxing Seguro)
  // =========================================================================
  const StrategyDiscovery = {
    auditAll(overrideList = null, selectionConfig = null) {
      let source = Array.isArray(overrideList) ? overrideList : (window.state?.strategies || []);
      const selMode = selectionConfig?.mode === 'selected' ? 'selected' : 'all';
      const selIds = Array.isArray(selectionConfig?.selectedIds) ? new Set(selectionConfig.selectedIds.map(String)) : null;
      const audited = [];

      source.forEach(raw => {
        if (!raw || typeof raw !== 'object' || raw.deleted) return;
        if (selMode === 'selected' && selIds && !selIds.has(String(raw.id || ''))) {
          return;
        }
        const locked = typeof window.isStrategyLockedForUser === 'function' ? Boolean(window.isStrategyLockedForUser(raw)) : false;
        if (locked) {
          audited.push({
            strategy: null,
            strategyId: raw.id || 'unknown',
            name: raw.name || raw.id || 'Bloqueado',
            compatibility: 'incompatible',
            reason: 'Estratégia bloqueada pela administração (Chave Premium).'
          });
          return;
        }

        const cloned = cloneDeep(raw);
        const item = this.auditSingle(cloned);
        audited.push(item);
      });

      return {
        all: audited,
        selectionMode: selMode,
        realCompatible: audited.filter(x => x.compatibility === 'real_compatible'),
        simCapable: audited.filter(x => x.compatibility === 'real_compatible' || x.compatibility === 'sim_only'),
        rejectedOrIssues: audited.filter(x => x.compatibility !== 'real_compatible' && x.compatibility !== 'sim_only')
      };
    },

    auditSingle(s) {
      const id = String(s.id || '');
      const name = String(s.name || id || 'Sem Nome');
      const isHybrid = Boolean(
        (typeof window.isHybridStrategy === 'function' && window.isHybridStrategy(s)) ||
        s.type === 'hybrid' || s.hybrid === true || s.config?.type === 'hybrid'
      );
      const hasJs = Boolean(s.engine === 'unified-js-v1' || s.type === 'js-ai' || s.code || s.script?.code);
      const cType = String(s.contract?.type || '').toUpperCase();

      // Verificar contrato base
      if (!hasJs && !isHybrid && !SUPPORTED_DERIV_CONTRACTS.has(cType)) {
        return {
          strategy: null,
          strategyId: id,
          name,
          compatibility: s.logic || s.entry ? 'needs_adaptation' : 'incompatible',
          reason: cType ? `Contrato "${cType}" não suportado para execução Deriv.` : 'Contrato Deriv ausente na estratégia.'
        };
      }

      if (hasJs) {
        const code = String(s.code || s.script?.code || '').trim();
        if (!code) {
          return { strategy: null, strategyId: id, name, compatibility: 'error', reason: 'Script JS vazio.' };
        }
        if (typeof window.buildUnifiedStrategySandbox === 'function') {
          try {
            const sb = window.buildUnifiedStrategySandbox(code, {
              name,
              market: s.market || 'R_10',
              silent: true,
              getNowMs: () => Date.now()
            });
            if (typeof sb.onStart === 'function') {
              sb.onStart({
                market: s.market || 'R_10',
                markets: [s.market || 'R_10'],
                tickInterval: 25,
                digitPercentages: new Array(10).fill(10),
                digitFrequencies: {},
                digitCounts: {},
                totalTicks: 0,
                ticks: [],
                lastDigits: [],
                balance: 100,
                strategy: s,
                config: s.config || {},
                parameters: s.parameterValues || {},
                orders: [],
                positions: [],
                session: { profit: 0, trades: 0, wins: 0, losses: 0 },
                isSimulated: true
              });
            }
            // Dry-run com tick sintético seguro apenas para detetar exceções imediatas
            if (typeof sb.onTick === 'function') {
              sb.clearOrders?.();
              sb.onTick({ price: 100.25, quote: 100.25, epoch: Math.floor(Date.now() / 1000), digit: 5, market: s.market || 'R_10' }, {
                market: s.market || 'R_10',
                markets: [s.market || 'R_10'],
                tickInterval: 25,
                digitPercentages: new Array(10).fill(10),
                digitFrequencies: { 0: 10, 1: 10, 2: 10, 3: 10, 4: 10, 5: 10, 6: 10, 7: 10, 8: 10, 9: 10 },
                digitCounts: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2, 7: 2, 8: 2, 9: 2 },
                totalTicks: 20,
                ticks: [],
                lastDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
                balance: 100,
                strategy: s,
                config: s.config || {},
                parameters: s.parameterValues || {},
                orders: [],
                positions: [],
                session: { profit: 0, trades: 0, wins: 0, losses: 0 },
                isSimulated: true
              });
              sb.clearOrders?.();
            }
          } catch (err) {
            return {
              strategy: null,
              strategyId: id,
              name,
              compatibility: 'error',
              reason: `Erro JS em sandbox: ${err?.message || err}`
            };
          }
        }
      } else if (!isHybrid) {
        const logic = s.logic || s.entry;
        if (!logic || (!logic.mode && !(Array.isArray(logic.rules) && logic.rules.length) && !logic.type)) {
          return {
            strategy: null,
            strategyId: id,
            name,
            compatibility: 'incompatible',
            reason: 'Regra de entrada manual ausente.'
          };
        }
      } else {
        if (!s.contract?.type && !s.decisionMode && !s.hybrid?.script && !(s.hybrid?.strategies?.length)) {
          return {
            strategy: null,
            strategyId: id,
            name,
            compatibility: 'needs_adaptation',
            reason: 'Estratégia híbrida sem decisão nem contrato definido.'
          };
        }
      }

      if (s.virtualOnly || s.simOnly) {
        return {
          strategy: s,
          strategyId: id,
          name,
          isHybrid,
          hasJs,
          compatibility: 'sim_only',
          reason: 'Marcada exclusivamente para simulação virtual.'
        };
      }

      const dur = Number(s.contract?.duration || 1);
      if (dur < 1 || dur > 10) {
        return {
          strategy: s,
          strategyId: id,
          name,
          isHybrid,
          hasJs,
          compatibility: 'needs_adaptation',
          reason: `Duração (${dur} ticks) fora do intervalo padrão Deriv 1–10 ticks.`
        };
      }

      return {
        strategy: s,
        strategyId: id,
        name,
        isHybrid,
        hasJs,
        compatibility: 'real_compatible',
        reason: 'Compatível com execução virtual e real na Deriv.'
      };
    }
  };

  // =========================================================================
  // MÓDULO 2 — MarketIntelligence (Histórico + Stream Multiplex Deduplicado)
  // =========================================================================
  class MarketIntelligence {
    constructor(opts = {}) {
      this.wsFactory = typeof opts.wsFactory === 'function' ? opts.wsFactory : null;
      this.histories = new Map();
      this.liveWs = null;
      this.liveActive = false;
      this.reqSeq = 60000;
      this.tickListeners = new Set();
      this._activeMarkets = [];
      this._keepAlive = false;
      this._reconnectTimer = null;
      this._reconnectAttempt = 0;
      this._lastHealthReconnectMs = 0;
      this._streamGeneration = 0;
      this.onStreamStatus = typeof opts.onStreamStatus === 'function' ? opts.onStreamStatus : null;
    }

    getMarkets() {
      if (Array.isArray(window.HIBRIDA_MARKETS_DEF) && window.HIBRIDA_MARKETS_DEF.length) {
        return window.HIBRIDA_MARKETS_DEF.map(m => ({ id: m.id, short: m.short, name: m.name, pip: Number(m.pip ?? 2) }));
      }
      return DEFAULT_MARKETS.map(m => ({ ...m }));
    }

    onTick(fn) {
      this.tickListeners.add(fn);
      return () => this.tickListeners.delete(fn);
    }

    async loadInitialHistories(markets, guard) {
      if (window.ScannerModules?.DataProvider) {
        const dp = new window.ScannerModules.DataProvider({ wsFactory: this.wsFactory, maxConcurrent: 3 });
        const map = await dp.fetchAllMarketsHistory30m(markets, guard);
        this.histories.clear();
        map.forEach((data, mId) => {
          this.histories.set(mId, {
            ...data,
            seenKeys: data.seenKeys instanceof Set ? data.seenKeys : new Set((data.ticks || []).map(t => `${t.epoch}_${t.price}`)),
            lastTickAtMs: data.ticks?.length ? Date.now() : 0
          });
        });
        return this.histories;
      }
      this.histories.clear();
      markets.forEach(m => {
        this.histories.set(m.id, { marketId: m.id, short: m.short, pipSize: m.pip, ticks: [], seenKeys: new Set(), lastTickAtMs: 0, insufficientData: true });
      });
      return this.histories;
    }

    startLiveStream(markets) {
      const targetMarkets = Array.isArray(markets) && markets.length
        ? markets.map(m => ({ ...m }))
        : (this._activeMarkets.length ? this._activeMarkets : this.getMarkets());
      this._closeSocketOnly();
      this._activeMarkets = targetMarkets;
      this._keepAlive = true;
      return this._openStreamSocket(targetMarkets);
    }

    _openStreamSocket(markets) {
      if (!this._keepAlive) return false;
      const wsUrl = window.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
      const gen = ++this._streamGeneration;
      let wsRef;
      try {
        wsRef = this.wsFactory ? this.wsFactory(wsUrl) : new window.WebSocket(wsUrl);
      } catch (err) {
        this.liveActive = false;
        this._scheduleReconnect('Falha ao abrir WebSocket de ticks.');
        return false;
      }

      this.liveWs = wsRef;
      this.liveActive = true;
      const subscribedIds = new Set();

      wsRef.onopen = () => {
        if (!this._keepAlive || wsRef !== this.liveWs || gen !== this._streamGeneration) return;
        this._reconnectAttempt = 0;
        if (this.onStreamStatus) {
          try { this.onStreamStatus({ connected: true, marketsCount: markets.length }); } catch (_) {}
        }
        markets.forEach(m => {
          if (!m || !m.id || subscribedIds.has(m.id)) return;
          subscribedIds.add(m.id);
          try {
            if (wsRef.readyState === 1) {
              wsRef.send(JSON.stringify({ ticks: m.id, subscribe: 1, req_id: ++this.reqSeq }));
            }
          } catch (_) {}
        });
      };

      wsRef.onmessage = ev => {
        if (!this._keepAlive || wsRef !== this.liveWs || gen !== this._streamGeneration) return;
        let d;
        try { d = JSON.parse(ev.data); } catch (_) { return; }
        if (d && d.msg_type === 'tick' && d.tick) {
          this.ingestLiveTick(d.tick);
        }
      };

      wsRef.onerror = () => {
        if (wsRef === this.liveWs && gen === this._streamGeneration && this._keepAlive) {
          this._scheduleReconnect('Erro na ligação WebSocket de ticks.');
        }
      };

      wsRef.onclose = () => {
        if (wsRef === this.liveWs && gen === this._streamGeneration) {
          this.liveActive = false;
          this.liveWs = null;
          if (this._keepAlive) {
            this._scheduleReconnect('Ligação WebSocket de ticks encerrada; a reconectar...');
          }
        }
      };
      return true;
    }

    _scheduleReconnect(reason = 'Reconectando stream de ticks...') {
      if (!this._keepAlive || this._reconnectTimer) return;
      this._reconnectAttempt = Math.min(6, (this._reconnectAttempt || 0) + 1);
      const delayMs = Math.min(10000, 1000 * Math.pow(1.6, this._reconnectAttempt - 1));
      if (this.onStreamStatus) {
        try { this.onStreamStatus({ reconnecting: true, attempt: this._reconnectAttempt, delayMs, reason }); } catch (_) {}
      }
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        if (!this._keepAlive) return;
        this._closeSocketOnly();
        this._openStreamSocket(this._activeMarkets.length ? this._activeMarkets : this.getMarkets());
      }, delayMs);
    }

    ensureStreamHealthy(targetMarketId = null, maxStaleMs = 15000) {
      if (!this._keepAlive) return false;
      const now = Date.now();
      const wsBroken = !this.liveWs || !this.liveActive || (this.liveWs.readyState !== undefined && this.liveWs.readyState > 1);
      const marketStale = targetMarketId ? this.getTickAgeMs(targetMarketId) > maxStaleMs : false;
      const allStale = this._activeMarkets.length > 0 && this._activeMarkets.every(m => this.getTickAgeMs(m.id) > maxStaleMs);

      if (wsBroken || marketStale || allStale) {
        if (now - this._lastHealthReconnectMs >= 5000) {
          this._lastHealthReconnectMs = now;
          this._closeSocketOnly();
          this._openStreamSocket(this._activeMarkets.length ? this._activeMarkets : this.getMarkets());
          return true;
        }
      }
      return false;
    }

    ingestLiveTick(rawTick) {
      if (!rawTick || !rawTick.symbol) return null;
      const symbol = String(rawTick.symbol);
      const quote = Number(rawTick.quote ?? rawTick.price);
      const epoch = Number(rawTick.epoch);
      if (!Number.isFinite(quote) || !Number.isFinite(epoch)) return null;

      let hist = this.histories.get(symbol);
      const mktDef = this.getMarkets().find(m => m.id === symbol) || { id: symbol, short: symbol, pip: 2 };
      const pipSize = Number(rawTick.pip_size ?? hist?.pipSize ?? mktDef.pip ?? 2);
      const dedupKey = `${epoch}_${quote}`;

      if (!hist) {
        hist = { marketId: symbol, short: mktDef.short, pipSize, ticks: [], seenKeys: new Set(), lastTickAtMs: 0, insufficientData: false };
        this.histories.set(symbol, hist);
      }
      if (hist.seenKeys.has(dedupKey)) return null;

      hist.seenKeys.add(dedupKey);
      hist.pipSize = pipSize;
      hist.lastTickAtMs = Date.now();
      const norm = {
        market: symbol,
        symbol,
        price: quote,
        quote,
        epoch,
        digit: getLastDigitLocal(quote, pipSize),
        pip_size: pipSize,
        tickId: `${symbol}_${dedupKey}`,
        dedupKey
      };

      let emittedTick = norm;
      let preStamped = null;
      for (let i = hist.ticks.length - 1; i >= Math.max(0, hist.ticks.length - 20); i--) {
        const tk = hist.ticks[i];
        if (tk && Number(tk.epoch) === epoch && Math.abs(Number(tk.price ?? tk.quote) - quote) < 1e-6) {
          preStamped = tk;
          break;
        }
      }
      if (preStamped) {
        preStamped.tickId = norm.tickId;
        preStamped.dedupKey = dedupKey;
        preStamped.pip_size = pipSize;
        if (preStamped.fromSettlement) delete preStamped.fromSettlement;
        emittedTick = preStamped;
      } else {
        hist.ticks.push(norm);
        if (hist.ticks.length > 2200) {
          const dropped = hist.ticks.shift();
          if (dropped?.dedupKey) hist.seenKeys.delete(dropped.dedupKey);
        }
      }
      hist.anchorEpoch = epoch;
      hist.insufficientData = hist.ticks.length < 15;

      this.tickListeners.forEach(fn => {
        try { fn(emittedTick, hist); } catch (_) {}
      });
      return emittedTick;
    }

    getTickAgeMs(marketId) {
      const h = this.histories.get(marketId);
      if (!h || !h.lastTickAtMs) return Infinity;
      return Math.max(0, Date.now() - h.lastTickAtMs);
    }

    _closeSocketOnly() {
      this.liveActive = false;
      this._streamGeneration++;
      if (this.liveWs) {
        try {
          if (this.liveWs.readyState === 1) {
            this.liveWs.send(JSON.stringify({ forget_all: 'ticks', req_id: ++this.reqSeq }));
          }
        } catch (_) {}
        try {
          this.liveWs.onopen = null;
          this.liveWs.onmessage = null;
          this.liveWs.onerror = null;
          this.liveWs.onclose = null;
          this.liveWs.close();
        } catch (_) {}
        this.liveWs = null;
      }
    }

    stopLiveStream() {
      this._keepAlive = false;
      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }
      this._closeSocketOnly();
    }
  }

  // =========================================================================
  // MÓDULO 3 — StatisticalBrain (Validação 3 Etapas & Anti-Overfitting)
  // =========================================================================
  const StatisticalBrain = {
    async simulateSlice(strategy, marketDef, windowDef, ticks, pipSize) {
      if (window.ScannerModules?.SimulationEngine) {
        return window.ScannerModules.SimulationEngine.simulateCombination({
          strategy,
          marketDef,
          windowDef,
          ticks,
          pipSize,
          sessionGuard: { isCancelled: () => false, waitIfPaused: () => Promise.resolve(true) }
        });
      }
      return { trades: [], ticksAnalyzed: ticks.length, droppedPendingCount: 0, error: 'SimulationEngine indisponível' };
    },

    summarizeTrades(trades) {
      const n = trades.length;
      if (!n) return { ops: 0, wins: 0, losses: 0, winRate: 0, expectancy: 0, netProfit: 0, profitFactor: 0, maxDrawdown: 0, maxWinStreak: 0, maxLossStreak: 0 };
      let wins = 0, grossWin = 0, grossLoss = 0, netProfit = 0;
      let equity = 0, peak = 0, maxDd = 0, winStreak = 0, maxWinStreak = 0, lossStreak = 0, maxLossStreak = 0;

      trades.forEach(tr => {
        const pl = Number(tr.profit || 0);
        netProfit += pl;
        equity += pl;
        if (equity > peak) peak = equity;
        const dd = peak - equity;
        if (dd > maxDd) maxDd = dd;
        if (tr.win) {
          wins++;
          grossWin += Math.max(0, pl);
          winStreak++;
          if (winStreak > maxWinStreak) maxWinStreak = winStreak;
          lossStreak = 0;
        } else {
          grossLoss += Math.abs(Math.min(0, pl));
          lossStreak++;
          if (lossStreak > maxLossStreak) maxLossStreak = lossStreak;
          winStreak = 0;
        }
      });

      return {
        ops: n,
        wins,
        losses: n - wins,
        winRate: +((wins / n) * 100).toFixed(2),
        expectancy: +(netProfit / n).toFixed(4),
        netProfit: +netProfit.toFixed(2),
        profitFactor: grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : (grossWin > 0 ? 5.0 : 0),
        maxDrawdown: +maxDd.toFixed(2),
        maxWinStreak,
        maxLossStreak
      };
    },

    evaluateProfileCompatibility({
      fullSum,
      discSum,
      valSum,
      recSum,
      oosOps,
      oosWins,
      oosWinRate,
      oosExpectancy,
      oosDecay,
      wilsonFull,
      wilsonOos,
      streakRisk,
      payoutRatio,
      budget = 50,
      useMartingale = false,
      profileKey = 'Equilibrado',
      marketFitTicks = 100
    }) {
      const pKey = RISK_PROFILES[profileKey] ? profileKey : 'Equilibrado';
      const prof = RISK_PROFILES[pKey];
      const ddRatio = fullSum.maxDrawdown / Math.max(1, Number(budget || 50));
      const pRatio = Number(payoutRatio || 1.9);
      const netRet = Math.max(0, pRatio - 1);
      const sampleConfidence = Math.min(1, fullSum.ops / Math.max(10, prof.minSampleApproval * 1.6));
      const stageConsistency =
        (discSum.ops === 0 || discSum.winRate >= prof.minWinRate * 0.78) &&
        (valSum.ops === 0 || valSum.winRate >= prof.minWinRate * 0.75) &&
        (recSum.ops === 0 || recSum.winRate >= prof.minWinRate * 0.75);

      let scoreRaw = 0;
      if (pKey === 'Conservador') {
        // Prioriza Win Rate >= 85%, Wilson, amostra robusta, baixíssimas perdas consecutivas, drawdown baixo e estabilidade entre etapas
        scoreRaw =
          (wilsonOos * 0.42) +
          (wilsonFull * 0.28) +
          (fullSum.winRate * 0.22) +
          (sampleConfidence * 18) +
          Math.min(12, fullSum.maxWinStreak * 2.2) +
          Math.max(-25, Math.min(28, fullSum.expectancy * 75)) +
          Math.max(-20, Math.min(20, oosExpectancy * 75)) +
          Math.min(10, netRet * 12) -
          (oosDecay * 1.1) -
          (fullSum.maxLossStreak * 6.5) -
          (ddRatio * 48) -
          (stageConsistency ? 0 : 12) -
          (useMartingale && streakRisk > prof.maxMartingaleRuinProb ? 18 : 0);
      } else if (pKey === 'Agressivo') {
        // Prioriza retornos médios e altos (>=1.45x), mas sempre validado nas 3 etapas, expectância, amostra, drawdown e limites
        const payoutPrefBonus = pRatio >= 1.85 ? 24 : (pRatio >= 1.45 ? 16 : (pRatio >= 1.25 ? 4 : -14));
        scoreRaw =
          (wilsonOos * 0.34) +
          (wilsonFull * 0.20) +
          payoutPrefBonus +
          Math.min(16, netRet * 14) +
          Math.max(-25, Math.min(36, fullSum.expectancy * 85)) +
          Math.max(-20, Math.min(24, oosExpectancy * 85)) +
          (sampleConfidence * 10) +
          Math.min(8, fullSum.maxWinStreak * 1.4) -
          (oosDecay * 0.7) -
          (fullSum.maxLossStreak * 2.8) -
          (ddRatio * 30) -
          (useMartingale && streakRisk > prof.maxMartingaleRuinProb ? 14 : 0);
      } else {
        // Equilibrado: balanço real entre retorno (baixo/médio/alto), Win Rate, expectância, consistência, drawdown e amostra
        const balancedPayout = Math.min(16, netRet * 15);
        scoreRaw =
          (wilsonOos * 0.42) +
          (wilsonFull * 0.24) +
          balancedPayout +
          Math.max(-25, Math.min(34, fullSum.expectancy * 88)) +
          Math.max(-20, Math.min(22, oosExpectancy * 88)) +
          (sampleConfidence * 14) +
          Math.min(10, fullSum.maxWinStreak * 1.8) +
          Math.min(8, (fullSum.profitFactor || 1) * 2.2) -
          (oosDecay * 0.8) -
          (fullSum.maxLossStreak * 3.8) -
          (ddRatio * 34) -
          (useMartingale && streakRisk > prof.maxMartingaleRuinProb ? 15 : 0);
      }

      const score = +scoreRaw.toFixed(2);
      const checks = {
        sampleOk: fullSum.ops >= prof.minSampleApproval && oosOps >= prof.minOosOps && fullSum.wins >= prof.minWinsRequired,
        winRateOk: fullSum.winRate >= prof.minWinRate && oosWinRate >= prof.minOosWinRate,
        winStreakOk: fullSum.maxWinStreak >= prof.minMaxWinStreak,
        lossStreakOk: fullSum.maxLossStreak <= prof.maxLossStreakAllowed,
        expectancyOk: fullSum.expectancy >= prof.minExpectancy && oosExpectancy >= (pKey === 'Conservador' ? 0 : prof.minExpectancy - 0.025),
        drawdownOk: ddRatio <= prof.maxDrawdownRatio,
        stabilityOk: oosDecay <= prof.maxOosDecay && (pKey !== 'Conservador' || stageConsistency),
        payoutOk: pRatio >= prof.minPayoutRatio,
        marketFitOk: marketFitTicks >= 30
      };

      let status = 'REJEITADA';
      let reason = '';

      if (!checks.marketFitOk) {
        status = 'REJEITADA';
        reason = `Histórico de mercado insuficiente (${marketFitTicks} ticks).`;
      } else if (!checks.payoutOk) {
        status = 'REJEITADA';
        reason = `Retorno insuficiente para ${prof.label}: ${(pRatio * 100).toFixed(0)}% (< ${(prof.minPayoutRatio * 100).toFixed(0)}%).`;
      } else if (!checks.sampleOk) {
        status = (fullSum.ops >= 4 && fullSum.expectancy > 0 && fullSum.winRate >= prof.minWinRate * 0.9) ? 'EM OBSERVAÇÃO' : 'REJEITADA';
        reason = `Amostra insuficiente p/ ${prof.label} (${fullSum.ops} ops / ${fullSum.wins}W · ${oosOps} OOS; mín. ${prof.minSampleApproval} ops, ${prof.minWinsRequired}W, ${prof.minOosOps} OOS).`;
      } else if (!checks.winRateOk) {
        status = (fullSum.winRate >= prof.minWinRate - 6 && fullSum.expectancy > 0 && pKey !== 'Conservador') ? 'EM OBSERVAÇÃO' : 'REJEITADA';
        reason = `Win Rate insuficiente p/ ${prof.label}: ${fullSum.winRate}% (OOS ${oosWinRate.toFixed(1)}%; exigido ≥ ${prof.minWinRate}%).`;
      } else if (!checks.stabilityOk) {
        status = (oosDecay <= prof.maxOosDecay + 6 && oosExpectancy > 0 && pKey !== 'Conservador') ? 'EM OBSERVAÇÃO' : 'REJEITADA';
        reason = `Instabilidade/overfitting entre etapas (${oosDecay.toFixed(1)}pp queda OOS; máx. ${prof.maxOosDecay}pp em ${prof.label}).`;
      } else if (!checks.expectancyOk) {
        status = (fullSum.expectancy > -0.02 && pKey !== 'Conservador') ? 'EM OBSERVAÇÃO' : 'REJEITADA';
        reason = `Expectância líquida abaixo do exigido p/ ${prof.label} (Total: ${fullSum.expectancy.toFixed(3)} | OOS: ${oosExpectancy.toFixed(3)}).`;
      } else if (!checks.drawdownOk || !checks.lossStreakOk || !checks.winStreakOk) {
        status = pKey === 'Conservador' ? 'REJEITADA' : 'EM OBSERVAÇÃO';
        reason = `Risco/sequência incompatível c/ ${prof.label}: DD ${(ddRatio * 100).toFixed(1)}% (máx ${(prof.maxDrawdownRatio * 100).toFixed(0)}%), ${fullSum.maxLossStreak}L seg. (máx ${prof.maxLossStreakAllowed}L), ${fullSum.maxWinStreak}W seg.`;
      } else {
        status = 'APROVADA';
        reason = `[${prof.label}] WR ${fullSum.winRate}% (OOS ${oosWinRate.toFixed(1)}%) · Wilson ${wilsonOos.toFixed(1)}% · Ret. ${(pRatio * 100).toFixed(0)}% · Seq. ${fullSum.maxWinStreak}W/${fullSum.maxLossStreak}L · E=${fullSum.expectancy >= 0 ? '+' : ''}${fullSum.expectancy.toFixed(3)}.`;
      }

      return {
        profile: pKey,
        eligible: status === 'APROVADA',
        status,
        score,
        reason,
        checks
      };
    },

    async evaluateAll({ discoveredList, histories, markets, riskProfileKey = 'Equilibrado', budget = 50, useMartingale = false, mgFactor = 2 }) {
      const profile = RISK_PROFILES[riskProfileKey] || RISK_PROFILES.Equilibrado;
      const evaluated = [];
      const candidates = (discoveredList || []).filter(d => d.strategy && (d.compatibility === 'real_compatible' || d.compatibility === 'sim_only'));

      for (const item of candidates) {
        const strat = item.strategy;
        for (const mkt of markets) {
          const hist = histories.get(mkt.id);
          const allTicks = hist?.ticks || [];
          if (allTicks.length < 30) {
            const emptyEval = profName => ({
              profile: profName,
              eligible: false,
              status: 'REJEITADA',
              score: -100,
              reason: `Amostra insuficiente de ticks (${allTicks.length}) em ${mkt.short}.`,
              checks: { sampleOk: false, marketFitOk: false }
            });
            evaluated.push({
              strategyId: item.strategyId,
              strategyName: item.name,
              compatibility: item.compatibility,
              marketId: mkt.id,
              marketShort: mkt.short,
              bestWindowId: '30m',
              status: 'REJEITADA',
              score: -100,
              totalOps: 0,
              wins: 0,
              losses: 0,
              winRate: 0,
              expectancy: 0,
              netProfit: 0,
              maxDrawdown: 0,
              maxWinStreak: 0,
              maxLossStreak: 0,
              profileEvaluations: {
                Conservador: emptyEval('Conservador'),
                Equilibrado: emptyEval('Equilibrado'),
                Agressivo: emptyEval('Agressivo')
              },
              reason: `Amostra insuficiente de ticks (${allTicks.length}) em ${mkt.short}.`
            });
            continue;
          }

          // Divisão temporal rigorosa: 50% Descoberta / 30% Validação OOS / 20% Recente
          const n = allTicks.length;
          const idx1 = Math.floor(n * 0.50);
          const idx2 = Math.floor(n * 0.80);
          const discTicks = allTicks.slice(0, idx1);
          const valTicks = allTicks.slice(idx1, idx2);
          const recTicks = allTicks.slice(idx2);
          const pipSize = hist?.pipSize || mkt.pip || 2;

          const [discSim, valSim, recSim] = await Promise.all([
            this.simulateSlice(strat, mkt, { id: 'disc', seconds: 900 }, discTicks, pipSize),
            this.simulateSlice(strat, mkt, { id: 'val', seconds: 540 }, valTicks, pipSize),
            this.simulateSlice(strat, mkt, { id: 'rec', seconds: 360 }, recTicks, pipSize)
          ]);

          if (discSim.error || valSim.error || recSim.error) {
            const errMsg = `Erro de simulação: ${discSim.error || valSim.error || recSim.error}`;
            const errEval = profName => ({ profile: profName, eligible: false, status: 'REJEITADA', score: -100, reason: errMsg, checks: {} });
            evaluated.push({
              strategyId: item.strategyId,
              strategyName: item.name,
              compatibility: item.compatibility,
              marketId: mkt.id,
              marketShort: mkt.short,
              bestWindowId: '30m',
              status: 'REJEITADA',
              score: -100,
              totalOps: 0,
              wins: 0,
              losses: 0,
              winRate: 0,
              expectancy: 0,
              netProfit: 0,
              maxDrawdown: 0,
              maxWinStreak: 0,
              maxLossStreak: 0,
              profileEvaluations: {
                Conservador: errEval('Conservador'),
                Equilibrado: errEval('Equilibrado'),
                Agressivo: errEval('Agressivo')
              },
              reason: errMsg
            });
            continue;
          }

          const discSum = this.summarizeTrades(discSim.trades);
          const valSum = this.summarizeTrades(valSim.trades);
          const recSum = this.summarizeTrades(recSim.trades);

          const allTrades = [...discSim.trades, ...valSim.trades, ...recSim.trades];
          const fullSum = this.summarizeTrades(allTrades);

          // Escolher janela recente ideal (5m / 10m / 20m / 30m) mais coerente sem sobreajuste de 1m isolado
          const win10mStart = Math.max(0, allTicks.length - Math.round(allTicks.length * 0.34));
          const win5mStart = Math.max(0, allTicks.length - Math.round(allTicks.length * 0.17));
          const recentDensity5m = recSim.trades.length;
          const bestWindowId = recentDensity5m >= 4 ? '5m' : (win10mStart > 0 && (valSum.ops + recSum.ops) >= 6 ? '10m' : '30m');

          // Cálculo anti-overfitting: decaimento entre Descoberta vs OOS (Validação + Recente)
          const oosOps = valSum.ops + recSum.ops;
          const oosWins = valSum.wins + recSum.wins;
          const oosWinRate = oosOps > 0 ? (oosWins / oosOps) * 100 : 0;
          const oosExpectancy = oosOps > 0 ? ((valSum.netProfit + recSum.netProfit) / oosOps) : -1;
          const oosDecay = Math.max(0, discSum.winRate - oosWinRate);
          const wilsonFull = wilsonLowerBound(fullSum.wins, fullSum.ops) * 100;
          const wilsonOos = wilsonLowerBound(oosWins, oosOps) * 100;

          const pWin = Math.max(0.05, Math.min(0.95, oosOps >= 4 ? (oosWins / oosOps) : (fullSum.wins / Math.max(1, fullSum.ops))));
          const streakRisk = Math.pow(1 - pWin, Math.max(3, fullSum.maxLossStreak || 3));
          const payoutRatio = resolvePayoutRatioLocal(strat, mkt.id, strat.contract);

          const commonInput = {
            fullSum,
            discSum,
            valSum,
            recSum,
            oosOps,
            oosWins,
            oosWinRate,
            oosExpectancy,
            oosDecay,
            wilsonFull,
            wilsonOos,
            streakRisk,
            payoutRatio,
            budget,
            useMartingale,
            marketFitTicks: allTicks.length
          };

          // Avaliação independente dos 3 perfis (nunca misturar aptidão entre perfis)
          const profileEvaluations = {
            Conservador: this.evaluateProfileCompatibility({ ...commonInput, profileKey: 'Conservador' }),
            Equilibrado: this.evaluateProfileCompatibility({ ...commonInput, profileKey: 'Equilibrado' }),
            Agressivo: this.evaluateProfileCompatibility({ ...commonInput, profileKey: 'Agressivo' })
          };
          const activeEval = profileEvaluations[profile.label] || profileEvaluations.Equilibrado;

          evaluated.push({
            strategyId: item.strategyId,
            strategyName: item.name,
            strategy: strat,
            compatibility: item.compatibility,
            marketId: mkt.id,
            marketShort: mkt.short,
            marketFitTicks: allTicks.length,
            bestWindowId,
            status: activeEval.status,
            score: activeEval.score,
            payoutRatio: +Number(payoutRatio || 1.9).toFixed(3),
            totalOps: fullSum.ops,
            wins: fullSum.wins,
            losses: fullSum.losses,
            winRate: fullSum.winRate,
            oosWinRate: +oosWinRate.toFixed(2),
            wilsonScore: +wilsonOos.toFixed(2),
            wilsonFull: +wilsonFull.toFixed(2),
            expectancy: fullSum.expectancy,
            oosExpectancy: +oosExpectancy.toFixed(4),
            netProfit: fullSum.netProfit,
            profitFactor: fullSum.profitFactor,
            maxDrawdown: fullSum.maxDrawdown,
            maxWinStreak: fullSum.maxWinStreak,
            maxLossStreak: fullSum.maxLossStreak,
            oosDecay: +oosDecay.toFixed(2),
            ruinRiskEstimate: +streakRisk.toFixed(4),
            stages: { discovery: discSum, validation: valSum, recent: recSum },
            profileEvaluations,
            reason: activeEval.reason,
            win10mTicks: allTicks.length - win10mStart,
            win5mTicks: allTicks.length - win5mStart
          });
        }
      }

      evaluated.sort((a, b) => {
        const order = { APROVADA: 0, 'EM OBSERVAÇÃO': 1, REJEITADA: 2 };
        if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
        return b.score - a.score;
      });

      const approved = evaluated.filter(e => e.status === 'APROVADA');
      return {
        evaluated,
        approved,
        observation: evaluated.filter(e => e.status === 'EM OBSERVAÇÃO'),
        rejected: evaluated.filter(e => e.status === 'REJEITADA'),
        blocked: approved.length === 0,
        blockReason: approved.length === 0
          ? `Nenhuma combinação estratégia/mercado passou nos critérios rigorosos do perfil ${profile.label}. Execução mantida em espera segura (sem relaxar filtros).`
          : ''
      };
    },

    /**
     * Avalia rigorosamente os 12 critérios combinados do Motor de Recuperação (Opção B):
     * - Conservador: filtros AINDA MAIS rigorosos que no modo normal (WR >= 87%, DD/perdas mín.)
     * - Equilibrado: balanço completo entre acerto, retorno, expectância, estabilidade e risco
     * - Agressivo: prioriza retorno médio/alto sem violar compatibilidade nem gestão de risco
     * - Modo AUTO vs MANUAL: seleção manual escolhe quais robôs podem participar, mas NUNCA
     *   bypassa retorno mínimo, compatibilidade REAL/SIM ou limites de risco.
     */
    evaluateRecoveryCandidates({
      approvedList = [],
      evaluatedList = [],
      mode = 'virtual',
      minRecoveryReturnPct = 130,
      riskProfileKey = 'Equilibrado',
      budget = 50,
      maxStake = 3,
      stopLoss = 10,
      realizedProfit = 0,
      recoveryDebt = 0,
      recoverySelectionMode = 'auto',
      recoverySelectedStrategyIds = []
    }) {
      const minRetPct = Math.max(101, Math.min(500, Number(minRecoveryReturnPct || 130)));
      const minRatio = minRetPct / 100;
      const profile = RISK_PROFILES[riskProfileKey] || RISK_PROFILES.Equilibrado;
      const isCons = profile.label === 'Conservador';
      const isAgr = profile.label === 'Agressivo';
      const allSource = Array.isArray(evaluatedList) && evaluatedList.length ? evaluatedList : (approvedList || []);
      const isManual = recoverySelectionMode === 'manual';
      const manualSet = new Set((recoverySelectedStrategyIds || []).map(String));
      const remainingLossRoom = Math.max(0.35, Number(stopLoss || budget || 10) + Math.min(0, Number(realizedProfit || 0)));

      const eligible = [];
      const pendingMinReturn = [];
      const rejected = [];

      allSource.forEach(c => {
        if (!c || !c.strategy) return;
        const payoutRatio = Number(c.payoutRatio || resolvePayoutRatioLocal(c.strategy, c.marketId, c.strategy?.contract) || 1.9);
        const returnPct = +(payoutRatio * 100).toFixed(1);
        const netRet = Math.max(0.01, payoutRatio - 1);
        const recStage = c.stages?.recent || {};
        const valStage = c.stages?.validation || {};
        const discStage = c.stages?.discovery || {};
        const recentLossStreak = Number(recStage.maxLossStreak ?? c.maxLossStreak ?? 0);
        const recentWinRate = Number(recStage.winRate ?? c.winRate ?? 0);
        const consistencyRatio = c.winRate > 0 ? Math.min(1.25, recentWinRate / Math.max(1, c.winRate)) : 0;
        const ddRatio = Number(c.maxDrawdown || 0) / Math.max(1, Number(budget || 50));
        const maxWinStreak = Number(c.maxWinStreak ?? recStage.maxWinStreak ?? 0);
        const profEval = c.profileEvaluations?.[profile.label];

        // Stake necessária para recuperar a dívida atual numa entrada (apenas informativo — nunca bloqueia por exposição)
        const debtVal = Number(recoveryDebt || 0);
        const stakeNeededSingle = debtVal > 0 ? (debtVal / netRet) : 0;
        const recoveryFeasible = true;

        const baseEntry = {
          ...c,
          payoutRatio: +payoutRatio.toFixed(3),
          returnPct,
          maxWinStreak,
          recentLossStreak,
          recentWinRate: +recentWinRate.toFixed(1),
          consistencyRatio: +consistencyRatio.toFixed(2),
          ddRatio: +ddRatio.toFixed(3),
          stakeNeededSingle: +stakeNeededSingle.toFixed(2)
        };

        // Critério 1: Seleção Manual pelo utilizador (sem jamais burlar retorno mínimo/risco nos selecionados)
        if (isManual && !manualSet.has(String(c.strategyId))) {
          rejected.push({
            ...baseEntry,
            recoveryStatus: 'REJEITADA NA RECUPERAÇÃO',
            recoveryReason: 'Não marcada na seleção manual de recuperação.'
          });
          return;
        }

        // Critério 2: Compatibilidade de execução (REAL vs VIRTUAL)
        if (mode === 'real' && c.compatibility !== 'real_compatible') {
          rejected.push({
            ...baseEntry,
            recoveryStatus: 'REJEITADA NA RECUPERAÇÃO',
            recoveryReason: `Incompatível com MODO REAL (${c.compatibility}).`
          });
          return;
        }

        // Critério 3: Retorno/Payout mínimo obrigatório configurado (sem exceção nem em modo manual!)
        if (returnPct + 0.05 < minRetPct) {
          pendingMinReturn.push({
            ...baseEntry,
            recoveryStatus: 'PENDENTE NA RECUPERAÇÃO',
            recoveryReason: `Retorno ${returnPct.toFixed(1)}% (${payoutRatio.toFixed(2)}x) abaixo do mínimo exigido (${minRetPct.toFixed(0)}%).`
          });
          return;
        }

        // Critérios 4..12 escalados pelo perfil ativo
        const failReasons = [];
        const minOpsRec = Number(profile.recMinSample || 8);
        const minWrRec = Number(profile.recMinWinRate || 50);
        const minOosWrRec = Number(profile.recMinOosWinRate || 45);
        const maxLossAllowedRec = Number(profile.recMaxLossStreak || 4);
        const maxDdRec = Number(profile.recMaxDrawdownRatio || 0.32);
        const maxDecayRec = Number(profile.recMaxOosDecay || 18);
        const minExpRec = Number(profile.recMinExpectancy || 0.01);

        if (Number(c.marketFitTicks || 35) < 30) {
          failReasons.push(`mercado sem histórico mínimo (${c.marketFitTicks || 0} ticks)`);
        }
        if (Number(c.totalOps || 0) < minOpsRec || Number(c.wins || 0) < Math.max(4, Math.floor(minOpsRec * 0.55))) {
          failReasons.push(`amostra insuficiente (${c.totalOps || 0} ops / ${c.wins || 0}W; mín. ${minOpsRec} ops)`);
        }
        if (Number(c.winRate || 0) < minWrRec || Number(c.oosWinRate ?? c.winRate ?? 0) < minOosWrRec) {
          failReasons.push(`Win Rate ${Number(c.winRate || 0).toFixed(1)}% (OOS ${Number(c.oosWinRate || 0).toFixed(1)}%) < mínimo ${minWrRec}% do perfil ${profile.label}`);
        }
        if (isCons && maxWinStreak < 2) {
          failReasons.push(`pouca sequência de WIN (${maxWinStreak}W; mín. 2W em Conservador)`);
        }
        if (Number(c.maxLossStreak || 0) > maxLossAllowedRec || recentLossStreak > Math.max(1, maxLossAllowedRec)) {
          failReasons.push(`sequência de perdas (${c.maxLossStreak}L / rec. ${recentLossStreak}L > ${maxLossAllowedRec}L)`);
        }
        if (Number(c.expectancy || 0) < minExpRec || Number(c.oosExpectancy ?? c.expectancy ?? 0) < (isCons ? 0.01 : -0.01)) {
          failReasons.push(`expectância líquida insuficiente (${Number(c.expectancy || 0).toFixed(3)} / OOS ${Number(c.oosExpectancy || 0).toFixed(3)})`);
        }
        if (ddRatio > maxDdRec) {
          failReasons.push(`drawdown ${(ddRatio * 100).toFixed(1)}% > ${(maxDdRec * 100).toFixed(0)}% da banca`);
        }
        if (Number(c.oosDecay || 0) > maxDecayRec) {
          failReasons.push(`inconsistência entre períodos (-${Number(c.oosDecay || 0).toFixed(1)}pp OOS)`);
        }
        if (recStage.ops > 0 && recentWinRate < minWrRec * 0.78) {
          failReasons.push(`desempenho recente enfraquecido (${recentWinRate.toFixed(1)}%)`);
        }
        if (profEval && !profEval.eligible && isCons) {
          failReasons.push(`não aprovada no perfil rigoroso ${profile.label}`);
        } else if (c.status === 'REJEITADA' && (!profEval || !profEval.eligible)) {
          failReasons.push(c.reason || `rejeitada na validação 3 etapas (${profile.label})`);
        }
        if (discStage.ops > 0 && valStage.ops > 0 && discStage.expectancy < -0.1 && valStage.expectancy < -0.1) {
          failReasons.push('consistência multi-período negativa');
        }

        if (failReasons.length > 0) {
          rejected.push({
            ...baseEntry,
            recoveryStatus: 'REJEITADA NA RECUPERAÇÃO',
            recoveryReason: `Bloqueada (${profile.label}): ${failReasons.join(' · ')}.`
          });
          return;
        }

        // Pontuação holística escalada pelo perfil ativo
        const valWr = Number(valStage.winRate ?? c.oosWinRate ?? c.winRate ?? 0);
        const streakSafety = Math.max(0, 28 - (Number(c.maxLossStreak || 0) * 5.5) - (recentLossStreak * 4.5)) + Math.min(10, maxWinStreak * 2);
        const expectancyComponent = Math.max(0, Math.min(36, Number(c.expectancy || 0) * 95));
        const returnWeight = isAgr ? 26 : (isCons ? 10 : 18);
        const returnComponent = Math.min(returnWeight + 8, netRet * returnWeight) + (isAgr && returnPct >= 145 ? 10 : 0);
        const accuracyWeight = isCons ? 0.72 : (isAgr ? 0.42 : 0.56);
        const accuracyComponent = (Number(c.wilsonScore || 0) * 0.42) + (Number(c.winRate || 0) * 0.25) + (valWr * 0.20) + (recentWinRate * 0.13);
        const consistencyComponent = (consistencyRatio * 12) + Math.min(10, Number(c.profitFactor || 1) * 3) + Math.min(12, Number(c.totalOps || 0) * 0.25);
        const riskPenalty = (ddRatio * (isCons ? 48 : 34)) + Math.max(0, Number(c.oosDecay || 0) * (isCons ? 0.65 : 0.45));

        const recoveryScore = +(
          expectancyComponent +
          returnComponent +
          (accuracyComponent * accuracyWeight) +
          streakSafety +
          consistencyComponent -
          riskPenalty
        ).toFixed(2);

        const recoveryReason = `[${profile.label}] Retorno ${returnPct.toFixed(0)}% (${payoutRatio.toFixed(2)}x) · Expectância +${Number(c.expectancy).toFixed(3)} · Acerto ${c.winRate}% (${c.totalOps} ops) · Seq. ${maxWinStreak}W / ${c.maxLossStreak}L (rec. ${recentLossStreak}L) · DD $${Number(c.maxDrawdown || 0).toFixed(2)}.`;

        eligible.push({
          ...baseEntry,
          recoveryStatus: 'APROVADA P/ RECUPERAÇÃO',
          recoveryScore,
          galeSuitability: recoveryScore,
          recoveryReason
        });
      });

      eligible.sort((a, b) => (b.recoveryScore - a.recoveryScore) || (b.expectancy - a.expectancy) || (a.maxLossStreak - b.maxLossStreak));
      pendingMinReturn.sort((a, b) => (b.returnPct - a.returnPct) || (b.score - a.score));
      rejected.sort((a, b) => (b.score - a.score));

      const best = eligible[0] || null;
      return {
        minRecoveryReturnPct: minRetPct,
        minRatio,
        recoverySelectionMode: isManual ? 'manual' : 'auto',
        eligible,
        pendingMinReturn,
        rejected,
        bestCandidate: best,
        evaluationSummary: best
          ? `Selecionado ${best.strategyName} (${best.marketShort}) — ${best.recoveryReason}`
          : (pendingMinReturn.length
            ? `Nenhum robô elegível (${profile.label}): ${pendingMinReturn.length} em PENDENTE NA RECUPERAÇÃO (retorno < ${minRetPct.toFixed(0)}%) e ${rejected.length} bloqueado(s).`
            : `Nenhum robô elegível atendeu os 12 critérios combinados de recuperação para o perfil ${profile.label}.`)
      };
    },

    /**
     * Wrapper compatível para seleção única do Robô de Gale (Opção B), respeitando filtro mínimo de retorno, perfil e modo AUTO/MANUAL.
     */
    selectBestGaleRobot(opts = {}) {
      const report = this.evaluateRecoveryCandidates(opts);
      if (!report.bestCandidate) {
        return {
          found: false,
          candidate: null,
          report,
          reason: report.evaluationSummary
        };
      }
      const best = report.bestCandidate;
      return {
        found: true,
        candidate: best,
        payoutRatio: best.payoutRatio,
        returnPct: best.returnPct,
        highReturnPoolCount: report.eligible.length,
        galeSuitability: best.recoveryScore,
        report,
        reason: `Robô de Gale (Opção B · ${opts.riskProfileKey || 'Equilibrado'}): ${best.strategyName} @ ${best.marketShort} · ${best.recoveryReason}`
      };
    }
  };

  // =========================================================================
  // MÓDULO 4 — DecisionEngine (Seleção de Entrada, Contrato & Janela)
  // =========================================================================
  function resolveJsParamsLocal(s) {
    if (typeof window.validateStrategyParameters === 'function') {
      try {
        const res = window.validateStrategyParameters(s);
        if (res && res.parameters) return res.parameters;
      } catch (_) {}
    }
    const merged = {};
    const defs = s?.config?.parameters || {};
    Object.keys(defs).forEach(k => {
      merged[k] = s?.parameterValues?.[k] ?? defs[k]?.default ?? defs[k]?.value;
    });
    if (s?.parameterValues && typeof s.parameterValues === 'object') {
      Object.assign(merged, s.parameterValues);
    }
    return merged;
  }

  const DecisionEngine = {
    resolveContract(strategy, ticks, pipSize) {
      const s = strategy || {};
      const c = s.contract || {};
      const cType = String(c.type || 'DIGITOVER').toUpperCase();
      const barrier = ['CALL', 'PUT', 'DIGITEVEN', 'DIGITODD'].includes(cType)
        ? undefined
        : Number(c.barrier !== undefined ? c.barrier : (cType === 'DIGITUNDER' ? 7 : 1));
      // Janela de análise (ex: 5m/10m/30m) nunca substitui duração do contrato Deriv (1..10 ticks; mínimo 5 para CALL/PUT)
      const rawDur = Math.max(1, Number(c.duration || (['CALL', 'PUT'].includes(cType) ? 5 : 1)));
      const duration = Math.min(10, ['CALL', 'PUT'].includes(cType) ? Math.max(5, rawDur) : rawDur);
      return { type: cType, barrier, duration, duration_unit: 't' };
    },

    evaluateTickSignal(candidate, ticks, pipSize, opts = {}) {
      if (!candidate || !candidate.strategy || !Array.isArray(ticks) || ticks.length < 10) return null;
      const s = candidate.strategy;
      const isHybrid = Boolean(
        (typeof window.isHybridStrategy === 'function' && window.isHybridStrategy(s)) ||
        s.type === 'hybrid' || s.hybrid === true || s.config?.type === 'hybrid'
      );
      const hasJs = Boolean(s.engine === 'unified-js-v1' || s.type === 'js-ai' || s.code || s.script?.code);
      const latest = ticks[ticks.length - 1];
      const latestDigit = latest.digit !== undefined ? latest.digit : getLastDigitLocal(latest.price, pipSize);
      const liveBalance = Number(opts.balance ?? 100);

      if (hasJs && typeof window.buildUnifiedStrategySandbox === 'function') {
        try {
          const jsParams = resolveJsParamsLocal(s);
          const winSize = Math.max(10, Number(s.digitWindow || 25));
          if (!candidate._liveSandbox) {
            const sb = window.buildUnifiedStrategySandbox(s.code || s.script?.code || '', {
              name: s.name,
              market: candidate.marketId,
              silent: true,
              getNowMs: () => Date.now()
            });
            sb.onStart?.({
              market: candidate.marketId,
              markets: [candidate.marketId],
              tickInterval: winSize,
              balance: liveBalance,
              strategy: s,
              config: { ...(s.config || {}), ...jsParams },
              parameters: jsParams,
              isSimulated: Boolean(opts.isSimulated)
            });
            candidate._liveSandbox = sb;
          }
          const sb = candidate._liveSandbox;
          if (sb.isPaused && sb.isPaused()) return null;
          const subWin = ticks.slice(-winSize);
          const lDigits = subWin.map(t => t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize));
          const cnt = counts10Local(lDigits);
          const tot = Math.max(1, lDigits.length);
          const pctArr = cnt.map(c => Number(((c / tot) * 100).toFixed(2)));
          const freqObj = {};
          const cntObj = {};
          for (let d = 0; d < 10; d++) { freqObj[d] = pctArr[d]; cntObj[d] = cnt[d]; }
          sb.clearOrders?.();
          sb.onTick?.(latest, {
            market: candidate.marketId,
            markets: [candidate.marketId],
            tickInterval: subWin.length,
            digitPercentages: pctArr,
            digitFrequencies: freqObj,
            digitCounts: cntObj,
            totalTicks: subWin.length,
            ticks: subWin,
            lastDigits: lDigits,
            analysis: {
              market: candidate.marketId,
              tickInterval: subWin.length,
              ticks: subWin,
              digitFrequencies: freqObj,
              digitPercentages: pctArr,
              digitCounts: cntObj,
              totalTicks: subWin.length,
              lastDigits: lDigits
            },
            balance: liveBalance,
            strategy: s,
            config: { ...(s.config || {}), ...jsParams },
            parameters: jsParams,
            orders: [],
            positions: [],
            isSimulated: Boolean(opts.isSimulated)
          });
          const orders = sb.getOrders?.() || [];
          if (orders.length > 0) {
            const ord = orders[0];
            const cType = String(ord.contract_type || s.contract?.type || 'DIGITOVER').toUpperCase();
            return {
              contract: {
                type: cType,
                barrier: ['CALL', 'PUT', 'DIGITEVEN', 'DIGITODD'].includes(cType)
                  ? undefined
                  : (ord.barrier !== undefined ? Number(ord.barrier) : s.contract?.barrier),
                duration: Math.min(10, ['CALL', 'PUT'].includes(cType)
                  ? Math.max(5, Number(ord.duration || s.contract?.duration || 5))
                  : Math.max(1, Number(ord.duration || s.contract?.duration || 1))),
                duration_unit: 't'
              },
              triggerReason: `Sinal JS IA confirmado em ${candidate.marketShort} (dígito ${latestDigit})`
            };
          }
          return null;
        } catch (_) {
          return null;
        }
      }

      if (isHybrid && !s.logic && !s.entry && !s.hybrid?.script) {
        // Avaliar sub-estratégias reais configuradas antes de recorrer a modo de decisão híbrido
        if (Array.isArray(s.hybrid?.strategies) && s.hybrid.strategies.length) {
          const catalog = Array.isArray(window.state?.strategies) ? window.state.strategies : [];
          const evalSubFn = typeof window.ScannerModules?.evalRuleNode === 'function'
            ? (node, subStrat) => window.ScannerModules.evalRuleNode(node, ticks, pipSize, subStrat)
            : (node, subStrat) => this._evalRuleQuick(node, ticks, pipSize, subStrat);
          const subHits = s.hybrid.strategies.map(ref => {
            const subObj = (typeof ref === 'string') ? catalog.find(x => String(x?.id) === ref) : ref;
            if (!subObj) return false;
            const subNode = subObj.logic || subObj.entry;
            if (!subNode) return false;
            return evalSubFn(subNode, { ...subObj, contract: subObj.contract || s.contract });
          });
          const mode = String(s.hybrid.mode || s.decisionMode || 'majority').toLowerCase();
          const passed = mode === 'all'
            ? subHits.length > 0 && subHits.every(Boolean)
            : (mode === 'any'
              ? subHits.some(Boolean)
              : subHits.length > 0 && subHits.filter(Boolean).length >= Math.ceil(subHits.length / 2));
          if (passed) {
            return {
              contract: this.resolveContract(s, ticks, pipSize),
              triggerReason: `Híbrida (${mode}) confirmada pelos sinais das sub-estratégias em ${candidate.marketShort} (dígito ${latestDigit})`
            };
          }
          return null;
        }
        if (typeof window.ScannerModules?.evalHybridDecisionMode === 'function') {
          const hit = window.ScannerModules.evalHybridDecisionMode(s, ticks, pipSize);
          if (hit) {
            const baseContract = this.resolveContract(s, ticks, pipSize);
            const cType = String(hit.contract_type || baseContract.type).toUpperCase();
            const barrier = ['CALL', 'PUT', 'DIGITEVEN', 'DIGITODD'].includes(cType)
              ? undefined
              : (hit.barrier !== undefined ? Number(hit.barrier) : baseContract.barrier);
            return {
              contract: { ...baseContract, type: cType, barrier },
              triggerReason: `Híbrida ${cType}${barrier !== undefined ? ' ' + barrier : ''} em ${candidate.marketShort} (dígito ${latestDigit})`
            };
          }
          return null;
        }
        // Sem rules/script/sub-estratégias/ScannerModules: respeitar apenas limiares estatísticos explícitos se decisionMode estiver definido
        if (!s.decisionMode) {
          return null;
        }
        const recent = ticks.slice(-25);
        const cnt = new Array(10).fill(0);
        recent.forEach(t => cnt[t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize)]++);
        const contract = this.resolveContract(s, ticks, pipSize);
        const tot = Math.max(1, recent.length);
        if (contract.type === 'DIGITOVER') {
          let w = 0; for (let d = Number(contract.barrier ?? 1) + 1; d <= 9; d++) w += cnt[d];
          if (Math.round((w / tot) * 100) >= 60) return { contract, triggerReason: `Híbrida ${contract.type} (${Math.round((w / tot) * 100)}% favorável)` };
        } else if (contract.type === 'DIGITUNDER') {
          let w = 0; for (let d = 0; d < Number(contract.barrier ?? 7); d++) w += cnt[d];
          if (Math.round((w / tot) * 100) >= 60) return { contract, triggerReason: `Híbrida ${contract.type} (${Math.round((w / tot) * 100)}% favorável)` };
        } else if (contract.type === 'DIGITDIFF') {
          let minD = 0, minC = 999;
          for (let d = 0; d < 10; d++) if (cnt[d] < minC) { minC = cnt[d]; minD = d; }
          const targetD = s.decisionMode === 'coldest_digit' ? minD : Number(contract.barrier ?? 5);
          if (cnt[targetD] <= Math.ceil(tot * 0.10)) {
            return { contract: { ...contract, barrier: targetD }, triggerReason: `Híbrida DIGITDIFF ${targetD} (${cnt[targetD]}/${tot})` };
          }
        } else if (contract.type === 'DIGITMATCH') {
          let maxD = 0, maxC = -1;
          for (let d = 0; d < 10; d++) if (cnt[d] > maxC) { maxC = cnt[d]; maxD = d; }
          const targetD = s.decisionMode === 'hot_digit' ? maxD : Number(contract.barrier ?? 7);
          if (cnt[targetD] >= Math.max(4, Math.floor(tot * 0.20))) {
            return { contract: { ...contract, barrier: targetD }, triggerReason: `Híbrida DIGITMATCH ${targetD} (${cnt[targetD]}/${tot})` };
          }
        } else if (contract.type === 'DIGITEVEN' || contract.type === 'DIGITODD') {
          const ev = cnt[0] + cnt[2] + cnt[4] + cnt[6] + cnt[8];
          const ok = contract.type === 'DIGITEVEN' ? Math.round((ev / tot) * 100) >= 56 : Math.round(((tot - ev) / tot) * 100) >= 56;
          if (ok) return { contract, triggerReason: `Híbrida ${contract.type} momentum paridade` };
        } else if (contract.type === 'CALL' || contract.type === 'PUT') {
          const first = recent[0].price, last = recent[recent.length - 1].price;
          if ((contract.type === 'CALL' && last > first) || (contract.type === 'PUT' && last < first)) {
            return { contract, triggerReason: `Híbrida ${contract.type} tendência ${candidate.marketShort}` };
          }
        }
        return null;
      }

      if (s.hybrid?.script?.engine === 'free-v2' && Array.isArray(s.hybrid.script.strategies)) {
        const evalFn = typeof window.ScannerModules?.evalRuleNode === 'function'
          ? (node, subStrat) => window.ScannerModules.evalRuleNode(node, ticks, pipSize, subStrat)
          : (node, subStrat) => this._evalRuleQuick(node, ticks, pipSize, subStrat);
        const hits = s.hybrid.script.strategies.map(sub => evalFn(sub.logic || sub.entry, { ...s, contract: sub.contract || s.contract }));
        const mode = String(s.hybrid.script.entryMode || 'majority').toLowerCase();
        const passed = mode === 'all' ? hits.every(Boolean) : (mode === 'any' ? hits.some(Boolean) : hits.filter(Boolean).length >= Math.ceil(hits.length / 2));
        if (passed) {
          return {
            contract: this.resolveContract(s, ticks, pipSize),
            triggerReason: `Híbrida Livre (${mode}) confirmada em ${candidate.marketShort} (dígito ${latestDigit})`
          };
        }
        return null;
      }

      // Estratégia manual com regras (paridade exata com SimulationEngine do Scanner)
      const logic = s.logic || s.entry;
      if (logic) {
        const hit = typeof window.ScannerModules?.evalRuleNode === 'function'
          ? window.ScannerModules.evalRuleNode(logic, ticks, pipSize, s)
          : this._evalRuleQuick(logic, ticks, pipSize, s);
        if (hit) {
          return {
            contract: this.resolveContract(s, ticks, pipSize),
            triggerReason: `Condição manual satisfeita em ${candidate.marketShort} (dígito ${latestDigit})`
          };
        }
      }
      return null;
    },

    _evalRuleQuick(node, ticks, pipSize, strat) {
      if (!node) return false;
      if (Array.isArray(node.rules)) {
        const fn = (node.op === 'OR' || node.mode === 'OR') ? 'some' : 'every';
        return node.rules[fn](r => this._evalRuleQuick(r, ticks, pipSize, strat));
      }
      const w = Math.max(1, Number(node.window || 25));
      const sub = ticks.slice(-w);
      if (!sub.length) return false;
      const digits = sub.map(t => t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pipSize));
      const curDigit = digits[digits.length - 1];
      const counts = counts10Local(digits);
      const freqPct = counts.map(c => (c / digits.length) * 100);
      const cmp = (a, op, b) => {
        const na = Number(a), nb = Number(b);
        if (op === '==') return na === nb;
        if (op === '!=') return na !== nb;
        if (op === '>') return na > nb;
        if (op === '>=') return na >= nb;
        if (op === '<') return na < nb;
        if (op === '<=') return na <= nb;
        return false;
      };
      const target = node.value === 'current' ? curDigit : node.value;
      const digitIdx = node.digit === 'current'
        ? curDigit
        : (node.digit !== undefined ? Number(node.digit) : (Number.isInteger(Number(target)) ? Number(target) : curDigit));

      if (node.type === 'last_digit') return cmp(curDigit, node.op, target);
      if (node.type === 'frequency') return cmp(counts[digitIdx] || 0, node.op, target);
      if (node.type === 'frequency_pct') return cmp(freqPct[digitIdx] || 0, node.op, target);
      if (node.type === 'hot_digit') {
        let best = 0;
        for (let d = 1; d < 10; d++) if (counts[d] > counts[best]) best = d;
        return cmp(best, node.op || '==', target);
      }
      if (node.type === 'cold_digit') {
        let best = 0;
        for (let d = 1; d < 10; d++) if (counts[d] < counts[best]) best = d;
        return cmp(best, node.op || '==', target);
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
        return cmp(streak, node.op || '>=', needed);
      }
      if (node.type === 'quote') return cmp(sub[sub.length - 1].price, node.op, target);
      if (node.type === 'change') {
        const ch = sub.length > 1 ? sub[sub.length - 1].price - sub[sub.length - 2].price : 0;
        return cmp(ch, node.op, target);
      }
      if (node.type === 'percent_guard') {
        const cType = String(strat?.contract?.type || 'DIGITOVER').toUpperCase();
        const thr = Number(node.threshold ?? 8);
        const pctMode = node.pctMode === 'above' ? 'above' : 'below';
        const rel = typeof window.contractRelevantDigits === 'function'
          ? window.contractRelevantDigits(cType, node.barrier ?? strat?.contract?.barrier)
          : [0, 1, 2];
        if (cType === 'CALL' || cType === 'PUT') {
          const first = sub[0].price, last = sub[sub.length - 1].price;
          const movePct = first > 0 ? Math.abs((last - first) / first) * 100 : 0;
          return (cType === 'CALL' ? last > first : last < first) && movePct >= thr;
        }
        if (cType === 'DIGITEVEN' || cType === 'DIGITODD') {
          const sum = rel.reduce((acc, d) => acc + (freqPct[d] || 0), 0);
          return pctMode === 'above' ? sum >= thr : sum <= thr;
        }
        if (cType === 'DIGITDIFF' || cType === 'DIGITMATCH') {
          const b = Number(node.barrier ?? strat?.contract?.barrier ?? 0);
          const p = freqPct[b] || 0;
          return pctMode === 'above' ? p >= thr : p <= thr;
        }
        return (rel.length ? rel : [0, 1]).every(d => pctMode === 'above' ? (freqPct[d] || 0) >= thr : (freqPct[d] || 0) <= thr);
      }
      if (node.type === 'price_move') {
        if (sub.length < 2) return false;
        const first = sub[0].price, last = sub[sub.length - 1].price;
        const movePct = first > 0 ? Math.abs((last - first) / first) * 100 : 0;
        return node.direction === 'down'
          ? (last < first && movePct >= Number(node.threshold || 0))
          : (last > first && movePct >= Number(node.threshold || 0));
      }
      return false;
    }
  };

  // =========================================================================
  // MÓDULO 5 — StrategyRotationController (Histerese & Isolamento de Contrato)
  // =========================================================================
  class StrategyRotationController {
    constructor(opts = {}) {
      this.activeCandidate = null;
      this.rotationEpoch = 0;
      this.lastSwitchAtMs = 0;
      this.minSwitchCooldownMs = opts.minSwitchCooldownMs ?? 45000;
      this.switchCount = 0;
      this.history = [];
    }

    reset() {
      this.activeCandidate = null;
      this.rotationEpoch = 0;
      this.lastSwitchAtMs = 0;
      this.switchCount = 0;
      this.history = [];
    }

    /**
     * Decide seleção inicial ou troca controlada por histerese.
     * Contratos já abertos NUNCA são cancelados ou alterados pela troca.
     */
    evaluateRotation({ approvedList, mode = 'virtual', riskProfileKey = 'Equilibrado', forceNow = false }) {
      const profile = RISK_PROFILES[riskProfileKey] || RISK_PROFILES.Equilibrado;
      const pool = (approvedList || []).filter(c => mode === 'real' ? c.compatibility === 'real_compatible' : true);

      if (!pool.length) {
        return {
          switched: false,
          noApprovedCandidate: true,
          activeCandidate: null,
          reason: mode === 'real'
            ? 'Nenhuma estratégia APROVADA e compatível com MODO REAL.'
            : 'Nenhuma estratégia estatisticamente APROVADA disponível.'
        };
      }

      const best = pool[0];

      // Primeira seleção
      if (!this.activeCandidate) {
        this.activeCandidate = best;
        this.rotationEpoch++;
        this.lastSwitchAtMs = Date.now();
        return {
          switched: true,
          initial: true,
          activeCandidate: best,
          reason: `Seleção inicial: ${best.strategyName} em ${best.marketShort} (${best.bestWindowId}) · Score ${best.score}`
        };
      }

      // Verificar estado da estratégia atual no novo ranking
      const currentInPool = pool.find(c => c.strategyId === this.activeCandidate.strategyId && c.marketId === this.activeCandidate.marketId);
      if (!currentInPool) {
        // Estratégia atual perdeu estatuto APROVADA -> trocar obrigatoriamente para próximas entradas
        const prev = this.activeCandidate;
        this.activeCandidate = best;
        this.rotationEpoch++;
        this.switchCount++;
        this.lastSwitchAtMs = Date.now();
        const reason = `Degradação estatística: ${prev.strategyName} (${prev.marketShort}) saiu do grupo APROVADA → troca para ${best.strategyName} (${best.marketShort}).`;
        this.history.push({ at: nowIso(), from: prev.strategyName, to: best.strategyName, market: best.marketShort, reason });
        return { switched: true, forcedByDegradation: true, previous: prev, activeCandidate: best, reason };
      }

      // Atualizar métricas da candidata atual preservando estabilidade
      this.activeCandidate = currentInPool;

      // Se melhor candidato é o mesmo, manter
      if (best.strategyId === currentInPool.strategyId && best.marketId === currentInPool.marketId) {
        return { switched: false, activeCandidate: currentInPool, reason: 'Estratégia atual mantém liderança.' };
      }

      const elapsed = Date.now() - this.lastSwitchAtMs;
      const diff = best.score - currentInPool.score;
      if (!forceNow && elapsed < this.minSwitchCooldownMs) {
        return {
          switched: false,
          activeCandidate: currentInPool,
          reason: `Cooldown de rotação ativo (${Math.ceil((this.minSwitchCooldownMs - elapsed) / 1000)}s restantes).`
        };
      }

      if (diff >= profile.hysteresisMargin) {
        const prev = currentInPool;
        this.activeCandidate = best;
        this.rotationEpoch++;
        this.switchCount++;
        this.lastSwitchAtMs = Date.now();
        const reason = `Rotação por vantagem (+${diff.toFixed(1)} pts ≥ histerese ${profile.hysteresisMargin}): ${prev.strategyName} → ${best.strategyName} (${best.marketShort}).`;
        this.history.push({ at: nowIso(), from: prev.strategyName, to: best.strategyName, market: best.marketShort, reason });
        return { switched: true, previous: prev, activeCandidate: best, reason };
      }

      return {
        switched: false,
        activeCandidate: currentInPool,
        reason: `Diferença (${diff.toFixed(1)} pts) abaixo da margem de histerese (${profile.hysteresisMargin} pts). Mantida estabilidade.`
      };
    }
  }

  // =========================================================================
  // MÓDULO 6 — RiskGuardian (Orçamento, Limites, Perfis & Guarda Martingale)
  // =========================================================================
  class RiskGuardian {
    constructor(config = {}) {
      this.configure(config);
      this.resetSessionCounters();
    }

    configure(cfg = {}) {
      const profile = RISK_PROFILES[cfg.riskProfile] || RISK_PROFILES.Equilibrado;
      this.profileKey = profile.label;
      this.profile = profile;
      this.budget = Math.max(1, Number(cfg.budget ?? 50));
      this.stopWin = Number(cfg.stopWin) === 0 ? 0 : Math.max(0.35, Number(cfg.stopWin ?? 10));
      this.stopLoss = Number(cfg.stopLoss) === 0 ? 0 : Math.max(0.35, Number(cfg.stopLoss ?? 10));
      this.maxDurationMin = Math.max(1, Number(cfg.maxDurationMin ?? 30));
      this.maxOps = Math.max(1, Math.floor(Number(cfg.maxOps ?? 40)));
      this.maxConsecutiveLosses = Math.max(1, Math.floor(Number(cfg.maxConsecutiveLosses ?? profile.maxLossStreakAllowed)));
      this.maxConcurrentOps = Math.max(1, Math.min(3, Math.floor(Number(cfg.maxConcurrentOps ?? 1))));
      this.baseStake = Math.max(0.35, Number(cfg.baseStake ?? Math.max(0.35, +(this.budget * profile.defaultStakePct).toFixed(2))));
      const rawMaxStake = cfg.maxStake;
      this.maxStake = Number(rawMaxStake) === 0 ? Infinity : Math.max(this.baseStake, Number(rawMaxStake ?? Math.max(1, +(this.budget * profile.maxStakePct).toFixed(2))));
      this.maxExposure = Infinity;
      const rawType = String(cfg.martingaleType || (cfg.allowMartingale ? 'classic' : 'none'));
      this.martingaleType = rawType;
      this.allowMartingale = this.martingaleType !== 'none';
      const rawStages = Math.round(Number(cfg.martingaleStages ?? (rawType === 'parcels' ? cfg.martingaleFactor : 2) ?? 2));
      this.martingaleStages = (Number.isFinite(rawStages) && rawStages >= 2) ? Math.min(20, rawStages) : 2;
      this.martingaleFactor = Math.max(1.01, Number(cfg.martingaleFactor ?? 2.0));
      this.martingaleSequence = String(cfg.martingaleSequence || '1, 2, 4, 8');
      this.martingaleAiId = this.martingaleType.startsWith('ai:') ? this.martingaleType.slice(3) : (cfg.martingaleAiId || null);
      this.martingaleLibraryId = this.martingaleType.startsWith('lib:')
        ? this.martingaleType.slice(4)
        : (this.martingaleType.startsWith('ai:') ? this.martingaleType.slice(3) : (cfg.martingaleLibraryId || null));
      this._syncUniversalManager();
      if (this.parceledMgr) {
        const pCfg = this._resolveParceledConfig();
        this.parceledMgr.configure({
          baseStake: this.baseStake,
          stages: pCfg.stages,
          maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0
        });
      }
    }

    _resolveUniversalMethodConfig(strategy = null) {
      const um = typeof window !== 'undefined' ? window.UniversalMartingale : null;
      if (!um) return null;
      const t = String(this.martingaleType || 'none');
      if (t === 'none' || t === 'strategy') {
        return um.resolveModeSelection({ mode: 'none', strategy }).config;
      }
      if (t.startsWith('lib:') || t.startsWith('ai:')) {
        const libId = t.startsWith('lib:') ? t.slice(4) : t.slice(3);
        const found = um.library.getById(libId);
        if (found) return found;
        const legacyAi = this.getSelectedAiGale();
        if (legacyAi) {
          return um.normalizeMethodConfig({ ...legacyAi, ...(legacyAi.rule || {}), id: legacyAi.id, aiGenerated: true, source: 'ai' });
        }
      }
      if (t === 'ai') {
        return um.resolveModeSelection({ mode: 'ai', strategy }).config;
      }
      if (t === 'parcels') {
        return um.normalizeMethodConfig({
          id: `kzn-parcels-${this.martingaleStages}`,
          name: `Parcelado em ${this.martingaleStages} Etapas`,
          type: 'parceled',
          stages: this.martingaleStages,
          factor: this.martingaleFactor
        });
      }
      if (t === 'target_recovery' || t === 'recover_all') {
        return um.normalizeMethodConfig({ id: 'kzn-target', name: 'Recuperação Exata', type: 'target_recovery', recoveryPct: 100 });
      }
      if (t === 'accumulated_recovery') {
        return um.normalizeMethodConfig({ id: 'kzn-acc', name: 'Recuperação Acumulada + Lucro', type: 'accumulated_recovery', recoveryPct: 100, targetProfitPct: 25 });
      }
      if (t === 'fibonacci') {
        return um.normalizeMethodConfig({ id: 'kzn-fib', name: 'Fibonacci', type: 'fibonacci' });
      }
      if (t === 'custom') {
        return um.normalizeMethodConfig({ id: 'kzn-seq', name: 'Sequência Personalizada', type: 'sequence', sequence: this.martingaleSequence });
      }
      if (t === 'anti') {
        return um.normalizeMethodConfig({ id: 'kzn-anti', name: 'Anti-Martingale', type: 'anti', factor: this.martingaleFactor });
      }
      return um.normalizeMethodConfig({
        id: 'kzn-mult',
        name: `Multiplicador ${this.martingaleFactor}x`,
        type: 'multiplier',
        factor: this.martingaleFactor
      });
    }

    _syncUniversalManager(strategy = null) {
      const um = typeof window !== 'undefined' ? window.UniversalMartingale : null;
      if (!um) {
        this.universalMgInst = null;
        return;
      }
      const cfg = this._resolveUniversalMethodConfig(strategy);
      const modeKey = (this.martingaleType === 'none' || this.martingaleType === 'strategy')
        ? 'none'
        : (this.martingaleType.startsWith('ai:') || this.martingaleType === 'ai' ? 'ai' : 'library');
      if (!this.universalMgInst) {
        this.universalMgInst = new um.UniversalMartingaleInstance({
          instanceKey: `kaizen::${this._sessionScopeId || 'session'}::GLOBAL`,
          screen: 'kaizen',
          instanceId: this._sessionScopeId || 'session',
          market: 'GLOBAL',
          mode: modeKey,
          baseStake: this.baseStake,
          maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0,
          stopLoss: this.stopLoss,
          maxExposure: 0,
          config: cfg,
          autoPersist: false
        });
      } else {
        this.universalMgInst.configure({
          mode: modeKey,
          baseStake: this.baseStake,
          maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0,
          stopLoss: this.stopLoss,
          maxExposure: 0,
          config: cfg
        });
      }
    }

    _resolveParceledConfig() {
      if (this.universalMgInst?.config?.type === 'parceled') {
        const st = Number(this.universalMgInst.config.stages || 2);
        return { enabled: true, stages: (st >= 2 && st <= 4) ? st : 2 };
      }
      if (this.martingaleType === 'parcels') {
        const st = [2, 3, 4].includes(Math.round(Number(this.martingaleStages))) ? Math.round(Number(this.martingaleStages)) : 2;
        return { enabled: true, stages: st };
      }
      if (this.martingaleType && (this.martingaleType.startsWith('ai:') || this.martingaleType.startsWith('lib:'))) {
        const umCfg = this._resolveUniversalMethodConfig();
        if (umCfg?.type === 'parceled') {
          const st = Math.round(Number(umCfg.stages || 2));
          return { enabled: true, stages: [2, 3, 4].includes(st) ? st : 2 };
        }
        const aiGale = this.getSelectedAiGale();
        if (aiGale?.rule?.mode === 'parcels' || aiGale?.rule?.mode === 'parceled') {
          const raw = Math.round(Number(aiGale.rule.stages ?? aiGale.rule.parts ?? aiGale.rule.factor ?? this.martingaleStages ?? 2));
          const st = [2, 3, 4].includes(raw) ? raw : 2;
          return { enabled: true, stages: st };
        }
      }
      return { enabled: false, stages: 2 };
    }

    resetSessionCounters(sessionScopeId = null) {
      if (sessionScopeId) this._sessionScopeId = sessionScopeId;
      this.startedAtMs = Date.now();
      this.realizedProfit = 0;
      this.opsCount = 0;
      this.wins = 0;
      this.losses = 0;
      this.consecutiveLosses = 0;
      this.peakProfit = 0;
      this.maxDrawdown = 0;
      this.currentStake = this.baseStake;
      this.inGaleRecovery = false;
      this.recoveryDebt = 0;
      this.recoveryWins = 0;
      this.recoveryStages = this._resolveParceledConfig().stages;
      this.galeStep = 0;
      this.lastMartingaleAssessment = null;
      this.processedTradeIds = new Set();
      this.universalMgInst = null;
      this._syncUniversalManager();
      const pCfg = this._resolveParceledConfig();
      this.parceledMgr = (typeof window !== 'undefined' && window.ParceledMartingaleManager)
        ? new window.ParceledMartingaleManager({
          baseStake: this.baseStake,
          stages: pCfg.stages,
          maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0
        })
        : null;
    }

    getSelectedAiGale() {
      if (!this.martingaleType || (!this.martingaleType.startsWith('ai:') && !this.martingaleType.startsWith('lib:'))) return null;
      const targetId = this.martingaleType.startsWith('ai:') ? this.martingaleType.slice(3) : this.martingaleType.slice(4);
      const um = typeof window !== 'undefined' ? window.UniversalMartingale : null;
      if (um) {
        const libItem = um.library.getById(targetId);
        if (libItem) {
          return { id: libItem.id, name: libItem.name, description: libItem.description, rule: libItem };
        }
      }
      const list = Array.isArray(window.state?.kaizenGales) ? window.state.kaizenGales : [];
      return list.find(g => g && g.id === targetId) || null;
    }

    _computeRawStakeForStep(stepIdx, payoutRatio = 1.9, debt = 0) {
      if (!this.allowMartingale || stepIdx <= 0) return this.baseStake;
      if (this.universalMgInst && this.inGaleRecovery && debt === this.recoveryDebt && stepIdx === (this.galeStep || this.consecutiveLosses)) {
        return this.universalMgInst.getStake({ payoutRatio, maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0 });
      }
      const mType = this.martingaleType;
      const factor = this.martingaleFactor;
      const netProfitRatio = Math.max(0.05, Number(payoutRatio || 1.9) - 1);

      if (mType === 'strategy') {
        const umCfg = this._resolveUniversalMethodConfig(this._lastStrategyRef || null);
        if (!umCfg || umCfg.type === 'none') return this.baseStake;
        if (umCfg.type === 'parceled') {
          const rem = Math.max(1, (umCfg.stages || 2) - (this.recoveryWins || 0));
          return debt > 0 ? +Math.max(this.baseStake, (debt / rem) / netProfitRatio).toFixed(2) : this.baseStake;
        }
        return +(this.baseStake * Math.pow(umCfg.factor || 2, stepIdx)).toFixed(2);
      }
      if (mType === 'classic') {
        return +(this.baseStake * Math.pow(factor, stepIdx)).toFixed(2);
      }
      if (mType === 'parcels') {
        const parcels = this._resolveParceledConfig().stages;
        if (this.parceledMgr && this.inGaleRecovery && debt === this.recoveryDebt && stepIdx === (this.galeStep || this.consecutiveLosses)) {
          return this.parceledMgr.getStake({ payoutRatio, maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0 });
        }
        const remaining = (this.inGaleRecovery && debt === this.recoveryDebt) ? Math.max(1, parcels - (this.recoveryWins || 0)) : parcels;
        if (debt > 0) {
          const needed = (debt / remaining) / netProfitRatio;
          return +Math.max(this.baseStake, needed).toFixed(2);
        }
        return +(this.baseStake * (1 + stepIdx / parcels)).toFixed(2);
      }
      if (mType === 'target_recovery' || mType === 'recover_all') {
        if (debt > 0) {
          const pct = factor > 10 ? (factor / 100) : 1;
          const needed = (debt * pct) / netProfitRatio;
          return +Math.max(this.baseStake, needed).toFixed(2);
        }
        return this.baseStake;
      }
      if (mType === 'fibonacci') {
        let a = 1, b = 1;
        for (let i = 0; i < stepIdx; i++) { const n = a + b; a = b; b = n; }
        return +(this.baseStake * Math.max(1, a)).toFixed(2);
      }
      if (mType === 'custom') {
        const seq = String(this.martingaleSequence || '1,2,4,8').split(/[,;\s]+/).map(Number).filter(n => Number.isFinite(n) && n > 0);
        const mult = seq.length ? seq[Math.min(stepIdx, seq.length - 1)] : Math.pow(factor, stepIdx);
        return +(this.baseStake * mult).toFixed(2);
      }
      if (mType.startsWith('ai:') || mType.startsWith('lib:') || mType === 'ai') {
        const aiGale = this.getSelectedAiGale();
        if (!aiGale || !aiGale.rule) {
          return +(this.baseStake * Math.pow(factor, stepIdx)).toFixed(2);
        }
        const r = aiGale.rule;
        const delay = Math.max(1, Math.round(Number(r.delayStartLoss || 1)));
        if (stepIdx < delay) return this.baseStake;
        const rawMaxSteps = Number(r.maxLevels ?? r.maxSteps ?? 0);
        const effStep = rawMaxSteps > 0 ? Math.min(rawMaxSteps, stepIdx - delay + 1) : (stepIdx - delay + 1);
        const rawMaxMult = Number(r.maxStakeMultiplier || 0);
        const maxMult = rawMaxMult > 0 ? rawMaxMult : Infinity;
        const rMode = String(r.type || r.mode || 'multiplier');
        let mult = 1;
        if (rMode === 'none') return this.baseStake;
        if (rMode === 'sequence' && Array.isArray(r.sequence) && r.sequence.length) {
          mult = Number(r.sequence[Math.min(effStep, r.sequence.length - 1)] || 1);
        } else if ((rMode === 'target_recovery' || rMode === 'recover_all' || rMode === 'accumulated_recovery') && debt > 0) {
          const pct = Math.max(10, Number(r.recoveryPct ?? r.recoveryPctPerWin ?? 100)) / 100;
          const extra = rMode === 'accumulated_recovery' ? +(this.baseStake * (Number(r.targetProfitPct || 25) / 100)).toFixed(2) : 0;
          const rawTarget = ((debt * pct) + extra) / netProfitRatio;
          const capped = Number.isFinite(maxMult) ? Math.min(this.baseStake * maxMult, Math.max(this.baseStake, rawTarget)) : Math.max(this.baseStake, rawTarget);
          return +capped.toFixed(2);
        } else if (rMode === 'parcels' || rMode === 'parceled') {
          if (this.parceledMgr && this.inGaleRecovery && debt === this.recoveryDebt && stepIdx === (this.galeStep || this.consecutiveLosses)) {
            const pSt = this.parceledMgr.getStake({ payoutRatio, maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0 });
            return Number.isFinite(maxMult) ? +Math.min(this.baseStake * maxMult, pSt).toFixed(2) : pSt;
          }
          const rawP = Math.round(Number(r.stages ?? r.parts ?? r.factor ?? this.martingaleStages ?? 2));
          const parts = [2, 3, 4].includes(rawP) ? rawP : Math.max(1, rawP);
          const remaining = (this.inGaleRecovery && debt === this.recoveryDebt) ? Math.max(1, parts - (this.recoveryWins || 0)) : parts;
          if (debt > 0) {
            const needed = (debt / remaining) / netProfitRatio;
            const capped = Number.isFinite(maxMult) ? Math.min(this.baseStake * maxMult, Math.max(this.baseStake, needed)) : Math.max(this.baseStake, needed);
            return +capped.toFixed(2);
          }
          mult = 1 + effStep / parts;
        } else {
          const rFactor = Math.max(1.01, Number(r.factor || 2.0));
          mult = Math.pow(rFactor, effStep);
        }
        mult = Number.isFinite(maxMult) ? Math.min(maxMult, Math.max(1, mult)) : Math.max(1, mult);
        return +(this.baseStake * mult).toFixed(2);
      }
      return this.baseStake;
    }

    evaluateMartingaleSequence({ winProb = 0.55, currentLossStreak = 0, payoutRatio = 1.9 }) {
      const p = Math.max(0.05, Math.min(0.95, Number(winProb || 0.55)));
      const effectiveStep = this.inGaleRecovery ? Math.max(1, this.galeStep || currentLossStreak) : currentLossStreak;
      const steps = [];
      let cumulative = 0;
      for (let k = 0; k <= Math.min(5, this.maxConsecutiveLosses); k++) {
        const st = this._computeRawStakeForStep(k, payoutRatio, k > 0 ? +(this.baseStake * k).toFixed(2) : 0);
        cumulative = +(cumulative + st).toFixed(2);
        const failProb = +Math.pow(1 - p, k + 1).toFixed(4);
        steps.push({ step: k, stake: st, cumulative, ruinProb: failProb });
      }
      const aiGale = this.getSelectedAiGale();
      const rawAiMaxSteps = aiGale?.rule?.maxLevels ?? aiGale?.rule?.maxSteps;
      const aiMaxSteps = rawAiMaxSteps ? Math.max(1, Math.round(Number(rawAiMaxSteps))) : null;
      const nextStepIdx = effectiveStep;
      const pCfg = this._resolveParceledConfig();
      const rawNextStake = this.universalMgInst
        ? this.universalMgInst.getStake({ payoutRatio, maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0 })
        : ((pCfg.enabled && this.inGaleRecovery && this.parceledMgr)
          ? this.parceledMgr.getStake({ payoutRatio, maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0 })
          : this._computeRawStakeForStep(nextStepIdx, payoutRatio, this.recoveryDebt));
      const cumUpToNext = steps.slice(0, Math.min(steps.length, nextStepIdx + 1)).reduce((a, x) => a + x.stake, 0);
      const nextRuinProb = +Math.pow(1 - p, nextStepIdx + 1).toFixed(4);
      const remainingLossRoom = Math.max(0, +(this.stopLoss + this.realizedProfit).toFixed(2));

      let approved = true;
      let warning = '';

      if (!this.allowMartingale || this.martingaleType === 'strategy' || this.universalMgInst?.config?.type === 'none') {
        approved = false;
        warning = 'Martingale desativado nas configurações.';
      } else {
        // Exposição, probabilidade de ruína e orçamentos são apenas informativos — NUNCA bloqueiam ou param a operação.
        // Apenas Stop Win e Stop Loss definidos pelo utilizador encerram a sessão.
        const notices = [];
        if (this.universalMgInst?.stoppedByGuard && this.universalMgInst.guardReason) {
          notices.push(this.universalMgInst.guardReason);
        }
        if (aiMaxSteps !== null && this.inGaleRecovery && this.galeStep > aiMaxSteps && this.universalMgInst?.config?.onMaxLevel === 'stop') {
          notices.push(`Degrau ${this.galeStep}/${aiMaxSteps} informativo.`);
        }
        if (Number.isFinite(this.maxStake) && this.maxStake > 0 && rawNextStake > this.maxStake) {
          notices.push(`Stake limitada ao teto maxStake ($${this.maxStake.toFixed(2)}).`);
        }
        if (rawNextStake > remainingLossRoom || cumUpToNext > this.budget) {
          notices.push(`Exposição informativa: $${cumUpToNext.toFixed(2)} (sessão só para no Stop Loss/Win).`);
        }
        if (nextRuinProb > this.profile.maxMartingaleRuinProb && nextStepIdx >= 2) {
          notices.push(`Aviso estatístico (${(nextRuinProb * 100).toFixed(1)}%): operando continuamente até Stop Win/Loss.`);
        }
        warning = notices.join(' ');
      }

      const cappedNextStake = (Number.isFinite(this.maxStake) && this.maxStake > 0)
        ? Math.min(rawNextStake, this.maxStake)
        : rawNextStake;

      this.lastMartingaleAssessment = {
        approved,
        rawNextStake,
        safeStake: approved ? cappedNextStake : this.baseStake,
        cumUpToNext: +cumUpToNext.toFixed(2),
        nextRuinProb,
        steps,
        warning
      };
      return this.lastMartingaleAssessment;
    }

    computeStakeForEntry(candidate, currentExposure = 0) {
      const winProb = candidate ? (candidate.winRate / 100) : 0.55;
      const payoutRatio = candidate ? Number(candidate.payoutRatio || resolvePayoutRatioLocal(candidate.strategy, candidate.marketId, candidate.strategy?.contract)) : 1.9;
      const mg = this.evaluateMartingaleSequence({ winProb, currentLossStreak: this.consecutiveLosses, payoutRatio });
      let stake = this.allowMartingale && mg.approved ? mg.rawNextStake : this.baseStake;
      if (Number.isFinite(this.maxStake) && this.maxStake > 0) {
        stake = Math.min(stake, this.maxStake);
      }
      stake = Math.max(0.35, +Number(stake || this.baseStake || 0.35).toFixed(2));
      this.currentStake = stake;
      const aiGale = this.getSelectedAiGale();
      const typeLabel = aiGale ? aiGale.name : (this.universalMgInst?.config?.name || this.martingaleType);
      return { allowed: true, stake, reason: mg.approved ? `Gale (${typeLabel}) degrau ${this.galeStep || this.consecutiveLosses}` : (mg.warning || 'Stake base fixa'), mg };
    }

    checkHardLimits(openCount = 0, currentExposure = 0) {
      if (this.stopWin > 0 && this.realizedProfit >= this.stopWin) {
        return { breached: true, code: 'STOP_WIN', reason: `Stop Win atingido (+$${this.realizedProfit.toFixed(2)} ≥ $${this.stopWin.toFixed(2)}).` };
      }
      if (this.stopLoss > 0 && this.realizedProfit <= -this.stopLoss) {
        return { breached: true, code: 'STOP_LOSS', reason: `Stop Loss atingido (-$${Math.abs(this.realizedProfit).toFixed(2)} ≤ -$${this.stopLoss.toFixed(2)}).` };
      }
      if (openCount >= this.maxConcurrentOps) {
        return { breached: false, busy: true, code: 'CONCURRENCY_CAP', reason: `Máximo de operações simultâneas (${this.maxConcurrentOps}) em aberto.` };
      }
      return { breached: false, busy: false, code: 'OK', reason: '' };
    }

    recordTradeResult(profit, meta = {}) {
      const tradeId = meta?.contractId != null && meta.contractId !== '' ? String(meta.contractId) : null;
      if (tradeId && this.processedTradeIds?.has(tradeId)) {
        return;
      }
      if (tradeId && this.processedTradeIds) {
        this.processedTradeIds.add(tradeId);
        if (this.processedTradeIds.size > 300) {
          const oldest = this.processedTradeIds.values().next().value;
          this.processedTradeIds.delete(oldest);
        }
      }

      const pl = Number(profit || 0);
      this.opsCount++;
      this.realizedProfit = +(this.realizedProfit + pl).toFixed(2);
      const pCfg = this._resolveParceledConfig();

      if (this.universalMgInst) {
        if (pl > 0) this.wins++; else this.losses++;
        const snap = this.universalMgInst.recordTrade({
          tradeId,
          win: pl > 0,
          stake: Number(meta?.stake || this.currentStake || this.baseStake),
          profit: pl,
          payout: Number(meta?.payout || 0),
          expectedPayout: Number(meta?.expectedPayout || 0),
          payoutRatio: Number(meta?.payoutRatio || 0),
          contractType: meta?.contractType,
          market: meta?.marketId || meta?.market,
          volatility: meta?.marketId || meta?.market
        }, {
          maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0,
          payoutRatio: Number(meta?.payoutRatio || 0),
          balance: meta?.balance
        });
        this.inGaleRecovery = snap.recoveryActive;
        this.recoveryDebt = snap.recoveryDebt;
        this.recoveryWins = snap.recoveryWins;
        this.recoveryStages = snap.stages;
        this.galeStep = snap.recoveryStep || snap.currentLevel || 0;
        this.consecutiveLosses = snap.lossStreak;
        this.currentStake = snap.currentStake;
        if (this.parceledMgr && this.universalMgInst._parceledMgr) {
          this.parceledMgr.restoreState(this.universalMgInst._parceledMgr.exportState());
        }
      } else if (this.parceledMgr && pCfg.enabled) {
        if (pl > 0) this.wins++; else this.losses++;
        this.parceledMgr.configure({
          baseStake: this.baseStake,
          stages: pCfg.stages,
          maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0
        });
        const snap = this.parceledMgr.recordTrade({
          tradeId,
          win: pl > 0,
          stake: Number(meta?.stake || this.currentStake || this.baseStake),
          profit: pl,
          payout: Number(meta?.payout || 0),
          payoutRatio: Number(meta?.payoutRatio || 0),
          maxStake: Number.isFinite(this.maxStake) ? this.maxStake : 0
        });
        this.inGaleRecovery = snap.recoveryActive;
        this.recoveryDebt = snap.recoveryDebt;
        this.recoveryWins = snap.recoveryWins;
        this.recoveryStages = snap.stages;
        this.galeStep = snap.recoveryStep;
        this.consecutiveLosses = snap.lossStreak;
        this.currentStake = snap.currentStake;
      } else if (pl > 0) {
        this.wins++;
        if (this.inGaleRecovery || this.recoveryDebt > 0) {
          this.recoveryDebt = +Math.max(0, this.recoveryDebt - pl).toFixed(2);
          if (this.recoveryDebt <= 0.005) {
            this.inGaleRecovery = false;
            this.recoveryDebt = 0;
            this.recoveryWins = 0;
            this.galeStep = 0;
            this.consecutiveLosses = 0;
            this.currentStake = this.baseStake;
          }
        } else {
          this.consecutiveLosses = 0;
          this.currentStake = this.baseStake;
        }
      } else {
        this.losses++;
        this.consecutiveLosses++;
        if (this.allowMartingale) {
          this.inGaleRecovery = true;
          this.galeStep++;
          this.recoveryDebt = +(this.recoveryDebt + Math.abs(pl || this.currentStake)).toFixed(2);
        }
      }
      if (this.realizedProfit > this.peakProfit) this.peakProfit = this.realizedProfit;
      const dd = +(this.peakProfit - this.realizedProfit).toFixed(2);
      if (dd > this.maxDrawdown) this.maxDrawdown = dd;
    }
  }

  // =========================================================================
  // MÓDULO 7 — ContractManager (Ciclo de Vida, Exposição & Liquidação Real)
  // =========================================================================
  class ContractManager {
    constructor() {
      this.activeContracts = new Map();
      this.pendingReservations = new Map();
      this.settledContracts = [];
      this.unsettledAlerts = [];
      this._resvSeq = 0;
    }

    reset() {
      this.activeContracts.clear();
      this.pendingReservations.clear();
      this.settledContracts = [];
      this.unsettledAlerts = [];
    }

    hasContract(contractId) {
      return this.activeContracts.has(String(contractId));
    }

    getOpenCount() {
      return this.activeContracts.size + this.pendingReservations.size;
    }

    getCurrentExposure() {
      let sum = 0;
      this.activeContracts.forEach(c => { sum += Number(c.stake || 0); });
      this.pendingReservations.forEach(r => { sum += Number(r.stake || 0); });
      return +sum.toFixed(2);
    }

    reserveOrderSlot({ maxConcurrentOps = 1, maxExposure = Infinity, stake = 0, dedupKey = null }) {
      const openNow = this.getOpenCount();
      if (openNow >= maxConcurrentOps) {
        return { ok: false, code: 'CONCURRENCY_CAP', reason: `Máximo de operações simultâneas (${maxConcurrentOps}) já atingido (abertas+em trânsito: ${openNow}).` };
      }
      if (dedupKey) {
        for (const r of this.pendingReservations.values()) {
          if (r.dedupKey === dedupKey) {
            return { ok: false, code: 'DUPLICATE_ORDER_GUARD', reason: 'Ordem idêntica já em processamento síncrono.' };
          }
        }
      }
      const token = `resv-${++this._resvSeq}-${Date.now()}`;
      this.pendingReservations.set(token, {
        token,
        stake: Number(stake || 0),
        dedupKey: dedupKey || null,
        reservedAt: Date.now()
      });
      return { ok: true, token };
    }

    releaseOrderSlot(token) {
      if (token) this.pendingReservations.delete(token);
    }

    registerOpen(rec) {
      if (rec.reservationToken) {
        this.pendingReservations.delete(rec.reservationToken);
      }
      const id = String(rec.contractId);
      this.activeContracts.set(id, {
        ...rec,
        contractId: id,
        status: 'OPEN',
        isValidToSell: Boolean(rec.isValidToSell),
        openedAt: rec.openedAt || nowIso()
      });
    }

    updateFromPoc(poc) {
      const id = String(poc.contract_id || '');
      const rec = this.activeContracts.get(id);
      if (!rec) return { found: false };

      if (poc.is_valid_to_sell !== undefined) {
        rec.isValidToSell = poc.is_valid_to_sell === 1 || poc.is_valid_to_sell === true;
      }
      rec.lastPocStatus = poc.status || rec.lastPocStatus;
      rec.subscriptionId = poc.id || rec.subscriptionId;

      const isFinished = poc.is_sold === 1 || poc.is_sold === true || ['won', 'lost'].includes(String(poc.status || '').toLowerCase());
      if (!isFinished) {
        return { found: true, finished: false, record: rec };
      }

      this.activeContracts.delete(id);
      const pl = Number(poc.profit || 0);
      const win = String(poc.status).toLowerCase() === 'won' || pl > 0;
      const hint = window.DerivTickOutcomeMatcher
        ? window.DerivTickOutcomeMatcher.extractSettlementHint(poc)
        : {
            tickId: poc.exit_tick_id ? String(poc.exit_tick_id) : null,
            epoch: poc.exit_tick_time ? Number(poc.exit_tick_time) : 0,
            price: poc.exit_tick !== undefined ? Number(poc.exit_tick) : null
          };
      const settled = {
        ...rec,
        status: win ? 'WON' : 'LOST',
        profit: +pl.toFixed(2),
        payout: Number(poc.payout || (win ? (Number(rec.stake) + pl) : 0)),
        exitTick: hint.price,
        exitPrice: hint.price,
        exitEpoch: hint.epoch || 0,
        exitTickId: hint.tickId || null,
        settlement: hint,
        entryEpoch: Number(poc.entry_tick_time || rec.entryTick?.epoch || 0),
        settledAt: nowIso()
      };
      this.settledContracts.unshift(settled);
      if (this.settledContracts.length > 300) this.settledContracts.pop();
      return { found: true, finished: true, record: settled, win, poc };
    }

    async attemptGracefulOrEmergencyExit(gateway, isEmergency = false) {
      const results = [];
      const entries = Array.from(this.activeContracts.values());
      for (const rec of entries) {
        if (rec.mode !== 'real') {
          results.push({ contractId: rec.contractId, action: 'virtual_wait', message: 'Contrato virtual concluirá no próximo tick ou descartado com segurança.' });
          continue;
        }
        try {
          if (gateway && typeof gateway.sellContract === 'function') {
            const sellRes = await gateway.sellContract(rec.contractId, 0);
            results.push({
              contractId: rec.contractId,
              action: 'sold_early',
              soldFor: Number(sellRes?.sold_for || 0),
              message: `Venda antecipada executada (#${rec.contractId}).`
            });
            continue;
          }
        } catch (err) {
          rec.status = isEmergency ? 'EMERGENCY_MONITORING' : 'AWAITING_DERIV_SETTLEMENT';
          const msg = `Contrato #${rec.contractId} não elegível para venda antecipada (${err?.message || 'Deriv bloqueou saída antecipada'}). A monitorizar até liquidação real.`;
          this.unsettledAlerts.push({ at: nowIso(), contractId: rec.contractId, message: msg });
          results.push({ contractId: rec.contractId, action: 'monitoring_until_settled', message: msg });
        }
      }
      return results;
    }
  }

  // =========================================================================
  // MÓDULO 8 — LiveExecutionSafetyGateway & ExecutionController
  // =========================================================================
  const LiveExecutionSafetyGateway = {
    inFlightKeys: new Set(),

    validateBeforeOrder({ mode, session, candidate, stake, contract, marketIntelligence, contractManager, riskGuardian, gateway, entryTick }) {
      if (!candidate) {
        return { ok: false, code: 'NO_CANDIDATE', reason: 'Nenhuma estratégia aprovada selecionada.' };
      }
      if (!Number.isFinite(stake) || stake < 0.35) {
        return { ok: false, code: 'INVALID_STAKE', reason: `Stake inválida ($${stake}). Mínimo $0.35.` };
      }

      const tickAge = marketIntelligence ? marketIntelligence.getTickAgeMs(candidate.marketId) : 0;
      if (mode === 'real' && tickAge > 15000 && !session?.allowStaleTickForTest) {
        return { ok: false, code: 'STALE_MARKET_DATA', reason: `Ticks de ${candidate.marketShort} desatualizados (${Math.round(tickAge / 1000)}s).` };
      }

      const limits = riskGuardian.checkHardLimits(contractManager.getOpenCount(), contractManager.getCurrentExposure());
      if (limits.breached || limits.busy) {
        return { ok: false, code: limits.code, reason: limits.reason };
      }

      const tickDedup = entryTick?.tickId || (entryTick?.epoch ? `${entryTick.epoch}_${entryTick.price}` : Math.floor(Date.now() / 1000));
      const orderKey = `${session.sessionId}::${candidate.strategyId}::${candidate.marketId}::${contract.type}::${tickDedup}`;
      if (this.inFlightKeys.has(orderKey)) {
        return { ok: false, code: 'DUPLICATE_ORDER_GUARD', reason: 'Ordem duplicada bloqueada para o mesmo tick.' };
      }

      if (mode === 'real') {
        if (!gateway) {
          return { ok: false, code: 'GATEWAY_MISSING', reason: 'Gateway central de execução Deriv indisponível.' };
        }
        if (typeof gateway.isApiAllowed === 'function' && !gateway.isApiAllowed()) {
          return { ok: false, code: 'AGE_RESTRICTED', reason: 'Utilizadores menores de 18 anos não podem operar em MODO REAL.' };
        }
        if (!session.realAuthorized) {
          return { ok: false, code: 'REAL_CONFIRMATION_REQUIRED', reason: 'Autorização explícita da sessão para MODO REAL não concedida.' };
        }
        if (candidate.compatibility !== 'real_compatible') {
          return { ok: false, code: 'STRATEGY_SIM_ONLY', reason: `Estratégia "${candidate.strategyName}" classificada como ${candidate.compatibility} (bloqueada no REAL).` };
        }
        const auth = gateway.getAuthStatus();
        if (!auth?.connected || !gateway.isSocketOpen()) {
          return { ok: false, code: 'AUTH_DISCONNECTED', reason: 'Conta Deriv ou WebSocket autenticado desconectado.' };
        }
        const freshBalance = Number(gateway.getBalance() || 0);
        if (freshBalance < stake) {
          return { ok: false, code: 'INSUFFICIENT_BALANCE', reason: `Saldo Deriv ($${freshBalance.toFixed(2)}) insuficiente para stake $${stake.toFixed(2)}.` };
        }
      }

      return { ok: true, orderKey };
    }
  };

  class ExecutionController {
    constructor({ contractManager, riskGuardian, marketIntelligence, memory, onSettled }) {
      this.contractManager = contractManager;
      this.riskGuardian = riskGuardian;
      this.marketIntelligence = marketIntelligence;
      this.memory = memory;
      this.onSettled = onSettled;
      this.pendingVirtual = new Map();
    }

    getCentralGateway() {
      return window.DerivCentralExecutionGateway || null;
    }

    async executeEntry({ session, candidate, contract, stake, entryTick, rotationEpoch }) {
      const gateway = this.getCentralGateway();
      const check = LiveExecutionSafetyGateway.validateBeforeOrder({
        mode: session.mode,
        session,
        candidate,
        stake,
        contract,
        marketIntelligence: this.marketIntelligence,
        contractManager: this.contractManager,
        riskGuardian: this.riskGuardian,
        gateway,
        entryTick
      });

      if (!check.ok) {
        this.memory.logEvent('ORDER_BLOCKED', check.reason, { code: check.code, strategy: candidate?.strategyName });
        return { executed: false, blocked: true, ...check };
      }

      // Reserva síncrona atômica ANTES de qualquer await para impedir entradas simultâneas além de maxConcurrentOps
      const reservation = this.contractManager.reserveOrderSlot({
        maxConcurrentOps: this.riskGuardian.maxConcurrentOps,
        maxExposure: this.riskGuardian.maxExposure,
        stake,
        dedupKey: check.orderKey
      });
      if (!reservation.ok) {
        this.memory.logEvent('ORDER_BLOCKED', reservation.reason, { code: reservation.code, strategy: candidate?.strategyName });
        return { executed: false, blocked: true, ...reservation };
      }

      LiveExecutionSafetyGateway.inFlightKeys.add(check.orderKey);
      let registeredOpen = false;
      try {
        if (session.mode === 'real') {
          const auth = gateway.getAuthStatus();
          const currency = auth?.currency || 'USD';
          let prop = await gateway.requestProposal(candidate.strategy, candidate.marketId, contract, stake, currency);
          if (!prop || !prop.success || !prop.id || Number(prop.payout || 0) <= stake) {
            const msg = prop?.error || 'Proposta Deriv inválida ou sem payout positivo.';
            this.memory.logEvent('ERROR', `Proposta rejeitada: ${msg}`, { market: candidate.marketId });
            return { executed: false, reason: msg };
          }

          let finalStake = stake;
          if (this.riskGuardian?.universalMgInst && this.riskGuardian.inGaleRecovery && Number(prop.payout || 0) > finalStake) {
            const liveRatio = Number(prop.payout) / Math.max(0.01, Number(prop.ask || finalStake));
            const quoteRecalc = this.riskGuardian.universalMgInst.recalculateForQuote({
              payoutRatio: liveRatio,
              maxStake: Number.isFinite(this.riskGuardian.maxStake) ? this.riskGuardian.maxStake : 0,
              balance: Number(gateway.getBalance() || 0)
            });
            if (Math.abs(quoteRecalc.stake - finalStake) >= 0.02) {
              finalStake = quoteRecalc.stake;
              const reProp = await gateway.requestProposal(candidate.strategy, candidate.marketId, contract, finalStake, currency);
              if (reProp && reProp.success && reProp.id) prop = reProp;
            }
          }

          const askPrice = Number(prop.ask || finalStake);
          if (askPrice > Number(gateway.getBalance() || 0)) {
            return { executed: false, reason: 'Ask da proposta excede saldo atual da conta.' };
          }

          const buyRes = await gateway.buyProposal(prop.id, askPrice);
          const contractId = String(buyRes.contract_id);
          const effectiveStake = Number(buyRes.buy_price || finalStake);

          this.contractManager.registerOpen({
            reservationToken: reservation.token,
            contractId,
            mode: 'real',
            sessionId: session.sessionId,
            strategyId: candidate.strategyId,
            strategyName: candidate.strategyName,
            marketId: candidate.marketId,
            marketShort: candidate.marketShort,
            windowId: candidate.bestWindowId,
            contract,
            stake: effectiveStake,
            expectedPayout: Number(prop.payout || 0),
            payoutRatio: Number(prop.payout || 0) > effectiveStake ? +(Number(prop.payout) / effectiveStake).toFixed(4) : 1.95,
            rotationEpoch
          });
          registeredOpen = true;

          gateway.subscribeOpenContract(contractId);
          this.memory.logEvent('CONTRACT_OPEN', `[REAL] Compra confirmada #${contractId} · ${candidate.strategyName} · ${candidate.marketShort} · ${contract.type} · $${effectiveStake.toFixed(2)}`, {
            contractId,
            strategyId: candidate.strategyId,
            marketId: candidate.marketId
          });

          return { executed: true, mode: 'real', contractId, stake: effectiveStake };
        }

        // MODO VIRTUAL ISOLADO (ticks reais + matemática payout Deriv)
        const contractId = `KZN-V-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const ratio = resolvePayoutRatioLocal(candidate.strategy, candidate.marketId, contract);
        const expectedPayout = +(stake * ratio).toFixed(2);
        const record = {
          reservationToken: reservation.token,
          contractId,
          mode: 'virtual',
          sessionId: session.sessionId,
          strategyId: candidate.strategyId,
          strategyName: candidate.strategyName,
          marketId: candidate.marketId,
          marketShort: candidate.marketShort,
          windowId: candidate.bestWindowId,
          contract,
          stake,
          expectedPayout,
          payoutRatio: ratio,
          entryTick,
          remainingTicks: Math.max(1, Number(contract.duration || 1)),
          rotationEpoch
        };
        this.contractManager.registerOpen(record);
        registeredOpen = true;
        this.pendingVirtual.set(contractId, record);
        this.memory.logEvent('CONTRACT_OPEN', `[VIRTUAL] Entrada #${contractId} · ${candidate.strategyName} · ${candidate.marketShort} · ${contract.type} · $${stake.toFixed(2)}`, {
          contractId,
          strategyId: candidate.strategyId,
          marketId: candidate.marketId
        });
        return { executed: true, mode: 'virtual', contractId, stake };
      } catch (err) {
        const msg = err?.message || 'Erro ao executar ordem.';
        this.memory.logEvent('ERROR', `Falha de execução: ${msg}`, { market: candidate.marketId });
        return { executed: false, reason: msg };
      } finally {
        if (!registeredOpen) {
          this.contractManager.releaseOrderSlot(reservation.token);
        }
        setTimeout(() => LiveExecutionSafetyGateway.inFlightKeys.delete(check.orderKey), 1500);
      }
    }

    onVirtualTick(tick, pipSize) {
      if (!this.pendingVirtual.size) return;
      this.pendingVirtual.forEach((rec, id) => {
        if (rec.marketId !== tick.symbol) return;
        if (rec.entryTick && ((tick.tickId && rec.entryTick.tickId && tick.tickId === rec.entryTick.tickId) || (tick.epoch && rec.entryTick.epoch && tick.epoch === rec.entryTick.epoch && tick.price === rec.entryTick.price))) return;
        rec.remainingTicks--;
        if (rec.remainingTicks <= 0) {
          this.pendingVirtual.delete(id);
          const win = settleContractLocal(rec.contract.type, rec.contract.barrier, rec.entryTick || tick, tick, pipSize);
          const profit = +(win ? (rec.expectedPayout - rec.stake) : -rec.stake).toFixed(2);
          this.handleOpenContract({
            contract_id: id,
            is_sold: 1,
            status: win ? 'won' : 'lost',
            profit,
            payout: win ? rec.expectedPayout : 0,
            exit_tick: tick.price,
            exit_tick_time: tick.epoch,
            exit_tick_id: tick.tickId,
            entry_tick_time: rec.entryTick?.epoch || 0
          });
        }
      });
    }

    handleOpenContract(poc) {
      const res = this.contractManager.updateFromPoc(poc);
      if (!res.found || !res.finished) return res;

      const settled = res.record;
      const gateway = this.getCentralGateway();
      this.riskGuardian.recordTradeResult(settled.profit, {
        contractId: settled.contractId,
        stake: settled.stake,
        payout: settled.payout,
        expectedPayout: settled.expectedPayout,
        payoutRatio: settled.payoutRatio,
        contractType: settled.contract?.type,
        marketId: settled.marketId,
        balance: gateway ? Number(gateway.getBalance() || 0) : undefined
      });
      this.memory.recordTrade(settled);
      this.memory.logEvent(
        'CONTRACT_SETTLED',
        `[${settled.mode.toUpperCase()}] #${settled.contractId} ${settled.status} · ${settled.strategyName} (${settled.marketShort}) · P/L ${settled.profit >= 0 ? '+' : '-'}$${Math.abs(settled.profit).toFixed(2)}`,
        { contractId: settled.contractId, profit: settled.profit, status: settled.status }
      );

      if (settled.mode === 'real' && gateway) {
        if (settled.subscriptionId) gateway.forgetSubscription(settled.subscriptionId);
        gateway.refreshBalance();
      }

      if (window.TradeSoundEngine) {
        window.TradeSoundEngine.notifyResult({
          tradeId: settled.contractId,
          win: settled.status === 'WON' || Number(settled.profit || 0) >= 0,
          profit: Number(settled.profit || 0),
          settled: true
        });
      }

      if (typeof this.onSettled === 'function') {
        this.onSettled(settled);
      }
      return res;
    }
  }

  // =========================================================================
  // MÓDULO 10 — OperationalMemory (Timeline, SQLite & Replay Completo)
  // =========================================================================
  class OperationalMemory {
    constructor() {
      this.events = [];
      this.trades = [];
      this.errors = [];
      this.savedSessions = [];
    }

    resetCurrent() {
      this.events = [];
      this.trades = [];
      this.errors = [];
    }

    _ownerKey() {
      if (window.AuthSystem?.subjectType === 'admin') return 'admin';
      return window.AuthSystem?.user?.id || 'guest';
    }

    _localKey() {
      return `kaizen_autonomous_sessions_${this._ownerKey()}`;
    }

    _recoveryKey() {
      return `kaizen_autonomous_recovery_${this._ownerKey()}`;
    }

    _authHeaders() {
      const hdrs = { 'Content-Type': 'application/json' };
      if (window.AuthSystem && typeof window.AuthSystem.getSessionHeaders === 'function') {
        Object.assign(hdrs, window.AuthSystem.getSessionHeaders());
      }
      return hdrs;
    }

    logEvent(type, message, meta = {}) {
      const entry = {
        seq: this.events.length + 1,
        at: nowIso(),
        type,
        message: String(message || ''),
        meta
      };
      this.events.push(entry);
      if (this.events.length > 400) this.events.shift();
      if (type === 'ERROR') {
        this.errors.push(`${entry.at}: ${entry.message}`);
        if (this.errors.length > 80) this.errors.shift();
      }
      return entry;
    }

    recordTrade(tr) {
      this.trades.push(tr);
      if (this.trades.length > 400) this.trades.shift();
    }

    saveRecoveryCheckpoint(payload) {
      try {
        if (!payload) localStorage.removeItem(this._recoveryKey());
        else localStorage.setItem(this._recoveryKey(), JSON.stringify(payload));
      } catch (_) {}
    }

    loadRecoveryCheckpoint() {
      try {
        const raw = localStorage.getItem(this._recoveryKey());
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    }

    async persistSession(sessionPayload) {
      if (!sessionPayload) return;
      try {
        const cur = this.readLocalSessions().filter(s => s.session_id !== sessionPayload.session_id);
        cur.unshift(sessionPayload);
        localStorage.setItem(this._localKey(), JSON.stringify(cur.slice(0, 30)));
        this.savedSessions = cur.slice(0, 30);
      } catch (_) {}

      if (window.AuthSystem?.authenticated) {
        try {
          await fetch('/api/kaizen/sessions', {
            method: 'POST',
            credentials: 'same-origin',
            headers: this._authHeaders(),
            body: JSON.stringify(sessionPayload)
          });
        } catch (_) {}
      }
    }

    readLocalSessions() {
      try {
        const arr = JSON.parse(localStorage.getItem(this._localKey()) || '[]');
        return Array.isArray(arr) ? arr : [];
      } catch (_) {
        return [];
      }
    }

    async loadSessions() {
      if (window.AuthSystem?.authenticated) {
        try {
          const res = await fetch('/api/kaizen/sessions', {
            method: 'GET',
            credentials: 'same-origin',
            headers: this._authHeaders()
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data.items)) {
              this.savedSessions = data.items;
              return data.items;
            }
          }
        } catch (_) {}
      }
      this.savedSessions = this.readLocalSessions();
      return this.savedSessions;
    }

    async deleteSession(sessionId) {
      const next = this.readLocalSessions().filter(s => s.session_id !== sessionId);
      try { localStorage.setItem(this._localKey(), JSON.stringify(next)); } catch (_) {}
      this.savedSessions = next;
      if (window.AuthSystem?.authenticated) {
        try {
          await fetch(`/api/kaizen/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: this._authHeaders()
          });
        } catch (_) {}
      }
    }

    /**
     * Reconstrói o estado histórico passo-a-passo para Replay Real de uma sessão.
     */
    buildReplaySnapshot(sessionRecord, stepIndex) {
      const events = Array.isArray(sessionRecord?.decisions) ? sessionRecord.decisions : [];
      const trades = Array.isArray(sessionRecord?.trades) ? sessionRecord.trades : [];
      if (!events.length) return { step: 0, totalSteps: 0, event: null, equity: 0, ops: 0, wins: 0, losses: 0, activeStrategy: '—', activeMarket: '—' };

      const idx = Math.max(0, Math.min(events.length - 1, Number(stepIndex || 0)));
      const sliceEvents = events.slice(0, idx + 1);
      const curEvent = sliceEvents[sliceEvents.length - 1];
      const curIso = curEvent.at || '';

      let equity = 0, ops = 0, wins = 0, losses = 0;
      trades.forEach(tr => {
        if (!tr.settledAt || tr.settledAt <= curIso) {
          ops++;
          const pl = Number(tr.profit || 0);
          equity += pl;
          if (pl > 0) wins++; else losses++;
        }
      });

      let activeStrategy = '—';
      let activeMarket = '—';
      for (let i = sliceEvents.length - 1; i >= 0; i--) {
        const m = sliceEvents[i].meta || {};
        if (m.strategyName && activeStrategy === '—') activeStrategy = m.strategyName;
        if ((m.marketShort || m.marketId) && activeMarket === '—') activeMarket = m.marketShort || m.marketId;
        if (activeStrategy !== '—' && activeMarket !== '—') break;
      }

      return {
        step: idx,
        totalSteps: events.length,
        event: curEvent,
        equity: +equity.toFixed(2),
        ops,
        wins,
        losses,
        activeStrategy,
        activeMarket
      };
    }
  }

  // =========================================================================
  // MÓDULO 9 — SessionManager (Orquestrador Geral, STOP/EMERGÊNCIA & Recovery)
  // =========================================================================
  class SessionManager {
    constructor(opts = {}) {
      this.state = SESSION_STATES.IDLE;
      this.mode = 'virtual'; // 'virtual' | 'real'
      this.sessionId = null;
      this.startedAt = null;
      this.endedAt = null;
      this.realAuthorized = false;
      this.allowStaleTickForTest = false;
      this.stopReason = '';

      this.config = {
        mode: 'virtual',
        riskProfile: 'Equilibrado',
        budget: 50,
        stopWin: 10,
        stopLoss: 10,
        maxDurationMin: 30,
        maxOps: 40,
        maxConsecutiveLosses: 5,
        maxConcurrentOps: 1,
        baseStake: 0.5,
        maxStake: 3,
        maxExposure: 5,
        allowMartingale: false,
        martingaleType: 'none',
        martingaleStages: 2,
        martingaleFactor: 2.0,
        martingaleSequence: '1, 2, 4, 8',
        martingaleAiId: null,
        minRecoveryReturnPct: 130,
        strategySelectionMode: 'all',
        selectedStrategyIds: [],
        recoverySelectionMode: 'auto',
        recoverySelectedStrategyIds: []
      };

      this.discoveryResult = { all: [], realCompatible: [], simCapable: [], rejectedOrIssues: [] };
      this.brainResult = { evaluated: [], approved: [], observation: [], rejected: [], blocked: false, blockReason: '' };
      this.recoveryReport = { minRecoveryReturnPct: 130, recoverySelectionMode: 'auto', eligible: [], pendingMinReturn: [], rejected: [], bestCandidate: null, evaluationSummary: '' };
      this.markets = [];
      this._overrideStrategies = null;
      this._galeSwitching = false;
      this._startInFlight = false;
      this._reEvalInFlight = false;
      this._stoppingSinceMs = 0;
      this._pendingTickOutcomes = [];
      this.ignoreWarningFilters = false;
      this.pendingFilterOverride = null;
      this.galeState = {
        active: false,
        lockedCandidate: null,
        robotId: null,
        robotName: '',
        marketId: '',
        marketShort: '',
        payoutRatio: 0,
        returnPct: 0,
        winRate: 0,
        totalOps: 0,
        maxLossStreak: 0,
        recentLossStreak: 0,
        galeLevel: 0,
        initialDebt: 0,
        debt: 0,
        recoveredAmount: 0,
        step: 0,
        reason: '',
        chosenAt: null,
        level1ChosenAtMs: 0,
        gale1EntryExecuted: false,
        lockedPermanent: false,
        lastTimeoutReevalAtMs: 0
      };

      this.marketIntelligence = new MarketIntelligence({
        wsFactory: opts.wsFactory,
        onStreamStatus: st => this._onStreamStatus(st)
      });
      this.rotation = new StrategyRotationController();
      this.riskGuardian = new RiskGuardian(this.config);
      this.contractManager = new ContractManager();
      this.memory = new OperationalMemory();
      this.execution = new ExecutionController({
        contractManager: this.contractManager,
        riskGuardian: this.riskGuardian,
        marketIntelligence: this.marketIntelligence,
        memory: this.memory,
        onSettled: settled => this._onContractSettled(settled)
      });

      this._tickUnsub = null;
      this._reEvalTimer = null;
      this._watchTimer = null;
      this._listeners = new Set();
      this._telemetryListeners = new Set();
      this._checkpointCounter = 0;
      this._lastEntryAtByCand = new Map();
      this._signalWaiters = new Map();
      this._lastActiveSignalAtMs = 0;
      this.flowState = {
        stage: 'idle',
        message: '⚪ Kaizén em espera. Clique em ▶ START para auditar e operar.',
        recentSms: [],
        lastTick: null,
        tickOutcomes: new Map()
      };
    }

    subscribeTelemetry(fn) {
      this._telemetryListeners.add(fn);
      return () => this._telemetryListeners.delete(fn);
    }

    _notifyTelemetry() {
      this._telemetryListeners.forEach(fn => {
        try { fn(this); } catch (_) {}
      });
    }

    _onStreamStatus(st) {
      if (!st) return;
      if (![SESSION_STATES.OPERATING, SESSION_STATES.RECOVERING, SESSION_STATES.ANALYSING].includes(this.state)) return;
      if (st.type === 'reconnect_scheduled') {
        this.memory.logEvent('STREAM_RECONNECT', `Ligação WebSocket caiu; reconexão automática #${st.attempt} em ${(st.delayMs / 1000).toFixed(1)}s...`);
        this.setFlowStage('analyzing', `🔄 Reconexão automática do fluxo Deriv (tentativa #${st.attempt})...`, true);
      } else if (st.type === 'stale') {
        this.memory.logEvent('STREAM_STALE', `Fluxo silencioso há ${Math.round((st.ageMs || 0) / 1000)}s; reiniciando subscrições Deriv.`);
        this.setFlowStage('analyzing', `🔄 Fluxo sem ticks recentes; a reativar mercados Deriv...`, true);
      } else if (st.type === 'connected') {
        const cand = this.rotation.activeCandidate;
        this.setFlowStage('condition', cand ? `📡 Fluxo ativo: ${cand.strategyName} @ ${cand.marketShort}` : '📡 Fluxo Deriv reconectado.', false);
      } else if (st.type === 'error') {
        this.memory.logEvent('STREAM_WARN', st.message || 'Oscilação WebSocket Deriv.');
      }
    }

    setFlowStage(stage, message, pushSms = false) {
      this.flowState.stage = stage || 'idle';
      this.flowState.message = message || '';
      if (pushSms && message) {
        const last = this.flowState.recentSms[0];
        if (!last || last.text !== message || last.stage !== stage) {
          this.flowState.recentSms.unshift({
            at: nowIso(),
            stage: stage || 'info',
            text: message
          });
          if (this.flowState.recentSms.length > 24) this.flowState.recentSms.pop();
        }
      }
      this._notifyTelemetry();
    }

    recordMarketTickOutcome(settledOrMarket, epoch, tickId, win) {
      let marketId = settledOrMarket;
      let settlement = { epoch: Number(epoch || 0), tickId: tickId || null, price: null };
      let isWin = Boolean(win);
      let contractId = null;
      let entryEpoch = 0;

      if (settledOrMarket && typeof settledOrMarket === 'object') {
        const s = settledOrMarket;
        marketId = s.marketId;
        settlement = s.settlement || {
          tickId: s.exitTickId || null,
          epoch: Number(s.exitEpoch || 0),
          price: s.exitPrice !== undefined ? s.exitPrice : null
        };
        isWin = s.status === 'WON' || Number(s.profit || 0) > 0;
        contractId = s.contractId || null;
        entryEpoch = Number(s.entryEpoch || s.entryTick?.epoch || 0);
      }
      if (!marketId) return { matched: false, reason: 'missing_market' };

      const mktDef = this.marketIntelligence.getMarkets().find(m => m.id === marketId) || { id: marketId, short: marketId, pip: 2 };
      let hist = this.marketIntelligence.histories.get(marketId);
      if (!hist) {
        hist = { marketId, short: mktDef.short, pipSize: mktDef.pip || 2, ticks: [], seenKeys: new Set(), lastTickAtMs: Date.now(), insufficientData: false };
        this.marketIntelligence.histories.set(marketId, hist);
      }
      if (window.DerivTickOutcomeMatcher) {
        const scope = `kaizen_${this.sessionId || 'default'}`;
        const matchRes = window.DerivTickOutcomeMatcher.matchOrQueue({
          scope,
          sessionId: window.DerivTickOutcomeMatcher.getSessionId(scope, marketId),
          contractId,
          marketId,
          ticks: hist.ticks,
          settlement,
          entryEpoch,
          win: isWin,
          pendingQueue: this._pendingTickOutcomes,
          createIfMissing: true,
          pipSize: hist.pipSize || mktDef.pip || 2,
          maxTicks: 2200,
          onUncertain: info => {
            this.memory.logEvent('TICK_ABSTAIN', `Marcação exata do tick adiada/omitida (${info.reason}) em ${marketId}${contractId ? ' #' + contractId : ''}.`);
          }
        });
        if (matchRes?.matched && matchRes.tick) {
          let list = this.flowState.tickOutcomes.get(marketId);
          if (!list) {
            list = [];
            this.flowState.tickOutcomes.set(marketId, list);
          }
          list.push({
            epoch: Number(matchRes.tick.epoch || settlement.epoch || 0),
            tickId: matchRes.tick.tickId || settlement.tickId || '',
            win: isWin,
            contractId: contractId || ''
          });
          if (list.length > 40) list.shift();
          this._notifyTelemetry();
        }
        return matchRes;
      }

      if (!settlement.epoch && !settlement.tickId) {
        return { matched: false, uncertain: true, reason: 'missing_settlement_coordinates' };
      }
      let list = this.flowState.tickOutcomes.get(marketId);
      if (!list) {
        list = [];
        this.flowState.tickOutcomes.set(marketId, list);
      }
      list.push({ epoch: Number(settlement.epoch || 0), tickId: settlement.tickId || '', win: isWin });
      if (list.length > 40) list.shift();
      this._notifyTelemetry();
      return { matched: true };
    }

    subscribe(fn) {
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _notify() {
      this._listeners.forEach(fn => {
        try { fn(this); } catch (_) {}
      });
    }

    updateConfig(partial) {
      Object.assign(this.config, partial || {});
      if (this.config.minRecoveryReturnPct !== undefined) {
        this.config.minRecoveryReturnPct = Math.max(101, Math.min(500, Number(this.config.minRecoveryReturnPct || 130)));
      }
      this.mode = this.config.mode === 'real' ? 'real' : 'virtual';
      this.riskGuardian.configure(this.config);
      this._notify();
    }

    hasContract(contractId) {
      return this.contractManager.hasContract(contractId);
    }

    handleOpenContract(poc) {
      const res = this.execution.handleOpenContract(poc);
      this._saveCheckpoint();
      this._notify();
      return res;
    }

    getEngineStatus() {
      const stoppingStates = [
        SESSION_STATES.STOPPING,
        SESSION_STATES.EMERGENCY_STOPPING
      ];
      const activeStates = [
        SESSION_STATES.ANALYSING,
        SESSION_STATES.OPERATING,
        SESSION_STATES.RECOVERING,
        SESSION_STATES.PAUSED
      ];
      const stopping = stoppingStates.includes(this.state);
      return {
        state: this.state,
        running: activeStates.includes(this.state),
        initializing: this._startInFlight || this.state === SESSION_STATES.ANALYSING,
        awaitingOverride: this.state === SESSION_STATES.AWAITING_FILTER_OVERRIDE,
        pendingFilterOverride: this.pendingFilterOverride || null,
        ignoreWarningFilters: Boolean(this.ignoreWarningFilters),
        stopping,
        error: this.state === SESSION_STATES.ERROR,
        mode: this.mode,
        activeCandidate: this.rotation.activeCandidate || null,
        galeActive: Boolean(this.galeState?.active),
        stopReason: this.stopReason || ''
      };
    }

    _getCompatibleEvaluatedPool(marketId = null) {
      const evaluated = Array.isArray(this.brainResult?.evaluated) ? this.brainResult.evaluated : [];
      const order = { APROVADA: 0, 'EM OBSERVAÇÃO': 1, REJEITADA: 2 };
      return evaluated.filter(c => {
        if (!c || !c.strategy) return false;
        if (marketId && c.marketId !== marketId) return false;
        if (this.mode === 'real' && c.compatibility !== 'real_compatible') return false;
        if (this.mode !== 'real' && !['real_compatible', 'sim_only'].includes(c.compatibility)) return false;
        if (!this._overrideStrategies && Array.isArray(window.state?.strategies)) {
          const liveStrat = window.state.strategies.find(s => String(s?.id) === String(c.strategyId));
          if (!liveStrat || liveStrat.deleted) return false;
          if (typeof window.isStrategyLockedForUser === 'function' && window.isStrategyLockedForUser(liveStrat)) return false;
        }
        return true;
      }).sort((a, b) => {
        const oa = order[a.status] ?? 3;
        const ob = order[b.status] ?? 3;
        if (oa !== ob) return oa - ob;
        return Number(b.score || 0) - Number(a.score || 0);
      });
    }

    _pickFallbackRecoveryCandidate(report = null) {
      const rep = report || this.recoveryReport || {};
      const isManual = this.config.recoverySelectionMode === 'manual';
      const manualSet = new Set((this.config.recoverySelectedStrategyIds || []).map(String));
      const all = [
        ...(rep.eligible || []),
        ...(rep.pendingMinReturn || []),
        ...(rep.rejected || [])
      ];
      const healthy = all.filter(c => this._isRecoveryCandidateHealthy(c).ok);
      if (!healthy.length) return { found: false, candidate: null, report: rep };
      let pool = isManual && manualSet.size
        ? healthy.filter(c => manualSet.has(String(c.strategyId)))
        : healthy;
      if (!pool.length) pool = healthy;
      pool.sort((a, b) =>
        (Number(b.recoveryScore ?? b.score ?? 0) - Number(a.recoveryScore ?? a.score ?? 0)) ||
        (Number(b.payoutRatio || 0) - Number(a.payoutRatio || 0)) ||
        (Number(b.winRate || 0) - Number(a.winRate || 0))
      );
      const best = pool[0];
      return {
        found: true,
        candidate: best,
        payoutRatio: Number(best.payoutRatio || 1.9),
        returnPct: Number(best.returnPct || (Number(best.payoutRatio || 1.9) * 100)),
        highReturnPoolCount: pool.length,
        galeSuitability: Number(best.recoveryScore ?? best.score ?? 0),
        report: rep,
        reason: `[Aviso de filtro ignorado · ${this.config.riskProfile}] Robô de recuperação selecionado por melhor ranking disponível: ${best.strategyName} @ ${best.marketShort} (${Number(best.returnPct || 0).toFixed(0)}% · WR ${Number(best.winRate || 0).toFixed(1)}%).`
      };
    }

    async startSession(opts = {}) {
      if (this._startInFlight || [
        SESSION_STATES.ANALYSING,
        SESSION_STATES.OPERATING,
        SESSION_STATES.RECOVERING,
        SESSION_STATES.STOPPING,
        SESSION_STATES.EMERGENCY_STOPPING
      ].includes(this.state)) {
        return { ok: false, reason: 'Já existe uma sessão Kaizén em curso.' };
      }

      if (opts.config) this.updateConfig(opts.config);
      this.mode = this.config.mode === 'real' ? 'real' : 'virtual';

      const gateway = this.execution.getCentralGateway();
      if (this.mode === 'real') {
        if (gateway && typeof gateway.isApiAllowed === 'function' && !gateway.isApiAllowed()) {
          return { ok: false, reason: 'Utilizadores menores de 18 anos não podem ativar o MODO REAL no Kaizén.' };
        }
        if (!opts.realConfirmed) {
          return { ok: false, reason: 'Confirmação explícita obrigatória antes de iniciar em MODO REAL.' };
        }
        if (!gateway || !gateway.getAuthStatus()?.connected || !gateway.isSocketOpen()) {
          return { ok: false, reason: 'Conecte primeiro uma conta Deriv válida com WebSocket ativo para operar em MODO REAL.' };
        }
        const bal = Number(gateway.getBalance() || 0);
        if (bal < this.config.baseStake || this.config.budget > bal) {
          return { ok: false, reason: `Orçamento ($${this.config.budget.toFixed(2)}) excede o saldo Deriv atual ($${bal.toFixed(2)}).` };
        }
      }

      this._startInFlight = true;
      try {
        this.sessionId = `kzn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        this.startedAt = nowIso();
        this.endedAt = null;
        this.stopReason = '';
        this.realAuthorized = Boolean(this.mode === 'real' && opts.realConfirmed);
        this.allowStaleTickForTest = Boolean(opts.allowStaleTickForTest);

        this.state = SESSION_STATES.ANALYSING;
        this.riskGuardian.configure(this.config);
        this.riskGuardian.resetSessionCounters(this.sessionId);
        this.contractManager.reset();
        this.execution.pendingVirtual.clear();
        this.rotation.reset();
        this.memory.resetCurrent();
        this._lastEntryAtByCand.clear();
        this._signalWaiters.clear();
        this._pendingTickOutcomes = [];
        this._overrideStrategies = opts.overrideStrategies || null;
        this._galeSwitching = false;
        this._reEvalInFlight = false;
        this._stoppingSinceMs = 0;
        this.pendingFilterOverride = null;
        this.activeRiskWarning = null;
        this.ignoreWarningFilters = Boolean(opts.allowFilterOverride);
        this.galeState = {
          active: false,
          lockedCandidate: null,
          robotId: null,
          robotName: '',
          marketId: '',
          marketShort: '',
          payoutRatio: 0,
          returnPct: 0,
          winRate: 0,
          totalOps: 0,
          maxLossStreak: 0,
          recentLossStreak: 0,
          galeLevel: 0,
          initialDebt: 0,
          debt: 0,
          recoveredAmount: 0,
          step: 0,
          reason: '',
          chosenAt: null,
          level1ChosenAtMs: 0,
          gale1EntryExecuted: false,
          lockedPermanent: false,
          lastTimeoutReevalAtMs: 0
        };
        this.flowState.recentSms = [];
        this.flowState.tickOutcomes.clear();
        this.flowState.lastTick = null;
        this.setFlowStage('analyzing', `🔍 Analisando estratégias e ticks históricos das volatilidades Deriv...`, true);
        this.memory.logEvent('ANALYSIS', `Sessão ${this.sessionId} iniciada (${this.mode.toUpperCase()} · Perfil ${this.config.riskProfile} · Gale ${this.config.martingaleType} · Retorno mín. Rec. ${this.config.minRecoveryReturnPct || 130}%). A auditar estratégias e mercados reais...`);
        this._notify();

        // 1. Auditoria de estratégias (respeitando seleção Todas vs Específicas)
        const selCfg = { mode: this.config.strategySelectionMode || 'all', selectedIds: this.config.selectedStrategyIds || [] };
        this.discoveryResult = StrategyDiscovery.auditAll(this._overrideStrategies, selCfg);
        if (selCfg.mode === 'selected' && this.discoveryResult.simCapable.length === 0) {
          const noSelMsg = 'Nenhuma das estratégias selecionadas está apta para análise. Marque pelo menos 1 estratégia válida ou selecione "Todas".';
          this.state = SESSION_STATES.COMPLETED;
          this.endedAt = nowIso();
          this.stopReason = noSelMsg;
          this.setFlowStage('error', `🚫 ${noSelMsg}`, true);
          this.memory.logEvent('RISK_LIMIT', noSelMsg);
          this._notify();
          return { ok: false, blocked: true, reason: noSelMsg };
        }
        this.setFlowStage('analyzing', `🧠 Auditoria: ${this.discoveryResult.simCapable.length} estratégia(s) selecionada(s)/apta(s). Recolhendo históricos reais...`, true);
        this.memory.logEvent('DISCOVERY', `Auditorias concluídas (${selCfg.mode === 'selected' ? 'Seleção Manual' : 'Todas'}): ${this.discoveryResult.simCapable.length} analisável(is) (${this.discoveryResult.realCompatible.length} real-compatible), ${this.discoveryResult.rejectedOrIssues.length} incompatível/erro.`);

        // 2. Mercados + históricos reais
        this.markets = this.marketIntelligence.getMarkets();
        if (window.DerivTickOutcomeMatcher) {
          const scope = `kaizen_${this.sessionId}`;
          this.markets.forEach(m => window.DerivTickOutcomeMatcher.resetSession(scope, m.id));
        }
        const guard = {
          isCancelled: () => [SESSION_STATES.STOPPING, SESSION_STATES.EMERGENCY_STOPPING, SESSION_STATES.COMPLETED].includes(this.state),
          waitIfPaused: () => Promise.resolve(true)
        };
        const histories = await this.marketIntelligence.loadInitialHistories(this.markets, guard);
        if (histories instanceof Map && histories !== this.marketIntelligence.histories) {
          this.marketIntelligence.histories = histories;
        }
        if ([SESSION_STATES.STOPPING, SESSION_STATES.EMERGENCY_STOPPING, SESSION_STATES.COMPLETED].includes(this.state)) {
          return { ok: false, reason: 'Sessão interrompida durante recolha histórica.' };
        }

        // 3. Cérebro Estatístico (3 etapas + anti-overfitting) + pré-auditoria de Recuperação (Opção B)
        this.setFlowStage('analyzing', `📊 Validando 3 etapas estatísticas (50% Descoberta · 30% OOS · 20% Recente)...`, true);
        this.brainResult = await StatisticalBrain.evaluateAll({
          discoveredList: this.discoveryResult.all,
          histories,
          markets: this.markets,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          useMartingale: this.riskGuardian.allowMartingale,
          mgFactor: this.config.martingaleFactor
        });

        this.recoveryReport = StatisticalBrain.evaluateRecoveryCandidates({
          approvedList: this.brainResult.approved,
          evaluatedList: this.brainResult.evaluated,
          mode: this.mode,
          minRecoveryReturnPct: this.config.minRecoveryReturnPct,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          maxStake: this.config.maxStake,
          stopLoss: this.config.stopLoss,
          realizedProfit: this.riskGuardian.realizedProfit,
          recoveryDebt: this.riskGuardian.recoveryDebt,
          recoverySelectionMode: this.config.recoverySelectionMode || 'auto',
          recoverySelectedStrategyIds: this.config.recoverySelectedStrategyIds || []
        });

        let rot = this.rotation.evaluateRotation({
          approvedList: this.brainResult.approved,
          mode: this.mode,
          riskProfileKey: this.config.riskProfile,
          forceNow: true
        });

        const fallbackPool = this._getCompatibleEvaluatedPool();
        const strictBlocked = Boolean(this.brainResult.blocked || rot.noApprovedCandidate);
        const recoveryBlocked = Boolean(this.riskGuardian.allowMartingale && !this.recoveryReport?.bestCandidate);

        // PARTE 2.3 — Alertas/filtros estatísticos de perigo EXIBEM aviso visual claro e CONTINUAM automaticamente sem travar execução
        if ((strictBlocked || recoveryBlocked) && fallbackPool.length > 0) {
          const warnMsg = strictBlocked
            ? (rot.reason || this.brainResult.blockReason)
            : (this.recoveryReport?.evaluationSummary || 'Filtros estatísticos rigorosos sinalizaram risco elevado.');
          const sampleReasons = [];
          if (strictBlocked && (this.brainResult.rejected?.length || this.brainResult.observation?.length)) {
            const firstNonApp = this.brainResult.observation?.[0] || this.brainResult.rejected?.[0];
            if (firstNonApp?.reason) sampleReasons.push(firstNonApp.reason);
          }
          if (recoveryBlocked && this.recoveryReport?.evaluationSummary) {
            sampleReasons.push(this.recoveryReport.evaluationSummary);
          }
          this.activeRiskWarning = {
            level: 'warn',
            title: `⚠ Alerta Estatístico de Risco (${this.config.riskProfile})`,
            reason: warnMsg,
            detail: sampleReasons.filter(Boolean).slice(0, 2).join(' · '),
            topCandidate: fallbackPool[0],
            fallbackPoolCount: fallbackPool.length,
            at: nowIso()
          };
          this.ignoreWarningFilters = true;
          this.pendingFilterOverride = null;
          this.memory.logEvent('RISK_STATISTICAL_WARNING', `${warnMsg} — Operação continuada automaticamente com o melhor candidato compatível.`, {
            profile: this.config.riskProfile,
            topStrategy: fallbackPool[0]?.strategyName,
            topMarket: fallbackPool[0]?.marketShort
          });
          if (strictBlocked) {
            rot = this.rotation.evaluateRotation({
              approvedList: fallbackPool,
              mode: this.mode,
              riskProfileKey: this.config.riskProfile,
              forceNow: true
            });
          }
        } else {
          this.activeRiskWarning = null;
        }

        if (rot.noApprovedCandidate || !rot.activeCandidate) {
          const blockMsg = rot.reason || this.brainResult.blockReason || 'Nenhuma estratégia tecnicamente compatível disponível.';
          this.state = SESSION_STATES.COMPLETED;
          this.endedAt = nowIso();
          this.stopReason = blockMsg;
          this.setFlowStage('error', `🚫 Bloqueado por incompatibilidade técnica: ${blockMsg}`, true);
          this.memory.logEvent('RISK_LIMIT', blockMsg);
          await this.persistFinalSession();
          this._notify();
          return { ok: false, blocked: true, reason: blockMsg };
        }

        const initCand = rot.activeCandidate;
        this.memory.logEvent(this.activeRiskWarning ? 'FILTER_WARNING_AUTO_CONTINUE' : 'DECISION', rot.reason, {
          strategyId: initCand.strategyId,
          strategyName: initCand.strategyName,
          marketId: initCand.marketId,
          marketShort: initCand.marketShort,
          windowId: initCand.bestWindowId,
          score: initCand.score
        });

        // 4. Iniciar stream ao vivo multiplexado e ciclo operacional
        this.state = SESSION_STATES.OPERATING;
        this._lastActiveSignalAtMs = Date.now();
        this.setFlowStage(
          'condition',
          `${this.activeRiskWarning ? '⚠ [Alerta Estatístico ativo] ' : ''}🎯 Robô ativo: ${initCand.strategyName} em ${initCand.marketShort} (${initCand.bestWindowId}) · Monitorando ticks ao vivo...`,
          true
        );
        if (!opts.skipLiveStream) {
          this.marketIntelligence.startLiveStream(this.markets);
        }

        if (this._tickUnsub) this._tickUnsub();
        this._tickUnsub = this.marketIntelligence.onTick((tick, hist) => this._onIncomingTick(tick, hist));

        if (this._reEvalTimer) clearInterval(this._reEvalTimer);
        this._reEvalTimer = setInterval(() => this._periodicReevaluate(false), 35000);

        if (this._watchTimer) clearInterval(this._watchTimer);
        this._watchTimer = setInterval(() => this._checkTimeOrSettlementWatch(), 2000);

        this._saveCheckpoint();
        this._notify();
        return {
          ok: true,
          sessionId: this.sessionId,
          activeCandidate: initCand,
          riskWarning: this.activeRiskWarning || null
        };
      } catch (err) {
        const msg = err?.message || 'Erro inesperado durante inicialização do Kaizén.';
        this._stopLoopsOnly();
        if (this._watchTimer) { clearInterval(this._watchTimer); this._watchTimer = null; }
        this.state = SESSION_STATES.ERROR;
        this.endedAt = nowIso();
        this.realAuthorized = false;
        this.stopReason = msg;
        this.memory.logEvent('ERROR', `Falha em startSession: ${msg}`);
        this.setFlowStage('error', `❌ Erro ao iniciar Kaizén: ${msg}`, true);
        this._notify();
        return { ok: false, error: true, reason: msg };
      } finally {
        this._startInFlight = false;
      }
    }

    async approveFilterOverrideAndContinue() {
      if (this.state === SESSION_STATES.OPERATING || this.state === SESSION_STATES.RECOVERING) {
        return { ok: true, alreadyOperating: true, activeCandidate: this.rotation.activeCandidate };
      }
      if (this.state !== SESSION_STATES.AWAITING_FILTER_OVERRIDE || !this.pendingFilterOverride) {
        return { ok: false, reason: 'Não existe nenhuma inconformidade pendente para continuar.' };
      }
      const pending = this.pendingFilterOverride;
      if (this.mode === 'real') {
        const gateway = this.execution.getCentralGateway();
        if (!gateway || !gateway.getAuthStatus()?.connected || !gateway.isSocketOpen()) {
          return { ok: false, reason: 'Conta Deriv ou WebSocket desconectado antes de continuar em MODO REAL.' };
        }
        const bal = Number(gateway.getBalance() || 0);
        if (bal < this.config.baseStake) {
          return { ok: false, reason: `Saldo Deriv ($${bal.toFixed(2)}) insuficiente para stake base $${this.config.baseStake.toFixed(2)}.` };
        }
        this.realAuthorized = Boolean(pending.realConfirmed);
      }

      const pool = (this.brainResult?.approved?.length ? this.brainResult.approved : this._getCompatibleEvaluatedPool());
      const rot = this.rotation.evaluateRotation({
        approvedList: pool,
        mode: this.mode,
        riskProfileKey: this.config.riskProfile,
        forceNow: true
      });
      if (rot.noApprovedCandidate || !rot.activeCandidate) {
        this.pendingFilterOverride = null;
        this.state = SESSION_STATES.COMPLETED;
        this.endedAt = nowIso();
        this.stopReason = 'Nenhuma estratégia compatível disponível após análise.';
        await this.persistFinalSession();
        this._notify();
        return { ok: false, reason: this.stopReason };
      }

      this.ignoreWarningFilters = true;
      this.pendingFilterOverride = null;
      this.stopReason = '';
      const initCand = rot.activeCandidate;

      this.memory.logEvent('FILTER_OVERRIDE_APPROVED', `Utilizador clicou CONTINUAR ignorando filtro de aviso (${pending.profile}): ativo ${initCand.strategyName} em ${initCand.marketShort}.`, {
        strategyId: initCand.strategyId,
        strategyName: initCand.strategyName,
        marketId: initCand.marketId,
        marketShort: initCand.marketShort,
        windowId: initCand.bestWindowId,
        score: initCand.score
      });

      this.state = SESSION_STATES.OPERATING;
      this._lastActiveSignalAtMs = Date.now();
      this.setFlowStage('condition', `🎯 Continuando (aviso ignorado): ${initCand.strategyName} em ${initCand.marketShort} (${initCand.bestWindowId}) · Monitorando ticks ao vivo...`, true);

      if (!pending.skipLiveStream) {
        this.marketIntelligence.startLiveStream(this.markets);
      }
      if (this._tickUnsub) this._tickUnsub();
      this._tickUnsub = this.marketIntelligence.onTick((tick, hist) => this._onIncomingTick(tick, hist));
      if (this._reEvalTimer) clearInterval(this._reEvalTimer);
      this._reEvalTimer = setInterval(() => this._periodicReevaluate(false), 35000);
      if (this._watchTimer) clearInterval(this._watchTimer);
      this._watchTimer = setInterval(() => this._checkTimeOrSettlementWatch(), 2000);

      this._saveCheckpoint();
      this._notify();
      return { ok: true, overridden: true, sessionId: this.sessionId, activeCandidate: initCand };
    }

    async rejectFilterOverride() {
      if (this.state !== SESSION_STATES.AWAITING_FILTER_OVERRIDE) {
        return { ok: false, reason: 'Nenhuma inconformidade pendente para recusar.' };
      }
      const pending = this.pendingFilterOverride;
      const reason = pending?.blockMsg || 'Operação recusada pelo utilizador após aviso de inconformidade nos filtros.';
      this.pendingFilterOverride = null;
      this.ignoreWarningFilters = false;
      this.realAuthorized = false;
      this.state = SESSION_STATES.COMPLETED;
      this.endedAt = nowIso();
      this.stopReason = reason;
      this.setFlowStage('error', `🚫 Recusado pelo utilizador: ${reason}`, true);
      this.memory.logEvent('FILTER_OVERRIDE_REJECTED', reason);
      await this.persistFinalSession();
      this._notify();
      return { ok: true, rejected: true, reason };
    }

    _isRecoveryCandidateHealthy(cand) {
      if (!cand || !cand.strategyId || !cand.marketId) {
        return { ok: false, reason: 'Candidato de recuperação ausente.' };
      }
      if (this.mode === 'real' && cand.compatibility !== 'real_compatible') {
        return { ok: false, reason: `Estratégia ${cand.strategyName} incompatível com Modo Real.` };
      }
      if (!this._overrideStrategies && Array.isArray(window.state?.strategies)) {
        const liveStrat = window.state.strategies.find(s => String(s?.id) === String(cand.strategyId));
        if (!liveStrat || liveStrat.deleted) {
          return { ok: false, reason: `Estratégia "${cand.strategyName}" removida ou na lixeira.` };
        }
        if (typeof window.isStrategyLockedForUser === 'function' && window.isStrategyLockedForUser(liveStrat)) {
          return { ok: false, reason: `Estratégia "${cand.strategyName}" bloqueada para o utilizador.` };
        }
      }
      return { ok: true };
    }

    async _onIncomingTick(tick, hist) {
      // Liquidar contratos virtuais e aplicar marcação exata pendente antes de qualquer entrada
      this.execution.onVirtualTick(tick, hist?.pipSize || 2);

      if (window.DerivTickOutcomeMatcher && this._pendingTickOutcomes.length && tick?.symbol) {
        const scope = `kaizen_${this.sessionId || 'default'}`;
        const matchedPend = window.DerivTickOutcomeMatcher.applyPendingToTick({
          scope,
          sessionId: window.DerivTickOutcomeMatcher.getSessionId(scope, tick.symbol),
          marketId: tick.symbol,
          tick,
          pendingQueue: this._pendingTickOutcomes
        });
        if (matchedPend) {
          let list = this.flowState.tickOutcomes.get(tick.symbol);
          if (!list) {
            list = [];
            this.flowState.tickOutcomes.set(tick.symbol, list);
          }
          list.push({
            epoch: Number(tick.epoch || 0),
            tickId: tick.tickId || '',
            win: Boolean(matchedPend.win),
            contractId: matchedPend.contractId || ''
          });
          if (list.length > 40) list.shift();
        }
      }

      if (![SESSION_STATES.OPERATING, SESSION_STATES.RECOVERING].includes(this.state) || this._galeSwitching) return;

      const tickDedupKey = tick?.tickId || (tick?.symbol ? `${tick.symbol}_${tick.epoch}_${tick.price}` : null);
      this._lastEvaluatedTickKeys = this._lastEvaluatedTickKeys || new Map();
      this._inFlightTickSymbols = this._inFlightTickSymbols || new Set();
      if (tick?.symbol && tickDedupKey) {
        if (this._lastEvaluatedTickKeys.get(tick.symbol) === tickDedupKey) return;
        if (this._inFlightTickSymbols.has(tick.symbol)) return;
        this._lastEvaluatedTickKeys.set(tick.symbol, tickDedupKey);
        this._inFlightTickSymbols.add(tick.symbol);
      }

      try {
        const isRecoveryRun = this.state === SESSION_STATES.RECOVERING || Boolean(this.galeState?.active);
        let cand = isRecoveryRun
          ? (this.galeState.lockedCandidate || this.rotation.activeCandidate)
          : this.rotation.activeCandidate;

        if (!cand) return;
        if (isRecoveryRun && this.rotation.activeCandidate !== cand) {
          this.rotation.activeCandidate = cand;
        }

        const hard = this.riskGuardian.checkHardLimits(this.contractManager.getOpenCount(), this.contractManager.getCurrentExposure());
        if (hard.breached) {
          await this.stopSession(hard.reason, hard.code);
          return;
        }

        let preEvaluatedSignal = null;

        if (isRecoveryRun) {
          const health = this._isRecoveryCandidateHealthy(cand);
          if (!health.ok) {
            this.memory.logEvent('RECOVERY_HEALTH', `Robô de Gale bloqueado (${health.reason}). Avaliando substituto seguro...`);
            await this._handleRecoveryCandidateBroken(health.reason);
            return;
          }
          // OPÇÃO B: Durante recuperação, nunca rotacionar oportunisticamente para outro robô!
          if (tick.symbol !== cand.marketId) return;
        } else if (tick.symbol !== cand.marketId) {
          // Modo normal: se candidato principal estiver há >=8s sem sinal e sem contrato aberto, checar alternativa elegível
          const idleWaitMs = Date.now() - (this._lastActiveSignalAtMs || 0);
          if (idleWaitMs < 8000 || hard.busy) return;
          const basePool = (this.brainResult?.approved?.length || !this.ignoreWarningFilters)
            ? (this.brainResult?.approved || [])
            : this._getCompatibleEvaluatedPool();
          const pool = basePool.filter(c =>
            c.marketId === tick.symbol &&
            (this.mode === 'real' ? c.compatibility === 'real_compatible' : true)
          );
          if (!pool.length) return;
          const liveBal = this.mode === 'real'
            ? Number(this.execution.getCentralGateway()?.getBalance?.() || this.riskGuardian.budget)
            : +(this.riskGuardian.budget + this.riskGuardian.realizedProfit).toFixed(2);
          let opportunisticCand = null;
          let opportunisticSignal = null;
          for (const alt of pool) {
            const altKey = `${alt.strategyId}::${alt.marketId}`;
            const cd = Math.max(0, Number(alt.strategy?.cooldown || 0));
            const lastMs = this._lastEntryAtByCand.get(altKey) || 0;
            if (cd > 0 && lastMs > 0 && (Date.now() - lastMs) / 1000 < cd) continue;
            const altSig = DecisionEngine.evaluateTickSignal(alt, hist.ticks, hist.pipSize, {
              balance: Math.max(1, liveBal),
              isSimulated: this.mode !== 'real'
            });
            if (altSig) {
              opportunisticCand = alt;
              opportunisticSignal = altSig;
              break;
            }
          }
          if (!opportunisticCand || !opportunisticSignal) return;

          const prev = cand;
          this.rotation.activeCandidate = opportunisticCand;
          this.rotation.rotationEpoch++;
          this.rotation.switchCount++;
          this.rotation.lastSwitchAtMs = Date.now();
          const rotReason = `Oportunidade ao vivo: ${prev.strategyName} (${prev.marketShort}) sem sinal há ${Math.round(idleWaitMs / 1000)}s → ativo ${opportunisticCand.strategyName} (${opportunisticCand.marketShort}).`;
          this.rotation.history.push({ at: nowIso(), from: prev.strategyName, to: opportunisticCand.strategyName, market: opportunisticCand.marketShort, reason: rotReason });
          this.memory.logEvent('ROTATION', rotReason, {
            strategyId: opportunisticCand.strategyId,
            strategyName: opportunisticCand.strategyName,
            marketId: opportunisticCand.marketId,
            marketShort: opportunisticCand.marketShort
          });
          cand = opportunisticCand;
          this._signalWaiters.clear();
          preEvaluatedSignal = opportunisticSignal;
        }

        const latestDigit = tick.digit !== undefined ? tick.digit : getLastDigitLocal(tick.price, hist?.pipSize || 2);
        this.flowState.lastTick = {
          marketId: tick.symbol,
          marketShort: cand.marketShort,
          price: tick.price,
          digit: latestDigit,
          epoch: tick.epoch,
          pipSize: hist?.pipSize || 2
        };

        if (hard.busy) {
          this.setFlowStage('entry', `⏳ Contrato aberto em ${cand.marketShort} (${cand.strategyName}) · Tick ${latestDigit} · A aguardar desfecho...`, false);
          return;
        }

        // Verificar cooldown da estratégia ativa
        const candKey = `${cand.strategyId}::${cand.marketId}`;
        const cooldownSec = Math.max(0, Number(cand.strategy?.cooldown || 0));
        const lastEntryMs = this._lastEntryAtByCand.get(candKey) || 0;
        const elapsedSec = (Date.now() - lastEntryMs) / 1000;
        if (cooldownSec > 0 && lastEntryMs > 0 && elapsedSec < cooldownSec) {
          const rem = Math.ceil(cooldownSec - elapsedSec);
          this.setFlowStage('cooldown', `⏳ Cooldown ${rem}s em ${cand.strategyName} (${cand.marketShort}) · Tick ${latestDigit}`, false);
          return;
        }

        // Verificar waitTicks pendente
        let signal = null;
        const waiter = this._signalWaiters.get(candKey);
        if (!preEvaluatedSignal && waiter) {
          if (tick.epoch !== waiter.triggerEpoch) {
            waiter.waited++;
            if (waiter.waited >= waiter.waitTicks) {
              this._signalWaiters.delete(candKey);
              signal = waiter.signal;
            } else {
              this.setFlowStage('signal', `🟦 Sinal armado em ${cand.marketShort} (${waiter.waited}/${waiter.waitTicks} ticks)...`, false);
              return;
            }
          } else {
            return;
          }
        } else {
          const liveBal = this.mode === 'real'
            ? Number(this.execution.getCentralGateway()?.getBalance?.() || this.riskGuardian.budget)
            : +(this.riskGuardian.budget + this.riskGuardian.realizedProfit).toFixed(2);

          const rawSignal = preEvaluatedSignal || DecisionEngine.evaluateTickSignal(cand, hist.ticks, hist.pipSize, {
            balance: Math.max(1, liveBal),
            isSimulated: this.mode !== 'real'
          });

          if (!rawSignal) {
            const galePrefix = isRecoveryRun ? `🛡 RECUPERAÇÃO G${this.galeState.galeLevel || this.riskGuardian.galeStep} (-$${this.riskGuardian.recoveryDebt.toFixed(2)}) · ` : '';
            this.setFlowStage('condition', `${galePrefix}🔍 ${cand.strategyName} @ ${cand.marketShort} · Preço ${tick.price} (Dígito ${latestDigit}) · A aguardar padrão`, false);
            return;
          }

          const waitTicks = preEvaluatedSignal ? 0 : Math.max(0, Number(cand.strategy?.logic?.waitTicks ?? cand.strategy?.entry?.waitTicks ?? cand.strategy?.waitTicks ?? 0));
          if (waitTicks > 0) {
            this._signalWaiters.set(candKey, { triggerEpoch: tick.epoch, waitTicks, waited: 0, signal: rawSignal });
            this._lastActiveSignalAtMs = Date.now();
            this.setFlowStage('signal', `🟦 ${rawSignal.triggerReason} · Aguardando ${waitTicks} tick(s)...`, true);
            return;
          }
          signal = rawSignal;
        }

        this._lastActiveSignalAtMs = Date.now();
        this.setFlowStage('signal', `🟦 ${signal.triggerReason}`, true);

        const stakeInfo = this.riskGuardian.computeStakeForEntry(cand, this.contractManager.getCurrentExposure());
        if (!stakeInfo.allowed) {
          this.setFlowStage('error', `⚠ Entrada aguardando condição segura: ${stakeInfo.reason}`, true);
          this.memory.logEvent('RISK_LIMIT', stakeInfo.reason);
          this._notify();
          return;
        }
        if (stakeInfo.mg?.warning) {
          this.memory.logEvent('RISK_STATISTICAL_WARNING', stakeInfo.mg.warning);
        }

        const galeTag = isRecoveryRun ? `🛡 [GALE ${this.galeState.galeLevel || this.riskGuardian.galeStep}] ` : '';
        this.setFlowStage('entry', `${galeTag}🟢 A executar ${signal.contract.type}${signal.contract.barrier !== undefined ? ' ' + signal.contract.barrier : ''} ($${stakeInfo.stake.toFixed(2)}) em ${cand.marketShort}...`, true);
        this._lastEntryAtByCand.set(candKey, Date.now());

        const execRes = await this.execution.executeEntry({
          session: this,
          candidate: cand,
          contract: signal.contract,
          stake: stakeInfo.stake,
          entryTick: tick,
          rotationEpoch: this.rotation.rotationEpoch
        });

        if (execRes?.executed && isRecoveryRun && this.galeState?.active) {
          this.galeState.gale1EntryExecuted = true;
          if ((this.galeState.galeLevel || 1) >= 2) {
            this.galeState.lockedPermanent = true;
          }
        } else if (!execRes?.executed) {
          this.setFlowStage('error', `⚠ Entrada não executada: ${execRes?.reason || 'recusada'}`, true);
        }

        this._saveCheckpoint();
        this._notify();
      } catch (err) {
        this.memory.logEvent('ERROR', `Erro no ciclo de tick (${tick?.symbol || '—'}): ${err?.message || err}`);
        this.setFlowStage('error', `⚠ Erro no tick: ${err?.message || err}`, true);
        this._notify();
      } finally {
        if (tick?.symbol) {
          this._inFlightTickSymbols.delete(tick.symbol);
        }
      }
    }

    async _activateGaleRecoveryRobot(settled) {
      if (![SESSION_STATES.OPERATING, SESSION_STATES.RECOVERING].includes(this.state) || this._galeSwitching) return;
      this._galeSwitching = true;
      try {
        const rg = this.riskGuardian;
        this.state = SESSION_STATES.RECOVERING;
        this.setFlowStage(
          'analyzing',
          `🛡 LOSS (${settled.strategyName}) · Avaliando robôs com retorno ≥ ${Number(this.config.minRecoveryReturnPct || 130).toFixed(0)}% para recuperação (Dívida $${rg.recoveryDebt.toFixed(2)})...`,
          true
        );

        const selCfg = { mode: this.config.strategySelectionMode || 'all', selectedIds: this.config.selectedStrategyIds || [] };
        this.discoveryResult = StrategyDiscovery.auditAll(this._overrideStrategies, selCfg);
        const mkts = (Array.isArray(this.markets) && this.markets.length) ? this.markets : this.marketIntelligence.getMarkets();
        this.markets = mkts;
        this.brainResult = await StatisticalBrain.evaluateAll({
          discoveredList: this.discoveryResult.all,
          histories: this.marketIntelligence.histories,
          markets: mkts,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          useMartingale: rg.allowMartingale,
          mgFactor: this.config.martingaleFactor
        });

        let galePick = StatisticalBrain.selectBestGaleRobot({
          approvedList: this.brainResult.approved,
          evaluatedList: this.brainResult.evaluated,
          mode: this.mode,
          minRecoveryReturnPct: this.config.minRecoveryReturnPct,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          maxStake: this.config.maxStake,
          stopLoss: this.config.stopLoss,
          realizedProfit: rg.realizedProfit,
          recoveryDebt: rg.recoveryDebt,
          recoverySelectionMode: this.config.recoverySelectionMode || 'auto',
          recoverySelectedStrategyIds: this.config.recoverySelectedStrategyIds || []
        });
        this.recoveryReport = galePick.report || this.recoveryReport;

        const fallbackPick = (!galePick.found || !galePick.candidate) ? this._pickFallbackRecoveryCandidate(this.recoveryReport) : null;
        if ((!galePick.found || !galePick.candidate) && fallbackPick?.found && fallbackPick.candidate) {
          this.activeRiskWarning = {
            level: 'warn',
            title: '⚠ Alerta Estatístico na Recuperação',
            reason: galePick.reason || 'Critérios rigorosos de recuperação não foram totalmente satisfeitos.',
            detail: `Continuando automaticamente com ${fallbackPick.candidate.strategyName} (${fallbackPick.candidate.marketShort}).`,
            at: nowIso()
          };
          this.memory.logEvent('RISK_STATISTICAL_WARNING', `${this.activeRiskWarning.reason} — ${this.activeRiskWarning.detail}`);
          galePick = fallbackPick;
        }

        const prev = this.rotation.activeCandidate;
        let galeCand = galePick?.candidate || null;
        let galeReason = galePick?.reason || '';
        let galePayoutRatio = galePick?.payoutRatio;
        let galeReturnPct = galePick?.returnPct;

        if (!galePick.found || !galeCand) {
          const fb = this._pickFallbackRecoveryCandidate(this.recoveryReport);
          if (fb?.candidate) {
            galeCand = fb.candidate;
            galeReason = fb.reason;
            galePayoutRatio = fb.payoutRatio;
            galeReturnPct = fb.returnPct;
          } else if (prev) {
            galeCand = prev;
            galePayoutRatio = Number(prev.payoutRatio || 1.95);
            galeReturnPct = +((galePayoutRatio - 1) * 100).toFixed(1);
            galeReason = 'Operando continuamente no robô ativo (sem paragem por exposição).';
          }
        }

        if (!galeCand) {
          this.state = SESSION_STATES.OPERATING;
          this.activeRiskWarning = {
            level: 'warn',
            title: '⚠ Recuperação Contínua',
            reason: galePick?.reason || 'Sem candidato alternativo imediato.',
            detail: 'Continuando sessão normalmente — só encerra por Stop Win ou Stop Loss.',
            at: nowIso()
          };
          this.memory.logEvent('RISK_STATISTICAL_WARNING', `${this.activeRiskWarning.reason}`);
          this._notify();
          return;
        }

        galePick = {
          found: true,
          candidate: galeCand,
          payoutRatio: Number(galePayoutRatio || galeCand.payoutRatio || 1.95),
          returnPct: Number(galeReturnPct ?? ((Number(galeCand.payoutRatio || 1.95) - 1) * 100)),
          reason: galeReason || galePick.reason
        };
        this.rotation.activeCandidate = galeCand;
        this.rotation.rotationEpoch++;
        if (!prev || prev.strategyId !== galeCand.strategyId || prev.marketId !== galeCand.marketId) {
          this.rotation.switchCount++;
          this.rotation.lastSwitchAtMs = Date.now();
          this.rotation.history.push({
            at: nowIso(),
            from: prev?.strategyName || '—',
            to: `${galeCand.strategyName} [RECUPERAÇÃO GALE 1]`,
            market: galeCand.marketShort,
            reason: galePick.reason
          });
        }
        this._signalWaiters.clear();
        this._lastActiveSignalAtMs = Date.now();
        const nowMs = Date.now();

        this.galeState = {
          active: true,
          lockedCandidate: galeCand,
          robotId: galeCand.strategyId,
          robotName: galeCand.strategyName,
          marketId: galeCand.marketId,
          marketShort: galeCand.marketShort,
          payoutRatio: galePick.payoutRatio,
          returnPct: galePick.returnPct,
          winRate: galeCand.winRate,
          totalOps: galeCand.totalOps,
          maxLossStreak: galeCand.maxLossStreak,
          recentLossStreak: galeCand.recentLossStreak,
          galeLevel: Math.max(1, rg.galeStep || 1),
          initialDebt: rg.recoveryDebt,
          debt: rg.recoveryDebt,
          recoveredAmount: 0,
          step: rg.galeStep,
          reason: galePick.reason,
          chosenAt: nowIso(),
          level1ChosenAtMs: nowMs,
          gale1EntryExecuted: false,
          lockedPermanent: (rg.galeStep || 1) >= 2,
          lastTimeoutReevalAtMs: 0
        };

        this.marketIntelligence.ensureStreamHealthy(galeCand.marketId, 15000);

        this.memory.logEvent('GALE_SELECT', galePick.reason, {
          strategyId: galeCand.strategyId,
          strategyName: galeCand.strategyName,
          marketId: galeCand.marketId,
          marketShort: galeCand.marketShort,
          payoutRatio: galePick.payoutRatio,
          returnPct: galePick.returnPct,
          recoveryDebt: rg.recoveryDebt
        });
        this.setFlowStage(
          'condition',
          `🛡 GALE 1 · Robô selecionado: ${galeCand.strategyName} (${galeCand.marketShort}) · Retorno ${galePick.returnPct.toFixed(0)}% · Dívida $${rg.recoveryDebt.toFixed(2)}`,
          true
        );
        this._notify();
      } finally {
        this._galeSwitching = false;
      }
    }

    async _reevaluateGale1AfterTimeout() {
      if (
        this._galeSwitching ||
        this.state !== SESSION_STATES.RECOVERING ||
        !this.galeState?.active ||
        this.galeState.galeLevel !== 1 ||
        this.galeState.gale1EntryExecuted ||
        this.galeState.lockedPermanent ||
        this.contractManager.getOpenCount() > 0
      ) {
        return { switched: false, reason: 'not_eligible_for_gale1_timeout_reeval' };
      }
      this._galeSwitching = true;
      try {
        const rg = this.riskGuardian;
        const prevDebt = rg.recoveryDebt;
        const prevInitialDebt = this.galeState.initialDebt;
        const prevRecovered = this.galeState.recoveredAmount;
        const prevLevel = this.galeState.galeLevel;
        const prevStep = rg.galeStep;
        const curCand = this.galeState.lockedCandidate;

        this.setFlowStage(
          'analyzing',
          `⏳ Gale 1 sem sinal há 2 min (${this.galeState.robotName} @ ${this.galeState.marketShort}) · Reavaliando robôs/volatilidades...`,
          true
        );

        const selCfg = { mode: this.config.strategySelectionMode || 'all', selectedIds: this.config.selectedStrategyIds || [] };
        this.discoveryResult = StrategyDiscovery.auditAll(this._overrideStrategies, selCfg);
        const mkts = (Array.isArray(this.markets) && this.markets.length) ? this.markets : this.marketIntelligence.getMarkets();
        this.markets = mkts;
        this.brainResult = await StatisticalBrain.evaluateAll({
          discoveredList: this.discoveryResult.all,
          histories: this.marketIntelligence.histories,
          markets: mkts,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          useMartingale: rg.allowMartingale,
          mgFactor: this.config.martingaleFactor
        });

        let galePick = StatisticalBrain.selectBestGaleRobot({
          approvedList: this.brainResult.approved,
          evaluatedList: this.brainResult.evaluated,
          mode: this.mode,
          minRecoveryReturnPct: this.config.minRecoveryReturnPct,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          maxStake: this.config.maxStake,
          stopLoss: this.config.stopLoss,
          realizedProfit: rg.realizedProfit,
          recoveryDebt: prevDebt,
          recoverySelectionMode: this.config.recoverySelectionMode || 'auto',
          recoverySelectedStrategyIds: this.config.recoverySelectedStrategyIds || []
        });
        this.recoveryReport = galePick.report || this.recoveryReport;

        if (!galePick.found || !galePick.candidate) {
          galePick = this._pickFallbackRecoveryCandidate(this.recoveryReport);
        }

        if (!galePick.found || !galePick.candidate) {
          if (curCand) {
            this.galeState.level1ChosenAtMs = Date.now();
            this.galeState.lastTimeoutReevalAtMs = Date.now();
            this.memory.logEvent('GALE1_TIMEOUT_REEVAL', `Mantido ${curCand.strategyName} (${curCand.marketShort}) — operação contínua até Stop Win/Loss.`);
            this._notify();
            return { switched: false, kept: true, candidate: curCand, debtPreserved: prevDebt };
          }
          return { switched: false, kept: true, debtPreserved: prevDebt };
        }

        const currentInEligible = (galePick.report?.eligible || []).find(
          c => c.strategyId === curCand?.strategyId && c.marketId === curCand?.marketId
        );
        const currentScore = currentInEligible ? Number(currentInEligible.recoveryScore || 0) : -Infinity;
        const bestCand = galePick.candidate;
        const bestScore = Number(bestCand.recoveryScore || 0);
        const curStale = curCand?.marketId ? (this.marketIntelligence.getTickAgeMs(curCand.marketId) > 25000) : true;
        const sameCand = curCand && bestCand.strategyId === curCand.strategyId && bestCand.marketId === curCand.marketId;

        const shouldSwitch = !sameCand && (!currentInEligible || curStale || bestScore >= currentScore + 6);
        const nowMs = Date.now();

        if (shouldSwitch) {
          this.rotation.activeCandidate = bestCand;
          this.rotation.rotationEpoch++;
          this.rotation.switchCount++;
          this.rotation.lastSwitchAtMs = nowMs;
          const swReason = `Reavaliação 2 min Gale 1: ${curCand?.strategyName || '—'} (${curCand?.marketShort || '—'}) → ${bestCand.strategyName} (${bestCand.marketShort}) · Dívida preservada $${prevDebt.toFixed(2)}.`;
          this.rotation.history.push({
            at: nowIso(),
            from: `${curCand?.strategyName || '—'} (${curCand?.marketShort || '—'})`,
            to: `${bestCand.strategyName} [GALE 1 REAVAL]`,
            market: bestCand.marketShort,
            reason: swReason
          });
          this._signalWaiters.clear();
          this.galeState = {
            active: true,
            lockedCandidate: bestCand,
            robotId: bestCand.strategyId,
            robotName: bestCand.strategyName,
            marketId: bestCand.marketId,
            marketShort: bestCand.marketShort,
            payoutRatio: galePick.payoutRatio,
            returnPct: galePick.returnPct,
            winRate: bestCand.winRate,
            totalOps: bestCand.totalOps,
            maxLossStreak: bestCand.maxLossStreak,
            recentLossStreak: bestCand.recentLossStreak,
            galeLevel: prevLevel,
            initialDebt: prevInitialDebt,
            debt: prevDebt,
            recoveredAmount: prevRecovered,
            step: prevStep,
            reason: swReason,
            chosenAt: nowIso(),
            level1ChosenAtMs: nowMs,
            gale1EntryExecuted: false,
            lockedPermanent: false,
            lastTimeoutReevalAtMs: nowMs
          };
          this.marketIntelligence.ensureStreamHealthy(bestCand.marketId, 15000);
          this.memory.logEvent('GALE1_TIMEOUT_REEVAL', swReason, { recoveryDebt: prevDebt, galeLevel: prevLevel });
          this.setFlowStage('condition', `🔄 ${swReason}`, true);
          this._notify();
          return { switched: true, candidate: bestCand, debtPreserved: prevDebt };
        }

        // Mantém atual com justificativa estatística clara e reinicia relógio de 2 min
        if (currentInEligible) {
          this.galeState.lockedCandidate = currentInEligible;
          this.rotation.activeCandidate = currentInEligible;
        }
        this.galeState.level1ChosenAtMs = nowMs;
        this.galeState.lastTimeoutReevalAtMs = nowMs;
        const keepMsg = `Reavaliação 2 min Gale 1: mantido ${this.galeState.robotName} (${this.galeState.marketShort}) · melhor score estatístico atual.`;
        this.memory.logEvent('GALE1_TIMEOUT_REEVAL', keepMsg, { recoveryDebt: prevDebt, galeLevel: prevLevel });
        this.setFlowStage('condition', `🛡 ${keepMsg}`, true);
        this._notify();
        return { switched: false, kept: true, candidate: this.galeState.lockedCandidate, debtPreserved: prevDebt };
      } finally {
        this._galeSwitching = false;
      }
    }

    async _handleRecoveryCandidateBroken(brokenReason) {
      if (this._galeSwitching) return;
      // Continua a operar mesmo em Gale 2+: só para se houver Stop Win / Stop Loss / erro real de conexão
      if (this.galeState?.lockedPermanent || (this.galeState?.galeLevel || 0) >= 2) {
        const msg = `Aviso de mercado (Gale ${this.galeState?.galeLevel || 2}+): ${brokenReason} — mantendo operação até Stop Win/Loss.`;
        this.memory.logEvent('RISK_STATISTICAL_WARNING', msg);
        if (this.galeState?.lockedCandidate?.marketId) {
          this.marketIntelligence.ensureStreamHealthy(this.galeState.lockedCandidate.marketId, 15000);
        }
        this._notify();
        return;
      }
      this._galeSwitching = true;
      try {
        const rg = this.riskGuardian;
        const hard = rg.checkHardLimits(this.contractManager.getOpenCount(), this.contractManager.getCurrentExposure());
        if (hard.breached) {
          await this.stopSession(hard.reason, hard.code);
          return;
        }
        let replacement = StatisticalBrain.selectBestGaleRobot({
          approvedList: this.brainResult.approved,
          evaluatedList: this.brainResult.evaluated,
          mode: this.mode,
          minRecoveryReturnPct: this.config.minRecoveryReturnPct,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          maxStake: this.config.maxStake,
          stopLoss: this.config.stopLoss,
          realizedProfit: rg.realizedProfit,
          recoveryDebt: rg.recoveryDebt,
          recoverySelectionMode: this.config.recoverySelectionMode || 'auto',
          recoverySelectedStrategyIds: this.config.recoverySelectedStrategyIds || []
        });
        this.recoveryReport = replacement.report || this.recoveryReport;
        if (!replacement.found || !replacement.candidate) {
          replacement = this._pickFallbackRecoveryCandidate(this.recoveryReport);
        }
        if (!replacement.found || !replacement.candidate || replacement.candidate.strategyId === this.galeState.robotId) {
          this.memory.logEvent('RISK_STATISTICAL_WARNING', `Mantendo robô atual em operação contínua (${brokenReason}).`);
          if (this.galeState?.lockedCandidate?.marketId) {
            this.marketIntelligence.ensureStreamHealthy(this.galeState.lockedCandidate.marketId, 15000);
          }
          this._notify();
          return;
        }
        const cand = replacement.candidate;
        this.rotation.activeCandidate = cand;
        this.rotation.rotationEpoch++;
        this.rotation.switchCount++;
        this.galeState.lockedCandidate = cand;
        this.galeState.robotId = cand.strategyId;
        this.galeState.robotName = cand.strategyName;
        this.galeState.marketId = cand.marketId;
        this.galeState.marketShort = cand.marketShort;
        this.galeState.payoutRatio = replacement.payoutRatio;
        this.galeState.returnPct = replacement.returnPct;
        this.galeState.winRate = cand.winRate;
        this.galeState.totalOps = cand.totalOps;
        this.galeState.maxLossStreak = cand.maxLossStreak;
        this.galeState.recentLossStreak = cand.recentLossStreak;
        this.galeState.level1ChosenAtMs = Date.now();
        this.galeState.gale1EntryExecuted = false;
        this.galeState.reason = `Substituição contínua (${brokenReason}): ${replacement.reason}`;
        this._signalWaiters.clear();
        this.memory.logEvent('GALE_EMERGENCY_SWITCH', this.galeState.reason);
        this.setFlowStage('condition', `🛡 Substituto de Gale: ${cand.strategyName} (${cand.marketShort})`, true);
        this._notify();
      } finally {
        this._galeSwitching = false;
      }
    }

    async _handleGaleContinuationOnLoss(settled) {
      const rg = this.riskGuardian;
      this.galeState.debt = rg.recoveryDebt;
      this.galeState.step = rg.galeStep;
      this.galeState.galeLevel = rg.galeStep;
      if (rg.galeStep >= 2) {
        this.galeState.lockedPermanent = true;
      }

      const health = this._isRecoveryCandidateHealthy(this.galeState.lockedCandidate);
      if (!health.ok) {
        await this._handleRecoveryCandidateBroken(health.reason);
        return;
      }

      const nextCheck = rg.evaluateMartingaleSequence({
        winProb: (this.galeState.winRate || 55) / 100,
        currentLossStreak: rg.consecutiveLosses,
        payoutRatio: this.galeState.payoutRatio || 1.9
      });
      if (nextCheck.warning) {
        this.memory.logEvent('RISK_STATISTICAL_WARNING', nextCheck.warning);
      }

      this.rotation.activeCandidate = this.galeState.lockedCandidate;
      this.memory.logEvent(
        'GALE_STEP',
        `Gale ${rg.galeStep} [TRAVA DEFINITIVA] mantido em ${this.galeState.robotName} (${this.galeState.marketShort}) · Dívida acumulada: $${rg.recoveryDebt.toFixed(2)}.`
      );
      this.setFlowStage(
        'condition',
        `🔒 GALE ${rg.galeStep} TRAVADO · ${this.galeState.robotName} (${this.galeState.marketShort}) · A recuperar $${rg.recoveryDebt.toFixed(2)}`,
        true
      );
      this._notify();
    }

    async _periodicReevaluate(forceNormalReturn = false) {
      if (this._reEvalInFlight || ![SESSION_STATES.OPERATING, SESSION_STATES.RECOVERING].includes(this.state)) return;
      this._reEvalInFlight = true;
      try {
        const selCfg = { mode: this.config.strategySelectionMode || 'all', selectedIds: this.config.selectedStrategyIds || [] };
        this.discoveryResult = StrategyDiscovery.auditAll(this._overrideStrategies, selCfg);
        const mkts = (Array.isArray(this.markets) && this.markets.length) ? this.markets : this.marketIntelligence.getMarkets();
        this.markets = mkts;
        this.brainResult = await StatisticalBrain.evaluateAll({
          discoveredList: this.discoveryResult.all,
          histories: this.marketIntelligence.histories,
          markets: mkts,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          useMartingale: this.riskGuardian.allowMartingale,
          mgFactor: this.config.martingaleFactor
        });

        this.recoveryReport = StatisticalBrain.evaluateRecoveryCandidates({
          approvedList: this.brainResult.approved,
          evaluatedList: this.brainResult.evaluated,
          mode: this.mode,
          minRecoveryReturnPct: this.config.minRecoveryReturnPct,
          riskProfileKey: this.config.riskProfile,
          budget: this.config.budget,
          maxStake: this.config.maxStake,
          stopLoss: this.config.stopLoss,
          realizedProfit: this.riskGuardian.realizedProfit,
          recoveryDebt: this.riskGuardian.recoveryDebt,
          recoverySelectionMode: this.config.recoverySelectionMode || 'auto',
          recoverySelectedStrategyIds: this.config.recoverySelectedStrategyIds || []
        });

        // Em modo recuperação, nunca trocar em periodicReevaluate (só após 2 min sem sinal no Gale 1!)
        if (this.galeState.active && !forceNormalReturn) {
          const curLocked = this.galeState.lockedCandidate || this.rotation.activeCandidate;
          const health = this._isRecoveryCandidateHealthy(curLocked);
          if (!health.ok) {
            await this._handleRecoveryCandidateBroken(health.reason);
          } else {
            this.rotation.activeCandidate = curLocked;
          }
          this._notify();
          return;
        }

        let rotPool = (this.brainResult.approved?.length)
          ? this.brainResult.approved
          : this._getCompatibleEvaluatedPool();
        let rot = this.rotation.evaluateRotation({
          approvedList: rotPool,
          mode: this.mode,
          riskProfileKey: this.config.riskProfile,
          forceNow: forceNormalReturn
        });

        if (rot.noApprovedCandidate) {
          const fallbackPool = this._getCompatibleEvaluatedPool();
          if (fallbackPool.length > 0) {
            this.activeRiskWarning = {
              level: 'warn',
              title: `⚠ Alerta Estatístico (${this.config.riskProfile})`,
              reason: rot.reason || 'Filtros estatísticos rigorosos sinalizaram desvio na reavaliação.',
              detail: `Mantendo execução contínua com ${fallbackPool[0].strategyName} (${fallbackPool[0].marketShort}).`,
              at: nowIso()
            };
            this.memory.logEvent('RISK_STATISTICAL_WARNING', `${this.activeRiskWarning.reason} — ${this.activeRiskWarning.detail}`);
            rot = this.rotation.evaluateRotation({
              approvedList: fallbackPool,
              mode: this.mode,
              riskProfileKey: this.config.riskProfile,
              forceNow: true
            });
          } else {
            this.memory.logEvent('RISK_STATISTICAL_WARNING', 'Mantendo candidato ativo sem paragem por filtro estatístico.');
          }
        } else if (this.brainResult.approved?.length) {
          this.activeRiskWarning = null;
        }

        if (rot.switched) {
          this._signalWaiters.clear();
          this._lastActiveSignalAtMs = Date.now();
          this.setFlowStage('condition', `🔄 ${forceNormalReturn ? 'Retorno à análise normal' : 'Rotação automática'}: ${rot.activeCandidate.strategyName} em ${rot.activeCandidate.marketShort}`, true);
          this.memory.logEvent('ROTATION', rot.reason, {
            strategyId: rot.activeCandidate.strategyId,
            strategyName: rot.activeCandidate.strategyName,
            marketId: rot.activeCandidate.marketId,
            marketShort: rot.activeCandidate.marketShort
          });
        }
        this._notify();
      } catch (err) {
        this.memory.logEvent('ERROR', `Erro na reavaliação periódica: ${err?.message || err}`);
      } finally {
        this._reEvalInFlight = false;
      }
    }

    async _onContractSettled(settled) {
      const won = settled.status === 'WON' || Number(settled.profit || 0) > 0;
      this.recordMarketTickOutcome(settled);

      const cand = this.rotation.activeCandidate;
      if (cand && cand._liveSandbox && typeof cand._liveSandbox.onTrade === 'function' && cand.strategyId === settled.strategyId) {
        try {
          cand._liveSandbox.onTrade({
            win: won,
            profit: Number(settled.profit || 0),
            stake: Number(settled.stake || 0),
            payout: Number(settled.payout || 0),
            market: settled.marketId
          }, {
            market: settled.marketId,
            balance: this.mode === 'real'
              ? Number(this.execution.getCentralGateway()?.getBalance?.() || this.riskGuardian.budget)
              : +(this.riskGuardian.budget + this.riskGuardian.realizedProfit).toFixed(2)
          });
        } catch (_) {}
      }

      const plTxt = `${settled.profit >= 0 ? '+' : '-'}$${Math.abs(settled.profit).toFixed(2)}`;
      this.setFlowStage(
        'success',
        `${won ? '✅ WIN' : '🔴 LOSS'} · ${settled.strategyName} (${settled.marketShort}) · ${plTxt}`,
        true
      );

      if (this.state === SESSION_STATES.STOPPING || this.state === SESSION_STATES.EMERGENCY_STOPPING) {
        if (this.contractManager.getOpenCount() === 0) {
          await this._finalizeStop();
        }
        return;
      }

      if (this.state === SESSION_STATES.OPERATING || this.state === SESSION_STATES.RECOVERING) {
        const hard = this.riskGuardian.checkHardLimits(this.contractManager.getOpenCount(), this.contractManager.getCurrentExposure());
        if (hard.breached) {
          await this.stopSession(hard.reason, hard.code);
          return;
        }

        if (!won && this.riskGuardian.allowMartingale) {
          if (!this.galeState.active) {
            await this._activateGaleRecoveryRobot(settled);
          } else {
            await this._handleGaleContinuationOnLoss(settled);
          }
          return;
        }

        if (won && this.galeState.active) {
          this.galeState.recoveredAmount = +(Number(this.galeState.recoveredAmount || 0) + Number(settled.profit || 0)).toFixed(2);
          this.galeState.debt = this.riskGuardian.recoveryDebt;
          this.galeState.step = this.riskGuardian.galeStep;

          if (!this.riskGuardian.inGaleRecovery && this.riskGuardian.recoveryDebt <= 0.005) {
            this.galeState = {
              active: false,
              lockedCandidate: null,
              robotId: null,
              robotName: '',
              marketId: '',
              marketShort: '',
              payoutRatio: 0,
              returnPct: 0,
              winRate: 0,
              totalOps: 0,
              maxLossStreak: 0,
              recentLossStreak: 0,
              galeLevel: 0,
              initialDebt: 0,
              debt: 0,
              recoveredAmount: 0,
              step: 0,
              reason: '',
              chosenAt: null,
              level1ChosenAtMs: 0,
              gale1EntryExecuted: false,
              lockedPermanent: false,
              lastTimeoutReevalAtMs: 0
            };
            this.state = SESSION_STATES.OPERATING;
            this.memory.logEvent('GALE_RECOVERED', 'Recuperação de Gale (Opção B) concluída! A voltar à análise estatística normal.', {
              realizedProfit: this.riskGuardian.realizedProfit
            });
            this.setFlowStage('condition', '✅ Gale recuperado! Voltando à análise normal de estratégias...', true);
            await this._periodicReevaluate(true);
          } else {
            this.state = SESSION_STATES.RECOVERING;
            const stageTag = (this.riskGuardian._resolveParceledConfig().enabled)
              ? ` · Etapa ${this.riskGuardian.recoveryWins}/${this.riskGuardian.recoveryStages || this.config.martingaleStages || 2}`
              : '';
            this.setFlowStage(
              'condition',
              `🛡 Recuperação parcial (${plTxt}${stageTag}) · Restam $${this.riskGuardian.recoveryDebt.toFixed(2)} em ${this.galeState.robotName} (${this.galeState.marketShort})`,
              true
            );
            this._notify();
            return;
          }
        }
      }
      this._notify();
    }

    _checkTimeOrSettlementWatch() {
      if (this.state === SESSION_STATES.OPERATING || this.state === SESSION_STATES.RECOVERING) {
        const hard = this.riskGuardian.checkHardLimits(this.contractManager.getOpenCount(), this.contractManager.getCurrentExposure());
        if (hard.breached) {
          this.stopSession(hard.reason, hard.code);
          return;
        }
        const activeCand = this.galeState?.active ? (this.galeState.lockedCandidate || this.rotation.activeCandidate) : this.rotation.activeCandidate;
        if (activeCand?.marketId) {
          this.marketIntelligence.ensureStreamHealthy(activeCand.marketId, 15000);
        }
        // Regra dos 2 minutos no Gale 1 sem entrada executada nem contratos em aberto
        if (
          this.state === SESSION_STATES.RECOVERING &&
          this.galeState?.active &&
          this.galeState.galeLevel === 1 &&
          !this.galeState.gale1EntryExecuted &&
          !this.galeState.lockedPermanent &&
          this.contractManager.getOpenCount() === 0 &&
          this.galeState.level1ChosenAtMs > 0 &&
          (Date.now() - this.galeState.level1ChosenAtMs) >= 120000
        ) {
          this._reevaluateGale1AfterTimeout();
          return;
        }
      }
      if (this.state === SESSION_STATES.STOPPING || this.state === SESSION_STATES.EMERGENCY_STOPPING) {
        if (this.contractManager.getOpenCount() === 0) {
          this._finalizeStop();
        } else if (this._stoppingSinceMs > 0 && (Date.now() - this._stoppingSinceMs) > 18000) {
          const onlyVirtual = Array.from(this.contractManager.activeContracts.values()).every(c => c.mode === 'virtual');
          if (onlyVirtual) {
            this.execution.pendingVirtual.clear();
            this.contractManager.activeContracts.clear();
            this.memory.logEvent('STOP', 'Contratos virtuais pendentes expirados no timeout de segurança.');
            this._finalizeStop();
          }
        }
      }
    }

    pauseSession() {
      if (![SESSION_STATES.OPERATING, SESSION_STATES.RECOVERING].includes(this.state)) return false;
      this._pausedFromRecovery = this.state === SESSION_STATES.RECOVERING;
      this.state = SESSION_STATES.PAUSED;
      this.setFlowStage('idle', '⏸ Sessão Kaizén pausada pelo utilizador.', true);
      this.memory.logEvent('PAUSE', 'Sessão pausada manualmente pelo utilizador (novas entradas suspensas).');
      this._saveCheckpoint();
      this._notify();
      return true;
    }

    resumeSession() {
      if (this.state !== SESSION_STATES.PAUSED) return false;
      this.state = (this._pausedFromRecovery || this.galeState?.active) ? SESSION_STATES.RECOVERING : SESSION_STATES.OPERATING;
      this._pausedFromRecovery = false;
      const cand = this.rotation.activeCandidate;
      if (cand?.marketId) {
        this.marketIntelligence.ensureStreamHealthy(cand.marketId, 15000);
      }
      this.setFlowStage('condition', `▶ Retomado: ${cand ? `${cand.strategyName} em ${cand.marketShort}` : 'A monitorar mercado...'}`, true);
      this.memory.logEvent('RESUME', 'Sessão retomada pelo utilizador.');
      this._saveCheckpoint();
      this._notify();
      return true;
    }

    async stopSession(reason = 'Paragem normal solicitada pelo utilizador.', code = 'MANUAL_STOP') {
      if (this.state === SESSION_STATES.AWAITING_FILTER_OVERRIDE) {
        await this.rejectFilterOverride();
        return;
      }
      if ([SESSION_STATES.IDLE, SESSION_STATES.COMPLETED, SESSION_STATES.ERROR, SESSION_STATES.STOPPING, SESSION_STATES.EMERGENCY_STOPPING].includes(this.state)) {
        return;
      }
      this.state = SESSION_STATES.STOPPING;
      this._stoppingSinceMs = Date.now();
      this.realAuthorized = false;
      this.stopReason = reason;
      this.setFlowStage('idle', `⏹ Encerrando sessão: ${reason}`, true);
      this.memory.logEvent('STOP', `${code}: ${reason}`);
      if (this._reEvalTimer) { clearInterval(this._reEvalTimer); this._reEvalTimer = null; }

      const openEntries = Array.from(this.contractManager.activeContracts.values());
      const hasVirtualOpen = openEntries.some(c => c.mode === 'virtual');

      if (openEntries.length > 0) {
        const gateway = this.execution.getCentralGateway();
        const exits = await this.contractManager.attemptGracefulOrEmergencyExit(gateway, false);
        exits.forEach(x => this.memory.logEvent('STOP', x.message));
      }

      if (this.contractManager.getOpenCount() === 0) {
        await this._finalizeStop();
      } else {
        // Se houver contrato virtual em aberto esperando 1 tick de liquidação, manter stream/tick listener temporariamente
        if (!hasVirtualOpen) {
          this._stopLoopsOnly();
        }
        this._saveCheckpoint();
        this._notify();
      }
    }

    async emergencyStop(reason = 'EMERGÊNCIA acionada pelo utilizador.') {
      if (this.state === SESSION_STATES.AWAITING_FILTER_OVERRIDE) {
        await this.rejectFilterOverride();
        return;
      }
      if ([SESSION_STATES.IDLE, SESSION_STATES.COMPLETED, SESSION_STATES.ERROR].includes(this.state)) return;
      this.state = SESSION_STATES.EMERGENCY_STOPPING;
      this._stoppingSinceMs = Date.now();
      this.realAuthorized = false;
      this.stopReason = reason;
      this.setFlowStage('error', `🚨 EMERGÊNCIA: ${reason}`, true);
      this.memory.logEvent('EMERGENCY', reason);
      this._stopLoopsOnly();

      if (this.contractManager.getOpenCount() > 0) {
        const gateway = this.execution.getCentralGateway();
        const exits = await this.contractManager.attemptGracefulOrEmergencyExit(gateway, true);
        exits.forEach(x => this.memory.logEvent('EMERGENCY', x.message));
      }

      // Em emergência, descartar contratos virtuais pendentes para paragem instantânea
      if (this.execution.pendingVirtual.size > 0) {
        this.execution.pendingVirtual.clear();
        Array.from(this.contractManager.activeContracts.values())
          .filter(c => c.mode === 'virtual')
          .forEach(c => this.contractManager.activeContracts.delete(c.contractId));
      }

      if (this.contractManager.getOpenCount() === 0) {
        await this._finalizeStop();
      } else {
        this._saveCheckpoint();
        this._notify();
      }
    }

    _stopLoopsOnly() {
      if (this._tickUnsub) { this._tickUnsub(); this._tickUnsub = null; }
      if (this._reEvalTimer) { clearInterval(this._reEvalTimer); this._reEvalTimer = null; }
      this.marketIntelligence.stopLiveStream();
    }

    async _finalizeStop() {
      this._stopLoopsOnly();
      if (this._watchTimer) { clearInterval(this._watchTimer); this._watchTimer = null; }
      this._stoppingSinceMs = 0;
      this.state = SESSION_STATES.COMPLETED;
      this.endedAt = nowIso();
      this.realAuthorized = false;
      this.setFlowStage('idle', `🏁 Sessão finalizada: ${this.stopReason || 'Concluída.'}`, true);
      this.memory.saveRecoveryCheckpoint(null);
      await this.persistFinalSession();
      this._notify();
    }

    _saveCheckpoint() {
      this._checkpointCounter++;
      const payload = {
        session_id: this.sessionId,
        mode: this.mode,
        state: this.state,
        startedAt: this.startedAt,
        config: cloneDeep(this.config),
        activeCandidate: this.rotation.activeCandidate ? {
          strategyId: this.rotation.activeCandidate.strategyId,
          strategyName: this.rotation.activeCandidate.strategyName,
          marketId: this.rotation.activeCandidate.marketId,
          marketShort: this.rotation.activeCandidate.marketShort,
          bestWindowId: this.rotation.activeCandidate.bestWindowId
        } : null,
        activeContracts: Array.from(this.contractManager.activeContracts.values()),
        realizedProfit: this.riskGuardian.realizedProfit,
        opsCount: this.riskGuardian.opsCount,
        wins: this.riskGuardian.wins,
        losses: this.riskGuardian.losses,
        consecutiveLosses: this.riskGuardian.consecutiveLosses,
        maxDrawdown: this.riskGuardian.maxDrawdown,
        updatedAt: nowIso()
      };
      this.memory.saveRecoveryCheckpoint(payload);
    }

    async persistFinalSession() {
      if (!this.sessionId) return;
      const winRate = this.riskGuardian.opsCount > 0 ? +((this.riskGuardian.wins / this.riskGuardian.opsCount) * 100).toFixed(2) : 0;
      const record = {
        session_id: this.sessionId,
        mode: this.mode,
        status: this.state,
        startedAt: this.startedAt,
        endedAt: this.endedAt,
        config: cloneDeep(this.config),
        summary: {
          realizedProfit: this.riskGuardian.realizedProfit,
          opsCount: this.riskGuardian.opsCount,
          wins: this.riskGuardian.wins,
          losses: this.riskGuardian.losses,
          winRate,
          maxDrawdown: this.riskGuardian.maxDrawdown,
          rotations: this.rotation.switchCount,
          stopReason: this.stopReason,
          lastStrategy: this.rotation.activeCandidate?.strategyName || null,
          lastMarket: this.rotation.activeCandidate?.marketShort || null
        },
        decisions: this.memory.events.slice(-400),
        trades: this.memory.trades.slice(-400),
        errors: this.memory.errors.slice(-80),
        recovery: null
      };
      await this.memory.persistSession(record);
    }

    /**
     * Reconcilia sessão interrompida após recarregamento ou falha de rede,
     * sem jamais reativar o modo REAL automaticamente sem nova confirmação.
     */
    async checkAndRecoverIfNeeded() {
      const ck = this.memory.loadRecoveryCheckpoint();
      if (!ck || !ck.session_id) return null;

      this.state = SESSION_STATES.RECOVERING;
      this.sessionId = ck.session_id;
      this.mode = ck.mode === 'real' ? 'real' : 'virtual';
      this.startedAt = ck.startedAt || nowIso();
      this.realAuthorized = false; // Obrigatória nova confirmação explícita após recuperação
      this.config = { ...this.config, ...(ck.config || {}) };
      this.riskGuardian.configure(this.config);
      this.riskGuardian.realizedProfit = Number(ck.realizedProfit || 0);
      this.riskGuardian.opsCount = Number(ck.opsCount || 0);
      this.riskGuardian.wins = Number(ck.wins || 0);
      this.riskGuardian.losses = Number(ck.losses || 0);
      this.riskGuardian.consecutiveLosses = Number(ck.consecutiveLosses || 0);
      this.riskGuardian.maxDrawdown = Number(ck.maxDrawdown || 0);

      const orphans = Array.isArray(ck.activeContracts) ? ck.activeContracts : [];
      this.memory.logEvent('RECOVERY', `Reconciliação pós-recarga da sessão ${ck.session_id} (${orphans.length} contrato(s) pendente(s)). Modo REAL permanece bloqueado até nova confirmação.`);

      const gateway = this.execution.getCentralGateway();
      if (this.mode === 'real' && orphans.length && gateway && gateway.isSocketOpen()) {
        for (const c of orphans) {
          this.contractManager.registerOpen(c);
          try {
            const poc = await gateway.fetchOpenContractOnce(c.contractId);
            if (poc) {
              this.handleOpenContract(poc);
            }
          } catch (err) {
            this.memory.logEvent('ERROR', `Não foi possível reconciliar #${c.contractId}: ${err?.message || err}`);
          }
        }
      }

      if (this.contractManager.getOpenCount() === 0) {
        this.state = SESSION_STATES.COMPLETED;
        this.endedAt = nowIso();
        this.stopReason = 'Sessão recuperada e consolidada após recarga.';
        this.memory.saveRecoveryCheckpoint(null);
        await this.persistFinalSession();
      } else {
        this.state = SESSION_STATES.PAUSED;
        this.stopReason = 'Contratos ainda em aberto na Deriv — a aguardar liquidação ou revisão manual.';
      }
      this._notify();
      return ck;
    }

    onUserLogout() {
      this.realAuthorized = false;
      this._stopLoopsOnly();
      if (this._watchTimer) { clearInterval(this._watchTimer); this._watchTimer = null; }
      if ([SESSION_STATES.OPERATING, SESSION_STATES.RECOVERING, SESSION_STATES.ANALYSING].includes(this.state)) {
        this.state = SESSION_STATES.PAUSED;
        this.memory.logEvent('STOP', 'Sessão pausada por término de sessão da conta.');
        this._saveCheckpoint();
      }
    }
  }

  // =========================================================================
  // UI CONTROLLER — KAIZÉN AUTONOMOUS COMMAND CENTER (#screen-kaizen)
  // =========================================================================
  const KaizenUI = {
    initialized: false,
    manager: new SessionManager(),
    pendingRealModal: false,
    replaySession: null,
    replayStepIdx: 0,
    activeDetailTab: 'intelligence', // intelligence | timeline | reports | replay
    recoverySearchQuery: '',

    pendingGaleProposal: null,

    init() {
      if (this.initialized) return;
      this.initialized = true;
      this.syncPrefsFromState(false);
      this.manager.subscribe(() => this.render());
      this.manager.subscribeTelemetry(() => this.updateLiveTelemetry());
      if (window.UniversalMartingale?.library?.subscribe) {
        window.UniversalMartingale.library.subscribe(() => {
          this._populateGaleSelectors();
          this.render();
        });
      }
      this.render();
      this.refreshSessionsList();
    },

    syncPrefsFromState(shouldRender = true) {
      const p = window.state?.kaizenPrefs;
      if (p && typeof p === 'object') {
        const patch = {};
        if (p.martingaleType) patch.martingaleType = p.martingaleType;
        if (p.martingaleStages) {
          const st = Math.round(Number(p.martingaleStages));
          patch.martingaleStages = [2, 3, 4].includes(st) ? st : 2;
        }
        if (p.martingaleFactor) patch.martingaleFactor = Number(p.martingaleFactor) || 2.0;
        if (typeof p.martingaleSequence === 'string') patch.martingaleSequence = p.martingaleSequence;
        if (p.martingaleAiId !== undefined) patch.martingaleAiId = p.martingaleAiId;
        if (p.minRecoveryReturnPct !== undefined) {
          patch.minRecoveryReturnPct = Math.max(101, Math.min(500, Number(p.minRecoveryReturnPct || 130)));
        }
        if (p.strategySelectionMode === 'all' || p.strategySelectionMode === 'selected') {
          patch.strategySelectionMode = p.strategySelectionMode;
        }
        if (Array.isArray(p.selectedStrategyIds)) {
          patch.selectedStrategyIds = p.selectedStrategyIds.slice();
        }
        if (p.recoverySelectionMode === 'auto' || p.recoverySelectionMode === 'manual') {
          patch.recoverySelectionMode = p.recoverySelectionMode;
        }
        if (Array.isArray(p.recoverySelectedStrategyIds)) {
          patch.recoverySelectedStrategyIds = p.recoverySelectedStrategyIds.slice();
        }
        patch.allowMartingale = (patch.martingaleType || this.manager.config.martingaleType) !== 'none';
        this.manager.updateConfig(patch);
      }
      if (shouldRender && document.getElementById('kznCommandShell')) {
        this._syncFormValues();
        this._renderGaleAiSavedList();
        this.render();
      }
    },

    savePrefsToState() {
      if (!window.state) return;
      const c = this.manager.config;
      window.state.kaizenPrefs = {
        martingaleType: c.martingaleType,
        martingaleStages: [2, 3, 4].includes(Number(c.martingaleStages)) ? Number(c.martingaleStages) : 2,
        martingaleFactor: c.martingaleFactor,
        martingaleSequence: c.martingaleSequence,
        martingaleAiId: c.martingaleAiId || null,
        minRecoveryReturnPct: Math.max(101, Math.min(500, Number(c.minRecoveryReturnPct || 130))),
        strategySelectionMode: c.strategySelectionMode || 'all',
        selectedStrategyIds: Array.isArray(c.selectedStrategyIds) ? c.selectedStrategyIds.slice() : [],
        recoverySelectionMode: c.recoverySelectionMode === 'manual' ? 'manual' : 'auto',
        recoverySelectedStrategyIds: Array.isArray(c.recoverySelectedStrategyIds) ? c.recoverySelectedStrategyIds.slice() : []
      };
      if (typeof window.saveState === 'function') {
        try { window.saveState(); } catch (_) {}
      }
    },

    async onUserAuthenticated() {
      this.init();
      this.syncPrefsFromState(true);
      await this.manager.checkAndRecoverIfNeeded();
      await this.refreshSessionsList();
      this.render();
    },

    onScreenActivated() {
      this.init();
      this.syncPrefsFromState(false);
      this.refreshSessionsList();
      this.render();
      this.updateLiveTelemetry();
    },

    async refreshSessionsList() {
      await this.manager.memory.loadSessions();
      this.render();
    },

    setDetailTab(tab) {
      this.activeDetailTab = tab;
      this.render();
    },

    readFormConfig() {
      const val = (id, def) => {
        const el = document.getElementById(id);
        return el ? el.value : def;
      };
      const rawMgType = val('kznMgTypeSelect', this.manager.config.martingaleType || 'none');
      const mgType = rawMgType === 'strategy' ? 'none' : rawMgType;
      const rawStages = Math.round(Number(val('kznMgStagesSelect', this.manager.config.martingaleStages || 2)));
      return {
        mode: val('kznModeSelect', 'virtual') === 'real' ? 'real' : 'virtual',
        riskProfile: val('kznProfileSelect', 'Equilibrado'),
        budget: Math.max(1, Number(val('kznBudgetInput', 50))),
        stopWin: Math.max(0.35, Number(val('kznStopWinInput', 10))),
        stopLoss: Math.max(0.35, Number(val('kznStopLossInput', 10))),
        maxDurationMin: Math.max(1, Number(val('kznMaxTimeInput', 30))),
        maxOps: Math.max(1, Math.floor(Number(val('kznMaxOpsInput', 40)))),
        maxConsecutiveLosses: Math.max(1, Math.floor(Number(val('kznMaxLossesInput', 5)))),
        maxConcurrentOps: Math.max(1, Math.min(3, Math.floor(Number(val('kznMaxConcurrentInput', 1))))),
        baseStake: Math.max(0.35, Number(val('kznBaseStakeInput', 0.5))),
        maxStake: Number(val('kznMaxStakeInput', 0)) === 0 ? 0 : Math.max(0.35, Number(val('kznMaxStakeInput', 0))),
        maxExposure: Math.max(0.35, Number(val('kznMaxExposureInput', 6))),
        martingaleType: mgType,
        martingaleStages: [2, 3, 4].includes(rawStages) ? rawStages : 2,
        allowMartingale: mgType !== 'none',
        martingaleAiId: mgType.startsWith('ai:') ? mgType.slice(3) : null,
        martingaleFactor: Math.max(1.05, Number(val('kznMgFactorInput', 2.0))),
        martingaleSequence: val('kznMgSequenceInput', this.manager.config.martingaleSequence || '1, 2, 4, 8'),
        minRecoveryReturnPct: Math.max(101, Math.min(500, Number(val('kznMinRecoveryReturnInput', this.manager.config.minRecoveryReturnPct || 130)))),
        strategySelectionMode: this.manager.config.strategySelectionMode || 'all',
        selectedStrategyIds: Array.isArray(this.manager.config.selectedStrategyIds) ? this.manager.config.selectedStrategyIds.slice() : [],
        recoverySelectionMode: val('kznRecoverySelMode', this.manager.config.recoverySelectionMode || 'auto') === 'manual' ? 'manual' : 'auto',
        recoverySelectedStrategyIds: Array.isArray(this.manager.config.recoverySelectedStrategyIds) ? this.manager.config.recoverySelectedStrategyIds.slice() : []
      };
    },

    async uiToggle() {
      const st = this.manager.getEngineStatus();
      if (st.initializing && this.manager._startInFlight) return;
      if (st.running) {
        return this.uiStop();
      }
      return this.uiStart();
    },

    async uiStart() {
      const st = this.manager.getEngineStatus();
      if (st.initializing || st.running) return;
      const cfg = this.readFormConfig();
      this.manager.updateConfig(cfg);
      this.savePrefsToState();

      if (cfg.mode === 'real') {
        this.openRealConfirmModal();
        return;
      }

      const res = await this.manager.startSession({ config: cfg });
      if (res?.awaitingOverride) {
        if (typeof window.toast === 'function') {
          window.toast('⚠ Inconformidade nos filtros detetada. Escolha Continuar ou Recusar.');
        }
        const bEl = document.getElementById('kznFilterOverrideBanner');
        if (bEl && typeof bEl.scrollIntoView === 'function') {
          try { bEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
        }
      } else if (!res.ok && typeof window.toast === 'function') {
        window.toast(`⚠ ${res.reason}`);
      }
      this.refreshSessionsList();
    },

    openRealConfirmModal() {
      const m = document.getElementById('kznRealConfirmModal');
      const chk = document.getElementById('kznRealConsentCheck');
      if (chk) chk.checked = false;
      const summary = document.getElementById('kznRealConfirmSummary');
      const cfg = this.readFormConfig();
      const gw = window.DerivCentralExecutionGateway;
      const auth = gw?.getAuthStatus?.();
      if (summary) {
        summary.innerHTML = `
          <div><b>Conta Deriv:</b> ${esc(auth?.loginid || 'Não ligada')} (${esc(auth?.accountType || '—')}) · Saldo: <b>$${Number(auth?.balance || 0).toFixed(2)}</b></div>
          <div><b>Orçamento da Sessão:</b> $${cfg.budget.toFixed(2)} · <b>Stop Win:</b> +$${cfg.stopWin.toFixed(2)} · <b>Stop Loss:</b> -$${cfg.stopLoss.toFixed(2)}</div>
          <div><b>Stake Base:</b> $${cfg.baseStake.toFixed(2)} · <b>Martingale:</b> ${cfg.allowMartingale ? `Ativo (${cfg.martingaleFactor}x · Retorno mín. Rec. ${cfg.minRecoveryReturnPct}%)` : 'Desativado'}</div>
        `;
      }
      if (m) m.classList.add('show');
    },

    async confirmRealStart() {
      const chk = document.getElementById('kznRealConsentCheck');
      if (!chk || !chk.checked) {
        if (typeof window.toast === 'function') window.toast('Marque a confirmação explícita de risco REAL para prosseguir.');
        return;
      }
      const m = document.getElementById('kznRealConfirmModal');
      if (m) m.classList.remove('show');
      const cfg = this.readFormConfig();
      cfg.mode = 'real';
      const res = await this.manager.startSession({ config: cfg, realConfirmed: true });
      if (res?.awaitingOverride) {
        if (typeof window.toast === 'function') {
          window.toast('⚠ Inconformidade nos filtros detetada. Escolha Continuar ou Recusar.');
        }
        const bEl = document.getElementById('kznFilterOverrideBanner');
        if (bEl && typeof bEl.scrollIntoView === 'function') {
          try { bEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
        }
      } else if (!res.ok && typeof window.toast === 'function') {
        window.toast(`⚠ ${res.reason}`);
      }
      this.refreshSessionsList();
    },

    async confirmFilterOverride() {
      const res = await this.manager.approveFilterOverrideAndContinue();
      if (!res.ok && typeof window.toast === 'function') {
        window.toast(`⚠ ${res.reason}`);
      } else if (res.ok && typeof window.toast === 'function') {
        window.toast(`✅ Kaizén a operar (${res.activeCandidate?.strategyName || 'Estratégia'}) — aviso de filtro ignorado.`);
      }
      return res;
    },

    async rejectFilterOverride() {
      const res = await this.manager.rejectFilterOverride();
      this.refreshSessionsList();
      if (res.ok && typeof window.toast === 'function') {
        window.toast('🚫 Operação recusada conforme inconformidade dos filtros.');
      }
      return res;
    },

    uiPause() { this.manager.pauseSession(); },
    uiResume() { this.manager.resumeSession(); },
    async uiStop() {
      await this.manager.stopSession('Paragem solicitada pelo utilizador.');
      this.refreshSessionsList();
    },
    async uiEmergency() {
      await this.manager.emergencyStop('BOTÃO DE EMERGÊNCIA acionado pelo utilizador!');
      this.refreshSessionsList();
    },

    inspectSessionReport(sessionId) {
      const found = (this.manager.memory.savedSessions || []).find(s => s.session_id === sessionId);
      if (!found) return;
      this.replaySession = found;
      this.replayStepIdx = Math.max(0, (found.decisions || []).length - 1);
      this.activeDetailTab = 'replay';
      const acc = document.getElementById('kznDetailsAccordion');
      if (acc) acc.open = true;
      this.render();
    },

    setReplayStep(idx) {
      this.replayStepIdx = Number(idx || 0);
      this.render();
    },

    async deleteSessionReport(sessionId) {
      await this.manager.memory.deleteSession(sessionId);
      if (this.replaySession?.session_id === sessionId) this.replaySession = null;
      this.render();
    },

    exportSessionJson(sessionId) {
      const found = (this.manager.memory.savedSessions || []).find(s => s.session_id === sessionId);
      if (!found) return;
      const blob = new Blob([JSON.stringify(found, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sessionId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },

    updateBankrollsUI() {
      const sm = this.manager;
      const rg = sm.riskGuardian;
      const setTxt = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };

      // 1. Banca Virtual (Sessão Kaizén + Terminal)
      const sessionVirtualBal = +(rg.budget + rg.realizedProfit).toFixed(2);
      const terminalVirtualBal = Number(window.state?.balance ?? 0);
      setTxt('kznVirtualBankroll', `$${sessionVirtualBal.toFixed(2)}`);
      setTxt(
        'kznVirtualBankrollSub',
        `Orçamento: $${rg.budget.toFixed(2)} · Terminal Virtual: $${terminalVirtualBal.toFixed(2)}`
      );

      // 2. Banca Deriv (Real / Demo ligada via PAT)
      const gw = window.DerivCentralExecutionGateway;
      const gwAuth = gw?.getAuthStatus?.();
      const rawAcc = window.state?.auth?.activeAccount;
      const isConn = Boolean(gwAuth?.connected || (window.state?.auth?.status === 'connected' && rawAcc));
      const realBalEl = document.getElementById('kznRealBankroll');
      if (isConn && (gwAuth || rawAcc)) {
        const bal = Number(gwAuth?.balance ?? rawAcc?.balance ?? 0);
        const cur = gwAuth?.currency || rawAcc?.currency || 'USD';
        const accId = gwAuth?.loginid || rawAcc?.account_id || 'Deriv';
        const accType = String(gwAuth?.accountType || window.state?.auth?.accountType || (rawAcc?.is_virtual === 0 ? 'real' : 'demo')).toUpperCase();
        if (realBalEl) {
          realBalEl.textContent = `${cur} ${bal.toFixed(2)}`;
          realBalEl.className = `kzn-bal-val ${accType === 'REAL' ? 'real-live' : 'demo-live'}`;
        }
        setTxt('kznRealBankrollSub', `🟢 ${accId} (${accType}) · Conta Deriv Ligada`);
      } else {
        if (realBalEl) {
          realBalEl.textContent = 'Não ligada';
          realBalEl.className = 'kzn-bal-val off';
        }
        setTxt('kznRealBankrollSub', 'Ligue o seu PAT na aba 🔌 API & Conta para operar/ver saldo Deriv');
      }
    },

    updateLiveTelemetry() {
      const sm = this.manager;
      if (!document.getElementById('kznCommandShell')) return;

      this.updateBankrollsUI();

      // 1. SMS Status Box + Fluxo Neon 5 Etapas (estilo Híbrida Dash)
      const fs = sm.flowState || {};
      const box = document.getElementById('kznStatusBox');
      const msgEl = document.getElementById('kznLiveSmsText');
      const dotEl = document.getElementById('kznStatusDot');
      if (msgEl) msgEl.textContent = fs.message || '⚪ Kaizén em espera.';

      const stage = fs.stage || 'idle';
      if (box) box.classList.toggle('active', stage !== 'idle' && stage !== 'error');
      const dotColors = {
        idle: ['#5a6e69', 'none'],
        analyzing: ['#38bdf8', '0 0 10px #38bdf8'],
        condition: ['#00d2ff', '0 0 10px #00d2ff'],
        signal: ['#00d2ff', '0 0 12px #00d2ff'],
        entry: ['#00ffaa', '0 0 14px #00ffaa'],
        cooldown: ['#ffd166', '0 0 10px #ffd166'],
        success: ['#00f5a0', '0 0 12px #00f5a0'],
        error: ['#ff4d6d', '0 0 10px #ff4d6d']
      };
      const [dc, ds] = dotColors[stage] || dotColors.idle;
      if (dotEl) { dotEl.style.background = dc; dotEl.style.boxShadow = ds; }

      const modIds = ['kznFlowAnalisar', 'kznFlowCondicao', 'kznFlowSinal', 'kznFlowEntrada', 'kznFlowCooldown'];
      const ecgIds = ['kznEcg1', 'kznEcg2', 'kznEcg3', 'kznEcg4'];
      modIds.forEach(id => { const el = document.getElementById(id); if (el) el.className = 'h-flow-module normal'; });
      ecgIds.forEach(id => { const el = document.getElementById(id); if (el) el.className = 'h-ecg-connector'; });

      const setMod = (idx, cls) => { const el = document.getElementById(modIds[idx]); if (el) el.className = `h-flow-module ${cls}`; };
      const setEcg = (idx, cls) => { const el = document.getElementById(ecgIds[idx]); if (el) el.className = `h-ecg-connector ${cls}`; };

      if (stage === 'analyzing') {
        setMod(0, 'active'); setEcg(0, 'active');
      } else if (stage === 'condition') {
        setMod(0, 'completed'); setMod(1, 'active'); setEcg(0, 'active'); setEcg(1, 'active');
      } else if (stage === 'signal') {
        setMod(0, 'completed'); setMod(1, 'completed'); setMod(2, 'active');
        setEcg(0, 'active fast'); setEcg(1, 'active fast'); setEcg(2, 'active fast');
      } else if (stage === 'entry') {
        setMod(0, 'completed'); setMod(1, 'completed'); setMod(2, 'completed'); setMod(3, 'entry-active');
        setEcg(0, 'active fast'); setEcg(1, 'active fast'); setEcg(2, 'active fast'); setEcg(3, 'active fast');
      } else if (stage === 'cooldown') {
        setMod(3, 'completed'); setMod(4, 'cooldown-active'); setEcg(3, 'active amber');
      } else if (stage === 'success') {
        setMod(0, 'completed'); setMod(1, 'completed'); setMod(2, 'completed'); setMod(3, 'completed');
      }

      const feedEl = document.getElementById('kznSmsFeed');
      if (feedEl) {
        const list = (fs.recentSms || []).slice(0, 4);
        feedEl.innerHTML = list.length
          ? list.map(item => `
              <div class="kzn-sms-line">
                <span class="kzn-sms-time">${new Date(item.at).toLocaleTimeString('pt-PT')}</span>
                <span class="kzn-sms-msg">${esc(item.text)}</span>
              </div>
            `).join('')
          : '<div class="kzn-sms-empty">Sem atividade recente. Clique em ▶ START para o Kaizén iniciar.</div>';
      }

      // 2. Gráfico Compacto Auto-Sincronizado com o Robô & Volatilidade Ativos
      const cand = sm.rotation.activeCandidate;
      const fallbackMarketId = window.state?.market || '1HZ100V';
      const targetMarketId = cand?.marketId || fallbackMarketId;
      const mktDef = sm.marketIntelligence.getMarkets().find(m => m.id === targetMarketId) || { id: targetMarketId, short: targetMarketId, pip: 2 };
      const hist = sm.marketIntelligence.histories.get(targetMarketId);
      let ticks = Array.isArray(hist?.ticks) && hist.ticks.length ? hist.ticks : [];
      if (!ticks.length && window.state?.market === targetMarketId && Array.isArray(window.state?.ticks) && window.state.ticks.length) {
        ticks = window.state.ticks.map(t => ({
          price: Number(t.quote ?? t.price),
          epoch: Number(t.epoch),
          digit: t.digit !== undefined ? Number(t.digit) : getLastDigitLocal(t.quote ?? t.price, mktDef.pip),
          tickId: `${targetMarketId}_${t.epoch}_${t.quote ?? t.price}`
        }));
      }

      const robotEl = document.getElementById('kznChartRobot');
      const mktEl = document.getElementById('kznChartMarket');
      const ctrEl = document.getElementById('kznChartContract');
      const digitEl = document.getElementById('kznChartDigit');
      const priceEl = document.getElementById('kznChartPrice');
      const barsEl = document.getElementById('kznChartBars');
      const axisEl = document.getElementById('kznChartAxis');
      const ticksRowEl = document.getElementById('kznChartTicksRow');

      if (robotEl) robotEl.textContent = cand ? cand.strategyName : 'Pré-visualização';
      if (mktEl) mktEl.textContent = cand ? `${cand.marketShort} (${cand.marketId})` : `${mktDef.short} (${mktDef.id})`;
      if (ctrEl) {
        const c = cand?.strategy?.contract;
        ctrEl.textContent = c ? `${c.type}${c.barrier !== undefined ? ' ' + c.barrier : ''}` : 'AUTO';
      }

      const pip = Number(hist?.pipSize || mktDef.pip || 2);
      const lastT = ticks[ticks.length - 1];
      const curDigit = lastT ? (lastT.digit !== undefined ? lastT.digit : getLastDigitLocal(lastT.price, pip)) : null;
      if (digitEl) digitEl.textContent = curDigit !== null ? String(curDigit) : '—';
      if (priceEl) priceEl.textContent = lastT && Number.isFinite(lastT.price) ? lastT.price.toFixed(pip) : '—';

      const win25 = ticks.slice(-25);
      const counts = new Array(10).fill(0);
      win25.forEach(t => {
        const d = t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pip);
        if (d >= 0 && d <= 9) counts[d]++;
      });
      const total25 = Math.max(1, win25.length);
      const maxCount = Math.max(1, ...counts);

      if (barsEl) {
        barsEl.innerHTML = counts.map((cnt, d) => {
          const pct = Math.round((cnt / total25) * 100);
          const hPct = win25.length ? Math.max(8, Math.round((cnt / maxCount) * 100)) : 8;
          const cls = pct >= 16 ? 'h-bar-high' : (pct >= 8 ? 'h-bar-mid' : 'h-bar-low');
          return `
            <div class="kzn-mini-bar-col" title="Dígito ${d}: ${pct}% (${cnt}/${win25.length})">
              <span class="kzn-mini-pct">${pct}%</span>
              <div class="kzn-mini-pillar ${cls}${curDigit === d ? ' is-cur' : ''}" style="height:${hPct}%"></div>
            </div>
          `;
        }).join('');
      }
      if (axisEl) {
        axisEl.innerHTML = counts.map((_, d) =>
          `<div class="h-digit-label${curDigit === d ? ' current' : ''}">${d}</div>`
        ).join('');
      }
      if (ticksRowEl) {
        const last10 = ticks.slice(-10);
        const outcomes = fs.tickOutcomes?.get(targetMarketId) || [];
        if (!last10.length) {
          ticksRowEl.innerHTML = '<span style="font-size:11px;color:#64748b">A aguardar ticks em tempo real...</span>';
        } else {
          ticksRowEl.innerHTML = last10.map((t, idx) => {
            const d = t.digit !== undefined ? t.digit : getLastDigitLocal(t.price, pip);
            const isLatest = idx === last10.length - 1;
            const matchOut = t.outcome
              ? { win: t.outcome === 'win' }
              : outcomes.find(o => (o.tickId && t.tickId && o.tickId === t.tickId) || (o.epoch && t.epoch && o.epoch === t.epoch));
            let cls = 'h-tick-box';
            if (matchOut) cls += matchOut.win ? ' win-digit' : ' loss-digit';
            else if (isLatest) cls += ' latest';
            const badge = matchOut ? `<span class="h-tick-marker ${matchOut.win ? 'win' : 'loss'}">${matchOut.win ? '✓' : '✗'}</span>` : '';
            return `<div class="${cls}">${d}${badge}</div>`;
          }).join('');
        }
      }

      const cardResEl = document.getElementById('kznChartLastRes');
      const cardPlEl = document.getElementById('kznChartPL');
      const lastTrade = sm.memory?.trades?.length ? sm.memory.trades[sm.memory.trades.length - 1] : null;
      if (cardResEl) {
        if (lastTrade) {
          const isWin = lastTrade.status === 'WON' || Number(lastTrade.profit || 0) > 0;
          const prof = Number(lastTrade.profit || 0);
          cardResEl.textContent = `${isWin ? 'WIN' : 'LOSS'} ${prof >= 0 ? '+' : '-'}$${Math.abs(prof).toFixed(2)} · ${lastTrade.marketShort || ''}`.trim();
          cardResEl.style.color = isWin ? '#00f5a0' : '#ff5570';
        } else {
          cardResEl.textContent = 'Sem operações ainda';
          cardResEl.style.color = '#8ba7a0';
        }
      }
      if (cardPlEl) {
        const rg = sm.riskGuardian;
        const tot = Number(rg?.realizedProfit || 0);
        cardPlEl.textContent = `${tot >= 0 ? '+' : '-'}$${Math.abs(tot).toFixed(2)} (${rg?.opsCount || 0})`;
        cardPlEl.style.color = tot >= 0 ? '#00f5a0' : '#ff5570';
      }
    },

    render() {
      const root = document.getElementById('kaizenAutonomousContainer');
      if (!root) return;

      const sm = this.manager;
      const rg = sm.riskGuardian;
      const cm = sm.contractManager;
      const stateClassMap = {
        IDLE: 'idle',
        ANALYSING: 'analysing',
        AWAITING_FILTER_OVERRIDE: 'awaiting_override',
        OPERATING: 'operating',
        PAUSED: 'paused',
        STOPPING: 'stopping',
        EMERGENCY_STOPPING: 'emergency',
        RECOVERING: 'recovering',
        ERROR: 'blocked',
        COMPLETED: sm.brainResult?.blocked ? 'blocked' : 'completed'
      };
      const nucleusState = stateClassMap[sm.state] || 'idle';
      const activeCand = sm.rotation.activeCandidate;
      const mgCheck = rg.evaluateMartingaleSequence({ winProb: activeCand ? activeCand.winRate / 100 : 0.55, currentLossStreak: rg.consecutiveLosses, payoutRatio: activeCand?.payoutRatio || 1.9 });
      const isActiveRun = [
        SESSION_STATES.ANALYSING,
        SESSION_STATES.OPERATING,
        SESSION_STATES.RECOVERING,
        SESSION_STATES.PAUSED,
        SESSION_STATES.STOPPING,
        SESSION_STATES.EMERGENCY_STOPPING
      ].includes(sm.state);
      const winRate = rg.opsCount > 0 ? ((rg.wins / rg.opsCount) * 100).toFixed(1) : '0.0';
      const openList = Array.from(cm.activeContracts.values());

      if (!document.getElementById('kznCommandShell')) {
        root.innerHTML = this._buildStaticShell();
        this._syncFormValues();
      }

      const shell = document.getElementById('kznCommandShell');
      if (shell) shell.dataset.kznState = nucleusState;

      const setTxt = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
      setTxt('kznHeaderStatusBadge', sm.state === SESSION_STATES.AWAITING_FILTER_OVERRIDE ? 'AVISO DE FILTRO' : sm.state);
      setTxt('kznHeaderModeBadge', sm.mode === 'real' ? '⚡ MODO REAL' : '🎮 MODO VIRTUAL');
      setTxt(
        'kznNucleusStatusLabel',
        sm.state === SESSION_STATES.AWAITING_FILTER_OVERRIDE
          ? 'CONFIRMAÇÃO NECESSÁRIA'
          : (sm.state === 'COMPLETED' && sm.brainResult?.blocked ? 'BLOQUEADO' : sm.state)
      );
      setTxt('kznNucleusSub', activeCand
        ? `${activeCand.strategyName} · ${activeCand.marketShort} (${activeCand.bestWindowId})${sm.ignoreWarningFilters ? ' · [Filtro de aviso ignorado]' : ''}`
        : (sm.stopReason || 'Estatística Determinística Local · Pronta'));

      const overrideBanner = document.getElementById('kznFilterOverrideBanner');
      if (overrideBanner) {
        const pov = sm.pendingFilterOverride;
        const warnAlert = sm.activeRiskWarning;
        if (sm.state === SESSION_STATES.AWAITING_FILTER_OVERRIDE && pov) {
          const top = pov.topCandidate;
          const retPct = top ? (Number(top.payoutRatio || 1.9) * 100).toFixed(0) : '—';
          const warnTxt = (pov.warningReasons || []).filter(Boolean).slice(0, 2).join(' · ');
          overrideBanner.style.display = '';
          overrideBanner.innerHTML = `
            <div class="kzn-override-head">
              <div class="kzn-override-title">⚠ Inconformidade detetada nos filtros (${esc(pov.profile)})</div>
              <span class="kzn-badge obs">Análise concluída · Aguardando decisão</span>
            </div>
            <div class="kzn-override-reason">${esc(pov.blockMsg)}${warnTxt && warnTxt !== pov.blockMsg ? `<br><small style="color:#fcd34d">${esc(warnTxt)}</small>` : ''}</div>
            ${top ? `
              <div class="kzn-override-meta">
                <span>🎯 Melhor candidata encontrada: <b>${esc(top.strategyName)}</b> (${esc(top.marketShort)})</span>
                <span>Win Rate: <b>${Number(top.winRate || 0).toFixed(1)}% (${top.totalOps || 0} ops)</b></span>
                <span>Retorno: <b>${retPct}%</b></span>
                <span>Score: <b>${Number(top.score || 0).toFixed(1)}</b></span>
                <span>Pool compatível: <b>${pov.fallbackPoolCount || 1}</b></span>
              </div>
            ` : ''}
            <div class="kzn-override-note">Se clicar em <b>Continuar</b>, o Kaizén irá realizar as operações normalmente com a análise acima, ignorando este filtro de aviso (preservando Stop Win/Loss e gestão de risco).</div>
            <div class="kzn-override-actions">
              <button type="button" class="btn primary" id="kznOverrideContinueBtn" onclick="window.KaizenEngine.confirmFilterOverride()">✅ Continuar e Operar</button>
              <button type="button" class="btn danger" id="kznOverrideRejectBtn" onclick="window.KaizenEngine.rejectFilterOverride()">✕ Recusar</button>
            </div>
          `;
        } else if (warnAlert && [SESSION_STATES.OPERATING, SESSION_STATES.RECOVERING, SESSION_STATES.PAUSED].includes(sm.state)) {
          const top = warnAlert.topCandidate;
          overrideBanner.style.display = '';
          overrideBanner.innerHTML = `
            <div class="kzn-override-head">
              <div class="kzn-override-title">⚠ Aviso Estatístico Não-Bloqueante (${esc(warnAlert.profile || sm.config.riskProfile)})</div>
              <span class="kzn-badge obs">Operando normalmente</span>
            </div>
            <div class="kzn-override-reason">${esc(warnAlert.message || 'Filtros estatísticos fora da zona ideal.')}${top ? ` — Ativo: <b>${esc(top.strategyName)}</b> (${esc(top.marketShort)} · Score ${Number(top.score || 0).toFixed(1)})` : ''}</div>
            <div class="kzn-override-actions">
              <button type="button" class="btn small" onclick="window.KaizenEngine.dismissRiskWarning()">✓ Ocultar aviso</button>
            </div>
          `;
        } else {
          overrideBanner.style.display = 'none';
          overrideBanner.innerHTML = '';
        }
      }

      const pauseBtn = document.getElementById('kznPauseBtn');
      const resumeBtn = document.getElementById('kznResumeBtn');
      const emgBtn = document.getElementById('kznEmergencyBtn');
      if (pauseBtn) pauseBtn.style.display = (sm.state === SESSION_STATES.OPERATING || sm.state === SESSION_STATES.RECOVERING) ? '' : 'none';
      if (resumeBtn) resumeBtn.style.display = sm.state === SESSION_STATES.PAUSED ? '' : 'none';
      if (emgBtn) emgBtn.disabled = !isActiveRun && cm.getOpenCount() === 0;

      this._populateGaleSelectors();
      this._renderStrategyPicker();
      this._renderRecoveryStrategyPicker();

      // KPIs Operacionais
      const plEl = document.getElementById('kznOpProfit');
      if (plEl) {
        plEl.textContent = `${rg.realizedProfit >= 0 ? '+' : '-'}$${Math.abs(rg.realizedProfit).toFixed(2)}`;
        plEl.className = `kzn-kpi-val ${rg.realizedProfit >= 0 ? 'profit' : 'loss'}`;
      }
      setTxt('kznOpWL', `${rg.wins}W / ${rg.losses}L (${winRate}%)`);
      setTxt('kznOpDD', `$${rg.maxDrawdown.toFixed(2)}`);
      setTxt('kznOpExposure', `$${cm.getCurrentExposure().toFixed(2)} (Stop $${rg.stopLoss.toFixed(2)})`);
      const activeStratEl = document.getElementById('kznOpActiveStrat');
      if (activeStratEl) {
        if (activeCand) {
          const av = window.KaizenRobotImages
            ? window.KaizenRobotImages.avatarHtml(activeCand.strategyId || activeCand.strategyName, activeCand.strategyName, 24)
            : '';
          activeStratEl.innerHTML = `<span style="display:inline-flex;align-items:center;gap:6px">${av}<span>${escapeHtml(activeCand.strategyName)} (${escapeHtml(activeCand.marketShort)})</span></span>`;
        } else {
          activeStratEl.textContent = 'Nenhuma';
        }
      }
      setTxt('kznOpPending', String(openList.length));

      // Status do Gale & Filtro de Estratégias no Hero
      const galePill = document.getElementById('kznGaleStatusPill');
      if (galePill) {
        const aiG = rg.getSelectedAiGale();
        const pCfg = rg._resolveParceledConfig();
        const typeNames = {
          none: 'Sem Martingale',
          classic: `Clássico (${sm.config.martingaleFactor}x)`,
          target_recovery: 'Recuperação Exata (Alvo)',
          accumulated_recovery: 'Acumulado + Lucro Alvo',
          parcels: `Parcelado (${pCfg.stages} etapas)`,
          fibonacci: 'Fibonacci',
          anti: 'Anti-Martingale',
          custom: 'Sequência Personalizada'
        };
        const mgLabel = aiG ? `${aiG.rule?.aiGenerated ? '✨' : '📚'} ${aiG.name}` : (typeNames[sm.config.martingaleType] || 'Ativo');
        if (sm.galeState?.active) {
          galePill.className = 'kzn-gale-status-pill';
          const stageTxt = pCfg.enabled ? ` · Etapa ${rg.recoveryWins || 0}/${pCfg.stages}` : '';
          galePill.textContent = `🛡 OPÇÃO B · Gale ${sm.galeState.galeLevel || rg.galeStep}${stageTxt}: ${sm.galeState.robotName} (${sm.galeState.marketShort}) · A recuperar $${rg.recoveryDebt.toFixed(2)}`;
        } else {
          galePill.className = 'kzn-gale-status-pill normal';
          galePill.textContent = sm.config.allowMartingale
            ? `⚖ Gale: ${mgLabel} (Retorno mín. Rec. ${Number(sm.config.minRecoveryReturnPct || 130).toFixed(0)}%)`
            : '🛡 Gale: Desativado';
        }
      }

      const stratPill = document.getElementById('kznStratFilterPill');
      if (stratPill) {
        const avail = this._getAvailableStrategiesForKaizen();
        const selCount = sm.config.strategySelectionMode === 'selected'
          ? avail.filter(s => (sm.config.selectedStrategyIds || []).includes(String(s.id))).length
          : avail.length;
        stratPill.textContent = sm.config.strategySelectionMode === 'selected'
          ? `🎯 Estratégias: ${selCount}/${avail.length} selecionadas`
          : `🎯 Estratégias: Todas (${avail.length})`;
      }

      // Aviso Martingale
      const mgWarn = document.getElementById('kznMgRiskNote');
      if (mgWarn) {
        const lastStep = mgCheck.steps[mgCheck.steps.length - 1];
        const aiG = rg.getSelectedAiGale();
        mgWarn.innerHTML = sm.config.allowMartingale
          ? `<b>🛡 Robô de Gale Opção B (${esc(aiG ? `${aiG.rule?.aiGenerated ? 'IA' : 'Lib'}: ${aiG.name}` : sm.config.martingaleType)} · Retorno mín. ${Number(sm.config.minRecoveryReturnPct || 130).toFixed(0)}%):</b> Na perda, seleciona o melhor robô acima do retorno mínimo e mantém o mesmo robô até recuperar. Degrau ${lastStep.step + 1} prevê exposição acumulada de <b>$${lastStep.cumulative.toFixed(2)}</b> (risco seq.: ${(lastStep.ruinProb * 100).toFixed(2)}%). ${mgCheck.warning ? `<span style="color:#fbbf24">${esc(mgCheck.warning)}</span>` : '<span style="color:#34d399">Dentro dos limites de segurança.</span>'}`
          : '<b>🛡 Martingale desativado:</b> Exposição linear com stake fixa segura. Escolha um tipo de Gale acima ou gere um com Kaizén IA.';
      }

      // Painel transparente de Recuperação (Opção B)
      const recPanel = document.getElementById('kznRecoveryPanel');
      if (recPanel) {
        recPanel.innerHTML = this._renderRecoveryPanel();
      }

      // Atualizar telemetria (bancas, SMS ao vivo, pipeline neon e gráfico compacto)
      this.updateLiveTelemetry();

      // Tabs ativas (dentro do painel recolhível)
      document.querySelectorAll('.kzn-tab-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.kznTab === this.activeDetailTab);
      });

      const tabBody = document.getElementById('kznDetailTabBody');
      if (tabBody) {
        if (this.activeDetailTab === 'intelligence') tabBody.innerHTML = this._renderIntelligenceTab();
        else if (this.activeDetailTab === 'timeline') tabBody.innerHTML = this._renderTimelineTab(openList);
        else if (this.activeDetailTab === 'reports') tabBody.innerHTML = this._renderReportsTab();
        else tabBody.innerHTML = this._renderReplayTab();
      }
    },

    _renderRecoveryPanel() {
      const sm = this.manager;
      const rg = sm.riskGuardian;
      const gs = sm.galeState || {};
      const rep = sm.recoveryReport || { minRecoveryReturnPct: sm.config.minRecoveryReturnPct || 130, eligible: [], pendingMinReturn: [], rejected: [] };
      const minRet = Number(rep.minRecoveryReturnPct || sm.config.minRecoveryReturnPct || 130);

      if (!gs.active && !rep.eligible?.length && !rep.pendingMinReturn?.length && !rep.rejected?.length) {
        return `
          <div class="kzn-rec-head">
            <span>🛡 Motor de Recuperação (Opção B)</span>
            <span class="kzn-badge ok">Retorno mín. ≥ ${minRet.toFixed(0)}% (${(minRet / 100).toFixed(2)}x)</span>
          </div>
          <div class="kzn-rec-sub">Inicie o Kaizén para auditar os robôs elegíveis, pendentes na recuperação e rejeitados.</div>
        `;
      }

      const pctProgress = gs.active && gs.initialDebt > 0
        ? Math.max(0, Math.min(100, Math.round(((gs.initialDebt - Math.max(0, rg.recoveryDebt)) / gs.initialDebt) * 100)))
        : 0;

      const pCfg = rg._resolveParceledConfig();
      const activeBlock = gs.active ? `
        <div class="kzn-rec-active">
          <div class="kzn-rec-active-top">
            <div>
              <span class="kzn-badge obs">${gs.lockedPermanent ? `🔒 GALE ${gs.galeLevel || rg.galeStep} TRAVADO` : `🛡 GALE ${gs.galeLevel || rg.galeStep} ATIVO`}</span>
              ${pCfg.enabled ? `<span class="kzn-badge ok" style="margin-left:4px">Etapa ${rg.recoveryWins || 0}/${pCfg.stages}</span>` : ''}
              <b style="margin-left:6px;color:#f8fafc">${esc(gs.robotName)} · ${esc(gs.marketShort)}</b>
            </div>
            <b style="color:#fbbf24">Dívida: $${Number(rg.recoveryDebt || 0).toFixed(2)}</b>
          </div>
          <div class="kzn-rec-metrics">
            <span>Retorno: <b>${Number(gs.returnPct || (gs.payoutRatio * 100) || 0).toFixed(1)}% (${Number(gs.payoutRatio || 0).toFixed(2)}x)</b></span>
            <span>Win Rate: <b>${Number(gs.winRate || 0).toFixed(1)}% (${gs.totalOps || 0} ops)</b></span>
            <span>Seq. Perdas Máx/Rec: <b>${gs.maxLossStreak || 0}L / ${gs.recentLossStreak || 0}L</b></span>
            <span>Progresso: <b>${pctProgress}%</b></span>
            <span>Modo Rec.: <b>${sm.config.recoverySelectionMode === 'manual' ? 'Manual' : 'Automático'}</b></span>
          </div>
          <div class="kzn-rec-progress"><div style="width:${pctProgress}%"></div></div>
          <div class="kzn-rec-reason"><b>Motivo da seleção:</b> ${esc(gs.reason || 'Melhor candidato holístico acima do retorno mínimo.')}</div>
        </div>
      ` : `
        <div class="kzn-rec-standby">
          <span>⚖ Em modo normal (${sm.config.recoverySelectionMode === 'manual' ? 'Seleção Manual' : 'Seleção Auto'}) · Candidato #1 preparado para recuperação: <b>${rep.bestCandidate ? `${esc(rep.bestCandidate.strategyName)} (${esc(rep.bestCandidate.marketShort)} · ${Number(rep.bestCandidate.returnPct).toFixed(0)}%)` : 'Nenhum elegível com os filtros atuais'}</b></span>
        </div>
      `;

      const pendChips = (rep.pendingMinReturn || []).slice(0, 6).map(p =>
        `<span class="kzn-rec-chip pend" title="${esc(p.recoveryReason)}">⏸ ${esc(p.strategyName)} (${esc(p.marketShort)} · ${Number(p.returnPct).toFixed(1)}%) — PENDENTE NA RECUPERAÇÃO</span>`
      ).join('');
      const rejChips = (rep.rejected || []).slice(0, 4).map(r =>
        `<span class="kzn-rec-chip rej" title="${esc(r.recoveryReason)}">✗ ${esc(r.strategyName)} (${esc(r.marketShort)}) — ${esc(r.recoveryReason)}</span>`
      ).join('');

      return `
        <div class="kzn-rec-head">
          <span>🛡 Transparência do Motor de Recuperação (12 Critérios · ${esc(sm.config.riskProfile || 'Equilibrado')})</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <span class="kzn-badge ok">Elegíveis: ${(rep.eligible || []).length}</span>
            <span class="kzn-badge pend">Pendentes (&lt;${minRet.toFixed(0)}%): ${(rep.pendingMinReturn || []).length}</span>
            <span class="kzn-badge rej">Rejeitados: ${(rep.rejected || []).length}</span>
          </div>
        </div>
        ${activeBlock}
        ${(pendChips || rejChips) ? `<div class="kzn-rec-chips">${pendChips}${rejChips}</div>` : ''}
      `;
    },

    _getAvailableStrategiesForKaizen() {
      const list = Array.isArray(window.state?.strategies) ? window.state.strategies : [];
      return list.filter(s => {
        if (!s || s.deleted) return false;
        if (typeof window.isStrategyLockedForUser === 'function' && window.isStrategyLockedForUser(s)) return false;
        return true;
      });
    },

    _populateGaleSelectors() {
      const c = this.manager.config;
      const um = window.UniversalMartingale;
      const libMethods = um?.library ? um.library.getAll() : [];
      const libIds = new Set(libMethods.map(m => String(m.id)));
      const gales = (Array.isArray(window.state?.kaizenGales) ? window.state.kaizenGales : []).filter(g => g && !libIds.has(String(g.id)));
      const curVal = (c.martingaleType && c.martingaleType !== 'strategy') ? c.martingaleType : 'none';
      const buildOptions = () => `
        <optgroup label="Métodos de Martingale">
          <option value="none">🚫 Sem Martingale (Stake Fixa)</option>
          <option value="classic">📈 Clássico (Multiplicador)</option>
          <option value="target_recovery">🎯 Recuperação Exata (Payout)</option>
          <option value="accumulated_recovery">💰 Acumulado + Lucro Alvo</option>
          <option value="parcels">⚖ Parcelado (Dividir Perda em N Etapas)</option>
          <option value="fibonacci">🌀 Fibonacci (1, 1, 2, 3, 5...)</option>
          <option value="anti">🔥 Anti-Martingale (Soros)</option>
          <option value="custom">⚙ Sequência Personalizada</option>
        </optgroup>
        ${libMethods.length ? `
          <optgroup label="📚 Biblioteca Universal de Martingale">
            ${libMethods.map(m => `<option value="lib:${esc(m.id)}">${m.aiGenerated ? '✨ ' : (m.type === 'parceled' ? '⚖ ' : '📘 ')}${esc(m.name)}</option>`).join('')}
          </optgroup>
        ` : ''}
        ${gales.length ? `
          <optgroup label="✨ Gales Kaizén IA">
            ${gales.map(g => `<option value="ai:${esc(g.id)}">✨ ${esc(g.name)}</option>`).join('')}
          </optgroup>
        ` : ''}
      `;
      ['kznHeroMgTypeSelect', 'kznMgTypeSelect'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.innerHTML = buildOptions();
        let targetVal = curVal;
        if (!Array.from(el.options || []).some(o => o.value === targetVal) && curVal.startsWith('ai:')) {
          const altLib = `lib:${curVal.slice(3)}`;
          if (Array.from(el.options || []).some(o => o.value === altLib)) targetVal = altLib;
        }
        el.value = Array.from(el.options || []).some(o => o.value === targetVal) ? targetVal : 'none';
      });
      const curStages = [2, 3, 4].includes(Math.round(Number(c.martingaleStages))) ? Math.round(Number(c.martingaleStages)) : 2;
      ['kznHeroMgStagesSelect', 'kznMgStagesSelect'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = String(curStages);
      });
      const isParcels = curVal === 'parcels';
      const heroStagesEl = document.getElementById('kznHeroMgStagesSelect');
      if (heroStagesEl) heroStagesEl.style.display = isParcels ? '' : 'none';
      const cfgStagesWrap = document.getElementById('kznMgStagesWrap');
      if (cfgStagesWrap) cfgStagesWrap.style.display = isParcels ? 'flex' : 'none';
      const delBtn = document.getElementById('kznDeleteGaleBtn');
      if (delBtn) {
        const targetId = curVal.startsWith('ai:') ? curVal.slice(3) : (curVal.startsWith('lib:') ? curVal.slice(4) : null);
        const libTarget = targetId ? libMethods.find(m => m.id === targetId) : null;
        const isDeletable = Boolean(targetId && ((libTarget && !libTarget.builtin) || gales.some(g => g.id === targetId)));
        delBtn.style.display = isDeletable ? '' : 'none';
      }
      const seqWrap = document.getElementById('kznMgSeqWrap');
      if (seqWrap) seqWrap.style.display = curVal === 'custom' ? '' : 'none';
      const toggleEl = document.getElementById('kznMartingaleToggle');
      if (toggleEl) toggleEl.checked = curVal !== 'none';
    },

    _renderStrategyPicker() {
      const grid = document.getElementById('kznStratPickerGrid');
      const modeSel = document.getElementById('kznStratSelMode');
      if (modeSel) modeSel.value = this.manager.config.strategySelectionMode || 'all';
      if (!grid) return;

      const list = this._getAvailableStrategiesForKaizen();
      const mode = this.manager.config.strategySelectionMode || 'all';
      const selSet = new Set((this.manager.config.selectedStrategyIds || []).map(String));

      grid.innerHTML = list.length ? list.map(s => {
        const id = String(s.id || '');
        const checked = mode === 'all' ? true : selSet.has(id);
        const icon = typeof window.isAiGeneratedStrategy === 'function' && window.isAiGeneratedStrategy(s) ? '✨' : (s.hybrid || s.type === 'hybrid' ? '⚡' : '🤖');
        const cType = s.contract?.type || (s.hybrid ? 'HYBRID' : 'CUSTOM');
        return `
          <label class="kzn-strat-chk" title="${esc(s.name)}">
            <input type="checkbox" ${checked ? 'checked' : ''} onchange="window.KaizenEngine.toggleStrategySelection('${esc(id)}', this.checked)">
            <span>${icon} ${esc(s.name)}</span>
            <small>${esc(cType)}</small>
          </label>
        `;
      }).join('') : '<div class="notice">Nenhuma estratégia disponível.</div>';
    },

    _renderRecoveryStrategyPicker() {
      const grid = document.getElementById('kznRecoveryPickerGrid');
      const modeSel = document.getElementById('kznRecoverySelMode');
      const manualWrap = document.getElementById('kznRecoveryManualControls');
      const cfg = this.manager.config;
      const mode = cfg.recoverySelectionMode === 'manual' ? 'manual' : 'auto';
      if (modeSel) modeSel.value = mode;
      if (manualWrap) manualWrap.style.display = mode === 'manual' ? '' : 'none';
      if (!grid) return;

      const list = this._getAvailableStrategiesForKaizen();
      const q = String(this.recoverySearchQuery || '').trim().toLowerCase();
      const filtered = q
        ? list.filter(s => String(s.name || '').toLowerCase().includes(q) || String(s.contract?.type || '').toLowerCase().includes(q))
        : list;
      const selSet = new Set((cfg.recoverySelectedStrategyIds || []).map(String));
      const rep = this.manager.recoveryReport || { eligible: [], pendingMinReturn: [], rejected: [] };

      const findRecInfo = sid => {
        const el = (rep.eligible || []).find(x => String(x.strategyId) === sid);
        if (el) return { cls: 'ok', label: 'APROVADA P/ RECUPERAÇÃO', meta: `${Number(el.returnPct || 0).toFixed(0)}% · WR ${el.winRate}% (${el.totalOps} ops)` };
        const pd = (rep.pendingMinReturn || []).find(x => String(x.strategyId) === sid);
        if (pd) return { cls: 'pend', label: 'PENDENTE NA RECUPERAÇÃO', meta: `${Number(pd.returnPct || 0).toFixed(0)}% < mín. ${Number(cfg.minRecoveryReturnPct || 130).toFixed(0)}%` };
        const rj = (rep.rejected || []).find(x => String(x.strategyId) === sid);
        if (rj) return { cls: 'rej', label: 'REJEITADA NA RECUPERAÇÃO', meta: rj.recoveryReason || 'Critérios não atingidos' };
        return { cls: 'obs', label: 'AGUARDANDO AUDITORIA', meta: sContractLabel(list.find(x => String(x.id) === sid)) };
      };
      const sContractLabel = st => {
        if (!st) return '';
        const pr = resolvePayoutRatioLocal(st, st.market || 'R_100', st.contract);
        return `Ret. est. ${(pr * 100).toFixed(0)}%`;
      };

      grid.innerHTML = filtered.length ? filtered.map(s => {
        const id = String(s.id || '');
        const checked = mode === 'auto' ? true : selSet.has(id);
        const info = findRecInfo(id);
        return `
          <label class="kzn-strat-chk kzn-rec-chk" title="${esc(info.meta)}">
            <input type="checkbox" ${checked ? 'checked' : ''} onchange="window.KaizenEngine.toggleRecoveryStrategySelection('${esc(id)}', this.checked)">
            <span style="min-width:0;flex:1">
              <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.name)}</div>
              <small style="display:block;color:#94a3b8;font-size:9.5px">${esc(info.meta)}</small>
            </span>
            <span class="kzn-badge ${info.cls}" style="margin-left:0;font-size:9px;flex-shrink:0">${esc(info.label)}</span>
          </label>
        `;
      }).join('') : '<div class="notice">Nenhuma estratégia encontrada com esse filtro.</div>';
    },

    _syncFormValues() {
      const c = this.manager.config;
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
      setVal('kznModeSelect', c.mode);
      setVal('kznProfileSelect', c.riskProfile);
      setVal('kznBudgetInput', c.budget);
      setVal('kznStopWinInput', c.stopWin);
      setVal('kznStopLossInput', c.stopLoss);
      setVal('kznMaxTimeInput', c.maxDurationMin);
      setVal('kznMaxOpsInput', c.maxOps);
      setVal('kznMaxLossesInput', c.maxConsecutiveLosses);
      setVal('kznMaxConcurrentInput', c.maxConcurrentOps);
      setVal('kznBaseStakeInput', c.baseStake);
      setVal('kznMaxStakeInput', c.maxStake);
      setVal('kznMaxExposureInput', c.maxExposure);
      setVal('kznMgFactorInput', c.martingaleFactor);
      setVal('kznMgSequenceInput', c.martingaleSequence || '1, 2, 4, 8');
      setVal('kznMinRecoveryReturnInput', c.minRecoveryReturnPct || 130);
      setVal('kznRecoverySelMode', c.recoverySelectionMode === 'manual' ? 'manual' : 'auto');
      this._populateGaleSelectors();
      this._renderStrategyPicker();
      this._renderRecoveryStrategyPicker();
    },

    _buildStaticShell() {
      return `
        <div id="kznCommandShell" class="kzn-shell" data-kzn-state="idle">
          <!-- A. HEADER + B. VISUAL AI NUCLEUS -->
          <div class="kzn-hero">
            <div class="kzn-nucleus-wrap">
              <div class="kzn-nucleus-ring kzn-ring-1"></div>
              <div class="kzn-nucleus-ring kzn-ring-2"></div>
              <div class="kzn-nucleus-core">
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M12 2L14.8 8.2L21 11L14.8 13.8L12 20L9.2 13.8L3 11L9.2 8.2L12 2Z" stroke="currentColor" stroke-width="1.6" fill="rgba(56,189,248,.18)" stroke-linejoin="round"/>
                  <circle cx="12" cy="11" r="2.2" fill="currentColor"/>
                </svg>
              </div>
            </div>
            <div class="kzn-hero-info">
              <div class="kzn-badges">
                <span class="kzn-pill-brand">🛰 KAIZÉN AUTONOMOUS</span>
                <span class="kzn-pill-state" id="kznHeaderStatusBadge">IDLE</span>
                <span class="kzn-pill-mode" id="kznHeaderModeBadge">🎮 MODO VIRTUAL</span>
              </div>
              <h2>Centro de Comando Estatístico Autónomo</h2>
              <div class="kzn-hero-sub" id="kznNucleusStatusLabel">IDLE</div>
              <div class="kzn-hero-desc" id="kznNucleusSub">Validação 3 etapas (50% Descoberta · 30% OOS · 20% Recente) · Sem LLM externo.</div>
              <div class="kzn-hero-gale-bar">
                <span id="kznGaleStatusPill" class="kzn-gale-status-pill normal">🛡 Gale: Desativado</span>
                <button type="button" id="kznStratFilterPill" class="kzn-gale-status-pill normal" style="cursor:pointer" onclick="window.KaizenEngine.focusStrategySelector()">🎯 Estratégias: Todas</button>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;align-items:flex-end">
              <div class="kzn-controls">
                <button type="button" class="btn" id="kznPauseBtn" onclick="window.KaizenEngine.uiPause()" style="display:none">⏸ PAUSAR</button>
                <button type="button" class="btn primary" id="kznResumeBtn" onclick="window.KaizenEngine.uiResume()" style="display:none">▶ RETOMAR</button>
                <button type="button" class="btn danger kzn-emg-btn" id="kznEmergencyBtn" onclick="window.KaizenEngine.uiEmergency()" disabled>🚨 EMERGÊNCIA</button>
              </div>
              <div class="kzn-hero-gale-bar" style="margin-top:0">
                <select id="kznHeroMgTypeSelect" class="kzn-hero-gale-select" title="Escolha o tipo de Martingale / Gale" onchange="window.KaizenEngine.onGaleTypeChange(this.value)"></select>
                <select id="kznHeroMgStagesSelect" class="kzn-hero-gale-select" style="display:none;min-width:110px" title="Etapas do Martingale Parcelado" onchange="window.KaizenEngine.onGaleStagesChange(this.value)">
                  <option value="2">2 etapas</option>
                  <option value="3">3 etapas</option>
                  <option value="4">4 etapas</option>
                </select>
                <button type="button" class="btn small" id="kznGenerateGaleAiBtn" onclick="window.KaizenEngine.openGaleAiModal()">✨ Gerar Gale IA</button>
                <button type="button" class="btn small" id="kznUniversalLibBtn" onclick="window.openModal&&window.openModal('universalMgModal')" title="Abrir Biblioteca &amp; Criador Universal de Martingale">📚 Biblioteca</button>
                <button type="button" class="btn small danger" id="kznDeleteGaleBtn" style="display:none" title="Mover Gale selecionado para a Lixeira" onclick="window.KaizenEngine.deleteSelectedGale()">🗑</button>
              </div>
            </div>
          </div>

          <!-- BANNER DE INCONFORMIDADE NOS FILTROS (CONTINUAR / RECUSAR) -->
          <div id="kznFilterOverrideBanner" class="kzn-override-banner" style="display:none"></div>

          <!-- BANCAS AO VIVO (DERIV REAL/DEMO & VIRTUAL) -->
          <div class="kzn-bankroll-strip">
            <div class="kzn-bal-card">
              <div class="kzn-bal-head">
                <span>💼 Banca Deriv (Real / Demo PAT)</span>
                <span class="kzn-bal-tag">API CONECTADA</span>
              </div>
              <b id="kznRealBankroll" class="kzn-bal-val off">Não ligada</b>
              <small id="kznRealBankrollSub">Ligue o seu PAT na aba 🔌 API &amp; Conta para operar/ver saldo Deriv</small>
            </div>
            <div class="kzn-bal-card">
              <div class="kzn-bal-head">
                <span>🎮 Banca Virtual (Sessão Kaizén)</span>
                <span class="kzn-bal-tag virtual">SIMULAÇÃO</span>
              </div>
              <b id="kznVirtualBankroll" class="kzn-bal-val">$50.00</b>
              <small id="kznVirtualBankrollSub">Orçamento: $50.00 · Terminal Virtual: $0.00</small>
            </div>
          </div>

          <!-- KPIs OPERACIONAIS -->
          <div class="kzn-kpi-grid">
            <div class="kzn-kpi-card"><span>P/L Sessão</span><b id="kznOpProfit" class="kzn-kpi-val">$0.00</b></div>
            <div class="kzn-kpi-card"><span>W / L &amp; Win Rate</span><b id="kznOpWL">0W / 0L (0.0%)</b></div>
            <div class="kzn-kpi-card"><span>Drawdown Máx.</span><b id="kznOpDD" class="loss">$0.00</b></div>
            <div class="kzn-kpi-card"><span>Exposição Atual</span><b id="kznOpExposure">$0.00 / $6.00</b></div>
            <div class="kzn-kpi-card"><span>Estratégia &amp; Mercado</span><b id="kznOpActiveStrat">Nenhuma</b></div>
            <div class="kzn-kpi-card"><span>Contratos Abertos</span><b id="kznOpPending">0</b></div>
          </div>

          <!-- PAINEL DE SMS AO VIVO (ESTILO HÍBRIDA DASH) + GRÁFICO COMPACTO AUTO-SINCRONIZADO -->
          <div class="kzn-live-grid">
            <div class="kzn-sms-panel">
              <div class="kzn-live-head">
                <span>📡 MONITOR DE ATIVIDADE &amp; SMS AO VIVO</span>
                <small>Fluxo em tempo real</small>
              </div>
              <div class="h-robot-status-box kzn-sms-box" id="kznStatusBox">
                <span class="h-robot-status-dot" id="kznStatusDot"></span>
                <span id="kznLiveSmsText">⚪ Kaizén em espera. Use a esfera flutuante START para auditar e operar.</span>
              </div>
              <div class="h-flow-wrapper kzn-flow-strip">
                <div class="h-flow-module normal" id="kznFlowAnalisar"><div class="h-module-icon">◉</div><span class="h-module-label">Analisar</span></div>
                <div class="h-ecg-connector" id="kznEcg1"><svg class="h-ecg-svg" viewBox="0 0 100 32" preserveAspectRatio="none"><path class="h-ecg-track" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/><path class="h-ecg-pulse" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/></svg></div>
                <div class="h-flow-module normal" id="kznFlowCondicao"><div class="h-module-icon">◇</div><span class="h-module-label">Condição</span></div>
                <div class="h-ecg-connector" id="kznEcg2"><svg class="h-ecg-svg" viewBox="0 0 100 32" preserveAspectRatio="none"><path class="h-ecg-track" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/><path class="h-ecg-pulse" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/></svg></div>
                <div class="h-flow-module normal" id="kznFlowSinal"><div class="h-module-icon">◆</div><span class="h-module-label">Sinal</span></div>
                <div class="h-ecg-connector" id="kznEcg3"><svg class="h-ecg-svg" viewBox="0 0 100 32" preserveAspectRatio="none"><path class="h-ecg-track" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/><path class="h-ecg-pulse" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/></svg></div>
                <div class="h-flow-module normal" id="kznFlowEntrada"><div class="h-module-icon">▣</div><span class="h-module-label">Entrada</span></div>
                <div class="h-ecg-connector" id="kznEcg4"><svg class="h-ecg-svg" viewBox="0 0 100 32" preserveAspectRatio="none"><path class="h-ecg-track" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/><path class="h-ecg-pulse" d="M 0 16 L 18 16 L 36 16 L 42 22 L 48 4 L 54 28 L 60 16 L 100 16"/></svg></div>
                <div class="h-flow-module normal" id="kznFlowCooldown"><div class="h-module-icon">⏳</div><span class="h-module-label">Cooldown</span></div>
              </div>
              <div id="kznSmsFeed" class="kzn-sms-feed"></div>
            </div>

            <div class="kzn-mini-chart-card">
              <div class="kzn-mini-head">
                <div class="kzn-mini-title-wrap">
                  <span class="h-mkt-dot"></span>
                  <b id="kznChartRobot">Pré-visualização</b>
                  <span class="kzn-mini-badge" id="kznChartMarket">V100(1s)</span>
                  <span class="kzn-mini-badge ctr" id="kznChartContract">AUTO</span>
                </div>
                <div class="kzn-mini-live-val">
                  <span id="kznChartPrice">—</span>
                  <b id="kznChartDigit">—</b>
                </div>
              </div>
              <div class="kzn-mini-chart-box">
                <div id="kznChartBars" class="kzn-mini-bars"></div>
                <div id="kznChartAxis" class="h-digits-axis"></div>
              </div>
              <div id="kznChartTicksRow" class="h-ticks-row"></div>
              <div class="h-card-result-row" style="margin-top:6px">
                <span id="kznChartLastRes">Sem operações ainda</span>
                <span id="kznChartPL" style="font-weight:800">$0.00 (0)</span>
              </div>
            </div>
          </div>

          <!-- TRANSPARÊNCIA DO MOTOR DE RECUPERAÇÃO (OPÇÃO B) -->
          <div id="kznRecoveryPanel" class="kzn-recovery-panel"></div>

          <!-- C. CONFIGURAÇÃO DE RISCO, MARTINGALE & ESTRATÉGIAS (COMPRIMIDA POR PADRÃO) -->
          <details class="kzn-config-panel" id="kznConfigAccordion">
            <summary><span>⚙ Configuração de Execução &amp; Guardião de Risco</span><small class="kzn-acc-hint">Clique para expandir</small></summary>
            <div class="kzn-config-grid">
              <div class="field"><label>Modo</label><select id="kznModeSelect" onchange="window.KaizenEngine.onFormChanged()"><option value="virtual">🎮 Virtual (Ticks Reais)</option><option value="real">⚡ REAL (Conta Deriv Ligada)</option></select></div>
              <div class="field"><label>Perfil de Risco</label><select id="kznProfileSelect" onchange="window.KaizenEngine.onFormChanged()"><option value="Conservador">🛡 Conservador</option><option value="Equilibrado" selected>⚖ Equilibrado</option><option value="Agressivo">🔥 Agressivo</option></select></div>
              <div class="field"><label>Orçamento Sessão ($)</label><input id="kznBudgetInput" type="number" min="1" step="1" value="50" oninput="window.KaizenEngine.onFormChanged()"></div>
              <div class="field"><label>Stop Win ($)</label><input id="kznStopWinInput" type="number" min="0.35" step="0.5" value="10"></div>
              <div class="field"><label>Stop Loss ($)</label><input id="kznStopLossInput" type="number" min="0.35" step="0.5" value="10"></div>
              <div class="field"><label>Tempo Máx. (min)</label><input id="kznMaxTimeInput" type="number" min="1" step="1" value="30"></div>
              <div class="field"><label>Máx. Operações</label><input id="kznMaxOpsInput" type="number" min="1" step="1" value="40"></div>
              <div class="field"><label>Máx. Perdas Seq.</label><input id="kznMaxLossesInput" type="number" min="1" step="1" value="5"></div>
              <div class="field"><label>Simultâneas Máx.</label><input id="kznMaxConcurrentInput" type="number" min="1" max="3" step="1" value="1"></div>
              <div class="field"><label>Stake Base ($)</label><input id="kznBaseStakeInput" type="number" min="0.35" step="0.05" value="0.50" oninput="window.KaizenEngine.onFormChanged()"></div>
              <div class="field"><label>Stake Máxima ($, 0=ilimitado)</label><input id="kznMaxStakeInput" type="number" min="0" step="0.5" value="0"></div>
              <div class="field"><label>Exposição Máx. ($)</label><input id="kznMaxExposureInput" type="number" min="0.35" step="0.5" value="6.00"></div>
            </div>
            <div class="kzn-mg-row">
              <div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
                  <input type="checkbox" id="kznMartingaleToggle" onchange="window.KaizenEngine.onMartingaleToggle(this.checked)">
                  <span>Ativar Robô de Gale na Perda</span>
                </label>
                <div style="display:flex;align-items:center;gap:6px">
                  <label style="font-size:11px;color:var(--muted)">Tipo de Gale:</label>
                  <select id="kznMgTypeSelect" onchange="window.KaizenEngine.onGaleTypeChange(this.value)" style="min-width:190px"></select>
                </div>
              </div>
              <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px">
                <div style="display:flex;align-items:center;gap:6px">
                  <label style="font-size:11px;color:var(--muted)">Retorno Mín. Rec. (%):</label>
                  <input id="kznMinRecoveryReturnInput" type="number" min="101" max="500" step="1" value="130" style="width:78px" title="Sugerido: 130% (≥1.30x)" oninput="window.KaizenEngine.onFormChanged()">
                  <small style="font-size:10px;color:#38bdf8;font-weight:700">Sugerido: 130%</small>
                </div>
                <div style="display:flex;align-items:center;gap:6px">
                  <label style="font-size:11px;color:var(--muted)">Fator:</label>
                  <input id="kznMgFactorInput" type="number" min="1.05" step="0.1" value="2.0" style="width:74px" oninput="window.KaizenEngine.onFormChanged()">
                </div>
                <div id="kznMgStagesWrap" style="display:none;align-items:center;gap:6px">
                  <label style="font-size:11px;color:var(--muted)">Etapas Parcelado:</label>
                  <select id="kznMgStagesSelect" onchange="window.KaizenEngine.onGaleStagesChange(this.value)" style="width:110px">
                    <option value="2">2 etapas</option>
                    <option value="3">3 etapas</option>
                    <option value="4">4 etapas</option>
                  </select>
                </div>
                <div id="kznMgSeqWrap" style="display:none;align-items:center;gap:6px">
                  <label style="font-size:11px;color:var(--muted)">Sequência:</label>
                  <input id="kznMgSequenceInput" type="text" value="1, 2, 4, 8" style="width:120px" oninput="window.KaizenEngine.onFormChanged()">
                </div>
                <button type="button" class="btn small" onclick="window.KaizenEngine.openGaleAiModal()">✨ Gerar Gale IA</button>
              </div>
            </div>
            <div id="kznMgRiskNote" class="notice" style="margin-top:8px"></div>

            <!-- SELEÇÃO DE ESTRATÉGIAS EM ANÁLISE -->
            <div class="kzn-strat-picker" id="kznStratPickerSection">
              <div class="kzn-strat-picker-head">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
                  <b style="font-size:12.5px;color:#e2e8f0">🎯 Estratégias em Análise &amp; Operação</b>
                  <select id="kznStratSelMode" onchange="window.KaizenEngine.onStrategySelectionModeChange(this.value)" style="padding:4px 8px;font-size:11.5px">
                    <option value="all">Todas as estratégias disponíveis</option>
                    <option value="selected">Apenas estratégias selecionadas</option>
                  </select>
                </div>
                <div style="display:flex;gap:6px">
                  <button type="button" class="btn small" onclick="window.KaizenEngine.selectAllStrategies(true)">☑ Marcar Todas</button>
                  <button type="button" class="btn small" onclick="window.KaizenEngine.selectAllStrategies(false)">☐ Desmarcar Todas</button>
                </div>
              </div>
              <div id="kznStratPickerGrid" class="kzn-strat-grid"></div>
            </div>

            <!-- SELEÇÃO DE ROBÔS PARA RECUPERAÇÃO (AUTO vs MANUAL) -->
            <div class="kzn-strat-picker" id="kznRecoveryPickerSection">
              <div class="kzn-strat-picker-head">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
                  <b style="font-size:12.5px;color:#e2e8f0">🛡 Seleção de Robôs na Recuperação (Martingale)</b>
                  <select id="kznRecoverySelMode" onchange="window.KaizenEngine.onRecoverySelectionModeChange(this.value)" style="padding:4px 8px;font-size:11.5px">
                    <option value="auto">🤖 Automático (todos os robôs elegíveis)</option>
                    <option value="manual">🎯 Manual (escolher robôs p/ recuperação)</option>
                  </select>
                </div>
                <small style="font-size:10.5px;color:#94a3b8">Nunca ignora retorno mínimo, compatibilidade nem gestão de risco</small>
              </div>
              <div id="kznRecoveryManualControls" style="display:none">
                <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:8px">
                  <input id="kznRecoverySearchInput" type="search" placeholder="🔎 Filtrar robô para recuperação..." oninput="window.KaizenEngine.onRecoverySearchChange(this.value)" style="flex:1;min-width:190px;padding:6px 10px;font-size:11.5px;border-radius:8px;background:#070e10;border:1px solid #1d383d;color:#ebfff8">
                  <div style="display:flex;gap:6px">
                    <button type="button" class="btn small" onclick="window.KaizenEngine.selectAllRecoveryStrategies(true)">☑ Marcar Todas</button>
                    <button type="button" class="btn small" onclick="window.KaizenEngine.selectAllRecoveryStrategies(false)">☐ Desmarcar Todas</button>
                  </div>
                </div>
                <div id="kznRecoveryPickerGrid" class="kzn-strat-grid"></div>
              </div>
            </div>
          </details>

          <!-- ABAS DETALHADAS COMPRIMIDAS POR PADRÃO -->
          <details class="kzn-details-panel" id="kznDetailsAccordion">
            <summary><span>🧠 Inteligência, Operações, Relatórios &amp; Replay</span><small class="kzn-acc-hint">Clique para expandir</small></summary>
            <div class="kzn-tabs" style="margin-top:12px">
              <button type="button" class="kzn-tab-btn active" data-kzn-tab="intelligence" onclick="window.KaizenEngine.setDetailTab('intelligence')">🧠 Inteligência &amp; Ranking</button>
              <button type="button" class="kzn-tab-btn" data-kzn-tab="timeline" onclick="window.KaizenEngine.setDetailTab('timeline')">📡 Operações &amp; Atividade</button>
              <button type="button" class="kzn-tab-btn" data-kzn-tab="reports" onclick="window.KaizenEngine.setDetailTab('reports')">📊 Relatórios Guardados</button>
              <button type="button" class="kzn-tab-btn" data-kzn-tab="replay" onclick="window.KaizenEngine.setDetailTab('replay')">🎞 Replay de Sessão</button>
            </div>
            <div id="kznDetailTabBody" class="kzn-tab-body" style="margin-top:10px"></div>
          </details>
        </div>
      `;
    },

    onFormChanged() {
      const cfg = this.readFormConfig();
      this.manager.updateConfig(cfg);
      this.savePrefsToState();
      this.updateBankrollsUI();
    },

    onMartingaleToggle(checked) {
      const cur = this.manager.config.martingaleType || 'none';
      const next = checked ? (cur === 'none' ? 'classic' : cur) : 'none';
      this.onGaleTypeChange(next);
    },

    onGaleTypeChange(val) {
      const raw = String(val || 'none');
      const next = raw === 'strategy' ? 'none' : raw;
      this.manager.updateConfig({
        martingaleType: next,
        allowMartingale: next !== 'none',
        martingaleAiId: next.startsWith('ai:') ? next.slice(3) : (next.startsWith('lib:') ? next.slice(4) : null),
        martingaleLibraryId: next.startsWith('lib:') ? next.slice(4) : (next.startsWith('ai:') ? next.slice(3) : null)
      });
      this._populateGaleSelectors();
      this.savePrefsToState();
    },

    onGaleStagesChange(val) {
      const raw = Math.round(Number(val));
      const stages = [2, 3, 4].includes(raw) ? raw : 2;
      this.manager.updateConfig({ martingaleStages: stages });
      this._populateGaleSelectors();
      this.savePrefsToState();
    },

    focusStrategySelector() {
      const acc = document.getElementById('kznConfigAccordion');
      if (acc) {
        acc.open = true;
        const sec = document.getElementById('kznStratPickerSection');
        if (sec && typeof sec.scrollIntoView === 'function') {
          try { sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
        }
      }
    },

    onStrategySelectionModeChange(mode) {
      const m = mode === 'selected' ? 'selected' : 'all';
      let ids = Array.isArray(this.manager.config.selectedStrategyIds) ? this.manager.config.selectedStrategyIds.slice() : [];
      if (m === 'selected' && !ids.length) {
        ids = this._getAvailableStrategiesForKaizen().map(s => String(s.id));
      }
      this.manager.updateConfig({ strategySelectionMode: m, selectedStrategyIds: ids });
      this.savePrefsToState();
    },

    selectAllStrategies(markAll) {
      const avail = this._getAvailableStrategiesForKaizen().map(s => String(s.id));
      if (markAll) {
        this.manager.updateConfig({ strategySelectionMode: 'all', selectedStrategyIds: avail });
      } else {
        this.manager.updateConfig({ strategySelectionMode: 'selected', selectedStrategyIds: [] });
      }
      this.savePrefsToState();
    },

    toggleStrategySelection(stratId, checked) {
      const id = String(stratId);
      const avail = this._getAvailableStrategiesForKaizen().map(s => String(s.id));
      let cur = this.manager.config.strategySelectionMode === 'all'
        ? avail.slice()
        : (this.manager.config.selectedStrategyIds || []).map(String);
      if (checked) {
        if (!cur.includes(id)) cur.push(id);
      } else {
        cur = cur.filter(x => x !== id);
      }
      const nextMode = cur.length === avail.length ? 'all' : 'selected';
      this.manager.updateConfig({ strategySelectionMode: nextMode, selectedStrategyIds: cur });
      this.savePrefsToState();
    },

    onRecoverySelectionModeChange(mode) {
      const m = mode === 'manual' ? 'manual' : 'auto';
      let ids = Array.isArray(this.manager.config.recoverySelectedStrategyIds) ? this.manager.config.recoverySelectedStrategyIds.slice() : [];
      if (m === 'manual' && !ids.length) {
        ids = this._getAvailableStrategiesForKaizen().map(s => String(s.id));
      }
      this.manager.updateConfig({ recoverySelectionMode: m, recoverySelectedStrategyIds: ids });
      this.savePrefsToState();
      this._renderRecoveryStrategyPicker();
    },

    onRecoverySearchChange(q) {
      this.recoverySearchQuery = String(q || '');
      this._renderRecoveryStrategyPicker();
    },

    selectAllRecoveryStrategies(markAll) {
      const avail = this._getAvailableStrategiesForKaizen().map(s => String(s.id));
      this.manager.updateConfig({
        recoverySelectionMode: 'manual',
        recoverySelectedStrategyIds: markAll ? avail : []
      });
      this.savePrefsToState();
      this._renderRecoveryStrategyPicker();
    },

    toggleRecoveryStrategySelection(stratId, checked) {
      const id = String(stratId);
      let cur = (this.manager.config.recoverySelectedStrategyIds || []).map(String);
      if (checked) {
        if (!cur.includes(id)) cur.push(id);
      } else {
        cur = cur.filter(x => x !== id);
      }
      this.manager.updateConfig({ recoverySelectionMode: 'manual', recoverySelectedStrategyIds: cur });
      this.savePrefsToState();
      this._renderRecoveryStrategyPicker();
    },

    openGaleAiModal() {
      const modal = document.getElementById('kznGaleAiModal');
      this._renderGaleAiSavedList();
      if (modal) modal.classList.add('show');
      const inp = document.getElementById('kznGaleAiPromptInput');
      if (inp) setTimeout(() => inp.focus(), 60);
    },

    fillGalePromptPreset(text) {
      const inp = document.getElementById('kznGaleAiPromptInput');
      if (inp) inp.value = text;
    },

    async generateGaleWithAi() {
      const inp = document.getElementById('kznGaleAiPromptInput');
      const btn = document.getElementById('kznGaleAiGenerateBtn');
      const wrap = document.getElementById('kznGaleAiResultWrap');
      const prompt = String(inp?.value || '').trim();
      if (!prompt) {
        if (typeof window.toast === 'function') window.toast('Descreva como deseja o Martingale antes de gerar.');
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Kaizén IA a estruturar Gale...'; }
      if (wrap) {
        wrap.style.display = '';
        wrap.innerHTML = '<div class="notice">🧠 O Kaizén IA está a interpretar a sua descrição e montar a lógica de recuperação...</div>';
      }
      try {
        const hdrs = { 'Content-Type': 'application/json', ...(window.AuthSystem?.getSessionHeaders?.() || {}) };
        const res = await fetch('/api/ai/kaizen-gale', {
          method: 'POST',
          credentials: 'same-origin',
          headers: hdrs,
          body: JSON.stringify({ prompt, baseStake: this.manager.config.baseStake || 0.5 })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Erro ao gerar Gale IA.');

        this.pendingGaleProposal = {
          id: `kzn-gale-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: data.gale_name || 'Gale Kaizén IA',
          description: data.description || '',
          explanation: data.explanation || '',
          formulaReadable: data.formula_readable || '',
          variablesUsed: Array.isArray(data.variables_used) ? data.variables_used : [],
          winCondition: data.win_condition || '',
          lossCondition: data.loss_condition || '',
          debtRule: data.debt_rule || '',
          impossibilityWarning: data.impossibilityWarning || '',
          walkthrough: Array.isArray(data.walkthrough) ? data.walkthrough : [],
          riskNotes: data.riskNotes || '',
          rule: data.rule || {},
          previewStakes: Array.isArray(data.preview_stakes) ? data.preview_stakes : [],
          promptSummary: prompt.slice(0, 200),
          createdAt: nowIso()
        };
        this._renderPendingGaleProposal();
      } catch (err) {
        if (wrap) {
          wrap.style.display = '';
          wrap.innerHTML = `<div class="notice warn">⚠ ${esc(err?.message || err)}</div>`;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '✨ Gerar & Explicar com Kaizén IA'; }
      }
    },

    runPendingGaleSimulation() {
      const p = this.pendingGaleProposal;
      if (!p || !window.UniversalMartingale) return;
      const rule = { ...(p.rule || {}) };
      const factorInp = document.getElementById('kznGaleEditFactor');
      const stagesInp = document.getElementById('kznGaleEditStages');
      const maxLvlInp = document.getElementById('kznGaleEditMaxLvl');
      const formInp = document.getElementById('kznGaleEditFormula');
      if (factorInp) rule.factor = Math.max(1.01, Number(factorInp.value || rule.factor || 2));
      if (stagesInp) rule.stages = Math.max(2, Math.round(Number(stagesInp.value || rule.stages || 2)));
      if (maxLvlInp) rule.maxLevels = Math.max(0, Math.round(Number(maxLvlInp.value || 0)));
      if (formInp) rule.formula = formInp.value.trim();
      p.rule = rule;

      const baseStake = Math.max(0.35, Number(document.getElementById('kznGaleSimBase')?.value || this.manager.config.baseStake || 1));
      const payoutRatio = Math.max(1.05, Number(document.getElementById('kznGaleSimPayout')?.value || 1.95));
      const seqStr = String(document.getElementById('kznGaleSimSeq')?.value || 'L,L,W,W');
      const coh = window.UniversalMartingale.validateGaleCoherence(rule, { baseStake, payoutRatio, outcomes: seqStr.split(/[\s,;]+/).filter(Boolean) });
      const outEl = document.getElementById('kznGaleSimOutput');
      if (!outEl) return;
      if (!coh.ok) {
        outEl.innerHTML = `<div class="notice warn">${coh.errors.map(e => esc(e)).join('<br>')}</div>`;
        return;
      }
      const warnHtml = coh.warnings.length
        ? `<div class="notice warn" style="margin-bottom:6px">${coh.warnings.map(w => esc(w)).join('<br>')}</div>`
        : '';
      const rows = coh.projection.steps.map(st =>
        `<tr><td>#${st.step}</td><td style="color:${st.outcome === 'WIN' ? '#00f5a0' : '#ff5570'};font-weight:800">${st.outcome}</td><td>$${st.stakeUsed.toFixed(2)}</td><td>${st.profit >= 0 ? '+' : ''}$${st.profit.toFixed(2)}</td><td>$${st.recoveryDebt.toFixed(2)}</td><td><b>$${st.nextStake.toFixed(2)}</b></td></tr>`
      ).join('');
      outEl.innerHTML = `${warnHtml}<div style="font-size:11px;margin-bottom:6px">Saldo: $${coh.projection.initialBalance.toFixed(2)} → <b>$${coh.projection.finalBalance.toFixed(2)}</b> (${coh.projection.netProfit >= 0 ? '+' : ''}$${coh.projection.netProfit.toFixed(2)}) · Stake Máx: $${coh.projection.maxStakeUsed.toFixed(2)}</div><table style="width:100%;font-size:11px"><thead><tr><th>Passo</th><th>Res.</th><th>Stake</th><th>P/L</th><th>Dívida</th><th>Próx. Stake</th></tr></thead><tbody>${rows}</tbody></table>`;
    },

    _renderPendingGaleProposal() {
      const wrap = document.getElementById('kznGaleAiResultWrap');
      const p = this.pendingGaleProposal;
      if (!wrap) return;
      if (!p) { wrap.style.display = 'none'; wrap.innerHTML = ''; return; }
      const stakesHtml = (p.previewStakes || []).map((st, idx) =>
        `<span class="kzn-gale-stake-chip">${idx === 0 ? 'Base' : `Perda ${idx}`}: $${Number(st).toFixed(2)}</span>`
      ).join('');
      wrap.style.display = '';
      wrap.innerHTML = `
        <div class="kzn-gale-preview">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <b style="font-size:14px;color:#7dd3fc">✨ ${esc(p.name)}</b>
            <span class="kzn-mini-badge ctr">${esc(String(p.rule?.type || p.rule?.mode || 'multiplier').toUpperCase())}</span>
          </div>
          ${p.impossibilityWarning ? `<div class="notice warn" style="margin-top:8px">⚠ <b>Alerta Matemático / Viabilidade:</b> ${esc(p.impossibilityWarning)}</div>` : ''}
          <div style="font-size:12px;color:#94a3b8;margin-top:6px">${esc(p.description)}</div>
          <div style="font-size:12px;color:#e2e8f0;line-height:1.5;margin-top:8px;white-space:pre-line">${esc(p.explanation)}</div>
          <div style="margin-top:8px;padding:8px 10px;background:#071014;border:1px solid #163038;border-radius:8px;font-size:11.5px;color:#cbd5e1;line-height:1.55">
            ${p.formulaReadable ? `<div><b style="color:#38bdf8">📐 Fórmula:</b> <code>${esc(p.formulaReadable)}</code></div>` : ''}
            ${p.variablesUsed?.length ? `<div><b style="color:#c084fc">🔢 Variáveis:</b> ${esc(p.variablesUsed.join(', '))}</div>` : ''}
            ${p.winCondition ? `<div><b style="color:#00f5a0">🟢 Em WIN:</b> ${esc(p.winCondition)}</div>` : ''}
            ${p.lossCondition ? `<div><b style="color:#ff5570">🔴 Em LOSS:</b> ${esc(p.lossCondition)}</div>` : ''}
            ${p.debtRule ? `<div><b style="color:#facc15">⚖ Dívida &amp; Próxima Stake:</b> ${esc(p.debtRule)}</div>` : ''}
            ${p.riskNotes ? `<div><b style="color:#fb923c">⚠ Riscos &amp; Limites:</b> ${esc(p.riskNotes)}</div>` : ''}
          </div>
          ${stakesHtml ? `<div class="kzn-gale-stakes" style="margin-top:8px">${stakesHtml}</div>` : ''}
          <div style="margin-top:10px;padding:8px 10px;background:#060d11;border:1px solid #1a2d35;border-radius:8px">
            <b style="font-size:11.5px;color:#8ce3cc">🛠 Editar &amp; Simular antes de aceitar:</b>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:6px;margin-top:6px">
              <div><label style="font-size:10px;color:#94a3b8">Fator</label><input id="kznGaleEditFactor" type="number" step="0.05" min="1.01" value="${Number(p.rule?.factor || 2)}" style="padding:4px 6px;font-size:11px"></div>
              <div><label style="font-size:10px;color:#94a3b8">Etapas (Parcelado)</label><input id="kznGaleEditStages" type="number" step="1" min="2" max="20" value="${Number(p.rule?.stages || 2)}" style="padding:4px 6px;font-size:11px"></div>
              <div><label style="font-size:10px;color:#94a3b8">Máx. Níveis (0=livre)</label><input id="kznGaleEditMaxLvl" type="number" step="1" min="0" value="${Number(p.rule?.maxLevels || 0)}" style="padding:4px 6px;font-size:11px"></div>
            </div>
            <div style="margin-top:6px"><label style="font-size:10px;color:#94a3b8">Fórmula Matemática (Opcional)</label><input id="kznGaleEditFormula" value="${esc(p.rule?.formula || '')}" placeholder="Ex: iff(lossStreak > 0, recoveryDebt / netPayoutRatio, baseStake)" style="padding:4px 6px;font-size:11px;width:100%"></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px">
              <input id="kznGaleSimBase" type="number" step="0.5" min="0.35" value="${Number(this.manager.config.baseStake || 1)}" style="width:68px;padding:4px 6px;font-size:11px" title="Base $">
              <input id="kznGaleSimPayout" type="number" step="0.05" min="1.05" value="1.95" style="width:68px;padding:4px 6px;font-size:11px" title="Payout Ratio">
              <input id="kznGaleSimSeq" value="L,L,W,W" style="width:110px;padding:4px 6px;font-size:11px" title="Sequência L,W">
              <button type="button" class="btn small" onclick="window.KaizenEngine.runPendingGaleSimulation()">🧪 Testar Sequência</button>
            </div>
            <div id="kznGaleSimOutput" style="margin-top:6px;overflow-x:auto"></div>
          </div>
          <div class="actions" style="margin-top:12px">
            <button type="button" class="btn primary" onclick="window.KaizenEngine.acceptGeneratedGale()">✅ Aceitar &amp; Guardar este Gale</button>
            <button type="button" class="btn danger" onclick="window.KaizenEngine.rejectGeneratedGale()">❌ Recusar</button>
          </div>
        </div>
      `;
      this.runPendingGaleSimulation();
    },

    acceptGeneratedGale() {
      const p = this.pendingGaleProposal;
      if (!p) return;
      if (window.UniversalMartingale) {
        const coh = window.UniversalMartingale.validateGaleCoherence(p.rule || {});
        if (!coh.ok) {
          if (typeof window.toast === 'function') window.toast('❌ Ajuste a regra antes de salvar: ' + coh.errors[0]);
          return;
        }
      }
      if (!Array.isArray(window.state.kaizenGales)) window.state.kaizenGales = [];
      window.state.kaizenGales.unshift({ ...p });
      let nextVal = `ai:${p.id}`;
      if (window.UniversalMartingale?.library) {
        const saved = window.UniversalMartingale.library.saveMethod({
          ...(p.rule || {}),
          id: p.id,
          name: p.name,
          description: p.description,
          explanation: p.explanation,
          riskNotes: p.riskNotes,
          aiGenerated: true,
          source: 'ai'
        });
        nextVal = `lib:${saved.id}`;
      }
      this.pendingGaleProposal = null;
      this._renderPendingGaleProposal();
      this.onGaleTypeChange(nextVal);
      this._renderGaleAiSavedList();
      if (typeof window.toast === 'function') window.toast(`✨ Gale "${p.name}" aceite, guardado na Biblioteca Universal e selecionado!`);
    },

    rejectGeneratedGale() {
      this.pendingGaleProposal = null;
      this._renderPendingGaleProposal();
      if (typeof window.toast === 'function') window.toast('Proposta de Gale descartada.');
    },

    _renderGaleAiSavedList() {
      const box = document.getElementById('kznGaleAiSavedList');
      if (!box) return;
      const gales = Array.isArray(window.state?.kaizenGales) ? window.state.kaizenGales : [];
      const curType = this.manager.config.martingaleType || '';
      const curId = curType.startsWith('ai:') ? curType.slice(3) : (curType.startsWith('lib:') ? curType.slice(4) : null);
      box.innerHTML = gales.length ? gales.map(g => `
        <div class="kzn-gale-saved-item">
          <div style="min-width:0">
            <b style="color:#e2e8f0">✨ ${esc(g.name)}</b> ${curId === g.id ? '<span class="kzn-badge ok">ATIVO</span>' : ''}
            <div style="font-size:11px;color:#94a3b8;margin-top:2px">${esc(g.description || g.rule?.mode || 'Martingale IA')}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button type="button" class="btn small primary" onclick="window.KaizenEngine.selectSavedGale('${esc(g.id)}')">Usar</button>
            <button type="button" class="btn small danger" onclick="window.KaizenEngine.moveGaleToTrash('${esc(g.id)}')">🗑 Excluir</button>
          </div>
        </div>
      `).join('') : '<div class="notice">Nenhum Gale IA guardado ainda. Descreva um acima para criar.</div>';
    },

    selectSavedGale(id) {
      const hasLib = Boolean(window.UniversalMartingale?.library?.getById(id));
      this.onGaleTypeChange(hasLib ? `lib:${id}` : `ai:${id}`);
      this._renderGaleAiSavedList();
      if (typeof window.toast === 'function') window.toast('Gale IA selecionado para a sessão Kaizén.');
    },

    deleteSelectedGale() {
      const cur = this.manager.config.martingaleType || '';
      if (cur.startsWith('ai:')) this.moveGaleToTrash(cur.slice(3));
      else if (cur.startsWith('lib:')) this.moveGaleToTrash(cur.slice(4));
    },

    moveGaleToTrash(id) {
      if (!window.state) return;
      const gales = Array.isArray(window.state.kaizenGales) ? window.state.kaizenGales : [];
      const target = gales.find(g => g.id === id) || window.UniversalMartingale?.library?.getById(id);
      if (!target) return;

      window.state.kaizenGales = gales.filter(g => g.id !== id);
      if (window.UniversalMartingale?.library) {
        window.UniversalMartingale.library.removeMethod(id);
      }
      if (!Array.isArray(window.state.trash)) window.state.trash = [];
      window.state.trash = window.state.trash.filter(x => x.id !== id);
      window.state.trash.unshift({
        id: target.id,
        itemKind: 'kaizen-gale',
        name: target.name,
        market: 'KAIZÉN GALE',
        contract: { type: String(target.rule?.mode || target.type || 'MARTINGALE IA').toUpperCase() },
        galeData: { ...target },
        deleted: true,
        deletedAt: Date.now()
      });

      if (this.manager.config.martingaleType === `ai:${id}` || this.manager.config.martingaleType === `lib:${id}`) {
        this.onGaleTypeChange('none');
      } else {
        this._populateGaleSelectors();
        this.savePrefsToState();
      }
      this._renderGaleAiSavedList();
      if (typeof window.renderTrash === 'function') window.renderTrash();
      if (typeof window.toast === 'function') window.toast(`Gale "${target.name}" movido para a lixeira`);
    },

    _renderIntelligenceTab() {
      const sm = this.manager;
      const br = sm.brainResult;
      const disc = sm.discoveryResult;
      const rep = sm.recoveryReport || { minRecoveryReturnPct: sm.config.minRecoveryReturnPct || 130, eligible: [], pendingMinReturn: [], rejected: [] };

      if (sm.state === SESSION_STATES.IDLE && !br.evaluated.length) {
        return `<div class="notice">Use a esfera flutuante <b>START</b> para o Kaizén auditar todas as estratégias, recolher dados reais das 10 volatilidades Deriv e selecionar apenas estratégias com vantagem estatística verificada em 3 etapas.</div>`;
      }

      const topRows = br.evaluated.slice(0, 18).map(c => {
        const badgeCls = c.status === 'APROVADA' ? 'ok' : (c.status === 'EM OBSERVAÇÃO' ? 'obs' : 'rej');
        const pe = c.profileEvaluations || {};
        const miniTag = (lbl, ev) => {
          if (!ev) return '';
          const cls = ev.status === 'APROVADA' ? 'ok' : (ev.status === 'EM OBSERVAÇÃO' ? 'obs' : 'rej');
          return `<span class="kzn-badge ${cls}" style="font-size:9px;margin-left:3px" title="${esc(ev.reason || '')}">${lbl}: ${ev.score}</span>`;
        };
        return `
          <div class="kzn-eval-row">
            <div>
              <b>${esc(c.strategyName)}</b> <span class="kzn-badge ${badgeCls}">${esc(c.status)}</span>
              <span class="kzn-prof-pills">${miniTag('C', pe.Conservador)}${miniTag('E', pe.Equilibrado)}${miniTag('A', pe.Agressivo)}</span>
              <small>${esc(c.marketShort)} · ${esc(c.bestWindowId)} · Ret. ${(Number(c.payoutRatio || 1.9) * 100).toFixed(0)}% · ${esc(c.compatibility)} · ${esc(c.reason)}</small>
            </div>
            <div class="kzn-eval-metrics">
              <b>Score ${c.score}</b>
              <small>${c.winRate}% (${c.totalOps ?? 0} ops) · E=${Number(c.expectancy || 0) >= 0 ? '+' : ''}${Number(c.expectancy || 0).toFixed(3)}</small>
            </div>
          </div>
        `;
      }).join('');

      const recAll = [
        ...(rep.eligible || []).slice(0, 6),
        ...(rep.pendingMinReturn || []).slice(0, 6),
        ...(rep.rejected || []).slice(0, 6)
      ];
      const recRows = recAll.map(r => {
        const bCls = r.recoveryStatus === 'APROVADA P/ RECUPERAÇÃO' ? 'ok' : (r.recoveryStatus === 'PENDENTE NA RECUPERAÇÃO' ? 'pend' : 'rej');
        return `
          <div class="kzn-eval-row">
            <div>
              <b>${esc(r.strategyName)}</b> (${esc(r.marketShort)}) <span class="kzn-badge ${bCls}">${esc(r.recoveryStatus)}</span>
              <small>${esc(r.recoveryReason || '')}</small>
            </div>
            <div class="kzn-eval-metrics">
              <b>${Number(r.returnPct || 0).toFixed(1)}%</b>
              <small>${r.recoveryScore !== undefined ? `Rec. ${r.recoveryScore}` : 'Bloqueada'}</small>
            </div>
          </div>
        `;
      }).join('');

      const issues = (disc.rejectedOrIssues || []).slice(0, 10).map(x =>
        `<li><b>${esc(x.name)}</b> (${esc(x.compatibility)}): ${esc(x.reason)}</li>`
      ).join('');

      return `
        ${br.blocked ? `<div class="notice warn" style="margin-bottom:10px"><b>🚫 Execução bloqueada:</b> ${esc(br.blockReason)}</div>` : ''}
        <div class="kzn-split-2">
          <div class="kzn-box">
            <h4>🏆 Estratégias Avaliadas (${br.approved.length} Aprovadas · ${br.observation.length} Observação · ${br.rejected.length} Rejeitadas)</h4>
            <div class="kzn-eval-list">${topRows || '<div class="notice">Sem combinações avaliadas.</div>'}</div>
          </div>
          <div class="kzn-box">
            <h4>🛡 Motor de Recuperação (Opção B · Mín. ≥ ${Number(rep.minRecoveryReturnPct || 130).toFixed(0)}%)</h4>
            <div class="kzn-eval-list" style="max-height:200px;margin-bottom:12px">${recRows || '<div class="notice">Sem auditoria de recuperação ainda.</div>'}</div>
            <h4>🔄 Histórico de Rotações (${sm.rotation.switchCount}) &amp; Auditoria</h4>
            ${sm.rotation.history.length ? sm.rotation.history.slice(-6).reverse().map(r => `
              <div class="kzn-rot-item"><b>${esc(r.from)} → ${esc(r.to)} (${esc(r.market)})</b><small>${esc(r.reason)}</small></div>
            `).join('') : '<div class="notice" style="margin-bottom:10px">Sem trocas realizadas ainda.</div>'}
            ${issues ? `<h4 style="margin-top:12px">⚠ Descartadas na Auditoria</h4><ul class="kzn-issue-list">${issues}</ul>` : ''}
          </div>
        </div>
      `;
    },

    _renderTimelineTab(openList) {
      const evs = this.manager.memory.events.slice(-40).reverse();
      const trades = this.manager.memory.trades.slice(-30).reverse();

      return `
        ${openList.length ? `
          <div class="notice ok" style="margin-bottom:10px">
            <b>⏳ Contratos em Aberto (${openList.length}):</b>
            ${openList.map(c => `#${esc(c.contractId)} (${esc(c.strategyName)} · ${esc(c.marketShort)} · $${Number(c.stake).toFixed(2)} · ${esc(c.status)})`).join(' | ')}
          </div>
        ` : ''}
        <div class="kzn-split-2">
          <div class="kzn-box">
            <h4>📜 Linha Temporal de Decisões &amp; Eventos</h4>
            <div class="kzn-timeline-list">
              ${evs.length ? evs.map(e => `
                <div class="kzn-tl-item">
                  <span class="kzn-tl-tag">${esc(e.type)}</span>
                  <div><b>${esc(e.message)}</b><small>${new Date(e.at).toLocaleTimeString('pt-PT')}</small></div>
                </div>
              `).join('') : '<div class="notice">Sem eventos registados nesta sessão.</div>'}
            </div>
          </div>
          <div class="kzn-box">
            <h4>💹 Operações Liquidadas (${trades.length})</h4>
            <div class="kzn-timeline-list">
              ${trades.length ? trades.map(t => `
                <div class="kzn-tl-item">
                  <span class="kzn-tl-tag ${t.profit >= 0 ? 'win' : 'loss'}">${t.profit >= 0 ? 'WIN' : 'LOSS'}</span>
                  <div><b>${esc(t.strategyName)} · ${esc(t.marketShort)} · ${t.profit >= 0 ? '+' : '-'}$${Math.abs(t.profit).toFixed(2)}</b><small>Stake $${Number(t.stake).toFixed(2)} · #${esc(t.contractId)}</small></div>
                </div>
              `).join('') : '<div class="notice">Nenhuma operação liquidada ainda.</div>'}
            </div>
          </div>
        </div>
      `;
    },

    _renderReportsTab() {
      const list = this.manager.memory.savedSessions || [];
      if (!list.length) return '<div class="notice">Nenhuma sessão Kaizén guardada ainda na base de dados.</div>';
      return `
        <div class="kzn-reports-list">
          ${list.map(s => {
            const sum = s.summary || {};
            const pl = Number(sum.realizedProfit || 0);
            return `
              <div class="kzn-rep-item">
                <div>
                  <b>${s.mode === 'real' ? '⚡ REAL' : '🎮 VIRTUAL'} · ${esc(s.status)} · ${esc(sum.lastStrategy || 'Sessão Kaizén')}</b>
                  <small>${new Date(s.startedAt).toLocaleString('pt-PT')} · ${sum.opsCount || 0} ops · WR ${sum.winRate || 0}% · Rotações: ${sum.rotations || 0} · ${esc(sum.stopReason || '')}</small>
                </div>
                <div class="kzn-rep-actions">
                  <b class="${pl >= 0 ? 'profit' : 'loss'}">${pl >= 0 ? '+' : '-'}$${Math.abs(pl).toFixed(2)}</b>
                  <button type="button" class="btn small primary" onclick="window.KaizenEngine.inspectSessionReport('${esc(s.session_id)}')">🎞 Replay / Ver</button>
                  <button type="button" class="btn small" onclick="window.KaizenEngine.exportSessionJson('${esc(s.session_id)}')">⬇ JSON</button>
                  <button type="button" class="btn small danger" onclick="window.KaizenEngine.deleteSessionReport('${esc(s.session_id)}')">🗑</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    },

    _renderReplayTab() {
      const target = this.replaySession || (this.manager.memory.savedSessions || [])[0];
      if (!target) {
        return '<div class="notice">Selecione uma sessão em <b>Relatórios Guardados</b> para reproduzir o histórico passo-a-passo.</div>';
      }
      const snap = this.manager.memory.buildReplaySnapshot(target, this.replayStepIdx);
      const maxIdx = Math.max(0, snap.totalSteps - 1);
      return `
        <div class="kzn-replay-box">
          <div class="kzn-replay-head">
            <div>
              <b>🎞 Replay Real · Sessão ${esc(target.session_id)}</b>
              <small>${esc(target.mode.toUpperCase())} · ${snap.totalSteps} evento(s) registado(s)</small>
            </div>
            <div class="kzn-replay-kpis">
              <span>Passo <b>${snap.step + 1}/${Math.max(1, snap.totalSteps)}</b></span>
              <span>P/L <b class="${snap.equity >= 0 ? 'profit' : 'loss'}">${snap.equity >= 0 ? '+' : '-'}$${Math.abs(snap.equity).toFixed(2)}</b></span>
              <span>Ops <b>${snap.ops} (${snap.wins}W/${snap.losses}L)</b></span>
            </div>
          </div>
          <input type="range" min="0" max="${maxIdx}" value="${snap.step}" style="width:100%;margin:10px 0" oninput="window.KaizenEngine.setReplayStep(this.value)">
          ${snap.event ? `
            <div class="notice ok">
              <b>[${esc(snap.event.type)}]</b> ${esc(snap.event.message)}<br>
              <small>Instante: ${new Date(snap.event.at).toLocaleString('pt-PT')} · Estratégia: ${esc(snap.activeStrategy)} · Mercado: ${esc(snap.activeMarket)}</small>
            </div>
          ` : '<div class="notice">Sessão sem eventos para reproduzir.</div>'}
        </div>
      `;
    }
  };

  window.KaizenModules = {
    StrategyDiscovery,
    MarketIntelligence,
    StatisticalBrain,
    DecisionEngine,
    StrategyRotationController,
    RiskGuardian,
    ContractManager,
    LiveExecutionSafetyGateway,
    ExecutionController,
    OperationalMemory,
    SessionManager,
    RISK_PROFILES,
    SESSION_STATES
  };

  window.KaizenEngine = {
    init: () => KaizenUI.init(),
    onUserAuthenticated: () => KaizenUI.onUserAuthenticated(),
    onScreenActivated: () => KaizenUI.onScreenActivated(),
    syncPrefsFromState: (shouldRender = true) => KaizenUI.syncPrefsFromState(shouldRender),
    onUserLogout: () => KaizenUI.manager.onUserLogout(),
    hasContract: id => KaizenUI.manager.hasContract(id),
    handleOpenContract: poc => KaizenUI.manager.handleOpenContract(poc),
    setDetailTab: t => KaizenUI.setDetailTab(t),
    onFormChanged: () => KaizenUI.onFormChanged(),
    onMartingaleToggle: checked => KaizenUI.onMartingaleToggle(checked),
    onGaleTypeChange: val => KaizenUI.onGaleTypeChange(val),
    onGaleStagesChange: val => KaizenUI.onGaleStagesChange(val),
    dismissRiskWarning: () => { KaizenUI.manager.activeRiskWarning = null; KaizenUI.render(); },
    focusStrategySelector: () => KaizenUI.focusStrategySelector(),
    onStrategySelectionModeChange: mode => KaizenUI.onStrategySelectionModeChange(mode),
    selectAllStrategies: markAll => KaizenUI.selectAllStrategies(markAll),
    toggleStrategySelection: (id, checked) => KaizenUI.toggleStrategySelection(id, checked),
    onRecoverySelectionModeChange: mode => KaizenUI.onRecoverySelectionModeChange(mode),
    onRecoverySearchChange: q => KaizenUI.onRecoverySearchChange(q),
    selectAllRecoveryStrategies: markAll => KaizenUI.selectAllRecoveryStrategies(markAll),
    toggleRecoveryStrategySelection: (id, checked) => KaizenUI.toggleRecoveryStrategySelection(id, checked),
    openGaleAiModal: () => KaizenUI.openGaleAiModal(),
    fillGalePromptPreset: txt => KaizenUI.fillGalePromptPreset(txt),
    generateGaleWithAi: () => KaizenUI.generateGaleWithAi(),
    acceptGeneratedGale: () => KaizenUI.acceptGeneratedGale(),
    rejectGeneratedGale: () => KaizenUI.rejectGeneratedGale(),
    selectSavedGale: id => KaizenUI.selectSavedGale(id),
    deleteSelectedGale: () => KaizenUI.deleteSelectedGale(),
    moveGaleToTrash: id => KaizenUI.moveGaleToTrash(id),
    uiToggle: () => KaizenUI.uiToggle(),
    uiStart: () => KaizenUI.uiStart(),
    confirmRealStart: () => KaizenUI.confirmRealStart(),
    confirmFilterOverride: () => KaizenUI.confirmFilterOverride(),
    rejectFilterOverride: () => KaizenUI.rejectFilterOverride(),
    uiPause: () => KaizenUI.uiPause(),
    uiResume: () => KaizenUI.uiResume(),
    uiStop: () => KaizenUI.uiStop(),
    uiEmergency: () => KaizenUI.uiEmergency(),
    getEngineStatus: () => KaizenUI.manager.getEngineStatus(),
    toggleEngine: () => KaizenUI.uiToggle(),
    inspectSessionReport: id => KaizenUI.inspectSessionReport(id),
    setReplayStep: idx => KaizenUI.setReplayStep(idx),
    deleteSessionReport: id => KaizenUI.deleteSessionReport(id),
    exportSessionJson: id => KaizenUI.exportSessionJson(id),
    refreshBalancesUI: () => KaizenUI.updateBankrollsUI(),
    updateLiveTelemetry: () => KaizenUI.updateLiveTelemetry(),
    getSessionManager: () => KaizenUI.manager
  };
})(window);
