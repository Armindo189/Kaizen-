/**
 * FOREX AI TRADE — Biblioteca pura de indicadores e análises quantitativas (dados reais)
 * Sem dados fictícios. Sem manipulação de sombras ou sinais.
 * Compatível com Browser (window.ForexIndicators) e Node.js (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ForexIndicators = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function num(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function pipValueFromDecimals(pipDigits) {
    const d = Math.max(0, Math.min(8, Math.round(num(pipDigits, 5))));
    // Pares Forex: 5 casas -> pip = 0.0001 (10^-4); 3 casas (JPY) -> pip = 0.01 (10^-2)
    if (d === 5) return 0.0001;
    if (d === 3) return 0.01;
    if (d === 4) return 0.0001;
    if (d === 2) return 0.01;
    return Math.pow(10, -Math.max(1, d - 1));
  }

  function pipDigitsFromStep(stepOrDigits) {
    const n = num(stepOrDigits, 5);
    if (n >= 1 && Number.isInteger(n)) return Math.min(8, n);
    if (n > 0 && n < 1) {
      const s = n.toFixed(10).replace(/0+$/, '');
      const idx = s.indexOf('.');
      return idx >= 0 ? Math.min(8, s.length - idx - 1) : 5;
    }
    return 5;
  }

  function sma(values, period) {
    const p = Math.max(1, Math.floor(num(period, 14)));
    if (!Array.isArray(values) || values.length < p) return [];
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += num(values[i]);
      if (i >= p) sum -= num(values[i - p]);
      if (i >= p - 1) out[i] = sum / p;
    }
    return out;
  }

  function ema(values, period) {
    const p = Math.max(1, Math.floor(num(period, 9)));
    if (!Array.isArray(values) || values.length < p) return [];
    const out = new Array(values.length).fill(null);
    const k = 2 / (p + 1);
    let sum = 0;
    for (let i = 0; i < p; i++) sum += num(values[i]);
    let prev = sum / p;
    out[p - 1] = prev;
    for (let i = p; i < values.length; i++) {
      prev = num(values[i]) * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function rsi(closes, period = 14) {
    const p = Math.max(2, Math.floor(num(period, 14)));
    if (!Array.isArray(closes) || closes.length < p + 1) return { series: [], value: null };
    const series = new Array(closes.length).fill(null);
    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= p; i++) {
      const diff = num(closes[i]) - num(closes[i - 1]);
      if (diff >= 0) gainSum += diff;
      else lossSum += Math.abs(diff);
    }
    let avgGain = gainSum / p;
    let avgLoss = lossSum / p;
    series[p] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

    for (let i = p + 1; i < closes.length; i++) {
      const diff = num(closes[i]) - num(closes[i - 1]);
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? Math.abs(diff) : 0;
      avgGain = (avgGain * (p - 1) + gain) / p;
      avgLoss = (avgLoss * (p - 1) + loss) / p;
      series[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
    return { series, value: series[series.length - 1] };
  }

  function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
    if (!Array.isArray(closes) || closes.length < slow + signalPeriod) {
      return { macd: null, signal: null, histogram: null, series: [] };
    }
    const emaFast = ema(closes, fast);
    const emaSlow = ema(closes, slow);
    const macdLine = closes.map((_, i) =>
      emaFast[i] !== null && emaSlow[i] !== null ? emaFast[i] - emaSlow[i] : null
    );
    const validIdx = macdLine.findIndex((v) => v !== null);
    if (validIdx < 0) return { macd: null, signal: null, histogram: null, series: [] };
    const validVals = macdLine.slice(validIdx);
    const sigPart = ema(validVals, signalPeriod);
    const signalLine = new Array(closes.length).fill(null);
    for (let i = 0; i < sigPart.length; i++) {
      signalLine[validIdx + i] = sigPart[i];
    }
    const last = closes.length - 1;
    const m = macdLine[last];
    const s = signalLine[last];
    return {
      macd: m,
      signal: s,
      histogram: m !== null && s !== null ? m - s : null,
      series: macdLine
    };
  }

  function atr(candles, period = 14) {
    const p = Math.max(2, Math.floor(num(period, 14)));
    if (!Array.isArray(candles) || candles.length < p + 1) return { value: null, ratio: null };
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
      const h = num(candles[i].high);
      const l = num(candles[i].low);
      const pc = num(candles[i - 1].close);
      trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    let val = trs.slice(0, p).reduce((a, b) => a + b, 0) / p;
    for (let i = p; i < trs.length; i++) {
      val = (val * (p - 1) + trs[i]) / p;
    }
    const lastClose = num(candles[candles.length - 1].close, 0);
    return {
      value: val,
      ratio: lastClose > 0 ? val / lastClose : null
    };
  }

  function bollinger(closes, period = 20, mult = 2) {
    const p = Math.max(2, Math.floor(num(period, 20)));
    if (!Array.isArray(closes) || closes.length < p) {
      return { middle: null, upper: null, lower: null, width: null };
    }
    const slice = closes.slice(-p).map((v) => num(v));
    const mean = slice.reduce((a, b) => a + b, 0) / p;
    const variance = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / p;
    const sd = Math.sqrt(variance);
    return {
      middle: mean,
      upper: mean + mult * sd,
      lower: mean - mult * sd,
      width: mean > 0 ? (2 * mult * sd) / mean : null
    };
  }

  // ── ALA 1: SUPORTE E RESISTÊNCIA (zonas reais de swing highs/lows) ────────
  function analyzeSupportResistance(candles, currentPrice, pipDigits = 5) {
    const pip = pipValueFromDecimals(pipDigits);
    const price = num(currentPrice, candles?.length ? num(candles[candles.length - 1].close) : 0);
    if (!Array.isArray(candles) || candles.length < 7 || price <= 0) {
      return {
        currentPrice: price,
        supports: [],
        resistances: [],
        nearestSupport: null,
        nearestResistance: null,
        proximity: 'DADOS INSUFICIENTES',
        distanceToSupportPips: null,
        distanceToResistancePips: null
      };
    }

    const recent = candles.slice(-160);
    const pivots = [];
    for (let i = 2; i < recent.length - 2; i++) {
      const c = recent[i];
      const hi = num(c.high);
      const lo = num(c.low);
      const isSwingHigh =
        hi >= num(recent[i - 1].high) &&
        hi >= num(recent[i - 2].high) &&
        hi > num(recent[i + 1].high) &&
        hi >= num(recent[i + 2].high);
      const isSwingLow =
        lo <= num(recent[i - 1].low) &&
        lo <= num(recent[i - 2].low) &&
        lo < num(recent[i + 1].low) &&
        lo <= num(recent[i + 2].low);
      if (isSwingHigh) pivots.push({ price: hi, type: 'resistance', idx: i });
      if (isSwingLow) pivots.push({ price: lo, type: 'support', idx: i });
    }

    // Tolerância adaptativa: 2.5 pips ou 0.025% do preço
    const tol = Math.max(pip * 2.5, price * 0.00025);
    const zones = [];
    for (const pv of pivots) {
      let matched = null;
      for (const z of zones) {
        if (Math.abs(z.price - pv.price) <= tol) {
          matched = z;
          break;
        }
      }
      if (matched) {
        matched.touches += 1;
        matched.sumPrice += pv.price;
        matched.price = matched.sumPrice / matched.touches;
        matched.low = Math.min(matched.low, pv.price);
        matched.high = Math.max(matched.high, pv.price);
        matched.lastIdx = Math.max(matched.lastIdx, pv.idx);
      } else {
        zones.push({
          price: pv.price,
          sumPrice: pv.price,
          low: pv.price,
          high: pv.price,
          touches: 1,
          lastIdx: pv.idx
        });
      }
    }

    const mapped = zones.map((z) => {
      const distPrice = z.price - price;
      const distPips = Math.abs(distPrice) / pip;
      const strengthScore = Math.min(100, Math.round(z.touches * 22 + (z.lastIdx / recent.length) * 30));
      const strengthLabel = strengthScore >= 70 ? 'FORTE' : strengthScore >= 45 ? 'MÉDIA' : 'INICIAL';
      return {
        price: z.price,
        low: z.low,
        high: z.high,
        touches: z.touches,
        strength: strengthScore,
        strengthLabel,
        distancePips: Number(distPips.toFixed(2)),
        distancePct: Number(((Math.abs(distPrice) / price) * 100).toFixed(4))
      };
    });

    const supports = mapped
      .filter((z) => z.price <= price)
      .sort((a, b) => b.price - a.price)
      .slice(0, 4);
    const resistances = mapped
      .filter((z) => z.price > price)
      .sort((a, b) => a.price - b.price)
      .slice(0, 4);

    const ns = supports[0] || null;
    const nr = resistances[0] || null;
    const dSup = ns ? ns.distancePips : null;
    const dRes = nr ? nr.distancePips : null;

    let proximity = 'MEIO DA FAIXA';
    if (dSup !== null && dSup <= 3) proximity = 'PRÓXIMO DO SUPORTE';
    else if (dRes !== null && dRes <= 3) proximity = 'PRÓXIMO DA RESISTÊNCIA';
    else if (dSup !== null && dRes !== null) {
      if (dSup < dRes * 0.5) proximity = 'MAIS PERTO DO SUPORTE';
      else if (dRes < dSup * 0.5) proximity = 'MAIS PERTO DA RESISTÊNCIA';
    }

    return {
      currentPrice: price,
      supports,
      resistances,
      nearestSupport: ns,
      nearestResistance: nr,
      proximity,
      distanceToSupportPips: dSup,
      distanceToResistancePips: dRes
    };
  }

  // ── ALA 2: PRESSÃO DO MERCADO (estimada por ação de preço — NÃO é order book) ─
  function analyzeMarketPressure(closedCandles, openCandle, windowSize = 20) {
    const win = [5, 10, 20, 30].includes(Number(windowSize)) ? Number(windowSize) : 20;
    const closed = Array.isArray(closedCandles) ? closedCandles.slice(-win) : [];

    function scoreCandle(c) {
      const o = num(c.open);
      const h = num(c.high);
      const l = num(c.low);
      const cl = num(c.close);
      const range = Math.max(h - l, 1e-10);
      const body = cl - o;
      const bodyStrength = Math.abs(body) / range;
      const upperWick = Math.max(0, h - Math.max(o, cl));
      const lowerWick = Math.max(0, Math.min(o, cl) - l);
      // Lower wick = rejeição compradora; upper wick = rejeição vendedora
      let buy = 0;
      let sell = 0;
      if (body >= 0) {
        buy += Math.abs(body) + lowerWick * 0.8 + range * 0.1 * bodyStrength;
        sell += upperWick * 0.8;
      } else {
        sell += Math.abs(body) + upperWick * 0.8 + range * 0.1 * bodyStrength;
        buy += lowerWick * 0.8;
      }
      return { buy, sell, dir: body > 0 ? 1 : body < 0 ? -1 : 0 };
    }

    if (!closed.length) {
      return {
        label: 'Pressão estimada por ação de preço',
        window: win,
        samplesClosed: 0,
        buyPct: 50,
        sellPct: 50,
        equilibrium: 0,
        dominant: 'EQUILÍBRIO',
        intensity: 'BAIXA',
        provisionalOpen: null
      };
    }

    let buySum = 0;
    let sellSum = 0;
    let streak = 0;
    let lastDir = 0;
    for (let i = 0; i < closed.length; i++) {
      // Leve peso maior aos candles mais recentes dentro da janela
      const weight = 0.7 + (i / closed.length) * 0.6;
      const sc = scoreCandle(closed[i]);
      buySum += sc.buy * weight;
      sellSum += sc.sell * weight;
      if (sc.dir !== 0) {
        if (sc.dir === lastDir) streak += 1;
        else { lastDir = sc.dir; streak = 1; }
      }
    }

    // Bónus moderado para sequência real de fechamentos
    const streakBoost = Math.min(0.18, (streak - 1) * 0.04) * (buySum + sellSum);
    if (streak >= 2 && lastDir > 0) buySum += streakBoost;
    if (streak >= 2 && lastDir < 0) sellSum += streakBoost;

    const total = buySum + sellSum || 1;
    const buyPct = Number(((buySum / total) * 100).toFixed(1));
    const sellPct = Number((100 - buyPct).toFixed(1));
    const equilibrium = Number((buyPct - sellPct).toFixed(1));
    const absEq = Math.abs(equilibrium);
    const dominant = absEq < 6 ? 'EQUILÍBRIO' : equilibrium > 0 ? 'COMPRADORA' : 'VENDEDORA';
    const intensity = absEq >= 28 ? 'ALTA' : absEq >= 14 ? 'MODERADA' : 'BAIXA';

    let provisionalOpen = null;
    if (openCandle) {
      const osc = scoreCandle(openCandle);
      const ot = osc.buy + osc.sell || 1;
      const obuy = Number(((osc.buy / ot) * 100).toFixed(1));
      provisionalOpen = {
        buyPct: obuy,
        sellPct: Number((100 - obuy).toFixed(1)),
        direction: osc.dir > 0 ? 'ALTA' : osc.dir < 0 ? 'BAIXA' : 'DOJI'
      };
    }

    return {
      label: 'Pressão estimada (ação de preço)',
      window: win,
      samplesClosed: closed.length,
      buyPct,
      sellPct,
      equilibrium,
      dominant,
      intensity,
      streak,
      streakDir: lastDir > 0 ? 'UP' : lastDir < 0 ? 'DOWN' : 'FLAT',
      provisionalOpen
    };
  }

  // ── ALA 3: MICRO-CANDLES E PREVISÃO DO PRÓXIMO TICK (permite NEUTRO) ──────
  function analyzeMicroCandles(recentTicks, srAnalysis, openCandle, pipDigits = 5) {
    const pip = pipValueFromDecimals(pipDigits);
    const ticks = Array.isArray(recentTicks) ? recentTicks.slice(-30) : [];
    if (ticks.length < 4) {
      return {
        tickCount: ticks.length,
        upTicks: 0,
        downTicks: 0,
        flatTicks: 0,
        direction: 'NEUTRO',
        analysisState: 'COLETANDO TICKS',
        forecast: 'NEUTRO',
        confidence: 0,
        acceleration: 0,
        volatilityPips: 0,
        reason: 'Aguardando mais ticks reais para estimativa probabilística.'
      };
    }

    let up = 0;
    let down = 0;
    let flat = 0;
    const deltas = [];
    for (let i = 1; i < ticks.length; i++) {
      const d = num(ticks[i].price) - num(ticks[i - 1].price);
      deltas.push(d);
      if (d > 1e-10) up += 1;
      else if (d < -1e-10) down += 1;
      else flat += 1;
    }

    const half = Math.max(1, Math.floor(deltas.length / 2));
    const earlyAvg = deltas.slice(0, half).reduce((a, b) => a + b, 0) / half;
    const lateAvg = deltas.slice(half).reduce((a, b) => a + b, 0) / Math.max(1, deltas.length - half);
    const accel = (lateAvg - earlyAvg) / pip;

    const absDeltas = deltas.map((d) => Math.abs(d));
    const volPips = (absDeltas.reduce((a, b) => a + b, 0) / absDeltas.length) / pip;

    const directionalBias = (up - down) / Math.max(1, up + down);
    let score = directionalBias * 0.5 + Math.max(-0.35, Math.min(0.35, accel * 0.4));

    // Ajuste pela estrutura do candle atual (sombras de rejeição)
    if (openCandle) {
      const rng = Math.max(num(openCandle.high) - num(openCandle.low), 1e-10);
      const uw = Math.max(0, num(openCandle.high) - Math.max(num(openCandle.open), num(openCandle.close)));
      const lw = Math.max(0, Math.min(num(openCandle.open), num(openCandle.close)) - num(openCandle.low));
      score += ((lw - uw) / rng) * 0.2;
    }

    // Ajuste pela distância ao Suporte / Resistência real
    if (srAnalysis) {
      if (srAnalysis.distanceToSupportPips !== null && srAnalysis.distanceToSupportPips <= 2.5) score += 0.12;
      if (srAnalysis.distanceToResistancePips !== null && srAnalysis.distanceToResistancePips <= 2.5) score -= 0.12;
    }

    const dir = up > down ? 'ALTA' : down > up ? 'BAIXA' : 'LATERAL';
    let forecast = 'NEUTRO';
    let conf = Math.min(82, Math.round(Math.abs(score) * 75 + 22));
    if (volPips < 0.02 || Math.abs(score) < 0.18) {
      forecast = 'NEUTRO';
      conf = Math.min(48, Math.max(20, Math.round((1 - Math.abs(score)) * 45)));
    } else if (score > 0) {
      forecast = 'SUBIR';
    } else {
      forecast = 'DESCER';
    }

    const reason =
      forecast === 'NEUTRO'
        ? `Micro-fluxo equilibrado (${up}↑/${down}↓, vol. ${volPips.toFixed(2)} pips).`
        : `${forecast === 'SUBIR' ? 'Momentum comprador' : 'Momentum vendedor'} (${up}↑/${down}↓, acel. ${accel >= 0 ? '+' : ''}${accel.toFixed(2)} pip/tick).`;

    return {
      tickCount: ticks.length,
      upTicks: up,
      downTicks: down,
      flatTicks: flat,
      direction: dir,
      analysisState: ticks.length >= 12 ? 'ESTÁVEL' : 'CALIBRANDO',
      forecast,
      confidence: conf,
      acceleration: Number(accel.toFixed(3)),
      volatilityPips: Number(volPips.toFixed(3)),
      reason
    };
  }

  // ── ALA 4: SOMBRAS DO CANDLE ATUAL (fórmulas exatas sem manipulação) ──────
  function analyzeCurrentWicks(openCandle, prevSnapshot, pipDigits = 5) {
    const pip = pipValueFromDecimals(pipDigits);
    if (!openCandle) {
      return {
        hasCandle: false,
        upperWick: 0,
        lowerWick: 0,
        upperWickPips: 0,
        lowerWickPips: 0,
        upperDelta: 0,
        lowerDelta: 0,
        body: 0,
        bodyPips: 0,
        range: 0,
        bodyToWickRatio: 0,
        dominantWick: 'NEUTRO',
        isFinalized: false
      };
    }

    const o = num(openCandle.open);
    const h = num(openCandle.high);
    const l = num(openCandle.low);
    const p = num(openCandle.close);
    const bodyTop = Math.max(o, p);
    const bodyBottom = Math.min(o, p);

    const upperWick = Math.max(0, h - bodyTop);
    const lowerWick = Math.max(0, bodyBottom - l);
    const body = Math.abs(p - o);
    const range = Math.max(0, h - l);
    const totalWick = upperWick + lowerWick;

    const sameCandle = prevSnapshot && prevSnapshot.candleEpoch === openCandle.epoch;
    const upperDelta = sameCandle ? (upperWick - num(prevSnapshot.upperWick)) : 0;
    const lowerDelta = sameCandle ? (lowerWick - num(prevSnapshot.lowerWick)) : 0;

    let dominantWick = 'EQUILÍBRIO';
    if (upperWick > lowerWick * 1.25 && upperWick > pip * 0.1) dominantWick = 'SUPERIOR';
    else if (lowerWick > upperWick * 1.25 && lowerWick > pip * 0.1) dominantWick = 'INFERIOR';

    return {
      hasCandle: true,
      candleEpoch: openCandle.epoch,
      open: o,
      high: h,
      low: l,
      price: p,
      upperWick,
      lowerWick,
      upperWickPips: Number((upperWick / pip).toFixed(2)),
      lowerWickPips: Number((lowerWick / pip).toFixed(2)),
      upperDeltaPips: Number((upperDelta / pip).toFixed(2)),
      lowerDeltaPips: Number((lowerDelta / pip).toFixed(2)),
      upperTrend: upperDelta > 1e-10 ? 'UP' : upperDelta < -1e-10 ? 'DOWN' : 'FLAT',
      lowerTrend: lowerDelta > 1e-10 ? 'UP' : lowerDelta < -1e-10 ? 'DOWN' : 'FLAT',
      body,
      bodyPips: Number((body / pip).toFixed(2)),
      range,
      rangePips: Number((range / pip).toFixed(2)),
      bodyToWickRatio: totalWick > 1e-10 ? Number((body / totalWick).toFixed(2)) : (body > 0 ? 99 : 0),
      dominantWick,
      isFinalized: Boolean(openCandle.finalized)
    };
  }

  // ── SINAL TÉCNICO REAL (distinguido de sinal IA ou Estratégia) ────────────
  function computeTechnicalSignal({ closedCandles, openCandle, recentTicks, pressureWindow = 20, pipDigits = 5 }) {
    const all = openCandle ? [...closedCandles, openCandle] : [...closedCandles];
    if (all.length < 22) {
      return {
        direction: 'NEUTRO',
        confidence: 0,
        sourceType: 'TECNICO',
        sourceName: 'Motor Técnico Kaizén',
        reason: 'Histórico insuficiente (mín. 22 candles) para sinal técnico fiável.',
        indicators: {}
      };
    }

    const closes = all.map((c) => num(c.close));
    const currentPrice = closes[closes.length - 1];
    const ema9Arr = ema(closes, 9);
    const ema21Arr = ema(closes, 21);
    const ema9 = ema9Arr[ema9Arr.length - 1];
    const ema21 = ema21Arr[ema21Arr.length - 1];
    const rsiRes = rsi(closes, 14);
    const macdRes = macd(closes, 12, 26, 9);
    const atrRes = atr(all, 14);
    const bb = bollinger(closes, 20, 2);
    const sr = analyzeSupportResistance(closedCandles, currentPrice, pipDigits);
    const pressure = analyzeMarketPressure(closedCandles, openCandle, pressureWindow);
    const micro = analyzeMicroCandles(recentTicks, sr, openCandle, pipDigits);
    const wicks = analyzeCurrentWicks(openCandle, null, pipDigits);

    let score = 0;
    const reasons = [];

    if (ema9 !== null && ema21 !== null) {
      if (ema9 > ema21) { score += 1.2; reasons.push('EMA9 > EMA21 (alta)'); }
      else if (ema9 < ema21) { score -= 1.2; reasons.push('EMA9 < EMA21 (baixa)'); }
    }
    if (rsiRes.value !== null) {
      if (rsiRes.value < 32) { score += 1.1; reasons.push(`RSI sobrevendido (${rsiRes.value.toFixed(1)})`); }
      else if (rsiRes.value > 68) { score -= 1.1; reasons.push(`RSI sobrecomprado (${rsiRes.value.toFixed(1)})`); }
      else if (rsiRes.value > 55) score += 0.35;
      else if (rsiRes.value < 45) score -= 0.35;
    }
    if (macdRes.histogram !== null) {
      if (macdRes.histogram > 0) { score += 0.7; }
      else if (macdRes.histogram < 0) { score -= 0.7; }
    }
    if (pressure.dominant === 'COMPRADORA') { score += 0.8; reasons.push(`Pressão compradora ${pressure.buyPct}%`); }
    else if (pressure.dominant === 'VENDEDORA') { score -= 0.8; reasons.push(`Pressão vendedora ${pressure.sellPct}%`); }

    if (sr.distanceToSupportPips !== null && sr.distanceToSupportPips <= 2.8) { score += 0.7; reasons.push('Próximo de suporte'); }
    if (sr.distanceToResistancePips !== null && sr.distanceToResistancePips <= 2.8) { score -= 0.7; reasons.push('Próximo de resistência'); }

    if (micro.forecast === 'SUBIR') score += 0.4;
    else if (micro.forecast === 'DESCER') score -= 0.4;

    if (wicks.dominantWick === 'INFERIOR') score += 0.3;
    else if (wicks.dominantWick === 'SUPERIOR') score -= 0.3;

    let direction = 'NEUTRO';
    if (score >= 1.6) direction = 'BUY';
    else if (score <= -1.6) direction = 'SELL';

    const confidence = direction === 'NEUTRO'
      ? Math.min(49, Math.max(20, Math.round(45 - Math.abs(score) * 8)))
      : Math.min(92, Math.max(52, Math.round(46 + Math.abs(score) * 10)));

    return {
      direction,
      confidence,
      score: Number(score.toFixed(2)),
      sourceType: 'TECNICO',
      sourceName: 'Motor Técnico Kaizén',
      reason: reasons.slice(0, 3).join(' · ') || 'Mercado em equilíbrio sem confluência forte.',
      indicators: {
        ema9,
        ema21,
        rsi: rsiRes.value,
        macd: macdRes,
        atr: atrRes,
        bollinger: bb,
        sr,
        pressure,
        micro,
        wicks
      }
    };
  }

  // ── AVALIADOR DE ESTRATÉGIA FOREX (Modo Simples / Pro / IA) ───────────────
  function evaluateStrategySignal(strategy, ctx) {
    if (!strategy || !strategy.config) return null;
    const cfg = strategy.config;
    const tech = ctx.technical;
    if (!tech || !tech.indicators) return null;
    const ind = tech.indicators;
    const closed = ctx.closedCandles || [];

    // Filtro de lateralização por ATR
    if (cfg.avoidSidewaysAtrRatio > 0 && ind.atr?.ratio !== null && ind.atr.ratio < Number(cfg.avoidSidewaysAtrRatio)) {
      return { direction: 'NEUTRO', confidence: 20, matched: false, reason: 'Mercado lateral (ATR abaixo do mínimo).' };
    }

    // Sequência de candles consecutivos (Modo Simples)
    let streakDir = null;
    const needStreak = Math.max(0, Math.floor(num(cfg.consecutiveCandles, 0)));
    if (needStreak > 0 && closed.length >= needStreak) {
      const tail = closed.slice(-needStreak);
      const allGreen = tail.every((c) => num(c.close) > num(c.open));
      const allRed = tail.every((c) => num(c.close) < num(c.open));
      if (allGreen) streakDir = cfg.streakAction === 'reversal' ? 'SELL' : 'BUY';
      if (allRed) streakDir = cfg.streakAction === 'reversal' ? 'BUY' : 'SELL';
    }

    let buyVotes = 0;
    let sellVotes = 0;
    const checks = [];

    if (ind.ema9 !== null && ind.ema21 !== null && num(cfg.emaFast, 9) > 0) {
      if (ind.ema9 > ind.ema21) { buyVotes += 1; checks.push('EMA tendência alta'); }
      else if (ind.ema9 < ind.ema21) { sellVotes += 1; checks.push('EMA tendência baixa'); }
    }

    const os = num(cfg.rsiOversold, 30);
    const ob = num(cfg.rsiOverbought, 70);
    if (ind.rsi !== null && num(cfg.rsiPeriod, 14) > 0) {
      if (ind.rsi <= os) { buyVotes += 1; checks.push(`RSI ${ind.rsi.toFixed(0)}<=` + os); }
      else if (ind.rsi >= ob) { sellVotes += 1; checks.push(`RSI ${ind.rsi.toFixed(0)}>=` + ob); }
    }

    const minPress = num(cfg.minPressurePct, 55);
    if (minPress > 50 && ind.pressure) {
      if (ind.pressure.buyPct >= minPress) { buyVotes += 1; checks.push(`Pressão+${ind.pressure.buyPct}%`); }
      else if (ind.pressure.sellPct >= minPress) { sellVotes += 1; checks.push(`Pressão-${ind.pressure.sellPct}%`); }
    }

    if (streakDir === 'BUY') { buyVotes += 1; checks.push(`Sequência ${needStreak} candles -> BUY`); }
    if (streakDir === 'SELL') { sellVotes += 1; checks.push(`Sequência ${needStreak} candles -> SELL`); }

    // Filtro obrigatório de proximidade S/R
    if (cfg.requireSrProximity) {
      const maxPips = num(cfg.srMaxDistancePips, 6);
      const nearSup = ind.sr?.distanceToSupportPips !== null && ind.sr.distanceToSupportPips <= maxPips;
      const nearRes = ind.sr?.distanceToResistancePips !== null && ind.sr.distanceToResistancePips <= maxPips;
      if (buyVotes > sellVotes && !nearSup) {
        return { direction: 'NEUTRO', confidence: 30, matched: false, reason: 'Aguardando proximidade de suporte.' };
      }
      if (sellVotes > buyVotes && !nearRes) {
        return { direction: 'NEUTRO', confidence: 30, matched: false, reason: 'Aguardando proximidade de resistência.' };
      }
    }

    const minVotes = Math.max(1, Math.min(3, Math.floor(num(cfg.minConfluence, 2))));
    if (buyVotes >= minVotes && buyVotes > sellVotes) {
      return {
        direction: 'BUY',
        confidence: Math.min(90, 52 + buyVotes * 11),
        matched: true,
        reason: checks.slice(0, 3).join(' · ')
      };
    }
    if (sellVotes >= minVotes && sellVotes > buyVotes) {
      return {
        direction: 'SELL',
        confidence: Math.min(90, 52 + sellVotes * 11),
        matched: true,
        reason: checks.slice(0, 3).join(' · ')
      };
    }
    return { direction: 'NEUTRO', confidence: 30, matched: false, reason: 'Critérios da estratégia ainda não alinhados.' };
  }

  // ── PREVISÃO EM DUAS METADES DO CANDLE ────────────────────────────────────
  function formatDurationShort(sec) {
    if (sec >= 3600) return `${Math.round(sec / 3600)}h`;
    if (sec >= 60) return `${Math.round(sec / 60)}m`;
    return `${Math.round(sec)}s`;
  }

  function buildTwoHalfPrediction(timeframeSec, candleOpenEpoch, currentEpoch, direction, confidence) {
    const tf = Math.max(10, Math.round(num(timeframeSec, 60)));
    const half = Math.floor(tf / 2);
    const openEp = Math.floor(num(candleOpenEpoch, Math.floor(currentEpoch / tf) * tf));
    const closeEp = openEp + tf;
    const elapsed = Math.max(0, Math.floor(num(currentEpoch, openEp)) - openEp);
    const inFirstHalf = elapsed < half;
    const hLabel = formatDurationShort(half);
    const tLabel = formatDurationShort(tf);

    return {
      candleOpenEpoch: openEp,
      candleCloseEpoch: closeEp,
      halfPointEpoch: openEp + half,
      timeframeSec: tf,
      firstHalfLabel: `0–${hLabel}`,
      secondHalfLabel: `${hLabel}–${tLabel}`,
      activeHalf: inFirstHalf ? 1 : 2,
      elapsedSec: Math.min(tf, elapsed),
      remainingSec: Math.max(0, closeEp - Math.floor(num(currentEpoch, openEp))),
      firstHalfBias: direction || 'NEUTRO',
      secondHalfBias: direction || 'NEUTRO',
      confidence: Math.round(num(confidence, 0)),
      status: direction === 'NEUTRO' ? 'EXPIRADA' : 'ATIVA'
    };
  }

  function buildCompactContextSummary({ symbol, pairName, timeframe, price, bid, ask, spread, pipDigits, technical, openCandle }) {
    const ind = technical?.indicators || {};
    return {
      symbol,
      pairName,
      timeframe,
      price,
      bid,
      ask,
      spread,
      pipDigits,
      candleCloseEpoch: openCandle ? openCandle.epoch + (technical?.timeframeSec || 60) : null,
      ema9: ind.ema9 !== null && ind.ema9 !== undefined ? Number(ind.ema9.toFixed(pipDigits)) : null,
      ema21: ind.ema21 !== null && ind.ema21 !== undefined ? Number(ind.ema21.toFixed(pipDigits)) : null,
      rsi: ind.rsi !== null && ind.rsi !== undefined ? Number(ind.rsi.toFixed(2)) : null,
      macdHist: ind.macd?.histogram !== null && ind.macd?.histogram !== undefined ? Number(ind.macd.histogram.toFixed(pipDigits + 1)) : null,
      atr: ind.atr?.value !== null && ind.atr?.value !== undefined ? Number(ind.atr.value.toFixed(pipDigits)) : null,
      srProximity: ind.sr?.proximity || null,
      distSupportPips: ind.sr?.distanceToSupportPips ?? null,
      distResistancePips: ind.sr?.distanceToResistancePips ?? null,
      pressureBuyPct: ind.pressure?.buyPct ?? null,
      pressureSellPct: ind.pressure?.sellPct ?? null,
      pressureWindow: ind.pressure?.window ?? 20,
      microForecast: ind.micro?.forecast ?? 'NEUTRO',
      microUpDown: ind.micro ? `${ind.micro.upTicks}/${ind.micro.downTicks}` : null,
      upperWickPips: ind.wicks?.upperWickPips ?? 0,
      lowerWickPips: ind.wicks?.lowerWickPips ?? 0,
      techDirection: technical?.direction || 'NEUTRO',
      techConfidence: technical?.confidence || 0
    };
  }

  return {
    pipValueFromDecimals,
    pipDigitsFromStep,
    sma,
    ema,
    rsi,
    macd,
    atr,
    bollinger,
    analyzeSupportResistance,
    analyzeMarketPressure,
    analyzeMicroCandles,
    analyzeCurrentWicks,
    computeTechnicalSignal,
    evaluateStrategySignal,
    buildTwoHalfPrediction,
    buildCompactContextSummary
  };
});
