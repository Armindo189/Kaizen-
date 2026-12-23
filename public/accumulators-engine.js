/**
 * ============================================================================
 * DERIV ACCUMULATORS ENGINE (ACCU) — DERIV PRO BOT
 * - Mercado independente e isolado do mercado DIGITS
 * - Reutiliza conta unificada, WebSocket autenticado e DerivCentralExecutionGateway
 * - Gráfico profissional Candlestick/Linha com Zoom, Pan, Indicadores, Barreiras Reais
 * - Operação Manual (BUY/SELL com confirmação & is_valid_to_sell) + Modo IA
 * - KAIZÉN ACCU: Biblioteca isolada, Criação IA, Editor, Import/Export, Backtest, Versões
 * ============================================================================
 */
(function (window) {
  'use strict';

  const ACCU_VOLATILITIES = [
    { id: 'R_10', name: 'Volatility 10 Index', short: 'V10', stepHint: 0.015 },
    { id: 'R_25', name: 'Volatility 25 Index', short: 'V25', stepHint: 0.025 },
    { id: 'R_50', name: 'Volatility 50 Index', short: 'V50', stepHint: 0.035 },
    { id: 'R_75', name: 'Volatility 75 Index', short: 'V75', stepHint: 0.055 },
    { id: 'R_100', name: 'Volatility 100 Index', short: 'V100', stepHint: 0.075 },
    { id: '1HZ10V', name: 'Volatility 10 (1s) Index', short: 'V10 1s', stepHint: 0.012 },
    { id: '1HZ25V', name: 'Volatility 25 (1s) Index', short: 'V25 1s', stepHint: 0.020 },
    { id: '1HZ50V', name: 'Volatility 50 (1s) Index', short: 'V50 1s', stepHint: 0.030 },
    { id: '1HZ75V', name: 'Volatility 75 (1s) Index', short: 'V75 1s', stepHint: 0.045 },
    { id: '1HZ100V', name: 'Volatility 100 (1s) Index', short: 'V100 1s', stepHint: 0.060 }
  ];

  // Referência calibrada de tick_size_percentage aproximada por taxa caso offline/simulado sem proposal prévia
  const FALLBACK_TICK_PCT_BY_RATE = {
    0.01: 0.00055,
    0.02: 0.00043,
    0.03: 0.00035,
    0.04: 0.00029,
    0.05: 0.00024
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtUsd(val) {
    const n = Number(val || 0);
    const sign = n < 0 ? '-' : '';
    return `${sign}$${Math.abs(n).toFixed(2)}`;
  }

  function fmtSignedUsd(val) {
    const n = Number(val || 0);
    return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
  }

  function getVolInfo(sym) {
    return ACCU_VOLATILITIES.find(v => v.id === sym) || { id: sym, name: sym, short: sym, stepHint: 0.03 };
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function computeEMA(values, period) {
    const out = new Array(values.length).fill(null);
    if (!values.length || period <= 1) return values.slice();
    const k = 2 / (period + 1);
    let ema = values[0];
    out[0] = ema;
    for (let i = 1; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
      out[i] = ema;
    }
    return out;
  }

  function computeVolEnvelope(values, period = 14) {
    const upper = new Array(values.length).fill(null);
    const lower = new Array(values.length).fill(null);
    for (let i = 0; i < values.length; i++) {
      const start = Math.max(0, i - period + 1);
      const slice = values.slice(start, i + 1);
      const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
      const variance = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / slice.length;
      const std = Math.sqrt(variance);
      upper[i] = mean + std * 1.8;
      lower[i] = mean - std * 1.8;
    }
    return { upper, lower };
  }

  // ============================================================================
  // ESTRATÉGIAS INICIAIS BUILT-IN ISOLADAS PARA ACCUMULATORS
  // ============================================================================
  function getBuiltInAccuStrategies() {
    const nowIso = new Date().toISOString();
    return [
      {
        id: 'accu-builtin-stability-1v',
        name: 'ACCU STABILITY',
        description: 'Analisa 1 volatilidade selecionada: mede estabilidade dos ticks recentes, amplitude tick-a-tick, picos bruscos e risco de rompimento de barreira comparando taxas (1%–5%).',
        marketType: 'accumulators',
        contractType: 'ACCU',
        volatilityCount: 1,
        supportedMarkets: ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V', '1HZ25V', '1HZ50V', '1HZ75V', '1HZ100V'],
        growthRate: 0.02,
        stake: 1.0,
        takeProfitPct: 18,
        maxTicks: 20,
        thresholds: {
          minStabilityScore: 64,
          maxSpikeRatio: 2.35,
          maxBreachRiskPct: 26,
          cooldownTicks: 3
        },
        builtIn: true,
        aiGenerated: false,
        version: 'v1.0',
        versions: [
          {
            version: 'v1.0',
            savedAt: nowIso,
            note: 'Versão inicial nativa — Análise de estabilidade em 1 volatilidade.'
          }
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: `const strategy = {
  name: "ACCU STABILITY",
  config: {
    marketType: "accumulators",
    contractType: "ACCU",
    volatilityCount: 1,
    growthRate: 0.02,
    stake: 1.00,
    takeProfitPct: 18,
    maxTicks: 20,
    cooldownTicks: 3
  },
  evaluateMarket(snapshot, ctx) {
    if (!snapshot || snapshot.ticksCount < 18) {
      return { eligible: false, score: 0, reason: "Amostra insuficiente de ticks (" + (snapshot?.ticksCount || 0) + "/18)." };
    }
    const minScore = ctx.thresholds?.minStabilityScore ?? 64;
    const maxSpike = ctx.thresholds?.maxSpikeRatio ?? 2.35;
    const maxRisk = ctx.thresholds?.maxBreachRiskPct ?? 26;

    if (snapshot.spikeRatio > maxSpike) {
      return {
        eligible: false,
        score: snapshot.stabilityScore,
        reason: "Pico recente detetado (Spike " + snapshot.spikeRatio.toFixed(2) + "x > " + maxSpike + "x) — risco elevado de toque na barreira."
      };
    }
    if (snapshot.breachRiskPct > maxRisk) {
      return {
        eligible: false,
        score: snapshot.stabilityScore,
        reason: "Risco histórico de rompimento alto (" + snapshot.breachRiskPct.toFixed(1) + "% > " + maxRisk + "%) para taxa " + Math.round((ctx.growthRate || 0.02) * 100) + "%."
      };
    }
    if (snapshot.stabilityScore < minScore) {
      return {
        eligible: false,
        score: snapshot.stabilityScore,
        reason: "Estabilidade insuficiente (" + snapshot.stabilityScore.toFixed(0) + "/100 < " + minScore + ")."
      };
    }
    const safeRate = snapshot.recommendedGrowthRate || ctx.growthRate || 0.02;
    return {
      eligible: true,
      score: snapshot.stabilityScore,
      suggestedGrowthRate: Math.min(ctx.growthRate || 0.02, safeRate),
      reason: "Estabilidade favorável (" + snapshot.stabilityScore.toFixed(0) + "/100 · Spike " + snapshot.spikeRatio.toFixed(2) + "x · Risco barreira " + snapshot.breachRiskPct.toFixed(1) + "%)."
    };
  },
  shouldSell(contract, snapshot, ctx) {
    if (!contract || !contract.isValidToSell) return { sell: false, reason: "Aguardar elegibilidade de venda Deriv." };
    const tpPct = Number(ctx.takeProfitPct || 18);
    const maxT = Number(ctx.maxTicks || 20);
    if (contract.profitPct >= tpPct) {
      return { sell: true, reason: "Take Profit atingido (+" + contract.profitPct.toFixed(1) + "% >= " + tpPct + "%)." };
    }
    if (contract.tickCount >= maxT && contract.profit > 0) {
      return { sell: true, reason: "Meta de ticks concluída (" + contract.tickCount + "/" + maxT + ") com lucro acumulado." };
    }
    if (snapshot && snapshot.spikeRatio > 2.9 && contract.profit > 0) {
      return { sell: true, reason: "Proteção contra spike repentino (" + snapshot.spikeRatio.toFixed(2) + "x) garantindo lucro atual." };
    }
    return { sell: false, reason: "Manter acumulação segura dentro das barreiras." };
  }
};`
      },
      {
        id: 'accu-builtin-multivol-3v',
        name: 'ACCU MULTI-VOLATILITY INTELLIGENCE',
        description: 'Analisa 2 a 3 volatilidades simultaneamente de forma independente, compara estabilidade, amplitude e frequência histórica de rompimento frente às taxas e escolhe apenas 1 oportunidade por vez.',
        marketType: 'accumulators',
        contractType: 'ACCU',
        volatilityCount: 3,
        supportedMarkets: ['R_10', 'R_25', 'R_50'],
        growthRate: 0.02,
        stake: 1.0,
        takeProfitPct: 22,
        maxTicks: 24,
        thresholds: {
          minStabilityScore: 66,
          maxSpikeRatio: 2.25,
          maxBreachRiskPct: 24,
          cooldownTicks: 3
        },
        builtIn: true,
        aiGenerated: false,
        version: 'v1.0',
        versions: [
          {
            version: 'v1.0',
            savedAt: nowIso,
            note: 'Versão inicial nativa — Ranking multi-volatilidade (2–3 mercados).'
          }
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: `const strategy = {
  name: "ACCU MULTI-VOLATILITY INTELLIGENCE",
  config: {
    marketType: "accumulators",
    contractType: "ACCU",
    volatilityCount: 3,
    growthRate: 0.02,
    stake: 1.00,
    takeProfitPct: 22,
    maxTicks: 24,
    cooldownTicks: 3
  },
  evaluateMarket(snapshot, ctx) {
    if (!snapshot || snapshot.ticksCount < 20) {
      return { eligible: false, score: 0, reason: "Aguardando histórico mínimo (" + (snapshot?.ticksCount || 0) + "/20 ticks)." };
    }
    const minScore = ctx.thresholds?.minStabilityScore ?? 66;
    const maxSpike = ctx.thresholds?.maxSpikeRatio ?? 2.25;
    const maxRisk = ctx.thresholds?.maxBreachRiskPct ?? 24;

    if (snapshot.spikeRatio > maxSpike) {
      return {
        eligible: false,
        score: Math.max(0, snapshot.stabilityScore - 20),
        reason: "Ignorada por volatilidade brusca (Spike " + snapshot.spikeRatio.toFixed(2) + "x)."
      };
    }
    if (snapshot.breachRiskPct > maxRisk) {
      return {
        eligible: false,
        score: Math.max(0, snapshot.stabilityScore - 15),
        reason: "Ignorada: frequência de rompimento " + snapshot.breachRiskPct.toFixed(1) + "% acima do limite (" + maxRisk + "%)."
      };
    }
    if (snapshot.stabilityScore < minScore) {
      return {
        eligible: false,
        score: snapshot.stabilityScore,
        reason: "Estabilidade abaixo do mínimo (" + snapshot.stabilityScore.toFixed(0) + "/" + minScore + ")."
      };
    }

    const rankScore = +(snapshot.stabilityScore * 0.65 + (100 - snapshot.breachRiskPct * 2) * 0.35).toFixed(1);
    return {
      eligible: true,
      score: rankScore,
      suggestedGrowthRate: Math.min(ctx.growthRate || 0.02, snapshot.recommendedGrowthRate || 0.03),
      reason: "Vencedora multi-mercado (Score " + rankScore + " · Estab. " + snapshot.stabilityScore.toFixed(0) + " · Risco barreira " + snapshot.breachRiskPct.toFixed(1) + "%)."
    };
  },
  shouldSell(contract, snapshot, ctx) {
    if (!contract || !contract.isValidToSell) return { sell: false, reason: "Aguardar liberação de venda Deriv." };
    const tpPct = Number(ctx.takeProfitPct || 22);
    const maxT = Number(ctx.maxTicks || 24);
    if (contract.profitPct >= tpPct) {
      return { sell: true, reason: "Take Profit Multi-Vol atingido (+" + contract.profitPct.toFixed(1) + "%)." };
    }
    if (contract.tickCount >= maxT && contract.profit > 0) {
      return { sell: true, reason: "Ciclo concluído (" + contract.tickCount + " ticks) com saldo positivo." };
    }
    if (snapshot && snapshot.breachRiskPct > 38 && contract.profit > 0) {
      return { sell: true, reason: "Encerramento preventivo por aumento de risco de barreira." };
    }
    return { sell: false, reason: "Crescimento em andamento dentro do corredor seguro." };
  }
};`
      }
    ];
  }

  // ============================================================================
  // COMPILADOR SEGURO DE ESTRATÉGIAS ACCUMULATORS (SEM ACESSO A DOM/REDE/DÍGITOS)
  // ============================================================================
  function compileAccuStrategy(strat) {
    if (!strat || !strat.js_code || typeof strat.js_code !== 'string') return null;
    const code = strat.js_code.trim();
    if (!code) return null;
    if (/DIGITOVER|DIGITUNDER|DIGITDIFF|DIGITMATCH|DIGITEVEN|DIGITODD/i.test(code)) {
      throw new Error('Estratégia ACCU não pode conter contratos de dígitos.');
    }
    if (/\b(window|document|fetch|WebSocket|localStorage|sessionStorage|eval|Function)\b/.test(code)) {
      throw new Error('Código contém identificadores não permitidos na sandbox ACCU.');
    }
    const wrapped = `"use strict";\n${code}\nreturn (typeof strategy !== "undefined" ? strategy : null);`;
    const fn = new Function(wrapped);
    const instance = fn();
    if (!instance || typeof instance.evaluateMarket !== 'function') {
      throw new Error('A estratégia ACCU deve definir evaluateMarket(snapshot, ctx).');
    }
    return instance;
  }

  // ============================================================================
  // CLASSE PRINCIPAL: AccumulatorsEngineClass
  // ============================================================================
  class AccumulatorsEngineClass {
    constructor() {
      this.initialized = false;
      this.domRendered = false;

      // Feed WebSocket público dedicado para ticks históricos/tempo real & contracts_for
      this.feedWs = null;
      this.feedConnected = false;
      this.feedConnecting = false;
      this.feedReconnectTimer = null;
      this.feedReqId = 900000;
      this.feedHistoryWaiters = {};
      this.subscribedSymbols = new Set();
      this.subscribedSubIds = {};
      this.prefetchInFlight = new Set();

      // Buffers isolados por mercado
      this.tickBuffers = {}; // symbol -> Array<{ symbol, price, quote, epoch, timeMs, tickId, delta, absDelta, pctDelta }>
      this.contractsForCache = {}; // symbol -> { checkedAt, supported, growthRates, minStake, maxStake, maxTicks, rawError }

      // Configuração de UI / Terminal
      this.activeSubTab = 'terminal'; // 'terminal' | 'kaizen'
      this.selectedMarkets = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V']; // 0=principal, 1..5=multi-vol (até 6 gráficos)
      this.primaryMarket = 'R_10';
      this.operationMode = 'manual'; // 'manual' | 'auto'
      this.growthRate = 0.02; // 0.01..0.05
      this.stake = 1.0;
      this.takeProfit = 0; // USD opcional (0 = sem limite automático)
      this.autoTakeProfitPct = 18;
      this.autoMaxTicks = 20;

      // Gráfico (Deriv Oficial por padrão + Velas + Heikin-Ashi)
      this.chartMode = 'deriv'; // 'deriv' | 'candle' | 'heikin'
      this.candleTicks = 5; // 3 | 5 | 10 ticks por vela
      this.indicators = { ema9: false, ema21: false, volBand: false };
      this.chartZoom = 1; // 0.5 .. 3.5
      this.chartPanOffset = 0; // 0 = colado ao vivo; >0 = deslocado para trás em unidades de barra/tick
      this.chartExpanded = false;
      this.volExpanded = true;
      this.dialogExpanded = false;
      this.statsBarExpanded = true;
      this._renderedTopBarSig = '';
      this._renderedVolGridSig = '';
      this._quoteDebounceTimer = null;
      this.hoverPoint = null;
      this.isPanning = false;
      this.panStartX = 0;
      this.panStartOffset = 0;
      this.chartMarkers = []; // { epoch, price, kind: 'entry'|'win'|'loss'|'sold', symbol, contractId, label }

      // Prévia / Proposal atual para exibição de barreiras reais no gráfico e modal BUY
      this.livePreviewProposal = null; // { market, growthRate, stake, highBarrier, lowBarrier, tickSizePct, maxTicks, maxPayout, askPrice, id, receivedAt, isRealQuote }
      this.pendingManualConfirm = null;
      this.pendingSellConfirmId = null;

      // Estado do motor automático & Risco
      this.running = false;
      this.initializing = false;
      this.stopping = false;
      this.lastError = null;
      this.realAuthorizedForSession = false;
      this.inFlightOrderLock = false;
      this.uncertainOrderHold = false;
      this.cooldownTicksRemaining = 0;
      this.consecutiveLosses = 0;
      this.winningMarketSlot = null;

      this.riskConfig = {
        maxStake: 10,
        maxExposure: 20,
        maxSimultaneous: 1,
        stopLoss: 10,
        stopWin: 15,
        maxConsecutiveLosses: 4,
        cooldownTicks: 3
      };

      // Contratos abertos & Histórico isolado
      this.openContracts = {}; // contractId -> contractObj
      this.history = []; // closed trades
      this.virtualSessionBalance = 100;
      this.realizedProfitTotal = 0;
      this.realizedLossTotal = 0;
      this.sessionNetPL = 0;
      this.wins = 0;
      this.losses = 0;

      // Caixa de diálogo permanente da estratégia
      this.dialogMessages = [];
      this.dialogFilter = 'all'; // 'all' | 'trades' | 'rejects'

      // KAIZÉN ACCU Biblioteca isolada, Cartões Retráteis & Scanner ACCU
      this.library = [];
      this.trash = [];
      this.activeStrategyId = 'accu-builtin-stability-1v';
      this.editingStrategyId = null;
      this.lastBacktestReport = null;
      this.aiGenerating = false;
      this.lastAiGenerated = null;
      this.kaizenCollapsed = {
        library: false,
        scanner: false,
        backtest: false,
        ai: true,
        editor: true
      };
      this.scannerState = {
        running: false,
        abortRequested: false,
        progressDone: 0,
        progressTotal: 0,
        statusText: 'Pronto para analisar estratégias ACCU em múltiplas volatilidades.',
        windowMode: 'all', // '60' | '180' | '350' | 'all'
        results: [],
        testedAt: null
      };

      this._evalTimer = null;
      this._virtualSimInterval = null;
      this._chartRaf = null;
      this._resizeObserver = null;
    }

    // --------------------------------------------------------------------------
    // INICIALIZAÇÃO & PERSISTÊNCIA ISOLADA
    // --------------------------------------------------------------------------
    init() {
      if (this.initialized) return;
      this.initialized = true;
      this.injectStyles();
      this.ensureDom();
      this.hydrateWorkspace(window.state?.accumulatorsData || null);
      this.bindGlobalResize();
      this.renderAll();
    }

    ensureBuiltInLibrary() {
      const builtins = getBuiltInAccuStrategies();
      if (!Array.isArray(this.library)) this.library = [];
      if (!Array.isArray(this.trash)) this.trash = [];
      builtins.forEach(b => {
        const exists = this.library.some(s => s.id === b.id);
        const trashed = this.trash.some(s => s.id === b.id);
        if (!exists && !trashed) {
          this.library.push(JSON.parse(JSON.stringify(b)));
        }
      });
      if (!this.library.some(s => s.id === this.activeStrategyId)) {
        this.activeStrategyId = this.library[0]?.id || 'accu-builtin-stability-1v';
      }
    }

    exportWorkspace() {
      return {
        primaryMarket: this.primaryMarket,
        selectedMarkets: this.selectedMarkets.slice(0, 6),
        growthRate: this.growthRate,
        stake: this.stake,
        takeProfit: this.takeProfit,
        chartMode: this.chartMode,
        candleTicks: this.candleTicks,
        activeStrategyId: this.activeStrategyId,
        riskConfig: { ...this.riskConfig },
        virtualSessionBalance: +Number(this.virtualSessionBalance || 100).toFixed(2),
        history: this.history.slice(0, 120),
        library: this.library.slice(0, 60),
        trash: this.trash.slice(0, 40)
      };
    }

    hydrateWorkspace(data) {
      if (data && typeof data === 'object') {
        if (data.primaryMarket && getVolInfo(data.primaryMarket)) {
          this.primaryMarket = data.primaryMarket;
        }
        if (Array.isArray(data.selectedMarkets) && data.selectedMarkets.length) {
          const defaults = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V'];
          const merged = data.selectedMarkets.slice(0, 6);
          defaults.forEach(d => {
            if (merged.length < 6 && !merged.includes(d)) merged.push(d);
          });
          this.selectedMarkets = merged.slice(0, 6);
        }
        if ([0.01, 0.02, 0.03, 0.04, 0.05].includes(Number(data.growthRate))) {
          this.growthRate = Number(data.growthRate);
        }
        if (Number(data.stake) >= 0.35) this.stake = Number(data.stake);
        if (Number(data.takeProfit) >= 0) this.takeProfit = Number(data.takeProfit);
        if (['deriv', 'candle', 'heikin'].includes(data.chartMode)) {
          this.chartMode = data.chartMode;
        } else if (data.chartMode === 'line') {
          this.chartMode = 'deriv';
        }
        if ([3, 5, 10].includes(Number(data.candleTicks))) {
          this.candleTicks = Number(data.candleTicks);
        }
        if (data.riskConfig && typeof data.riskConfig === 'object') {
          this.riskConfig = { ...this.riskConfig, ...data.riskConfig };
        }
        if (Number.isFinite(Number(data.virtualSessionBalance))) {
          this.virtualSessionBalance = Number(data.virtualSessionBalance);
        }
        if (Array.isArray(data.history)) {
          this.history = data.history.slice(0, 120);
        }
        if (Array.isArray(data.library)) {
          this.library = data.library.filter(s => s && s.marketType === 'accumulators');
        }
        if (Array.isArray(data.trash)) {
          this.trash = data.trash.filter(s => s && s.marketType === 'accumulators');
        }
        if (data.activeStrategyId) this.activeStrategyId = data.activeStrategyId;
      } else {
        this.virtualSessionBalance = Number(window.state?.virtualInitial ?? 100);
      }

      this.ensureBuiltInLibrary();
      this.recomputeStatsFromHistory();
      if (this.domRendered) {
        this.renderAll();
      }
    }

    persistWorkspace() {
      if (window.state) {
        window.state.accumulatorsData = this.exportWorkspace();
      }
      if (typeof window.saveState === 'function') {
        window.saveState();
      }
    }

    recomputeStatsFromHistory() {
      let winPl = 0;
      let lossPl = 0;
      let w = 0;
      let l = 0;
      this.history.forEach(tr => {
        const pl = Number(tr.profit || 0);
        if (pl >= 0) {
          winPl += pl;
          w++;
        } else {
          lossPl += Math.abs(pl);
          l++;
        }
      });
      this.realizedProfitTotal = +winPl.toFixed(2);
      this.realizedLossTotal = +lossPl.toFixed(2);
      this.sessionNetPL = +(winPl - lossPl).toFixed(2);
      this.wins = w;
      this.losses = l;
    }

    getActiveStrategy() {
      return this.library.find(s => s.id === this.activeStrategyId) || this.library[0] || null;
    }

    getRequiredVolatilityCount() {
      if (this.operationMode === 'manual') return 1;
      const s = this.getActiveStrategy();
      return Math.min(6, Math.max(1, Number(s?.volatilityCount || 1)));
    }

    getActiveMarketsList() {
      const count = this.getRequiredVolatilityCount();
      const base = [
        this.primaryMarket || 'R_10',
        this.selectedMarkets[1] || 'R_25',
        this.selectedMarkets[2] || 'R_50',
        this.selectedMarkets[3] || 'R_75',
        this.selectedMarkets[4] || 'R_100',
        this.selectedMarkets[5] || '1HZ10V'
      ];
      const out = [];
      for (let i = 0; i < count; i++) {
        let m = base[i] || ACCU_VOLATILITIES[i % ACCU_VOLATILITIES.length].id;
        if (out.includes(m)) {
          const alt = ACCU_VOLATILITIES.find(v => !out.includes(v.id));
          if (alt) m = alt.id;
        }
        out.push(m);
      }
      return out;
    }

    // --------------------------------------------------------------------------
    // FEED WEBSOCKET INDEPENDENTE & VALIDAÇÃO DERIV `contracts_for`
    // --------------------------------------------------------------------------
    onScreenActivated() {
      this.init();
      this.ensureFeedConnected();
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.reconcileOnReconnect(false);
      this.scheduleQuotePreviewRefresh();
      this.renderAll();
      this.scheduleChartDraw();
    }

    ensureFeedConnected() {
      if (this.feedWs && (this.feedWs.readyState === WebSocket.OPEN || this.feedWs.readyState === WebSocket.CONNECTING)) {
        return;
      }
      if (!window.PUBLIC_WS) return;
      this.feedConnecting = true;
      try {
        const ws = new WebSocket(window.PUBLIC_WS);
        this.feedWs = ws;
        ws.onopen = () => {
          this.feedConnected = true;
          this.feedConnecting = false;
          this.subscribedSymbols.clear();
          this.subscribedSubIds = {};
          this.syncFeedSubscriptions();
          this.verifyActiveMarketsCompatibility();
          this.renderHeaderBar();
        };
        ws.onmessage = (ev) => {
          try {
            const d = JSON.parse(ev.data);
            this.handleFeedMessage(d);
          } catch (_) {}
        };
        ws.onerror = () => {
          this.feedConnected = false;
          this.feedConnecting = false;
          this.renderHeaderBar();
        };
        ws.onclose = () => {
          this.feedConnected = false;
          this.feedConnecting = false;
          this.subscribedSymbols.clear();
          this.subscribedSubIds = {};
          this.renderHeaderBar();
          const scr = document.getElementById('screen-accumulators');
          if (scr && scr.classList.contains('active')) {
            if (this.feedReconnectTimer) clearTimeout(this.feedReconnectTimer);
            this.feedReconnectTimer = setTimeout(() => this.ensureFeedConnected(), 2500);
          }
        };
      } catch (_) {
        this.feedConnecting = false;
      }
    }

    syncFeedSubscriptions() {
      const activeList = this.getActiveMarketsList();
      const needed = new Set(activeList);

      // Pré-carregamento instantâneo de histórico se o gráfico estiver vazio (via publicWs ou feedWs)
      activeList.forEach(sym => {
        if ((this.tickBuffers[sym] || []).length < 30) {
          this.quickPrefetchHistory(sym);
        }
      });

      if (!this.feedWs || this.feedWs.readyState !== WebSocket.OPEN) return;

      // Cancela apenas subscrições que saíram dos slots ativos (evita forget_all lento)
      Array.from(this.subscribedSymbols).forEach(sym => {
        if (!needed.has(sym)) {
          const subId = this.subscribedSubIds[sym];
          if (subId) {
            try {
              this.feedWs.send(JSON.stringify({ forget: subId, req_id: this.feedReqId++ }));
            } catch (_) {}
          }
          delete this.subscribedSubIds[sym];
          this.subscribedSymbols.delete(sym);
        }
      });

      needed.forEach(sym => {
        if (!this.subscribedSymbols.has(sym)) {
          this.subscribedSymbols.add(sym);
          try {
            this.feedWs.send(JSON.stringify({
              ticks_history: sym,
              end: 'latest',
              count: 140,
              style: 'ticks',
              subscribe: 1,
              req_id: this.feedReqId++
            }));
          } catch (_) {}
        }
      });
    }

    quickPrefetchHistory(symbol) {
      if (!symbol || this.prefetchInFlight.has(symbol)) return;
      const ws = (this.feedWs && this.feedWs.readyState === WebSocket.OPEN)
        ? this.feedWs
        : (window.state?.publicWs && window.state.publicWs.readyState === WebSocket.OPEN ? window.state.publicWs : null);
      if (!ws) return;

      this.prefetchInFlight.add(symbol);
      const reqId = this.feedReqId++;
      const cleanup = () => {
        this.prefetchInFlight.delete(symbol);
      };

      const applyTicks = (built) => {
        if (Array.isArray(built) && built.length) {
          const existing = this.tickBuffers[symbol] || [];
          if (!existing.length || existing.length < built.length) {
            this.tickBuffers[symbol] = built.slice(-300);
          }
          const scr = document.getElementById('screen-accumulators');
          if (scr && scr.classList.contains('active')) {
            if (symbol === this.primaryMarket) {
              this.renderLiveReadouts();
            }
            this.updateVolatilityTelemetryOnly();
            this.scheduleChartDraw();
          }
        }
      };

      const timer = setTimeout(() => {
        delete this.feedHistoryWaiters[reqId];
        if (window.state?.historyWaiters) delete window.state.historyWaiters[reqId];
        cleanup();
      }, 4500);

      if (ws === window.state?.publicWs) {
        window.state.historyWaiters = window.state.historyWaiters || {};
        window.state.historyWaiters[reqId] = {
          timer,
          resolve: (d) => {
            cleanup();
            const p = d.history?.prices || [];
            const t = d.history?.times || [];
            const ticks = p.map((pr, idx) => this._buildTickObj(symbol, Number(pr), Number(t[idx] || 0), idx > 0 ? Number(p[idx - 1]) : Number(pr)));
            applyTicks(ticks);
          },
          reject: cleanup
        };
      } else {
        this.feedHistoryWaiters[reqId] = {
          timer,
          symbol,
          resolve: (ticks) => { cleanup(); applyTicks(ticks); },
          reject: cleanup
        };
      }

      try {
        ws.send(JSON.stringify({ ticks_history: symbol, end: 'latest', count: 140, style: 'ticks', req_id: reqId }));
      } catch (_) {
        clearTimeout(timer);
        cleanup();
      }
    }

    fetchHistoryForBacktest(symbol, count = 400) {
      return new Promise((resolve, reject) => {
        const ws = (this.feedWs && this.feedWs.readyState === WebSocket.OPEN)
          ? this.feedWs
          : (window.state?.publicWs && window.state.publicWs.readyState === WebSocket.OPEN ? window.state.publicWs : null);
        if (!ws) {
          const local = this.tickBuffers[symbol];
          if (Array.isArray(local) && local.length >= 40) {
            return resolve(local.slice(-count));
          }
          return reject(new Error('WebSocket Deriv desligado para obter histórico de backtest.'));
        }
        const reqId = this.feedReqId++;
        const timer = setTimeout(() => {
          delete this.feedHistoryWaiters[reqId];
          const local = this.tickBuffers[symbol];
          if (Array.isArray(local) && local.length >= 40) resolve(local.slice(-count));
          else reject(new Error('Timeout ao obter histórico da Deriv.'));
        }, 10000);

        if (ws === window.state?.publicWs) {
          window.state.historyWaiters = window.state.historyWaiters || {};
          window.state.historyWaiters[reqId] = {
            timer,
            resolve: (d) => {
              const p = d.history?.prices || [];
              const t = d.history?.times || [];
              const ticks = p.map((pr, idx) => this._buildTickObj(symbol, Number(pr), Number(t[idx] || 0), idx > 0 ? Number(p[idx - 1]) : Number(pr)));
              resolve(ticks);
            },
            reject
          };
        } else {
          this.feedHistoryWaiters[reqId] = { timer, resolve, reject, symbol };
        }
        ws.send(JSON.stringify({ ticks_history: symbol, end: 'latest', count, style: 'ticks', req_id: reqId }));
      });
    }

    handleFeedMessage(d) {
      if (!d) return;
      if (d.subscription?.id) {
        const subSym = d.tick?.symbol || d.echo_req?.ticks_history;
        if (subSym) this.subscribedSubIds[subSym] = d.subscription.id;
      }
      if (d.msg_type === 'history' && d.history) {
        const sym = d.echo_req?.ticks_history || this.primaryMarket;
        const prices = d.history.prices || [];
        const times = d.history.times || [];
        const built = [];
        for (let i = 0; i < prices.length; i++) {
          const prev = i > 0 ? Number(prices[i - 1]) : Number(prices[i]);
          built.push(this._buildTickObj(sym, Number(prices[i]), Number(times[i] || 0), prev));
        }

        const hw = this.feedHistoryWaiters[d.req_id];
        if (hw) {
          clearTimeout(hw.timer);
          delete this.feedHistoryWaiters[d.req_id];
          hw.resolve(built);
          return;
        }

        this.tickBuffers[sym] = built.slice(-300);
        if (sym === this.primaryMarket) {
          this.renderLiveReadouts();
        }
        this.updateVolatilityTelemetryOnly();
        this.scheduleChartDraw();
        return;
      }

      if (d.msg_type === 'tick' && d.tick) {
        this.onDerivTick(d.tick);
      }
    }

    onDerivTick(tick) {
      if (!tick || !tick.symbol) return;
      const sym = tick.symbol;
      const price = Number(tick.quote);
      const epoch = Number(tick.epoch || Math.floor(Date.now() / 1000));
      if (!Number.isFinite(price)) return;

      if (!this.tickBuffers[sym]) this.tickBuffers[sym] = [];
      const buf = this.tickBuffers[sym];
      const last = buf[buf.length - 1];
      if (last && last.epoch === epoch && Math.abs(last.price - price) < 1e-9) {
        return; // deduplica mesmo tick caso venha de feedWs e state.publicWs
      }

      const prevPrice = last ? last.price : price;
      const tObj = this._buildTickObj(sym, price, epoch, prevPrice);
      buf.push(tObj);
      if (buf.length > 350) buf.shift();

      // Atualiza simulação virtual aberta neste mercado
      this.processVirtualTick(sym, tObj);

      // Atualiza UI sem recriar <select> (preserva dropdown aberto pelo utilizador!)
      const scr = document.getElementById('screen-accumulators');
      if (scr && scr.classList.contains('active')) {
        const isActiveSlot = this.getActiveMarketsList().includes(sym);
        if (sym === this.primaryMarket) {
          this.renderLiveReadouts();
        }
        if (isActiveSlot) {
          this.updateVolatilityTelemetryOnly();
          this.scheduleChartDraw();
        }
      }

      // Dispara ciclo de avaliação IA automática se ativo e em execução
      if (this.running && this.operationMode === 'auto' && this.getActiveMarketsList().includes(sym)) {
        this.onTickAutoEvaluate(sym);
      }
    }

    _buildTickObj(symbol, price, epoch, prevPrice) {
      const delta = +(price - prevPrice).toFixed(6);
      const absDelta = Math.abs(delta);
      const pctDelta = prevPrice > 0 ? +(absDelta / prevPrice * 100).toFixed(5) : 0;
      return {
        symbol,
        price,
        quote: price,
        epoch,
        timeMs: epoch * 1000,
        tickId: `${symbol}_${epoch}_${price}`,
        delta,
        absDelta,
        pctDelta
      };
    }

    async verifyActiveMarketsCompatibility() {
      const gw = window.DerivCentralExecutionGateway;
      if (!gw || typeof gw.getContractsFor !== 'function') return;
      const activeList = this.getActiveMarketsList();
      for (const sym of activeList) {
        const cached = this.contractsForCache[sym];
        if (cached && Date.now() - cached.checkedAt < 180000) continue;
        try {
          const cf = await gw.getContractsFor(sym, gw.getAuthStatus()?.currency || 'USD');
          const available = Array.isArray(cf?.available) ? cf.available : [];
          const accuContracts = available.filter(c => String(c.contract_type || '').toUpperCase() === 'ACCU');
          if (accuContracts.length) {
            const first = accuContracts[0];
            const rates = Array.isArray(first.growth_rate_range) && first.growth_rate_range.length
              ? first.growth_rate_range.map(Number).filter(n => n > 0 && n <= 0.1)
              : [0.01, 0.02, 0.03, 0.04, 0.05];
            this.contractsForCache[sym] = {
              checkedAt: Date.now(),
              supported: true,
              growthRates: rates,
              minStake: Number(first.min_stake || 0.35),
              maxStake: Number(first.max_stake || 5000),
              maxTicks: Number(first.max_contract_duration || first.maximum_ticks || 200),
              rawError: null
            };
          } else {
            this.contractsForCache[sym] = {
              checkedAt: Date.now(),
              supported: false,
              growthRates: [],
              minStake: 0.35,
              maxStake: 0,
              maxTicks: 0,
              rawError: 'Contrato ACCU não retornado pela Deriv em contracts_for.'
            };
          }
        } catch (err) {
          this.contractsForCache[sym] = {
            checkedAt: Date.now(),
            supported: null,
            growthRates: [0.01, 0.02, 0.03, 0.04, 0.05],
            minStake: 0.35,
            maxStake: 1000,
            maxTicks: 100,
            rawError: err?.message || 'Sem resposta contracts_for'
          };
        }
      }
      this.renderVolatilityCards();
      this.renderGrowthRateOptions();
    }

    // --------------------------------------------------------------------------
    // MOTOR DE ANÁLISE ESTATÍSTICA DE VOLATILIDADE PARA ACCU
    // --------------------------------------------------------------------------
    analyzeMarketSnapshot(symbol, growthRate = this.growthRate) {
      const buf = this.tickBuffers[symbol] || [];
      if (buf.length < 10) {
        return {
          market: symbol,
          price: buf[buf.length - 1]?.price || 0,
          ticksCount: buf.length,
          avgAmplitude: 0,
          maxAmplitude: 0,
          spikeRatio: 1,
          stabilityScore: 0,
          breachRiskPct: 100,
          recommendedGrowthRate: 0.01,
          trendBias: 'INSUFICIENTE'
        };
      }

      const recent = buf.slice(-30);
      const deltas = [];
      let sumAbs = 0;
      let maxAbs = 0;
      let signedSum = 0;

      for (let i = 1; i < recent.length; i++) {
        const d = recent[i].price - recent[i - 1].price;
        const ad = Math.abs(d);
        deltas.push(ad);
        sumAbs += ad;
        signedSum += d;
        if (ad > maxAbs) maxAbs = ad;
      }

      const avgAbs = deltas.length ? sumAbs / deltas.length : 0.0001;
      const lastDelta = deltas[deltas.length - 1] || 0;
      const recent5Max = deltas.slice(-5).reduce((m, x) => Math.max(m, x), 0);
      const spikeRatio = avgAbs > 0 ? +(Math.max(lastDelta, recent5Max * 0.85) / avgAbs).toFixed(2) : 1;

      const curPrice = recent[recent.length - 1].price;
      const tickPct = FALLBACK_TICK_PCT_BY_RATE[growthRate] || 0.00043;
      const estBarrierHalf = curPrice * tickPct;
      const avgPct = avgAbs / (curPrice || 1);

      // Avalia historicamente nos últimos ticks quantas vezes |delta| excederia a meia-barreira estimada
      let breaches = 0;
      for (let i = 1; i < recent.length; i++) {
        const step = Math.abs(recent[i].price - recent[i - 1].price);
        if (step >= estBarrierHalf * 0.92) breaches++;
      }
      const breachRiskPct = +((breaches / Math.max(1, recent.length - 1)) * 100).toFixed(1);

      // Score de estabilidade (0..100): penaliza spikes altos, dispersão e rompimentos próximos
      const variance = deltas.reduce((a, b) => a + Math.pow(b - avgAbs, 2), 0) / Math.max(1, deltas.length);
      const stdDev = Math.sqrt(variance);
      const cv = avgAbs > 0 ? stdDev / avgAbs : 1;

      const rawScore = 100
        - Math.max(0, (spikeRatio - 1.2) * 18)
        - Math.min(35, breachRiskPct * 0.9)
        - Math.min(20, cv * 14);
      const stabilityScore = +clamp(rawScore, 0, 100).toFixed(1);

      let recommendedGrowthRate = 0.01;
      if (stabilityScore >= 82 && breachRiskPct <= 8) recommendedGrowthRate = 0.05;
      else if (stabilityScore >= 75 && breachRiskPct <= 14) recommendedGrowthRate = 0.04;
      else if (stabilityScore >= 68 && breachRiskPct <= 20) recommendedGrowthRate = 0.03;
      else if (stabilityScore >= 58 && breachRiskPct <= 28) recommendedGrowthRate = 0.02;

      return {
        market: symbol,
        price: curPrice,
        ticksCount: buf.length,
        avgAmplitude: +avgAbs.toFixed(5),
        maxAmplitude: +maxAbs.toFixed(5),
        avgPctMove: +(avgPct * 100).toFixed(4),
        spikeRatio,
        stabilityScore,
        breachRiskPct,
        estBarrierHalf: +estBarrierHalf.toFixed(5),
        recommendedGrowthRate,
        trendBias: Math.abs(signedSum) < avgAbs * 1.5 ? 'LATERAL' : (signedSum > 0 ? 'ALTA' : 'BAIXA')
      };
    }

    // --------------------------------------------------------------------------
    // COTAÇÃO REAL DERIV & GESTÃO DE RISCO CENTRALIZADA
    // --------------------------------------------------------------------------
    getAccountMode() {
      return window.state?.mode === 'real' ? 'real' : 'simulado';
    }

    getCurrentBankroll() {
      const mode = this.getAccountMode();
      const gw = window.DerivCentralExecutionGateway;
      const auth = gw?.getAuthStatus?.();
      if (mode === 'real') {
        return {
          balance: Number(auth?.balance || 0),
          currency: auth?.currency || 'USD',
          sourceLabel: auth?.connected ? `Deriv ${String(auth.accountType || 'demo').toUpperCase()} (${auth.loginid})` : 'Deriv Desconectada'
        };
      }
      return {
        balance: Number(this.virtualSessionBalance || 0),
        currency: 'USD',
        sourceLabel: 'Banca Virtual ACCU (Simulado)'
      };
    }

    getTotalOpenExposure() {
      return Object.values(this.openContracts).reduce((sum, c) => sum + Number(c.stake || 0), 0);
    }

    validateRiskBeforeEntry(stake, market, isAuto = false) {
      const mode = this.getAccountMode();
      const gw = window.DerivCentralExecutionGateway;
      const s = Number(stake);
      if (!Number.isFinite(s) || s < 0.35) {
        return { ok: false, reason: 'Stake mínima obrigatória da Deriv é $0.35.' };
      }
      if (s > Number(this.riskConfig.maxStake || 10)) {
        return { ok: false, reason: `Stake ($${s.toFixed(2)}) excede Stake Máxima configurada ($${Number(this.riskConfig.maxStake).toFixed(2)}).` };
      }

      if (this.uncertainOrderHold) {
        return { ok: false, reason: 'Pausa de segurança ativa após estado incerto/reconexão. Reconcilie e autorize novamente.' };
      }

      if (this.inFlightOrderLock) {
        return { ok: false, reason: 'Ordem ACCU em envio. Proteção contra envio duplicado ativa.' };
      }

      const openList = Object.values(this.openContracts);
      const maxSim = Math.max(1, Number(this.riskConfig.maxSimultaneous || 1));
      if (openList.length >= maxSim) {
        return { ok: false, reason: `Limite de contratos simultâneos atingido (${openList.length}/${maxSim}).` };
      }

      const newExposure = this.getTotalOpenExposure() + s;
      if (newExposure > Number(this.riskConfig.maxExposure || 20)) {
        return { ok: false, reason: `Exposição total ($${newExposure.toFixed(2)}) excede limite configurado ($${Number(this.riskConfig.maxExposure).toFixed(2)}).` };
      }

      if (Number(this.riskConfig.stopLoss || 0) > 0 && this.sessionNetPL <= -Number(this.riskConfig.stopLoss)) {
        return { ok: false, reason: `Stop Loss da sessão atingido (${fmtSignedUsd(this.sessionNetPL)}).` };
      }
      if (Number(this.riskConfig.stopWin || 0) > 0 && this.sessionNetPL >= Number(this.riskConfig.stopWin)) {
        return { ok: false, reason: `Meta de Lucro da sessão atingida (${fmtSignedUsd(this.sessionNetPL)}).` };
      }

      if (mode === 'real') {
        if (window.AuthSystem && !window.AuthSystem.isApiAllowed()) {
          return { ok: false, reason: 'Operações reais bloqueadas para menores de 18 anos.' };
        }
        const auth = gw?.getAuthStatus?.();
        if (!auth?.connected) {
          return { ok: false, reason: 'Conta Deriv não está conectada via PAT.' };
        }
        if (s > Number(auth.balance || 0)) {
          return { ok: false, reason: `Saldo insuficiente na conta Deriv ($${Number(auth.balance || 0).toFixed(2)}).` };
        }
        if (isAuto && !this.realAuthorizedForSession) {
          return { ok: false, reason: 'Modo automático REAL aguarda autorização explícita do utilizador.' };
        }
      } else {
        if (s > Number(this.virtualSessionBalance || 0)) {
          return { ok: false, reason: `Banca virtual ACCU insuficiente ($${Number(this.virtualSessionBalance || 0).toFixed(2)}).` };
        }
      }

      const cf = this.contractsForCache[market];
      if (cf && cf.supported === false) {
        return { ok: false, reason: `Mercado ${market} não oferece contratos ACCU na Deriv neste momento.` };
      }
      if (cf && cf.minStake && s < cf.minStake) {
        return { ok: false, reason: `Stake abaixo do mínimo da Deriv para ${market} ($${cf.minStake.toFixed(2)}).` };
      }

      return { ok: true };
    }

    async requestAccuProposalQuote({ market, stake, growthRate, takeProfit = 0 }) {
      const gw = window.DerivCentralExecutionGateway;
      const mode = this.getAccountMode();
      const canQueryDeriv = Boolean(
        gw && typeof gw.requestProposal === 'function' &&
        ((window.state?.authWs && window.state.authWs.readyState === 1) || (window.state?.publicWs && window.state.publicWs.readyState === 1))
      );

      if (canQueryDeriv) {
        const authCurrency = gw.getAuthStatus()?.currency || 'USD';
        const res = await gw.requestProposal(
          { id: 'accu-terminal', name: 'Accumulators' },
          market,
          {
            type: 'ACCU',
            growth_rate: Number(growthRate),
            take_profit: Number(takeProfit || 0) > 0 ? Number(takeProfit) : undefined
          },
          Number(stake),
          authCurrency
        );
        if (res && res.success) {
          const cd = res.contract_details || {};
          const preview = {
            market,
            growthRate: Number(growthRate),
            stake: Number(stake),
            takeProfit: Number(takeProfit || 0),
            highBarrier: cd.high_barrier !== undefined ? Number(cd.high_barrier) : null,
            lowBarrier: cd.low_barrier !== undefined ? Number(cd.low_barrier) : null,
            tickSizePct: cd.tick_size_percentage !== undefined ? Number(cd.tick_size_percentage) : null,
            maxTicks: cd.maximum_ticks !== undefined ? Number(cd.maximum_ticks) : 100,
            maxPayout: cd.maximum_payout !== undefined ? Number(cd.maximum_payout) : Number(res.payout || 0),
            askPrice: Number(res.ask || stake),
            spot: Number(res.spot || this.tickBuffers[market]?.slice(-1)[0]?.price || 0),
            id: res.id || null,
            longcode: res.longcode || '',
            receivedAt: Date.now(),
            isRealQuote: true
          };
          if (market === this.primaryMarket) {
            this.livePreviewProposal = preview;
            this.scheduleChartDraw();
          }
          return preview;
        }
        if (mode === 'real') {
          throw new Error(res?.error || 'A Deriv rejeitou a cotação ACCU para estes parâmetros.');
        }
      } else if (mode === 'real') {
        throw new Error('WebSocket Deriv desconectado. Não é possível obter proposal ACCU em Modo REAL.');
      }

      // Simulação virtual offline calibrada (nunca disfarçada como quote real da API)
      const buf = this.tickBuffers[market] || [];
      const spot = Number(buf[buf.length - 1]?.price || 1000);
      const pct = FALLBACK_TICK_PCT_BY_RATE[growthRate] || 0.00043;
      const half = +(spot * pct).toFixed(4);
      const preview = {
        market,
        growthRate: Number(growthRate),
        stake: Number(stake),
        takeProfit: Number(takeProfit || 0),
        highBarrier: +(spot + half).toFixed(4),
        lowBarrier: +(spot - half).toFixed(4),
        tickSizePct: +(pct * 100).toFixed(4),
        maxTicks: 100,
        maxPayout: +(stake * Math.pow(1 + growthRate, 40)).toFixed(2),
        askPrice: Number(stake),
        spot,
        id: null,
        longcode: `Simulação virtual ACCU em ${market} a ${Math.round(growthRate * 100)}% por tick.`,
        receivedAt: Date.now(),
        isRealQuote: false
      };
      if (market === this.primaryMarket) {
        this.livePreviewProposal = preview;
        this.scheduleChartDraw();
      }
      return preview;
    }

    // --------------------------------------------------------------------------
    // COMPRA & VENDA MANUAL + EXECUÇÃO CENTRALIZADA
    // --------------------------------------------------------------------------
    scheduleQuotePreviewRefresh() {
      if (this._quoteDebounceTimer) clearTimeout(this._quoteDebounceTimer);
      this._quoteDebounceTimer = setTimeout(() => {
        this._quoteDebounceTimer = null;
        this.refreshProposalPreview(true);
      }, 280);
    }

    async refreshProposalPreview(silent = false) {
      const market = this.primaryMarket;
      if (!silent) {
        this.pushDialog('PROPOSTA', 'Terminal Manual', market, `Solicitando cotação ACCU (${Math.round(this.growthRate * 100)}%, stake ${fmtUsd(this.stake)})...`);
      }
      try {
        const quote = await this.requestAccuProposalQuote({
          market,
          stake: this.stake,
          growthRate: this.growthRate,
          takeProfit: this.takeProfit
        });
        const srcTag = quote.isRealQuote ? 'Deriv API' : 'Prévia Local';
        if (!silent) {
          this.pushDialog(
            'PROPOSTA',
            'Terminal Manual',
            market,
            `Cotação (${srcTag}): Barreiras [${quote.lowBarrier ?? '—'} .. ${quote.highBarrier ?? '—'}] | Máx. Ticks: ${quote.maxTicks} | Retorno Máx.: ${fmtUsd(quote.maxPayout)}.`
          );
          if (typeof window.toast === 'function') window.toast(`Cotação ACCU atualizada (${srcTag}).`);
        }
        this.renderManualPanel();
        this.renderLiveReadouts();
        this.scheduleChartDraw();
      } catch (err) {
        if (!silent) {
          this.pushDialog('RECUSA', 'Terminal Manual', market, `Erro ao obter cotação: ${err.message}`);
          if (typeof window.toast === 'function') window.toast(`⚠️ ${err.message}`);
        }
      }
    }

    async initiateManualBuy() {
      const market = this.primaryMarket;
      const risk = this.validateRiskBeforeEntry(this.stake, market, false);
      if (!risk.ok) {
        this.pushDialog('RECUSA', 'Manual BUY', market, risk.reason);
        if (typeof window.toast === 'function') window.toast(`⚠️ ${risk.reason}`);
        return;
      }

      try {
        this.pushDialog('PROPOSTA', 'Manual BUY', market, `A preparar confirmação BUY ACCU em ${market} (${Math.round(this.growthRate * 100)}% · ${fmtUsd(this.stake)})...`);
        const quote = await this.requestAccuProposalQuote({
          market,
          stake: this.stake,
          growthRate: this.growthRate,
          takeProfit: this.takeProfit
        });
        this.pendingManualConfirm = quote;
        this.renderManualConfirmModal();
      } catch (err) {
        this.pushDialog('RECUSA', 'Manual BUY', market, `Falha na cotação BUY: ${err.message}`);
        if (typeof window.toast === 'function') window.toast(`⚠️ ${err.message}`);
      }
    }

    async confirmManualBuy() {
      const quote = this.pendingManualConfirm;
      if (!quote) return;
      this.pendingManualConfirm = null;
      this.renderManualConfirmModal();
      await this.executeAccuOrder({
        market: quote.market,
        stake: quote.stake,
        growthRate: quote.growthRate,
        takeProfit: quote.takeProfit,
        sourceName: 'Manual BUY',
        strategyId: null,
        existingQuote: quote,
        isAuto: false
      });
    }

    cancelManualBuy() {
      this.pendingManualConfirm = null;
      this.renderManualConfirmModal();
    }

    async executeAccuOrder({ market, stake, growthRate, takeProfit = 0, sourceName = 'ACCU', strategyId = null, existingQuote = null, isAuto = false }) {
      const risk = this.validateRiskBeforeEntry(stake, market, isAuto);
      if (!risk.ok) {
        this.pushDialog('RISCO', sourceName, market, risk.reason);
        return { ok: false, reason: risk.reason };
      }

      this.inFlightOrderLock = true;
      const mode = this.getAccountMode();
      try {
        const quote = (existingQuote && Date.now() - existingQuote.receivedAt < 12000 && (!existingQuote.isRealQuote === (mode !== 'real')))
          ? existingQuote
          : await this.requestAccuProposalQuote({ market, stake, growthRate, takeProfit });

        if (mode === 'real') {
          const gw = window.DerivCentralExecutionGateway;
          if (!quote.id) {
            throw new Error('Proposal ID ausente para compra real na Deriv.');
          }
          const buyRes = await gw.buyProposal(quote.id, quote.askPrice || stake);
          const contractId = String(buyRes.contract_id);
          const buyPrice = Number(buyRes.buy_price || stake);
          const startEpoch = Number(buyRes.start_time || Math.floor(Date.now() / 1000));
          const entrySpot = Number(quote.spot || this.tickBuffers[market]?.slice(-1)[0]?.price || 0);

          const contract = {
            contractId,
            mode: 'real',
            market,
            strategyId,
            strategyName: sourceName,
            growthRate: Number(growthRate),
            stake: buyPrice,
            takeProfit: Number(takeProfit || 0),
            entrySpot,
            currentSpot: entrySpot,
            entryEpoch: startEpoch,
            highBarrier: quote.highBarrier,
            lowBarrier: quote.lowBarrier,
            bidPrice: buyPrice,
            profit: 0,
            profitPct: 0,
            tickCount: 0,
            maxTicks: quote.maxTicks || 100,
            isValidToSell: false,
            status: 'open',
            subscriptionId: null
          };
          this.openContracts[contractId] = contract;
          this.chartMarkers.push({
            epoch: startEpoch,
            price: entrySpot,
            kind: 'entry',
            symbol: market,
            contractId,
            label: `BUY ${Math.round(growthRate * 100)}%`
          });
          if (this.chartMarkers.length > 80) this.chartMarkers.shift();

          gw.subscribeOpenContract(contractId);
          this.pushDialog(
            'COMPRA',
            sourceName,
            market,
            `Ordem REAL aberta #${contractId} | Stake ${fmtUsd(buyPrice)} | Taxa ${Math.round(growthRate * 100)}% | Barreiras [${quote.lowBarrier ?? '—'} .. ${quote.highBarrier ?? '—'}].`
          );
          this.renderAll();
          this.scheduleChartDraw();
          window.MobileRadialMenu?.syncFloatingEngineState?.();
          return { ok: true, contractId };
        }

        // Modo SIMULADO: abre contrato virtual acompanhado tick a tick
        const contractId = `SIM-ACCU-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const lastTick = this.tickBuffers[market]?.slice(-1)[0];
        const entrySpot = Number(lastTick?.price || quote.spot || 1000);
        const startEpoch = Number(lastTick?.epoch || Math.floor(Date.now() / 1000));
        const pct = quote.tickSizePct ? (quote.tickSizePct / 100) : (FALLBACK_TICK_PCT_BY_RATE[growthRate] || 0.00043);
        const half = +(entrySpot * pct).toFixed(5);

        this.virtualSessionBalance = +(this.virtualSessionBalance - stake).toFixed(2);
        const contract = {
          contractId,
          mode: 'simulado',
          market,
          strategyId,
          strategyName: sourceName,
          growthRate: Number(growthRate),
          stake: Number(stake),
          takeProfit: Number(takeProfit || 0),
          entrySpot,
          currentSpot: entrySpot,
          entryEpoch: startEpoch,
          highBarrier: quote.highBarrier ?? +(entrySpot + half).toFixed(5),
          lowBarrier: quote.lowBarrier ?? +(entrySpot - half).toFixed(5),
          barrierHalf: half,
          bidPrice: Number(stake),
          profit: 0,
          profitPct: 0,
          tickCount: 0,
          maxTicks: quote.maxTicks || 100,
          isValidToSell: false, // Deriv geralmente permite venda a partir do 1.º tick
          status: 'open'
        };
        this.openContracts[contractId] = contract;
        this.chartMarkers.push({
          epoch: startEpoch,
          price: entrySpot,
          kind: 'entry',
          symbol: market,
          contractId,
          label: `BUY ${Math.round(growthRate * 100)}%`
        });
        if (this.chartMarkers.length > 80) this.chartMarkers.shift();

        this.pushDialog(
          'COMPRA',
          sourceName,
          market,
          `Ordem SIMULADA aberta #${contractId} | Stake ${fmtUsd(stake)} | Taxa ${Math.round(growthRate * 100)}% | Barreiras [${contract.lowBarrier} .. ${contract.highBarrier}].`
        );
        this.renderAll();
        this.scheduleChartDraw();
        window.MobileRadialMenu?.syncFloatingEngineState?.();
        return { ok: true, contractId };
      } catch (err) {
        const msg = err?.message || 'Erro ao executar compra ACCU.';
        if (/timeout|tempo limite/i.test(msg) && mode === 'real') {
          this.uncertainOrderHold = true;
          this.pushDialog('RISCO', sourceName, market, `Tempo limite na compra REAL (${msg}). Modo de segurança ativado para evitar duplicação — verifique contratos abertos.`);
          this.reconcileOnReconnect(true);
        } else {
          this.pushDialog('RECUSA', sourceName, market, `Falha na ordem: ${msg}`);
        }
        if (typeof window.toast === 'function') window.toast(`⚠️ ${msg}`);
        return { ok: false, reason: msg };
      } finally {
        this.inFlightOrderLock = false;
      }
    }

    // --------------------------------------------------------------------------
    // CONTROLO DE CONTRATOS REAL (`proposal_open_contract`) E SIMULADO
    // --------------------------------------------------------------------------
    hasContract(contractId, poc = null) {
      if (contractId && this.openContracts[String(contractId)]) return true;
      if (poc && String(poc.contract_type || '').toUpperCase() === 'ACCU') return true;
      return false;
    }

    handleOpenContract(poc) {
      if (!poc || !poc.contract_id) return;
      const cid = String(poc.contract_id);
      let c = this.openContracts[cid];
      if (!c && String(poc.contract_type || '').toUpperCase() === 'ACCU') {
        // Contrato reconciliado após reconexão
        c = {
          contractId: cid,
          mode: 'real',
          market: poc.underlying || this.primaryMarket,
          strategyId: null,
          strategyName: 'Reconciliado Deriv',
          growthRate: Number(poc.growth_rate || this.growthRate),
          stake: Number(poc.buy_price || 0),
          takeProfit: Number(poc.limit_order?.take_profit || 0),
          entrySpot: Number(poc.entry_spot || poc.entry_tick || 0),
          currentSpot: Number(poc.current_spot || poc.entry_spot || 0),
          entryEpoch: Number(poc.entry_tick_time || poc.date_start || Math.floor(Date.now() / 1000)),
          highBarrier: poc.high_barrier !== undefined ? Number(poc.high_barrier) : null,
          lowBarrier: poc.low_barrier !== undefined ? Number(poc.low_barrier) : null,
          bidPrice: Number(poc.bid_price || poc.buy_price || 0),
          profit: Number(poc.profit || 0),
          profitPct: Number(poc.profit_percentage || 0),
          tickCount: Number(poc.tick_count || poc.tick_passed || 0),
          maxTicks: Number(poc.tick_expiry_count || poc.maximum_ticks || 100),
          isValidToSell: Number(poc.is_valid_to_sell) === 1,
          status: poc.status || 'open',
          subscriptionId: poc.id || null
        };
        this.openContracts[cid] = c;
      }
      if (!c) return;

      c.subscriptionId = poc.id || c.subscriptionId;
      if (poc.entry_spot !== undefined) c.entrySpot = Number(poc.entry_spot);
      if (poc.current_spot !== undefined) c.currentSpot = Number(poc.current_spot);
      if (poc.high_barrier !== undefined && poc.high_barrier !== null) c.highBarrier = Number(poc.high_barrier);
      if (poc.low_barrier !== undefined && poc.low_barrier !== null) c.lowBarrier = Number(poc.low_barrier);
      if (poc.bid_price !== undefined) c.bidPrice = Number(poc.bid_price);
      if (poc.profit !== undefined) c.profit = Number(poc.profit);
      if (poc.profit_percentage !== undefined) {
        c.profitPct = Number(poc.profit_percentage);
      } else if (c.stake > 0) {
        c.profitPct = +(c.profit / c.stake * 100).toFixed(2);
      }
      if (poc.tick_count !== undefined) c.tickCount = Number(poc.tick_count);
      else if (poc.tick_passed !== undefined) c.tickCount = Number(poc.tick_passed);
      else if (Array.isArray(poc.ticks_stayed_in)) c.tickCount = poc.ticks_stayed_in.length;

      c.isValidToSell = Number(poc.is_valid_to_sell) === 1;
      const isFinished = Number(poc.is_sold) === 1 || ['won', 'lost', 'sold'].includes(String(poc.status || '').toLowerCase());

      if (!isFinished) {
        if (c._forceCloseOnNextTick && c.isValidToSell && !c._sellRequested) {
          this.executeSellContract(c.contractId, 'Fecho imediato (STOP)');
          return;
        }
        // Verifica regra shouldSell da estratégia IA quando modo automático está ativo
        if (this.running && this.operationMode === 'auto' && c.strategyId && c.isValidToSell && !c._sellRequested) {
          this.evaluateAutoSell(c);
        }
        this.renderFinancialCards();
        this.renderActiveContractsPanel();
        this.renderManualPanel();
        this.scheduleChartDraw();
        return;
      }

      // Contrato fechado
      delete this.openContracts[cid];
      const finalPl = Number(poc.profit || 0);
      const payout = Number(poc.sell_price ?? poc.payout ?? Math.max(0, c.stake + finalPl));
      const exitSpot = Number(poc.exit_tick || poc.current_spot || c.currentSpot || c.entrySpot);
      const exitEpoch = Number(poc.exit_tick_time || poc.sell_time || Math.floor(Date.now() / 1000));
      const win = finalPl > 0 || poc.status === 'won';

      if (window.state?.auth?.activeAccount) {
        if (poc.balance_after !== undefined) {
          window.state.auth.activeAccount.balance = Number(poc.balance_after);
        } else {
          window.DerivCentralExecutionGateway?.refreshBalance?.();
        }
        if (typeof window.renderAccountCardUI === 'function') window.renderAccountCardUI();
      }
      if (c.subscriptionId) {
        window.DerivCentralExecutionGateway?.forgetSubscription?.(c.subscriptionId);
      }

      const exitReason = poc.status === 'sold'
        ? (c._sellReason || 'SELL / Take Profit')
        : (win ? 'Take Profit / Meta' : 'Barreira atingida');

      this.finalizeClosedContract(c, {
        profit: finalPl,
        payout,
        exitSpot,
        exitEpoch,
        win,
        exitReason,
        balanceAfter: window.state?.auth?.activeAccount?.balance
      });
    }

    processVirtualTick(symbol, tick) {
      const contracts = Object.values(this.openContracts).filter(c => c.mode === 'simulado' && c.market === symbol);
      if (!contracts.length) return;

      contracts.forEach(c => {
        c.tickCount++;
        c.currentSpot = tick.price;
        c.isValidToSell = c.tickCount >= 1;

        // Verifica rompimento da barreira superior ou inferior
        const breached = (c.highBarrier !== null && tick.price >= c.highBarrier) ||
                         (c.lowBarrier !== null && tick.price <= c.lowBarrier);

        if (breached) {
          delete this.openContracts[c.contractId];
          this.finalizeClosedContract(c, {
            profit: -c.stake,
            payout: 0,
            exitSpot: tick.price,
            exitEpoch: tick.epoch,
            win: false,
            exitReason: tick.price >= c.highBarrier ? 'Barreira Superior Atingida' : 'Barreira Inferior Atingida',
            balanceAfter: this.virtualSessionBalance
          });
          return;
        }

        // Tick seguro: atualiza barreiras móveis ao redor do novo spot e cresce valor acumulado
        if (c.barrierHalf) {
          c.highBarrier = +(tick.price + c.barrierHalf).toFixed(5);
          c.lowBarrier = +(tick.price - c.barrierHalf).toFixed(5);
        }
        c.bidPrice = +(c.stake * Math.pow(1 + c.growthRate, c.tickCount)).toFixed(2);
        c.profit = +(c.bidPrice - c.stake).toFixed(2);
        c.profitPct = c.stake > 0 ? +((c.profit / c.stake) * 100).toFixed(2) : 0;

        // Take profit automático configurado
        if (c.takeProfit > 0 && c.profit >= c.takeProfit) {
          delete this.openContracts[c.contractId];
          const payout = +(c.stake + c.profit).toFixed(2);
          this.virtualSessionBalance = +(this.virtualSessionBalance + payout).toFixed(2);
          this.finalizeClosedContract(c, {
            profit: c.profit,
            payout,
            exitSpot: tick.price,
            exitEpoch: tick.epoch,
            win: true,
            exitReason: `Take Profit ($${c.takeProfit.toFixed(2)})`,
            balanceAfter: this.virtualSessionBalance
          });
          return;
        }

        // Meta máxima de ticks
        if (c.tickCount >= c.maxTicks) {
          delete this.openContracts[c.contractId];
          const payout = c.bidPrice;
          this.virtualSessionBalance = +(this.virtualSessionBalance + payout).toFixed(2);
          this.finalizeClosedContract(c, {
            profit: c.profit,
            payout,
            exitSpot: tick.price,
            exitEpoch: tick.epoch,
            win: c.profit >= 0,
            exitReason: `Máximo de ticks (${c.maxTicks})`,
            balanceAfter: this.virtualSessionBalance
          });
          return;
        }

        if (c._forceCloseOnNextTick && c.isValidToSell && !c._sellRequested) {
          this.executeSellContract(c.contractId, 'Fecho imediato (STOP)');
          return;
        }

        // Regra shouldSell da estratégia IA se ativo
        if (this.running && this.operationMode === 'auto' && c.strategyId && c.isValidToSell && !c._sellRequested) {
          this.evaluateAutoSell(c);
        }
      });

      this.renderFinancialCards();
      this.renderActiveContractsPanel();
      this.renderManualPanel();
      this.scheduleChartDraw();
    }

    evaluateAutoSell(contract) {
      const strat = this.library.find(s => s.id === contract.strategyId);
      if (!strat) return;
      try {
        const compiled = compileAccuStrategy(strat);
        if (!compiled || typeof compiled.shouldSell !== 'function') return;
        const snap = this.analyzeMarketSnapshot(contract.market, contract.growthRate);
        const decision = compiled.shouldSell(contract, snap, {
          takeProfitPct: strat.takeProfitPct || this.autoTakeProfitPct,
          maxTicks: strat.maxTicks || this.autoMaxTicks,
          thresholds: strat.thresholds || {}
        });
        if (decision && decision.sell) {
          this.executeSellContract(contract.contractId, decision.reason || 'Regra de saída da estratégia');
        }
      } catch (_) {}
    }

    requestSellManualConfirm(contractId = null) {
      const openList = Object.values(this.openContracts);
      if (!openList.length) {
        if (typeof window.toast === 'function') window.toast('Nenhum contrato ACCU ativo para vender.');
        return;
      }
      const target = contractId ? this.openContracts[String(contractId)] : openList[0];
      if (!target) return;
      if (!target.isValidToSell) {
        const msg = 'Deriv ainda não habilitou a venda antecipada (is_valid_to_sell != 1). Aguarde o próximo tick.';
        this.pushDialog('RECUSA', 'Manual SELL', target.market, msg);
        if (typeof window.toast === 'function') window.toast(`⚠️ ${msg}`);
        return;
      }
      this.pendingSellConfirmId = target.contractId;
      this.renderSellConfirmModal();
    }

    async confirmManualSell() {
      const cid = this.pendingSellConfirmId;
      this.pendingSellConfirmId = null;
      this.renderSellConfirmModal();
      if (!cid) return;
      await this.executeSellContract(cid, 'SELL Manual confirmado');
    }

    cancelManualSell() {
      this.pendingSellConfirmId = null;
      this.renderSellConfirmModal();
    }

    async executeSellContract(contractId, reason = 'SELL antecipado') {
      const c = this.openContracts[String(contractId)];
      if (!c || c._sellRequested) return;
      if (!c.isValidToSell) {
        this.pushDialog('RECUSA', 'SELL', c.market, 'Contrato não elegível para venda antecipada neste tick.');
        return;
      }

      c._sellRequested = true;
      c._sellReason = reason;
      if (c.mode === 'real') {
        try {
          this.pushDialog('VENDA', c.strategyName || 'SELL', c.market, `Enviando ordem SELL #${c.contractId} (${reason})...`);
          const gw = window.DerivCentralExecutionGateway;
          const sellRes = await gw.sellContract(c.contractId, 0);
          // O fechamento definitivo também chega pelo proposal_open_contract; garantimos fallback caso já tenha liquidado
          if (sellRes && this.openContracts[c.contractId]) {
            const soldFor = Number(sellRes.sold_for || c.bidPrice);
            const finalPl = +(soldFor - c.stake).toFixed(2);
            delete this.openContracts[c.contractId];
            if (c.subscriptionId) gw.forgetSubscription?.(c.subscriptionId);
            gw.refreshBalance?.();
            this.finalizeClosedContract(c, {
              profit: finalPl,
              payout: soldFor,
              exitSpot: c.currentSpot,
              exitEpoch: Math.floor(Date.now() / 1000),
              win: finalPl >= 0,
              exitReason: reason,
              balanceAfter: window.state?.auth?.activeAccount?.balance
            });
          }
        } catch (err) {
          c._sellRequested = false;
          this.pushDialog('RECUSA', 'SELL', c.market, `Erro ao vender #${c.contractId}: ${err.message}`);
          if (typeof window.toast === 'function') window.toast(`⚠️ ${err.message}`);
        }
        return;
      }

      // Simulado
      delete this.openContracts[c.contractId];
      const payout = Number(c.bidPrice || c.stake);
      const finalPl = +(payout - c.stake).toFixed(2);
      this.virtualSessionBalance = +(this.virtualSessionBalance + payout).toFixed(2);
      const lastTick = this.tickBuffers[c.market]?.slice(-1)[0];
      this.finalizeClosedContract(c, {
        profit: finalPl,
        payout,
        exitSpot: lastTick?.price || c.currentSpot,
        exitEpoch: lastTick?.epoch || Math.floor(Date.now() / 1000),
        win: finalPl >= 0,
        exitReason: reason,
        balanceAfter: this.virtualSessionBalance
      });
    }

    finalizeClosedContract(c, outcome) {
      const pl = Number(outcome.profit || 0);
      const win = Boolean(outcome.win);
      if (win) {
        this.consecutiveLosses = 0;
      } else {
        this.consecutiveLosses++;
      }

      this.chartMarkers.push({
        epoch: Number(outcome.exitEpoch || Math.floor(Date.now() / 1000)),
        price: Number(outcome.exitSpot || c.currentSpot || c.entrySpot),
        kind: win ? (String(outcome.exitReason).includes('SELL') ? 'sold' : 'win') : 'loss',
        symbol: c.market,
        contractId: c.contractId,
        label: `${win ? '+' : ''}${pl.toFixed(2)}`
      });
      if (this.chartMarkers.length > 80) this.chartMarkers.shift();

      const rec = {
        id: c.contractId,
        time: new Date().toLocaleTimeString(),
        timestamp: new Date().toISOString(),
        mode: c.mode,
        market: c.market,
        strategyId: c.strategyId,
        strategyName: c.strategyName || 'Manual',
        growthRate: c.growthRate,
        stake: +Number(c.stake).toFixed(2),
        ticks: Number(c.tickCount || 0),
        payout: +Number(outcome.payout || 0).toFixed(2),
        profit: +pl.toFixed(2),
        win,
        exitReason: outcome.exitReason || (win ? 'Ganho' : 'Perda'),
        balanceAfter: outcome.balanceAfter !== undefined ? +Number(outcome.balanceAfter).toFixed(2) : null
      };
      this.history.unshift(rec);
      if (this.history.length > 120) this.history.pop();

      if (c.strategyId) {
        const libStrat = this.library.find(s => s.id === c.strategyId);
        if (libStrat) {
          libStrat.usageHistory = Array.isArray(libStrat.usageHistory) ? libStrat.usageHistory : [];
          libStrat.usageHistory.unshift({
            at: rec.timestamp,
            market: rec.market,
            mode: rec.mode,
            profit: rec.profit,
            ticks: rec.ticks,
            win: rec.win
          });
          if (libStrat.usageHistory.length > 30) libStrat.usageHistory.pop();
        }
      }

      this.recomputeStatsFromHistory();
      this.cooldownTicksRemaining = Number(this.riskConfig.cooldownTicks || 3);

      this.pushDialog(
        win ? 'WIN' : 'LOSS',
        rec.strategyName,
        c.market,
        `${win ? 'WIN' : 'LOSS'} ${fmtSignedUsd(pl)} em ${c.tickCount} tick(s) · Motivo: ${rec.exitReason}.`
      );

      if (this.running) {
        if (!win && this.consecutiveLosses >= Number(this.riskConfig.maxConsecutiveLosses || 4)) {
          this.stopAuto(`Pausa de proteção: ${this.consecutiveLosses} perdas consecutivas.`);
        } else if (Number(this.riskConfig.stopLoss || 0) > 0 && this.sessionNetPL <= -Number(this.riskConfig.stopLoss)) {
          this.stopAuto(`Stop Loss atingido (${fmtSignedUsd(this.sessionNetPL)}).`);
        } else if (Number(this.riskConfig.stopWin || 0) > 0 && this.sessionNetPL >= Number(this.riskConfig.stopWin)) {
          this.stopAuto(`Meta de Lucro atingida (${fmtSignedUsd(this.sessionNetPL)}).`);
        }
      }

      if (window.TradeSoundEngine) {
        window.TradeSoundEngine.notifyResult({
          tradeId: c.contractId,
          win,
          profit: pl,
          settled: true
        });
      }

      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      window.MobileRadialMenu?.syncFloatingEngineState?.();
    }

    async reconcileOnReconnect(fromErrorHold = false) {
      const gw = window.DerivCentralExecutionGateway;
      if (!gw || !gw.isSocketOpen?.()) return;
      try {
        const pf = await gw.fetchPortfolio();
        const contracts = Array.isArray(pf?.contracts) ? pf.contracts : [];
        const accuOpen = contracts.filter(ct => String(ct.contract_type || '').toUpperCase() === 'ACCU');
        if (accuOpen.length) {
          for (const ct of accuOpen) {
            const poc = await gw.fetchOpenContractOnce(ct.contract_id);
            if (poc) {
              this.handleOpenContract(poc);
              gw.subscribeOpenContract(ct.contract_id);
            }
          }
          this.pushDialog('RECONCILIACAO', 'Deriv Gateway', this.primaryMarket, `Reconciliados ${accuOpen.length} contrato(s) ACCU aberto(s) na Deriv após ligação.`);
        } else if (fromErrorHold) {
          this.pushDialog('RECONCILIACAO', 'Deriv Gateway', this.primaryMarket, 'Portfólio Deriv verificado: sem ordens ACCU duplicadas em aberto.');
        }
      } catch (_) {}
    }

    onAuthReconnected() {
      // Regra de segurança: NUNCA retoma automaticamente operações REAL após desconexão sem autorização explícita
      if (this.running && this.getAccountMode() === 'real') {
        this.realAuthorizedForSession = false;
        this.stopAuto('Conexão Deriv foi interrompida e restabelecida — requer nova autorização explícita.');
      }
      this.reconcileOnReconnect(true);
    }

    // --------------------------------------------------------------------------
    // MODO AUTOMÁTICO / IA & PARAGEM IMEDIATA (INCLUDING SPHERE MANUAL SELL)
    // --------------------------------------------------------------------------
    hasOpenContracts() {
      return Object.keys(this.openContracts || {}).length > 0;
    }

    getEngineStatus() {
      return {
        running: this.running,
        hasOpenContracts: this.hasOpenContracts(),
        initializing: this.initializing,
        stopping: this.stopping,
        error: this.lastError
      };
    }

    syncStartStopUiImmediate() {
      const btn = document.getElementById('accuAutoStartStopBtn');
      if (btn) {
        btn.className = `btn ${this.running ? 'danger' : 'primary'}`;
        btn.textContent = this.running ? '■ PARAR IA' : '▶ START IA ACCU';
      }
      window.MobileRadialMenu?.syncFloatingEngineState?.();
    }

    async toggleAuto() {
      if (this.running) {
        this.stopAuto('Parado pelo utilizador');
        return { ok: true };
      }
      return await this.startAuto();
    }

    async forceStopOrSellImmediate() {
      if (this.running) {
        this.stopAuto('Paragem imediata via botão STOP');
      }

      const openList = Object.values(this.openContracts || {});
      if (!openList.length) {
        return { ok: true };
      }

      this.pendingSellConfirmId = null;
      this.renderSellConfirmModal();

      const gw = window.DerivCentralExecutionGateway;
      for (const c of openList) {
        if (!c || c._sellRequested) continue;
        if (c.mode === 'simulado') {
          delete this.openContracts[c.contractId];
          const payout = Number(c.bidPrice || c.stake || 0);
          const finalPl = +(payout - c.stake).toFixed(2);
          this.virtualSessionBalance = +(this.virtualSessionBalance + payout).toFixed(2);
          const lastTick = this.tickBuffers[c.market]?.slice(-1)[0];
          this.finalizeClosedContract(c, {
            profit: finalPl,
            payout,
            exitSpot: lastTick?.price || c.currentSpot,
            exitEpoch: lastTick?.epoch || Math.floor(Date.now() / 1000),
            win: finalPl >= 0,
            exitReason: 'Fecho imediato (STOP)',
            balanceAfter: this.virtualSessionBalance
          });
        } else {
          if (c.isValidToSell) {
            await this.executeSellContract(c.contractId, 'Fecho imediato (STOP)');
          } else {
            // Tenta venda imediata na Deriv; se ainda não liberada (0 ticks), marca fecho automático no 1.º tick elegível
            c._forceCloseOnNextTick = true;
            try {
              if (gw && typeof gw.sellContract === 'function') {
                c._sellRequested = true;
                c._sellReason = 'Fecho imediato (STOP)';
                const sellRes = await gw.sellContract(c.contractId, 0);
                if (sellRes && this.openContracts[c.contractId]) {
                  const soldFor = Number(sellRes.sold_for || c.bidPrice);
                  const finalPl = +(soldFor - c.stake).toFixed(2);
                  delete this.openContracts[c.contractId];
                  if (c.subscriptionId) gw.forgetSubscription?.(c.subscriptionId);
                  gw.refreshBalance?.();
                  this.finalizeClosedContract(c, {
                    profit: finalPl,
                    payout: soldFor,
                    exitSpot: c.currentSpot,
                    exitEpoch: Math.floor(Date.now() / 1000),
                    win: finalPl >= 0,
                    exitReason: 'Fecho imediato (STOP)',
                    balanceAfter: window.state?.auth?.activeAccount?.balance
                  });
                }
              }
            } catch (_) {
              c._sellRequested = false;
              this.pushDialog('VENDA', c.strategyName || 'STOP', c.market, `Aguardando 1.º tick elegível da Deriv para encerrar #${c.contractId} imediatamente.`);
              if (typeof window.toast === 'function') window.toast('⏹ Fecho imediato armado para o 1.º tick elegível da Deriv.');
            }
          }
        }
      }

      this.syncStartStopUiImmediate();
      return { ok: true };
    }

    async startAuto() {
      this.lastError = null;
      this.operationMode = 'auto';
      const strat = this.getActiveStrategy();
      if (!strat) {
        this.lastError = 'Nenhuma estratégia ACCU selecionada.';
        return { ok: false, error: this.lastError };
      }

      const mode = this.getAccountMode();
      if (mode === 'real') {
        const gw = window.DerivCentralExecutionGateway;
        if (!gw?.getAuthStatus?.().connected) {
          this.lastError = 'Conecte sua conta Deriv via PAT para operar em Modo REAL.';
          if (typeof window.toast === 'function') window.toast(`⚠️ ${this.lastError}`);
          return { ok: false, error: this.lastError };
        }
        // Exige autorização explícita para REAL
        this.pendingRealAuthModal = true;
        this.renderRealAuthModal();
        return { ok: true, awaitingAuth: true };
      }

      return this._activateAutoLoop(false);
    }

    confirmRealAutoStart() {
      this.pendingRealAuthModal = false;
      this.renderRealAuthModal();
      this._activateAutoLoop(true);
    }

    cancelRealAutoStart() {
      this.pendingRealAuthModal = false;
      this.renderRealAuthModal();
    }

    _activateAutoLoop(realAuthorized) {
      this.uncertainOrderHold = false;
      this.realAuthorizedForSession = Boolean(realAuthorized);
      this.running = true;
      this.stopping = false;
      this.winningMarketSlot = null;
      this.syncStartStopUiImmediate();
      this.ensureFeedConnected();
      this.syncFeedSubscriptions();

      const strat = this.getActiveStrategy();
      const mkts = this.getActiveMarketsList();
      this.pushDialog(
        'ANALISE',
        strat?.name || 'Estratégia ACCU',
        mkts.join(', '),
        `Modo Automático INICIADO (${this.getAccountMode().toUpperCase()}). Monitorizando ${mkts.length} volatilidade(s) com taxa base ${Math.round(this.growthRate * 100)}% e stake ${fmtUsd(this.stake)}.`
      );
      this.renderAutoPanel();
      this.renderHeaderBar();
      window.MobileRadialMenu?.syncFloatingEngineState?.();
      return { ok: true };
    }

    stopAuto(reason = 'Parado') {
      this.running = false;
      this.stopping = false;
      this.initializing = false;
      this.realAuthorizedForSession = false;
      this.winningMarketSlot = null;
      this.syncStartStopUiImmediate();
      this.pushDialog('RISCO', this.getActiveStrategy()?.name || 'Motor ACCU', this.primaryMarket, `Execução automática parada: ${reason}`);
      this.renderAutoPanel();
      this.renderHeaderBar();
      this.updateVolatilityTelemetryOnly();
      window.MobileRadialMenu?.syncFloatingEngineState?.();
    }

    onTickAutoEvaluate(symbol) {
      if (!this.running || this.operationMode !== 'auto') return;
      if (this.inFlightOrderLock || this.uncertainOrderHold) return;
      if (Object.keys(this.openContracts).length >= Math.max(1, Number(this.riskConfig.maxSimultaneous || 1))) {
        return;
      }
      if (this.cooldownTicksRemaining > 0) {
        this.cooldownTicksRemaining--;
        return;
      }

      const strat = this.getActiveStrategy();
      if (!strat) return;
      let compiled = null;
      try {
        compiled = compileAccuStrategy(strat);
      } catch (err) {
        this.stopAuto(`Erro ao compilar estratégia: ${err.message}`);
        return;
      }
      if (!compiled) return;

      const activeMarkets = this.getActiveMarketsList();
      // Para multi-volatilidade, avalia todas independentemente e escolhe no máximo 1
      const evaluations = [];
      for (let idx = 0; idx < activeMarkets.length; idx++) {
        const mkt = activeMarkets[idx];
        const snap = this.analyzeMarketSnapshot(mkt, this.growthRate);
        const cf = this.contractsForCache[mkt];
        if (cf && cf.supported === false) {
          evaluations.push({ idx, mkt, eligible: false, score: 0, reason: 'Indisponível para ACCU na Deriv.' });
          continue;
        }
        const ev = compiled.evaluateMarket(snap, {
          growthRate: this.growthRate,
          stake: this.stake,
          takeProfitPct: strat.takeProfitPct || this.autoTakeProfitPct,
          maxTicks: strat.maxTicks || this.autoMaxTicks,
          thresholds: strat.thresholds || {},
          openContracts: Object.values(this.openContracts)
        }) || { eligible: false, score: 0, reason: 'Sem retorno' };
        evaluations.push({ idx, mkt, snap, ...ev });
      }

      const eligibleList = evaluations.filter(e => e.eligible).sort((a, b) => (b.score || 0) - (a.score || 0));
      if (!eligibleList.length) {
        this.winningMarketSlot = null;
        if (Math.random() < 0.25) {
          const summary = evaluations.map(e => `${e.mkt}: ${e.reason}`).join(' | ');
          this.pushDialog('ESTABILIDADE', strat.name, activeMarkets.join('/'), `Aguardando condição favorável — ${summary}`);
        }
        return;
      }

      const winner = eligibleList[0];
      this.winningMarketSlot = winner.idx;
      if (winner.mkt !== this.primaryMarket && activeMarkets.length > 1) {
        // Foca gráfico principal na volatilidade vencedora quando multi-volatilidade dispara
        this.primaryMarket = winner.mkt;
      }

      const ignoredSummary = evaluations
        .filter(e => e.mkt !== winner.mkt)
        .map(e => `${e.mkt} (${e.eligible ? `score ${e.score}` : e.reason})`)
        .join('; ');

      const chosenRate = [0.01, 0.02, 0.03, 0.04, 0.05].includes(Number(winner.suggestedGrowthRate))
        ? Number(winner.suggestedGrowthRate)
        : this.growthRate;

      this.pushDialog(
        'ANALISE',
        strat.name,
        winner.mkt,
        `Oportunidade selecionada em ${winner.mkt}: ${winner.reason}${ignoredSummary ? ` | Ignoradas: ${ignoredSummary}` : ''}`
      );

      this.executeAccuOrder({
        market: winner.mkt,
        stake: this.stake,
        growthRate: chosenRate,
        takeProfit: this.takeProfit,
        sourceName: strat.name,
        strategyId: strat.id,
        isAuto: true
      });
    }

    // --------------------------------------------------------------------------
    // BACKTEST & SCANNER DEDICADO EXCLUSIVO ACCUMULATORS
    // --------------------------------------------------------------------------
    simulateStrategyOnTicks(strat, symbol, ticks, compiled = null) {
      const comp = compiled || compileAccuStrategy(strat);
      if (!comp || !Array.isArray(ticks) || ticks.length < 36) return null;

      const rate = Number(strat.growthRate || this.growthRate || 0.02);
      const stake = Math.max(0.35, Number(strat.stake || this.stake || 1.0));
      const pct = FALLBACK_TICK_PCT_BY_RATE[rate] || 0.00043;
      const maxTicks = Number(strat.maxTicks || 20);
      const tpPct = Number(strat.takeProfitPct || 18);

      let trades = 0;
      let wins = 0;
      let losses = 0;
      let totalTicksSurvived = 0;
      let equity = 0;
      let peak = 0;
      let maxDrawdown = 0;
      let rejections = 0;
      let i = 25;

      const origBuf = this.tickBuffers[symbol];
      try {
        while (i < ticks.length - 5) {
          const windowSlice = ticks.slice(Math.max(0, i - 30), i);
          this.tickBuffers[symbol] = windowSlice;
          const snap = this.analyzeMarketSnapshot(symbol, rate);

          const ev = comp.evaluateMarket(snap, {
            growthRate: rate,
            stake,
            takeProfitPct: tpPct,
            maxTicks,
            thresholds: strat.thresholds || {},
            openContracts: []
          });

          if (!ev || !ev.eligible) {
            rejections++;
            i++;
            continue;
          }

          trades++;
          let spot = ticks[i].price;
          const half = spot * pct;
          let highB = spot + half;
          let lowB = spot - half;
          let survived = 0;
          let breached = false;
          let j = i + 1;

          while (j < ticks.length && survived < maxTicks) {
            survived++;
            const nextSpot = ticks[j].price;
            if (nextSpot >= highB || nextSpot <= lowB) {
              breached = true;
              break;
            }
            const curBid = stake * Math.pow(1 + rate, survived);
            const curProfitPct = ((curBid - stake) / stake) * 100;
            if (curProfitPct >= tpPct) {
              break;
            }
            highB = nextSpot + nextSpot * pct;
            lowB = nextSpot - nextSpot * pct;
            j++;
          }

          totalTicksSurvived += survived;
          const pl = breached ? -stake : +(stake * Math.pow(1 + rate, survived) - stake).toFixed(2);
          if (pl >= 0) wins++;
          else losses++;
          equity = +(equity + pl).toFixed(2);
          if (equity > peak) peak = equity;
          const dd = +(peak - equity).toFixed(2);
          if (dd > maxDrawdown) maxDrawdown = dd;

          i = j + (strat.thresholds?.cooldownTicks || 3);
        }
      } finally {
        if (origBuf !== undefined) this.tickBuffers[symbol] = origBuf;
        else delete this.tickBuffers[symbol];
      }

      const winRate = trades ? +((wins / trades) * 100).toFixed(1) : 0;
      const avgTicks = trades ? +(totalTicksSurvived / trades).toFixed(1) : 0;
      const netProfit = +equity.toFixed(2);
      const score = trades > 0
        ? +(winRate * 0.48 + Math.max(-40, Math.min(60, netProfit * 5)) + Math.min(20, avgTicks) * 0.7 - maxDrawdown * 1.4).toFixed(1)
        : -999;

      return {
        strategyId: strat.id,
        strategyName: strat.name,
        market: symbol,
        ticksAnalyzed: ticks.length,
        growthRate: rate,
        stake,
        trades,
        wins,
        losses,
        winRate,
        avgTicks,
        netProfit,
        maxDrawdown,
        rejections,
        score,
        testedAt: new Date().toISOString()
      };
    }

    async runBacktestForStrategy(strategyId, symbol = this.primaryMarket) {
      const strat = this.library.find(s => s.id === strategyId);
      if (!strat) return null;
      let compiled = null;
      try {
        compiled = compileAccuStrategy(strat);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`Erro de sintaxe na estratégia: ${err.message}`);
        return null;
      }

      this.kaizenCollapsed.backtest = false;
      const btBodyEl = document.getElementById('accuBacktestBody') || document.getElementById('accuBacktestOutput');
      if (btBodyEl) {
        btBodyEl.innerHTML = `<div class="notice">⏳ A obter histórico real de ticks de <b>${esc(symbol)}</b> para backtest ACCU...</div>`;
      }

      try {
        const ticks = await this.fetchHistoryForBacktest(symbol, 350);
        if (!ticks || ticks.length < 40) {
          throw new Error(`Histórico insuficiente (${ticks?.length || 0} ticks). Aguarde mais ticks em tempo real.`);
        }

        const report = this.simulateStrategyOnTicks(strat, symbol, ticks, compiled);
        if (!report) throw new Error('Falha ao simular histórico.');

        strat.lastBacktest = report;
        this.lastBacktestReport = report;
        this.persistWorkspace();
        this.renderKaizenStudio();
        this.pushDialog(
          'ANALISE',
          strat.name,
          symbol,
          `Backtest concluído (${ticks.length} ticks): ${report.trades} entradas (${report.wins}W/${report.losses}L · ${report.winRate}%), ${report.rejections} recusas, média ${report.avgTicks} ticks, P/L ${fmtSignedUsd(report.netProfit)}.`
        );
        return report;
      } catch (err) {
        const errBodyEl = document.getElementById('accuBacktestBody') || document.getElementById('accuBacktestOutput');
        if (errBodyEl) {
          errBodyEl.innerHTML = `<div class="notice warn">⚠️ ${esc(err.message)}</div>`;
        }
        return null;
      }
    }

    setScannerWindowMode(mode) {
      this.scannerState.windowMode = ['60', '180', '350', 'all'].includes(String(mode)) ? String(mode) : 'all';
    }

    stopAccuScanner() {
      if (this.scannerState.running) {
        this.scannerState.abortRequested = true;
        this.scannerState.statusText = 'A interromper Scanner ACCU...';
        this.renderKaizenScannerBlock();
      }
    }

    clearAccuScanner() {
      if (this.scannerState.running) return;
      this.scannerState.results = [];
      this.scannerState.progressDone = 0;
      this.scannerState.progressTotal = 0;
      this.scannerState.testedAt = null;
      this.scannerState.statusText = 'Pronto para analisar estratégias ACCU em múltiplas volatilidades.';
      this.renderKaizenScannerBlock();
    }

    useScannerResult(idx) {
      const row = this.scannerState.results[idx];
      if (!row) return;
      const strat = this.library.find(s => s.id === row.strategyId);
      if (!strat) return;
      this.activeStrategyId = strat.id;
      this.operationMode = 'auto';
      this.primaryMarket = row.market;
      this.selectedMarkets[0] = row.market;
      if (row.growthRate) this.growthRate = row.growthRate;
      if (Number(strat.volatilityCount || 1) > 1) {
        this.volExpanded = true;
      }
      this.activeSubTab = 'terminal';
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      this.pushDialog('ANALISE', strat.name, row.market, `Scanner ACCU aplicado: ${strat.name} em ${row.market} (${row.windowLabel} · WR ${row.winRate}% · P/L ${fmtSignedUsd(row.netProfit)}). Aguardando START manual.`);
      if (typeof window.toast === 'function') window.toast(`⚡ ${strat.name} carregada em ${row.market}. Clique em START quando quiser iniciar.`);
    }

    async startAccuScanner() {
      if (this.scannerState.running) return;
      // Garante isolamento absoluto: lê APENAS estratégias ACCU de this.library (nunca window.state.strategies de Dígitos!)
      const accuStrategies = (this.library || []).filter(s => s && s.marketType === 'accumulators' && String(s.contractType || 'ACCU').toUpperCase() === 'ACCU');
      if (!accuStrategies.length) {
        if (typeof window.toast === 'function') window.toast('Nenhuma estratégia ACCU na biblioteca para analisar.');
        return;
      }

      const markets = ACCU_VOLATILITIES.map(v => v.id);
      const windows = this.scannerState.windowMode === 'all'
        ? [
          { key: '60', label: '60t (~1m)', count: 60 },
          { key: '180', label: '180t (~3m)', count: 180 },
          { key: '350', label: '350t (~6m)', count: 350 }
        ]
        : [
          {
            key: this.scannerState.windowMode,
            label: this.scannerState.windowMode === '60' ? '60t (~1m)' : (this.scannerState.windowMode === '180' ? '180t (~3m)' : '350t (~6m)'),
            count: Number(this.scannerState.windowMode) || 180
          }
        ];

      this.scannerState.running = true;
      this.scannerState.abortRequested = false;
      this.scannerState.results = [];
      this.scannerState.progressDone = 0;
      this.scannerState.progressTotal = markets.length;
      this.scannerState.statusText = 'A recolher histórico de ticks das volatilidades ACCU...';
      this.kaizenCollapsed.scanner = false;
      this.renderKaizenScannerBlock();

      const compiledPairs = [];
      accuStrategies.forEach(s => {
        try {
          const c = compileAccuStrategy(s);
          if (c) compiledPairs.push({ strat: s, compiled: c });
        } catch (_) {}
      });

      const collected = [];
      try {
        // Processa mercados em pequenos lotes para responder rápido sem saturar o WebSocket
        const batchSize = 2;
        for (let b = 0; b < markets.length; b += batchSize) {
          if (this.scannerState.abortRequested) break;
          const chunk = markets.slice(b, b + batchSize);
          await Promise.all(chunk.map(async (sym) => {
            if (this.scannerState.abortRequested) return;
            let fullTicks = null;
            try {
              fullTicks = await this.fetchHistoryForBacktest(sym, 350);
            } catch (_) {
              const local = this.tickBuffers[sym];
              if (Array.isArray(local) && local.length >= 40) fullTicks = local.slice(-350);
            }

            if (Array.isArray(fullTicks) && fullTicks.length >= 40) {
              // Calcula estabilidade atual do mercado sobre últimos ticks
              const orig = this.tickBuffers[sym];
              this.tickBuffers[sym] = fullTicks.slice(-35);
              const snapNow = this.analyzeMarketSnapshot(sym, this.growthRate);
              if (orig !== undefined) this.tickBuffers[sym] = orig;
              else delete this.tickBuffers[sym];

              for (const w of windows) {
                const slice = fullTicks.slice(-Math.min(w.count, fullTicks.length));
                if (slice.length < 36) continue;
                for (const pair of compiledPairs) {
                  const rep = this.simulateStrategyOnTicks(pair.strat, sym, slice, pair.compiled);
                  if (rep && rep.trades > 0) {
                    collected.push({
                      ...rep,
                      windowKey: w.key,
                      windowLabel: w.label,
                      stabilityNow: snapNow.stabilityScore
                    });
                  }
                }
              }
            }
            this.scannerState.progressDone++;
          }));

          this.scannerState.results = collected
            .slice()
            .sort((a, b) => (b.score - a.score) || (b.netProfit - a.netProfit) || (b.winRate - a.winRate))
            .slice(0, 40);
          this.scannerState.statusText = `Analisadas ${this.scannerState.progressDone}/${markets.length} volatilidades (${this.scannerState.results.length} combinações ACCU)...`;
          this.renderKaizenScannerBlock();
        }

        this.scannerState.testedAt = new Date().toLocaleTimeString();
        if (this.scannerState.abortRequested) {
          this.scannerState.statusText = `Scanner ACCU interrompido (${this.scannerState.results.length} resultados).`;
        } else if (!this.scannerState.results.length) {
          this.scannerState.statusText = 'Concluído: nenhuma estratégia ACCU gerou entradas suficientes na janela atual.';
        } else {
          const top = this.scannerState.results[0];
          this.scannerState.statusText = `Concluído (${this.scannerState.testedAt}) — Melhor ACCU: ${top.strategyName} em ${top.market} (${top.winRate}% WR · ${fmtSignedUsd(top.netProfit)}).`;
        }
      } catch (err) {
        this.scannerState.statusText = `Erro no Scanner ACCU: ${err?.message || 'falha de ligação'}`;
      } finally {
        this.scannerState.running = false;
        this.scannerState.abortRequested = false;
        this.renderKaizenScannerBlock();
      }
    }

    // --------------------------------------------------------------------------
    // GERAÇÃO VIA IA (/api/ai/accumulators-strategy) & GESTÃO DA BIBLIOTECA
    // --------------------------------------------------------------------------
    async generateStrategyWithAi() {
      if (this.aiGenerating) return;
      const promptEl = document.getElementById('accuAiPromptInput');
      const volSel = document.getElementById('accuAiVolCount');
      const rateSel = document.getElementById('accuAiGrowthRate');
      const stakeEl = document.getElementById('accuAiBaseStake');
      const feedbackEl = document.getElementById('accuAiFeedback');
      const genBtn = document.querySelector('#accuPane-kaizen button[onclick*="generateStrategyWithAi"]');

      const q = window.AuthSystem?.quota;
      if (q && !q.unlimited && (q.canGenerate === false || (typeof q.remaining === 'number' && q.remaining <= 0))) {
        if (feedbackEl) {
          feedbackEl.innerHTML = `<div class="notice warn">🔒 Limite de ${q.limit ?? 2} estratégias IA atingido (${q.used ?? 2}/${q.limit ?? 2}). <button type="button" class="btn small primary" style="margin-left:6px" onclick="AuthSystem.openUnlimitedRequestFromAi()">✨ Solicitar Aumento</button></div>`;
        }
        return;
      }

      const prompt = String(promptEl?.value || '').trim();
      if (!prompt) {
        if (feedbackEl) feedbackEl.innerHTML = `<div class="notice warn">Descreva como pretende que a estratégia de Acumuladores analise o mercado.</div>`;
        return;
      }

      this.aiGenerating = true;
      if (genBtn) genBtn.disabled = true;
      if (feedbackEl) feedbackEl.innerHTML = `<div class="notice">🤖 Kaizén ACCU está a gerar a estratégia dedicada para Accumulators...</div>`;

      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 55000) : null;

      try {
        const headers = { 'Content-Type': 'application/json' };
        if (window.AuthSystem?.getSessionHeaders) {
          Object.assign(headers, window.AuthSystem.getSessionHeaders());
        }
        const resp = await fetch('/api/ai/accumulators-strategy', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({
            requestId: `accu-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            prompt,
            volatilityCount: Number(volSel?.value || 1),
            growthRate: Number(rateSel?.value || this.growthRate),
            baseStake: Number(stakeEl?.value || this.stake),
            markets: this.getActiveMarketsList()
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          if (resp.status === 403 && data.code === 'AI_QUOTA_EXCEEDED' && data.quota && window.AuthSystem?.setQuota) {
            window.AuthSystem.setQuota(data.quota);
          }
          const msg = data.code === 'AI_NOT_CONFIGURED'
            ? 'Kaizén IA aguarda configuração da chave GEMINI_API_KEY no servidor.'
            : (data.error || `Erro HTTP ${resp.status} ao gerar estratégia ACCU.`);
          throw new Error(msg);
        }

        if (data.quota && window.AuthSystem?.setQuota) {
          window.AuthSystem.setQuota(data.quota);
        }

        this.lastAiGenerated = data;
        this.renderKaizenAiPreview();
        if (feedbackEl) {
          feedbackEl.innerHTML = `<div class="notice ok">✨ Estratégia <b>${esc(data.strategy_name)}</b> gerada (${esc(data.ai_model || 'Gemini')}). Reveja e guarde na biblioteca ACCU.</div>`;
        }
      } catch (err) {
        const msg = err?.name === 'AbortError'
          ? 'Tempo limite esgotado (55s) ao gerar estratégia ACCU.'
          : (err?.message || 'Erro ao gerar estratégia ACCU.');
        if (feedbackEl) feedbackEl.innerHTML = `<div class="notice warn">❌ ${esc(msg)}</div>`;
      } finally {
        if (timer) clearTimeout(timer);
        this.aiGenerating = false;
        if (genBtn) genBtn.disabled = false;
        if (window.AuthSystem?.updateAiQuotaUI) window.AuthSystem.updateAiQuotaUI();
      }
    }

    saveGeneratedAiStrategy() {
      const g = this.lastAiGenerated;
      if (!g) return;
      const nowIso = new Date().toISOString();
      const newStrat = {
        id: `accu-ai-${Date.now()}`,
        name: g.strategy_name || 'KAIZÉN ACCU IA',
        description: g.description || g.analysis || '',
        marketType: 'accumulators',
        contractType: 'ACCU',
        volatilityCount: Number(g.volatilityCount || 1),
        supportedMarkets: Array.isArray(g.supportedMarkets) && g.supportedMarkets.length ? g.supportedMarkets : ['R_10'],
        growthRate: Number(g.growthRate || 0.02),
        stake: Math.max(0.35, Number(g.stake || 1.0)),
        takeProfitPct: Number(g.takeProfitPct || 20),
        maxTicks: Number(g.maxTicks || 25),
        thresholds: g.thresholds || { minStabilityScore: 65, maxSpikeRatio: 2.4, maxBreachRiskPct: 28, cooldownTicks: 3 },
        builtIn: false,
        aiGenerated: true,
        aiModel: g.ai_model || null,
        version: g.version || 'v1',
        versions: [{ version: g.version || 'v1', savedAt: nowIso, note: 'Criada com KAIZÉN IA (ACCU)' }],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: g.js_code || getBuiltInAccuStrategies()[0].js_code
      };

      try {
        compileAccuStrategy(newStrat);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`⚠️ Código IA ajustado para fallback seguro: ${err.message}`);
        newStrat.js_code = getBuiltInAccuStrategies()[0].js_code;
      }

      this.library.unshift(newStrat);
      this.activeStrategyId = newStrat.id;
      this.lastAiGenerated = null;
      this.persistWorkspace();
      this.renderKaizenStudio();
      this.renderAutoPanel();
      if (typeof window.toast === 'function') window.toast(`💾 "${newStrat.name}" guardada na biblioteca ACCU.`);
    }

    saveEditedStrategyFromForm() {
      const name = String(document.getElementById('accuEditName')?.value || '').trim();
      const desc = String(document.getElementById('accuEditDesc')?.value || '').trim();
      const volCount = Math.min(6, Math.max(1, parseInt(document.getElementById('accuEditVolCount')?.value || '1', 10) || 1));
      const growthRate = Number(document.getElementById('accuEditGrowthRate')?.value || 0.02);
      const stake = Math.max(0.35, Number(document.getElementById('accuEditStake')?.value || 1.0));
      const takeProfitPct = Math.max(2, Number(document.getElementById('accuEditTpPct')?.value || 18));
      const maxTicks = Math.max(3, Math.round(Number(document.getElementById('accuEditMaxTicks')?.value || 20)));
      const jsCode = String(document.getElementById('accuEditCode')?.value || '').trim();

      if (!name || !jsCode) {
        if (typeof window.toast === 'function') window.toast('Informe nome e código JavaScript ACCU.');
        return;
      }

      try {
        compileAccuStrategy({ js_code: jsCode });
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`Erro de validação ACCU: ${err.message}`);
        return;
      }

      const nowIso = new Date().toISOString();
      const existing = this.editingStrategyId ? this.library.find(s => s.id === this.editingStrategyId) : null;
      if (existing) {
        const nextVerNum = (existing.versions?.length || 1) + 1;
        const nextVer = `v${nextVerNum}.0`;
        existing.name = name;
        existing.description = desc;
        existing.volatilityCount = volCount;
        existing.growthRate = growthRate;
        existing.stake = stake;
        existing.takeProfitPct = takeProfitPct;
        existing.maxTicks = maxTicks;
        existing.js_code = jsCode;
        existing.version = nextVer;
        existing.updatedAt = nowIso;
        existing.versions = Array.isArray(existing.versions) ? existing.versions : [];
        existing.versions.unshift({ version: nextVer, savedAt: nowIso, note: 'Edição manual guardada', snapshotCode: jsCode });
        existing.versions = existing.versions.slice(0, 15);
        this.editingStrategyId = null;
        if (typeof window.toast === 'function') window.toast(`✓ Estratégia atualizada (${nextVer}).`);
      } else {
        const created = {
          id: `accu-man-${Date.now()}`,
          name,
          description: desc || 'Estratégia manual dedicada para Accumulators.',
          marketType: 'accumulators',
          contractType: 'ACCU',
          volatilityCount: volCount,
          supportedMarkets: ACCU_VOLATILITIES.slice(0, volCount).map(v => v.id),
          growthRate,
          stake,
          takeProfitPct,
          maxTicks,
          thresholds: { minStabilityScore: 64, maxSpikeRatio: 2.35, maxBreachRiskPct: 26, cooldownTicks: 3 },
          builtIn: false,
          aiGenerated: false,
          version: 'v1.0',
          versions: [{ version: 'v1.0', savedAt: nowIso, note: 'Criação manual ACCU' }],
          createdAt: nowIso,
          updatedAt: nowIso,
          lastBacktest: null,
          usageHistory: [],
          js_code: jsCode
        };
        this.library.unshift(created);
        this.activeStrategyId = created.id;
        if (typeof window.toast === 'function') window.toast(`✓ Estratégia "${name}" criada na biblioteca ACCU.`);
      }

      this.persistWorkspace();
      this.renderAll();
    }

    startEditStrategy(id) {
      const s = this.library.find(x => x.id === id);
      if (!s) return;
      this.editingStrategyId = s.id;
      this.kaizenCollapsed.editor = false;
      this.activeSubTab = 'kaizen';
      this.renderAll();
      setTimeout(() => {
        const box = document.getElementById('accuManualEditorBox');
        if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }

    exportStrategyJson(id) {
      const s = this.library.find(x => x.id === id);
      if (!s) return;
      const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${s.name.replace(/[^a-z0-9_-]+/gi, '_').toLowerCase()}_accu.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }

    importStrategyFromJsonText(rawText) {
      try {
        const parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== 'object') throw new Error('JSON inválido.');
        const cType = String(parsed.contract?.type || parsed.contractType || '').toUpperCase();
        if (cType && cType !== 'ACCU') {
          throw new Error('Este JSON pertence ao mercado de Dígitos/Opções, não a ACCUMULATORS.');
        }
        const mType = String(parsed.marketType || '').toLowerCase();
        if (mType && !['accumulators', 'accu'].includes(mType)) {
          throw new Error('Estratégia pertence a outro mercado, não a ACCUMULATORS.');
        }
        compileAccuStrategy({ js_code: parsed.js_code || getBuiltInAccuStrategies()[0].js_code });
        const nowIso = new Date().toISOString();
        const imp = {
          ...parsed,
          id: `accu-imp-${Date.now()}`,
          marketType: 'accumulators',
          contractType: 'ACCU',
          builtIn: false,
          volatilityCount: Math.min(6, Math.max(1, Number(parsed.volatilityCount || 1))),
          growthRate: [0.01, 0.02, 0.03, 0.04, 0.05].includes(Number(parsed.growthRate)) ? Number(parsed.growthRate) : 0.02,
          stake: Math.max(0.35, Number(parsed.stake || 1)),
          js_code: parsed.js_code || getBuiltInAccuStrategies()[0].js_code,
          importedAt: nowIso,
          updatedAt: nowIso
        };
        this.library.unshift(imp);
        this.activeStrategyId = imp.id;
        this.persistWorkspace();
        this.renderAll();
        if (typeof window.toast === 'function') window.toast(`📥 Estratégia ACCU "${imp.name}" importada!`);
        return true;
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`⚠️ Erro ao importar: ${err.message}`);
        return false;
      }
    }

    deleteStrategy(id) {
      const idx = this.library.findIndex(s => s.id === id);
      if (idx < 0) return;
      const [removed] = this.library.splice(idx, 1);
      this.trash.unshift({ ...removed, deletedAt: new Date().toISOString() });
      this.trash = this.trash.slice(0, 30);
      if (this.activeStrategyId === id) {
        this.activeStrategyId = this.library[0]?.id || null;
      }
      this.ensureBuiltInLibrary();
      this.persistWorkspace();
      this.renderAll();
      if (typeof window.toast === 'function') window.toast(`🗑 "${removed.name}" movida para lixeira ACCU.`);
    }

    restoreStrategy(id) {
      const idx = this.trash.findIndex(s => s.id === id);
      if (idx < 0) return;
      const [restored] = this.trash.splice(idx, 1);
      delete restored.deletedAt;
      this.library.unshift(restored);
      this.persistWorkspace();
      this.renderAll();
    }

    useStrategyInTerminal(id) {
      const s = this.library.find(x => x.id === id);
      if (!s) return;
      this.activeStrategyId = s.id;
      this.operationMode = 'auto';
      this.growthRate = s.growthRate || this.growthRate;
      this.stake = Math.max(0.35, Number(s.stake || this.stake));
      if (Array.isArray(s.supportedMarkets) && s.supportedMarkets.length) {
        this.primaryMarket = s.supportedMarkets[0];
        const defaults = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V'];
        const merged = s.supportedMarkets.slice(0, 6);
        defaults.forEach(d => {
          if (merged.length < 6 && !merged.includes(d)) merged.push(d);
        });
        this.selectedMarkets = merged.slice(0, 6);
      }
      if (Number(s.volatilityCount || 1) > 1) {
        this.volExpanded = true;
      }
      this.activeSubTab = 'terminal';
      // NUNCA inicia operação automaticamente ao escolher estratégia!
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      this.pushDialog('ANALISE', s.name, this.getActiveMarketsList().join(', '), `Estratégia carregada no terminal (${s.volatilityCount} volatilidade(s)). Clique em START quando desejar autorizar o início.`);
    }

    // --------------------------------------------------------------------------
    // DIÁLOGO PERMANENTE & HISTÓRICO
    // --------------------------------------------------------------------------
    pushDialog(tag, strategyName, market, message) {
      const item = {
        time: new Date().toLocaleTimeString(),
        tag: String(tag || 'INFO').toUpperCase(),
        strategy: String(strategyName || 'ACCU'),
        market: String(market || this.primaryMarket),
        message: String(message || '')
      };
      this.dialogMessages.unshift(item);
      if (this.dialogMessages.length > 80) this.dialogMessages.pop();
      this.renderDialogBox();
    }

    resetSessionHistory() {
      this.history = [];
      this.chartMarkers = [];
      this.recomputeStatsFromHistory();
      if (this.getAccountMode() === 'simulado') {
        this.virtualSessionBalance = Number(window.state?.virtualInitial ?? 100);
      }
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      if (typeof window.toast === 'function') window.toast('↺ Sessão Accumulators limpa.');
    }

    // --------------------------------------------------------------------------
    // GRÁFICO DERIV ACCUMULATORS (CANVAS PROFISSIONAL)
    // --------------------------------------------------------------------------
    bindGlobalResize() {
      window.addEventListener('resize', () => {
        const scr = document.getElementById('screen-accumulators');
        if (scr && scr.classList.contains('active')) {
          this.scheduleChartDraw();
        }
      });
    }

    scheduleChartDraw() {
      if (this._chartRaf) return;
      this._chartRaf = requestAnimationFrame(() => {
        this._chartRaf = null;
        this.drawChart();
        this.drawMiniCharts();
      });
    }

    computeProximityMetrics(symbol = this.primaryMarket) {
      const buf = this.tickBuffers[symbol] || [];
      const activeOpen = Object.values(this.openContracts).find(c => c.market === symbol);
      const preview = (this.livePreviewProposal && this.livePreviewProposal.market === symbol) ? this.livePreviewProposal : null;
      const curSpot = buf[buf.length - 1]?.price ?? activeOpen?.currentSpot ?? preview?.spot ?? 0;

      if (!curSpot) {
        return { valid: false, curSpot: 0, lowB: 0, highB: 0, upPct: 50, downPct: 50, pushDir: 'neutral', dangerZone: false, isOpenContract: false };
      }

      let lowB = 0;
      let highB = 0;
      let isOpenContract = false;

      if (activeOpen && activeOpen.highBarrier != null && activeOpen.lowBarrier != null) {
        highB = Number(activeOpen.highBarrier);
        lowB = Number(activeOpen.lowBarrier);
        isOpenContract = true;
      } else {
        const pct = (preview?.tickSizePct && preview.tickSizePct > 0)
          ? (preview.tickSizePct / 100)
          : (FALLBACK_TICK_PCT_BY_RATE[this.growthRate] || 0.00043);
        const half = (preview && preview.highBarrier != null && preview.lowBarrier != null && preview.isRealQuote)
          ? Math.abs(preview.highBarrier - preview.lowBarrier) / 2
          : (curSpot * pct);
        const tail = buf.slice(-5).map(t => t.price);
        const rawMid = tail.length ? (tail.reduce((a, b) => a + b, 0) / tail.length) : curSpot;
        const anchorMid = clamp(rawMid, curSpot - half * 0.85, curSpot + half * 0.85);
        highB = anchorMid + half;
        lowB = anchorMid - half;
      }

      const span = Math.max(1e-9, highB - lowB);
      const rawPos = clamp((curSpot - lowB) / span, 0, 1);

      // Soma micro-impulso dos últimos ticks para a alavanca reagir em tempo real à direção empurrada
      let momNorm = 0;
      if (buf.length >= 3) {
        const last3 = buf.slice(-3);
        const delta3 = last3[last3.length - 1].price - last3[0].price;
        momNorm = clamp(delta3 / (span * 0.45), -0.45, 0.45);
      }

      const combined = clamp(rawPos * 0.72 + (0.5 + momNorm * 0.5) * 0.28, 0.03, 0.97);
      const upPct = Math.round(combined * 100);
      const downPct = 100 - upPct;

      return {
        valid: buf.length >= 2 || isOpenContract,
        curSpot,
        lowB,
        highB,
        upPct,
        downPct,
        pushDir: upPct >= 54 ? 'up' : (downPct >= 54 ? 'down' : 'neutral'),
        dangerZone: upPct >= 78 || downPct >= 78,
        isOpenContract
      };
    }

    buildLeverInnerHtml(symbol, compact = false) {
      const m = this.computeProximityMetrics(symbol);
      const upCls = m.pushDir === 'up' ? (m.dangerZone ? 'is-hot-up' : 'is-up') : '';
      const dnCls = m.pushDir === 'down' ? (m.dangerZone ? 'is-hot-dn' : 'is-dn') : '';
      const knobCls = m.dangerZone ? 'is-danger' : (m.pushDir === 'up' ? 'is-up' : (m.pushDir === 'down' ? 'is-dn' : ''));

      const fillLeftStyle = m.downPct > 50
        ? `left:${100 - m.downPct}%;width:${m.downPct - 50}%`
        : `left:50%;width:0%`;
      const fillRightStyle = m.upPct > 50
        ? `left:50%;width:${m.upPct - 50}%`
        : `left:50%;width:0%`;

      const loText = m.valid ? this.formatSpotPrice(m.lowB, symbol) : '—';
      const hiText = m.valid ? this.formatSpotPrice(m.highB, symbol) : '—';

      if (compact) {
        return `
          <div class="accu-mini-lever-row">
            <span class="accu-lever-pct dn ${dnCls}">▼ ${m.downPct}%</span>
            <div class="accu-lever-track is-mini">
              <div class="accu-lever-center-tick"></div>
              <div class="accu-lever-fill-left" style="${fillLeftStyle}"></div>
              <div class="accu-lever-fill-right" style="${fillRightStyle}"></div>
              <div class="accu-lever-knob ${knobCls}" style="left:calc(${m.upPct}% - 7px)"></div>
            </div>
            <span class="accu-lever-pct up ${upCls}">${m.upPct}% ▲</span>
          </div>
          <div class="accu-mini-barriers"><span>L ${loText}</span><span>H ${hiText}</span></div>
        `;
      }

      const pushBadge = m.pushDir === 'up'
        ? `<span class="accu-lever-status up">▲ Subida ${m.upPct}%</span>`
        : (m.pushDir === 'down'
          ? `<span class="accu-lever-status dn">▼ Descida ${m.downPct}%</span>`
          : `<span class="accu-lever-status">⚖ Centro 50%</span>`);

      return `
        <div class="accu-lever-head">
          <div class="accu-lever-pole">
            <span class="accu-pole-tag dn">BARREIRA INF.</span>
            <b class="accu-pole-val">${loText}</b>
          </div>
          <div class="accu-lever-mid-info">
            <span class="accu-lever-title">ALAVANCA DE APROXIMAÇÃO</span>
            ${pushBadge}
          </div>
          <div class="accu-lever-pole right">
            <span class="accu-pole-tag up">BARREIRA SUP.</span>
            <b class="accu-pole-val">${hiText}</b>
          </div>
        </div>
        <div class="accu-lever-bar-row">
          <span class="accu-lever-pct dn ${dnCls}">▼ Descida <b>${m.downPct}%</b></span>
          <div class="accu-lever-track">
            <div class="accu-lever-center-tick"></div>
            <div class="accu-lever-fill-left" style="${fillLeftStyle}"></div>
            <div class="accu-lever-fill-right" style="${fillRightStyle}"></div>
            <div class="accu-lever-knob ${knobCls}" style="left:calc(${m.upPct}% - 10px)"></div>
          </div>
          <span class="accu-lever-pct up ${upCls}"><b>${m.upPct}%</b> Subida ▲</span>
        </div>
      `;
    }

    buildCandles(ticks, groupSize) {
      if (!ticks.length) return [];
      const candles = [];
      for (let i = 0; i < ticks.length; i += groupSize) {
        const slice = ticks.slice(i, i + groupSize);
        if (!slice.length) continue;
        const open = slice[0].price;
        const close = slice[slice.length - 1].price;
        let high = -Infinity;
        let low = Infinity;
        slice.forEach(t => {
          if (t.price > high) high = t.price;
          if (t.price < low) low = t.price;
        });
        candles.push({
          open,
          high,
          low,
          close,
          epochStart: slice[0].epoch,
          epochEnd: slice[slice.length - 1].epoch,
          ticks: slice
        });
      }
      return candles;
    }

    buildHeikinAshi(candles) {
      if (!candles.length) return [];
      const ha = [];
      for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const haClose = (c.open + c.high + c.low + c.close) / 4;
        const haOpen = i === 0 ? (c.open + c.close) / 2 : (ha[i - 1].open + ha[i - 1].close) / 2;
        const haHigh = Math.max(c.high, haOpen, haClose);
        const haLow = Math.min(c.low, haOpen, haClose);
        ha.push({
          open: haOpen,
          high: haHigh,
          low: haLow,
          close: haClose,
          rawClose: c.close,
          epochStart: c.epochStart,
          epochEnd: c.epochEnd,
          ticks: c.ticks
        });
      }
      return ha;
    }

    computeBarrierStreaks(ticks, growthRate = this.growthRate) {
      if (!Array.isArray(ticks) || ticks.length < 4) {
        return { completed: [], current: 0 };
      }
      const preview = (this.livePreviewProposal && this.livePreviewProposal.market === this.primaryMarket)
        ? this.livePreviewProposal
        : null;
      const pct = (preview?.tickSizePct && preview.tickSizePct > 0)
        ? (preview.tickSizePct / 100)
        : (FALLBACK_TICK_PCT_BY_RATE[growthRate] || 0.00043);
      const completed = [];
      let streak = 0;
      for (let i = 1; i < ticks.length; i++) {
        const prev = ticks[i - 1].price;
        const cur = ticks[i].price;
        const half = prev * pct;
        if (Math.abs(cur - prev) >= half) {
          completed.push(streak);
          streak = 0;
        } else {
          streak++;
        }
      }
      return {
        completed: completed.slice(-10),
        current: streak
      };
    }

    formatSpotPrice(price, symbol = this.primaryMarket) {
      const p = Number(price);
      if (!Number.isFinite(p)) return '—';
      if (/1HZ100V|R_100|R_75/.test(symbol) && p >= 100) return p.toFixed(2);
      if (p >= 500) return p.toFixed(2);
      if (p >= 50) return p.toFixed(3);
      return p.toFixed(4);
    }

    formatBarrierDelta(delta) {
      const d = Math.abs(Number(delta || 0));
      if (d >= 10) return d.toFixed(2);
      if (d >= 0.1) return d.toFixed(3);
      return d.toFixed(4);
    }

    drawRoundedRect(ctx, x, y, w, h, r) {
      const rad = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.lineTo(x + w - rad, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
      ctx.lineTo(x + w, y + h - rad);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
      ctx.lineTo(x + rad, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
      ctx.lineTo(x, y + rad);
      ctx.quadraticCurveTo(x, y, x + rad, y);
      ctx.closePath();
    }

    drawChart() {
      const canvas = document.getElementById('accuMainChartCanvas');
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width || canvas.parentElement?.clientWidth || 720));
      const height = Math.max(260, Math.floor(rect.height || (this.chartExpanded ? 520 : 410)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);

      // Fundo escuro estilo Deriv Trader (preto grafite limpo e legível)
      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#0e1116');
      bgGrad.addColorStop(1, '#090b0f');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      const ticks = this.tickBuffers[this.primaryMarket] || [];
      if (ticks.length < 3) {
        ctx.fillStyle = '#8b99a8';
        ctx.font = '600 13px Plus Jakarta Sans, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`A carregar ticks de ${this.primaryMarket}...`, width / 2, height / 2);
        ctx.restore();
        return;
      }

      const padLeft = 12;
      const padRight = 76;
      const padTop = 20;
      const padBottom = 26;
      const totalPlotW = Math.max(100, width - padLeft - padRight);
      const plotH = Math.max(90, height - padTop - padBottom);

      const mode = this.chartMode; // 'deriv' | 'candle' | 'heikin'
      const isCandleStyle = (mode === 'candle' || mode === 'heikin');
      let series;
      if (mode === 'candle') {
        series = this.buildCandles(ticks, this.candleTicks);
      } else if (mode === 'heikin') {
        series = this.buildHeikinAshi(this.buildCandles(ticks, this.candleTicks));
      } else {
        series = ticks.map(t => ({
          close: t.price,
          high: t.price,
          low: t.price,
          open: t.price,
          epochStart: t.epoch,
          epochEnd: t.epoch
        }));
      }
      if (!series.length) {
        ctx.restore();
        return;
      }

      const baseVisible = isCandleStyle ? 38 : 60;
      const visibleCount = clamp(Math.round(baseVisible / this.chartZoom), 12, series.length);
      const maxPan = Math.max(0, series.length - visibleCount);
      this.chartPanOffset = clamp(this.chartPanOffset, 0, maxPan);

      const endIdx = series.length - this.chartPanOffset;
      const startIdx = Math.max(0, endIdx - visibleCount);
      const view = series.slice(startIdx, endIdx);

      // Área reservada à direita ao vivo para o corredor de barreiras Deriv (~26% da largura útil)
      const hasRightCorridor = this.chartPanOffset === 0;
      const dataPlotW = hasRightCorridor ? Math.round(totalPlotW * 0.72) : totalPlotW;

      // Indicadores sobre a série completa
      const closes = series.map(s => s.close);
      const ema9All = this.indicators.ema9 ? computeEMA(closes, 9) : null;
      const ema21All = this.indicators.ema21 ? computeEMA(closes, 21) : null;
      const envAll = this.indicators.volBand ? computeVolEnvelope(closes, 14) : null;

      // Barreiras ACCU: contrato aberto usa as barreiras reais do contrato; sem contrato aberto, centra no spot atual com a amplitude real da cotação Deriv
      const curSpot = ticks[ticks.length - 1].price;
      const activeOpen = Object.values(this.openContracts).find(c => c.market === this.primaryMarket);
      const preview = (this.livePreviewProposal && this.livePreviewProposal.market === this.primaryMarket)
        ? this.livePreviewProposal
        : null;

      let highBarrier = null;
      let lowBarrier = null;
      let isRealBarrier = false;

      if (activeOpen && activeOpen.highBarrier != null && activeOpen.lowBarrier != null) {
        highBarrier = Number(activeOpen.highBarrier);
        lowBarrier = Number(activeOpen.lowBarrier);
        isRealBarrier = (activeOpen.mode === 'real');
      } else {
        const pct = (preview?.tickSizePct && preview.tickSizePct > 0)
          ? (preview.tickSizePct / 100)
          : (FALLBACK_TICK_PCT_BY_RATE[this.growthRate] || 0.00043);
        const half = (preview && preview.highBarrier != null && preview.lowBarrier != null && preview.isRealQuote)
          ? Math.abs(preview.highBarrier - preview.lowBarrier) / 2
          : (curSpot * pct);
        highBarrier = curSpot + half;
        lowBarrier = curSpot - half;
        isRealBarrier = Boolean(preview?.isRealQuote);
      }

      let minP = Infinity;
      let maxP = -Infinity;
      view.forEach((b, i) => {
        if (b.low < minP) minP = b.low;
        if (b.high > maxP) maxP = b.high;
        const gi = startIdx + i;
        if (envAll) {
          if (envAll.lower[gi] !== null) minP = Math.min(minP, envAll.lower[gi]);
          if (envAll.upper[gi] !== null) maxP = Math.max(maxP, envAll.upper[gi]);
        }
      });

      if (hasRightCorridor) {
        if (highBarrier !== null) maxP = Math.max(maxP, highBarrier);
        if (lowBarrier !== null) minP = Math.min(minP, lowBarrier);
        if (activeOpen?.entrySpot) {
          minP = Math.min(minP, activeOpen.entrySpot);
          maxP = Math.max(maxP, activeOpen.entrySpot);
        }
      }

      const rawRange = Math.max(1e-6, maxP - minP);
      minP -= rawRange * 0.16;
      maxP += rawRange * 0.16;
      const yForPrice = p => padTop + ((maxP - p) / (maxP - minP)) * plotH;
      const stepX = dataPlotW / Math.max(1, view.length);
      const xForIndex = i => isCandleStyle
        ? (padLeft + (i + 0.5) * stepX)
        : (padLeft + (view.length === 1 ? dataPlotW : (i / (view.length - 1)) * dataPlotW));
      const xSpot = xForIndex(view.length - 1);

      // Grade sutil horizontal + eixo Y à direita
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
      ctx.lineWidth = 1;
      ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'left';
      const gridRows = 4;
      for (let r = 0; r <= gridRows; r++) {
        const y = padTop + (plotH / gridRows) * r;
        const pVal = maxP - ((maxP - minP) / gridRows) * r;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + totalPlotW, y);
        ctx.stroke();
        ctx.fillStyle = '#758294';
        ctx.fillText(this.formatSpotPrice(pVal), padLeft + totalPlotW + 8, y + 4);
      }

      // Linhas verticais e eixo X (tempo)
      ctx.fillStyle = '#6c7989';
      ctx.textAlign = 'center';
      const xTicks = Math.min(4, view.length);
      for (let t = 0; t < xTicks; t++) {
        const idx = Math.floor((t / Math.max(1, xTicks - 1)) * (view.length - 1));
        const item = view[idx];
        if (!item) continue;
        const vx = xForIndex(idx);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
        ctx.beginPath();
        ctx.moveTo(vx, padTop);
        ctx.lineTo(vx, padTop + plotH);
        ctx.stroke();

        const dt = new Date((item.epochEnd || item.epochStart) * 1000);
        const lbl = dt.toTimeString().slice(0, 8);
        ctx.fillText(lbl, vx, height - 7);
      }

      // Corredor de Barreiras Deriv (à direita do spot ao vivo)
      if (hasRightCorridor && highBarrier !== null && lowBarrier !== null) {
        const yHigh = clamp(yForPrice(highBarrier), padTop + 4, padTop + plotH - 4);
        const yLow = clamp(yForPrice(lowBarrier), padTop + 4, padTop + plotH - 4);
        const corrX = xSpot;
        const corrW = Math.max(24, (padLeft + totalPlotW) - corrX);

        // Deteta proximidade ao vivo para feedback visual de risco sem poluição
        const halfSpan = Math.max(1e-9, (highBarrier - lowBarrier) / 2);
        const distRatio = Math.min(Math.abs(highBarrier - curSpot), Math.abs(curSpot - lowBarrier)) / halfSpan;
        let bandFill = 'rgba(43, 157, 244, 0.11)';
        let lineStroke = '#2b9df4';
        if (activeOpen) {
          if (distRatio < 0.22) {
            bandFill = 'rgba(255, 85, 112, 0.16)';
            lineStroke = '#ff5570';
          } else {
            bandFill = 'rgba(0, 208, 156, 0.12)';
            lineStroke = '#00d09c';
          }
        }

        ctx.fillStyle = bandFill;
        ctx.fillRect(corrX, yHigh, corrW, Math.max(2, yLow - yHigh));

        // Linha divisória vertical sutil no ponto atual (igual Deriv)
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(corrX, padTop);
        ctx.lineTo(corrX, padTop + plotH);
        ctx.stroke();
        ctx.restore();

        // Linha Superior e Inferior do corredor
        ctx.strokeStyle = lineStroke;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(corrX, yHigh);
        ctx.lineTo(padLeft + totalPlotW, yHigh);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(corrX, yLow);
        ctx.lineTo(padLeft + totalPlotW, yLow);
        ctx.stroke();

        // Triângulos indicadores ▼ / ▲ exatamente na vertical do spot (assinatura Deriv)
        ctx.fillStyle = lineStroke;
        ctx.beginPath();
        ctx.moveTo(corrX - 4, yHigh);
        ctx.lineTo(corrX + 4, yHigh);
        ctx.lineTo(corrX, yHigh + 6);
        ctx.closePath();
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(corrX - 4, yLow);
        ctx.lineTo(corrX + 4, yLow);
        ctx.lineTo(corrX, yLow - 6);
        ctx.closePath();
        ctx.fill();

        // Rótulos +delta / -delta ao lado das barreiras
        const upperDelta = Math.max(0, highBarrier - curSpot);
        const lowerDelta = Math.max(0, curSpot - lowBarrier);
        ctx.fillStyle = lineStroke === '#ff5570' ? '#ff8ea0' : '#4eb3ff';
        ctx.font = '700 11.5px ui-monospace, SFMono-Regular, monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`+${this.formatBarrierDelta(upperDelta)}`, corrX + 8, Math.max(padTop + 11, yHigh - 6));
        ctx.fillText(`-${this.formatBarrierDelta(lowerDelta)}`, corrX + 8, Math.min(padTop + plotH - 4, yLow + 14));
      }

      // Banda de Volatilidade opcional
      if (envAll) {
        ctx.save();
        ctx.strokeStyle = 'rgba(168, 85, 247, 0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        let startedU = false;
        view.forEach((_, i) => {
          const v = envAll.upper[startIdx + i];
          if (v === null) return;
          if (!startedU) { ctx.moveTo(xForIndex(i), yForPrice(v)); startedU = true; }
          else ctx.lineTo(xForIndex(i), yForPrice(v));
        });
        ctx.stroke();
        ctx.beginPath();
        let startedL = false;
        view.forEach((_, i) => {
          const v = envAll.lower[startIdx + i];
          if (v === null) return;
          if (!startedL) { ctx.moveTo(xForIndex(i), yForPrice(v)); startedL = true; }
          else ctx.lineTo(xForIndex(i), yForPrice(v));
        });
        ctx.stroke();
        ctx.restore();
      }

      // Renderização principal segundo o estilo escolhido
      if (mode === 'candle' || mode === 'heikin') {
        const bodyW = clamp(stepX * 0.62, 3, 15);
        view.forEach((c, i) => {
          const x = xForIndex(i);
          const up = c.close >= c.open;
          const color = mode === 'heikin'
            ? (up ? '#26e2a5' : '#ff5575')
            : (up ? '#00d09c' : '#ff4d6d');
          const yOpen = yForPrice(c.open);
          const yClose = yForPrice(c.close);
          const yHigh = yForPrice(c.high);
          const yLow = yForPrice(c.low);

          ctx.strokeStyle = color;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(x, yHigh);
          ctx.lineTo(x, yLow);
          ctx.stroke();

          ctx.fillStyle = color;
          const topY = Math.min(yOpen, yClose);
          const bodyH = Math.max(2, Math.abs(yClose - yOpen));
          ctx.fillRect(x - bodyW / 2, topY, bodyW, bodyH);
        });
      } else {
        // Estilo 1: Deriv Oficial (linha branca contínua nítida + gradiente sutil)
        ctx.save();
        ctx.beginPath();
        view.forEach((p, i) => {
          const x = xForIndex(i);
          const y = yForPrice(p.close);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.lineTo(xForIndex(view.length - 1), padTop + plotH);
        ctx.lineTo(xForIndex(0), padTop + plotH);
        ctx.closePath();
        const areaGrad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
        areaGrad.addColorStop(0, 'rgba(255, 255, 255, 0.07)');
        areaGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
        ctx.fillStyle = areaGrad;
        ctx.fill();
        ctx.restore();
      }

      // EMAs opcionais
      if (ema9All) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        let s9 = false;
        view.forEach((_, i) => {
          const v = ema9All[startIdx + i];
          if (v === null) return;
          if (!s9) { ctx.moveTo(xForIndex(i), yForPrice(v)); s9 = true; }
          else ctx.lineTo(xForIndex(i), yForPrice(v));
        });
        ctx.stroke();
      }
      if (ema21All) {
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        let s21 = false;
        view.forEach((_, i) => {
          const v = ema21All[startIdx + i];
          if (v === null) return;
          if (!s21) { ctx.moveTo(xForIndex(i), yForPrice(v)); s21 = true; }
          else ctx.lineTo(xForIndex(i), yForPrice(v));
        });
        ctx.stroke();
      }

      // Linha de entrada do contrato ativo
      if (activeOpen && activeOpen.entrySpot) {
        const yEnt = yForPrice(activeOpen.entrySpot);
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 208, 156, 0.55)';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(padLeft, yEnt);
        ctx.lineTo(padLeft + totalPlotW, yEnt);
        ctx.stroke();
        ctx.restore();
      }

      // Marcadores exatos de Entrada & Saída (incluindo tag estilo Deriv)
      const minEp = view[0].epochStart;
      const maxEp = view[view.length - 1].epochEnd;
      this.chartMarkers.filter(m => m.symbol === this.primaryMarket && m.epoch >= minEp && m.epoch <= maxEp).forEach(m => {
        const idx = view.findIndex(v => m.epoch >= v.epochStart && m.epoch <= v.epochEnd);
        if (idx < 0) return;
        const mx = xForIndex(idx);
        const my = yForPrice(m.price);
        ctx.save();
        if (m.kind === 'entry') {
          ctx.fillStyle = '#00d09c';
          ctx.beginPath();
          ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          // Tag compacta estilo Deriv ("1t" / entrada)
          const badge = '1t';
          ctx.fillStyle = '#252a33';
          this.drawRoundedRect(ctx, mx - 11, my - 24, 22, 16, 4);
          ctx.fill();
          ctx.fillStyle = '#e5e9f0';
          ctx.font = 'bold 10px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(badge, mx, my - 12);
        } else {
          const cCol = m.kind === 'loss' ? '#ff4d6d' : (m.kind === 'sold' ? '#38bdf8' : '#00d09c');
          ctx.fillStyle = cCol;
          ctx.beginPath();
          ctx.arc(mx, my, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = cCol;
          ctx.font = 'bold 10px Plus Jakarta Sans, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(m.label || m.kind.toUpperCase(), mx, my - 10);
        }
        ctx.restore();
      });

      // Ponto do Spot Atual + Linha Branca até à Tag Branca no Eixo Y (igual Deriv)
      const ySpot = yForPrice(curSpot);
      if (hasRightCorridor) {
        // Halo e ponto do spot
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.beginPath();
        ctx.arc(xSpot, ySpot, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(xSpot, ySpot, 4, 0, Math.PI * 2);
        ctx.fill();

        // Linha horizontal branca até o eixo Y
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(xSpot, ySpot);
        ctx.lineTo(padLeft + totalPlotW, ySpot);
        ctx.stroke();
        ctx.restore();
      }

      // Pill branca de preço atual no eixo Y direito (assinatura visual Deriv)
      const spotLbl = this.formatSpotPrice(curSpot);
      ctx.save();
      ctx.fillStyle = '#ffffff';
      this.drawRoundedRect(ctx, padLeft + totalPlotW + 3, ySpot - 11, padRight - 6, 22, 10);
      ctx.fill();
      ctx.fillStyle = '#0e1116';
      ctx.font = 'bold 11.5px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(spotLbl, padLeft + totalPlotW + 3 + (padRight - 6) / 2, ySpot + 4);
      ctx.restore();

      // Badge flutuante de contrato aberto no topo direito do canvas
      if (activeOpen) {
        const badgeTxt = `${activeOpen.tickCount}t · ${fmtSignedUsd(activeOpen.profit)} (${activeOpen.profitPct >= 0 ? '+' : ''}${activeOpen.profitPct.toFixed(1)}%)`;
        ctx.save();
        ctx.font = 'bold 11px ui-monospace, monospace';
        const bw = ctx.measureText(badgeTxt).width + 18;
        ctx.fillStyle = activeOpen.profit >= 0 ? 'rgba(0, 208, 156, 0.18)' : 'rgba(255, 77, 109, 0.22)';
        this.drawRoundedRect(ctx, padLeft + 10, padTop + 6, bw, 22, 6);
        ctx.fill();
        ctx.strokeStyle = activeOpen.profit >= 0 ? '#00d09c' : '#ff4d6d';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = activeOpen.profit >= 0 ? '#00f5a0' : '#ff8ea0';
        ctx.textAlign = 'left';
        ctx.fillText(badgeTxt, padLeft + 19, padTop + 21);
        ctx.restore();
      }

      // Crosshair Tooltip ao passar mouse/toque
      if (this.hoverPoint && this.hoverPoint.x >= padLeft && this.hoverPoint.x <= padLeft + dataPlotW) {
        const hi = isCandleStyle
          ? clamp(Math.floor((this.hoverPoint.x - padLeft) / stepX), 0, view.length - 1)
          : clamp(Math.round(((this.hoverPoint.x - padLeft) / Math.max(1, dataPlotW)) * (view.length - 1)), 0, view.length - 1);
        const bar = view[hi];
        if (bar) {
          const bx = xForIndex(hi);
          ctx.save();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(bx, padTop);
          ctx.lineTo(bx, padTop + plotH);
          ctx.stroke();
          ctx.restore();

          const dtStr = new Date((bar.epochEnd || bar.epochStart) * 1000).toLocaleTimeString();
          const tipText = isCandleStyle
            ? `${dtStr} · O:${this.formatSpotPrice(bar.open)} H:${this.formatSpotPrice(bar.high)} L:${this.formatSpotPrice(bar.low)} C:${this.formatSpotPrice(bar.close)}`
            : `${dtStr} · Spot: ${this.formatSpotPrice(bar.close)}`;
          ctx.font = '11px ui-monospace, monospace';
          const tw = Math.min(totalPlotW - 16, ctx.measureText(tipText).width + 18);
          const tipY = activeOpen ? padTop + 34 : padTop + 6;
          ctx.fillStyle = 'rgba(14, 17, 22, 0.94)';
          ctx.fillRect(padLeft + 10, tipY, tw, 22);
          ctx.strokeStyle = '#2c3543';
          ctx.strokeRect(padLeft + 10, tipY, tw, 22);
          ctx.fillStyle = '#f1f5f9';
          ctx.textAlign = 'left';
          ctx.fillText(tipText, padLeft + 18, tipY + 15);
        }
      }

      // Legenda discreta da fonte das barreiras (API Deriv vs Prévia) no canto inferior esquerdo
      ctx.fillStyle = isRealBarrier ? '#4eb3ff' : '#7a8797';
      ctx.font = '600 10px Plus Jakarta Sans, sans-serif';
      ctx.textAlign = 'left';
      const styleLabel = mode === 'deriv' ? 'Deriv Spot' : (mode === 'candle' ? `Velas ${this.candleTicks}t` : `Heikin-Ashi ${this.candleTicks}t`);
      const barInfo = isRealBarrier
        ? `${styleLabel} · Barreiras Reais Deriv (${Math.round((activeOpen?.growthRate ?? this.growthRate) * 100)}%)`
        : `${styleLabel} · Prévia Calculada (${Math.round(this.growthRate * 100)}%)`;
      ctx.fillText(barInfo, padLeft + 8, padTop + plotH - 8);

      ctx.restore();
    }

    drawMiniCharts() {
      const canvases = document.querySelectorAll('canvas[data-mini-chart-sym]');
      if (!canvases.length) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      canvases.forEach(canvas => {
        const sym = canvas.getAttribute('data-mini-chart-sym');
        if (!sym) return;
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(180, Math.floor(rect.width || canvas.parentElement?.clientWidth || 240));
        const height = 92;
        if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
          canvas.width = width * dpr;
          canvas.height = height * dpr;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#090c11';
        ctx.fillRect(0, 0, width, height);

        const ticks = (this.tickBuffers[sym] || []).slice(-40);
        if (ticks.length < 2) {
          ctx.fillStyle = '#64748b';
          ctx.font = '600 11px Plus Jakarta Sans, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`Carregando ${sym}...`, width / 2, height / 2 + 4);
          ctx.restore();
          return;
        }

        const curSpot = ticks[ticks.length - 1].price;
        const prox = this.computeProximityMetrics(sym);
        let minP = Infinity;
        let maxP = -Infinity;
        ticks.forEach(t => {
          if (t.price < minP) minP = t.price;
          if (t.price > maxP) maxP = t.price;
        });
        if (prox.valid) {
          minP = Math.min(minP, prox.lowB);
          maxP = Math.max(maxP, prox.highB);
        }
        const span = Math.max(1e-6, maxP - minP);
        minP -= span * 0.14;
        maxP += span * 0.14;

        const padL = 6;
        const padR = 54;
        const padT = 8;
        const padB = 8;
        const plotW = Math.max(60, width - padL - padR);
        const plotH = height - padT - padB;
        const yFor = p => padT + ((maxP - p) / (maxP - minP)) * plotH;
        const xFor = i => padL + (i / Math.max(1, ticks.length - 1)) * plotW;

        // Corredor de barreiras no mini gráfico
        if (prox.valid) {
          const yHi = yFor(prox.highB);
          const yLo = yFor(prox.lowB);
          ctx.fillStyle = 'rgba(78, 179, 255, 0.08)';
          ctx.fillRect(padL, yHi, plotW, Math.max(2, yLo - yHi));

          ctx.strokeStyle = 'rgba(78, 179, 255, 0.6)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(padL, yHi);
          ctx.lineTo(padL + plotW, yHi);
          ctx.moveTo(padL, yLo);
          ctx.lineTo(padL + plotW, yLo);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Linha do preço
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ticks.forEach((t, i) => {
          const x = xFor(i);
          const y = yFor(t.price);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();

        // Ponto & Badge de spot atual no eixo direito
        const ySpot = yFor(curSpot);
        const xSpot = xFor(ticks.length - 1);
        ctx.fillStyle = sym === this.primaryMarket ? '#00d09c' : '#ffffff';
        ctx.beginPath();
        ctx.arc(xSpot, ySpot, 3.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        this.drawRoundedRect(ctx, padL + plotW + 4, clamp(ySpot - 9, 2, height - 20), padR - 6, 18, 8);
        ctx.fill();
        ctx.fillStyle = '#0e1116';
        ctx.font = 'bold 9.5px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(this.formatSpotPrice(curSpot, sym), padL + plotW + 4 + (padR - 6) / 2, clamp(ySpot - 9, 2, height - 20) + 12.5);

        ctx.restore();
      });
    }

    bindChartInteractions() {
      const canvas = document.getElementById('accuMainChartCanvas');
      if (!canvas || canvas.dataset.bound) return;
      canvas.dataset.bound = '1';

      canvas.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.15 : 0.87;
        this.chartZoom = clamp(+(this.chartZoom * factor).toFixed(2), 0.5, 3.5);
        this.scheduleChartDraw();
      }, { passive: false });

      canvas.addEventListener('pointerdown', (ev) => {
        this.isPanning = true;
        this.panStartX = ev.clientX;
        this.panStartOffset = this.chartPanOffset;
        canvas.setPointerCapture?.(ev.pointerId);
      });

      canvas.addEventListener('pointermove', (ev) => {
        const rect = canvas.getBoundingClientRect();
        this.hoverPoint = { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
        if (this.isPanning) {
          const dx = ev.clientX - this.panStartX;
          const barsShift = Math.round(dx / 12);
          this.chartPanOffset = Math.max(0, this.panStartOffset + barsShift);
        }
        this.scheduleChartDraw();
      });

      const endPan = () => { this.isPanning = false; };
      canvas.addEventListener('pointerup', endPan);
      canvas.addEventListener('pointercancel', endPan);
      canvas.addEventListener('mouseleave', () => {
        this.isPanning = false;
        this.hoverPoint = null;
        this.scheduleChartDraw();
      });
    }

    // --------------------------------------------------------------------------
    // ESTILOS & ESTRUTURA DOM COMPLETA DE #screen-accumulators
    // --------------------------------------------------------------------------
    injectStyles() {
      if (document.getElementById('accuEngineStyles')) return;
      const st = document.createElement('style');
      st.id = 'accuEngineStyles';
      st.textContent = `
        .accu-shell{max-width:1560px;margin:0 auto;display:flex;flex-direction:column;gap:12px;padding-bottom:32px}
        .accu-header{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;background:#0e1217;border:1px solid #1e2630;border-radius:12px}
        .accu-title-group{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
        .accu-badge-market{font-size:11px;font-weight:800;letter-spacing:.04em;color:#00d09c}
        .accu-badge-mode{font-size:11px;font-weight:700;color:#7dd3fc}
        .accu-badge-mode.real{color:#ff8ea0}
        .accu-subtabs{display:flex;gap:8px;flex-wrap:wrap}
        .accu-kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
        .accu-kpi{background:#0e1217;border:1px solid #1c242e;border-radius:10px;padding:10px 12px;min-width:0}
        .accu-kpi-lbl{font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#8291a3;font-weight:700}
        .accu-kpi-val{font-size:17px;font-weight:800;margin-top:3px;color:#f1f5f9;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .accu-kpi-val.profit{color:#00d09c}.accu-kpi-val.loss{color:#ff5570}.accu-kpi-val.pot{color:#4eb3ff}
        .accu-kpi small{display:block;font-size:10.5px;color:#6c7a8b;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .accu-main-grid{display:grid;grid-template-columns:1.65fr 0.78fr;gap:14px;align-items:start}
        .accu-chart-card,.accu-panel-card{background:#0e1217;border:1px solid #1d2530;border-radius:12px;padding:12px 14px}
        .accu-top-vol-bar{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;background:#131820;border:1px solid #222b37;border-radius:10px;margin-bottom:10px}
        .accu-vol-tabs{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
        .accu-vol-tab{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;background:#0c1016;border:1px solid #252f3d;color:#cbd5e1;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
        .accu-vol-tab.is-active{background:#192330;border-color:#4eb3ff;color:#ffffff}
        .accu-vol-tab.is-winner{border-color:#00d09c;color:#00f5a0}
        .accu-chart-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
        .accu-mode-switch{display:inline-flex;background:#131820;border:1px solid #232c38;border-radius:8px;padding:2px;gap:2px}
        .accu-mode-switch .btn{border:0;border-radius:6px;padding:6px 11px;white-space:nowrap}
        .accu-style-switch{display:inline-flex;background:#131820;border:1px solid #232c38;border-radius:8px;padding:2px;gap:2px}
        .accu-style-switch .btn{border:0;border-radius:6px;padding:5px 10px;white-space:nowrap}
        .accu-chart-wrap{position:relative;height:420px;border:1px solid #1b232e;border-radius:10px;overflow:hidden;background:#090b0f;transition:height .18s ease}
        .accu-chart-wrap.expanded{height:540px}
        .accu-chart-wrap canvas{width:100%;height:100%;display:block;cursor:grab}
        .accu-chart-wrap canvas:active{cursor:grabbing}
        .accu-vol-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin-top:10px}
        .accu-vol-card{background:#12171f;border:1px solid #222b37;border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:7px}
        .accu-vol-card.is-winner{border-color:#00d09c}
        .accu-vol-card.is-primary{border-color:#4eb3ff}
        .accu-mini-canvas{width:100%;height:92px;display:block;border-radius:7px;border:1px solid #1d2632;background:#090c11;cursor:pointer}
        .accu-lever-card{margin-top:8px;padding:9px 12px;background:linear-gradient(180deg,#131923,#0e131b);border:1px solid #232d3b;border-radius:10px;display:flex;flex-direction:column;gap:7px;font-variant-numeric:tabular-nums}
        .accu-lever-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
        .accu-lever-pole{display:flex;flex-direction:column;gap:1px;min-width:0}
        .accu-lever-pole.right{text-align:right;align-items:flex-end}
        .accu-pole-tag{font-size:9px;font-weight:800;letter-spacing:.06em;color:#74859a}
        .accu-pole-tag.dn{color:#ff8ea0}.accu-pole-tag.up{color:#00d09c}
        .accu-pole-val{font-size:12px;font-family:ui-monospace,SFMono-Regular,monospace;color:#f1f5f9}
        .accu-lever-mid-info{display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center}
        .accu-lever-title{font-size:9.5px;font-weight:800;letter-spacing:.08em;color:#7e8fa3}
        .accu-lever-status{font-size:11px;font-weight:800;color:#cbd5e1}
        .accu-lever-status.up{color:#00f5a0}.accu-lever-status.dn{color:#ff6b81}
        .accu-lever-bar-row,.accu-mini-lever-row{display:flex;align-items:center;gap:10px}
        .accu-mini-lever-row{gap:7px}
        .accu-lever-pct{font-size:11.5px;font-weight:700;color:#94a3b8;white-space:nowrap;min-width:86px}
        .accu-lever-pct.up{text-align:right}.accu-lever-pct.is-up,.accu-lever-pct.is-hot-up{color:#00f5a0}.accu-lever-pct.is-dn,.accu-lever-pct.is-hot-dn{color:#ff6b81}
        .accu-mini-lever-row .accu-lever-pct{min-width:44px;font-size:10.5px}
        .accu-lever-track{position:relative;flex:1;height:12px;border-radius:999px;background:linear-gradient(90deg,rgba(255,77,109,.16) 0%,#10161e 50%,rgba(0,208,156,.16) 100%);border:1px solid #263140;box-shadow:inset 0 2px 5px rgba(0,0,0,.65)}
        .accu-lever-track.is-mini{height:8px}
        .accu-lever-center-tick{position:absolute;left:50%;top:1px;bottom:1px;width:2px;transform:translateX(-50%);background:#3b495d;border-radius:2px;z-index:1}
        .accu-lever-fill-left{position:absolute;top:1px;bottom:1px;border-radius:999px 0 0 999px;background:linear-gradient(90deg,#ff4d6d,#f59e0b);transition:left .14s cubic-bezier(.22,1,.36,1),width .14s cubic-bezier(.22,1,.36,1)}
        .accu-lever-fill-right{position:absolute;top:1px;bottom:1px;border-radius:0 999px 999px 0;background:linear-gradient(90deg,#38bdf8,#00e5a3);transition:left .14s cubic-bezier(.22,1,.36,1),width .14s cubic-bezier(.22,1,.36,1)}
        .accu-lever-knob{position:absolute;top:50%;width:20px;height:20px;transform:translateY(-50%);border-radius:999px;background:radial-gradient(circle at 35% 30%,#ffffff,#cbd5e1 65%,#64748b);border:2px solid #0f172a;box-shadow:0 0 12px rgba(255,255,255,.35);transition:left .14s cubic-bezier(.22,1,.36,1),box-shadow .14s ease;z-index:2}
        .accu-lever-track.is-mini .accu-lever-knob{width:14px;height:14px}
        .accu-lever-knob.is-up{box-shadow:0 0 12px rgba(0,229,163,.72);border-color:#00d09c}
        .accu-lever-knob.is-dn{box-shadow:0 0 12px rgba(255,77,109,.72);border-color:#ff4d6d}
        .accu-lever-knob.is-danger{box-shadow:0 0 16px rgba(255,77,109,.95);border-color:#ffffff}
        .accu-mini-lever{background:#0e131a;border:1px solid #1e2734;border-radius:8px;padding:6px 8px;display:flex;flex-direction:column;gap:4px;font-variant-numeric:tabular-nums}
        .accu-mini-barriers{display:flex;justify-content:space-between;font-size:9.5px;color:#74859a;font-family:ui-monospace,monospace}
        .accu-trade-dock{margin-top:10px;padding-top:10px;border-top:1px solid #1d2530;display:flex;flex-direction:column;gap:10px}
        .accu-param-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
        .accu-param-tile{background:#161b23;border:1px solid #242d3a;border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:3px}
        .accu-param-tile label{font-size:10.5px;color:#8b99ab;font-weight:600;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .accu-param-tile select,.accu-param-tile input{background:transparent;border:0;color:#ffffff;font-size:14px;font-weight:800;text-align:center;width:100%;padding:2px 4px;outline:none;font-variant-numeric:tabular-nums}
        .accu-param-tile select option{background:#121720;color:#ffffff}
        .accu-vol-bar{height:4px;border-radius:4px;background:#1d2530;overflow:hidden}
        .accu-vol-bar>div{height:100%;background:linear-gradient(90deg,#ff5570,#ffd166,#00d09c);transition:width .25s ease}
        .accu-action-row{display:flex;gap:8px;align-items:stretch}
        .accu-btn-buy{flex:1.4;background:#00d09c;color:#05221a;border:0;border-radius:999px;padding:12px 18px;font-weight:900;font-size:15px;cursor:pointer;white-space:nowrap;transition:filter .15s}
        .accu-btn-buy:hover{filter:brightness(1.06)}
        .accu-btn-sell{flex:1;background:#f59e0b;color:#1b1102;border:0;border-radius:999px;padding:12px 16px;font-weight:900;font-size:14px;cursor:pointer;white-space:nowrap}
        .accu-btn-sell:disabled{opacity:.38;cursor:not-allowed;filter:grayscale(.4)}
        .accu-dialog-feed{max-height:84px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin-top:8px;transition:max-height .18s ease}
        .accu-dialog-feed.expanded{max-height:300px}
        .accu-dlg-item{display:flex;gap:8px;align-items:flex-start;padding:5px 8px;border-radius:7px;background:#12171e;border:1px solid #1d2530;font-size:11.5px;line-height:1.38}
        .accu-dlg-tag{font-size:9.5px;font-weight:800;padding:1px 5px;border-radius:4px;flex-shrink:0;background:#1b2838;color:#7dd3fc}
        .accu-dlg-tag.win,.accu-dlg-tag.compra{background:rgba(0,208,156,.16);color:#00d09c}
        .accu-dlg-tag.loss,.accu-dlg-tag.recusa,.accu-dlg-tag.risco{background:rgba(255,85,112,.16);color:#ff8ea0}
        .accu-dlg-tag.venda{background:rgba(245,158,11,.18);color:#fcd34d}
        .accu-kaizen-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
        .accu-kaizen-card-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
        .accu-lib-item{background:#12171f;border:1px solid #1e2733;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px}
        .accu-lib-item.active{border-color:#00d09c}
        @media(max-width:1120px){.accu-main-grid,.accu-kaizen-grid{grid-template-columns:1fr}.accu-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:650px){.accu-chart-wrap{height:320px}.accu-chart-wrap.expanded{height:430px}.accu-kpi-val{font-size:15px}.accu-param-tile select,.accu-param-tile input{font-size:13px}.accu-lever-pct{min-width:74px;font-size:10.5px}}
      `;
      document.head.appendChild(st);
    }

    ensureDom() {
      const container = document.getElementById('screen-accumulators');
      if (!container || this.domRendered) return;
      this.domRendered = true;

      container.innerHTML = `
        <div class="accu-shell">
          <div class="accu-header" id="accuHeaderBar"></div>
          <div id="accuTerminalView">
            <div class="accu-kpi-grid" id="accuFinancialCards"></div>

            <div class="accu-main-grid" style="margin-top:12px">
              <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
                <div class="accu-chart-card">
                  <!-- Volatilidade em cima selecionável (1 gráfico) ou barra com Estender/Encurtar (2 a 6 gráficos) -->
                  <div class="accu-top-vol-bar" id="accuTopVolBar"></div>
                  <div class="accu-vol-grid" id="accuVolCardsGrid" style="display:none;margin-bottom:10px"></div>

                  <!-- Barra do Gráfico + Troca rápida Manual / Estratégia perto do gráfico -->
                  <div class="accu-chart-toolbar">
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                      <div class="accu-style-switch">
                        <button type="button" class="btn small" id="accuChartDerivBtn" onclick="AccumulatorsEngine.setChartMode('deriv')">📈 Deriv</button>
                        <button type="button" class="btn small" id="accuChartCandleBtn" onclick="AccumulatorsEngine.setChartMode('candle')">🕯 Velas</button>
                        <button type="button" class="btn small" id="accuChartHeikinBtn" onclick="AccumulatorsEngine.setChartMode('heikin')">〰 Heikin-Ashi</button>
                      </div>
                      <select id="accuCandleGroupSelect" class="hibrida-select" onchange="AccumulatorsEngine.setCandleTicks(this.value)" title="Ticks por vela">
                        <option value="3">3t/vela</option>
                        <option value="5" selected>5t/vela</option>
                        <option value="10">10t/vela</option>
                      </select>
                      <div class="accu-mode-switch">
                        <button type="button" class="btn small" id="accuOpModeManualBtn" style="font-weight:800" onclick="AccumulatorsEngine.setOperationMode('manual')">🖐 Manual</button>
                        <button type="button" class="btn small" id="accuOpModeAutoBtn" style="font-weight:800" onclick="AccumulatorsEngine.setOperationMode('auto')">🤖 Estratégia</button>
                      </div>
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                      <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;color:#93a2b4"><input type="checkbox" id="accuIndEma9" onchange="AccumulatorsEngine.toggleIndicator('ema9',this.checked)">EMA 9</label>
                      <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;color:#93a2b4"><input type="checkbox" id="accuIndEma21" onchange="AccumulatorsEngine.toggleIndicator('ema21',this.checked)">EMA 21</label>
                      <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;color:#93a2b4"><input type="checkbox" id="accuIndVolBand" onchange="AccumulatorsEngine.toggleIndicator('volBand',this.checked)">Banda</label>
                      <button type="button" class="btn small" onclick="AccumulatorsEngine.zoomChart(0.82)">🔍-</button>
                      <button type="button" class="btn small" onclick="AccumulatorsEngine.zoomChart(1.22)">🔍+</button>
                      <button type="button" class="btn small" onclick="AccumulatorsEngine.resetChartView()">⟲</button>
                      <button type="button" class="btn small" id="accuChartExpandBtn" onclick="AccumulatorsEngine.toggleChartExpanded()">⛶</button>
                    </div>
                  </div>

                  <div id="accuChartLiveMeta" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;margin-bottom:6px;color:#b8c7d8"></div>
                  <div class="accu-chart-wrap" id="accuChartWrap"><canvas id="accuMainChartCanvas"></canvas></div>

                  <!-- Alavanca Premium Horizontal de Aproximação das Barreiras -->
                  <div class="accu-lever-card" id="accuProximityLeverCard"></div>

                  <!-- Dock de Operação diretamente em baixo do gráfico (estilo Deriv) -->
                  <div class="accu-trade-dock">
                    <div class="accu-param-tiles">
                      <div class="accu-param-tile">
                        <label>Taxa de crescimento</label>
                        <select id="accuGrowthRateSelect" onchange="AccumulatorsEngine.setGrowthRate(this.value)"></select>
                      </div>
                      <div class="accu-param-tile">
                        <label>Take Profit ($)</label>
                        <input id="accuTakeProfitInput" type="number" min="0" step="0.5" value="0" placeholder="-" onchange="AccumulatorsEngine.setTakeProfit(this.value)">
                      </div>
                      <div class="accu-param-tile">
                        <label>Estaca / Stake ($)</label>
                        <input id="accuStakeInput" type="number" min="0.35" step="0.05" value="1.00" onchange="AccumulatorsEngine.setStake(this.value)">
                      </div>
                    </div>

                    <div id="accuManualControlsBox"></div>
                    <div id="accuAutoControlsBox" style="display:none"></div>
                  </div>
                </div>
              </div>

              <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
                <!-- Diário Permanente encurtado por padrão com opção de estender -->
                <div class="accu-panel-card" id="accuDialogCard">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">
                    <b style="font-size:12.5px;color:#f1f5f9">💬 Diário Permanente (ACCU)</b>
                    <div style="display:flex;gap:4px;flex-wrap:wrap">
                      <button type="button" class="btn small" onclick="AccumulatorsEngine.setDialogFilter('all')">Todos</button>
                      <button type="button" class="btn small" onclick="AccumulatorsEngine.setDialogFilter('trades')">Ordens</button>
                      <button type="button" class="btn small" onclick="AccumulatorsEngine.setDialogFilter('rejects')">Recusas</button>
                      <button type="button" class="btn small" id="accuDialogToggleBtn" onclick="AccumulatorsEngine.toggleDialogExpanded()">⤢ Estender</button>
                    </div>
                  </div>
                  <div class="accu-dialog-feed" id="accuDialogFeed"></div>
                </div>

                <div class="accu-panel-card">
                  <b style="font-size:13px;color:#f1f5f9">⚡ Contratos Ativos (Tempo Real)</b>
                  <div id="accuActiveContractsBox" style="margin-top:8px"></div>
                </div>

                <div class="accu-panel-card">
                  <details>
                    <summary style="cursor:pointer;font-size:12.5px;font-weight:800;color:#7dd3fc">🛡 Limites de Risco &amp; Proteção ACCU</summary>
                    <div class="row" style="margin-top:10px">
                      <div class="field"><label>Stake Máx ($)</label><input id="accuRiskMaxStake" type="number" min="0.35" step="0.5" onchange="AccumulatorsEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Exposição Máx ($)</label><input id="accuRiskMaxExp" type="number" min="0.35" step="1" onchange="AccumulatorsEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Contratos Simult.</label><input id="accuRiskMaxSim" type="number" min="1" max="3" onchange="AccumulatorsEngine.updateRiskConfig()"></div>
                    </div>
                    <div class="row" style="margin-top:8px">
                      <div class="field"><label>Stop Loss Sessão ($)</label><input id="accuRiskStopLoss" type="number" min="0" step="1" onchange="AccumulatorsEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Meta Lucro ($)</label><input id="accuRiskStopWin" type="number" min="0" step="1" onchange="AccumulatorsEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Cooldown (ticks)</label><input id="accuRiskCooldown" type="number" min="0" max="20" onchange="AccumulatorsEngine.updateRiskConfig()"></div>
                    </div>
                    <small style="display:block;color:#7d8b9d;margin-top:8px">Sem Martingale automático de dígitos. Reconexões exigem confirmação explícita antes de operar em REAL.</small>
                  </details>
                </div>
              </div>
            </div>

            <div class="accu-panel-card" style="margin-top:12px">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                <b style="font-size:13px;color:#f1f5f9">📜 Histórico de Operações (ACCUMULATORS Isolado)</b>
                <button type="button" class="btn small" onclick="AccumulatorsEngine.resetSessionHistory()">↺ Limpar Sessão</button>
              </div>
              <div class="tablewrap" style="max-height:280px">
                <table>
                  <thead><tr><th>Hora</th><th>Modo</th><th>Mercado</th><th>Origem</th><th>Taxa</th><th>Stake</th><th>Ticks</th><th>Saída</th><th>P/L</th></tr></thead>
                  <tbody id="accuHistoryBody"></tbody>
                </table>
              </div>
            </div>
          </div>

          <div id="accuKaizenView" style="display:none"></div>
          <div id="accuConfirmModalHost"></div>
        </div>
      `;

      this.bindChartInteractions();
    }

    // --------------------------------------------------------------------------
    // RENDERIZAÇÃO DE UI
    // --------------------------------------------------------------------------
    renderAll() {
      this.ensureDom();
      this.renderHeaderBar();
      this.renderFinancialCards();
      this.renderLiveReadouts();
      this.renderGrowthRateOptions();
      this.renderVolatilityCards();
      this.renderModeAndControls();
      this.renderActiveContractsPanel();
      this.renderDialogBox();
      this.renderHistoryTable();
      if (this.activeSubTab === 'kaizen') {
        this.renderKaizenStudio();
      }
      this.renderManualConfirmModal();
      this.renderSellConfirmModal();
      this.renderRealAuthModal();
    }

    renderHeaderBar() {
      const el = document.getElementById('accuHeaderBar');
      if (!el) return;
      const mode = this.getAccountMode();
      const gw = window.DerivCentralExecutionGateway;
      const auth = gw?.getAuthStatus?.();
      const feedText = this.feedConnected ? 'Feed Deriv Online' : 'Conectando Feed...';
      el.innerHTML = `
        <div class="accu-title-group">
          <span style="font-size:17px;font-weight:900;color:#f1f5f9">💎 DERIV ACCUMULATORS</span>
          <span class="accu-badge-market">ACCU</span>
          <span class="tag" style="background:#3a2408;color:#ffd166;font-size:10px;border:1px solid #854d0e" title="Módulo experimental incluído nesta versão LITE">BETA · LITE</span>
          <span aria-hidden="true" style="color:#475569">·</span>
          <span class="accu-badge-mode ${mode === 'real' ? 'real' : ''}">${mode === 'real' ? `⚡ REAL (${esc(auth?.loginid || 'Deriv')})` : '🎮 SIMULADO'}</span>
          <span aria-hidden="true" style="color:#475569">·</span>
          <span style="font-size:11.5px;color:${this.feedConnected ? '#00d09c' : '#94a3b8'}">${feedText}</span>
        </div>
        <div class="accu-subtabs">
          <button type="button" class="btn small ${this.activeSubTab === 'terminal' ? 'primary' : ''}" onclick="AccumulatorsEngine.switchSubTab('terminal')">📊 Terminal ACCU</button>
          <button type="button" class="btn small ${this.activeSubTab === 'kaizen' ? 'primary' : ''}" onclick="AccumulatorsEngine.switchSubTab('kaizen')">🧠 KAIZÉN ACCU · Estratégias</button>
          <button type="button" class="btn small" onclick="AccumulatorsEngine.openAccuScannerShortcut()">🔍 Scanner ACCU</button>
          <button type="button" class="btn small ghost" onclick="window.selectAccountMarketFamily&&window.selectAccountMarketFamily('digits')">⇄ Voltar a DIGITS</button>
        </div>
      `;
    }

    renderFinancialCards() {
      const el = document.getElementById('accuFinancialCards');
      if (!el) return;
      const bank = this.getCurrentBankroll();
      const openList = Object.values(this.openContracts);
      const openStake = openList.reduce((s, c) => s + Number(c.stake || 0), 0);
      const accumulatedVal = openList.reduce((s, c) => s + Number(c.bidPrice || 0), 0);
      const unrealizedPl = openList.reduce((s, c) => s + Number(c.profit || 0), 0);
      const previewPot = this.livePreviewProposal?.maxPayout ? fmtUsd(this.livePreviewProposal.maxPayout) : '—';
      const totalOps = this.wins + this.losses;
      const wr = totalOps ? Math.round((this.wins / totalOps) * 100) : 0;

      el.innerHTML = `
        <div class="accu-kpi"><div class="accu-kpi-lbl">Banca Atual</div><div class="accu-kpi-val">${fmtUsd(bank.balance)}</div><small>${esc(bank.sourceLabel)}</small></div>
        <div class="accu-kpi"><div class="accu-kpi-lbl">Stake Apostada</div><div class="accu-kpi-val">${fmtUsd(openList.length ? openStake : this.stake)}</div><small>${openList.length ? 'Em contrato(s) aberto(s)' : 'Stake configurada p/ entrada'}</small></div>
        <div class="accu-kpi"><div class="accu-kpi-lbl">Valor Acumulado Atual</div><div class="accu-kpi-val pot">${fmtUsd(accumulatedVal)}</div><small>${openList.length ? `Crescimento aberto (${openList[0].tickCount} ticks)` : 'Nenhum contrato aberto'}</small></div>
        <div class="accu-kpi"><div class="accu-kpi-lbl">Crescimento Potencial</div><div class="accu-kpi-val pot">${openList.length ? fmtSignedUsd(unrealizedPl) : previewPot}</div><small>Potencial — não realizado</small></div>
        <div class="accu-kpi"><div class="accu-kpi-lbl">Lucro Realizado</div><div class="accu-kpi-val profit">+${fmtUsd(this.realizedProfitTotal)}</div><small>${this.wins} operação(ões) ganhas</small></div>
        <div class="accu-kpi"><div class="accu-kpi-lbl">Prejuízo Realizado</div><div class="accu-kpi-val loss">-${fmtUsd(this.realizedLossTotal)}</div><small>${this.losses} perda(s) realizadas</small></div>
        <div class="accu-kpi"><div class="accu-kpi-lbl">Meta / Retorno Alvo</div><div class="accu-kpi-val">${this.takeProfit > 0 ? `+${fmtUsd(this.takeProfit)}` : previewPot}</div><small>${this.takeProfit > 0 ? 'Take Profit configurado' : 'Retorno máximo cotação'}</small></div>
        <div class="accu-kpi"><div class="accu-kpi-lbl">Contratos Ativos &amp; Sessão</div><div class="accu-kpi-val ${this.sessionNetPL >= 0 ? 'profit' : 'loss'}">${openList.length} | ${fmtSignedUsd(this.sessionNetPL)}</div><small>${totalOps} fechadas · ${wr}% acerto</small></div>
      `;
    }

    renderLiveReadouts() {
      const metaEl = document.getElementById('accuChartLiveMeta');
      const buf = this.tickBuffers[this.primaryMarket] || [];
      const spot = buf[buf.length - 1]?.price;
      const open = Object.values(this.openContracts).find(c => c.market === this.primaryMarket);
      const preview = (this.livePreviewProposal && this.livePreviewProposal.market === this.primaryMarket) ? this.livePreviewProposal : null;
      const pct = (preview?.tickSizePct && preview.tickSizePct > 0) ? (preview.tickSizePct / 100) : (FALLBACK_TICK_PCT_BY_RATE[this.growthRate] || 0.00043);
      const hi = open?.highBarrier ?? (spot !== undefined ? (spot + spot * pct) : null);
      const lo = open?.lowBarrier ?? (spot !== undefined ? (spot - spot * pct) : null);
      if (metaEl) {
        metaEl.innerHTML = `
          <span><b>${esc(getVolInfo(this.primaryMarket).name)}</b> <span style="color:#6c7a8b">(${esc(this.primaryMarket)})</span> · Spot: <b style="color:#ffffff;font-family:ui-monospace,monospace">${spot !== undefined ? this.formatSpotPrice(spot) : '—'}</b></span>
          <span>Corredor: <b style="color:#4eb3ff;font-family:ui-monospace,monospace">${hi != null && lo != null ? `±${this.formatBarrierDelta((hi - lo) / 2)}` : '—'}</b> · Taxa: <b>${Math.round(this.growthRate * 100)}%</b></span>
        `;
      }

      const dBtn = document.getElementById('accuChartDerivBtn');
      const cBtn = document.getElementById('accuChartCandleBtn');
      const hBtn = document.getElementById('accuChartHeikinBtn');
      const gSel = document.getElementById('accuCandleGroupSelect');
      if (dBtn) dBtn.className = `btn small ${this.chartMode === 'deriv' ? 'primary' : ''}`;
      if (cBtn) cBtn.className = `btn small ${this.chartMode === 'candle' ? 'primary' : ''}`;
      if (hBtn) hBtn.className = `btn small ${this.chartMode === 'heikin' ? 'primary' : ''}`;
      if (gSel) gSel.style.display = this.chartMode === 'deriv' ? 'none' : 'inline-block';

      const wrap = document.getElementById('accuChartWrap');
      const expBtn = document.getElementById('accuChartExpandBtn');
      if (wrap) wrap.classList.toggle('expanded', this.chartExpanded);
      if (expBtn) expBtn.textContent = this.chartExpanded ? '⤡' : '⛶';

      this.renderProximityLeverCard();
    }

    renderProximityLeverCard() {
      const el = document.getElementById('accuProximityLeverCard');
      if (!el) return;
      el.innerHTML = this.buildLeverInnerHtml(this.primaryMarket, false);
    }

    renderGrowthRateOptions() {
      const sel = document.getElementById('accuGrowthRateSelect');
      if (!sel) return;
      const cf = this.contractsForCache[this.primaryMarket];
      const rates = (cf && Array.isArray(cf.growthRates) && cf.growthRates.length)
        ? cf.growthRates
        : [0.01, 0.02, 0.03, 0.04, 0.05];
      if (!rates.includes(this.growthRate)) {
        this.growthRate = rates[0];
      }
      sel.innerHTML = rates.map(r => `<option value="${r}" ${Number(r) === Number(this.growthRate) ? 'selected' : ''}>${Math.round(r * 100)}%</option>`).join('');
    }

    renderVolatilityCards() {
      const topBar = document.getElementById('accuTopVolBar');
      const grid = document.getElementById('accuVolCardsGrid');
      const markets = this.getActiveMarketsList();

      if (topBar) {
        const topSig = markets.length === 1 ? `single:${markets[0]}` : `multi:${markets.join(',')}:exp=${this.volExpanded}`;
        const activeInTopBar = document.activeElement && topBar.contains(document.activeElement) && document.activeElement.tagName === 'SELECT';
        if (this._renderedTopBarSig !== topSig && !activeInTopBar) {
          this._renderedTopBarSig = topSig;
          if (markets.length === 1) {
            const mkt = markets[0];
            const options = ACCU_VOLATILITIES.map(v => `<option value="${v.id}" ${v.id === mkt ? 'selected' : ''}>${esc(v.name)} (${esc(v.id)})</option>`).join('');
            topBar.innerHTML = `
              <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:220px">
                <span style="font-size:12px;color:#8b99ab;font-weight:700;white-space:nowrap">Volatilidade:</span>
                <select id="accuTopPrimarySelect" class="hibrida-select" style="flex:1;max-width:340px;font-weight:700" onchange="AccumulatorsEngine.changeMarketSlot(0, this.value)">${options}</select>
              </div>
              <div style="display:flex;align-items:center;gap:10px;font-size:12px;font-variant-numeric:tabular-nums">
                <span style="color:#94a3b8">Estab. <b data-top-stab>—</b></span>
                <span style="color:#475569">·</span>
                <span data-top-api style="font-weight:700">A validar</span>
              </div>
            `;
          } else {
            const tabsHtml = markets.map((mkt, idx) => `
              <button type="button" class="accu-vol-tab" data-top-tab-idx="${idx}" data-top-tab-mkt="${esc(mkt)}" onclick="AccumulatorsEngine.focusMarketOnChart('${esc(mkt)}')">
                <span>${esc(getVolInfo(mkt).short)}</span>
                <span data-top-tab-stab="${idx}" style="font-size:11px">—</span>
                <span data-top-tab-win="${idx}" style="color:#00f5a0;font-size:10px;display:none">🎯</span>
              </button>
            `).join('');
            topBar.innerHTML = `
              <div class="accu-vol-tabs">${tabsHtml}</div>
              <button type="button" class="btn small" onclick="AccumulatorsEngine.toggleVolExpanded()">
                ${this.volExpanded ? '⤡ Encurtar Gráficos' : `⤢ Estender (${markets.length} Gráficos)`}
              </button>
            `;
          }
        }
      }

      if (grid) {
        if (markets.length <= 1 || !this.volExpanded) {
          grid.style.display = 'none';
          this._renderedVolGridSig = 'hidden';
        } else {
          grid.style.display = 'grid';
          const gridSig = `grid:${markets.join(',')}`;
          const activeInGrid = document.activeElement && grid.contains(document.activeElement) && document.activeElement.tagName === 'SELECT';
          if (this._renderedVolGridSig !== gridSig && !activeInGrid) {
            this._renderedVolGridSig = gridSig;
            grid.innerHTML = markets.map((mkt, idx) => {
              const options = ACCU_VOLATILITIES.map(v => `<option value="${v.id}" ${v.id === mkt ? 'selected' : ''}>${esc(v.short)} (${esc(v.id)})</option>`).join('');
              return `
                <div class="accu-vol-card" data-vol-card-idx="${idx}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                    <b style="font-size:11.5px;color:#e2e8f0">${idx === 0 ? 'Gráfico #1 (Principal)' : `Gráfico #${idx + 1}`}</b>
                    <div style="display:flex;align-items:center;gap:6px">
                      <span data-vol-api="${idx}" style="font-size:10px;color:#94a3b8">⏳ A validar</span>
                      <button type="button" class="btn small" style="padding:2px 7px;font-size:10px" onclick="AccumulatorsEngine.focusMarketOnChart('${esc(mkt)}')">Focar</button>
                    </div>
                  </div>
                  <select class="hibrida-select" data-vol-select="${idx}" onchange="AccumulatorsEngine.changeMarketSlot(${idx}, this.value)">${options}</select>
                  <div style="display:flex;justify-content:space-between;font-size:11.5px;color:#cbd5e1;font-variant-numeric:tabular-nums">
                    <span>Spot: <b data-vol-spot="${idx}">—</b></span>
                    <span>Estab.: <b data-vol-stab="${idx}">—</b></span>
                  </div>
                  <canvas class="accu-mini-canvas" data-mini-chart-idx="${idx}" data-mini-chart-sym="${esc(mkt)}" height="92" onclick="AccumulatorsEngine.focusMarketOnChart('${esc(mkt)}')"></canvas>
                  <div class="accu-mini-lever" data-mini-lever-idx="${idx}"></div>
                  <div style="display:flex;justify-content:space-between;font-size:10.5px;color:#7d8b9d">
                    <span data-vol-spike="${idx}">Spike: —</span>
                    <span data-vol-risk="${idx}">Risco: —</span>
                    <b data-vol-winner="${idx}" style="color:#00d09c;display:none">🎯 SINAL</b>
                  </div>
                </div>
              `;
            }).join('');
          }
        }
      }

      this.updateVolatilityTelemetryOnly();
    }

    updateVolatilityTelemetryOnly() {
      const markets = this.getActiveMarketsList();
      const topBar = document.getElementById('accuTopVolBar');
      if (topBar) {
        if (markets.length === 1) {
          const mkt = markets[0];
          const snap = this.analyzeMarketSnapshot(mkt, this.growthRate);
          const cf = this.contractsForCache[mkt];
          const stabEl = topBar.querySelector('[data-top-stab]');
          const apiEl = topBar.querySelector('[data-top-api]');
          if (stabEl) {
            stabEl.textContent = `${snap.stabilityScore}/100`;
            stabEl.style.color = snap.stabilityScore >= 65 ? '#00d09c' : '#ffd166';
          }
          if (apiEl) {
            apiEl.textContent = cf?.supported === true ? 'ACCU API OK' : (cf?.supported === false ? 'Sem ACCU' : 'A validar');
            apiEl.style.color = cf?.supported === true ? '#00d09c' : (cf?.supported === false ? '#ff8ea0' : '#94a3b8');
          }
        } else {
          markets.forEach((mkt, idx) => {
            const snap = this.analyzeMarketSnapshot(mkt, this.growthRate);
            const tab = topBar.querySelector(`[data-top-tab-idx="${idx}"]`);
            const stabEl = topBar.querySelector(`[data-top-tab-stab="${idx}"]`);
            const winEl = topBar.querySelector(`[data-top-tab-win="${idx}"]`);
            if (tab) {
              tab.classList.toggle('is-active', mkt === this.primaryMarket);
              tab.classList.toggle('is-winner', this.winningMarketSlot === idx);
            }
            if (stabEl) {
              stabEl.textContent = `${snap.stabilityScore}%`;
              stabEl.style.color = snap.stabilityScore >= 65 ? '#00d09c' : '#ffd166';
            }
            if (winEl) {
              winEl.style.display = this.winningMarketSlot === idx ? 'inline' : 'none';
            }
          });
        }
      }

      const grid = document.getElementById('accuVolCardsGrid');
      if (grid && markets.length > 1 && this.volExpanded) {
        markets.forEach((mkt, idx) => {
          const card = grid.querySelector(`[data-vol-card-idx="${idx}"]`);
          if (!card) return;
          const snap = this.analyzeMarketSnapshot(mkt, this.growthRate);
          const cf = this.contractsForCache[mkt];
          const isWinner = this.winningMarketSlot === idx;
          card.classList.toggle('is-winner', isWinner);
          card.classList.toggle('is-primary', mkt === this.primaryMarket && !isWinner);

          const apiEl = card.querySelector(`[data-vol-api="${idx}"]`);
          if (apiEl) {
            if (cf?.supported === true) {
              apiEl.textContent = '✓ ACCU OK';
              apiEl.style.color = '#00d09c';
            } else if (cf?.supported === false) {
              apiEl.textContent = '✕ Sem ACCU';
              apiEl.style.color = '#ff8ea0';
            } else {
              apiEl.textContent = '⏳ A validar';
              apiEl.style.color = '#94a3b8';
            }
          }

          const spotEl = card.querySelector(`[data-vol-spot="${idx}"]`);
          if (spotEl) spotEl.textContent = snap.price ? this.formatSpotPrice(snap.price, mkt) : '—';

          const stabEl = card.querySelector(`[data-vol-stab="${idx}"]`);
          if (stabEl) {
            stabEl.textContent = `${snap.stabilityScore}/100`;
            stabEl.style.color = snap.stabilityScore >= 65 ? '#00d09c' : '#ffd166';
          }

          const leverEl = card.querySelector(`[data-mini-lever-idx="${idx}"]`);
          if (leverEl) {
            leverEl.innerHTML = this.buildLeverInnerHtml(mkt, true);
          }

          const spikeEl = card.querySelector(`[data-vol-spike="${idx}"]`);
          if (spikeEl) spikeEl.textContent = `Spike: ${snap.spikeRatio}x`;

          const riskEl = card.querySelector(`[data-vol-risk="${idx}"]`);
          if (riskEl) riskEl.textContent = `Risco: ${snap.breachRiskPct}%`;

          const winEl = card.querySelector(`[data-vol-winner="${idx}"]`);
          if (winEl) winEl.style.display = isWinner ? 'inline' : 'none';
        });
      }
    }

    renderModeAndControls() {
      const manBtn = document.getElementById('accuOpModeManualBtn');
      const autoBtn = document.getElementById('accuOpModeAutoBtn');
      const manBox = document.getElementById('accuManualControlsBox');
      const autoBox = document.getElementById('accuAutoControlsBox');

      if (manBtn) manBtn.className = `btn small ${this.operationMode === 'manual' ? 'primary' : ''}`;
      if (autoBtn) autoBtn.className = `btn small ${this.operationMode === 'auto' ? 'primary' : ''}`;
      if (manBox) manBox.style.display = this.operationMode === 'manual' ? 'block' : 'none';
      if (autoBox) autoBox.style.display = this.operationMode === 'auto' ? 'block' : 'none';

      const stakeIn = document.getElementById('accuStakeInput');
      if (stakeIn && document.activeElement !== stakeIn) stakeIn.value = Number(this.stake).toFixed(2);
      const tpIn = document.getElementById('accuTakeProfitInput');
      if (tpIn && document.activeElement !== tpIn) tpIn.value = Number(this.takeProfit || 0);

      // Sync risk inputs
      const rMap = {
        accuRiskMaxStake: this.riskConfig.maxStake,
        accuRiskMaxExp: this.riskConfig.maxExposure,
        accuRiskMaxSim: this.riskConfig.maxSimultaneous,
        accuRiskStopLoss: this.riskConfig.stopLoss,
        accuRiskStopWin: this.riskConfig.stopWin,
        accuRiskCooldown: this.riskConfig.cooldownTicks
      };
      Object.entries(rMap).forEach(([id, val]) => {
        const el = document.getElementById(id);
        if (el && document.activeElement !== el) el.value = val;
      });

      this.renderManualPanel();
      this.renderAutoPanel();
    }

    renderManualPanel() {
      const box = document.getElementById('accuManualControlsBox');
      if (!box) return;
      const openList = Object.values(this.openContracts);
      const activeOpen = openList[0] || null;
      const canSell = Boolean(activeOpen && activeOpen.isValidToSell);
      const q = this.livePreviewProposal;

      box.innerHTML = `
        <div class="accu-action-row">
          <button type="button" class="accu-btn-buy" onclick="AccumulatorsEngine.initiateManualBuy()">Comprar</button>
          ${activeOpen ? `<button type="button" class="accu-btn-sell" ${canSell ? '' : 'disabled'} onclick="AccumulatorsEngine.requestSellManualConfirm()">Vender (${fmtUsd(activeOpen.bidPrice)})</button>` : ''}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;font-size:11.5px;color:#8b99ab">
          <span>
            ${q && q.market === this.primaryMarket
              ? `${q.isRealQuote ? '🌐 Deriv API' : '🎮 Prévia'}: Barreiras [${q.lowBarrier ?? '—'} .. ${q.highBarrier ?? '—'}] · Máx. ${q.maxTicks}t · Retorno ${fmtUsd(q.maxPayout)}`
              : `Pronto para cotação instantânea ao clicar Comprar.`}
          </span>
          <button type="button" class="btn small" onclick="AccumulatorsEngine.refreshProposalPreview(false)">🔍 Cotação</button>
        </div>
        ${activeOpen && !canSell ? `<small style="display:block;color:#ffd166;margin-top:4px">⏳ Aguardando elegibilidade de venda antecipada (is_valid_to_sell) da Deriv...</small>` : ''}
      `;
    }

    renderAutoPanel() {
      const box = document.getElementById('accuAutoControlsBox');
      if (!box) return;
      const active = this.getActiveStrategy();
      const opts = this.library.map(s => `<option value="${esc(s.id)}" ${s.id === this.activeStrategyId ? 'selected' : ''}>${esc(s.name)} (${s.volatilityCount === 1 ? '1 Vol' : `${s.volatilityCount} Vols`})</option>`).join('');

      const avHtml = (active && window.KaizenRobotImages)
        ? window.KaizenRobotImages.avatarHtml(active.id, active.name, 36)
        : '';
      const imgBtn = (active && window.KaizenRobotImages)
        ? window.KaizenRobotImages.pickerButtonHtml(active.id, active.name, 'Imagem')
        : '';

      box.innerHTML = `
        <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          ${avHtml ? `<div style="display:flex;align-items:center;gap:6px;padding-bottom:2px">${avHtml}</div>` : ''}
          <div class="field" style="flex:1;min-width:210px">
            <label>Estratégia KAIZÉN ACCU</label>
            <select id="accuActiveStrategySelect" onchange="AccumulatorsEngine.selectStrategy(this.value)">${opts}</select>
          </div>
          ${imgBtn ? `<div style="padding-bottom:4px">${imgBtn}</div>` : ''}
          <button type="button" id="accuAutoStartStopBtn" class="btn ${this.running ? 'danger' : 'primary'}" style="min-height:40px;font-weight:900;padding:0 18px" onclick="AccumulatorsEngine.toggleAuto()">
            ${this.running ? '■ PARAR IA' : '▶ START IA ACCU'}
          </button>
          <button type="button" class="btn" style="min-height:40px" onclick="AccumulatorsEngine.openAccuScannerShortcut()">🔍 Scanner</button>
          <button type="button" class="btn" style="min-height:40px" onclick="AccumulatorsEngine.switchSubTab('kaizen')">🧠 Gerir</button>
        </div>
        ${active ? `<div style="font-size:11.5px;color:#94a3b8;margin-top:6px;display:flex;align-items:center;gap:6px"><span><b>${esc(active.name)}</b> (${active.volatilityCount} vol.) — ${esc(active.description)}</span></div>` : ''}
      `;
    }

    renderActiveContractsPanel() {
      const el = document.getElementById('accuActiveContractsBox');
      if (!el) return;
      const list = Object.values(this.openContracts);
      if (!list.length) {
        el.innerHTML = `<div class="notice">Sem contratos ACCU abertos no momento.</div>`;
        return;
      }
      el.innerHTML = list.map(c => `
        <div style="background:#12171e;border:1px solid ${c.profit >= 0 ? '#185441' : '#53202c'};border-radius:10px;padding:10px;margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <b>${esc(c.market)} · ${Math.round(c.growthRate * 100)}% (${esc(c.mode.toUpperCase())})</b>
            <span style="font-size:11px;color:#94a3b8;font-variant-numeric:tabular-nums">${c.tickCount}/${c.maxTicks} ticks</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11.5px;margin-top:6px;color:#cdeee4;font-variant-numeric:tabular-nums">
            <span>Stake: <b>${fmtUsd(c.stake)}</b></span>
            <span>Valor Atual: <b style="color:#4eb3ff">${fmtUsd(c.bidPrice)}</b></span>
            <span>P/L Potencial: <b style="color:${c.profit >= 0 ? '#00d09c' : '#ff5570'}">${fmtSignedUsd(c.profit)} (${c.profitPct.toFixed(1)}%)</b></span>
            <span>Entrada: <b>${c.entrySpot ? this.formatSpotPrice(c.entrySpot, c.market) : '—'}</b></span>
            <span>Barreira Sup.: <b style="color:#00d09c">${c.highBarrier != null ? this.formatSpotPrice(c.highBarrier, c.market) : '—'}</b></span>
            <span>Barreira Inf.: <b style="color:#ff8ea0">${c.lowBarrier != null ? this.formatSpotPrice(c.lowBarrier, c.market) : '—'}</b></span>
          </div>
          <button type="button" class="btn small" style="width:100%;margin-top:8px;background:#f59e0b;color:#120b02;border:0;font-weight:800" ${c.isValidToSell ? '' : 'disabled'} onclick="AccumulatorsEngine.requestSellManualConfirm('${esc(c.contractId)}')">
            ${c.isValidToSell ? `Vender / Cash-Out (${fmtUsd(c.bidPrice)})` : 'Aguardando permissão de venda Deriv'}
          </button>
        </div>
      `).join('');
    }

    renderDialogBox() {
      const feed = document.getElementById('accuDialogFeed');
      const toggleBtn = document.getElementById('accuDialogToggleBtn');
      if (toggleBtn) {
        toggleBtn.textContent = this.dialogExpanded ? '⤡ Encurtar' : '⤢ Estender';
      }
      if (!feed) return;
      feed.classList.toggle('expanded', this.dialogExpanded);
      const items = this.dialogMessages.filter(m => {
        if (this.dialogFilter === 'trades') return ['COMPRA', 'VENDA', 'WIN', 'LOSS', 'PROPOSTA'].includes(m.tag);
        if (this.dialogFilter === 'rejects') return ['RECUSA', 'RISCO', 'RECONCILIACAO'].includes(m.tag);
        return true;
      });
      if (!items.length) {
        feed.innerHTML = `<div style="font-size:11.5px;color:#7d8b9d;padding:4px 2px">Diário pronto. Análises, cotações, compras e vendas aparecem aqui.</div>`;
        return;
      }
      const visibleItems = this.dialogExpanded ? items : items.slice(0, 2);
      feed.innerHTML = visibleItems.map(m => `
        <div class="accu-dlg-item">
          <span style="color:#4eb3ff;font-family:monospace;font-size:10px;flex-shrink:0">${esc(m.time)}</span>
          <span class="accu-dlg-tag ${m.tag.toLowerCase()}">${esc(m.tag)}</span>
          <div style="min-width:0">
            <b style="color:#f1f5f9;font-size:11px">${esc(m.strategy)} · ${esc(m.market)}</b>
            <div style="color:#94a3b8">${esc(m.message)}</div>
          </div>
        </div>
      `).join('');
    }

    renderHistoryTable() {
      const body = document.getElementById('accuHistoryBody');
      if (!body) return;
      if (!this.history.length) {
        body.innerHTML = `<tr><td colspan="9" style="text-align:center;color:#78908a">Nenhuma operação ACCU encerrada ainda.</td></tr>`;
        return;
      }
      body.innerHTML = this.history.map(tr => `
        <tr>
          <td>${esc(tr.time)}</td>
          <td>${esc(String(tr.mode || 'simulado').toUpperCase())}</td>
          <td><b>${esc(tr.market)}</b></td>
          <td>${esc(tr.strategyName)}</td>
          <td>${Math.round(Number(tr.growthRate || 0.02) * 100)}%</td>
          <td>${fmtUsd(tr.stake)}</td>
          <td>${tr.ticks}</td>
          <td>${esc(tr.exitReason)}</td>
          <td class="${tr.profit >= 0 ? 'profit' : 'loss'}"><b>${fmtSignedUsd(tr.profit)}</b></td>
        </tr>
      `).join('');
    }

    // --------------------------------------------------------------------------
    // KAIZÉN ACCU STUDIO (CARTÕES RETRÁTEIS, SCANNER ACCU, BIBLIOTECA, IA, EDITOR)
    // --------------------------------------------------------------------------
    renderKaizenScannerHtml() {
      const st = this.scannerState;
      const top = st.results[0] || null;
      const rows = st.results.slice(0, 15).map((r, idx) => `
        <tr>
          <td><b>#${idx + 1}</b></td>
          <td>${esc(r.strategyName)}</td>
          <td><b>${esc(r.market)}</b></td>
          <td>${esc(r.windowLabel)}</td>
          <td>${r.trades}</td>
          <td class="${r.winRate >= 55 ? 'profit' : 'loss'}"><b>${r.winRate}%</b></td>
          <td>${r.avgTicks}t</td>
          <td class="${r.netProfit >= 0 ? 'profit' : 'loss'}"><b>${fmtSignedUsd(r.netProfit)}</b></td>
          <td><button type="button" class="btn small primary" onclick="AccumulatorsEngine.useScannerResult(${idx})">⚡ Utilizar</button></td>
        </tr>
      `).join('');

      return `
        <div class="accu-kaizen-card-head">
          <b style="font-size:14px;color:#7dd3fc">🔍 Scanner Exclusivo ACCUMULATORS</b>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <button type="button" class="btn small" onclick="AccumulatorsEngine.toggleKaizenCard('scanner')">${this.kaizenCollapsed.scanner ? '⤢ Estender' : '⤡ Encurtar'}</button>
          </div>
        </div>
        ${this.kaizenCollapsed.scanner ? `
          <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">${esc(st.statusText)}</div>
        ` : `
          <p style="font-size:11.5px;color:#94a3b8;margin:6px 0 8px">Analisa exclusivamente as suas estratégias <b>ACCU</b> nas 10 volatilidades Deriv (sem misturar com Dígitos).</p>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <select class="hibrida-select" onchange="AccumulatorsEngine.setScannerWindowMode(this.value)">
              <option value="all" ${st.windowMode === 'all' ? 'selected' : ''}>Todas as Janelas (1m · 3m · 6m)</option>
              <option value="60" ${st.windowMode === '60' ? 'selected' : ''}>Curta (60 ticks ~1m)</option>
              <option value="180" ${st.windowMode === '180' ? 'selected' : ''}>Média (180 ticks ~3m)</option>
              <option value="350" ${st.windowMode === '350' ? 'selected' : ''}>Longa (350 ticks ~6m)</option>
            </select>
            ${st.running
              ? `<button type="button" class="btn small danger" onclick="AccumulatorsEngine.stopAccuScanner()">■ Parar Scanner</button>`
              : `<button type="button" class="btn small primary" onclick="AccumulatorsEngine.startAccuScanner()">▶ Iniciar Scanner ACCU</button>`
            }
            <button type="button" class="btn small" ${st.running ? 'disabled' : ''} onclick="AccumulatorsEngine.clearAccuScanner()">↺ Limpar</button>
          </div>
          <div class="notice" style="margin-top:8px;font-size:11.5px">${esc(st.statusText)}</div>
          ${top ? `
            <div class="notice ok" style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div style="font-size:12px">
                🏆 <b>Recomendação ACCU:</b> ${esc(top.strategyName)} em <b>${esc(top.market)}</b> (${esc(top.windowLabel)}) · WR <b>${top.winRate}%</b> · Média <b>${top.avgTicks}t</b> · P/L <b>${fmtSignedUsd(top.netProfit)}</b>
              </div>
              <button type="button" class="btn small primary" onclick="AccumulatorsEngine.useScannerResult(0)">⚡ Utilizar</button>
            </div>
          ` : ''}
          ${st.results.length ? `
            <div class="tablewrap" style="max-height:240px;margin-top:8px">
              <table>
                <thead><tr><th>#</th><th>Estratégia ACCU</th><th>Mercado</th><th>Janela</th><th>Ordens</th><th>Win Rate</th><th>Média</th><th>P/L</th><th>Ação</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          ` : ''}
        `}
      `;
    }

    renderKaizenScannerBlock() {
      const card = document.getElementById('accuKaizenScannerCard');
      if (card) card.innerHTML = this.renderKaizenScannerHtml();
    }

    renderKaizenStudio() {
      const host = document.getElementById('accuKaizenView');
      if (!host) return;
      const editTarget = this.editingStrategyId ? this.library.find(s => s.id === this.editingStrategyId) : null;
      const defaultCode = editTarget?.js_code || getBuiltInAccuStrategies()[0].js_code;
      const volOptsAi = [1, 2, 3, 4, 5, 6].map(n => `<option value="${n}">${n} ${n === 1 ? 'Volatilidade (1 Gráfico)' : `Volatilidades (${n} Gráficos)`}</option>`).join('');
      const volOptsEdit = [1, 2, 3, 4, 5, 6].map(n => `<option value="${n}" ${(editTarget?.volatilityCount || 1) === n ? 'selected' : ''}>${n} ${n === 1 ? 'Volatilidade (1 Gráfico)' : `Volatilidades (${n} Gráficos)`}</option>`).join('');

      host.innerHTML = `
        <div class="accu-kaizen-grid">
          <div style="display:flex;flex-direction:column;gap:14px">
            <div class="accu-panel-card" id="accuKaizenScannerCard">
              ${this.renderKaizenScannerHtml()}
            </div>

            <div class="accu-panel-card">
              <div class="accu-kaizen-card-head" style="margin-bottom:${this.kaizenCollapsed.library ? '0' : '10px'}">
                <b style="font-size:14px;color:#e8fff6">📚 Biblioteca KAIZÉN ACCUMULATORS (${this.library.length})</b>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                  <label class="btn small" style="cursor:pointer">📥 Importar JSON<input type="file" accept=".json" style="display:none" onchange="AccumulatorsEngine.handleImportFile(this)"></label>
                  <button type="button" class="btn small" onclick="AccumulatorsEngine.toggleKaizenCard('library')">${this.kaizenCollapsed.library ? '⤢ Estender' : '⤡ Encurtar'}</button>
                </div>
              </div>
              ${this.kaizenCollapsed.library ? `
                <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">Ativa: <b>${esc(this.getActiveStrategy()?.name || 'Nenhuma')}</b> (${this.library.length} estratégias isoladas ACCU).</div>
              ` : `
                <div style="display:flex;flex-direction:column;gap:10px">
                  ${this.library.map(s => `
                    <div class="accu-lib-item ${s.id === this.activeStrategyId ? 'active' : ''}">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                        <div>
                          <b style="color:#e8fff6;font-size:13.5px">${s.aiGenerated ? '✨ ' : ''}${esc(s.name)}</b>
                          <span class="tag" style="margin-left:6px">${s.volatilityCount === 1 ? '1 Gráfico' : `${s.volatilityCount} Gráficos`}</span>
                          <span class="tag">${esc(s.version || 'v1.0')}</span>
                        </div>
                        <span style="font-size:11px;color:#7dd3fc">Taxa ${Math.round((s.growthRate || 0.02) * 100)}% · TP +${s.takeProfitPct || 18}%</span>
                      </div>
                      <div style="font-size:12px;color:#9eb6af">${esc(s.description)}</div>
                      ${s.lastBacktest ? `<div class="notice ok" style="font-size:11px">Último Backtest (${esc(s.lastBacktest.market)}): ${s.lastBacktest.trades} ordens · ${s.lastBacktest.winRate}% acerto · Média ${s.lastBacktest.avgTicks} ticks · P/L ${fmtSignedUsd(s.lastBacktest.netProfit)}</div>` : ''}
                      <div style="display:flex;gap:6px;flex-wrap:wrap">
                        <button type="button" class="btn small primary" onclick="AccumulatorsEngine.useStrategyInTerminal('${esc(s.id)}')">▶ Usar no Terminal</button>
                        <button type="button" class="btn small" onclick="AccumulatorsEngine.runBacktestForStrategy('${esc(s.id)}')">🧪 Backtest (${esc(this.primaryMarket)})</button>
                        <button type="button" class="btn small" onclick="AccumulatorsEngine.startEditStrategy('${esc(s.id)}')">✏ Editar</button>
                        <button type="button" class="btn small" onclick="AccumulatorsEngine.exportStrategyJson('${esc(s.id)}')">⬇ Exportar</button>
                        ${!s.builtIn ? `<button type="button" class="btn small danger" onclick="AccumulatorsEngine.deleteStrategy('${esc(s.id)}')">🗑 Remover</button>` : ''}
                      </div>
                    </div>
                  `).join('')}
                </div>
                ${this.trash.length ? `
                  <details style="margin-top:12px"><summary style="cursor:pointer;font-size:12px;color:#ff8ea0">🗑 Lixeira ACCU (${this.trash.length})</summary>
                    <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px">
                      ${this.trash.map(t => `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px"><span>${esc(t.name)}</span><button type="button" class="btn small" onclick="AccumulatorsEngine.restoreStrategy('${esc(t.id)}')">↺ Restaurar</button></div>`).join('')}
                    </div>
                  </details>` : ''}
              `}
            </div>

            <div class="accu-panel-card" id="accuBacktestOutput">
              <div class="accu-kaizen-card-head">
                <b style="font-size:13.5px;color:#f1f5f9">🧪 Backtest / Simulação ACCU</b>
                <button type="button" class="btn small" onclick="AccumulatorsEngine.toggleKaizenCard('backtest')">${this.kaizenCollapsed.backtest ? '⤢ Estender' : '⤡ Encurtar'}</button>
              </div>
              <div id="accuBacktestBody" style="margin-top:8px;${this.kaizenCollapsed.backtest ? 'display:none' : ''}">${this.renderBacktestReportHtml(this.lastBacktestReport)}</div>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:14px">
            <div class="accu-panel-card">
              <div class="accu-kaizen-card-head">
                <b style="font-size:14px;color:#e9d5ff">✨ Criar Estratégia ACCU com KAIZÉN IA</b>
                <button type="button" class="btn small" onclick="AccumulatorsEngine.toggleKaizenCard('ai')">${this.kaizenCollapsed.ai ? '⤢ Estender' : '⤡ Encurtar'}</button>
              </div>
              ${this.kaizenCollapsed.ai ? `
                <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">Gera estratégias exclusivas para <b>ACCU</b> com suporte de <b>1 até 6 gráficos/volatilidades</b>.</div>
              ` : `
                <p style="font-size:11.5px;color:#9eb6af;margin:6px 0 10px">Gera exclusivamente estratégias para <b>Deriv Accumulators (ACCU)</b>. Nunca gera contratos de dígitos.</p>
                <textarea id="accuAiPromptInput" style="min-height:92px" placeholder="Ex.: Analisa 4 volatilidades em simultâneo, escolhe apenas mercados sem picos recentes e fecha automaticamente ao atingir 20% de lucro acumulado..."></textarea>
                <div class="row" style="margin-top:8px">
                  <div class="field"><label>Volatilidades / Gráficos (1–6)</label><select id="accuAiVolCount">${volOptsAi}</select></div>
                  <div class="field"><label>Taxa Base</label><select id="accuAiGrowthRate"><option value="0.01">1%</option><option value="0.02" selected>2%</option><option value="0.03">3%</option><option value="0.04">4%</option><option value="0.05">5%</option></select></div>
                  <div class="field"><label>Stake Base ($)</label><input id="accuAiBaseStake" type="number" min="0.35" step="0.05" value="${this.stake.toFixed(2)}"></div>
                </div>
                <div class="actions">
                  <button type="button" class="btn primary" onclick="AccumulatorsEngine.generateStrategyWithAi()">✨ Gerar com KAIZÉN ACCU</button>
                </div>
                <div id="accuAiFeedback" style="margin-top:8px"></div>
                <div id="accuAiPreviewBox" style="margin-top:8px"></div>
              `}
            </div>

            <div class="accu-panel-card" id="accuManualEditorBox">
              <div class="accu-kaizen-card-head">
                <b style="font-size:14px;color:#e8fff6">${editTarget ? `✏ Editando: ${esc(editTarget.name)}` : '🛠 Criar / Editar Estratégia ACCU Manualmente'}</b>
                <button type="button" class="btn small" onclick="AccumulatorsEngine.toggleKaizenCard('editor')">${this.kaizenCollapsed.editor ? '⤢ Estender' : '⤡ Encurtar'}</button>
              </div>
              ${this.kaizenCollapsed.editor ? `
                <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">Editor manual JS ACCU (<code>evaluateMarket</code> / <code>shouldSell</code>) com até 6 gráficos simultâneos.</div>
              ` : `
                <div class="row" style="margin-top:10px">
                  <div class="field"><label>Nome</label><input id="accuEditName" value="${esc(editTarget?.name || '')}" placeholder="Ex.: ACCU Conservadora V10"></div>
                  <div class="field"><label>Volatilidades (1–6)</label><select id="accuEditVolCount">${volOptsEdit}</select></div>
                  <div class="field"><label>Taxa</label><select id="accuEditGrowthRate">
                    ${[0.01, 0.02, 0.03, 0.04, 0.05].map(r => `<option value="${r}" ${Number(editTarget?.growthRate || 0.02) === r ? 'selected' : ''}>${Math.round(r * 100)}%</option>`).join('')}
                  </select></div>
                </div>
                <div class="row" style="margin-top:8px">
                  <div class="field"><label>Stake ($)</label><input id="accuEditStake" type="number" min="0.35" step="0.05" value="${Number(editTarget?.stake || 1).toFixed(2)}"></div>
                  <div class="field"><label>Take Profit (%)</label><input id="accuEditTpPct" type="number" min="2" step="1" value="${Number(editTarget?.takeProfitPct || 18)}"></div>
                  <div class="field"><label>Máx. Ticks</label><input id="accuEditMaxTicks" type="number" min="3" max="100" value="${Number(editTarget?.maxTicks || 20)}"></div>
                </div>
                <div class="field" style="margin-top:8px"><label>Descrição</label><input id="accuEditDesc" value="${esc(editTarget?.description || '')}"></div>
                <div class="field" style="margin-top:8px"><label>Código JavaScript ACCU (evaluateMarket / shouldSell)</label><textarea id="accuEditCode" spellcheck="false" style="min-height:210px">${esc(defaultCode)}</textarea></div>
                <div class="actions">
                  <button type="button" class="btn primary" onclick="AccumulatorsEngine.saveEditedStrategyFromForm()">💾 Guardar Estratégia ACCU</button>
                  ${editTarget ? `<button type="button" class="btn ghost" onclick="AccumulatorsEngine.cancelEditStrategy()">Cancelar Edição</button>` : ''}
                </div>
              `}
            </div>
          </div>
        </div>
      `;
      if (!this.kaizenCollapsed.ai) this.renderKaizenAiPreview();
    }

    renderBacktestReportHtml(rep) {
      if (!rep) {
        return `<b>🧪 Backtest / Simulação ACCU</b><p style="font-size:12px;color:#78908a;margin:6px 0 0">Clique em <b>🧪 Backtest</b> em qualquer estratégia para simular sobre ticks reais recentes da Deriv sem fabricar resultados.</p>`;
      }
      return `
        <b>🧪 Resultado Real de Backtest — ${esc(rep.strategyName)} (${esc(rep.market)})</b>
        <div class="metric-grid" style="margin-top:10px">
          <div class="metric"><span class="label">Entradas</span><b>${rep.trades}</b></div>
          <div class="metric"><span class="label">Win Rate</span><b class="${rep.winRate >= 50 ? 'profit' : 'loss'}">${rep.winRate}%</b></div>
          <div class="metric"><span class="label">Média Ticks</span><b>${rep.avgTicks}</b></div>
          <div class="metric"><span class="label">P/L Simulado</span><b class="${rep.netProfit >= 0 ? 'profit' : 'loss'}">${fmtSignedUsd(rep.netProfit)}</b></div>
        </div>
        <small style="display:block;color:#78908a;margin-top:8px">Ticks reais analisados: ${rep.ticksAnalyzed} · Recusas por filtro: ${rep.rejections} · Drawdown máx.: ${fmtUsd(rep.maxDrawdown)} · Taxa testada: ${Math.round(rep.growthRate * 100)}%.</small>
      `;
    }

    renderKaizenAiPreview() {
      const box = document.getElementById('accuAiPreviewBox');
      if (!box) return;
      const g = this.lastAiGenerated;
      if (!g) {
        box.innerHTML = '';
        return;
      }
      box.innerHTML = `
        <div class="notice ok">
          <b>${esc(g.strategy_name)}</b> (${g.volatilityCount} vol. · Taxa ${Math.round((g.growthRate || 0.02) * 100)}% · TP ${g.takeProfitPct}%)<br>
          <small>${esc(g.analysis || g.description)}</small>
          <div class="actions" style="margin-top:8px">
            <button type="button" class="btn small primary" onclick="AccumulatorsEngine.saveGeneratedAiStrategy()">💾 Guardar na Biblioteca ACCU</button>
          </div>
        </div>
      `;
    }

    renderManualConfirmModal() {
      const host = document.getElementById('accuConfirmModalHost');
      if (!host) return;
      const q = this.pendingManualConfirm;
      if (!q) {
        if (!this.pendingSellConfirmId && !this.pendingRealAuthModal) host.innerHTML = '';
        return;
      }
      const mode = this.getAccountMode();
      host.innerHTML = `
        <div class="modal show">
          <div class="modalbox" style="max-width:480px">
            <div class="modalhead">
              <b>🟢 Confirmar Ordem BUY — ACCUMULATORS (${mode.toUpperCase()})</b>
              <button type="button" class="close" onclick="AccumulatorsEngine.cancelManualBuy()">×</button>
            </div>
            <div class="notice ${mode === 'real' ? 'warn' : 'ok'}">
              ${mode === 'real' ? '<b>ATENÇÃO — MODO REAL DERIV:</b> esta compra debitará saldo real/demo conectado na Deriv.' : '<b>Modo Simulado:</b> operação virtual na banca de simulação ACCU.'}
            </div>
            <div style="margin-top:12px;display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12.5px">
              <div>Mercado: <b>${esc(q.market)}</b></div>
              <div>Taxa: <b>${Math.round(q.growthRate * 100)}% / tick</b></div>
              <div>Stake: <b>${fmtUsd(q.stake)}</b></div>
              <div>Take Profit: <b>${q.takeProfit > 0 ? fmtUsd(q.takeProfit) : 'Manual / Sem limite'}</b></div>
              <div>Barreira Superior: <b style="color:#00f5a0">${q.highBarrier != null ? q.highBarrier.toFixed(4) : '—'}</b></div>
              <div>Barreira Inferior: <b style="color:#ff8ea0">${q.lowBarrier != null ? q.lowBarrier.toFixed(4) : '—'}</b></div>
              <div>Máx. Ticks: <b>${q.maxTicks}</b></div>
              <div>Retorno Máx.: <b>${fmtUsd(q.maxPayout)}</b></div>
            </div>
            <div class="actions" style="margin-top:14px;justify-content:flex-end">
              <button type="button" class="btn ghost" onclick="AccumulatorsEngine.cancelManualBuy()">Cancelar</button>
              <button type="button" class="btn primary" onclick="AccumulatorsEngine.confirmManualBuy()">✓ Confirmar Compra</button>
            </div>
          </div>
        </div>
      `;
    }

    renderSellConfirmModal() {
      const host = document.getElementById('accuConfirmModalHost');
      if (!host) return;
      const cid = this.pendingSellConfirmId;
      if (!cid) {
        if (!this.pendingManualConfirm && !this.pendingRealAuthModal) host.innerHTML = '';
        return;
      }
      const c = this.openContracts[String(cid)];
      if (!c) {
        this.pendingSellConfirmId = null;
        host.innerHTML = '';
        return;
      }
      host.innerHTML = `
        <div class="modal show">
          <div class="modalbox" style="max-width:440px">
            <div class="modalhead">
              <b>🟠 Confirmar Venda Antecipada (SELL ACCU)</b>
              <button type="button" class="close" onclick="AccumulatorsEngine.cancelManualSell()">×</button>
            </div>
            <div style="font-size:13px;line-height:1.6">
              <div>Contrato: <b>#${esc(c.contractId)}</b> (${esc(c.market)})</div>
              <div>Ticks acumulados: <b>${c.tickCount}</b></div>
              <div>Valor acumulado atual (Bid): <b style="color:#38bdf8">${fmtUsd(c.bidPrice)}</b></div>
              <div>Lucro/Prejuízo estimado ao fechar: <b style="color:${c.profit >= 0 ? '#00f5a0' : '#ff5570'}">${fmtSignedUsd(c.profit)}</b></div>
            </div>
            <div class="actions" style="margin-top:14px;justify-content:flex-end">
              <button type="button" class="btn ghost" onclick="AccumulatorsEngine.cancelManualSell()">Manter Aberto</button>
              <button type="button" class="btn primary" onclick="AccumulatorsEngine.confirmManualSell()">✓ Vender Agora</button>
            </div>
          </div>
        </div>
      `;
    }

    renderRealAuthModal() {
      const host = document.getElementById('accuConfirmModalHost');
      if (!host) return;
      if (!this.pendingRealAuthModal) {
        if (!this.pendingManualConfirm && !this.pendingSellConfirmId) host.innerHTML = '';
        return;
      }
      const strat = this.getActiveStrategy();
      const gw = window.DerivCentralExecutionGateway;
      const auth = gw?.getAuthStatus?.();
      host.innerHTML = `
        <div class="modal show">
          <div class="modalbox" style="max-width:480px">
            <div class="modalhead">
              <b>⚡ Autorização Explícita — Modo IA REAL (ACCUMULATORS)</b>
              <button type="button" class="close" onclick="AccumulatorsEngine.cancelRealAutoStart()">×</button>
            </div>
            <div class="notice warn">
              Está prestes a autorizar ordens <b>REAIS</b> na conta <b>${esc(auth?.loginid || 'Deriv')}</b> (${esc(auth?.accountType?.toUpperCase() || '')}) utilizando a estratégia <b>${esc(strat?.name || '')}</b>.
            </div>
            <div style="margin-top:10px;font-size:12.5px;line-height:1.6">
              <div>• Stake por entrada: <b>${fmtUsd(this.stake)}</b> · Taxa: <b>${Math.round(this.growthRate * 100)}%</b></div>
              <div>• Stop Loss Sessão: <b>${fmtUsd(this.riskConfig.stopLoss)}</b> · Meta Lucro: <b>${fmtUsd(this.riskConfig.stopWin)}</b></div>
              <div>• Exposição Máxima: <b>${fmtUsd(this.riskConfig.maxExposure)}</b></div>
            </div>
            <div class="actions" style="margin-top:14px;justify-content:flex-end">
              <button type="button" class="btn ghost" onclick="AccumulatorsEngine.cancelRealAutoStart()">Cancelar</button>
              <button type="button" class="btn primary" onclick="AccumulatorsEngine.confirmRealAutoStart()">⚡ Autorizar e Iniciar</button>
            </div>
          </div>
        </div>
      `;
    }

    // --------------------------------------------------------------------------
    // HANDLERS DE CONTROLO DA UI
    // --------------------------------------------------------------------------
    switchSubTab(tab) {
      this.activeSubTab = tab === 'kaizen' ? 'kaizen' : 'terminal';
      const term = document.getElementById('accuTerminalView');
      const kzn = document.getElementById('accuKaizenView');
      if (term) term.style.display = this.activeSubTab === 'terminal' ? 'block' : 'none';
      if (kzn) kzn.style.display = this.activeSubTab === 'kaizen' ? 'block' : 'none';
      this.renderHeaderBar();
      if (this.activeSubTab === 'kaizen') this.renderKaizenStudio();
      else this.scheduleChartDraw();
    }

    openAccuScannerShortcut() {
      this.kaizenCollapsed.scanner = false;
      this.switchSubTab('kaizen');
      setTimeout(() => {
        const el = document.getElementById('accuKaizenScannerCard');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }

    toggleKaizenCard(key) {
      if (!key) return;
      this.kaizenCollapsed[key] = !this.kaizenCollapsed[key];
      this.renderKaizenStudio();
    }

    setOperationMode(mode) {
      if (this.running && mode !== 'auto') {
        this.stopAuto('Alternado para modo manual');
      }
      this.operationMode = mode === 'auto' ? 'auto' : 'manual';
      if (this.operationMode === 'auto' && this.getRequiredVolatilityCount() > 1) {
        this.volExpanded = true;
      }
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.renderAll();
      this.scheduleChartDraw();
    }

    changeMarketSlot(slotIdx, symbol) {
      this.selectedMarkets[slotIdx] = symbol;
      if (slotIdx === 0) {
        this.primaryMarket = symbol;
        this.livePreviewProposal = null;
        this.chartPanOffset = 0;
      }
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
    }

    focusMarketOnChart(symbol) {
      if (!symbol) return;
      this.primaryMarket = symbol;
      this.livePreviewProposal = null;
      this.chartPanOffset = 0;
      this.syncFeedSubscriptions();
      this.scheduleQuotePreviewRefresh();
      this.renderAll();
      this.scheduleChartDraw();
    }

    toggleVolExpanded() {
      this.volExpanded = !this.volExpanded;
      this.renderVolatilityCards();
      this.scheduleChartDraw();
    }

    toggleDialogExpanded() {
      this.dialogExpanded = !this.dialogExpanded;
      this.renderDialogBox();
    }

    toggleStatsBar() {
      this.statsBarExpanded = !this.statsBarExpanded;
      this.renderProximityLeverCard();
    }

    toggleChartExpanded() {
      this.chartExpanded = !this.chartExpanded;
      this.renderLiveReadouts();
      setTimeout(() => this.scheduleChartDraw(), 200);
    }

    setGrowthRate(val) {
      const r = Number(val);
      if (r > 0 && r <= 0.05) {
        this.growthRate = r;
        this.livePreviewProposal = null;
        this.persistWorkspace();
        this.scheduleQuotePreviewRefresh();
        this.renderLiveReadouts();
        this.scheduleChartDraw();
      }
    }

    setStake(val) {
      this.stake = Math.max(0.35, Number(val) || 0.35);
      this.persistWorkspace();
      this.renderFinancialCards();
    }

    setTakeProfit(val) {
      this.takeProfit = Math.max(0, Number(val) || 0);
      this.persistWorkspace();
      this.renderFinancialCards();
    }

    updateRiskConfig() {
      this.riskConfig.maxStake = Math.max(0.35, Number(document.getElementById('accuRiskMaxStake')?.value || 10));
      this.riskConfig.maxExposure = Math.max(0.35, Number(document.getElementById('accuRiskMaxExp')?.value || 20));
      this.riskConfig.maxSimultaneous = Math.min(3, Math.max(1, parseInt(document.getElementById('accuRiskMaxSim')?.value || '1', 10) || 1));
      this.riskConfig.stopLoss = Math.max(0, Number(document.getElementById('accuRiskStopLoss')?.value || 0));
      this.riskConfig.stopWin = Math.max(0, Number(document.getElementById('accuRiskStopWin')?.value || 0));
      this.riskConfig.cooldownTicks = Math.max(0, parseInt(document.getElementById('accuRiskCooldown')?.value || '3', 10) || 0);
      this.persistWorkspace();
    }

    selectStrategy(id) {
      this.activeStrategyId = id;
      const s = this.getActiveStrategy();
      if (s) {
        if (s.growthRate) this.growthRate = s.growthRate;
        if (s.stake) this.stake = s.stake;
        if (Number(s.volatilityCount || 1) > 1) {
          this.volExpanded = true;
        }
      }
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      // NUNCA inicia execução automaticamente ao selecionar estratégia!
      if (s) {
        this.pushDialog('ANALISE', s.name, this.getActiveMarketsList().join(', '), `Estratégia selecionada (aguardando autorização START).`);
      }
    }

    cancelEditStrategy() {
      this.editingStrategyId = null;
      this.renderKaizenStudio();
    }

    handleImportFile(inputEl) {
      const file = inputEl?.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        this.importStrategyFromJsonText(String(reader.result || ''));
        inputEl.value = '';
      };
      reader.readAsText(file);
    }

    setChartMode(m) {
      this.chartMode = ['deriv', 'candle', 'heikin'].includes(m) ? m : (m === 'line' ? 'deriv' : 'candle');
      this.chartPanOffset = 0;
      this.persistWorkspace();
      this.renderLiveReadouts();
      this.scheduleChartDraw();
    }

    setCandleTicks(n) {
      this.candleTicks = Math.max(2, parseInt(n, 10) || 5);
      this.chartPanOffset = 0;
      this.persistWorkspace();
      this.scheduleChartDraw();
    }

    toggleIndicator(key, enabled) {
      this.indicators[key] = Boolean(enabled);
      this.scheduleChartDraw();
    }

    zoomChart(factor) {
      this.chartZoom = clamp(+(this.chartZoom * factor).toFixed(2), 0.5, 3.5);
      this.scheduleChartDraw();
    }

    resetChartView() {
      this.chartZoom = 1;
      this.chartPanOffset = 0;
      this.scheduleChartDraw();
    }

    setDialogFilter(f) {
      this.dialogFilter = f;
      this.renderDialogBox();
    }
  }

  window.AccumulatorsEngine = new AccumulatorsEngineClass();
})(window);
