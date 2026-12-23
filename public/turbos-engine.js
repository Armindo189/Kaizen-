/**
 * ============================================================================
 * DERIV TURBOS ENGINE (TURBOSLONG / TURBOSSHORT) — DERIV PRO BOT
 * - Mercado independente e isolado de DIGITS e ACCUMULATORS
 * - Reutiliza conta unificada, WebSocket autenticado e DerivCentralExecutionGateway
 * - Gráficos Deriv / Velas / Heikin-Ashi + 1..6 Volatilidades com Mini-Alavancas
 * - Alavanca Horizontal de Pressão & Aproximação à Barreira de Nocaute (KO)
 * - Operação Manual (UP / DOWN + SELL) + Modo Estratégia + KAIZÉN TURBO IA & Scanner
 * ============================================================================
 */
(function (window) {
  'use strict';

  const TURBO_VOLATILITIES = [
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

  const DEFAULT_PAYOUT_PER_POINT_CHOICES = [0.5, 1, 2, 5, 10, 20];
  const DEFAULT_DURATION_UNITS = ['m', 'h', 'd'];
  const DEFAULT_DURATION_PRESETS = [
    { label: '1m', value: 1, unit: 'm' },
    { label: '5m', value: 5, unit: 'm' },
    { label: '15m', value: 15, unit: 'm' },
    { label: '30m', value: 30, unit: 'm' },
    { label: '1h', value: 1, unit: 'h' },
    { label: '2h', value: 2, unit: 'h' },
    { label: '4h', value: 4, unit: 'h' },
    { label: '1d', value: 1, unit: 'd' }
  ];

  function durationToSeconds(val, unit = 'm') {
    const n = Math.max(1, Math.round(Number(val) || 1));
    const u = String(unit || 'm').toLowerCase();
    if (u === 'd') return n * 86400;
    if (u === 'h') return n * 3600;
    return n * 60;
  }

  function parseDerivDurationString(str) {
    const m = String(str || '').trim().match(/^(\d+)\s*([smhd])$/i);
    if (!m) return null;
    const value = Math.max(1, parseInt(m[1], 10));
    const unit = m[2].toLowerCase();
    const mult = unit === 'd' ? 86400 : (unit === 'h' ? 3600 : (unit === 'm' ? 60 : 1));
    return { value, unit, seconds: value * mult };
  }

  function formatDurationLabel(val, unit = 'm') {
    const n = Math.max(1, Math.round(Number(val) || 15));
    const u = DEFAULT_DURATION_UNITS.includes(String(unit || 'm').toLowerCase()) ? String(unit).toLowerCase() : 'm';
    return `${n}${u}`;
  }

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
    return `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
  }

  function fmtSignedUsd(val) {
    const n = Number(val || 0);
    return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
  }

  function getVolInfo(sym) {
    return TURBO_VOLATILITIES.find(v => v.id === sym) || { id: sym, name: sym, short: sym, stepHint: 0.03 };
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

  function getBuiltInTurboStrategies() {
    const nowIso = new Date().toISOString();
    return [
      {
        id: 'turbo-builtin-momentum-1v',
        name: 'TURBO MOMENTUM BREAKOUT',
        description: 'Analisa 1 volatilidade: deteta alinhamento EMA9/EMA21, impulso direcional recente e distância segura até a barreira de Nocaute (UP/DOWN).',
        marketType: 'turbos',
        contractType: 'TURBOS',
        directionMode: 'AUTO',
        durationMode: 'auto',
        duration: 15,
        durationUnit: 'm',
        volatilityCount: 1,
        supportedMarkets: TURBO_VOLATILITIES.map(v => v.id),
        payoutPerPoint: 1.0,
        stake: 2.0,
        takeProfitPct: 25,
        maxTicks: 28,
        thresholds: { minMomentumScore: 60, maxSpikeRatio: 2.6, minKoMarginRatio: 1.25, cooldownTicks: 3 },
        builtIn: true,
        aiGenerated: false,
        version: 'v1.0',
        versions: [{ version: 'v1.0', savedAt: nowIso, note: 'Estratégia nativa direcional UP/DOWN.' }],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: `const strategy = {
  name: "TURBO MOMENTUM BREAKOUT",
  config: {
    marketType: "turbos",
    contractType: "TURBOS",
    directionMode: "AUTO",
    durationMode: "auto",
    duration: 15,
    durationUnit: "m",
    volatilityCount: 1,
    payoutPerPoint: 1.0,
    stake: 2.00,
    takeProfitPct: 25,
    maxTicks: 28,
    cooldownTicks: 3
  },
  evaluateMarket(snapshot, ctx) {
    if (!snapshot || snapshot.ticksCount < 18) {
      return { eligible: false, direction: "TURBOSLONG", score: 0, reason: "Amostra insuficiente (" + (snapshot?.ticksCount || 0) + "/18 ticks)." };
    }
    const minScore = ctx.thresholds?.minMomentumScore ?? 60;
    const maxSpike = ctx.thresholds?.maxSpikeRatio ?? 2.6;
    if (snapshot.spikeRatio > maxSpike) {
      return { eligible: false, direction: snapshot.suggestedDirection, score: snapshot.momentumScore, reason: "Spike excessivo (" + snapshot.spikeRatio.toFixed(2) + "x) — risco alto de Nocaute." };
    }
    if (snapshot.momentumScore < minScore) {
      return { eligible: false, direction: snapshot.suggestedDirection, score: snapshot.momentumScore, reason: "Impulso direcional fraco (" + snapshot.momentumScore.toFixed(0) + "/100 < " + minScore + ")." };
    }
    const dir = ctx.directionMode && !["AUTO", "BOTH"].includes(ctx.directionMode) ? ctx.directionMode : snapshot.suggestedDirection;
    const durMin = snapshot.momentumScore >= 75 ? 5 : (snapshot.momentumScore >= 65 ? 15 : 30);
    return {
      eligible: true,
      direction: dir,
      score: snapshot.momentumScore,
      suggestedPayoutPerPoint: ctx.payoutPerPoint || 1.0,
      suggestedDuration: durMin,
      suggestedDurationUnit: "m",
      reason: "Tendência " + (dir === "TURBOSLONG" ? "UP (Long)" : "DOWN (Short)") + " confirmada · Score " + snapshot.momentumScore.toFixed(0) + "/100 · Duração IA " + durMin + "m."
    };
  },
  shouldSell(contract, snapshot, ctx) {
    if (!contract || !contract.isValidToSell) return { sell: false, reason: "Aguardar elegibilidade Deriv." };
    const tpPct = Number(ctx.takeProfitPct || 25);
    const maxT = Number(ctx.maxTicks || 28);
    if (contract.profitPct >= tpPct) {
      return { sell: true, reason: "Take Profit Turbo atingido (+" + contract.profitPct.toFixed(1) + "%)." };
    }
    if (contract.tickCount >= maxT && contract.profit > 0) {
      return { sell: true, reason: "Meta de ticks concluída (" + contract.tickCount + "/" + maxT + ") com lucro." };
    }
    if (snapshot && contract.profit > 0) {
      const reversed = (contract.contractType === "TURBOSLONG" && snapshot.downMomentumPct >= 66) ||
                       (contract.contractType === "TURBOSSHORT" && snapshot.upMomentumPct >= 66);
      if (reversed) {
        return { sell: true, reason: "Proteção de lucro contra reversão de fluxo na alavanca." };
      }
    }
    return { sell: false, reason: "Manter posição Turbo ativa dentro da zona segura." };
  }
};`
      },
      {
        id: 'turbo-builtin-multivol-3v',
        name: 'TURBO MULTI-VOLATILITY SNIPER',
        description: 'Monitoriza 3 volatilidades em simultâneo, compara força de tendência UP/DOWN e entra apenas na oportunidade com melhor relação retorno/distância KO.',
        marketType: 'turbos',
        contractType: 'TURBOS',
        directionMode: 'AUTO',
        durationMode: 'auto',
        duration: 15,
        durationUnit: 'm',
        volatilityCount: 3,
        supportedMarkets: ['R_100', 'R_25', 'R_50'],
        payoutPerPoint: 2.0,
        stake: 3.0,
        takeProfitPct: 30,
        maxTicks: 24,
        thresholds: { minMomentumScore: 62, maxSpikeRatio: 2.5, minKoMarginRatio: 1.3, cooldownTicks: 3 },
        builtIn: true,
        aiGenerated: false,
        version: 'v1.0',
        versions: [{ version: 'v1.0', savedAt: nowIso, note: 'Ranking multi-volatilidade para Turbos (3 gráficos).' }],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: `const strategy = {
  name: "TURBO MULTI-VOLATILITY SNIPER",
  config: {
    marketType: "turbos",
    contractType: "TURBOS",
    directionMode: "AUTO",
    durationMode: "auto",
    duration: 15,
    durationUnit: "m",
    volatilityCount: 3,
    payoutPerPoint: 2.0,
    stake: 3.00,
    takeProfitPct: 30,
    maxTicks: 24,
    cooldownTicks: 3
  },
  evaluateMarket(snapshot, ctx) {
    if (!snapshot || snapshot.ticksCount < 20) {
      return { eligible: false, direction: "TURBOSLONG", score: 0, reason: "Aguardar ticks (" + (snapshot?.ticksCount || 0) + "/20)." };
    }
    if (snapshot.spikeRatio > (ctx.thresholds?.maxSpikeRatio ?? 2.5)) {
      return { eligible: false, direction: snapshot.suggestedDirection, score: Math.max(0, snapshot.momentumScore - 22), reason: "Rejeitada por spike brusco." };
    }
    const minScore = ctx.thresholds?.minMomentumScore ?? 62;
    if (snapshot.momentumScore < minScore) {
      return { eligible: false, direction: snapshot.suggestedDirection, score: snapshot.momentumScore, reason: "Score direcional " + snapshot.momentumScore.toFixed(0) + " < " + minScore + "." };
    }
    const dir = ctx.directionMode && !["AUTO", "BOTH"].includes(ctx.directionMode) ? ctx.directionMode : snapshot.suggestedDirection;
    const durMin = snapshot.momentumScore >= 74 ? 5 : 15;
    return {
      eligible: true,
      direction: dir,
      score: snapshot.momentumScore,
      suggestedPayoutPerPoint: ctx.payoutPerPoint || 2.0,
      suggestedDuration: durMin,
      suggestedDurationUnit: "m",
      reason: "Melhor oportunidade " + (dir === "TURBOSLONG" ? "UP" : "DOWN") + " (" + snapshot.momentumScore.toFixed(0) + "/100 · " + durMin + "m)."
    };
  },
  shouldSell(contract, snapshot, ctx) {
    if (!contract || !contract.isValidToSell) return { sell: false, reason: "Aguardar elegibilidade Deriv." };
    if (contract.profitPct >= (ctx.takeProfitPct || 30)) {
      return { sell: true, reason: "Take Profit alvo atingido (+" + contract.profitPct.toFixed(1) + "%)." };
    }
    if (contract.tickCount >= (ctx.maxTicks || 24) && contract.profit > 0) {
      return { sell: true, reason: "Fecho por tempo com lucro positivo." };
    }
    return { sell: false, reason: "Seguir tendência Turbo." };
  }
};`
      },
      {
        id: 'turbo-builtin-ko-shield',
        name: 'TURBO BARRIER SHIELD CONSERVADOR',
        description: 'Prioriza proteção contra Nocaute usando Payout/Ponto conservador ($0.50–$1.00) e fecho rápido ao menor sinal de reversão.',
        marketType: 'turbos',
        contractType: 'TURBOS',
        directionMode: 'AUTO',
        durationMode: 'auto',
        duration: 30,
        durationUnit: 'm',
        volatilityCount: 1,
        supportedMarkets: ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V', '1HZ25V'],
        payoutPerPoint: 0.5,
        stake: 2.0,
        takeProfitPct: 18,
        maxTicks: 22,
        thresholds: { minMomentumScore: 65, maxSpikeRatio: 2.2, minKoMarginRatio: 1.5, cooldownTicks: 4 },
        builtIn: true,
        aiGenerated: false,
        version: 'v1.0',
        versions: [{ version: 'v1.0', savedAt: nowIso, note: 'Versão conservadora com proteção extra contra Nocaute.' }],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: `const strategy = {
  name: "TURBO BARRIER SHIELD CONSERVADOR",
  config: {
    marketType: "turbos",
    contractType: "TURBOS",
    directionMode: "AUTO",
    durationMode: "auto",
    duration: 30,
    durationUnit: "m",
    volatilityCount: 1,
    payoutPerPoint: 0.5,
    stake: 2.00,
    takeProfitPct: 18,
    maxTicks: 22,
    cooldownTicks: 4
  },
  evaluateMarket(snapshot, ctx) {
    if (!snapshot || snapshot.ticksCount < 20) {
      return { eligible: false, direction: "TURBOSLONG", score: 0, reason: "A aguardar histórico mínimo (20 ticks)." };
    }
    if (snapshot.spikeRatio > (ctx.thresholds?.maxSpikeRatio ?? 2.2)) {
      return { eligible: false, direction: snapshot.suggestedDirection, score: 25, reason: "Volatilidade brusca — escudo KO ativo." };
    }
    if (snapshot.momentumScore < (ctx.thresholds?.minMomentumScore ?? 65)) {
      return { eligible: false, direction: snapshot.suggestedDirection, score: snapshot.momentumScore, reason: "Tendência insuficiente (" + snapshot.momentumScore.toFixed(0) + "/100)." };
    }
    const dir = ctx.directionMode && !["AUTO", "BOTH"].includes(ctx.directionMode) ? ctx.directionMode : snapshot.suggestedDirection;
    return {
      eligible: true,
      direction: dir,
      score: snapshot.momentumScore,
      suggestedPayoutPerPoint: Math.min(1, ctx.payoutPerPoint || 0.5),
      suggestedDuration: 30,
      suggestedDurationUnit: "m",
      reason: "Entrada protegida " + (dir === "TURBOSLONG" ? "UP" : "DOWN") + " com margem KO ampla (30m)."
    };
  },
  shouldSell(contract, snapshot, ctx) {
    if (!contract || !contract.isValidToSell) return { sell: false, reason: "Aguardar elegibilidade." };
    if (contract.profitPct >= (ctx.takeProfitPct || 18)) return { sell: true, reason: "Meta conservadora atingida." };
    if (contract.koDistancePct <= 22 && contract.profit < 0) {
      return { sell: true, reason: "Saída defensiva antes do toque na barreira KO." };
    }
    if (contract.tickCount >= (ctx.maxTicks || 22) && contract.profit > 0) {
      return { sell: true, reason: "Lucro garantido no limite de ticks." };
    }
    return { sell: false, reason: "Posição protegida." };
  }
};`
      },
      {
        id: 'turbo-builtin-straddle-hedge',
        name: 'KAIZÉN STRADDLE HEDGE (UP + DOWN)',
        description: 'Abre Compra (UP) e Venda (DOWN) simultaneamente em momentos de expansão direcional, corta antecipadamente a perna contrária à tendência para recuperar margem e deixa a perna vencedora sair em lucro.',
        marketType: 'turbos',
        contractType: 'TURBOS',
        directionMode: 'BOTH',
        durationMode: 'auto',
        duration: 15,
        durationUnit: 'm',
        volatilityCount: 1,
        supportedMarkets: TURBO_VOLATILITIES.map(v => v.id),
        payoutPerPoint: 1.0,
        stake: 2.0,
        takeProfitPct: 35,
        maxTicks: 34,
        thresholds: { minMomentumScore: 52, maxSpikeRatio: 2.6, minKoMarginRatio: 1.25, cooldownTicks: 3 },
        builtIn: true,
        aiGenerated: false,
        version: 'v1.0',
        versions: [{ version: 'v1.0', savedAt: nowIso, note: 'Estratégia dupla UP+DOWN com corte assimétrico da perna perdedora.' }],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: `const strategy = {
  name: "KAIZÉN STRADDLE HEDGE (UP + DOWN)",
  config: {
    marketType: "turbos",
    contractType: "TURBOS",
    directionMode: "BOTH",
    durationMode: "auto",
    duration: 15,
    durationUnit: "m",
    volatilityCount: 1,
    payoutPerPoint: 1.0,
    stake: 2.00,
    takeProfitPct: 35,
    maxTicks: 34,
    cooldownTicks: 3
  },
  evaluateMarket(snapshot, ctx) {
    if (!snapshot || snapshot.ticksCount < 18) {
      return { eligible: false, direction: "BOTH", openBoth: true, score: 0, reason: "A aguardar amostra mínima (" + (snapshot?.ticksCount || 0) + "/18 ticks)." };
    }
    const maxSpike = ctx.thresholds?.maxSpikeRatio ?? 2.6;
    if (snapshot.spikeRatio > maxSpike) {
      return { eligible: false, direction: "BOTH", openBoth: true, score: 20, reason: "Spike excessivo (" + snapshot.spikeRatio.toFixed(2) + "x) — aguardar estabilização." };
    }
    const minScore = ctx.thresholds?.minMomentumScore ?? 52;
    if (snapshot.momentumScore < minScore) {
      return { eligible: false, direction: "BOTH", openBoth: true, score: snapshot.momentumScore, reason: "Energia de rompimento baixa (" + snapshot.momentumScore.toFixed(0) + "/100 < " + minScore + ")." };
    }
    const durMin = snapshot.momentumScore >= 72 ? 10 : (snapshot.momentumScore >= 60 ? 15 : 30);
    const forcedSingle = ctx.directionMode === "TURBOSLONG" || ctx.directionMode === "TURBOSSHORT";
    return {
      eligible: true,
      direction: forcedSingle ? ctx.directionMode : "BOTH",
      openBoth: !forcedSingle,
      score: Math.min(99, snapshot.momentumScore + 6),
      suggestedPayoutPerPoint: ctx.payoutPerPoint || 1.0,
      suggestedDuration: durMin,
      suggestedDurationUnit: "m",
      reason: (forcedSingle ? "Entrada simples " : "Abertura dupla UP+DOWN simultânea · ") + "Duração IA " + durMin + "m · Corte inteligente da perna contrária."
    };
  },
  shouldSell(contract, snapshot, ctx) {
    if (!contract || !contract.isValidToSell) return { sell: false, reason: "Aguardar elegibilidade Deriv." };
    const tpPct = Number(ctx.takeProfitPct || 35);
    const maxT = Number(ctx.maxTicks || 34);
    const allOpen = Array.isArray(ctx?.openContracts)
      ? ctx.openContracts.filter(x => x && x.market === contract.market)
      : [];
    const sibling = allOpen.find(x => x.contractId !== contract.contractId && x.contractType !== contract.contractType);
    const isLong = contract.contractType === "TURBOSLONG";

    // Fase 1: Ambas as pernas abertas -> corta cedo a perna perdedora contrária à tendência para deixar a vencedora lucrar
    if (sibling) {
      const againstFlow = snapshot
        ? (isLong ? snapshot.downMomentumPct >= 60 : snapshot.upMomentumPct >= 60)
        : false;
      const inDrawdown = contract.profitPct <= -16 || contract.koDistancePct <= 58;
      if (againstFlow && inDrawdown) {
        return { sell: true, reason: "Corte inteligente da perna contrária (" + (isLong ? "UP" : "DOWN") + ") para preservar margem e deixar a perna favorável lucrar." };
      }
      if (contract.tickCount >= 5 && contract.profit < 0 && Number(sibling.profitPct || 0) >= 14) {
        return { sell: true, reason: "Perna oposta já em avanço (+" + Number(sibling.profitPct).toFixed(1) + "%) — fechar perna em atraso." };
      }
      if (contract.profitPct >= tpPct) {
        return { sell: true, reason: "Take Profit rápido atingido numa perna (+" + contract.profitPct.toFixed(1) + "%)." };
      }
      return { sell: false, reason: "A observar definição de direção entre UP e DOWN." };
    }

    // Fase 2: Perna sobrevivente (objetivo sair em lucro líquido)
    if (contract.profitPct >= tpPct) {
      return { sell: true, reason: "Alvo de lucro da perna vencedora atingido (+" + contract.profitPct.toFixed(1) + "%)." };
    }
    if (snapshot && contract.profit > 0 && contract.profitPct >= 10) {
      const strongReversal = isLong ? snapshot.downMomentumPct >= 68 : snapshot.upMomentumPct >= 68;
      if (strongReversal) {
        return { sell: true, reason: "Realizar lucro da perna vencedora antes da reversão (" + contract.profitPct.toFixed(1) + "%)." };
      }
    }
    if (contract.tickCount >= maxT && contract.profit > 0) {
      return { sell: true, reason: "Meta de ticks concluída com perna sobrevivente em lucro." };
    }
    return { sell: false, reason: "Deixar perna favorável correr até alvo de lucro." };
  }
};`
      }
    ];
  }

  function compileTurboStrategy(strat) {
    const code = String(strat?.js_code || '').trim();
    if (!code) throw new Error('Código JS da estratégia TURBO vazio.');
    if (/DIGITOVER|DIGITUNDER|DIGITDIFF|DIGITMATCH|DIGITEVEN|DIGITODD/i.test(code)) {
      throw new Error('Contratos de dígitos não são permitidos no mercado TURBOS.');
    }
    if (/\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|document|window|eval|Function)\b/.test(code)) {
      throw new Error('Código contém referências não permitidas na sandbox TURBOS.');
    }
    const fn = new Function(
      'ctx',
      'helpers',
      `"use strict";\n${code}\nif (typeof strategy === 'undefined' || !strategy) throw new Error('Objeto strategy não definido.');\nreturn strategy;`
    );
    const compiled = fn({}, { clamp, computeEMA });
    if (typeof compiled.evaluateMarket !== 'function') {
      throw new Error('A estratégia TURBO precisa de definir evaluateMarket(snapshot, ctx).');
    }
    return compiled;
  }

  class TurbosEngine {
    constructor() {
      this.storageKey = 'dpb_turbos_workspace_v1';
      this.domRendered = false;
      this.activeSubTab = 'terminal';
      this.operationMode = 'manual'; // 'manual' | 'auto'
      this.primaryMarket = 'R_100';
      this.selectedMarkets = ['R_100', 'R_25', 'R_50', 'R_75', 'R_10', '1HZ10V'];
      this.payoutPerPoint = 1.0;
      this.stake = 2.0;
      this.takeProfit = 0;
      this.directionBias = 'AUTO'; // 'AUTO' | 'BOTH' | 'TURBOSLONG' | 'TURBOSSHORT'
      this.durationMode = 'manual'; // 'manual' | 'auto'
      this.durationValue = 15;
      this.durationUnit = 'm'; // 'm' | 'h' | 'd'
      this.lastAutoDurationMeta = { value: 15, unit: 'm', reason: 'Equilíbrio padrão (15m)' };

      this.chartMode = 'deriv'; // 'deriv' | 'candle' | 'heikin'
      this.candleTicks = 5;
      this.chartZoom = 1.0;
      this.chartPanOffset = 0;
      this.chartExpanded = false;
      this.volExpanded = false;
      this.indicators = { ema9: false, ema21: false, volBand: false };
      this.hoverPoint = null;
      this.isPanning = false;
      this.panStartX = 0;
      this.panStartOffset = 0;

      this.tickBuffers = {};
      this.pipSizes = {};
      this.subscribedSymbols = new Set();
      this.subscribedSubIds = {};
      this.feedWs = null;
      this.feedConnectedState = false;
      this.feedConnecting = false;
      this.feedReqId = 1;
      this.feedReconnectTimer = null;
      this.feedHistoryWaiters = {};
      this.prefetchInFlight = new Set();
      this.lastTickAt = 0;
      this._watchdogTimer = null;
      this._initialized = false;
      this.contractsForCache = {};
      this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
      this.chartMarkers = [];

      this.openContracts = {};
      this.running = false;
      this.lastAutoEntryEpoch = {};
      this.autoCooldownUntil = 0;
      this.inFlightOrderLock = false;
      this._inFlightSince = 0;
      this.pendingManualConfirm = null;
      this.pendingSellConfirm = null;
      this.pendingRealAuthConfirm = false;
      this.lastRealAuthLoginId = null;

      this.dialogMessages = [];
      this.dialogExpanded = false;
      this.dialogFilter = 'all';

      this.history = [];
      this.realizedProfitTotal = 0;
      this.realizedLossTotal = 0;
      this.wins = 0;
      this.losses = 0;
      this.sessionNetPL = 0;

      this.riskConfig = {
        maxStake: 25,
        maxExposure: 100,
        maxSimultaneous: 4,
        stopLoss: 20,
        stopWin: 40,
        cooldownTicks: 3,
        _userEditedSimultaneous: false
      };

      this.library = getBuiltInTurboStrategies();
      this.trash = [];
      this.activeStrategyId = this.library[0].id;
      this.editingStrategyId = null;
      this.lastBacktestReport = null;
      this.lastAiGenerated = null;
      this.aiGenerating = false;

      this.kaizenCollapsed = {
        scanner: true,
        library: false,
        backtest: false,
        ai: false,
        editor: true
      };
      this.scannerState = {
        running: false,
        abortRequested: false,
        windowMode: 'all',
        progressDone: 0,
        progressTotal: 0,
        results: [],
        testedAt: null,
        statusText: 'Pronto para analisar estratégias TURBOS nas volatilidades Deriv.'
      };

      this._chartRaf = null;
      this._quoteDebounceTimer = null;
      this._topBarDomSig = '';
      this._volGridDomSig = '';
      this._manualDomSig = '';
    }

    init() {
      if (this._initialized) {
        this.ensureDom();
        this.ensureFeedConnected();
        this.startWatchdog();
        return;
      }
      this._initialized = true;
      const saved = window.state?.turbosData || this.loadLocalWorkspace();
      if (saved) this.hydrateWorkspace(saved);
      this.injectStyles();
      this.ensureDom();
      this.ensureFeedConnected();
      this.startWatchdog();
      this.renderAll();
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
    }

    loadLocalWorkspace() {
      try {
        const raw = localStorage.getItem(this.storageKey);
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    }

    exportWorkspace() {
      return {
        primaryMarket: this.primaryMarket,
        selectedMarkets: this.selectedMarkets.slice(0, 6),
        payoutPerPoint: this.payoutPerPoint,
        stake: this.stake,
        takeProfit: this.takeProfit,
        directionBias: this.directionBias,
        durationMode: this.durationMode,
        durationValue: this.durationValue,
        durationUnit: this.durationUnit,
        operationMode: this.operationMode,
        chartMode: this.chartMode,
        candleTicks: this.candleTicks,
        indicators: { ...this.indicators },
        riskConfig: { ...this.riskConfig },
        library: this.library,
        trash: this.trash,
        activeStrategyId: this.activeStrategyId,
        history: this.history.slice(0, 120),
        realizedProfitTotal: this.realizedProfitTotal,
        realizedLossTotal: this.realizedLossTotal,
        wins: this.wins,
        losses: this.losses,
        sessionNetPL: this.sessionNetPL
      };
    }

    hydrateWorkspace(data) {
      if (!data || typeof data !== 'object') return;
      if (data.primaryMarket && TURBO_VOLATILITIES.some(v => v.id === data.primaryMarket)) {
        this.primaryMarket = data.primaryMarket;
      }
      if (Array.isArray(data.selectedMarkets) && data.selectedMarkets.length) {
        this.selectedMarkets = data.selectedMarkets.filter(m => TURBO_VOLATILITIES.some(v => v.id === m)).slice(0, 6);
      }
      while (this.selectedMarkets.length < 6) {
        const next = TURBO_VOLATILITIES.find(v => !this.selectedMarkets.includes(v.id))?.id || 'R_100';
        this.selectedMarkets.push(next);
      }
      if (Number(data.payoutPerPoint) > 0) this.payoutPerPoint = Number(data.payoutPerPoint);
      if (Number(data.stake) >= 0.35) this.stake = Number(data.stake);
      if (Number.isFinite(Number(data.takeProfit))) this.takeProfit = Math.max(0, Number(data.takeProfit));
      if (['AUTO', 'BOTH', 'TURBOSLONG', 'TURBOSSHORT'].includes(data.directionBias)) this.directionBias = data.directionBias;
      if (data.durationMode === 'auto' || data.durationMode === 'manual') this.durationMode = data.durationMode;
      if (Number(data.durationValue) >= 1) this.durationValue = Math.max(1, Math.round(Number(data.durationValue)));
      if (DEFAULT_DURATION_UNITS.includes(data.durationUnit)) this.durationUnit = data.durationUnit;
      if (data.operationMode === 'auto' || data.operationMode === 'manual') this.operationMode = data.operationMode;
      if (['deriv', 'candle', 'heikin'].includes(data.chartMode)) this.chartMode = data.chartMode;
      if (Number(data.candleTicks) >= 2) this.candleTicks = Number(data.candleTicks);
      if (data.indicators) this.indicators = { ...this.indicators, ...data.indicators };
      if (data.riskConfig) {
        this.riskConfig = { ...this.riskConfig, ...data.riskConfig };
        if (!data.riskConfig._userEditedSimultaneous && Number(this.riskConfig.maxSimultaneous || 1) < 2) {
          this.riskConfig.maxSimultaneous = 4;
          this.riskConfig.maxExposure = Math.max(100, Number(this.riskConfig.maxExposure || 100));
        }
      }

      const builtins = getBuiltInTurboStrategies();
      if (Array.isArray(data.library) && data.library.length) {
        const cleanUser = data.library.filter(s => s && s.marketType === 'turbos');
        const map = new Map();
        builtins.forEach(b => map.set(b.id, b));
        cleanUser.forEach(s => {
          if (!map.has(s.id) || !s.builtIn) map.set(s.id, s);
        });
        this.library = Array.from(map.values());
      } else {
        this.library = builtins;
      }
      if (Array.isArray(data.trash)) this.trash = data.trash;
      if (data.activeStrategyId && this.library.some(s => s.id === data.activeStrategyId)) {
        this.activeStrategyId = data.activeStrategyId;
      } else {
        this.activeStrategyId = this.library[0]?.id || null;
      }
      if (Array.isArray(data.history)) this.history = data.history;
      this.realizedProfitTotal = Number(data.realizedProfitTotal || 0);
      this.realizedLossTotal = Number(data.realizedLossTotal || 0);
      this.wins = Number(data.wins || 0);
      this.losses = Number(data.losses || 0);
      this.sessionNetPL = Number(data.sessionNetPL || 0);
    }

    persistWorkspace() {
      const payload = this.exportWorkspace();
      if (window.state) window.state.turbosData = payload;
      try { localStorage.setItem(this.storageKey, JSON.stringify(payload)); } catch (_) {}
      if (typeof window.saveState === 'function') {
        try { window.saveState(); } catch (_) {}
      }
    }

    getAccountMode() {
      return window.state?.mode === 'real' ? 'real' : 'simulado';
    }

    getCurrentBankroll() {
      const mode = this.getAccountMode();
      if (mode === 'real') {
        const acc = window.state?.auth?.activeAccount;
        return {
          balance: Number(acc?.balance || 0),
          currency: acc?.currency || 'USD',
          sourceLabel: acc?.loginid ? `Deriv ${acc.loginid}` : 'Conta Deriv'
        };
      }
      return {
        balance: Number(window.state?.balance ?? window.state?.virtualInitial ?? 100),
        currency: 'USD',
        sourceLabel: 'Banca Simulada Unificada'
      };
    }

    getActiveStrategy() {
      return this.library.find(s => s.id === this.activeStrategyId) || this.library[0] || null;
    }

    getRequiredVolatilityCount() {
      if (this.operationMode !== 'auto') return 1;
      const st = this.getActiveStrategy();
      return Math.min(6, Math.max(1, Number(st?.volatilityCount || 1)));
    }

    getActiveMarketsList() {
      const n = this.getRequiredVolatilityCount();
      if (n === 1) return [this.primaryMarket];
      const out = [this.primaryMarket];
      for (const m of this.selectedMarkets) {
        if (!out.includes(m)) out.push(m);
        if (out.length >= n) break;
      }
      for (const v of TURBO_VOLATILITIES) {
        if (out.length >= n) break;
        if (!out.includes(v.id)) out.push(v.id);
      }
      return out.slice(0, n);
    }

    get feedConnected() {
      const f = this.feedWs;
      const p = window.state?.publicWs;
      const a = window.state?.authWs;
      return Boolean(this.feedConnectedState || (f && f.readyState === 1) || (p && p.readyState === 1) || (a && a.readyState === 1));
    }

    onScreenActivated() {
      this.init();
      this.ensureDom();
      this.ensureFeedConnected();
      this.startWatchdog();
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.renderAll();
      this.scheduleChartDraw();
    }

    onAuthReconnected() {
      const auth = window.DerivCentralExecutionGateway?.getAuthStatus?.();
      if (this.getAccountMode() === 'real' && auth?.connected && auth.loginid !== this.lastRealAuthLoginId) {
        this.lastRealAuthLoginId = auth.loginid;
        if (this.running) {
          this.running = false;
          this.pushDialog('RECONCILIACAO', 'Sistema', this.primaryMarket, 'Sessão real reconectada — motor pausado para confirmação explícita antes de operar.');
        }
      }
      this.ensureFeedConnected();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.renderHeaderBar();
      this.renderFinancialCards();
    }

    ensureFeedConnected() {
      const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
      const connState = typeof WebSocket !== 'undefined' ? WebSocket.CONNECTING : 0;
      if (this.feedWs && (this.feedWs.readyState === openState || this.feedWs.readyState === connState)) {
        return;
      }
      if (!window.PUBLIC_WS || typeof WebSocket === 'undefined') return;
      this.feedConnecting = true;
      this._lastReconnectAt = Date.now();
      try {
        const ws = new WebSocket(window.PUBLIC_WS);
        this.feedWs = ws;
        ws.onopen = () => {
          if (this.feedWs !== ws) return;
          this.feedConnectedState = true;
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
          if (this.feedWs !== ws) return;
          this.feedConnectedState = false;
          this.feedConnecting = false;
          this.renderHeaderBar();
        };
        ws.onclose = () => {
          if (this.feedWs !== ws) return;
          this.feedConnectedState = false;
          this.feedConnecting = false;
          this.subscribedSymbols.clear();
          this.subscribedSubIds = {};
          this.renderHeaderBar();
          const scr = document.getElementById('screen-turbos');
          if ((scr && scr.classList.contains('active')) || this.running || this.hasOpenContracts()) {
            if (this.feedReconnectTimer) clearTimeout(this.feedReconnectTimer);
            this.feedReconnectTimer = setTimeout(() => this.ensureFeedConnected(), 2200);
          }
        };
      } catch (_) {
        this.feedConnecting = false;
      }
    }

    startWatchdog() {
      if (this._watchdogTimer) return;
      this._watchdogTimer = setInterval(() => {
        try {
          const scr = document.getElementById('screen-turbos');
          const activeScreen = Boolean(scr && scr.classList.contains('active'));
          if (!activeScreen && !this.running && !this.hasOpenContracts()) return;

          if (this.inFlightOrderLock && this._inFlightSince > 0 && Date.now() - this._inFlightSince > 15000) {
            this.inFlightOrderLock = false;
            this._inFlightSince = 0;
            this.pushDialog('RECONCILIACAO', 'Watchdog', this.primaryMarket, 'Lock de ordem anterior libertado automaticamente após timeout.');
          }

          const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
          const connState = typeof WebSocket !== 'undefined' ? WebSocket.CONNECTING : 0;
          const wsConnecting = Boolean(this.feedWs && this.feedWs.readyState === connState && (Date.now() - (this._lastReconnectAt || 0) < 10000));
          const wsHealthy = Boolean(this.feedWs && this.feedWs.readyState === openState);
          const staleTicks = this.lastTickAt > 0 && (Date.now() - this.lastTickAt > 9500) && (Date.now() - (this._lastReconnectAt || 0) > 10000);

          if (!wsConnecting && (!wsHealthy || staleTicks)) {
            if (this.feedWs && (staleTicks || this.feedWs.readyState === connState)) {
              try { this.feedWs.close(); } catch (_) {}
              this.feedWs = null;
            }
            this.subscribedSymbols.clear();
            this.subscribedSubIds = {};
            this.ensureFeedConnected();
          } else if (wsHealthy && this.subscribedSymbols.size === 0) {
            this.syncFeedSubscriptions();
          }

          if (this.hasOpenContracts() && window.DerivCentralExecutionGateway?.fetchOpenContractOnce) {
            const now = Date.now();
            Object.values(this.openContracts).forEach(c => {
              if (c.mode === 'real' && (!c._lastPocAt || now - c._lastPocAt > 12000)) {
                c._lastPocAt = now;
                window.DerivCentralExecutionGateway.fetchOpenContractOnce(c.contractId)
                  .then(poc => { if (poc) this.handleOpenContract(poc); })
                  .catch(() => {});
              }
            });
          }
        } catch (_) {}
      }, 5000);
    }

    handleFeedMessage(d) {
      if (!d) return;
      if (d.subscription?.id) {
        const subSym = d.tick?.symbol || d.echo_req?.ticks_history || d.echo_req?.ticks;
        if (subSym) this.subscribedSubIds[subSym] = d.subscription.id;
      }
      if (d.msg_type === 'history' && d.history) {
        const sym = d.echo_req?.ticks_history || this.primaryMarket;
        const prices = d.history.prices || [];
        const times = d.history.times || [];
        const built = prices.map((pr, idx) => ({
          price: Number(pr),
          epoch: Number(times[idx] || Math.floor(Date.now() / 1000))
        })).filter(t => Number.isFinite(t.price));

        const hw = this.feedHistoryWaiters[d.req_id];
        if (hw) {
          clearTimeout(hw.timer);
          delete this.feedHistoryWaiters[d.req_id];
          hw.resolve(built);
          return;
        }

        if (built.length) {
          this.tickBuffers[sym] = built.slice(-360);
          if (d.pip_size) this.pipSizes[sym] = Number(d.pip_size);
          this.lastTickAt = Date.now();
          const scr = document.getElementById('screen-turbos');
          if (scr && scr.classList.contains('active')) {
            if (sym === this.primaryMarket) this.renderLiveReadouts();
            this.updateVolatilityTelemetryOnly();
            this.scheduleChartDraw();
          }
        }
        return;
      }
      if (d.msg_type === 'tick' && d.tick) {
        this.onDerivTick(d.tick);
      }
    }

    syncFeedSubscriptions() {
      const activeList = this.getActiveMarketsList();
      const needed = new Set(activeList);

      activeList.forEach(sym => {
        if ((this.tickBuffers[sym] || []).length < 15) {
          this.quickPrefetchHistory(sym);
        }
      });

      const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
      const connState = typeof WebSocket !== 'undefined' ? WebSocket.CONNECTING : 0;
      if (this.feedWs && this.feedWs.readyState === connState) return;
      const ws = (this.feedWs && this.feedWs.readyState === openState)
        ? this.feedWs
        : ((window.state?.publicWs && window.state.publicWs.readyState === openState)
          ? window.state.publicWs
          : ((window.state?.authWs && window.state.authWs.readyState === openState) ? window.state.authWs : null));
      if (!ws) return;

      const isDedicated = ws === this.feedWs;
      if (isDedicated) {
        Array.from(this.subscribedSymbols).forEach(sym => {
          if (!needed.has(sym)) {
            const subId = this.subscribedSubIds[sym];
            if (subId) {
              try { ws.send(JSON.stringify({ forget: subId, req_id: this.feedReqId++ })); } catch (_) {}
            }
            delete this.subscribedSubIds[sym];
            this.subscribedSymbols.delete(sym);
          }
        });
      }

      needed.forEach(sym => {
        if (!this.subscribedSymbols.has(sym)) {
          this.subscribedSymbols.add(sym);
          try {
            if (isDedicated) {
              ws.send(JSON.stringify({ ticks_history: sym, adjust_start_time: 1, count: 120, end: 'latest', style: 'ticks', subscribe: 1, req_id: this.feedReqId++ }));
            } else {
              ws.send(JSON.stringify({ ticks: sym, subscribe: 1, req_id: (window.state.req++) }));
              this.quickPrefetchHistory(sym);
            }
          } catch (_) {
            this.subscribedSymbols.delete(sym);
          }
        }
      });
    }

    quickPrefetchHistory(sym) {
      if (!sym || this.prefetchInFlight.has(sym)) return;
      const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
      const ws = (this.feedWs && this.feedWs.readyState === openState)
        ? this.feedWs
        : ((window.state?.publicWs && window.state.publicWs.readyState === openState)
          ? window.state.publicWs
          : ((window.state?.authWs && window.state.authWs.readyState === openState) ? window.state.authWs : null));
      if (!ws) return;

      this.prefetchInFlight.add(sym);
      const cleanup = () => this.prefetchInFlight.delete(sym);
      const applyBuilt = (built, pipSize) => {
        if (Array.isArray(built) && built.length) {
          this.tickBuffers[sym] = built.slice(-360);
          if (pipSize) this.pipSizes[sym] = Number(pipSize);
          this.lastTickAt = Date.now();
          this.renderLiveReadouts();
          this.updateVolatilityTelemetryOnly();
          this.scheduleChartDraw();
        }
      };

      try {
        if (ws === this.feedWs) {
          const reqId = this.feedReqId++;
          const timer = setTimeout(() => { delete this.feedHistoryWaiters[reqId]; cleanup(); }, 5000);
          this.feedHistoryWaiters[reqId] = {
            timer,
            resolve: (built) => { cleanup(); applyBuilt(built); },
            reject: cleanup
          };
          ws.send(JSON.stringify({ ticks_history: sym, adjust_start_time: 1, count: 120, end: 'latest', style: 'ticks', req_id: reqId }));
        } else {
          const reqId = window.state.req++;
          window.state.historyWaiters = window.state.historyWaiters || {};
          const timer = setTimeout(() => { if (window.state.historyWaiters) delete window.state.historyWaiters[reqId]; cleanup(); }, 6000);
          window.state.historyWaiters[reqId] = {
            timer,
            resolve: (d) => {
              cleanup();
              const prices = d?.history?.prices || [];
              const times = d?.history?.times || [];
              const built = prices.map((p, idx) => ({
                price: Number(p),
                epoch: Number(times[idx] || Math.floor(Date.now() / 1000))
              })).filter(t => Number.isFinite(t.price));
              applyBuilt(built, d?.pip_size);
            },
            reject: cleanup
          };
          ws.send(JSON.stringify({ ticks_history: sym, adjust_start_time: 1, count: 120, end: 'latest', style: 'ticks', req_id: reqId }));
        }
      } catch (_) {
        cleanup();
      }
    }

    async verifyMarketCompatibility(sym) {
      const gw = window.DerivCentralExecutionGateway;
      if (!gw || typeof gw.getContractsFor !== 'function' || !this.feedConnected) {
        return null;
      }
      try {
        const cf = await gw.getContractsFor(sym);
        const list = cf?.available || cf?.contracts_for?.available || [];
        const turbosItems = list.filter(x => x.contract_type === 'TURBOSLONG' || x.contract_type === 'TURBOSSHORT');
        const hasLong = turbosItems.some(x => x.contract_type === 'TURBOSLONG');
        const hasShort = turbosItems.some(x => x.contract_type === 'TURBOSSHORT');
        const choices = [];
        const minSecs = [];
        const maxSecs = [];
        const intradayMinSecs = [];
        const minStakes = [];
        const maxStakes = [];
        turbosItems.forEach(item => {
          const rawChoices = Array.isArray(item.payout_choices)
            ? item.payout_choices
            : (Array.isArray(item.payout_per_point_choices) ? item.payout_per_point_choices : []);
          rawChoices.forEach(c => {
            const num = Number(c);
            if (Number.isFinite(num) && num > 0 && !choices.some(e => Math.abs(e - num) < 1e-6)) {
              choices.push(num);
            }
          });
          const minP = parseDerivDurationString(item.min_contract_duration);
          const maxP = parseDerivDurationString(item.max_contract_duration);
          if (minP) {
            minSecs.push(minP.seconds);
            if (minP.seconds >= 60 && minP.seconds < 86400) intradayMinSecs.push(minP.seconds);
          }
          if (maxP) maxSecs.push(maxP.seconds);
          if (Number(item.min_stake) > 0) minStakes.push(Number(item.min_stake));
          if (Number(item.max_stake) > 0) maxStakes.push(Number(item.max_stake));
        });
        choices.sort((a, b) => a - b);
        const minDurationSec = minSecs.length ? Math.min(...minSecs) : 60;
        const intradayMinDurationSec = intradayMinSecs.length ? Math.min(...intradayMinSecs) : 60;
        const maxDurationSec = maxSecs.length ? Math.max(...maxSecs) : 365 * 86400;
        const info = {
          available: Boolean(hasLong || hasShort),
          hasLong,
          hasShort,
          payoutChoices: choices.length ? choices : DEFAULT_PAYOUT_PER_POINT_CHOICES,
          minDurationSec,
          intradayMinDurationSec,
          maxDurationSec,
          minStake: minStakes.length ? Math.max(...minStakes) : 0.35,
          maxStake: maxStakes.length ? Math.min(...maxStakes) : 5000,
          checkedAt: Date.now()
        };
        this.contractsForCache[sym] = info;
        if (sym === this.primaryMarket) {
          this.renderPayoutPerPointOptions();
          this.renderVolatilityCards();
          this.renderManualPanel();
          this.renderFinancialCards();
        }
        return info;
      } catch (_) {
        return null;
      }
    }

    async normalizeTurboOrderParams(sym, rawStake, rawPpp) {
      let cf = this.contractsForCache[sym];
      if (!cf && this.feedConnected) {
        cf = await this.verifyMarketCompatibility(sym).catch(() => null);
      }
      const minStake = Number(cf?.minStake || 0.35);
      const maxStake = Number(cf?.maxStake || 5000);
      let stake = +Math.min(maxStake, Math.max(minStake, Number(rawStake || minStake))).toFixed(2);
      const choices = (cf && Array.isArray(cf.payoutChoices) && cf.payoutChoices.length) ? cf.payoutChoices : null;
      let ppp = Number(rawPpp || this.payoutPerPoint || 1);
      let adjustedPpp = false;
      if (choices && !choices.some(c => Math.abs(Number(c) - ppp) < 1e-6)) {
        const closest = choices.reduce((best, c) => (Math.abs(c - ppp) < Math.abs(best - ppp) ? c : best), choices[0]);
        ppp = Number(closest);
        adjustedPpp = true;
      }
      const adjustedStake = Math.abs(stake - Number(rawStake || 0)) > 1e-6;
      return { stake, payoutPerPoint: ppp, adjustedPpp, adjustedStake, minStake, maxStake, cf };
    }

    verifyActiveMarketsCompatibility() {
      const list = this.getActiveMarketsList();
      list.forEach(sym => {
        const cached = this.contractsForCache[sym];
        if (!cached || Date.now() - cached.checkedAt > 90000) {
          this.verifyMarketCompatibility(sym);
        }
      });
    }

    // --------------------------------------------------------------------------
    // ANÁLISE DIRECIONAL & PREVISÃO DE BARREIRA DE NOCAUTE (KO)
    // --------------------------------------------------------------------------
    estimateOfflineBarrierOffset(symbol, stake = this.stake, payoutPerPoint = this.payoutPerPoint) {
      const effStake = Math.max(0.35, Number(stake || 1));
      const effPpp = Math.max(0.05, Number(payoutPerPoint || 1));
      return +((effStake * 0.96) / effPpp).toFixed(4);
    }

    analyzeMarketSnapshot(symbol = this.primaryMarket) {
      const buf = this.tickBuffers[symbol] || [];
      const n = buf.length;
      if (n < 5) {
        return {
          market: symbol,
          price: buf[n - 1]?.price || 0,
          ticksCount: n,
          ema9: 0,
          ema21: 0,
          slope: 0,
          upMomentumPct: 50,
          downMomentumPct: 50,
          spikeRatio: 1,
          koRiskPct: 50,
          momentumScore: 0,
          suggestedDirection: 'TURBOSLONG',
          recommendation: 'A aguardar mais ticks...'
        };
      }

      const prices = buf.map(t => t.price);
      const curPrice = prices[prices.length - 1];
      const ema9Arr = computeEMA(prices, 9);
      const ema21Arr = computeEMA(prices, 21);
      const ema9 = ema9Arr[ema9Arr.length - 1];
      const ema21 = ema21Arr[ema21Arr.length - 1];

      const diffs = [];
      for (let i = Math.max(1, prices.length - 25); i < prices.length; i++) {
        diffs.push(Math.abs(prices[i] - prices[i - 1]));
      }
      const avgAmp = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0.01;
      const lastDiff = diffs[diffs.length - 1] || 0;
      const maxAmp = diffs.length ? Math.max(...diffs) : avgAmp;
      const spikeRatio = avgAmp > 0 ? (Math.max(lastDiff, maxAmp * 0.78) / avgAmp) : 1;

      const tail6 = prices.slice(-6);
      const slope = tail6.length >= 2 ? (tail6[tail6.length - 1] - tail6[0]) / Math.max(1e-6, avgAmp * 5) : 0;
      const emaDiffNorm = (ema9 - ema21) / Math.max(1e-6, avgAmp * 4);
      const netImpulse = clamp(slope * 0.62 + emaDiffNorm * 0.38, -1, 1);

      const upMomentumPct = Math.round(clamp(50 + netImpulse * 44, 6, 94));
      const downMomentumPct = 100 - upMomentumPct;
      const dirStrength = Math.abs(upMomentumPct - 50) * 2; // 0..88

      const spikePenalty = Math.max(0, (spikeRatio - 2.0) * 14);
      const momentumScore = clamp(Math.round(40 + dirStrength * 0.72 - spikePenalty), 0, 99);
      const suggestedDirection = upMomentumPct >= 50 ? 'TURBOSLONG' : 'TURBOSSHORT';
      const koRiskPct = clamp(Math.round(20 + Math.max(0, spikeRatio - 1) * 18), 8, 92);

      return {
        market: symbol,
        price: curPrice,
        ticksCount: n,
        ema9,
        ema21,
        slope,
        avgAmplitude: avgAmp,
        upMomentumPct,
        downMomentumPct,
        spikeRatio,
        koRiskPct,
        momentumScore,
        suggestedDirection,
        recommendation: momentumScore >= 60
          ? `${suggestedDirection === 'TURBOSLONG' ? '▲ Tendência UP' : '▼ Tendência DOWN'} (${momentumScore}/100)`
          : 'Fluxo lateral / aguardar impulso'
      };
    }

    // --------------------------------------------------------------------------
    // COTAÇÕES / PROPOSALS TURBOS (TURBOSLONG & TURBOSSHORT) + DURAÇÃO MANUAL/IA
    // --------------------------------------------------------------------------
    computeRecommendedTurboDuration(snapshot, strat = null) {
      const score = Number(snapshot?.momentumScore || 50);
      const spike = Number(snapshot?.spikeRatio || 1);
      const baseStratVal = Number(strat?.duration || 0);
      const baseStratUnit = String(strat?.durationUnit || 'm').toLowerCase();

      let rec;
      if (spike >= 2.2) {
        rec = { value: 1, unit: 'h', reason: `Spike elevado (${spike.toFixed(2)}x) — duração 1h para fôlego seguro contra KO` };
      } else if (score >= 74 && spike <= 1.85) {
        rec = { value: 5, unit: 'm', reason: `Impulso forte/limpo (${score}/100) — duração rápida 5m` };
      } else if (score >= 60) {
        rec = { value: 15, unit: 'm', reason: `Tendência moderada (${score}/100) — duração equilibrada 15m` };
      } else if (baseStratVal >= 1 && DEFAULT_DURATION_UNITS.includes(baseStratUnit) && strat?.durationMode === 'manual') {
        rec = { value: baseStratVal, unit: baseStratUnit, reason: `Duração da estratégia (${baseStratVal}${baseStratUnit})` };
      } else {
        rec = { value: 30, unit: 'm', reason: `Fluxo cauteloso (${score}/100) — duração estendida 30m` };
      }
      this.lastAutoDurationMeta = rec;
      return rec;
    }

    resolveEffectiveDuration(symbol = this.primaryMarket, snapshot = null, evalResult = null, strat = null) {
      const snap = snapshot || this.analyzeMarketSnapshot(symbol);
      const activeStrat = strat || this.getActiveStrategy();
      let value = this.durationValue;
      let unit = this.durationUnit;
      let sourceMode = this.durationMode;
      let reason = `Manual (${formatDurationLabel(value, unit)})`;

      const useAuto = this.durationMode === 'auto' || (this.operationMode === 'auto' && activeStrat?.durationMode === 'auto' && this.durationMode !== 'manual');
      if (useAuto || this.durationMode === 'auto') {
        sourceMode = 'auto';
        if (evalResult && Number(evalResult.suggestedDuration) >= 1) {
          value = Math.max(1, Math.round(Number(evalResult.suggestedDuration)));
          unit = DEFAULT_DURATION_UNITS.includes(String(evalResult.suggestedDurationUnit || 'm').toLowerCase())
            ? String(evalResult.suggestedDurationUnit).toLowerCase()
            : 'm';
          reason = `Robô IA (${formatDurationLabel(value, unit)})`;
        } else {
          const rec = this.computeRecommendedTurboDuration(snap, activeStrat);
          value = rec.value;
          unit = rec.unit;
          reason = rec.reason;
        }
        this.lastAutoDurationMeta = { value, unit, reason };
      } else if (this.operationMode === 'auto' && activeStrat?.durationMode === 'auto') {
        // Permite o robô sugerir mesmo quando durationMode foi deixado no padrão ao entrar em Estratégia
        this.computeRecommendedTurboDuration(snap, activeStrat);
      }

      // Respeita limites mínimos/máximos Deriv contracts_for se já carregados (sem deixar banda 1d esmagar 5m/15m/1h)
      const cf = this.contractsForCache[symbol];
      if (cf) {
        const secs = durationToSeconds(value, unit);
        const effectiveMin = (unit === 'd') ? (cf.minDurationSec || 60) : (cf.intradayMinDurationSec || 60);
        if (effectiveMin && secs < effectiveMin) {
          if (effectiveMin >= 3600) { value = Math.ceil(effectiveMin / 3600); unit = 'h'; }
          else { value = Math.max(1, Math.ceil(effectiveMin / 60)); unit = 'm'; }
        }
        if (cf.maxDurationSec && durationToSeconds(value, unit) > cf.maxDurationSec) {
          if (cf.maxDurationSec >= 86400) { value = Math.max(1, Math.floor(cf.maxDurationSec / 86400)); unit = 'd'; }
          else if (cf.maxDurationSec >= 3600) { value = Math.max(1, Math.floor(cf.maxDurationSec / 3600)); unit = 'h'; }
          else { value = Math.max(1, Math.floor(cf.maxDurationSec / 60)); unit = 'm'; }
        }
      }

      return {
        value: Math.max(1, Math.round(Number(value) || 15)),
        unit: DEFAULT_DURATION_UNITS.includes(unit) ? unit : 'm',
        label: formatDurationLabel(value, unit),
        mode: sourceMode,
        reason
      };
    }

    async requestTurboProposalQuote({ market = this.primaryMarket, contractType = 'TURBOSLONG', stake = this.stake, payoutPerPoint = this.payoutPerPoint, takeProfit = this.takeProfit, duration = null, durationUnit = null }) {
      const gw = window.DerivCentralExecutionGateway;
      const mode = this.getAccountMode();
      const cType = contractType === 'TURBOSSHORT' ? 'TURBOSSHORT' : 'TURBOSLONG';
      const resolvedDur = (duration && durationUnit)
        ? { value: Math.max(1, Math.round(Number(duration))), unit: DEFAULT_DURATION_UNITS.includes(durationUnit) ? durationUnit : 'm', label: formatDurationLabel(duration, durationUnit), mode: this.durationMode }
        : this.resolveEffectiveDuration(market);
      const canQueryDeriv = Boolean(
        gw && typeof gw.requestProposal === 'function' &&
        ((window.state?.authWs && window.state.authWs.readyState === 1) || (window.state?.publicWs && window.state.publicWs.readyState === 1))
      );

      if (canQueryDeriv) {
        try {
          const authCurrency = gw.getAuthStatus()?.currency || 'USD';
          const res = await gw.requestProposal(
            { id: 'turbos-terminal', name: 'Turbos' },
            market,
            {
              type: cType,
              duration: resolvedDur.value,
              duration_unit: resolvedDur.unit,
              payout_per_point: Number(payoutPerPoint),
              take_profit: Number(takeProfit || 0) > 0 ? Number(takeProfit) : undefined
            },
            Number(stake),
            authCurrency
          );
          if (res && res.success) {
            const cd = res.contract_details || {};
            const spot = Number(res.spot || this.tickBuffers[market]?.slice(-1)[0]?.price || 0);
            const rawBarrier = res.barrier ?? cd.barrier;
            const barrierNum = rawBarrier !== undefined && rawBarrier !== null ? Number(rawBarrier) : (
              cType === 'TURBOSLONG'
                ? +(spot - this.estimateOfflineBarrierOffset(market, stake, payoutPerPoint)).toFixed(4)
                : +(spot + this.estimateOfflineBarrierOffset(market, stake, payoutPerPoint)).toFixed(4)
            );
            const realPpp = Number(res.payout_per_point ?? cd.payout_per_point ?? payoutPerPoint);
            const quote = {
              market,
              contractType: cType,
              stake: Number(stake),
              payoutPerPoint: realPpp,
              takeProfit: Number(takeProfit || 0),
              duration: Number(res.duration || resolvedDur.value),
              durationUnit: res.duration_unit || resolvedDur.unit,
              durationLabel: formatDurationLabel(res.duration || resolvedDur.value, res.duration_unit || resolvedDur.unit),
              durationMode: resolvedDur.mode,
              barrier: barrierNum,
              spot,
              askPrice: Number(res.ask || stake),
              commission: Number(cd.commissions || 0),
              id: res.id || null,
              longcode: res.longcode || '',
              receivedAt: Date.now(),
              isRealQuote: true
            };
            if (market === this.primaryMarket) {
              this.liveQuotes[cType] = quote;
              this.scheduleChartDraw();
            }
            return quote;
          }
          if (mode === 'real') {
            throw new Error(res?.error || `A Deriv rejeitou a cotação ${cType} (${resolvedDur.label}) para estes parâmetros.`);
          }
        } catch (err) {
          if (mode === 'real') throw err;
        }
      } else if (mode === 'real') {
        throw new Error('WebSocket Deriv desconectado. Não é possível obter proposal TURBOS em Modo REAL.');
      }

      const buf = this.tickBuffers[market] || [];
      const spot = Number(buf[buf.length - 1]?.price || 1000);
      const dist = this.estimateOfflineBarrierOffset(market, stake, payoutPerPoint);
      const barrier = cType === 'TURBOSLONG' ? +(spot - dist).toFixed(4) : +(spot + dist).toFixed(4);
      const quote = {
        market,
        contractType: cType,
        stake: Number(stake),
        payoutPerPoint: Number(payoutPerPoint),
        takeProfit: Number(takeProfit || 0),
        duration: resolvedDur.value,
        durationUnit: resolvedDur.unit,
        durationLabel: resolvedDur.label,
        durationMode: resolvedDur.mode,
        barrier,
        spot,
        askPrice: Number(stake),
        commission: +(Number(stake) * 0.045).toFixed(2),
        id: null,
        longcode: `Simulação ${cType} em ${market} (${resolvedDur.label}) · Payout/pt $${Number(payoutPerPoint).toFixed(2)} · KO ${barrier}`,
        receivedAt: Date.now(),
        isRealQuote: false
      };
      if (market === this.primaryMarket) {
        this.liveQuotes[cType] = quote;
        this.scheduleChartDraw();
      }
      return quote;
    }

    scheduleQuotePreviewRefresh() {
      if (this._quoteDebounceTimer) clearTimeout(this._quoteDebounceTimer);
      this._quoteDebounceTimer = setTimeout(() => {
        this._quoteDebounceTimer = null;
        this.refreshProposalPreview(true);
      }, 280);
    }

    async refreshProposalPreview(silent = false) {
      const market = this.primaryMarket;
      const dur = this.resolveEffectiveDuration(market);
      if (!silent) {
        this.pushDialog('PROPOSTA', 'Terminal Manual', market, `Consultando cotações UP/DOWN ($${Number(this.payoutPerPoint).toFixed(2)}/pt · stake ${fmtUsd(this.stake)} · duração ${dur.label})...`);
      }
      try {
        const [qUp, qDn] = await Promise.all([
          this.requestTurboProposalQuote({ market, contractType: 'TURBOSLONG', stake: this.stake, payoutPerPoint: this.payoutPerPoint, takeProfit: this.takeProfit, duration: dur.value, durationUnit: dur.unit }),
          this.requestTurboProposalQuote({ market, contractType: 'TURBOSSHORT', stake: this.stake, payoutPerPoint: this.payoutPerPoint, takeProfit: this.takeProfit, duration: dur.value, durationUnit: dur.unit })
        ]);
        const srcTag = (qUp.isRealQuote || qDn.isRealQuote) ? 'Deriv API' : 'Prévia Local';
        if (!silent) {
          this.pushDialog('PROPOSTA', 'Terminal Manual', market, `Cotações (${srcTag} · ${dur.label}): KO UP ${this.formatSpotPrice(qUp.barrier, market)} | KO DOWN ${this.formatSpotPrice(qDn.barrier, market)} · $${qUp.payoutPerPoint.toFixed(2)}/pt.`);
          if (typeof window.toast === 'function') window.toast(`Cotações TURBO atualizadas (${srcTag} · ${dur.label}).`);
        }
        this.renderManualPanel();
        this.renderLiveReadouts();
        this.scheduleChartDraw();
      } catch (err) {
        if (!silent) {
          this.pushDialog('RECUSA', 'Terminal Manual', market, `Erro ao obter cotação TURBO: ${err.message}`);
          if (typeof window.toast === 'function') window.toast(`⚠️ ${err.message}`);
        }
      }
    }

    // --------------------------------------------------------------------------
    // GESTÃO DE RISCO, COMPRAS MANUAIS (UP/DOWN / SIMULTÂNEA) E SAÍDA EM TEMPO REAL
    // --------------------------------------------------------------------------
    validateRiskBeforeEntry(totalStake, market, isAuto, slotCount = 1) {
      if (this.inFlightOrderLock) return { ok: false, reason: 'Ordem em andamento — aguarde conclusão.' };
      const mode = this.getAccountMode();
      if (mode === 'real') {
        if (window.AuthSystem && typeof window.AuthSystem.isApiAllowed === 'function' && !window.AuthSystem.isApiAllowed()) {
          return { ok: false, reason: 'Contas menores de 18 anos operam apenas em Simulação.' };
        }
        const auth = window.DerivCentralExecutionGateway?.getAuthStatus?.();
        if (!auth?.connected) {
          return { ok: false, reason: 'Ligue o seu token Deriv no ecrã API / Conta para operar em Modo REAL.' };
        }
      }
      const perLegStake = totalStake / Math.max(1, slotCount);
      const bank = this.getCurrentBankroll().balance;
      if (totalStake > bank) return { ok: false, reason: `Saldo insuficiente (${fmtUsd(bank)} < ${fmtUsd(totalStake)}).` };
      if (perLegStake < 0.35) return { ok: false, reason: 'Stake mínima na Deriv por contrato é $0.35.' };
      if (perLegStake > this.riskConfig.maxStake) return { ok: false, reason: `Stake ${fmtUsd(perLegStake)} excede limite (${fmtUsd(this.riskConfig.maxStake)}).` };

      const openList = Object.values(this.openContracts);
      const effMaxSim = Math.max(slotCount, Number(this.riskConfig.maxSimultaneous || 4));
      if (openList.length + slotCount > effMaxSim) {
        return { ok: false, reason: `Limite de contratos simultâneos atingido (${openList.length}/${effMaxSim}).` };
      }
      const openExposure = openList.reduce((s, c) => s + Number(c.stake || 0), 0);
      if (openExposure + totalStake > this.riskConfig.maxExposure) {
        return { ok: false, reason: `Exposição total excederia o teto (${fmtUsd(this.riskConfig.maxExposure)}).` };
      }
      if (this.riskConfig.stopLoss > 0 && this.sessionNetPL <= -this.riskConfig.stopLoss) {
        return { ok: false, reason: `Stop Loss da sessão atingido (${fmtSignedUsd(this.sessionNetPL)}).` };
      }
      if (this.riskConfig.stopWin > 0 && this.sessionNetPL >= this.riskConfig.stopWin) {
        return { ok: false, reason: `Meta de Lucro atingida (${fmtSignedUsd(this.sessionNetPL)}).` };
      }
      if (isAuto && Date.now() < this.autoCooldownUntil) {
        return { ok: false, reason: 'Cooldown ativo entre entradas.' };
      }
      return { ok: true };
    }

    async initiateManualBuy(contractType = 'TURBOSLONG') {
      const cType = contractType === 'TURBOSSHORT' ? 'TURBOSSHORT' : 'TURBOSLONG';
      const market = this.primaryMarket;
      const risk = this.validateRiskBeforeEntry(this.stake, market, false, 1);
      if (!risk.ok) {
        this.pushDialog('RECUSA', `Manual ${cType === 'TURBOSLONG' ? 'UP' : 'DOWN'}`, market, risk.reason);
        if (typeof window.toast === 'function') window.toast(`⚠️ ${risk.reason}`);
        return;
      }

      const dur = this.resolveEffectiveDuration(market);
      try {
        const quote = await this.requestTurboProposalQuote({
          market,
          contractType: cType,
          stake: this.stake,
          payoutPerPoint: this.payoutPerPoint,
          takeProfit: this.takeProfit,
          duration: dur.value,
          durationUnit: dur.unit
        });
        this.pendingManualConfirm = quote;
        this.renderManualConfirmModal();
      } catch (err) {
        this.pushDialog('RECUSA', 'Manual TURBO', market, `Falha na cotação: ${err.message}`);
        if (typeof window.toast === 'function') window.toast(`⚠️ ${err.message}`);
      }
    }

    async initiateDualManualBuy() {
      const market = this.primaryMarket;
      const openHere = Object.values(this.openContracts).filter(c => c.market === market);
      const hasUp = openHere.some(c => c.contractType === 'TURBOSLONG');
      const hasDn = openHere.some(c => c.contractType === 'TURBOSSHORT');
      if (hasUp && hasDn) {
        await this.sellAllOpenForMarket(market);
        return;
      }
      const dur = this.resolveEffectiveDuration(market);
      const res = await this.executeDualTurboOrders({
        market,
        stake: this.stake,
        payoutPerPoint: this.payoutPerPoint,
        takeProfit: this.takeProfit,
        duration: dur.value,
        durationUnit: dur.unit,
        durationMode: dur.mode,
        sourceName: 'Manual UP + DOWN',
        strategyId: null,
        isAuto: false
      });
      if (!res?.ok && res?.reason && typeof window.toast === 'function') {
        window.toast(`⚠️ ${res.reason}`);
      }
    }

    async confirmManualBuy() {
      const quote = this.pendingManualConfirm;
      if (!quote) return;
      this.pendingManualConfirm = null;
      this.renderManualConfirmModal();
      await this.executeTurboOrder({
        market: quote.market,
        contractType: quote.contractType,
        stake: quote.stake,
        payoutPerPoint: quote.payoutPerPoint,
        takeProfit: quote.takeProfit,
        duration: quote.duration,
        durationUnit: quote.durationUnit,
        durationMode: quote.durationMode,
        sourceName: `Manual ${quote.contractType === 'TURBOSLONG' ? 'UP' : 'DOWN'}`,
        strategyId: null,
        existingQuote: quote,
        isAuto: false
      });
    }

    cancelManualBuy() {
      this.pendingManualConfirm = null;
      this.renderManualConfirmModal();
    }

    _recordOpenedContract({ mode, market, quote, buyRes, stake, payoutPerPoint, takeProfit, duration, durationUnit, durationMode, sourceName, strategyId }) {
      const durLabel = formatDurationLabel(duration || quote.duration || 15, durationUnit || quote.durationUnit || 'm');
      if (mode === 'real') {
        const gw = window.DerivCentralExecutionGateway;
        const contractId = String(buyRes.contract_id);
        const buyPrice = Number(buyRes.buy_price || stake);
        const entrySpot = Number(quote.spot || this.tickBuffers[market]?.slice(-1)[0]?.price || 0);
        const contract = {
          contractId,
          mode: 'real',
          market,
          contractType: quote.contractType,
          strategyId,
          strategyName: sourceName,
          payoutPerPoint: Number(quote.payoutPerPoint || payoutPerPoint),
          stake: buyPrice,
          takeProfit: Number(takeProfit || 0),
          duration: Number(quote.duration || duration || 15),
          durationUnit: quote.durationUnit || durationUnit || 'm',
          durationLabel: durLabel,
          durationMode: durationMode || quote.durationMode || this.durationMode,
          barrier: Number(quote.barrier),
          entrySpot,
          currentSpot: entrySpot,
          entryEpoch: Number(buyRes.start_time || Math.floor(Date.now() / 1000)),
          bidPrice: buyPrice,
          profit: 0,
          profitPct: 0,
          tickCount: 0,
          maxTicks: 120,
          isValidToSell: false,
          pendingStopClose: false,
          _sellInFlight: 0,
          _lastPocAt: Date.now(),
          status: 'open'
        };
        this.openContracts[contractId] = contract;
        this.chartMarkers.push({ symbol: market, epoch: contract.entryEpoch, price: entrySpot, kind: 'entry', label: contract.contractType === 'TURBOSLONG' ? 'UP' : 'DOWN' });
        if (this.chartMarkers.length > 100) this.chartMarkers = this.chartMarkers.slice(-100);
        gw.subscribeOpenContract(contractId);
        this.pushDialog('COMPRA', sourceName, market, `REAL #${contractId} (${contract.contractType === 'TURBOSLONG' ? 'UP' : 'DOWN'} · ${durLabel}) aberto · Stake ${fmtUsd(buyPrice)} · $${contract.payoutPerPoint.toFixed(2)}/pt · KO ${this.formatSpotPrice(contract.barrier, market)}.`);
        return contract;
      }

      const curSpot = Number(this.tickBuffers[market]?.slice(-1)[0]?.price || quote.spot || 1000);
      const curEpoch = Number(this.tickBuffers[market]?.slice(-1)[0]?.epoch || Math.floor(Date.now() / 1000));
      const contractId = `sim-turbo-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
      if (window.state) {
        window.state.balance = Math.max(0, +(Number(window.state.balance || 0) - stake).toFixed(2));
        if (typeof window.updateStats === 'function') window.updateStats();
      }
      const effPpp = Number(quote.payoutPerPoint || payoutPerPoint);
      const simBarrier = Number(quote.barrier);
      const intrinsicAtOpen = quote.contractType === 'TURBOSLONG'
        ? Math.max(0, curSpot - simBarrier)
        : Math.max(0, simBarrier - curSpot);
      const entryTimeValue = Math.max(0, +(Number(stake) * 0.96 - intrinsicAtOpen * effPpp).toFixed(4));
      const contract = {
        contractId,
        mode: 'simulado',
        market,
        contractType: quote.contractType,
        strategyId,
        strategyName: sourceName,
        payoutPerPoint: effPpp,
        stake: Number(stake),
        takeProfit: Number(takeProfit || 0),
        duration: Number(quote.duration || duration || 15),
        durationUnit: quote.durationUnit || durationUnit || 'm',
        durationLabel: durLabel,
        durationMode: durationMode || quote.durationMode || this.durationMode,
        barrier: simBarrier,
        entrySpot: curSpot,
        currentSpot: curSpot,
        entryEpoch: curEpoch,
        entryTimeValue,
        bidPrice: +(Number(stake) * 0.96).toFixed(2),
        profit: +(-Number(stake) * 0.04).toFixed(2),
        profitPct: -4.0,
        tickCount: 0,
        maxTicks: 120,
        isValidToSell: true,
        _sellInFlight: 0,
        status: 'open'
      };
      this.openContracts[contractId] = contract;
      this.chartMarkers.push({ symbol: market, epoch: curEpoch, price: curSpot, kind: 'entry', label: contract.contractType === 'TURBOSLONG' ? 'UP' : 'DOWN' });
      if (this.chartMarkers.length > 100) this.chartMarkers = this.chartMarkers.slice(-100);
      this.pushDialog('COMPRA', sourceName, market, `SIMULADO (${contract.contractType === 'TURBOSLONG' ? 'UP' : 'DOWN'} · ${durLabel}) · Stake ${fmtUsd(stake)} · $${contract.payoutPerPoint.toFixed(2)}/pt · KO ${this.formatSpotPrice(contract.barrier, market)}.`);
      return contract;
    }

    async executeDualTurboOrders({ market, stake, payoutPerPoint, takeProfit = 0, duration = null, durationUnit = null, durationMode = null, sourceName = 'Manual UP + DOWN', strategyId = null, isAuto = false }) {
      const norm = await this.normalizeTurboOrderParams(market, stake, payoutPerPoint);
      const effStake = norm.stake;
      const effPpp = norm.payoutPerPoint;
      if (norm.adjustedPpp || norm.adjustedStake) {
        this.pushDialog('ANALISE', sourceName, market, `Parâmetros ajustados para limites Deriv de ${market}: Stake ${fmtUsd(effStake)} · $${effPpp.toFixed(2)}/pt.`);
      }

      const totalStake = +(effStake * 2).toFixed(2);
      const risk = this.validateRiskBeforeEntry(totalStake, market, isAuto, 2);
      if (!risk.ok) {
        this.pushDialog('RISCO', sourceName, market, risk.reason);
        return { ok: false, reason: risk.reason };
      }

      const dur = (duration && durationUnit)
        ? { value: duration, unit: durationUnit, label: formatDurationLabel(duration, durationUnit), mode: durationMode || this.durationMode }
        : this.resolveEffectiveDuration(market);

      this.inFlightOrderLock = true;
      this._inFlightSince = Date.now();
      const mode = this.getAccountMode();
      const pairGroupId = `pair-${Date.now()}-${Math.floor(Math.random() * 999)}`;
      try {
        const pip = Math.max(2, Math.min(5, Number(this.pipSizes[market] || 4)));
        const tickTol = Math.pow(10, -pip) * 1.1;
        let qUp = null;
        let qDn = null;

        if (mode === 'real') {
          // Até 3 tentativas rápidas em paralelo para garantir que UP e DOWN cotam no mesmo tick exato
          for (let attempt = 0; attempt < 3; attempt++) {
            const [rUp, rDn] = await Promise.all([
              this.requestTurboProposalQuote({ market, contractType: 'TURBOSLONG', stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit }),
              this.requestTurboProposalQuote({ market, contractType: 'TURBOSSHORT', stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit })
            ]);
            qUp = rUp;
            qDn = rDn;
            if (qUp?.spot && qDn?.spot && Math.abs(Number(qUp.spot) - Number(qDn.spot)) <= tickTol) {
              break;
            }
          }
          const gw = window.DerivCentralExecutionGateway;
          if (!qUp?.id || !qDn?.id) throw new Error('Proposal ID ausente para abertura simultânea UP + DOWN na Deriv.');

          const bank = Math.max(0, Number(this.getCurrentBankroll().balance || 0));
          const maxCap = Math.max(effStake, Number(this.riskConfig.maxStake || effStake * 2));
          const upMaxPrice = +Math.min(bank, maxCap, Math.max(effStake, Number(qUp.askPrice || effStake) * 1.06)).toFixed(2);
          const dnMaxPrice = +Math.min(bank, maxCap, Math.max(effStake, Number(qDn.askPrice || effStake) * 1.06)).toFixed(2);

          const [upBuyOutcome, dnBuyOutcome] = await Promise.allSettled([
            gw.buyProposal(qUp.id, upMaxPrice),
            gw.buyProposal(qDn.id, dnMaxPrice)
          ]);

          let openedCount = 0;
          if (upBuyOutcome.status === 'fulfilled') {
            const c = this._recordOpenedContract({ mode, market, quote: qUp, buyRes: upBuyOutcome.value, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit, durationMode: dur.mode, sourceName, strategyId });
            if (c) c.pairGroupId = pairGroupId;
            openedCount++;
          }
          if (dnBuyOutcome.status === 'fulfilled') {
            const c = this._recordOpenedContract({ mode, market, quote: qDn, buyRes: dnBuyOutcome.value, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit, durationMode: dur.mode, sourceName, strategyId });
            if (c) c.pairGroupId = pairGroupId;
            openedCount++;
          }

          if (openedCount === 1) {
            const missingType = upBuyOutcome.status !== 'fulfilled' ? 'TURBOSLONG' : 'TURBOSSHORT';
            const firstErr = upBuyOutcome.status !== 'fulfilled' ? upBuyOutcome.reason : dnBuyOutcome.reason;
            try {
              const retryQ = await this.requestTurboProposalQuote({ market, contractType: missingType, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit });
              const retryMax = +Math.min(bank, maxCap, Math.max(effStake, Number(retryQ.askPrice || effStake) * 1.06)).toFixed(2);
              const retryBuy = await gw.buyProposal(retryQ.id, retryMax);
              const c = this._recordOpenedContract({ mode, market, quote: retryQ, buyRes: retryBuy, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit, durationMode: dur.mode, sourceName, strategyId });
              if (c) c.pairGroupId = pairGroupId;
              openedCount++;
            } catch (retryErr) {
              this.pushDialog('AVISO', sourceName, market, `Perna ${missingType === 'TURBOSLONG' ? 'UP' : 'DOWN'} não abriu (${firstErr?.message || retryErr.message}); perna oposta registada.`);
            }
          }

          if (openedCount === 0) {
            const err1 = upBuyOutcome.status === 'rejected' ? upBuyOutcome.reason?.message : '';
            const err2 = dnBuyOutcome.status === 'rejected' ? dnBuyOutcome.reason?.message : '';
            throw new Error(err1 || err2 || 'Falha na compra simultânea UP + DOWN.');
          }
        } else {
          // Simulação: fixa ambas as pernas exatamente no mesmo spot com barreiras estritamente simétricas e zero decaimento temporal assimétrico
          const sharedSpot = Number(this.tickBuffers[market]?.slice(-1)[0]?.price || 1000);
          const dist = Math.max(Math.pow(10, -pip), +((effStake * 0.96) / effPpp).toFixed(pip));
          const simUp = {
            isRealQuote: false,
            contractType: 'TURBOSLONG',
            spot: sharedSpot,
            barrier: +(sharedSpot - dist).toFixed(pip),
            payoutPerPoint: effPpp,
            stake: effStake,
            duration: dur.value,
            durationUnit: dur.unit,
            durationMode: dur.mode
          };
          const simDn = {
            isRealQuote: false,
            contractType: 'TURBOSSHORT',
            spot: sharedSpot,
            barrier: +(sharedSpot + dist).toFixed(pip),
            payoutPerPoint: effPpp,
            stake: effStake,
            duration: dur.value,
            durationUnit: dur.unit,
            durationMode: dur.mode
          };
          const c1 = this._recordOpenedContract({ mode, market, quote: simUp, buyRes: null, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit, durationMode: dur.mode, sourceName, strategyId });
          const c2 = this._recordOpenedContract({ mode, market, quote: simDn, buyRes: null, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit, durationMode: dur.mode, sourceName, strategyId });
          if (c1) c1.pairGroupId = pairGroupId;
          if (c2) c2.pairGroupId = pairGroupId;
        }

        this.syncStartStopUiImmediate();
        this.renderFinancialCards();
        this.renderActiveContractsPanel();
        this.renderManualPanel();
        this.scheduleChartDraw();
        return { ok: true };
      } catch (err) {
        this.pushDialog('RECUSA', sourceName, market, `Erro na abertura dupla UP+DOWN: ${err.message}`);
        if (typeof window.toast === 'function') window.toast(`⚠️ ${err.message}`);
        return { ok: false, reason: err.message };
      } finally {
        this.inFlightOrderLock = false;
        this._inFlightSince = 0;
      }
    }

    async executeTurboOrder({ market, contractType = 'TURBOSLONG', stake, payoutPerPoint, takeProfit = 0, duration = null, durationUnit = null, durationMode = null, sourceName = 'TURBO', strategyId = null, existingQuote = null, isAuto = false }) {
      const norm = await this.normalizeTurboOrderParams(market, stake, payoutPerPoint);
      const effStake = norm.stake;
      const effPpp = norm.payoutPerPoint;
      const risk = this.validateRiskBeforeEntry(effStake, market, isAuto, 1);
      if (!risk.ok) {
        this.pushDialog('RISCO', sourceName, market, risk.reason);
        return { ok: false, reason: risk.reason };
      }

      const dur = (duration && durationUnit)
        ? { value: duration, unit: durationUnit, label: formatDurationLabel(duration, durationUnit), mode: durationMode || this.durationMode }
        : this.resolveEffectiveDuration(market);

      this.inFlightOrderLock = true;
      this._inFlightSince = Date.now();
      const mode = this.getAccountMode();
      try {
        const quoteValid = existingQuote
          && Date.now() - existingQuote.receivedAt < 12000
          && (!existingQuote.isRealQuote === (mode !== 'real'))
          && Math.abs(Number(existingQuote.payoutPerPoint || 0) - effPpp) < 1e-6
          && Math.abs(Number(existingQuote.stake || 0) - effStake) < 1e-6;
        const quote = quoteValid
          ? existingQuote
          : await this.requestTurboProposalQuote({ market, contractType, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit });

        if (mode === 'real') {
          const gw = window.DerivCentralExecutionGateway;
          if (!quote.id) throw new Error('Proposal ID ausente para compra real na Deriv.');
          const bank = Math.max(0, Number(this.getCurrentBankroll().balance || 0));
          const maxCap = Math.max(effStake, Number(this.riskConfig.maxStake || effStake * 2));
          const maxBuyPrice = +Math.min(bank, maxCap, Math.max(effStake, Number(quote.askPrice || effStake) * 1.06)).toFixed(2);
          const buyRes = await gw.buyProposal(quote.id, maxBuyPrice);
          this._recordOpenedContract({ mode, market, quote, buyRes, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit, durationMode: dur.mode, sourceName, strategyId });
        } else {
          this._recordOpenedContract({ mode, market, quote, buyRes: null, stake: effStake, payoutPerPoint: effPpp, takeProfit, duration: dur.value, durationUnit: dur.unit, durationMode: dur.mode, sourceName, strategyId });
        }

        this.syncStartStopUiImmediate();
        this.renderFinancialCards();
        this.renderActiveContractsPanel();
        this.renderManualPanel();
        this.scheduleChartDraw();
        return { ok: true };
      } catch (err) {
        this.pushDialog('RECUSA', sourceName, market, `Erro na ordem TURBO: ${err.message}`);
        if (typeof window.toast === 'function') window.toast(`⚠️ ${err.message}`);
        return { ok: false, reason: err.message };
      } finally {
        this.inFlightOrderLock = false;
        this._inFlightSince = 0;
      }
    }

    hasContract(contractId) {
      return Boolean(contractId && this.openContracts[String(contractId)]);
    }

    hasOpenContracts() {
      return Object.keys(this.openContracts).length > 0;
    }

    getEngineStatus() {
      return {
        running: this.running,
        hasOpenContracts: this.hasOpenContracts(),
        openCount: Object.keys(this.openContracts).length
      };
    }

    syncStartStopUiImmediate() {
      const btn = document.getElementById('turboAutoStartStopBtn');
      if (btn) {
        const activeOrOpen = this.running || this.hasOpenContracts();
        btn.className = `btn ${activeOrOpen ? 'danger' : 'primary'}`;
        btn.textContent = activeOrOpen ? '■ PARAR IA' : '▶ START IA TURBO';
      }
      if (window.MobileRadialMenu && typeof window.MobileRadialMenu.syncFloatingEngineState === 'function') {
        window.MobileRadialMenu.syncFloatingEngineState();
      }
    }

    async forceStopOrSellImmediate() {
      this.running = false;
      const openList = Object.values(this.openContracts);
      await Promise.all(openList.map(c => this.sellContractNow(c.contractId, 'STOP imediato pelo utilizador')));
      this.syncStartStopUiImmediate();
      this.renderAutoPanel();
      this.renderManualPanel();
      this.renderActiveContractsPanel();
      this.renderFinancialCards();
      return { ok: true };
    }

    async sellLegByType(contractType) {
      const target = Object.values(this.openContracts).find(c => c.market === this.primaryMarket && c.contractType === contractType)
        || Object.values(this.openContracts).find(c => c.contractType === contractType);
      if (!target) return { ok: false };
      const lbl = contractType === 'TURBOSLONG' ? 'Saída Manual COMPRA (UP)' : 'Saída Manual VENDA (DOWN)';
      return await this.sellContractNow(target.contractId, lbl);
    }

    async sellAllOpenForMarket(market = this.primaryMarket) {
      const list = Object.values(this.openContracts).filter(c => !market || c.market === market);
      await Promise.all(list.map(c => this.sellContractNow(c.contractId, 'Saída Manual Ambas (UP + DOWN)')));
      return { ok: true };
    }

    requestSellManualConfirm(contractId = null) {
      const target = contractId
        ? this.openContracts[contractId]
        : Object.values(this.openContracts)[0];
      if (!target) return;
      this.pendingSellConfirm = target;
      this.renderSellConfirmModal();
    }

    async confirmSellManual() {
      const target = this.pendingSellConfirm;
      if (!target) return;
      this.pendingSellConfirm = null;
      this.renderSellConfirmModal();
      await this.sellContractNow(target.contractId, 'Venda Manual (SELL)');
    }

    cancelSellManual() {
      this.pendingSellConfirm = null;
      this.renderSellConfirmModal();
    }

    async sellContractNow(contractId, reason = 'Venda Antecipada') {
      const c = this.openContracts[String(contractId)];
      if (!c) return { ok: false };
      if (c._sellInFlight && Date.now() - c._sellInFlight < 8000) {
        return { ok: false, inFlight: true };
      }

      if (c.mode === 'real') {
        if (!c.isValidToSell) {
          c.pendingStopClose = true;
          this.pushDialog('VENDA', c.strategyName, c.market, `A aguardar 1.º tick elegível Deriv para fechar #${c.contractId}...`);
          return { ok: true, deferred: true };
        }
        c._sellInFlight = Date.now();
        try {
          const gw = window.DerivCentralExecutionGateway;
          const res = await gw.sellContract(c.contractId, 0);
          const soldPrice = Number(res?.sold_for ?? res?.sell?.sold_for ?? c.bidPrice);
          this.finalizeClosedContract(c, {
            win: soldPrice >= c.stake,
            payout: soldPrice,
            profit: +(soldPrice - c.stake).toFixed(2),
            exitReason: reason
          });
          return { ok: true };
        } catch (err) {
          c._sellInFlight = 0;
          this.pushDialog('RECUSA', c.strategyName, c.market, `Erro ao vender na Deriv: ${err.message}`);
          return { ok: false, error: err.message };
        }
      }

      c._sellInFlight = Date.now();
      const payout = Math.max(0, Number(c.bidPrice || 0));
      const profit = +(payout - c.stake).toFixed(2);
      this.finalizeClosedContract(c, {
        win: profit >= 0,
        payout,
        profit,
        exitReason: reason
      });
      return { ok: true };
    }

    handleOpenContract(poc) {
      if (!poc) return;
      const id = String(poc.contract_id);
      const c = this.openContracts[id];
      if (!c) return;
      c._lastPocAt = Date.now();

      if (poc.current_spot !== undefined && Number.isFinite(Number(poc.current_spot))) c.currentSpot = Number(poc.current_spot);
      if (poc.barrier !== undefined && Number.isFinite(Number(poc.barrier))) c.barrier = Number(poc.barrier);
      if (poc.bid_price !== undefined && Number.isFinite(Number(poc.bid_price))) c.bidPrice = Number(poc.bid_price);
      if (poc.profit !== undefined && Number.isFinite(Number(poc.profit))) c.profit = Number(poc.profit);
      c.profitPct = c.stake > 0 ? (c.profit / c.stake) * 100 : 0;
      c.isValidToSell = poc.is_valid_to_sell === 1 || poc.is_valid_to_sell === true;
      if (poc.tick_count !== undefined && Number.isFinite(Number(poc.tick_count))) c.tickCount = Number(poc.tick_count);

      const isSold = poc.is_sold === 1 || ['won', 'lost', 'sold'].includes(poc.status);
      if (isSold) {
        const profit = Number(poc.profit ?? (Number(poc.sell_price || 0) - c.stake));
        const payout = Number(poc.sell_price ?? poc.payout ?? Math.max(0, c.stake + profit));
        if (window.state?.auth?.activeAccount && poc.balance_after !== undefined) {
          window.state.auth.activeAccount.balance = Number(poc.balance_after);
          if (typeof window.updateStats === 'function') window.updateStats();
        }
        this.finalizeClosedContract(c, {
          win: profit >= 0,
          payout,
          profit,
          exitReason: poc.status === 'lost' ? 'Barreira Nocaute (KO)' : 'Fecho Deriv'
        });
        return;
      }

      if (c.pendingStopClose && c.isValidToSell) {
        c.pendingStopClose = false;
        this.sellContractNow(c.contractId, 'STOP imediato (1.º tick elegível)');
        return;
      }

      this.renderActiveContractsPanel();
      this.renderFinancialCards();
      this.renderManualPanel();
      this.scheduleChartDraw();
    }

    finalizeClosedContract(c, { win, payout, profit, exitReason }) {
      if (!c || !this.openContracts[c.contractId]) return;
      delete this.openContracts[c.contractId];
      const pl = +Number(profit || 0).toFixed(2);
      if (c.mode === 'simulado' && window.state) {
        window.state.balance = +(Number(window.state.balance || 0) + Math.max(0, Number(payout || 0))).toFixed(2);
        if (typeof window.updateStats === 'function') window.updateStats();
      }
      if (pl >= 0) {
        this.wins++;
        this.realizedProfitTotal = +(this.realizedProfitTotal + pl).toFixed(2);
      } else {
        this.losses++;
        this.realizedLossTotal = +(this.realizedLossTotal + Math.abs(pl)).toFixed(2);
      }
      this.sessionNetPL = +(this.sessionNetPL + pl).toFixed(2);
      this.autoCooldownUntil = Date.now() + (this.riskConfig.cooldownTicks || 3) * 900;

      const curSpot = this.tickBuffers[c.market]?.slice(-1)[0]?.price ?? c.currentSpot ?? c.entrySpot;
      const curEpoch = this.tickBuffers[c.market]?.slice(-1)[0]?.epoch ?? Math.floor(Date.now() / 1000);
      this.chartMarkers.push({
        symbol: c.market,
        epoch: curEpoch,
        price: curSpot,
        kind: pl >= 0 ? 'win' : 'loss',
        label: pl >= 0 ? `+${fmtUsd(pl)}` : 'KO'
      });
      if (this.chartMarkers.length > 100) this.chartMarkers = this.chartMarkers.slice(-100);

      this.history.unshift({
        time: new Date().toLocaleTimeString(),
        mode: c.mode,
        market: c.market,
        direction: c.contractType === 'TURBOSLONG' ? 'UP' : 'DOWN',
        durationLabel: c.durationLabel || formatDurationLabel(c.duration || 15, c.durationUnit || 'm'),
        strategyName: c.strategyName,
        payoutPerPoint: c.payoutPerPoint,
        stake: c.stake,
        ticks: c.tickCount,
        exitReason,
        profit: pl
      });
      this.history = this.history.slice(0, 120);

      if (window.TradeSoundEngine) {
        window.TradeSoundEngine.notifyResult({
          tradeId: c.contractId,
          win: pl >= 0,
          profit: pl,
          settled: true
        });
      }

      this.pushDialog(pl >= 0 ? 'WIN' : 'LOSS', c.strategyName, c.market, `${exitReason}: ${fmtSignedUsd(pl)} (${c.tickCount} ticks · ${c.durationLabel || '15m'}).`);
      this.persistWorkspace();
      this.syncStartStopUiImmediate();
      this.renderFinancialCards();
      this.renderActiveContractsPanel();
      this.renderManualPanel();
      this.renderHistoryTable();
      this.scheduleChartDraw();
    }

    onDerivTick(tick) {
      if (!tick || !tick.symbol) return;
      const sym = tick.symbol;
      if (!TURBO_VOLATILITIES.some(v => v.id === sym)) return;
      const price = Number(tick.quote);
      const epoch = Number(tick.epoch || Math.floor(Date.now() / 1000));
      if (!Number.isFinite(price) || price <= 0) return;

      this.lastTickAt = Date.now();
      if (!this.tickBuffers[sym]) this.tickBuffers[sym] = [];
      const buf = this.tickBuffers[sym];
      const last = buf[buf.length - 1];
      if (last && last.epoch === epoch && Math.abs(last.price - price) < 1e-9) return;
      buf.push({ price, epoch });
      if (buf.length > 360) buf.shift();
      if (tick.pip_size) this.pipSizes[sym] = Number(tick.pip_size);

      // Atualiza contratos simulados abertos neste símbolo (com proteção contra exceções)
      try {
        const openHere = Object.values(this.openContracts).filter(c => c.market === sym);
        openHere.forEach(c => {
          if (c.mode !== 'simulado') return;
          c.tickCount++;
          c.currentSpot = price;
          const isLong = c.contractType === 'TURBOSLONG';
          const knockedOut = isLong ? (price <= c.barrier) : (price >= c.barrier);
          if (knockedOut) {
            this.finalizeClosedContract(c, {
              win: false,
              payout: 0,
              profit: -c.stake,
              exitReason: 'Barreira Nocaute (KO)'
            });
            return;
          }
          const intrinsic = isLong ? Math.max(0, price - c.barrier) : Math.max(0, c.barrier - price);
          const timeDecay = Math.max(0.7, 1 - c.tickCount * 0.005);
          c.bidPrice = +(Math.max(0, intrinsic * c.payoutPerPoint + (c.entryTimeValue || 0) * timeDecay)).toFixed(2);
          c.profit = +(c.bidPrice - c.stake).toFixed(2);
          c.profitPct = c.stake > 0 ? (c.profit / c.stake) * 100 : 0;

          if (c.takeProfit > 0 && c.profit >= c.takeProfit) {
            this.finalizeClosedContract(c, {
              win: c.profit >= 0,
              payout: c.bidPrice,
              profit: c.profit,
              exitReason: 'Take Profit ($)'
            });
          }
        });
      } catch (_) {}

      if (this.running && this.operationMode === 'auto') {
        try { this.evaluateAutoStep(sym, epoch); } catch (_) {}
      }

      const scr = document.getElementById('screen-turbos');
      if (scr && scr.classList.contains('active')) {
        try {
          if (sym === this.primaryMarket) {
            this.renderLiveReadouts();
            this.renderFinancialCards();
            this.renderActiveContractsPanel();
            this.updateManualButtonTelemetryOnly();
            if (this.durationMode === 'auto') this.renderDurationControl();
          }
          this.updateVolatilityTelemetryOnly();
          this.scheduleChartDraw();
        } catch (_) {}
      }
    }

    evaluateAutoStep(tickSym, epoch) {
      const strat = this.getActiveStrategy();
      if (!strat) return;
      let compiled = null;
      try { compiled = compileTurboStrategy(strat); } catch (_) { return; }

      // Verifica saída antecipada de contratos abertos (incluindo pernas UP+DOWN simultâneas)
      const allOpen = Object.values(this.openContracts);
      allOpen.forEach(c => {
        if (c.market !== tickSym) return;
        const snap = this.analyzeMarketSnapshot(c.market);
        const koDist = c.contractType === 'TURBOSLONG' ? Math.max(0, c.currentSpot - c.barrier) : Math.max(0, c.barrier - c.currentSpot);
        const koDistPct = c.entrySpot ? (koDist / Math.max(1e-6, Math.abs(c.entrySpot - c.barrier))) * 100 : 100;
        if (typeof compiled.shouldSell === 'function') {
          try {
            const dec = compiled.shouldSell({ ...c, koDistancePct: koDistPct }, snap, {
              takeProfitPct: strat.takeProfitPct || 25,
              maxTicks: strat.maxTicks || 28,
              openContracts: allOpen
            });
            if (dec && dec.sell) {
              this.sellContractNow(c.contractId, dec.reason || 'Saída Estratégia TURBO');
            }
          } catch (_) {}
        }
      });

      if (this.hasOpenContracts() || this.inFlightOrderLock || Date.now() < this.autoCooldownUntil) return;
      const activeMarkets = this.getActiveMarketsList();
      if (!activeMarkets.includes(tickSym)) return;

      const effectiveDirMode = this.directionBias !== 'AUTO' ? this.directionBias : (strat.directionMode || 'AUTO');
      // Avalia todas as volatilidades ativas e escolhe a melhor oportunidade
      let best = null;
      activeMarkets.forEach(sym => {
        const snap = this.analyzeMarketSnapshot(sym);
        try {
          const ev = compiled.evaluateMarket(snap, {
            directionMode: effectiveDirMode,
            payoutPerPoint: this.payoutPerPoint || strat.payoutPerPoint || 1,
            stake: this.stake || strat.stake || 2,
            thresholds: strat.thresholds || {},
            openContracts: allOpen
          });
          if (ev && ev.eligible && (!best || Number(ev.score || 0) > best.score)) {
            const isDual = Boolean(ev.openBoth || ev.direction === 'BOTH' || (effectiveDirMode === 'BOTH' && ev.direction !== 'TURBOSLONG' && ev.direction !== 'TURBOSSHORT') || (this.directionBias === 'BOTH'));
            best = {
              market: sym,
              score: Number(ev.score || snap.momentumScore || 0),
              direction: ev.direction === 'TURBOSSHORT' ? 'TURBOSSHORT' : 'TURBOSLONG',
              openBoth: isDual,
              payoutPerPoint: Number(ev.suggestedPayoutPerPoint || this.payoutPerPoint || strat.payoutPerPoint || 1),
              evalResult: ev,
              snapshot: snap,
              reason: ev.reason || snap.recommendation
            };
          }
        } catch (_) {}
      });

      if (best && this.lastAutoEntryEpoch[best.market] !== epoch) {
        this.lastAutoEntryEpoch[best.market] = epoch;
        this.primaryMarket = best.market;
        const cfBest = this.contractsForCache[best.market];
        let normPpp = best.payoutPerPoint;
        if (cfBest?.payoutChoices?.length && !cfBest.payoutChoices.some(c => Math.abs(c - normPpp) < 1e-6)) {
          normPpp = cfBest.payoutChoices.reduce((b, c) => (Math.abs(c - normPpp) < Math.abs(b - normPpp) ? c : b), cfBest.payoutChoices[0]);
        }
        best.payoutPerPoint = normPpp;
        const dur = this.resolveEffectiveDuration(best.market, best.snapshot, best.evalResult, strat);
        this.renderDurationControl();
        if (best.openBoth) {
          this.pushDialog('ANALISE', strat.name, best.market, `Abertura simultânea UP+DOWN (${dur.label}): ${best.reason}`);
          this.executeDualTurboOrders({
            market: best.market,
            stake: this.stake,
            payoutPerPoint: best.payoutPerPoint,
            takeProfit: this.takeProfit,
            duration: dur.value,
            durationUnit: dur.unit,
            durationMode: dur.mode,
            sourceName: strat.name,
            strategyId: strat.id,
            isAuto: true
          });
        } else {
          this.executeTurboOrder({
            market: best.market,
            contractType: best.direction,
            stake: this.stake,
            payoutPerPoint: best.payoutPerPoint,
            takeProfit: this.takeProfit,
            duration: dur.value,
            durationUnit: dur.unit,
            durationMode: dur.mode,
            sourceName: strat.name,
            strategyId: strat.id,
            isAuto: true
          });
        }
      }
    }

    async toggleAuto() {
      if (this.running || this.hasOpenContracts()) {
        return await this.forceStopOrSellImmediate();
      }
      if (this.operationMode !== 'auto') {
        this.operationMode = 'auto';
      }
      const mode = this.getAccountMode();
      if (mode === 'real') {
        const auth = window.DerivCentralExecutionGateway?.getAuthStatus?.();
        if (!auth?.connected) {
          this.pushDialog('RECUSA', 'KAIZÉN TURBO', this.primaryMarket, 'Conecte seu token Deriv em API / Conta para iniciar em Modo REAL.');
          return { ok: false, error: 'Token Deriv não conectado para Modo REAL.' };
        }
      }
      this.running = true;
      this.syncFeedSubscriptions();
      this.pushDialog('ANALISE', this.getActiveStrategy()?.name || 'TURBO IA', this.primaryMarket, `Motor KAIZÉN TURBO iniciado (${this.getActiveMarketsList().length} volatilidade(s)).`);
      this.syncStartStopUiImmediate();
      this.renderModeAndControls();
      return { ok: true };
    }

    // --------------------------------------------------------------------------
    // BACKTEST & SCANNER EXCLUSIVO TURBOS
    // --------------------------------------------------------------------------
    async fetchHistoryForBacktest(symbol, count = 300) {
      const local = this.tickBuffers[symbol];
      if (this.feedWs && this.feedWs.readyState === 1) {
        const reqId = `turbo-bt-${Date.now()}-${Math.floor(Math.random() * 99999)}`;
        try {
          return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              delete this.feedHistoryWaiters[reqId];
              if (Array.isArray(local) && local.length >= 40) resolve(local.slice(-count));
              else reject(new Error('Timeout ao obter histórico pelo feed dedicado TURBOS.'));
            }, 6000);
            this.feedHistoryWaiters[reqId] = { timer, resolve, reject };
            this.feedWs.send(JSON.stringify({
              ticks_history: symbol,
              adjust_start_time: 1,
              count,
              end: 'latest',
              style: 'ticks',
              req_id: reqId
            }));
          });
        } catch (_) {
          if (Array.isArray(local) && local.length >= 40) return local.slice(-count);
        }
      }

      const ws = (window.state?.publicWs && window.state.publicWs.readyState === 1)
        ? window.state.publicWs
        : ((window.state?.authWs && window.state.authWs.readyState === 1) ? window.state.authWs : null);
      if (!ws) {
        if (Array.isArray(local) && local.length >= 40) return local.slice(-count);
        throw new Error('Sem ligação WebSocket para obter histórico.');
      }
      const reqId = window.state.req++;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (window.state.historyWaiters) delete window.state.historyWaiters[reqId];
          if (Array.isArray(local) && local.length >= 40) resolve(local.slice(-count));
          else reject(new Error('Timeout ao obter histórico de ticks Deriv.'));
        }, 8000);
        window.state.historyWaiters = window.state.historyWaiters || {};
        window.state.historyWaiters[reqId] = {
          timer,
          resolve: (d) => {
            const prices = d?.history?.prices || [];
            const times = d?.history?.times || [];
            if (!prices.length && Array.isArray(local) && local.length >= 40) {
              resolve(local.slice(-count));
              return;
            }
            resolve(prices.map((p, i) => ({ price: Number(p), epoch: Number(times[i] || i) })));
          },
          reject: (e) => {
            if (Array.isArray(local) && local.length >= 40) resolve(local.slice(-count));
            else reject(e);
          }
        };
        ws.send(JSON.stringify({ ticks_history: symbol, adjust_start_time: 1, count, end: 'latest', style: 'ticks', req_id: reqId }));
      });
    }

    simulateStrategyOnTicks(strat, symbol, ticks, compiled) {
      if (!Array.isArray(ticks) || ticks.length < 40 || !compiled) return null;
      const stake = Math.max(0.35, Number(strat.stake || this.stake || 2.0));
      const ppp = Math.max(0.25, Number(strat.payoutPerPoint || this.payoutPerPoint || 1.0));
      const tpPct = Number(strat.takeProfitPct || 25);
      const maxTicks = Number(strat.maxTicks || 28);
      const origBuf = this.tickBuffers[symbol];

      let trades = 0, wins = 0, losses = 0, rejections = 0, totalTicks = 0;
      let equity = 0, peak = 0, maxDrawdown = 0;

      try {
        let i = 24;
        while (i < ticks.length - 5) {
          this.tickBuffers[symbol] = ticks.slice(Math.max(0, i - 35), i + 1);
          const snap = this.analyzeMarketSnapshot(symbol);
          const ev = compiled.evaluateMarket(snap, {
            directionMode: strat.directionMode || 'AUTO',
            payoutPerPoint: ppp,
            stake,
            thresholds: strat.thresholds || {},
            openContracts: []
          });
          if (!ev || !ev.eligible) {
            rejections++;
            i++;
            continue;
          }

          const isDual = Boolean(ev.openBoth || ev.direction === 'BOTH' || strat.directionMode === 'BOTH');
          const usePpp = Math.max(0.25, Number(ev.suggestedPayoutPerPoint || ppp));
          const entrySpot = ticks[i].price;
          const dist = this.estimateOfflineBarrierOffset(symbol, stake, usePpp);
          const dirs = isDual ? ['TURBOSLONG', 'TURBOSSHORT'] : [ev.direction === 'TURBOSSHORT' ? 'TURBOSSHORT' : 'TURBOSLONG'];

          const legs = dirs.map((d, idx) => ({
            contractId: `bt-${i}-${idx}`,
            contractType: d,
            market: symbol,
            stake,
            payoutPerPoint: usePpp,
            entrySpot,
            currentSpot: entrySpot,
            barrier: d === 'TURBOSLONG' ? entrySpot - dist : entrySpot + dist,
            entryTimeValue: Math.max(0, +(stake * 0.96 - dist * usePpp).toFixed(4)),
            tickCount: 0,
            bidPrice: +(stake * 0.96).toFixed(2),
            profit: +(-stake * 0.04).toFixed(2),
            profitPct: -4,
            closed: false,
            finalPl: 0
          }));

          let j = i + 1;
          let maxLegTicks = 0;
          while (j < ticks.length && legs.some(l => !l.closed)) {
            this.tickBuffers[symbol] = ticks.slice(Math.max(0, j - 35), j + 1);
            const sp = ticks[j].price;
            const stepSnap = this.analyzeMarketSnapshot(symbol);
            const activeOpen = legs.filter(l => !l.closed);

            activeOpen.forEach(leg => {
              leg.tickCount++;
              leg.currentSpot = sp;
              if (leg.tickCount > maxLegTicks) maxLegTicks = leg.tickCount;
              const isLong = leg.contractType === 'TURBOSLONG';
              const knocked = isLong ? (sp <= leg.barrier) : (sp >= leg.barrier);
              if (knocked) {
                leg.closed = true;
                leg.bidPrice = 0;
                leg.profit = -stake;
                leg.profitPct = -100;
                leg.finalPl = -stake;
                return;
              }
              const intrinsic = isLong ? Math.max(0, sp - leg.barrier) : Math.max(0, leg.barrier - sp);
              const timeDecay = Math.max(0.7, 1 - leg.tickCount * 0.005);
              leg.bidPrice = +(Math.max(0, intrinsic * usePpp + (leg.entryTimeValue || 0) * timeDecay)).toFixed(2);
              leg.profit = +(leg.bidPrice - stake).toFixed(2);
              leg.profitPct = ((leg.bidPrice - stake) / stake) * 100;

              let shouldExit = leg.profitPct >= tpPct || leg.tickCount >= maxTicks;
              if (!shouldExit && typeof compiled.shouldSell === 'function') {
                try {
                  const koDist = isLong ? Math.max(0, sp - leg.barrier) : Math.max(0, leg.barrier - sp);
                  const koDistPct = (koDist / Math.max(1e-6, Math.abs(entrySpot - leg.barrier))) * 100;
                  const dec = compiled.shouldSell({ ...leg, koDistancePct: koDistPct }, stepSnap, {
                    takeProfitPct: tpPct,
                    maxTicks,
                    openContracts: activeOpen
                  });
                  if (dec && dec.sell) shouldExit = true;
                } catch (_) {}
              }
              if (shouldExit) {
                leg.closed = true;
                leg.finalPl = leg.profit;
              }
            });
            if (legs.some(l => !l.closed)) j++;
          }

          legs.forEach(leg => {
            if (!leg.closed) leg.finalPl = leg.profit;
            trades++;
            if (leg.finalPl >= 0) wins++;
            else losses++;
            equity = +(equity + leg.finalPl).toFixed(2);
          });
          totalTicks += maxLegTicks || 1;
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
      const avgTicks = trades ? +(totalTicks / Math.max(1, trades)).toFixed(1) : 0;
      const netProfit = +equity.toFixed(2);
      const score = trades > 0
        ? +(winRate * 0.5 + Math.max(-40, Math.min(60, netProfit * 4)) - maxDrawdown * 1.4).toFixed(1)
        : -999;

      return {
        strategyId: strat.id,
        strategyName: strat.name,
        market: symbol,
        directionMode: strat.directionMode || 'AUTO',
        durationLabel: strat.durationMode === 'auto' ? 'Robô IA' : formatDurationLabel(strat.duration || 15, strat.durationUnit || 'm'),
        ticksAnalyzed: ticks.length,
        payoutPerPoint: ppp,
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
      try { compiled = compileTurboStrategy(strat); } catch (err) {
        if (typeof window.toast === 'function') window.toast(`Erro de sintaxe TURBO: ${err.message}`);
        return null;
      }
      this.kaizenCollapsed.backtest = false;
      const btBody = document.getElementById('turboBacktestBody');
      if (btBody) btBody.innerHTML = `<div class="notice">⏳ A obter histórico real de <b>${esc(symbol)}</b> para backtest TURBO...</div>`;

      try {
        const ticks = await this.fetchHistoryForBacktest(symbol, 300);
        if (!ticks || ticks.length < 40) throw new Error(`Histórico insuficiente (${ticks?.length || 0} ticks).`);
        const report = this.simulateStrategyOnTicks(strat, symbol, ticks, compiled);
        if (!report) throw new Error('Falha ao simular histórico.');
        strat.lastBacktest = report;
        this.lastBacktestReport = report;
        this.persistWorkspace();
        this.renderKaizenStudio();
        return report;
      } catch (err) {
        const errBody = document.getElementById('turboBacktestBody');
        if (errBody) errBody.innerHTML = `<div class="notice warn">⚠️ ${esc(err.message)}</div>`;
        return null;
      }
    }

    setScannerWindowMode(mode) {
      this.scannerState.windowMode = ['60', '180', '350', 'all'].includes(String(mode)) ? String(mode) : 'all';
    }

    stopTurboScanner() {
      if (this.scannerState.running) {
        this.scannerState.abortRequested = true;
        this.scannerState.statusText = 'A interromper Scanner TURBO...';
        this.renderKaizenScannerBlock();
      }
    }

    clearTurboScanner() {
      if (this.scannerState.running) return;
      this.scannerState.results = [];
      this.scannerState.progressDone = 0;
      this.scannerState.progressTotal = 0;
      this.scannerState.testedAt = null;
      this.scannerState.statusText = 'Pronto para analisar estratégias TURBOS nas volatilidades Deriv.';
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
      if (row.payoutPerPoint) this.payoutPerPoint = row.payoutPerPoint;
      if (Number(strat.volatilityCount || 1) > 1) this.volExpanded = true;
      this.activeSubTab = 'terminal';
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      this.pushDialog('ANALISE', strat.name, row.market, `Scanner TURBO aplicado: ${strat.name} em ${row.market} (${row.windowLabel} · WR ${row.winRate}% · P/L ${fmtSignedUsd(row.netProfit)}). Aguardando START manual.`);
      if (typeof window.toast === 'function') window.toast(`⚡ ${strat.name} carregada em ${row.market}. Clique em START quando quiser iniciar.`);
    }

    async startTurboScanner() {
      if (this.scannerState.running) return;
      const turboStrategies = (this.library || []).filter(s => s && s.marketType === 'turbos');
      if (!turboStrategies.length) {
        if (typeof window.toast === 'function') window.toast('Nenhuma estratégia TURBO na biblioteca.');
        return;
      }

      const markets = TURBO_VOLATILITIES.map(v => v.id);
      const windows = this.scannerState.windowMode === 'all'
        ? [{ key: '60', label: '60t (~1m)', count: 60 }, { key: '180', label: '180t (~3m)', count: 180 }, { key: '350', label: '350t (~6m)', count: 350 }]
        : [{ key: this.scannerState.windowMode, label: `${this.scannerState.windowMode}t`, count: Number(this.scannerState.windowMode) || 180 }];

      this.scannerState.running = true;
      this.scannerState.abortRequested = false;
      this.scannerState.results = [];
      this.scannerState.progressDone = 0;
      this.scannerState.progressTotal = markets.length;
      this.scannerState.statusText = 'A recolher histórico de ticks das volatilidades TURBOS...';
      this.kaizenCollapsed.scanner = false;
      this.renderKaizenScannerBlock();

      const compiledPairs = [];
      turboStrategies.forEach(s => {
        try { compiledPairs.push({ strat: s, compiled: compileTurboStrategy(s) }); } catch (_) {}
      });

      const collected = [];
      try {
        for (let b = 0; b < markets.length; b += 2) {
          if (this.scannerState.abortRequested) break;
          const chunk = markets.slice(b, b + 2);
          await Promise.all(chunk.map(async (sym) => {
            if (this.scannerState.abortRequested) return;
            let fullTicks = null;
            try { fullTicks = await this.fetchHistoryForBacktest(sym, 350); } catch (_) {
              const local = this.tickBuffers[sym];
              if (Array.isArray(local) && local.length >= 40) fullTicks = local.slice(-350);
            }
            if (Array.isArray(fullTicks) && fullTicks.length >= 40) {
              for (const w of windows) {
                const slice = fullTicks.slice(-Math.min(w.count, fullTicks.length));
                if (slice.length < 40) continue;
                for (const pair of compiledPairs) {
                  const rep = this.simulateStrategyOnTicks(pair.strat, sym, slice, pair.compiled);
                  if (rep && rep.trades > 0) {
                    collected.push({ ...rep, windowKey: w.key, windowLabel: w.label });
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
          this.scannerState.statusText = `Analisadas ${this.scannerState.progressDone}/${markets.length} volatilidades (${this.scannerState.results.length} combinações TURBO)...`;
          this.renderKaizenScannerBlock();
        }
        this.scannerState.testedAt = new Date().toLocaleTimeString();
        if (this.scannerState.abortRequested) {
          this.scannerState.statusText = `Scanner TURBO interrompido (${this.scannerState.results.length} resultados).`;
        } else if (!this.scannerState.results.length) {
          this.scannerState.statusText = 'Concluído: nenhuma estratégia TURBO gerou entradas na janela atual.';
        } else {
          const top = this.scannerState.results[0];
          this.scannerState.statusText = `Concluído (${this.scannerState.testedAt}) — Melhor TURBO: ${top.strategyName} em ${top.market} (${top.winRate}% WR · ${fmtSignedUsd(top.netProfit)}).`;
        }
      } catch (err) {
        this.scannerState.statusText = `Erro no Scanner TURBO: ${err?.message || 'falha de ligação'}`;
      } finally {
        this.scannerState.running = false;
        this.scannerState.abortRequested = false;
        this.renderKaizenScannerBlock();
      }
    }

    // --------------------------------------------------------------------------
    // GERAÇÃO VIA IA (/api/ai/turbos-strategy) & GESTÃO DA BIBLIOTECA
    // --------------------------------------------------------------------------
    async generateStrategyWithAi() {
      if (this.aiGenerating) return;
      const promptEl = document.getElementById('turboAiPromptInput');
      const volSel = document.getElementById('turboAiVolCount');
      const dirSel = document.getElementById('turboAiDirectionMode');
      const pppSel = document.getElementById('turboAiPayoutPerPoint');
      const stakeEl = document.getElementById('turboAiBaseStake');
      const durModeSel = document.getElementById('turboAiDurationMode');
      const durValEl = document.getElementById('turboAiDurationVal');
      const durUnitSel = document.getElementById('turboAiDurationUnit');
      const feedbackEl = document.getElementById('turboAiFeedback');
      const genBtn = document.getElementById('turboAiGenerateBtn');

      const q = window.AuthSystem?.quota;
      if (q && !q.unlimited && (q.canGenerate === false || (typeof q.remaining === 'number' && q.remaining <= 0))) {
        if (feedbackEl) {
          feedbackEl.innerHTML = `<div class="notice warn">🔒 Limite de ${q.limit ?? 2} estratégias IA atingido (${q.used ?? 2}/${q.limit ?? 2}). <button type="button" class="btn small primary" style="margin-left:6px" onclick="AuthSystem.openUnlimitedRequestFromAi()">✨ Solicitar Aumento</button></div>`;
        }
        return;
      }

      const prompt = String(promptEl?.value || '').trim();
      if (!prompt) {
        if (feedbackEl) feedbackEl.innerHTML = `<div class="notice warn">Descreva como pretende que a estratégia de Turbos analise o mercado.</div>`;
        return;
      }

      this.aiGenerating = true;
      if (genBtn) {
        genBtn.disabled = true;
        genBtn.textContent = '⏳ A gerar estratégia TURBO...';
      }
      if (feedbackEl) feedbackEl.innerHTML = `<div class="notice">🤖 Kaizén TURBO está a gerar a estratégia dedicada para Deriv Turbos...</div>`;

      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 55000) : null;

      try {
        const headers = { 'Content-Type': 'application/json' };
        if (window.AuthSystem?.getSessionHeaders) Object.assign(headers, window.AuthSystem.getSessionHeaders());
        const resp = await fetch('/api/ai/turbos-strategy', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({
            requestId: `turbo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            prompt,
            volatilityCount: Number(volSel?.value || 1),
            directionMode: String(dirSel?.value || 'AUTO'),
            payoutPerPoint: Number(pppSel?.value || this.payoutPerPoint),
            baseStake: Number(stakeEl?.value || this.stake),
            durationMode: String(durModeSel?.value || 'auto'),
            duration: Math.max(1, Math.round(Number(durValEl?.value || this.durationValue || 15))),
            durationUnit: String(durUnitSel?.value || this.durationUnit || 'm'),
            markets: this.getActiveMarketsList()
          })
        });
        const rawText = await resp.text();
        let data = {};
        try {
          data = rawText ? JSON.parse(rawText) : {};
        } catch (_) {
          throw new Error(resp.ok ? 'Resposta inválida do servidor de IA.' : `Erro HTTP ${resp.status} ao contactar o servidor de IA.`);
        }
        if (!resp.ok) {
          if (resp.status === 403 && data.code === 'AI_QUOTA_EXCEEDED' && data.quota && window.AuthSystem?.setQuota) {
            window.AuthSystem.setQuota(data.quota);
          }
          const msg = data.code === 'AI_NOT_CONFIGURED'
            ? 'Kaizén IA aguarda configuração da chave GEMINI_API_KEY no servidor.'
            : (data.error || 'Erro ao gerar estratégia TURBO.');
          throw new Error(msg);
        }
        if (data.quota && window.AuthSystem?.setQuota) window.AuthSystem.setQuota(data.quota);

        this.lastAiGenerated = data;
        this.renderKaizenAiPreview();
        const previewEl = document.getElementById('turboAiPreviewBox');
        if (previewEl && typeof previewEl.scrollIntoView === 'function') {
          try { previewEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
        }
        if (feedbackEl) {
          feedbackEl.innerHTML = `<div class="notice ok">✨ Estratégia <b>${esc(data.strategy_name)}</b> gerada (${esc(data.ai_model || 'Gemini')}). Reveja e guarde na biblioteca TURBO.</div>`;
        }
      } catch (err) {
        const msg = err?.name === 'AbortError'
          ? 'Tempo limite esgotado (55s). Tente simplificar a descrição ou tentar novamente.'
          : (err?.message || 'Erro ao gerar estratégia TURBO.');
        if (feedbackEl) feedbackEl.innerHTML = `<div class="notice warn">❌ ${esc(msg)}</div>`;
      } finally {
        if (timer) clearTimeout(timer);
        this.aiGenerating = false;
        const curBtn = document.getElementById('turboAiGenerateBtn');
        if (curBtn) {
          curBtn.disabled = false;
          curBtn.textContent = '✨ Gerar com KAIZÉN TURBO';
        }
        if (window.AuthSystem?.updateAiQuotaUI) window.AuthSystem.updateAiQuotaUI();
      }
    }

    saveGeneratedAiStrategy(activateNow = false) {
      const g = this.lastAiGenerated;
      if (!g) return;
      const nowIso = new Date().toISOString();
      const newStrat = {
        id: `turbo-ai-${Date.now()}`,
        name: g.strategy_name || 'KAIZÉN TURBO IA',
        description: g.description || g.analysis || '',
        marketType: 'turbos',
        contractType: 'TURBOS',
        directionMode: g.directionMode || 'AUTO',
        durationMode: g.durationMode === 'manual' ? 'manual' : 'auto',
        duration: Math.max(1, Math.round(Number(g.duration || 15))),
        durationUnit: DEFAULT_DURATION_UNITS.includes(String(g.durationUnit || 'm').toLowerCase()) ? String(g.durationUnit).toLowerCase() : 'm',
        volatilityCount: Number(g.volatilityCount || 1),
        supportedMarkets: Array.isArray(g.supportedMarkets) && g.supportedMarkets.length ? g.supportedMarkets : ['R_100'],
        payoutPerPoint: Number(g.payoutPerPoint || 1.0),
        stake: Math.max(0.35, Number(g.stake || 2.0)),
        takeProfitPct: Number(g.takeProfitPct || 25),
        maxTicks: Number(g.maxTicks || 28),
        thresholds: g.thresholds || { minMomentumScore: 62, maxSpikeRatio: 2.6, minKoMarginRatio: 1.25, cooldownTicks: 3 },
        builtIn: false,
        aiGenerated: true,
        aiModel: g.ai_model || null,
        version: g.version || 'v1',
        versions: [{ version: g.version || 'v1', savedAt: nowIso, note: 'Criada com KAIZÉN IA (TURBOS)' }],
        createdAt: nowIso,
        updatedAt: nowIso,
        lastBacktest: null,
        usageHistory: [],
        js_code: g.js_code || getBuiltInTurboStrategies()[0].js_code
      };

      try { compileTurboStrategy(newStrat); } catch (err) {
        if (typeof window.toast === 'function') window.toast(`⚠️ Código ajustado para fallback seguro: ${err.message}`);
        newStrat.js_code = getBuiltInTurboStrategies()[0].js_code;
      }

      this.library.unshift(newStrat);
      this.activeStrategyId = newStrat.id;
      this.lastAiGenerated = null;
      this.persistWorkspace();
      this.renderKaizenStudio();
      this.renderAutoPanel();
      if (activateNow) {
        this.applyStrategyDefaults(newStrat.id);
        this.switchSubTab('terminal');
        this.switchOperationMode('auto');
      }
      if (typeof window.toast === 'function') window.toast(`💾 "${newStrat.name}" guardada na biblioteca TURBO.`);
    }

    saveEditedStrategyFromForm() {
      const name = String(document.getElementById('turboEditName')?.value || '').trim();
      const desc = String(document.getElementById('turboEditDesc')?.value || '').trim();
      const volCount = Math.min(6, Math.max(1, parseInt(document.getElementById('turboEditVolCount')?.value || '1', 10) || 1));
      const dirMode = String(document.getElementById('turboEditDirMode')?.value || 'AUTO');
      const durMode = document.getElementById('turboEditDurMode')?.value === 'manual' ? 'manual' : 'auto';
      const durVal = Math.max(1, Math.round(Number(document.getElementById('turboEditDurVal')?.value || 15)));
      const durUnit = DEFAULT_DURATION_UNITS.includes(String(document.getElementById('turboEditDurUnit')?.value || 'm'))
        ? String(document.getElementById('turboEditDurUnit').value)
        : 'm';
      const ppp = Math.max(0.25, Number(document.getElementById('turboEditPpp')?.value || 1.0));
      const stake = Math.max(0.35, Number(document.getElementById('turboEditStake')?.value || 2.0));
      const tpPct = Math.max(5, Number(document.getElementById('turboEditTpPct')?.value || 25));
      const maxTicks = Math.max(3, Math.round(Number(document.getElementById('turboEditMaxTicks')?.value || 28)));
      const jsCode = String(document.getElementById('turboEditCode')?.value || '').trim();

      if (!name) {
        if (typeof window.toast === 'function') window.toast('Informe o nome da estratégia TURBO.');
        return;
      }

      try { compileTurboStrategy({ js_code: jsCode }); } catch (err) {
        if (typeof window.toast === 'function') window.toast(`Erro no código JS: ${err.message}`);
        return;
      }

      const nowIso = new Date().toISOString();
      const existing = this.editingStrategyId ? this.library.find(s => s.id === this.editingStrategyId) : null;
      if (existing) {
        const nextVerNum = (existing.versions?.length || 1) + 1;
        existing.name = name;
        existing.description = desc || existing.description;
        existing.volatilityCount = volCount;
        existing.directionMode = dirMode;
        existing.durationMode = durMode;
        existing.duration = durVal;
        existing.durationUnit = durUnit;
        existing.payoutPerPoint = ppp;
        existing.stake = stake;
        existing.takeProfitPct = tpPct;
        existing.maxTicks = maxTicks;
        existing.js_code = jsCode;
        existing.updatedAt = nowIso;
        existing.version = `v${nextVerNum}`;
        existing.versions = existing.versions || [];
        existing.versions.push({ version: existing.version, savedAt: nowIso, note: 'Editada no KAIZÉN TURBO' });
        this.editingStrategyId = null;
      } else {
        const strat = {
          id: `turbo-custom-${Date.now()}`,
          name,
          description: desc || 'Estratégia personalizada Deriv Turbos.',
          marketType: 'turbos',
          contractType: 'TURBOS',
          directionMode: dirMode,
          durationMode: durMode,
          duration: durVal,
          durationUnit: durUnit,
          volatilityCount: volCount,
          supportedMarkets: TURBO_VOLATILITIES.slice(0, volCount).map(v => v.id),
          payoutPerPoint: ppp,
          stake,
          takeProfitPct: tpPct,
          maxTicks,
          thresholds: { minMomentumScore: 60, maxSpikeRatio: 2.6, minKoMarginRatio: 1.25, cooldownTicks: 3 },
          builtIn: false,
          aiGenerated: false,
          version: 'v1.0',
          versions: [{ version: 'v1.0', savedAt: nowIso, note: 'Criada no Editor Manual TURBOS' }],
          createdAt: nowIso,
          updatedAt: nowIso,
          lastBacktest: null,
          usageHistory: [],
          js_code: jsCode
        };
        this.library.unshift(strat);
        this.activeStrategyId = strat.id;
      }

      this.persistWorkspace();
      this.renderKaizenStudio();
      this.renderAutoPanel();
      if (typeof window.toast === 'function') window.toast('💾 Estratégia TURBO guardada.');
    }

    startEditStrategy(id) {
      this.editingStrategyId = id;
      this.kaizenCollapsed.editor = false;
      this.renderKaizenStudio();
      const ed = document.getElementById('turboManualEditorBox');
      if (ed) ed.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    cancelEditStrategy() {
      this.editingStrategyId = null;
      this.renderKaizenStudio();
    }

    deleteStrategy(id) {
      const idx = this.library.findIndex(s => s.id === id);
      if (idx < 0 || this.library[idx].builtIn) return;
      const [removed] = this.library.splice(idx, 1);
      this.trash.unshift(removed);
      if (this.activeStrategyId === id) this.activeStrategyId = this.library[0]?.id || null;
      this.persistWorkspace();
      this.renderKaizenStudio();
      this.renderAutoPanel();
    }

    restoreStrategy(id) {
      const idx = this.trash.findIndex(s => s.id === id);
      if (idx < 0) return;
      const [item] = this.trash.splice(idx, 1);
      this.library.unshift(item);
      this.persistWorkspace();
      this.renderKaizenStudio();
    }

    exportStrategyJson(id) {
      const strat = this.library.find(s => s.id === id);
      if (!strat) return;
      const blob = new Blob([JSON.stringify({ ...strat, exportedFrom: 'DerivProBot-TURBOS' }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${strat.name.replace(/[^a-z0-9_-]/gi, '_').toLowerCase()}.turbo.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    handleImportFile(input) {
      const file = input?.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || ''));
          if (parsed.marketType && parsed.marketType !== 'turbos') {
            throw new Error('Este ficheiro não é uma estratégia exclusiva TURBOS.');
          }
          const imported = {
            ...parsed,
            id: `turbo-imp-${Date.now()}`,
            marketType: 'turbos',
            contractType: 'TURBOS',
            builtIn: false,
            updatedAt: new Date().toISOString()
          };
          compileTurboStrategy(imported);
          this.library.unshift(imported);
          this.activeStrategyId = imported.id;
          this.persistWorkspace();
          this.renderKaizenStudio();
          this.renderAutoPanel();
          if (typeof window.toast === 'function') window.toast(`📥 "${imported.name}" importada no KAIZÉN TURBO.`);
        } catch (err) {
          if (typeof window.toast === 'function') window.toast(`❌ Falha ao importar JSON: ${err.message}`);
        } finally {
          input.value = '';
        }
      };
      reader.readAsText(file);
    }
    // --------------------------------------------------------------------------
    // DIÁLOGO PERMANENTE, TELEMETRIA E ALAVANCA HORIZONTAL (TURBOS KO)
    // --------------------------------------------------------------------------
    pushDialog(tag, strategyName, market, message) {
      const item = {
        time: new Date().toLocaleTimeString(),
        tag: String(tag || 'INFO').toUpperCase(),
        strategy: String(strategyName || 'TURBOS'),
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
      this.realizedProfitTotal = 0;
      this.realizedLossTotal = 0;
      this.wins = 0;
      this.losses = 0;
      this.sessionNetPL = 0;
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      if (typeof window.toast === 'function') window.toast('↺ Sessão Turbos limpa.');
    }

    computeProximityMetrics(symbol = this.primaryMarket) {
      const buf = this.tickBuffers[symbol] || [];
      const openHere = Object.values(this.openContracts).filter(c => c.market === symbol);
      const openLong = openHere.find(c => c.contractType === 'TURBOSLONG') || null;
      const openShort = openHere.find(c => c.contractType === 'TURBOSSHORT') || null;
      const activeOpen = openLong || openShort || null;
      const qUp = (symbol === this.primaryMarket) ? this.liveQuotes.TURBOSLONG : null;
      const qDn = (symbol === this.primaryMarket) ? this.liveQuotes.TURBOSSHORT : null;
      const curSpot = buf[buf.length - 1]?.price ?? activeOpen?.currentSpot ?? qUp?.spot ?? qDn?.spot ?? 0;

      if (!curSpot || !Number.isFinite(curSpot)) {
        return {
          valid: false,
          curSpot: 0,
          koDownPrice: 0,
          koUpPrice: 0,
          downPct: 50,
          upPct: 50,
          pushDir: 'neutral',
          dangerZone: false,
          isOpenContract: false,
          contractDirection: null
        };
      }

      const fallbackDist = this.estimateOfflineBarrierOffset(symbol, this.stake, this.payoutPerPoint);
      let koLong = qUp?.barrier ? Number(qUp.barrier) : +(curSpot - fallbackDist).toFixed(4);
      let koShort = qDn?.barrier ? Number(qDn.barrier) : +(curSpot + fallbackDist).toFixed(4);
      if (koLong >= curSpot) koLong = +(curSpot - fallbackDist).toFixed(4);
      if (koShort <= curSpot) koShort = +(curSpot + fallbackDist).toFixed(4);

      const snap = this.analyzeMarketSnapshot(symbol);
      let upPct = Number(snap.upMomentumPct || 50);
      let downPct = 100 - upPct;
      let dangerZone = false;
      const isOpenContract = openHere.length > 0;
      const contractDirection = (openLong && openShort) ? 'BOTH' : (openLong ? 'TURBOSLONG' : (openShort ? 'TURBOSSHORT' : null));

      if (openLong) {
        const ko = Number(openLong.barrier);
        const entry = Number(openLong.entrySpot || curSpot);
        const baseDist = Math.max(1e-6, Math.abs(entry - ko));
        if ((curSpot - ko) / baseDist <= 0.35) dangerZone = true;
        koLong = ko;
        if (!openShort) koShort = +(curSpot + baseDist).toFixed(4);
      }
      if (openShort) {
        const ko = Number(openShort.barrier);
        const entry = Number(openShort.entrySpot || curSpot);
        const baseDist = Math.max(1e-6, Math.abs(ko - entry));
        if ((ko - curSpot) / baseDist <= 0.35) dangerZone = true;
        koShort = ko;
        if (!openLong) koLong = +(curSpot - baseDist).toFixed(4);
      }

      const span = Math.max(1e-9, koShort - koLong);
      const posPct = clamp(((curSpot - koLong) / span) * 100, 4, 96);
      const blendedUp = Math.round(clamp(upPct * 0.65 + posPct * 0.35, 5, 95));
      upPct = blendedUp;
      downPct = 100 - upPct;
      if (upPct >= 82 || downPct >= 82) dangerZone = true;

      return {
        valid: buf.length >= 2 || isOpenContract,
        curSpot,
        koDownPrice: koLong,
        koUpPrice: koShort,
        upPct,
        downPct,
        pushDir: upPct >= 54 ? 'up' : (downPct >= 54 ? 'down' : 'neutral'),
        dangerZone,
        isOpenContract,
        contractDirection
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

      const koLoText = m.valid ? this.formatSpotPrice(m.koDownPrice, symbol) : '—';
      const koHiText = m.valid ? this.formatSpotPrice(m.koUpPrice, symbol) : '—';

      if (compact) {
        return `
          <div class="turbo-mini-lever-row">
            <span class="turbo-lever-pct dn ${dnCls}">▼ ${m.downPct}%</span>
            <div class="turbo-lever-track is-mini">
              <div class="turbo-lever-center-tick"></div>
              <div class="turbo-lever-fill-left" style="${fillLeftStyle}"></div>
              <div class="turbo-lever-fill-right" style="${fillRightStyle}"></div>
              <div class="turbo-lever-knob ${knobCls}" style="left:calc(${m.upPct}% - 7px)"></div>
            </div>
            <span class="turbo-lever-pct up ${upCls}">${m.upPct}% ▲</span>
          </div>
          <div class="turbo-mini-barriers"><span>KO↓ ${koLoText}</span><span>KO↑ ${koHiText}</span></div>
        `;
      }

      const pushBadge = m.pushDir === 'up'
        ? `<span class="turbo-lever-status up">▲ Pressão UP ${m.upPct}%</span>`
        : (m.pushDir === 'down'
          ? `<span class="turbo-lever-status dn">▼ Pressão DOWN ${m.downPct}%</span>`
          : `<span class="turbo-lever-status">⚖ Fluxo Neutro 50%</span>`);

      return `
        <div class="turbo-lever-head">
          <div class="turbo-lever-pole">
            <span class="turbo-pole-tag dn">${(m.contractDirection === 'TURBOSLONG' || m.contractDirection === 'BOTH') ? 'KO ATIVO (LONG)' : 'NOCAUTE UP (KO↓)'}</span>
            <b class="turbo-pole-val">${koLoText}</b>
          </div>
          <div class="turbo-lever-mid-info">
            <span class="turbo-lever-title">ALAVANCA DIRECIONAL &amp; ZONA DE NOCAUTE</span>
            ${pushBadge}
          </div>
          <div class="turbo-lever-pole right">
            <span class="turbo-pole-tag up">${(m.contractDirection === 'TURBOSSHORT' || m.contractDirection === 'BOTH') ? 'KO ATIVO (SHORT)' : 'NOCAUTE DOWN (KO↑)'}</span>
            <b class="turbo-pole-val">${koHiText}</b>
          </div>
        </div>
        <div class="turbo-lever-bar-row">
          <span class="turbo-lever-pct dn ${dnCls}">▼ Queda <b>${m.downPct}%</b></span>
          <div class="turbo-lever-track">
            <div class="turbo-lever-center-tick"></div>
            <div class="turbo-lever-fill-left" style="${fillLeftStyle}"></div>
            <div class="turbo-lever-fill-right" style="${fillRightStyle}"></div>
            <div class="turbo-lever-knob ${knobCls}" style="left:calc(${m.upPct}% - 10px)"></div>
          </div>
          <span class="turbo-lever-pct up ${upCls}"><b>${m.upPct}%</b> Subida ▲</span>
        </div>
      `;
    }

    // --------------------------------------------------------------------------
    // GRÁFICOS TURBOS: DERIV / VELAS / HEIKIN-ASHI + MINI-GRÁFICOS (1..6 VOLS)
    // --------------------------------------------------------------------------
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

    scheduleChartDraw() {
      if (this._chartRaf) return;
      this._chartRaf = requestAnimationFrame(() => {
        this._chartRaf = null;
        this.drawChart();
        this.drawMiniCharts();
      });
    }

    drawChart() {
      const canvas = document.getElementById('turboMainChartCanvas');
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const rect = canvas.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width || canvas.parentElement?.clientWidth || 720));
      const height = Math.max(260, Math.floor(rect.height || (this.chartExpanded ? 520 : 410)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.save();
      try {
        ctx.scale(dpr, dpr);

        const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
        bgGrad.addColorStop(0, '#0e1116');
        bgGrad.addColorStop(1, '#090b0f');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, width, height);

        const ticks = (this.tickBuffers[this.primaryMarket] || []).filter(t => Number.isFinite(Number(t?.price)));
        if (ticks.length < 3) {
          ctx.fillStyle = '#8b99a8';
          ctx.font = '600 13px Plus Jakarta Sans, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`A carregar ticks TURBOS de ${this.primaryMarket}...`, width / 2, height / 2);
          return;
        }

        const padLeft = 12;
        const padRight = 76;
        const padTop = 20;
        const padBottom = 26;
        const totalPlotW = Math.max(100, width - padLeft - padRight);
        const plotH = Math.max(90, height - padTop - padBottom);

        const mode = this.chartMode;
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
        if (!series.length) return;

        const baseVisible = isCandleStyle ? 38 : 60;
        const visibleCount = clamp(Math.round(baseVisible / this.chartZoom), 12, series.length);
        const maxPan = Math.max(0, series.length - visibleCount);
        this.chartPanOffset = clamp(this.chartPanOffset, 0, maxPan);

        const endIdx = series.length - this.chartPanOffset;
        const startIdx = Math.max(0, endIdx - visibleCount);
        const view = series.slice(startIdx, endIdx);
        if (!view.length) return;

        const hasRightCorridor = this.chartPanOffset === 0;
        const dataPlotW = hasRightCorridor ? Math.round(totalPlotW * 0.72) : totalPlotW;

        const closes = series.map(s => s.close);
        const ema9All = this.indicators.ema9 ? computeEMA(closes, 9) : null;
        const ema21All = this.indicators.ema21 ? computeEMA(closes, 21) : null;
        const envAll = this.indicators.volBand ? computeVolEnvelope(closes, 14) : null;

        const curSpot = ticks[ticks.length - 1].price;
        const openHere = Object.values(this.openContracts).filter(c => c.market === this.primaryMarket);
        const openLong = openHere.find(c => c.contractType === 'TURBOSLONG') || null;
        const openShort = openHere.find(c => c.contractType === 'TURBOSSHORT') || null;
        const qUp = this.liveQuotes.TURBOSLONG;
        const qDn = this.liveQuotes.TURBOSSHORT;
        const fallbackOff = this.estimateOfflineBarrierOffset(this.primaryMarket, this.stake, this.payoutPerPoint);

        let koLongBarrier = openLong && Number.isFinite(Number(openLong.barrier))
          ? Number(openLong.barrier)
          : ((qUp && qUp.market === this.primaryMarket && qUp.barrier) ? Number(qUp.barrier) : (curSpot - fallbackOff));
        let koShortBarrier = openShort && Number.isFinite(Number(openShort.barrier))
          ? Number(openShort.barrier)
          : ((qDn && qDn.market === this.primaryMarket && qDn.barrier) ? Number(qDn.barrier) : (curSpot + fallbackOff));
        const isRealQuote = Boolean(openHere.length ? openHere.some(c => c.mode === 'real') : (qUp?.isRealQuote || qDn?.isRealQuote));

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
          if (openHere.length) {
            openHere.forEach(c => {
              if (Number.isFinite(Number(c.barrier))) {
                minP = Math.min(minP, Number(c.barrier));
                maxP = Math.max(maxP, Number(c.barrier));
              }
              if (Number.isFinite(Number(c.entrySpot))) {
                minP = Math.min(minP, Number(c.entrySpot));
                maxP = Math.max(maxP, Number(c.entrySpot));
              }
            });
          } else {
            minP = Math.min(minP, koLongBarrier);
            maxP = Math.max(maxP, koShortBarrier);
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

        // Grade horizontal + eixo Y direito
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

        // Eixo X tempo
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
          ctx.fillText(dt.toTimeString().slice(0, 8), vx, height - 7);
        }

        // Zonas & Linhas de Barreira Knockout (KO) — suporta UP, DOWN e UP+DOWN simultâneos
        if (hasRightCorridor) {
          const corrX = xSpot;
          ctx.save();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(corrX, padTop);
          ctx.lineTo(corrX, padTop + plotH);
          ctx.stroke();
          ctx.restore();

          if (openHere.length) {
            openHere.forEach(c => {
              if (!Number.isFinite(Number(c.barrier))) return;
              const isLong = c.contractType === 'TURBOSLONG';
              const yKo = clamp(yForPrice(c.barrier), padTop + 4, padTop + plotH - 4);
              ctx.save();
              ctx.fillStyle = isLong ? 'rgba(255, 77, 109, 0.13)' : 'rgba(251, 113, 133, 0.13)';
              if (isLong) {
                ctx.fillRect(padLeft, yKo, totalPlotW, Math.max(2, (padTop + plotH) - yKo));
              } else {
                ctx.fillRect(padLeft, padTop, totalPlotW, Math.max(2, yKo - padTop));
              }
              ctx.strokeStyle = isLong ? '#00d09c' : '#ff5570';
              ctx.lineWidth = 1.8;
              ctx.beginPath();
              ctx.moveTo(padLeft, yKo);
              ctx.lineTo(padLeft + totalPlotW, yKo);
              ctx.stroke();

              ctx.fillStyle = isLong ? '#00f5a0' : '#ff8ea0';
              ctx.font = 'bold 11px ui-monospace, monospace';
              ctx.textAlign = 'left';
              ctx.fillText(`KO ${isLong ? 'UP' : 'DN'} ${this.formatSpotPrice(c.barrier)}`, corrX + 8, clamp(isLong ? yKo + 14 : yKo - 6, padTop + 12, padTop + plotH - 4));
              ctx.restore();
            });
          } else {
            const yShort = clamp(yForPrice(koShortBarrier), padTop + 4, padTop + plotH - 4);
            const yLong = clamp(yForPrice(koLongBarrier), padTop + 4, padTop + plotH - 4);

            ctx.fillStyle = 'rgba(0, 208, 156, 0.06)';
            ctx.fillRect(corrX, yShort, Math.max(24, (padLeft + totalPlotW) - corrX), Math.max(2, yLong - yShort));

            ctx.strokeStyle = '#ff6b81';
            ctx.lineWidth = 1.3;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(corrX, yShort);
            ctx.lineTo(padLeft + totalPlotW, yShort);
            ctx.stroke();

            ctx.strokeStyle = '#00d09c';
            ctx.beginPath();
            ctx.moveTo(corrX, yLong);
            ctx.lineTo(padLeft + totalPlotW, yLong);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.font = '700 11px ui-monospace, monospace';
            ctx.textAlign = 'left';
            ctx.fillStyle = '#ff8ea0';
            ctx.fillText(`KO↓ +${this.formatBarrierDelta(koShortBarrier - curSpot)}`, corrX + 8, Math.max(padTop + 12, yShort - 5));
            ctx.fillStyle = '#00e5a3';
            ctx.fillText(`KO↑ -${this.formatBarrierDelta(curSpot - koLongBarrier)}`, corrX + 8, Math.min(padTop + plotH - 4, yLong + 14));
          }
        }

        // Banda de Volatilidade opcional
        if (envAll) {
          ctx.save();
          ctx.strokeStyle = 'rgba(168, 85, 247, 0.5)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          let sU = false;
          view.forEach((_, i) => {
            const v = envAll.upper[startIdx + i];
            if (v === null) return;
            if (!sU) { ctx.moveTo(xForIndex(i), yForPrice(v)); sU = true; }
            else ctx.lineTo(xForIndex(i), yForPrice(v));
          });
          ctx.stroke();
          ctx.beginPath();
          let sL = false;
          view.forEach((_, i) => {
            const v = envAll.lower[startIdx + i];
            if (v === null) return;
            if (!sL) { ctx.moveTo(xForIndex(i), yForPrice(v)); sL = true; }
            else ctx.lineTo(xForIndex(i), yForPrice(v));
          });
          ctx.stroke();
          ctx.restore();
        }

        // Série principal (Deriv / Velas / Heikin-Ashi)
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
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(x, yForPrice(c.high));
            ctx.lineTo(x, yForPrice(c.low));
            ctx.stroke();

            ctx.fillStyle = color;
            ctx.fillRect(x - bodyW / 2, Math.min(yOpen, yClose), bodyW, Math.max(2, Math.abs(yClose - yOpen)));
          });
        } else {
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
          areaGrad.addColorStop(0, 'rgba(56, 189, 248, 0.11)');
          areaGrad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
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

        // Linhas de entrada de todos os contratos abertos neste mercado
        openHere.forEach(c => {
          if (!Number.isFinite(Number(c.entrySpot))) return;
          const yEnt = yForPrice(c.entrySpot);
          ctx.save();
          ctx.strokeStyle = c.contractType === 'TURBOSLONG' ? 'rgba(0, 208, 156, 0.65)' : 'rgba(255, 85, 112, 0.65)';
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(padLeft, yEnt);
          ctx.lineTo(padLeft + totalPlotW, yEnt);
          ctx.stroke();
          ctx.restore();
        });

        // Marcadores de entrada / saída
        const minEp = view[0].epochStart;
        const maxEp = view[view.length - 1].epochEnd;
        this.chartMarkers.filter(m => m.symbol === this.primaryMarket && m.epoch >= minEp && m.epoch <= maxEp).forEach(m => {
          const idx = view.findIndex(v => m.epoch >= v.epochStart && m.epoch <= v.epochEnd);
          if (idx < 0 || !Number.isFinite(Number(m.price))) return;
          const mx = xForIndex(idx);
          const my = yForPrice(m.price);
          ctx.save();
          if (m.kind === 'entry') {
            ctx.fillStyle = m.label === 'DOWN' ? '#ff5570' : '#00d09c';
            ctx.beginPath();
            ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          } else {
            const cCol = m.kind === 'loss' ? '#ff4d6d' : '#00d09c';
            ctx.fillStyle = cCol;
            ctx.beginPath();
            ctx.arc(mx, my, 5.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.font = 'bold 10px Plus Jakarta Sans, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(m.label || m.kind.toUpperCase(), mx, my - 10);
          }
          ctx.restore();
        });

        // Spot dot + pill branca direita
        const ySpot = yForPrice(curSpot);
        if (hasRightCorridor) {
          ctx.save();
          ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
          ctx.beginPath();
          ctx.arc(xSpot, ySpot, 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(xSpot, ySpot, 4, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(xSpot, ySpot);
          ctx.lineTo(padLeft + totalPlotW, ySpot);
          ctx.stroke();
          ctx.restore();
        }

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

        // Badges P/L empilhadas para todos os contratos abertos neste mercado
        openHere.forEach((c, idx) => {
          const dirLbl = c.contractType === 'TURBOSLONG' ? '▲ UP' : '▼ DOWN';
          const badgeTxt = `${dirLbl} · ${c.tickCount}t · ${fmtSignedUsd(c.profit)} (${c.profitPct >= 0 ? '+' : ''}${c.profitPct.toFixed(1)}%)`;
          const by = padTop + 6 + idx * 26;
          ctx.save();
          ctx.font = 'bold 11px ui-monospace, monospace';
          const bw = ctx.measureText(badgeTxt).width + 18;
          ctx.fillStyle = c.profit >= 0 ? 'rgba(0, 208, 156, 0.18)' : 'rgba(255, 77, 109, 0.22)';
          this.drawRoundedRect(ctx, padLeft + 10, by, bw, 22, 6);
          ctx.fill();
          ctx.strokeStyle = c.profit >= 0 ? '#00d09c' : '#ff4d6d';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = c.profit >= 0 ? '#00f5a0' : '#ff8ea0';
          ctx.textAlign = 'left';
          ctx.fillText(badgeTxt, padLeft + 19, by + 15);
          ctx.restore();
        });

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
            const tipY = padTop + 6 + openHere.length * 26;
            ctx.fillStyle = 'rgba(14, 17, 22, 0.94)';
            ctx.fillRect(padLeft + 10, tipY, tw, 22);
            ctx.strokeStyle = '#2c3543';
            ctx.strokeRect(padLeft + 10, tipY, tw, 22);
            ctx.fillStyle = '#f1f5f9';
            ctx.textAlign = 'left';
            ctx.fillText(tipText, padLeft + 18, tipY + 15);
          }
        }

        const durInfo = this.resolveEffectiveDuration(this.primaryMarket);
        ctx.fillStyle = isRealQuote ? '#4eb3ff' : '#7a8797';
        ctx.font = '600 10px Plus Jakarta Sans, sans-serif';
        ctx.textAlign = 'left';
        const styleLabel = mode === 'deriv' ? 'Deriv Spot' : (mode === 'candle' ? `Velas ${this.candleTicks}t` : `Heikin-Ashi ${this.candleTicks}t`);
        ctx.fillText(`${styleLabel} · TURBOS $${Number(this.payoutPerPoint).toFixed(2)}/pt · Duração ${durInfo.label} (${isRealQuote ? 'Deriv API' : 'Prévia Local'})`, padLeft + 8, padTop + plotH - 8);
      } catch (_) {
      } finally {
        ctx.restore();
      }
    }

    drawMiniCharts() {
      const canvases = document.querySelectorAll('canvas[data-turbo-mini-chart-sym]');
      if (!canvases.length) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      canvases.forEach(canvas => {
        const sym = canvas.getAttribute('data-turbo-mini-chart-sym');
        if (!sym) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const rect = canvas.getBoundingClientRect();
        const width = Math.max(180, Math.floor(rect.width || canvas.parentElement?.clientWidth || 240));
        const height = 92;
        if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
          canvas.width = width * dpr;
          canvas.height = height * dpr;
        }

        ctx.save();
        try {
          ctx.scale(dpr, dpr);
          ctx.fillStyle = '#090c11';
          ctx.fillRect(0, 0, width, height);

          const ticks = (this.tickBuffers[sym] || []).filter(t => Number.isFinite(Number(t?.price))).slice(-40);
          if (ticks.length < 2) {
            ctx.fillStyle = '#64748b';
            ctx.font = '600 11px Plus Jakarta Sans, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`Carregando ${sym}...`, width / 2, height / 2 + 4);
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
            minP = Math.min(minP, prox.koDownPrice);
            maxP = Math.max(maxP, prox.koUpPrice);
          }
          const span = Math.max(1e-6, maxP - minP);
          minP -= span * 0.14;
          maxP += span * 0.14;

          const padL = 6, padR = 54, padT = 8, padB = 8;
          const plotW = Math.max(60, width - padL - padR);
          const plotH = height - padT - padB;
          const yFor = p => padT + ((maxP - p) / (maxP - minP)) * plotH;
          const xFor = i => padL + (i / Math.max(1, ticks.length - 1)) * plotW;

          if (prox.valid) {
            const yHi = yFor(prox.koUpPrice);
            const yLo = yFor(prox.koDownPrice);
            ctx.strokeStyle = 'rgba(255, 107, 129, 0.55)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(padL, yHi);
            ctx.lineTo(padL + plotW, yHi);
            ctx.stroke();

            ctx.strokeStyle = 'rgba(0, 208, 156, 0.55)';
            ctx.beginPath();
            ctx.moveTo(padL, yLo);
            ctx.lineTo(padL + plotW, yLo);
            ctx.stroke();
            ctx.setLineDash([]);
          }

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

          const ySpot = yFor(curSpot);
          const xSpot = xFor(ticks.length - 1);
          ctx.fillStyle = sym === this.primaryMarket ? '#38bdf8' : '#ffffff';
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
        } catch (_) {
        } finally {
          ctx.restore();
        }
      });
    }

    bindChartInteractions() {
      const canvas = document.getElementById('turboMainChartCanvas');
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
          this.chartPanOffset = Math.max(0, this.panStartOffset + Math.round(dx / 12));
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
    // ESTILOS CSS & ESTRUTURA DOM COMPLETA DE #screen-turbos
    // --------------------------------------------------------------------------
    injectStyles() {
      if (document.getElementById('turboEngineStyles')) return;
      const st = document.createElement('style');
      st.id = 'turboEngineStyles';
      st.textContent = `
        .turbo-shell{max-width:1560px;margin:0 auto;display:flex;flex-direction:column;gap:12px;padding-bottom:32px}
        .turbo-header{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;background:#0e1217;border:1px solid #1e2630;border-radius:12px}
        .turbo-title-group{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
        .turbo-badge-market{font-size:11px;font-weight:800;letter-spacing:.04em;color:#38bdf8}
        .turbo-badge-mode{font-size:11px;font-weight:700;color:#7dd3fc}
        .turbo-badge-mode.real{color:#ff8ea0}
        .turbo-subtabs{display:flex;gap:8px;flex-wrap:wrap}
        .turbo-kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
        .turbo-kpi{background:#0e1217;border:1px solid #1c242e;border-radius:10px;padding:10px 12px;min-width:0}
        .turbo-kpi-lbl{font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#8291a3;font-weight:700}
        .turbo-kpi-val{font-size:17px;font-weight:800;margin-top:3px;color:#f1f5f9;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .turbo-kpi-val.profit{color:#00d09c}.turbo-kpi-val.loss{color:#ff5570}.turbo-kpi-val.pot{color:#4eb3ff}
        .turbo-kpi small{display:block;font-size:10.5px;color:#6c7a8b;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .turbo-main-grid{display:grid;grid-template-columns:1.65fr 0.78fr;gap:14px;align-items:start}
        .turbo-chart-card,.turbo-panel-card{background:#0e1217;border:1px solid #1d2530;border-radius:12px;padding:12px 14px}
        .turbo-top-vol-bar{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;background:#131820;border:1px solid #222b37;border-radius:10px;margin-bottom:10px}
        .turbo-vol-tabs{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
        .turbo-vol-tab{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;background:#0c1016;border:1px solid #252f3d;color:#cbd5e1;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
        .turbo-vol-tab.is-active{background:#192330;border-color:#4eb3ff;color:#ffffff}
        .turbo-chart-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
        .turbo-mode-switch,.turbo-style-switch{display:inline-flex;background:#131820;border:1px solid #232c38;border-radius:8px;padding:2px;gap:2px}
        .turbo-mode-switch .btn,.turbo-style-switch .btn{border:0;border-radius:6px;padding:5px 10px;white-space:nowrap}
        .turbo-chart-wrap{position:relative;height:420px;border:1px solid #1b232e;border-radius:10px;overflow:hidden;background:#090b0f;transition:height .18s ease}
        .turbo-chart-wrap.expanded{height:540px}
        .turbo-chart-wrap canvas{width:100%;height:100%;display:block;cursor:grab}
        .turbo-chart-wrap canvas:active{cursor:grabbing}
        .turbo-vol-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin-top:10px}
        .turbo-vol-card{background:#12171f;border:1px solid #222b37;border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:7px}
        .turbo-vol-card.is-primary{border-color:#4eb3ff}
        .turbo-mini-canvas{width:100%;height:92px;display:block;border-radius:7px;border:1px solid #1d2632;background:#090c11;cursor:pointer}
        .turbo-lever-card{margin-top:8px;padding:9px 12px;background:linear-gradient(180deg,#131923,#0e131b);border:1px solid #232d3b;border-radius:10px;display:flex;flex-direction:column;gap:7px;font-variant-numeric:tabular-nums}
        .turbo-lever-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
        .turbo-lever-pole{display:flex;flex-direction:column;gap:1px;min-width:0}
        .turbo-lever-pole.right{text-align:right;align-items:flex-end}
        .turbo-pole-tag{font-size:9px;font-weight:800;letter-spacing:.06em;color:#74859a}
        .turbo-pole-tag.dn{color:#ff8ea0}.turbo-pole-tag.up{color:#00d09c}
        .turbo-pole-val{font-size:12px;font-family:ui-monospace,SFMono-Regular,monospace;color:#f1f5f9}
        .turbo-lever-mid-info{display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center}
        .turbo-lever-title{font-size:9.5px;font-weight:800;letter-spacing:.08em;color:#7e8fa3}
        .turbo-lever-status{font-size:11px;font-weight:800;color:#cbd5e1}
        .turbo-lever-status.up{color:#00f5a0}.turbo-lever-status.dn{color:#ff6b81}
        .turbo-lever-bar-row,.turbo-mini-lever-row{display:flex;align-items:center;gap:10px}
        .turbo-mini-lever-row{gap:7px}
        .turbo-lever-pct{font-size:11.5px;font-weight:700;color:#94a3b8;white-space:nowrap;min-width:86px}
        .turbo-lever-pct.up{text-align:right}.turbo-lever-pct.is-up,.turbo-lever-pct.is-hot-up{color:#00f5a0}.turbo-lever-pct.is-dn,.turbo-lever-pct.is-hot-dn{color:#ff6b81}
        .turbo-mini-lever-row .turbo-lever-pct{min-width:44px;font-size:10.5px}
        .turbo-lever-track{position:relative;flex:1;height:12px;border-radius:999px;background:linear-gradient(90deg,rgba(255,77,109,.16) 0%,#10161e 50%,rgba(0,208,156,.16) 100%);border:1px solid #263140;box-shadow:inset 0 2px 5px rgba(0,0,0,.65)}
        .turbo-lever-track.is-mini{height:8px}
        .turbo-lever-center-tick{position:absolute;left:50%;top:1px;bottom:1px;width:2px;transform:translateX(-50%);background:#3b495d;border-radius:2px;z-index:1}
        .turbo-lever-fill-left{position:absolute;top:1px;bottom:1px;border-radius:999px 0 0 999px;background:linear-gradient(90deg,#ff4d6d,#f59e0b);transition:left .14s cubic-bezier(.22,1,.36,1),width .14s cubic-bezier(.22,1,.36,1)}
        .turbo-lever-fill-right{position:absolute;top:1px;bottom:1px;border-radius:0 999px 999px 0;background:linear-gradient(90deg,#38bdf8,#00e5a3);transition:left .14s cubic-bezier(.22,1,.36,1),width .14s cubic-bezier(.22,1,.36,1)}
        .turbo-lever-knob{position:absolute;top:50%;width:20px;height:20px;transform:translateY(-50%);border-radius:999px;background:radial-gradient(circle at 35% 30%,#ffffff,#cbd5e1 65%,#64748b);border:2px solid #0f172a;box-shadow:0 0 12px rgba(255,255,255,.35);transition:left .14s cubic-bezier(.22,1,.36,1),box-shadow .14s ease;z-index:2}
        .turbo-lever-track.is-mini .turbo-lever-knob{width:14px;height:14px}
        .turbo-lever-knob.is-up{box-shadow:0 0 12px rgba(0,229,163,.72);border-color:#00d09c}
        .turbo-lever-knob.is-dn{box-shadow:0 0 12px rgba(255,77,109,.72);border-color:#ff4d6d}
        .turbo-lever-knob.is-danger{box-shadow:0 0 16px rgba(255,77,109,.95);border-color:#ffffff}
        .turbo-mini-lever{background:#0e131a;border:1px solid #1e2734;border-radius:8px;padding:6px 8px;display:flex;flex-direction:column;gap:4px;font-variant-numeric:tabular-nums}
        .turbo-mini-barriers{display:flex;justify-content:space-between;font-size:9.5px;color:#74859a;font-family:ui-monospace,monospace}
        .turbo-trade-dock{margin-top:10px;padding-top:10px;border-top:1px solid #1d2530;display:flex;flex-direction:column;gap:10px}
        .turbo-param-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
        .turbo-param-tile{background:#161b23;border:1px solid #242d3a;border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:3px;min-width:0}
        .turbo-param-tile label{font-size:10.5px;color:#8b99ab;font-weight:600;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .turbo-param-tile select,.turbo-param-tile input{background:transparent;border:0;color:#ffffff;font-size:14px;font-weight:800;text-align:center;width:100%;padding:2px 4px;outline:none;font-variant-numeric:tabular-nums}
        .turbo-param-tile select option{background:#121720;color:#ffffff}
        .turbo-dur-wrap{display:flex;flex-direction:column;gap:4px}
        .turbo-dur-mode-btn{background:#101622;border:1px solid #2b384d;color:#7dd3fc;border-radius:6px;padding:2px 6px;font-size:10px;font-weight:800;cursor:pointer}
        .turbo-dur-mode-btn.is-auto{background:rgba(56,189,248,.16);border-color:#38bdf8;color:#e0f2fe}
        .turbo-dur-inputs{display:flex;align-items:center;justify-content:center;gap:4px}
        .turbo-dur-inputs select,.turbo-dur-inputs input{font-size:12.5px;padding:2px 2px}
        .turbo-action-row{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap}
        .turbo-btn-up,.turbo-btn-down,.turbo-btn-dual,.turbo-btn-exit-up,.turbo-btn-exit-dn,.turbo-btn-dual-exit{flex:1.15;min-width:130px;border:0;border-radius:999px;padding:11px 14px;font-weight:900;font-size:13.5px;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;transition:filter .15s ease,transform .08s ease;font-variant-numeric:tabular-nums}
        .turbo-btn-up{background:#00d09c;color:#05221a}
        .turbo-btn-down{background:#ff4d6d;color:#ffffff}
        .turbo-btn-dual{background:linear-gradient(135deg,#00d09c 0%,#38bdf8 50%,#ff4d6d 100%);color:#06121b}
        .turbo-btn-exit-up{background:linear-gradient(135deg,#f59e0b,#d97706);color:#190e02;border:1px solid #fbbf24}
        .turbo-btn-exit-dn{background:linear-gradient(135deg,#fb923c,#ea580c);color:#1f0a02;border:1px solid #fdba74}
        .turbo-btn-dual-exit{background:linear-gradient(135deg,#f59e0b,#ef4444);color:#ffffff;border:1px solid #fca5a5}
        .turbo-btn-up:hover,.turbo-btn-down:hover,.turbo-btn-dual:hover,.turbo-btn-exit-up:hover,.turbo-btn-exit-dn:hover,.turbo-btn-dual-exit:hover{filter:brightness(1.08)}
        .turbo-btn-exit-up:disabled,.turbo-btn-exit-dn:disabled,.turbo-btn-dual-exit:disabled{opacity:.55;cursor:not-allowed}
        .turbo-btn-sell{flex:1;min-width:120px;background:#f59e0b;color:#1b1102;border:0;border-radius:999px;padding:11px 14px;font-weight:900;font-size:14px;cursor:pointer}
        .turbo-btn-sell:disabled{opacity:.38;cursor:not-allowed}
        .turbo-dialog-feed{max-height:84px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin-top:8px;transition:max-height .18s ease}
        .turbo-dialog-feed.expanded{max-height:300px}
        .turbo-dlg-item{display:flex;gap:8px;align-items:flex-start;padding:5px 8px;border-radius:7px;background:#12171e;border:1px solid #1d2530;font-size:11.5px;line-height:1.38}
        .turbo-dlg-tag{font-size:9.5px;font-weight:800;padding:1px 5px;border-radius:4px;flex-shrink:0;background:#1b2838;color:#7dd3fc}
        .turbo-dlg-tag.win,.turbo-dlg-tag.compra{background:rgba(0,208,156,.16);color:#00d09c}
        .turbo-dlg-tag.loss,.turbo-dlg-tag.recusa,.turbo-dlg-tag.risco{background:rgba(255,85,112,.16);color:#ff8ea0}
        .turbo-dlg-tag.venda{background:rgba(245,158,11,.18);color:#fcd34d}
        .turbo-kaizen-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
        .turbo-kaizen-card-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
        .turbo-lib-item{background:#12171f;border:1px solid #1e2733;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px}
        .turbo-lib-item.active{border-color:#38bdf8}
        @media(max-width:1120px){.turbo-main-grid,.turbo-kaizen-grid{grid-template-columns:1fr}.turbo-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.turbo-param-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:650px){.turbo-chart-wrap{height:320px}.turbo-chart-wrap.expanded{height:430px}.turbo-kpi-val{font-size:15px}.turbo-lever-pct{min-width:74px;font-size:10.5px}}
      `;
      document.head.appendChild(st);
    }

    ensureDom() {
      const container = document.getElementById('screen-turbos');
      if (!container || this.domRendered) return;
      this.domRendered = true;

      if (!this._resizeBound) {
        this._resizeBound = true;
        window.addEventListener('resize', () => {
          const scr = document.getElementById('screen-turbos');
          if (scr && scr.classList.contains('active')) this.scheduleChartDraw();
        });
      }

      container.innerHTML = `
        <div class="turbo-shell">
          <div class="turbo-header" id="turboHeaderBar"></div>
          <div id="turboTerminalView">
            <div class="turbo-kpi-grid" id="turboFinancialCards"></div>

            <div class="turbo-main-grid" style="margin-top:12px">
              <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
                <div class="turbo-chart-card">
                  <div class="turbo-top-vol-bar" id="turboTopVolBar"></div>
                  <div class="turbo-vol-grid" id="turboVolCardsGrid" style="display:none;margin-bottom:10px"></div>

                  <div class="turbo-chart-toolbar">
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                      <div class="turbo-style-switch">
                        <button type="button" class="btn small" id="turboChartDerivBtn" onclick="TurbosEngine.setChartMode('deriv')">📈 Deriv</button>
                        <button type="button" class="btn small" id="turboChartCandleBtn" onclick="TurbosEngine.setChartMode('candle')">🕯 Velas</button>
                        <button type="button" class="btn small" id="turboChartHeikinBtn" onclick="TurbosEngine.setChartMode('heikin')">〰 Heikin-Ashi</button>
                      </div>
                      <select id="turboCandleGroupSelect" class="hibrida-select" onchange="TurbosEngine.setCandleTicks(this.value)" title="Ticks por vela">
                        <option value="3">3t/vela</option>
                        <option value="5" selected>5t/vela</option>
                        <option value="10">10t/vela</option>
                      </select>
                      <div class="turbo-mode-switch">
                        <button type="button" class="btn small" id="turboOpModeManualBtn" style="font-weight:800" onclick="TurbosEngine.setOperationMode('manual')">🖐 Manual</button>
                        <button type="button" class="btn small" id="turboOpModeAutoBtn" style="font-weight:800" onclick="TurbosEngine.setOperationMode('auto')">🤖 Estratégia</button>
                      </div>
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                      <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;color:#93a2b4"><input type="checkbox" id="turboIndEma9" onchange="TurbosEngine.toggleIndicator('ema9',this.checked)">EMA 9</label>
                      <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;color:#93a2b4"><input type="checkbox" id="turboIndEma21" onchange="TurbosEngine.toggleIndicator('ema21',this.checked)">EMA 21</label>
                      <label style="font-size:11px;display:inline-flex;align-items:center;gap:3px;color:#93a2b4"><input type="checkbox" id="turboIndVolBand" onchange="TurbosEngine.toggleIndicator('volBand',this.checked)">Banda</label>
                      <button type="button" class="btn small" onclick="TurbosEngine.zoomChart(0.82)">🔍-</button>
                      <button type="button" class="btn small" onclick="TurbosEngine.zoomChart(1.22)">🔍+</button>
                      <button type="button" class="btn small" onclick="TurbosEngine.resetChartView()">⟲</button>
                      <button type="button" class="btn small" id="turboChartExpandBtn" onclick="TurbosEngine.toggleChartExpanded()">⛶</button>
                    </div>
                  </div>

                  <div id="turboChartLiveMeta" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;margin-bottom:6px;color:#b8c7d8"></div>
                  <div class="turbo-chart-wrap" id="turboChartWrap"><canvas id="turboMainChartCanvas"></canvas></div>
                  <div class="turbo-lever-card" id="turboProximityLeverCard"></div>

                  <div class="turbo-trade-dock">
                    <div class="turbo-param-tiles">
                      <div class="turbo-param-tile">
                        <label>Payout por ponto ($)</label>
                        <select id="turboPayoutPerPointSelect" onchange="TurbosEngine.setPayoutPerPoint(this.value)"></select>
                      </div>
                      <div class="turbo-param-tile">
                        <label>Duração <button type="button" id="turboDurationModeBtn" class="turbo-dur-mode-btn" onclick="TurbosEngine.toggleDurationMode()">Manual</button></label>
                        <div class="turbo-dur-wrap" id="turboDurationControlBox">
                          <div class="turbo-dur-inputs" id="turboDurationManualInputs">
                            <select id="turboDurationPresetSelect" onchange="TurbosEngine.setDurationPreset(this.value)" title="Predefinição de duração">
                              <option value="1m">1m</option>
                              <option value="5m">5m</option>
                              <option value="15m" selected>15m</option>
                              <option value="30m">30m</option>
                              <option value="1h">1h</option>
                              <option value="2h">2h</option>
                              <option value="4h">4h</option>
                              <option value="1d">1d</option>
                            </select>
                            <input id="turboDurationCustomVal" type="number" min="1" max="1440" value="15" style="width:46px" onchange="TurbosEngine.setCustomDuration(this.value, document.getElementById('turboDurationCustomUnit').value)">
                            <select id="turboDurationCustomUnit" style="width:44px" onchange="TurbosEngine.setCustomDuration(document.getElementById('turboDurationCustomVal').value, this.value)">
                              <option value="m" selected>m</option>
                              <option value="h">h</option>
                              <option value="d">d</option>
                            </select>
                          </div>
                          <div id="turboDurationAutoLabel" style="display:none;text-align:center;font-size:12.5px;font-weight:800;color:#7dd3fc;padding:2px 0">🤖 Robô IA: 15m</div>
                        </div>
                      </div>
                      <div class="turbo-param-tile">
                        <label>Take Profit ($)</label>
                        <input id="turboTakeProfitInput" type="number" min="0" step="0.5" value="0" placeholder="-" onchange="TurbosEngine.setTakeProfit(this.value)">
                      </div>
                      <div class="turbo-param-tile">
                        <label>Estaca / Stake ($)</label>
                        <input id="turboStakeInput" type="number" min="0.35" step="0.05" value="2.00" onchange="TurbosEngine.setStake(this.value)">
                      </div>
                    </div>

                    <div id="turboManualControlsBox"></div>
                    <div id="turboAutoControlsBox" style="display:none"></div>
                  </div>
                </div>
              </div>

              <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
                <div class="turbo-panel-card" id="turboDialogCard">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">
                    <b style="font-size:12.5px;color:#f1f5f9">💬 Diário Permanente (TURBOS)</b>
                    <div style="display:flex;gap:4px;flex-wrap:wrap">
                      <button type="button" class="btn small" onclick="TurbosEngine.setDialogFilter('all')">Todos</button>
                      <button type="button" class="btn small" onclick="TurbosEngine.setDialogFilter('trades')">Ordens</button>
                      <button type="button" class="btn small" onclick="TurbosEngine.setDialogFilter('rejects')">Recusas</button>
                      <button type="button" class="btn small" id="turboDialogToggleBtn" onclick="TurbosEngine.toggleDialogExpanded()">⤢ Estender</button>
                    </div>
                  </div>
                  <div class="turbo-dialog-feed" id="turboDialogFeed"></div>
                </div>

                <div class="turbo-panel-card">
                  <b style="font-size:13px;color:#f1f5f9">⚡ Contratos Turbos Ativos (Tempo Real)</b>
                  <div id="turboActiveContractsBox" style="margin-top:8px"></div>
                </div>

                <div class="turbo-panel-card">
                  <details>
                    <summary style="cursor:pointer;font-size:12.5px;font-weight:800;color:#7dd3fc">🛡 Limites de Risco &amp; Proteção TURBOS</summary>
                    <div class="row" style="margin-top:10px">
                      <div class="field"><label>Stake Máx ($)</label><input id="turboRiskMaxStake" type="number" min="0.35" step="0.5" onchange="TurbosEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Exposição Máx ($)</label><input id="turboRiskMaxExp" type="number" min="0.35" step="1" onchange="TurbosEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Contratos Simult.</label><input id="turboRiskMaxSim" type="number" min="1" max="6" onchange="TurbosEngine.updateRiskConfig()"></div>
                    </div>
                    <div class="row" style="margin-top:8px">
                      <div class="field"><label>Stop Loss Sessão ($)</label><input id="turboRiskStopLoss" type="number" min="0" step="1" onchange="TurbosEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Meta Lucro ($)</label><input id="turboRiskStopWin" type="number" min="0" step="1" onchange="TurbosEngine.updateRiskConfig()"></div>
                      <div class="field"><label>Cooldown (ticks)</label><input id="turboRiskCooldown" type="number" min="0" max="20" onchange="TurbosEngine.updateRiskConfig()"></div>
                    </div>
                  </details>
                </div>
              </div>
            </div>

            <div class="turbo-panel-card" style="margin-top:12px">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                <b style="font-size:13px;color:#f1f5f9">📜 Histórico de Operações (TURBOS Isolado)</b>
                <button type="button" class="btn small" onclick="TurbosEngine.resetSessionHistory()">↺ Limpar Sessão</button>
              </div>
              <div class="tablewrap" style="max-height:280px">
                <table>
                  <thead><tr><th>Hora</th><th>Modo</th><th>Mercado</th><th>Direção</th><th>Duração</th><th>Origem</th><th>$/Ponto</th><th>Stake</th><th>Ticks</th><th>Saída</th><th>P/L</th></tr></thead>
                  <tbody id="turboHistoryBody"></tbody>
                </table>
              </div>
            </div>
          </div>

          <div id="turboKaizenView" style="display:none"></div>
          <div id="turboConfirmModalHost"></div>
        </div>
      `;

      this.bindChartInteractions();
    }

    renderAll() {
      this.ensureDom();
      this.renderHeaderBar();
      this.renderFinancialCards();
      this.renderLiveReadouts();
      this.renderPayoutPerPointOptions();
      this.renderVolatilityCards();
      this.renderModeAndControls();
      this.renderActiveContractsPanel();
      this.renderDialogBox();
      this.renderHistoryTable();
      if (this.activeSubTab === 'kaizen') this.renderKaizenStudio();
      this.renderManualConfirmModal();
      this.renderSellConfirmModal();
    }

    renderHeaderBar() {
      const el = document.getElementById('turboHeaderBar');
      if (!el) return;
      const mode = this.getAccountMode();
      const auth = window.DerivCentralExecutionGateway?.getAuthStatus?.();
      const feedText = this.feedConnected ? 'Feed Deriv Online' : 'Conectando Feed...';
      el.innerHTML = `
        <div class="turbo-title-group">
          <span style="font-size:17px;font-weight:900;color:#f1f5f9">⚡ DERIV TURBOS</span>
          <span class="turbo-badge-market">UP / DOWN KO</span>
          <span class="tag" style="background:#3a2408;color:#ffd166;font-size:10px;border:1px solid #854d0e" title="Módulo experimental incluído nesta versão LITE">BETA · LITE</span>
          <span aria-hidden="true" style="color:#475569">·</span>
          <span class="turbo-badge-mode ${mode === 'real' ? 'real' : ''}">${mode === 'real' ? `⚡ REAL (${esc(auth?.loginid || 'Deriv')})` : '🎮 SIMULADO'}</span>
          <span aria-hidden="true" style="color:#475569">·</span>
          <span style="font-size:11.5px;color:${this.feedConnected ? '#00d09c' : '#94a3b8'}">${feedText}</span>
        </div>
        <div class="turbo-subtabs">
          <button type="button" class="btn small ${this.activeSubTab === 'terminal' ? 'primary' : ''}" onclick="TurbosEngine.switchSubTab('terminal')">📊 Terminal TURBO</button>
          <button type="button" class="btn small ${this.activeSubTab === 'kaizen' ? 'primary' : ''}" onclick="TurbosEngine.switchSubTab('kaizen')">🧠 KAIZÉN TURBO · Estratégias</button>
          <button type="button" class="btn small" onclick="TurbosEngine.openTurboScannerShortcut()">🔍 Scanner TURBO</button>
          <button type="button" class="btn small ghost" onclick="window.selectAccountMarketFamily&&window.selectAccountMarketFamily('digits')">⇄ Voltar a DIGITS</button>
        </div>
      `;
    }

    renderFinancialCards() {
      const el = document.getElementById('turboFinancialCards');
      if (!el) return;
      const bank = this.getCurrentBankroll();
      const openList = Object.values(this.openContracts);
      const openStake = openList.reduce((s, c) => s + Number(c.stake || 0), 0);
      const currentVal = openList.reduce((s, c) => s + Number(c.bidPrice || 0), 0);
      const unrealizedPl = openList.reduce((s, c) => s + Number(c.profit || 0), 0);
      const totalOps = this.wins + this.losses;
      const wr = totalOps ? Math.round((this.wins / totalOps) * 100) : 0;
      const durInfo = this.resolveEffectiveDuration(this.primaryMarket);
      const dirText = this.directionBias === 'TURBOSLONG'
        ? '▲ UP (Long)'
        : (this.directionBias === 'TURBOSSHORT'
          ? '▼ DOWN (Short)'
          : (this.directionBias === 'BOTH' ? '⚡ BOTH (UP + DOWN)' : '⚡ AUTO UP/DOWN'));

      el.innerHTML = `
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Banca Atual</div><div class="turbo-kpi-val">${fmtUsd(bank.balance)}</div><small>${esc(bank.sourceLabel)}</small></div>
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Stake Apostada</div><div class="turbo-kpi-val">${fmtUsd(openList.length ? openStake : this.stake)}</div><small>${openList.length ? 'Em contrato(s) aberto(s)' : `$${Number(this.payoutPerPoint).toFixed(2)} / ponto`}</small></div>
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Valor de Venda Atual</div><div class="turbo-kpi-val pot">${fmtUsd(currentVal)}</div><small>${openList.length ? `P/L Aberto: ${fmtSignedUsd(unrealizedPl)}` : 'Nenhum contrato aberto'}</small></div>
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Payout &amp; Duração</div><div class="turbo-kpi-val pot">$${Number(this.payoutPerPoint).toFixed(2)}/pt · ${esc(durInfo.label)}</div><small>${durInfo.mode === 'auto' ? '🤖 IA Auto' : 'Manual'} · ${this.takeProfit > 0 ? `TP +${fmtUsd(this.takeProfit)}` : 'Sem TP auto'}</small></div>
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Lucro Realizado</div><div class="turbo-kpi-val profit">+${fmtUsd(this.realizedProfitTotal)}</div><small>${this.wins} operação(ões) ganhas</small></div>
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Prejuízo Realizado</div><div class="turbo-kpi-val loss">-${fmtUsd(this.realizedLossTotal)}</div><small>${this.losses} nocaute(s) / perdas</small></div>
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Direção IA / Viés</div><div class="turbo-kpi-val">${dirText}</div><small>${esc(getVolInfo(this.primaryMarket).short)} principal</small></div>
        <div class="turbo-kpi"><div class="turbo-kpi-lbl">Contratos &amp; Sessão</div><div class="turbo-kpi-val ${this.sessionNetPL >= 0 ? 'profit' : 'loss'}">${openList.length} | ${fmtSignedUsd(this.sessionNetPL)}</div><small>${totalOps} fechadas · ${wr}% acerto</small></div>
      `;
    }

    renderLiveReadouts() {
      const metaEl = document.getElementById('turboChartLiveMeta');
      const buf = this.tickBuffers[this.primaryMarket] || [];
      const spot = buf[buf.length - 1]?.price;
      const snap = this.analyzeMarketSnapshot(this.primaryMarket);
      const durInfo = this.resolveEffectiveDuration(this.primaryMarket, snap);
      if (metaEl) {
        metaEl.innerHTML = `
          <span><b>${esc(getVolInfo(this.primaryMarket).name)}</b> <span style="color:#6c7a8b">(${esc(this.primaryMarket)})</span> · Spot: <b style="color:#ffffff;font-family:ui-monospace,monospace">${spot !== undefined ? this.formatSpotPrice(spot) : '—'}</b></span>
          <span>Impulso: <b style="color:${snap.suggestedDirection === 'TURBOSLONG' ? '#00d09c' : '#ff6b81'}">${snap.suggestedDirection === 'TURBOSLONG' ? '▲ UP' : '▼ DOWN'} (${snap.momentumScore}/100)</b> · ⏱ <b>${esc(durInfo.label)}</b> · <b>$${Number(this.payoutPerPoint).toFixed(2)}/pt</b></span>
        `;
      }

      const dBtn = document.getElementById('turboChartDerivBtn');
      const cBtn = document.getElementById('turboChartCandleBtn');
      const hBtn = document.getElementById('turboChartHeikinBtn');
      const gSel = document.getElementById('turboCandleGroupSelect');
      if (dBtn) dBtn.className = `btn small ${this.chartMode === 'deriv' ? 'primary' : ''}`;
      if (cBtn) cBtn.className = `btn small ${this.chartMode === 'candle' ? 'primary' : ''}`;
      if (hBtn) hBtn.className = `btn small ${this.chartMode === 'heikin' ? 'primary' : ''}`;
      if (gSel) gSel.style.display = this.chartMode === 'deriv' ? 'none' : 'inline-block';

      const wrap = document.getElementById('turboChartWrap');
      const expBtn = document.getElementById('turboChartExpandBtn');
      if (wrap) wrap.classList.toggle('expanded', this.chartExpanded);
      if (expBtn) expBtn.textContent = this.chartExpanded ? '⤡' : '⛶';

      this.renderProximityLeverCard();
    }

    renderProximityLeverCard() {
      const el = document.getElementById('turboProximityLeverCard');
      if (!el) return;
      el.innerHTML = this.buildLeverInnerHtml(this.primaryMarket, false);
    }

    renderPayoutPerPointOptions() {
      const sel = document.getElementById('turboPayoutPerPointSelect');
      if (!sel) return;
      const cf = this.contractsForCache[this.primaryMarket];
      const choices = (cf && Array.isArray(cf.payoutChoices) && cf.payoutChoices.length)
        ? cf.payoutChoices
        : DEFAULT_PAYOUT_PER_POINT_CHOICES;
      if (!choices.some(c => Math.abs(Number(c) - Number(this.payoutPerPoint)) < 1e-6)) {
        this.payoutPerPoint = choices[0];
      }
      sel.innerHTML = choices.map(v => `<option value="${v}" ${Math.abs(Number(v) - Number(this.payoutPerPoint)) < 1e-6 ? 'selected' : ''}>$${Number(v).toFixed(2)} / pt</option>`).join('');
    }

    renderDurationControl() {
      const modeBtn = document.getElementById('turboDurationModeBtn');
      const manInputs = document.getElementById('turboDurationManualInputs');
      const autoLbl = document.getElementById('turboDurationAutoLabel');
      const presetSel = document.getElementById('turboDurationPresetSelect');
      const valIn = document.getElementById('turboDurationCustomVal');
      const unitSel = document.getElementById('turboDurationCustomUnit');

      const durInfo = this.resolveEffectiveDuration(this.primaryMarket);
      const isAuto = this.durationMode === 'auto';
      if (modeBtn) {
        modeBtn.textContent = isAuto ? '🤖 Robô Auto' : '🖐 Manual';
        modeBtn.classList.toggle('is-auto', isAuto);
      }
      if (manInputs) manInputs.style.display = isAuto ? 'none' : 'flex';
      if (autoLbl) {
        autoLbl.style.display = isAuto ? 'block' : 'none';
        autoLbl.textContent = `🤖 Robô IA: ${durInfo.label}`;
        autoLbl.title = durInfo.reason || 'Duração definida pela análise de mercado';
      }
      const curStr = `${this.durationValue}${this.durationUnit}`;
      if (presetSel && DEFAULT_DURATION_PRESETS.some(p => `${p.value}${p.unit}` === curStr)) {
        presetSel.value = curStr;
      }
      if (valIn && document.activeElement !== valIn) valIn.value = this.durationValue;
      if (unitSel && document.activeElement !== unitSel) unitSel.value = this.durationUnit;
    }

    renderVolatilityCards() {
      const topBar = document.getElementById('turboTopVolBar');
      const grid = document.getElementById('turboVolCardsGrid');
      const markets = this.getActiveMarketsList();

      if (topBar) {
        const topSig = markets.length === 1 ? `single:${markets[0]}` : `multi:${markets.join(',')}:exp=${this.volExpanded}`;
        const activeInTopBar = document.activeElement && topBar.contains(document.activeElement) && document.activeElement.tagName === 'SELECT';
        if (this._topBarDomSig !== topSig && !activeInTopBar) {
          this._topBarDomSig = topSig;
          if (markets.length === 1) {
            const mkt = markets[0];
            const options = TURBO_VOLATILITIES.map(v => `<option value="${v.id}" ${v.id === mkt ? 'selected' : ''}>${esc(v.name)} (${esc(v.id)})</option>`).join('');
            topBar.innerHTML = `
              <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:220px">
                <span style="font-size:12px;color:#8b99ab;font-weight:700;white-space:nowrap">Volatilidade:</span>
                <select id="turboTopPrimarySelect" class="hibrida-select" style="flex:1;max-width:340px;font-weight:700" onchange="TurbosEngine.changeMarketSlot(0, this.value)">${options}</select>
              </div>
              <div style="display:flex;align-items:center;gap:10px;font-size:12px;font-variant-numeric:tabular-nums">
                <span style="color:#94a3b8">Força <b data-turbo-top-score>—</b></span>
                <span style="color:#475569">·</span>
                <span data-turbo-top-api style="font-weight:700">A validar</span>
              </div>
            `;
          } else {
            const tabsHtml = markets.map((mkt, idx) => `
              <button type="button" class="turbo-vol-tab" data-turbo-tab-idx="${idx}" onclick="TurbosEngine.focusMarketOnChart('${esc(mkt)}')">
                <span>${esc(getVolInfo(mkt).short)}</span>
                <span data-turbo-tab-score="${idx}" style="font-size:11px">—</span>
              </button>
            `).join('');
            topBar.innerHTML = `
              <div class="turbo-vol-tabs">${tabsHtml}</div>
              <button type="button" class="btn small" onclick="TurbosEngine.toggleVolExpanded()">
                ${this.volExpanded ? '⤡ Encurtar Gráficos' : `⤢ Estender (${markets.length} Gráficos)`}
              </button>
            `;
          }
        }
      }

      if (grid) {
        if (markets.length <= 1 || !this.volExpanded) {
          grid.style.display = 'none';
          this._volGridDomSig = 'hidden';
        } else {
          grid.style.display = 'grid';
          const gridSig = `grid:${markets.join(',')}`;
          const activeInGrid = document.activeElement && grid.contains(document.activeElement) && document.activeElement.tagName === 'SELECT';
          if (this._volGridDomSig !== gridSig && !activeInGrid) {
            this._volGridDomSig = gridSig;
            grid.innerHTML = markets.map((mkt, idx) => {
              const options = TURBO_VOLATILITIES.map(v => `<option value="${v.id}" ${v.id === mkt ? 'selected' : ''}>${esc(v.short)} (${esc(v.id)})</option>`).join('');
              return `
                <div class="turbo-vol-card" data-turbo-vol-card="${idx}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                    <b style="font-size:11.5px;color:#e2e8f0">${idx === 0 ? 'Gráfico #1 (Principal)' : `Gráfico #${idx + 1}`}</b>
                    <div style="display:flex;align-items:center;gap:6px">
                      <span data-turbo-vol-api="${idx}" style="font-size:10px;color:#94a3b8">⏳ A validar</span>
                      <button type="button" class="btn small" style="padding:2px 7px;font-size:10px" onclick="TurbosEngine.focusMarketOnChart('${esc(mkt)}')">Focar</button>
                    </div>
                  </div>
                  <select class="hibrida-select" data-turbo-vol-select="${idx}" onchange="TurbosEngine.changeMarketSlot(${idx}, this.value)">${options}</select>
                  <div style="display:flex;justify-content:space-between;font-size:11.5px;color:#cbd5e1;font-variant-numeric:tabular-nums">
                    <span>Spot: <b data-turbo-vol-spot="${idx}">—</b></span>
                    <span>Impulso: <b data-turbo-vol-score="${idx}">—</b></span>
                  </div>
                  <canvas class="turbo-mini-canvas" data-turbo-mini-chart-sym="${esc(mkt)}" height="92" onclick="TurbosEngine.focusMarketOnChart('${esc(mkt)}')"></canvas>
                  <div class="turbo-mini-lever" data-turbo-mini-lever="${idx}"></div>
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
      const topBar = document.getElementById('turboTopVolBar');
      if (topBar) {
        if (markets.length === 1) {
          const mkt = markets[0];
          const snap = this.analyzeMarketSnapshot(mkt);
          const cf = this.contractsForCache[mkt];
          const scoreEl = topBar.querySelector('[data-turbo-top-score]');
          const apiEl = topBar.querySelector('[data-turbo-top-api]');
          if (scoreEl) {
            scoreEl.textContent = `${snap.momentumScore}/100`;
            scoreEl.style.color = snap.suggestedDirection === 'TURBOSLONG' ? '#00d09c' : '#ff6b81';
          }
          if (apiEl) {
            apiEl.textContent = cf?.available === true ? 'TURBOS API OK' : (cf?.available === false ? 'Sem TURBOS' : 'A validar');
            apiEl.style.color = cf?.available === true ? '#00d09c' : (cf?.available === false ? '#ff8ea0' : '#94a3b8');
          }
        } else {
          markets.forEach((mkt, idx) => {
            const snap = this.analyzeMarketSnapshot(mkt);
            const tab = topBar.querySelector(`[data-turbo-tab-idx="${idx}"]`);
            const sEl = topBar.querySelector(`[data-turbo-tab-score="${idx}"]`);
            if (tab) tab.classList.toggle('is-active', mkt === this.primaryMarket);
            if (sEl) {
              sEl.textContent = `${snap.suggestedDirection === 'TURBOSLONG' ? '▲' : '▼'}${snap.momentumScore}`;
              sEl.style.color = snap.suggestedDirection === 'TURBOSLONG' ? '#00d09c' : '#ff6b81';
            }
          });
        }
      }

      const grid = document.getElementById('turboVolCardsGrid');
      if (grid && markets.length > 1 && this.volExpanded) {
        markets.forEach((mkt, idx) => {
          const card = grid.querySelector(`[data-turbo-vol-card="${idx}"]`);
          if (!card) return;
          const snap = this.analyzeMarketSnapshot(mkt);
          const cf = this.contractsForCache[mkt];
          card.classList.toggle('is-primary', mkt === this.primaryMarket);

          const apiEl = card.querySelector(`[data-turbo-vol-api="${idx}"]`);
          if (apiEl) {
            apiEl.textContent = cf?.available === true ? '✓ TURBO OK' : (cf?.available === false ? '✕ Sem TURBO' : '⏳ A validar');
            apiEl.style.color = cf?.available === true ? '#00d09c' : (cf?.available === false ? '#ff8ea0' : '#94a3b8');
          }
          const spotEl = card.querySelector(`[data-turbo-vol-spot="${idx}"]`);
          if (spotEl) spotEl.textContent = snap.price ? this.formatSpotPrice(snap.price, mkt) : '—';
          const scoreEl = card.querySelector(`[data-turbo-vol-score="${idx}"]`);
          if (scoreEl) {
            scoreEl.textContent = `${snap.suggestedDirection === 'TURBOSLONG' ? '▲' : '▼'} ${snap.momentumScore}/100`;
            scoreEl.style.color = snap.suggestedDirection === 'TURBOSLONG' ? '#00d09c' : '#ff6b81';
          }
          const leverEl = card.querySelector(`[data-turbo-mini-lever="${idx}"]`);
          if (leverEl) leverEl.innerHTML = this.buildLeverInnerHtml(mkt, true);
        });
      }
    }

    renderModeAndControls() {
      const manBtn = document.getElementById('turboOpModeManualBtn');
      const autoBtn = document.getElementById('turboOpModeAutoBtn');
      const manBox = document.getElementById('turboManualControlsBox');
      const autoBox = document.getElementById('turboAutoControlsBox');

      if (manBtn) manBtn.className = `btn small ${this.operationMode === 'manual' ? 'primary' : ''}`;
      if (autoBtn) autoBtn.className = `btn small ${this.operationMode === 'auto' ? 'primary' : ''}`;
      if (manBox) manBox.style.display = this.operationMode === 'manual' ? 'block' : 'none';
      if (autoBox) autoBox.style.display = this.operationMode === 'auto' ? 'block' : 'none';

      const stakeIn = document.getElementById('turboStakeInput');
      if (stakeIn && document.activeElement !== stakeIn) stakeIn.value = Number(this.stake).toFixed(2);
      const tpIn = document.getElementById('turboTakeProfitInput');
      if (tpIn && document.activeElement !== tpIn) tpIn.value = Number(this.takeProfit || 0);

      const rMap = {
        turboRiskMaxStake: this.riskConfig.maxStake,
        turboRiskMaxExp: this.riskConfig.maxExposure,
        turboRiskMaxSim: this.riskConfig.maxSimultaneous,
        turboRiskStopLoss: this.riskConfig.stopLoss,
        turboRiskStopWin: this.riskConfig.stopWin,
        turboRiskCooldown: this.riskConfig.cooldownTicks
      };
      Object.entries(rMap).forEach(([id, val]) => {
        const el = document.getElementById(id);
        if (el && document.activeElement !== el) el.value = val;
      });

      this.renderDurationControl();
      this.renderManualPanel();
      this.renderAutoPanel();
    }

    renderManualPanel() {
      const box = document.getElementById('turboManualControlsBox');
      if (!box) return;
      const openHere = Object.values(this.openContracts).filter(c => c.market === this.primaryMarket);
      const openLong = openHere.find(c => c.contractType === 'TURBOSLONG') || null;
      const openShort = openHere.find(c => c.contractType === 'TURBOSSHORT') || null;
      const durInfo = this.resolveEffectiveDuration(this.primaryMarket);

      const sig = `${this.primaryMarket}|${openLong ? openLong.contractId : '0'}|${openShort ? openShort.contractId : '0'}|${this.payoutPerPoint}|${this.stake}|${durInfo.label}|${this.durationMode}`;
      if (this._manualDomSig === sig && document.getElementById('turboManualBtnUp')) {
        this.updateManualButtonTelemetryOnly();
        return;
      }
      this._manualDomSig = sig;

      const upBtnHtml = openLong
        ? `<button type="button" id="turboManualBtnUp" class="turbo-btn-exit-up" onclick="TurbosEngine.sellLegByType('TURBOSLONG')" ${openLong.isValidToSell ? '' : 'disabled'}>
            <span data-turbo-btn-title>🚪 Sair COMPRA (UP)</span>
            <small data-turbo-btn-sub style="font-size:11px;font-weight:800">${fmtUsd(openLong.bidPrice)} (${fmtSignedUsd(openLong.profit)})</small>
          </button>`
        : `<button type="button" id="turboManualBtnUp" class="turbo-btn-up" onclick="TurbosEngine.initiateManualBuy('TURBOSLONG')">
            <span data-turbo-btn-title>▲ Comprar UP (Long)</span>
            <small data-turbo-btn-sub style="font-size:10.5px;opacity:.85;font-weight:700">KO dinâmico · $${Number(this.payoutPerPoint).toFixed(2)}/pt</small>
          </button>`;

      const dnBtnHtml = openShort
        ? `<button type="button" id="turboManualBtnDn" class="turbo-btn-exit-dn" onclick="TurbosEngine.sellLegByType('TURBOSSHORT')" ${openShort.isValidToSell ? '' : 'disabled'}>
            <span data-turbo-btn-title>🚪 Sair VENDA (DOWN)</span>
            <small data-turbo-btn-sub style="font-size:11px;font-weight:800">${fmtUsd(openShort.bidPrice)} (${fmtSignedUsd(openShort.profit)})</small>
          </button>`
        : `<button type="button" id="turboManualBtnDn" class="turbo-btn-down" onclick="TurbosEngine.initiateManualBuy('TURBOSSHORT')">
            <span data-turbo-btn-title>▼ Comprar DOWN (Short)</span>
            <small data-turbo-btn-sub style="font-size:10.5px;opacity:.9;font-weight:700">KO dinâmico · $${Number(this.payoutPerPoint).toFixed(2)}/pt</small>
          </button>`;

      const bothOpen = Boolean(openLong && openShort);
      const bothSellable = Boolean(openLong?.isValidToSell && openShort?.isValidToSell);
      const dualBtnHtml = bothOpen
        ? `<button type="button" id="turboManualBtnDual" class="turbo-btn-dual-exit" onclick="TurbosEngine.sellAllOpenForMarket('${esc(this.primaryMarket)}')" ${bothSellable ? '' : 'disabled'}>
            <span data-turbo-btn-title>⚡ Sair Ambas (UP + DOWN)</span>
            <small data-turbo-btn-sub style="font-size:11px;font-weight:800">${bothSellable ? `${fmtUsd(openLong.bidPrice + openShort.bidPrice)} (${fmtSignedUsd(openLong.profit + openShort.profit)})` : 'A aguardar 1.º tick elegível...'}</small>
          </button>`
        : `<button type="button" id="turboManualBtnDual" class="turbo-btn-dual" onclick="TurbosEngine.initiateDualManualBuy()">
            <span data-turbo-btn-title>⚡ Comprar &amp; Vender (UP + DOWN)</span>
            <small data-turbo-btn-sub style="font-size:10.5px;font-weight:800">2x ${fmtUsd(this.stake)} · ${esc(durInfo.label)}</small>
          </button>`;

      box.innerHTML = `
        <div class="turbo-action-row">
          ${upBtnHtml}
          ${dnBtnHtml}
          ${dualBtnHtml}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;font-size:11.5px;color:#8b99ab">
          <span id="turboManualQuoteMeta">Prévia Local · UP KO dinâmico | DOWN KO dinâmico · Duração ${esc(durInfo.label)}</span>
          <button type="button" class="btn small" onclick="TurbosEngine.refreshProposalPreview(false)">🔍 Cotação</button>
        </div>
      `;
      this.updateManualButtonTelemetryOnly();
    }

    updateManualButtonTelemetryOnly() {
      const btnUp = document.getElementById('turboManualBtnUp');
      const btnDn = document.getElementById('turboManualBtnDn');
      const btnDual = document.getElementById('turboManualBtnDual');
      const metaEl = document.getElementById('turboManualQuoteMeta');
      if (!btnUp || !btnDn) return;

      const openHere = Object.values(this.openContracts).filter(c => c.market === this.primaryMarket);
      const openLong = openHere.find(c => c.contractType === 'TURBOSLONG') || null;
      const openShort = openHere.find(c => c.contractType === 'TURBOSSHORT') || null;
      const qUp = this.liveQuotes.TURBOSLONG;
      const qDn = this.liveQuotes.TURBOSSHORT;
      const koUpText = qUp && qUp.market === this.primaryMarket ? `KO ${this.formatSpotPrice(qUp.barrier)}` : 'KO dinâmico';
      const koDnText = qDn && qDn.market === this.primaryMarket ? `KO ${this.formatSpotPrice(qDn.barrier)}` : 'KO dinâmico';
      const durInfo = this.resolveEffectiveDuration(this.primaryMarket);

      const upSub = btnUp.querySelector('[data-turbo-btn-sub]');
      if (openLong) {
        btnUp.disabled = !openLong.isValidToSell;
        if (upSub) {
          upSub.textContent = openLong.isValidToSell
            ? `${fmtUsd(openLong.bidPrice)} (${fmtSignedUsd(openLong.profit)})`
            : `A aguardar 1.º tick... (${fmtUsd(openLong.bidPrice)})`;
        }
      } else if (upSub) {
        upSub.textContent = `${koUpText} · $${Number(this.payoutPerPoint).toFixed(2)}/pt`;
      }

      const dnSub = btnDn.querySelector('[data-turbo-btn-sub]');
      if (openShort) {
        btnDn.disabled = !openShort.isValidToSell;
        if (dnSub) {
          dnSub.textContent = openShort.isValidToSell
            ? `${fmtUsd(openShort.bidPrice)} (${fmtSignedUsd(openShort.profit)})`
            : `A aguardar 1.º tick... (${fmtUsd(openShort.bidPrice)})`;
        }
      } else if (dnSub) {
        dnSub.textContent = `${koDnText} · $${Number(this.payoutPerPoint).toFixed(2)}/pt`;
      }

      if (btnDual) {
        const dualSub = btnDual.querySelector('[data-turbo-btn-sub]');
        if (openLong && openShort) {
          const totalBid = Number(openLong.bidPrice || 0) + Number(openShort.bidPrice || 0);
          const totalPl = Number(openLong.profit || 0) + Number(openShort.profit || 0);
          const bothSellable = Boolean(openLong.isValidToSell && openShort.isValidToSell);
          btnDual.disabled = !bothSellable;
          if (dualSub) {
            dualSub.textContent = bothSellable
              ? `${fmtUsd(totalBid)} (${fmtSignedUsd(totalPl)})`
              : `A aguardar 1.º tick elegível... (${fmtUsd(totalBid)})`;
          }
        } else if (dualSub) {
          dualSub.textContent = `2x ${fmtUsd(this.stake)} · ${durInfo.label}`;
        }
      }

      if (metaEl) {
        metaEl.textContent = `${qUp?.isRealQuote ? '🌐 Deriv API' : '🎮 Prévia Local'} · UP ${koUpText} | DOWN ${koDnText} · ⏱ ${durInfo.label}`;
      }
    }

    renderAutoPanel() {
      const box = document.getElementById('turboAutoControlsBox');
      if (!box) return;
      const active = this.getActiveStrategy();
      const opts = this.library.map(s => `<option value="${esc(s.id)}" ${s.id === this.activeStrategyId ? 'selected' : ''}>${esc(s.name)} (${s.volatilityCount === 1 ? '1 Vol' : `${s.volatilityCount} Vols`})</option>`).join('');
      const activeOrOpen = this.running || this.hasOpenContracts();
      const durInfo = this.resolveEffectiveDuration(this.primaryMarket);

      const turboActive = this.getActiveStrategy ? this.getActiveStrategy() : null;
      const turboAvHtml = (turboActive && window.KaizenRobotImages)
        ? window.KaizenRobotImages.avatarHtml(turboActive.id, turboActive.name, 36)
        : '';
      const turboImgBtn = (turboActive && window.KaizenRobotImages)
        ? window.KaizenRobotImages.pickerButtonHtml(turboActive.id, turboActive.name, 'Imagem')
        : '';

      box.innerHTML = `
        <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          ${turboAvHtml ? `<div style="display:flex;align-items:center;padding-bottom:2px">${turboAvHtml}</div>` : ''}
          <div class="field" style="flex:1;min-width:190px">
            <label>Estratégia KAIZÉN TURBO</label>
            <select id="turboActiveStrategySelect" onchange="TurbosEngine.selectStrategy(this.value)">${opts}</select>
          </div>
          ${turboImgBtn ? `<div style="padding-bottom:4px">${turboImgBtn}</div>` : ''}
          <div class="field" style="min-width:155px">
            <label>Direção</label>
            <select onchange="TurbosEngine.setDirectionBias(this.value)">
              <option value="AUTO" ${this.directionBias === 'AUTO' ? 'selected' : ''}>⚡ AUTO (UP/DOWN)</option>
              <option value="BOTH" ${this.directionBias === 'BOTH' ? 'selected' : ''}>⚡ BOTH (UP + DOWN Hedge)</option>
              <option value="TURBOSLONG" ${this.directionBias === 'TURBOSLONG' ? 'selected' : ''}>▲ Apenas UP (Long)</option>
              <option value="TURBOSSHORT" ${this.directionBias === 'TURBOSSHORT' ? 'selected' : ''}>▼ Apenas DOWN (Short)</option>
            </select>
          </div>
          <button type="button" id="turboAutoStartStopBtn" class="btn ${activeOrOpen ? 'danger' : 'primary'}" style="min-height:40px;font-weight:900;padding:0 18px" onclick="TurbosEngine.toggleAuto()">
            ${activeOrOpen ? '■ PARAR IA' : '▶ START IA TURBO'}
          </button>
          <button type="button" class="btn" style="min-height:40px" onclick="TurbosEngine.openTurboScannerShortcut()">🔍 Scanner</button>
          <button type="button" class="btn" style="min-height:40px" onclick="TurbosEngine.switchSubTab('kaizen')">🧠 Gerir</button>
        </div>
        ${active ? `<div style="font-size:11.5px;color:#94a3b8;margin-top:6px">${esc(active.name)} (${active.volatilityCount} vol. · ⏱ ${durInfo.mode === 'auto' ? `🤖 IA ${durInfo.label}` : `Manual ${durInfo.label}`}) — ${esc(active.description)}</div>` : ''}
      `;
    }

    renderActiveContractsPanel() {
      const el = document.getElementById('turboActiveContractsBox');
      if (!el) return;
      const list = Object.values(this.openContracts);
      if (!list.length) {
        el.innerHTML = `<div class="notice">Sem contratos TURBOS abertos no momento.</div>`;
        return;
      }
      el.innerHTML = list.map(c => `
        <div style="background:#12171e;border:1px solid ${c.profit >= 0 ? '#185441' : '#53202c'};border-radius:10px;padding:10px;margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <b>${esc(c.market)} · ${c.contractType === 'TURBOSLONG' ? '▲ UP (Long)' : '▼ DOWN (Short)'} (${esc(c.mode.toUpperCase())})</b>
            <span style="font-size:11px;color:#94a3b8">${esc(c.durationLabel || '15m')} · ${c.tickCount} ticks</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11.5px;margin-top:6px;color:#cdeee4;font-variant-numeric:tabular-nums">
            <span>Stake: <b>${fmtUsd(c.stake)}</b> ($${Number(c.payoutPerPoint).toFixed(2)}/pt)</span>
            <span>Valor Venda: <b style="color:#4eb3ff">${fmtUsd(c.bidPrice)}</b></span>
            <span>P/L Atual: <b style="color:${c.profit >= 0 ? '#00d09c' : '#ff5570'}">${fmtSignedUsd(c.profit)} (${c.profitPct.toFixed(1)}%)</b></span>
            <span>Entrada: <b>${c.entrySpot ? this.formatSpotPrice(c.entrySpot, c.market) : '—'}</b></span>
            <span>Spot Atual: <b>${c.currentSpot ? this.formatSpotPrice(c.currentSpot, c.market) : '—'}</b></span>
            <span>Barreira KO: <b style="color:#ff8ea0">${this.formatSpotPrice(c.barrier, c.market)}</b></span>
          </div>
          <button type="button" class="btn small" style="width:100%;margin-top:8px;background:#f59e0b;color:#120b02;border:0;font-weight:800" ${c.isValidToSell ? '' : 'disabled'} onclick="TurbosEngine.requestSellManualConfirm('${esc(c.contractId)}')">
            ${c.isValidToSell ? `Vender / Cash-Out (${fmtUsd(c.bidPrice)})` : 'Aguardando permissão de venda Deriv'}
          </button>
        </div>
      `).join('');
    }

    renderDialogBox() {
      const feed = document.getElementById('turboDialogFeed');
      const toggleBtn = document.getElementById('turboDialogToggleBtn');
      if (toggleBtn) toggleBtn.textContent = this.dialogExpanded ? '⤡ Encurtar' : '⤢ Estender';
      if (!feed) return;
      feed.classList.toggle('expanded', this.dialogExpanded);
      const items = this.dialogMessages.filter(m => {
        if (this.dialogFilter === 'trades') return ['COMPRA', 'VENDA', 'WIN', 'LOSS', 'PROPOSTA'].includes(m.tag);
        if (this.dialogFilter === 'rejects') return ['RECUSA', 'RISCO', 'RECONCILIACAO'].includes(m.tag);
        return true;
      });
      if (!items.length) {
        feed.innerHTML = `<div style="font-size:11.5px;color:#7d8b9d;padding:4px 2px">Diário TURBOS pronto. Cotações UP/DOWN, ordens, nocautes e vendas aparecem aqui.</div>`;
        return;
      }
      const visibleItems = this.dialogExpanded ? items : items.slice(0, 2);
      feed.innerHTML = visibleItems.map(m => `
        <div class="turbo-dlg-item">
          <span style="color:#4eb3ff;font-family:monospace;font-size:10px;flex-shrink:0">${esc(m.time)}</span>
          <span class="turbo-dlg-tag ${m.tag.toLowerCase()}">${esc(m.tag)}</span>
          <div style="min-width:0">
            <b style="color:#f1f5f9;font-size:11px">${esc(m.strategy)} · ${esc(m.market)}</b>
            <div style="color:#94a3b8">${esc(m.message)}</div>
          </div>
        </div>
      `).join('');
    }

    renderHistoryTable() {
      const body = document.getElementById('turboHistoryBody');
      if (!body) return;
      if (!this.history.length) {
        body.innerHTML = `<tr><td colspan="11" style="text-align:center;color:#78908a">Nenhuma operação TURBOS encerrada ainda.</td></tr>`;
        return;
      }
      body.innerHTML = this.history.map(tr => `
        <tr>
          <td>${esc(tr.time)}</td>
          <td>${esc(String(tr.mode || 'simulado').toUpperCase())}</td>
          <td><b>${esc(tr.market)}</b></td>
          <td style="color:${tr.direction === 'UP' ? '#00d09c' : '#ff6b81'}"><b>${esc(tr.direction)}</b></td>
          <td>${esc(tr.durationLabel || '15m')}</td>
          <td>${esc(tr.strategyName)}</td>
          <td>$${Number(tr.payoutPerPoint || 1).toFixed(2)}</td>
          <td>${fmtUsd(tr.stake)}</td>
          <td>${tr.ticks}</td>
          <td>${esc(tr.exitReason)}</td>
          <td class="${tr.profit >= 0 ? 'profit' : 'loss'}"><b>${fmtSignedUsd(tr.profit)}</b></td>
        </tr>
      `).join('');
    }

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
          <td><button type="button" class="btn small primary" onclick="TurbosEngine.useScannerResult(${idx})">⚡ Utilizar</button></td>
        </tr>
      `).join('');

      return `
        <div class="turbo-kaizen-card-head">
          <b style="font-size:14px;color:#7dd3fc">🔍 Scanner Exclusivo TURBOS (UP / DOWN)</b>
          <button type="button" class="btn small" onclick="TurbosEngine.toggleKaizenCard('scanner')">${this.kaizenCollapsed.scanner ? '⤢ Estender' : '⤡ Encurtar'}</button>
        </div>
        ${this.kaizenCollapsed.scanner ? `
          <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">${esc(st.statusText)}</div>
        ` : `
          <p style="font-size:11.5px;color:#94a3b8;margin:6px 0 8px">Analisa exclusivamente as suas estratégias <b>TURBOS</b> nas 10 volatilidades Deriv (sem misturar com Dígitos ou Acumuladores).</p>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <select class="hibrida-select" onchange="TurbosEngine.setScannerWindowMode(this.value)">
              <option value="all" ${st.windowMode === 'all' ? 'selected' : ''}>Todas as Janelas (1m · 3m · 6m)</option>
              <option value="60" ${st.windowMode === '60' ? 'selected' : ''}>Curta (60 ticks)</option>
              <option value="180" ${st.windowMode === '180' ? 'selected' : ''}>Média (180 ticks)</option>
              <option value="350" ${st.windowMode === '350' ? 'selected' : ''}>Longa (350 ticks)</option>
            </select>
            ${st.running
              ? `<button type="button" class="btn small danger" onclick="TurbosEngine.stopTurboScanner()">■ Parar Scanner</button>`
              : `<button type="button" class="btn small primary" onclick="TurbosEngine.startTurboScanner()">▶ Iniciar Scanner TURBO</button>`
            }
            <button type="button" class="btn small" ${st.running ? 'disabled' : ''} onclick="TurbosEngine.clearTurboScanner()">↺ Limpar</button>
          </div>
          <div class="notice" style="margin-top:8px;font-size:11.5px">${esc(st.statusText)}</div>
          ${top ? `
            <div class="notice ok" style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div style="font-size:12px">🏆 <b>Recomendação TURBO:</b> ${esc(top.strategyName)} em <b>${esc(top.market)}</b> (${esc(top.windowLabel)}) · WR <b>${top.winRate}%</b> · P/L <b>${fmtSignedUsd(top.netProfit)}</b></div>
              <button type="button" class="btn small primary" onclick="TurbosEngine.useScannerResult(0)">⚡ Utilizar</button>
            </div>
          ` : ''}
          ${st.results.length ? `
            <div class="tablewrap" style="max-height:240px;margin-top:8px">
              <table>
                <thead><tr><th>#</th><th>Estratégia TURBO</th><th>Mercado</th><th>Janela</th><th>Ordens</th><th>Win Rate</th><th>Média</th><th>P/L</th><th>Ação</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          ` : ''}
        `}
      `;
    }

    renderKaizenScannerBlock() {
      const card = document.getElementById('turboKaizenScannerCard');
      if (card) card.innerHTML = this.renderKaizenScannerHtml();
    }

    renderKaizenStudio() {
      const host = document.getElementById('turboKaizenView');
      if (!host) return;
      const editTarget = this.editingStrategyId ? this.library.find(s => s.id === this.editingStrategyId) : null;
      const defaultCode = editTarget?.js_code || getBuiltInTurboStrategies()[0].js_code;
      const volOptsAi = [1, 2, 3, 4, 5, 6].map(n => `<option value="${n}">${n} ${n === 1 ? 'Volatilidade (1 Gráfico)' : `Volatilidades (${n} Gráficos)`}</option>`).join('');
      const volOptsEdit = [1, 2, 3, 4, 5, 6].map(n => `<option value="${n}" ${(editTarget?.volatilityCount || 1) === n ? 'selected' : ''}>${n} ${n === 1 ? 'Volatilidade (1 Gráfico)' : `Volatilidades (${n} Gráficos)`}</option>`).join('');

      host.innerHTML = `
        <div class="turbo-kaizen-grid">
          <div style="display:flex;flex-direction:column;gap:14px">
            <div class="turbo-panel-card" id="turboKaizenScannerCard">${this.renderKaizenScannerHtml()}</div>

            <div class="turbo-panel-card">
              <div class="turbo-kaizen-card-head" style="margin-bottom:${this.kaizenCollapsed.library ? '0' : '10px'}">
                <b style="font-size:14px;color:#e8fff6">📚 Biblioteca KAIZÉN TURBOS (${this.library.length})</b>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                  <label class="btn small" style="cursor:pointer">📥 Importar JSON<input type="file" accept=".json" style="display:none" onchange="TurbosEngine.handleImportFile(this)"></label>
                  <button type="button" class="btn small" onclick="TurbosEngine.toggleKaizenCard('library')">${this.kaizenCollapsed.library ? '⤢ Estender' : '⤡ Encurtar'}</button>
                </div>
              </div>
              ${this.kaizenCollapsed.library ? `
                <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">Ativa: <b>${esc(this.getActiveStrategy()?.name || 'Nenhuma')}</b> (${this.library.length} estratégias isoladas TURBOS).</div>
              ` : `
                <div style="display:flex;flex-direction:column;gap:10px">
                  ${this.library.map(s => `
                    <div class="turbo-lib-item ${s.id === this.activeStrategyId ? 'active' : ''}">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                        <div>
                          <b style="color:#e8fff6;font-size:13.5px">${s.aiGenerated ? '✨ ' : ''}${esc(s.name)}</b>
                          <span class="tag" style="margin-left:6px">${s.volatilityCount === 1 ? '1 Gráfico' : `${s.volatilityCount} Gráficos`}</span>
                          <span class="tag">${esc(s.version || 'v1.0')}</span>
                        </div>
                        <span style="font-size:11px;color:#7dd3fc">$${Number(s.payoutPerPoint || 1).toFixed(2)}/pt · TP +${s.takeProfitPct || 25}%</span>
                      </div>
                      <div style="font-size:12px;color:#9eb6af">${esc(s.description)}</div>
                      ${s.lastBacktest ? `<div class="notice ok" style="font-size:11px">Último Backtest (${esc(s.lastBacktest.market)}): ${s.lastBacktest.trades} ordens · ${s.lastBacktest.winRate}% acerto · P/L ${fmtSignedUsd(s.lastBacktest.netProfit)}</div>` : ''}
                      <div style="display:flex;gap:6px;flex-wrap:wrap">
                        <button type="button" class="btn small primary" onclick="TurbosEngine.useStrategyInTerminal('${esc(s.id)}')">▶ Usar no Terminal</button>
                        <button type="button" class="btn small" onclick="TurbosEngine.runBacktestForStrategy('${esc(s.id)}')">🧪 Backtest (${esc(this.primaryMarket)})</button>
                        <button type="button" class="btn small" onclick="TurbosEngine.startEditStrategy('${esc(s.id)}')">✏ Editar</button>
                        <button type="button" class="btn small" onclick="TurbosEngine.exportStrategyJson('${esc(s.id)}')">⬇ Exportar</button>
                        ${!s.builtIn ? `<button type="button" class="btn small danger" onclick="TurbosEngine.deleteStrategy('${esc(s.id)}')">🗑 Remover</button>` : ''}
                      </div>
                    </div>
                  `).join('')}
                </div>
                ${this.trash.length ? `
                  <details style="margin-top:12px"><summary style="cursor:pointer;font-size:12px;color:#ff8ea0">🗑 Lixeira TURBOS (${this.trash.length})</summary>
                    <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px">
                      ${this.trash.map(t => `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px"><span>${esc(t.name)}</span><button type="button" class="btn small" onclick="TurbosEngine.restoreStrategy('${esc(t.id)}')">↺ Restaurar</button></div>`).join('')}
                    </div>
                  </details>` : ''}
              `}
            </div>

            <div class="turbo-panel-card">
              <div class="turbo-kaizen-card-head">
                <b style="font-size:13.5px;color:#f1f5f9">🧪 Backtest / Simulação TURBOS</b>
                <button type="button" class="btn small" onclick="TurbosEngine.toggleKaizenCard('backtest')">${this.kaizenCollapsed.backtest ? '⤢ Estender' : '⤡ Encurtar'}</button>
              </div>
              <div id="turboBacktestBody" style="margin-top:8px;${this.kaizenCollapsed.backtest ? 'display:none' : ''}">${this.renderBacktestReportHtml(this.lastBacktestReport)}</div>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:14px">
            <div class="turbo-panel-card">
              <div class="turbo-kaizen-card-head">
                <b style="font-size:14px;color:#e9d5ff">✨ Criar Estratégia TURBO com KAIZÉN IA</b>
                <button type="button" class="btn small" onclick="TurbosEngine.toggleKaizenCard('ai')">${this.kaizenCollapsed.ai ? '⤢ Estender' : '⤡ Encurtar'}</button>
              </div>
              ${this.kaizenCollapsed.ai ? `
                <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">Gera estratégias exclusivas para <b>TURBOS (UP/DOWN)</b> com suporte de <b>1 até 6 gráficos/volatilidades</b>.</div>
              ` : `
                <p style="font-size:11.5px;color:#9eb6af;margin:6px 0 10px">Gera exclusivamente estratégias para <b>Deriv Turbos (TURBOSLONG / TURBOSSHORT)</b>.</p>
                <textarea id="turboAiPromptInput" style="min-height:92px" placeholder="Ex.: Monitoriza 4 volatilidades, entra em UP ou DOWN quando EMA9 cruzar EMA21 com impulso >= 65 sem spikes bruscos e fecha com +25% ou se houver reversão forte..."></textarea>
                <div class="row" style="margin-top:8px">
                  <div class="field"><label>Volatilidades (1–6)</label><select id="turboAiVolCount">${volOptsAi}</select></div>
                  <div class="field"><label>Direção</label><select id="turboAiDirectionMode"><option value="AUTO" selected>AUTO (UP/DOWN)</option><option value="BOTH">⚡ Compra &amp; Venda Simultânea (UP+DOWN)</option><option value="TURBOSLONG">Apenas UP (Long)</option><option value="TURBOSSHORT">Apenas DOWN (Short)</option></select></div>
                  <div class="field"><label>Payout/Ponto ($)</label><select id="turboAiPayoutPerPoint">${DEFAULT_PAYOUT_PER_POINT_CHOICES.map(v => `<option value="${v}" ${v === 1 ? 'selected' : ''}>$${v.toFixed(2)}/pt</option>`).join('')}</select></div>
                  <div class="field"><label>Stake Base ($)</label><input id="turboAiBaseStake" type="number" min="0.35" step="0.05" value="${this.stake.toFixed(2)}"></div>
                </div>
                <div class="row" style="margin-top:8px">
                  <div class="field"><label>Modo de Duração</label><select id="turboAiDurationMode"><option value="auto" selected>🤖 Robô IA Decide (Análise)</option><option value="manual">🖐 Duração Fixa (Manual)</option></select></div>
                  <div class="field"><label>Duração Padrão</label><input id="turboAiDurationVal" type="number" min="1" max="1440" value="${this.durationValue}"></div>
                  <div class="field"><label>Unidade</label><select id="turboAiDurationUnit"><option value="m" ${this.durationUnit === 'm' ? 'selected' : ''}>Minutos (m)</option><option value="h" ${this.durationUnit === 'h' ? 'selected' : ''}>Horas (h)</option><option value="d" ${this.durationUnit === 'd' ? 'selected' : ''}>Dias (d)</option></select></div>
                </div>
                <div class="actions">
                  <button type="button" id="turboAiGenerateBtn" class="btn primary" onclick="TurbosEngine.generateStrategyWithAi()" ${this.aiGenerating ? 'disabled' : ''}>${this.aiGenerating ? '⏳ A gerar estratégia TURBO...' : '✨ Gerar com KAIZÉN TURBO'}</button>
                </div>
                <div id="turboAiFeedback" style="margin-top:8px"></div>
                <div id="turboAiPreviewBox" style="margin-top:8px"></div>
              `}
            </div>

            <div class="turbo-panel-card" id="turboManualEditorBox">
              <div class="turbo-kaizen-card-head">
                <b style="font-size:14px;color:#e8fff6">${editTarget ? `✏ Editando: ${esc(editTarget.name)}` : '🛠 Criar / Editar Estratégia TURBO Manualmente'}</b>
                <button type="button" class="btn small" onclick="TurbosEngine.toggleKaizenCard('editor')">${this.kaizenCollapsed.editor ? '⤢ Estender' : '⤡ Encurtar'}</button>
              </div>
              ${this.kaizenCollapsed.editor ? `
                <div style="font-size:11.5px;color:#94a3b8;margin-top:6px">Editor manual JS TURBOS (<code>evaluateMarket</code> / <code>shouldSell</code>) com 1..6 volatilidades.</div>
              ` : `
                <div class="row" style="margin-top:10px">
                  <div class="field"><label>Nome</label><input id="turboEditName" value="${esc(editTarget?.name || '')}" placeholder="Ex.: Turbo Scalper EMA"></div>
                  <div class="field"><label>Volatilidades (1–6)</label><select id="turboEditVolCount">${volOptsEdit}</select></div>
                  <div class="field"><label>Direção</label><select id="turboEditDirMode">
                    <option value="AUTO" ${(editTarget?.directionMode || 'AUTO') === 'AUTO' ? 'selected' : ''}>AUTO</option>
                    <option value="BOTH" ${editTarget?.directionMode === 'BOTH' ? 'selected' : ''}>⚡ BOTH (UP + DOWN)</option>
                    <option value="TURBOSLONG" ${editTarget?.directionMode === 'TURBOSLONG' ? 'selected' : ''}>UP (Long)</option>
                    <option value="TURBOSSHORT" ${editTarget?.directionMode === 'TURBOSSHORT' ? 'selected' : ''}>DOWN (Short)</option>
                  </select></div>
                </div>
                <div class="row" style="margin-top:8px">
                  <div class="field"><label>$/Ponto</label><input id="turboEditPpp" type="number" min="0.25" step="0.25" value="${Number(editTarget?.payoutPerPoint || 1).toFixed(2)}"></div>
                  <div class="field"><label>Stake ($)</label><input id="turboEditStake" type="number" min="0.35" step="0.05" value="${Number(editTarget?.stake || 2).toFixed(2)}"></div>
                  <div class="field"><label>Take Profit (%)</label><input id="turboEditTpPct" type="number" min="5" step="1" value="${Number(editTarget?.takeProfitPct || 25)}"></div>
                  <div class="field"><label>Máx. Ticks</label><input id="turboEditMaxTicks" type="number" min="3" max="120" value="${Number(editTarget?.maxTicks || 28)}"></div>
                </div>
                <div class="row" style="margin-top:8px">
                  <div class="field"><label>Modo Duração</label><select id="turboEditDurMode"><option value="auto" ${(editTarget?.durationMode || 'auto') === 'auto' ? 'selected' : ''}>🤖 Robô IA Decide</option><option value="manual" ${editTarget?.durationMode === 'manual' ? 'selected' : ''}>🖐 Manual Fixa</option></select></div>
                  <div class="field"><label>Duração</label><input id="turboEditDurVal" type="number" min="1" max="1440" value="${Number(editTarget?.duration || 15)}"></div>
                  <div class="field"><label>Unidade</label><select id="turboEditDurUnit"><option value="m" ${(editTarget?.durationUnit || 'm') === 'm' ? 'selected' : ''}>Minutos (m)</option><option value="h" ${editTarget?.durationUnit === 'h' ? 'selected' : ''}>Horas (h)</option><option value="d" ${editTarget?.durationUnit === 'd' ? 'selected' : ''}>Dias (d)</option></select></div>
                </div>
                <div class="field" style="margin-top:8px"><label>Descrição</label><input id="turboEditDesc" value="${esc(editTarget?.description || '')}"></div>
                <div class="field" style="margin-top:8px"><label>Código JavaScript TURBO</label><textarea id="turboEditCode" spellcheck="false" style="min-height:210px">${esc(defaultCode)}</textarea></div>
                <div class="actions">
                  <button type="button" class="btn primary" onclick="TurbosEngine.saveEditedStrategyFromForm()">💾 Guardar Estratégia TURBO</button>
                  ${editTarget ? `<button type="button" class="btn ghost" onclick="TurbosEngine.cancelEditStrategy()">Cancelar Edição</button>` : ''}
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
        return `<p style="font-size:12px;color:#78908a;margin:0">Clique em <b>🧪 Backtest</b> em qualquer estratégia para simular sobre ticks reais recentes da Deriv.</p>`;
      }
      return `
        <b>🧪 Resultado Real de Backtest — ${esc(rep.strategyName)} (${esc(rep.market)})</b>
        <div class="metric-grid" style="margin-top:10px">
          <div class="metric"><span class="label">Entradas</span><b>${rep.trades}</b></div>
          <div class="metric"><span class="label">Win Rate</span><b class="${rep.winRate >= 50 ? 'profit' : 'loss'}">${rep.winRate}%</b></div>
          <div class="metric"><span class="label">Média Ticks</span><b>${rep.avgTicks}</b></div>
          <div class="metric"><span class="label">P/L Simulado</span><b class="${rep.netProfit >= 0 ? 'profit' : 'loss'}">${fmtSignedUsd(rep.netProfit)}</b></div>
        </div>
        <small style="display:block;color:#78908a;margin-top:8px">Ticks analisados: ${rep.ticksAnalyzed} · Recusas: ${rep.rejections} · Drawdown máx.: ${fmtUsd(rep.maxDrawdown)} · $${Number(rep.payoutPerPoint).toFixed(2)}/pt.</small>
      `;
    }

    renderKaizenAiPreview() {
      const box = document.getElementById('turboAiPreviewBox');
      if (!box) return;
      const g = this.lastAiGenerated;
      if (!g) { box.innerHTML = ''; return; }
      const dLbl = g.durationMode === 'manual' ? formatDurationLabel(g.duration || 15, g.durationUnit || 'm') : `🤖 Auto (${formatDurationLabel(g.duration || 15, g.durationUnit || 'm')})`;
      box.innerHTML = `
        <div class="notice ok">
          <b>${esc(g.strategy_name)}</b> (${g.volatilityCount} vol. · ${esc(g.directionMode || 'AUTO')} · ⏱ ${esc(dLbl)} · $${Number(g.payoutPerPoint || 1).toFixed(2)}/pt · TP ${g.takeProfitPct}%)<br>
          <small>${esc(g.analysis || g.description)}</small>
          <div class="actions" style="margin-top:8px">
            <button type="button" class="btn small primary" onclick="TurbosEngine.saveGeneratedAiStrategy(true)">▶ Guardar &amp; Usar Agora</button>
            <button type="button" class="btn small" onclick="TurbosEngine.saveGeneratedAiStrategy(false)">💾 Guardar na Biblioteca</button>
          </div>
        </div>
      `;
    }

    renderManualConfirmModal() {
      const host = document.getElementById('turboConfirmModalHost');
      if (!host) return;
      const q = this.pendingManualConfirm;
      if (!q) {
        if (!this.pendingSellConfirm) host.innerHTML = '';
        return;
      }
      const mode = this.getAccountMode();
      const isUp = q.contractType === 'TURBOSLONG';
      const durLbl = q.durationLabel || formatDurationLabel(q.duration || 15, q.durationUnit || 'm');
      host.innerHTML = `
        <div class="modal show">
          <div class="modalbox" style="max-width:480px">
            <div class="modalhead">
              <b>${isUp ? '🟢 Confirmar Compra UP (TURBOSLONG)' : '🔴 Confirmar Compra DOWN (TURBOSSHORT)'} — ${mode.toUpperCase()}</b>
              <button type="button" class="close" onclick="TurbosEngine.cancelManualBuy()">×</button>
            </div>
            <div class="notice ${mode === 'real' ? 'warn' : 'ok'}">
              ${mode === 'real' ? '<b>ATENÇÃO — MODO REAL DERIV:</b> debitará saldo da sua conta conectada.' : '<b>Modo Simulado:</b> operação virtual na banca unificada.'}
            </div>
            <div style="margin-top:12px;display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12.5px">
              <div>Mercado: <b>${esc(q.market)}</b></div>
              <div>Direção: <b style="color:${isUp ? '#00d09c' : '#ff6b81'}">${isUp ? '▲ UP (Long)' : '▼ DOWN (Short)'}</b></div>
              <div>Duração: <b>${esc(durLbl)}</b> (${q.durationMode === 'auto' ? '🤖 IA' : 'Manual'})</div>
              <div>Payout / Ponto: <b>$${Number(q.payoutPerPoint).toFixed(2)}</b></div>
              <div>Stake: <b>${fmtUsd(q.stake)}</b></div>
              <div>Barreira Nocaute (KO): <b style="color:#ff8ea0">${this.formatSpotPrice(q.barrier, q.market)}</b></div>
              <div>Take Profit: <b>${q.takeProfit > 0 ? fmtUsd(q.takeProfit) : 'Manual'}</b></div>
            </div>
            <div class="actions" style="margin-top:14px;justify-content:flex-end">
              <button type="button" class="btn ghost" onclick="TurbosEngine.cancelManualBuy()">Cancelar</button>
              <button type="button" class="btn primary" onclick="TurbosEngine.confirmManualBuy()">✓ Confirmar Compra</button>
            </div>
          </div>
        </div>
      `;
    }

    renderSellConfirmModal() {
      const host = document.getElementById('turboConfirmModalHost');
      if (!host) return;
      const c = this.pendingSellConfirm;
      if (!c) {
        if (!this.pendingManualConfirm) host.innerHTML = '';
        return;
      }
      host.innerHTML = `
        <div class="modal show">
          <div class="modalbox" style="max-width:440px">
            <div class="modalhead">
              <b>🟠 Confirmar Venda Antecipada (TURBOS)</b>
              <button type="button" class="close" onclick="TurbosEngine.cancelSellManual()">×</button>
            </div>
            <div style="font-size:13px;line-height:1.6">
              <div>Contrato: <b>#${esc(c.contractId)}</b> (${esc(c.market)} · ${c.contractType === 'TURBOSLONG' ? '▲ UP' : '▼ DOWN'})</div>
              <div>Valor de Venda Atual: <b style="color:#38bdf8">${fmtUsd(c.bidPrice)}</b></div>
              <div>P/L Estimado: <b style="color:${c.profit >= 0 ? '#00f5a0' : '#ff5570'}">${fmtSignedUsd(c.profit)}</b></div>
            </div>
            <div class="actions" style="margin-top:14px;justify-content:flex-end">
              <button type="button" class="btn ghost" onclick="TurbosEngine.cancelSellManual()">Manter Aberto</button>
              <button type="button" class="btn primary" onclick="TurbosEngine.confirmSellManual()">✓ Vender Agora</button>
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
      const term = document.getElementById('turboTerminalView');
      const kzn = document.getElementById('turboKaizenView');
      if (term) term.style.display = this.activeSubTab === 'terminal' ? 'block' : 'none';
      if (kzn) kzn.style.display = this.activeSubTab === 'kaizen' ? 'block' : 'none';
      this.renderHeaderBar();
      if (this.activeSubTab === 'kaizen') this.renderKaizenStudio();
      else this.scheduleChartDraw();
    }

    openTurboScannerShortcut() {
      this.kaizenCollapsed.scanner = false;
      this.switchSubTab('kaizen');
      setTimeout(() => {
        const el = document.getElementById('turboKaizenScannerCard');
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
        this.running = false;
        this.syncStartStopUiImmediate();
      }
      this.operationMode = mode === 'auto' ? 'auto' : 'manual';
      if (this.operationMode === 'auto' && this.getRequiredVolatilityCount() > 1) {
        this.volExpanded = true;
      }
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
    }

    changeMarketSlot(slotIdx, symbol) {
      this.selectedMarkets[slotIdx] = symbol;
      if (slotIdx === 0) {
        this.primaryMarket = symbol;
        this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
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
      this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
      this.chartPanOffset = 0;
      this.syncFeedSubscriptions();
      this.scheduleQuotePreviewRefresh();
      this.renderAll();
      this.scheduleChartDraw();
    }

    focusPrimaryMarket(symbol) {
      this.focusMarketOnChart(symbol);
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

    toggleChartExpanded() {
      this.chartExpanded = !this.chartExpanded;
      this.renderLiveReadouts();
      setTimeout(() => this.scheduleChartDraw(), 200);
    }

    setPayoutPerPoint(val) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        this.payoutPerPoint = n;
        this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
        this.persistWorkspace();
        this.scheduleQuotePreviewRefresh();
        this.renderFinancialCards();
        this.renderLiveReadouts();
        this.scheduleChartDraw();
      }
    }

    setStake(val) {
      this.stake = Math.max(0.35, Number(val) || 0.35);
      this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
      this.persistWorkspace();
      this.scheduleQuotePreviewRefresh();
      this.renderFinancialCards();
    }

    setTakeProfit(val) {
      this.takeProfit = Math.max(0, Number(val) || 0);
      this.persistWorkspace();
      this.renderFinancialCards();
    }

    toggleDurationMode() {
      this.setDurationMode(this.durationMode === 'auto' ? 'manual' : 'auto');
    }

    setDurationMode(mode) {
      this.durationMode = mode === 'auto' ? 'auto' : 'manual';
      this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
      this._manualDomSig = null;
      this.persistWorkspace();
      this.renderDurationControl();
      this.renderFinancialCards();
      this.renderLiveReadouts();
      this.renderManualPanel();
      this.renderAutoPanel();
      this.scheduleQuotePreviewRefresh();
      this.scheduleChartDraw();
    }

    setDurationPreset(str) {
      const parsed = parseDerivDurationString(str);
      if (!parsed) return;
      this.durationMode = 'manual';
      this.durationValue = parsed.value;
      this.durationUnit = parsed.unit;
      this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
      this._manualDomSig = null;
      this.persistWorkspace();
      this.renderDurationControl();
      this.renderFinancialCards();
      this.renderLiveReadouts();
      this.renderManualPanel();
      this.scheduleQuotePreviewRefresh();
      this.scheduleChartDraw();
    }

    setCustomDuration(val, unit) {
      const v = Math.max(1, Math.min(1440, Math.round(Number(val) || 15)));
      const u = DEFAULT_DURATION_UNITS.includes(String(unit || 'm').toLowerCase()) ? String(unit).toLowerCase() : 'm';
      this.durationMode = 'manual';
      this.durationValue = v;
      this.durationUnit = u;
      this.liveQuotes = { TURBOSLONG: null, TURBOSSHORT: null };
      this._manualDomSig = null;
      this.persistWorkspace();
      this.renderDurationControl();
      this.renderFinancialCards();
      this.renderLiveReadouts();
      this.renderManualPanel();
      this.scheduleQuotePreviewRefresh();
      this.scheduleChartDraw();
    }

    setDirectionBias(val) {
      this.directionBias = ['AUTO', 'BOTH', 'TURBOSLONG', 'TURBOSSHORT'].includes(val) ? val : 'AUTO';
      this.persistWorkspace();
      this.renderFinancialCards();
    }

    updateRiskConfig() {
      this.riskConfig.maxStake = Math.max(0.35, Number(document.getElementById('turboRiskMaxStake')?.value || 25));
      this.riskConfig.maxExposure = Math.max(0.35, Number(document.getElementById('turboRiskMaxExp')?.value || 100));
      this.riskConfig.maxSimultaneous = Math.min(6, Math.max(1, parseInt(document.getElementById('turboRiskMaxSim')?.value || '4', 10) || 4));
      this.riskConfig._userEditedSimultaneous = true;
      this.riskConfig.stopLoss = Math.max(0, Number(document.getElementById('turboRiskStopLoss')?.value || 0));
      this.riskConfig.stopWin = Math.max(0, Number(document.getElementById('turboRiskStopWin')?.value || 0));
      this.riskConfig.cooldownTicks = Math.max(0, parseInt(document.getElementById('turboRiskCooldown')?.value || '3', 10) || 0);
      this.persistWorkspace();
    }

    selectStrategy(id) {
      this.activeStrategyId = id;
      const s = this.getActiveStrategy();
      if (s) {
        if (s.payoutPerPoint) this.payoutPerPoint = Number(s.payoutPerPoint);
        if (s.stake) this.stake = Number(s.stake);
        if (s.directionMode) this.directionBias = s.directionMode;
        if (s.durationMode === 'auto' || s.durationMode === 'manual') this.durationMode = s.durationMode;
        if (Number(s.duration) >= 1 && DEFAULT_DURATION_UNITS.includes(String(s.durationUnit || 'm'))) {
          this.durationValue = Math.round(Number(s.duration));
          this.durationUnit = String(s.durationUnit);
        }
        if (Number(s.volatilityCount || 1) > 1) this.volExpanded = true;
      }
      this._manualDomSig = null;
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      if (s) {
        this.pushDialog('ANALISE', s.name, this.getActiveMarketsList().join(', '), `Estratégia TURBO selecionada (${this.durationMode === 'auto' ? 'Duração Robô IA' : formatDurationLabel(this.durationValue, this.durationUnit)} · aguardando START).`);
      }
    }

    useStrategyInTerminal(id) {
      const s = this.library.find(x => x.id === id);
      if (!s) return;
      this.activeStrategyId = s.id;
      this.operationMode = 'auto';
      this.payoutPerPoint = Number(s.payoutPerPoint || this.payoutPerPoint);
      this.stake = Math.max(0.35, Number(s.stake || this.stake));
      this.directionBias = s.directionMode || 'AUTO';
      if (s.durationMode === 'auto' || s.durationMode === 'manual') this.durationMode = s.durationMode;
      else this.durationMode = 'auto';
      if (Number(s.duration) >= 1 && DEFAULT_DURATION_UNITS.includes(String(s.durationUnit || 'm'))) {
        this.durationValue = Math.round(Number(s.duration));
        this.durationUnit = String(s.durationUnit);
      }
      if (Array.isArray(s.supportedMarkets) && s.supportedMarkets.length) {
        this.primaryMarket = s.supportedMarkets[0];
        const merged = s.supportedMarkets.slice(0, 6);
        TURBO_VOLATILITIES.forEach(v => {
          if (merged.length < 6 && !merged.includes(v.id)) merged.push(v.id);
        });
        this.selectedMarkets = merged.slice(0, 6);
      }
      if (Number(s.volatilityCount || 1) > 1) this.volExpanded = true;
      this._manualDomSig = null;
      this.activeSubTab = 'terminal';
      this.syncFeedSubscriptions();
      this.verifyActiveMarketsCompatibility();
      this.scheduleQuotePreviewRefresh();
      this.persistWorkspace();
      this.renderAll();
      this.scheduleChartDraw();
      this.pushDialog('ANALISE', s.name, this.getActiveMarketsList().join(', '), `Estratégia TURBO carregada (${s.volatilityCount} vol. · ${this.durationMode === 'auto' ? 'Duração Robô IA' : formatDurationLabel(this.durationValue, this.durationUnit)}). Clique em START quando quiser iniciar.`);
    }

    setChartMode(m) {
      this.chartMode = ['deriv', 'candle', 'heikin'].includes(m) ? m : 'deriv';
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

  window.TurbosEngine = new TurbosEngine();
})(window);
