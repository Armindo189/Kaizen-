/**
 * KAIZÉN DERIV PRO BOT — DERIV PROPOSAL ISOLATION & STRICT VALIDATOR
 * Garante validação rigorosa de especificações de contrato, limites de stake Deriv,
 * não reutilização cruzada de proposals/cache entre contratos/mercados/níveis,
 * verificação de compatibilidade e expiração de proposals antes de exibir ou comprar.
 *
 * Compatível com Browser (window.DerivProposalValidator) e Node (module.exports).
 */
(function (root) {
  'use strict';

  const DIGIT_BARRIER_CONTRACTS = new Set(['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH']);
  const NO_BARRIER_CONTRACTS = new Set(['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT', 'CALLE', 'PUTE']);
  const TOUCH_CONTRACTS = new Set(['ONETOUCH', 'NOTOUCH']);
  const TURBO_CONTRACTS = new Set(['TURBOSLONG', 'TURBOSSHORT']);

  const DERIV_MIN_STAKE = 0.35;
  const DERIV_MAX_STAKE = 50000;

  function round2(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return 0;
    return Math.round((x + Number.EPSILON) * 100) / 100;
  }

  function extractContractSpec(strategyOrSpec, overrides = {}) {
    const src = strategyOrSpec && typeof strategyOrSpec === 'object' ? strategyOrSpec : {};
    const c = (src.contract && typeof src.contract === 'object')
      ? src.contract
      : ((src.config?.contract && typeof src.config.contract === 'object') ? src.config.contract : src);

    const rawType = String(
      overrides.contract_type || overrides.type || c.type || c.contract_type || src.contract_type || 'DIGITDIFF'
    ).toUpperCase().trim();

    const market = String(
      overrides.market || overrides.symbol || src.market || src.symbol || (Array.isArray(src.markets) ? src.markets[0] : '') || 'R_100'
    ).trim();

    const rawDurUnit = String(overrides.duration_unit || c.duration_unit || src.duration_unit || (TURBO_CONTRACTS.has(rawType) ? 'm' : 't')).toLowerCase().trim();
    const duration_unit = ['t', 's', 'm', 'h', 'd'].includes(rawDurUnit) ? rawDurUnit : 't';

    let duration = Math.max(1, Math.round(Number(overrides.duration ?? c.duration ?? src.duration ?? 1) || 1));
    if (['ONETOUCH', 'NOTOUCH'].includes(rawType) && duration_unit === 't') {
      duration = Math.max(5, duration);
    }

    const currency = String(overrides.currency || c.currency || src.currency || 'USD').toUpperCase().trim() || 'USD';

    let barrier = null;
    if (DIGIT_BARRIER_CONTRACTS.has(rawType)) {
      const rawBar = overrides.barrier !== undefined ? overrides.barrier : (c.barrier !== undefined ? c.barrier : src.barrier);
      const bNum = rawBar !== undefined && rawBar !== null && rawBar !== '' ? Number(rawBar) : NaN;
      if (Number.isInteger(bNum)) {
        barrier = String(bNum);
      } else if (Number.isFinite(bNum)) {
        barrier = String(Math.round(bNum));
      } else {
        barrier = rawType === 'DIGITUNDER' ? '7' : (rawType === 'DIGITOVER' ? '2' : '0');
      }
    } else if (TOUCH_CONTRACTS.has(rawType)) {
      const rawBar = overrides.barrier !== undefined ? overrides.barrier : (c.barrier !== undefined ? c.barrier : src.barrier);
      barrier = (rawBar !== undefined && rawBar !== null && String(rawBar).trim() !== '') ? String(rawBar).trim() : '+0.5';
    } else if (NO_BARRIER_CONTRACTS.has(rawType)) {
      barrier = null; // Nunca enviar barreira de dígito em DIGITEVEN/DIGITODD/CALL/PUT
    }

    const spec = {
      market,
      contract_type: rawType,
      duration,
      duration_unit,
      currency,
      barrier
    };

    if (rawType === 'ACCU') {
      spec.growth_rate = Number(overrides.growth_rate ?? c.growth_rate ?? src.growth_rate ?? 0.02);
      const tp = Number(overrides.take_profit ?? c.take_profit ?? src.take_profit ?? 0);
      if (tp > 0) spec.take_profit = round2(tp);
    } else if (TURBO_CONTRACTS.has(rawType)) {
      spec.payout_per_point = Number(overrides.payout_per_point ?? c.payout_per_point ?? src.payout_per_point ?? 1);
      const tp = Number(overrides.take_profit ?? c.take_profit ?? src.take_profit ?? 0);
      if (tp > 0) spec.take_profit = round2(tp);
    }

    return spec;
  }

  function validateContractSpec(spec) {
    if (!spec || typeof spec !== 'object') {
      return { ok: false, error: 'Especificação de contrato ausente.' };
    }
    if (!spec.market || typeof spec.market !== 'string') {
      return { ok: false, error: 'Mercado/símbolo Deriv não definido.' };
    }
    const t = String(spec.contract_type || '').toUpperCase();
    const supported = new Set([
      'DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH', 'DIGITEVEN', 'DIGITODD',
      'CALL', 'PUT', 'CALLE', 'PUTE', 'ONETOUCH', 'NOTOUCH', 'ACCU', 'TURBOSLONG', 'TURBOSSHORT'
    ]);
    if (!supported.has(t)) {
      return { ok: false, error: `Tipo de contrato não suportado pela Deriv API: "${t}".` };
    }
    if (DIGIT_BARRIER_CONTRACTS.has(t)) {
      const b = Number(spec.barrier);
      if (!Number.isInteger(b)) {
        return { ok: false, error: `Contrato ${t} exige barreira numérica inteira (0–9).` };
      }
      if (t === 'DIGITOVER' && (b < 0 || b > 8)) {
        return { ok: false, error: 'Contrato DIGITOVER exige barreira entre 0 e 8.' };
      }
      if (t === 'DIGITUNDER' && (b < 1 || b > 9)) {
        return { ok: false, error: 'Contrato DIGITUNDER exige barreira entre 1 e 9.' };
      }
      if ((t === 'DIGITDIFF' || t === 'DIGITMATCH') && (b < 0 || b > 9)) {
        return { ok: false, error: `Contrato ${t} exige dígito entre 0 e 9.` };
      }
    }
    if (['ONETOUCH', 'NOTOUCH'].includes(t) && spec.duration_unit === 't' && Number(spec.duration) < 5) {
      return { ok: false, error: `Contrato ${t} em ticks exige duração mínima de 5 ticks na Deriv.` };
    }
    return { ok: true };
  }

  function buildContractSignature(specOrStrategy, baseStake = null) {
    const spec = extractContractSpec(specOrStrategy);
    const parts = [
      spec.market,
      spec.contract_type,
      spec.barrier !== null && spec.barrier !== undefined ? String(spec.barrier) : '-',
      String(spec.duration),
      spec.duration_unit,
      spec.currency
    ];
    if (spec.growth_rate !== undefined) parts.push(`gr:${spec.growth_rate}`);
    if (spec.payout_per_point !== undefined) parts.push(`ppp:${spec.payout_per_point}`);
    if (baseStake !== null && baseStake !== undefined && Number.isFinite(Number(baseStake))) {
      parts.push(`base:${round2(baseStake).toFixed(2)}`);
    }
    return parts.join('|');
  }

  function buildDerivProposalPayload(spec, stake, reqId) {
    const norm = extractContractSpec(spec);
    const check = validateContractSpec(norm);
    if (!check.ok) {
      throw new Error(check.error);
    }
    const amt = Number(stake);
    if (!Number.isFinite(amt) || amt < DERIV_MIN_STAKE || amt > DERIV_MAX_STAKE) {
      throw new Error(`Stake inválida para a Deriv ($${Number.isFinite(amt) ? amt : 'NaN'}). Mínimo: $${DERIV_MIN_STAKE.toFixed(2)}.`);
    }
    const rounded = round2(amt);
    if (Math.abs(amt - rounded) > 1e-6) {
      throw new Error(`Stake $${amt} excede a precisão máxima de 2 casas decimais exigida pela Deriv.`);
    }

    let payload;
    if (norm.contract_type === 'ACCU') {
      payload = {
        proposal: 1,
        amount: rounded,
        basis: 'stake',
        contract_type: 'ACCU',
        currency: norm.currency,
        underlying_symbol: norm.market,
        growth_rate: norm.growth_rate || 0.02,
        ...(norm.take_profit > 0 ? { limit_order: { take_profit: round2(norm.take_profit) } } : {})
      };
    } else if (TURBO_CONTRACTS.has(norm.contract_type)) {
      payload = {
        proposal: 1,
        amount: rounded,
        basis: 'stake',
        contract_type: norm.contract_type,
        currency: norm.currency,
        duration: norm.duration,
        duration_unit: norm.duration_unit === 't' ? 'm' : norm.duration_unit,
        underlying_symbol: norm.market,
        payout_per_point: norm.payout_per_point || 1,
        ...(norm.take_profit > 0 ? { limit_order: { take_profit: round2(norm.take_profit) } } : {})
      };
    } else {
      payload = {
        proposal: 1,
        amount: rounded,
        basis: 'stake',
        contract_type: norm.contract_type,
        currency: norm.currency,
        duration: norm.duration,
        duration_unit: norm.duration_unit,
        underlying_symbol: norm.market
      };
      if (DIGIT_BARRIER_CONTRACTS.has(norm.contract_type) || TOUCH_CONTRACTS.has(norm.contract_type)) {
        payload.barrier = String(norm.barrier);
      }
    }

    if (reqId !== undefined && reqId !== null) {
      payload.req_id = reqId;
    }
    return { payload, spec: norm, amount: rounded };
  }

  function validateAdaptedStake(rawValue, opts = {}) {
    const minStake = Number(opts.minStake || DERIV_MIN_STAKE);
    const maxStake = Number(opts.maxStake || DERIV_MAX_STAKE);
    const num = Number(rawValue);
    if (!Number.isFinite(num) || num <= 0) {
      return {
        valid: false,
        code: 'INVALID_NUMBER',
        rawValue: num,
        stake: null,
        precisionAdjusted: false,
        error: 'Stake adaptada inválida.'
      };
    }
    if (num < minStake - 1e-9) {
      return {
        valid: false,
        code: 'BELOW_DERIV_MIN',
        rawValue: num,
        stake: null,
        precisionAdjusted: false,
        error: `Stake adaptada ($${num.toFixed(4)}) abaixo do mínimo da Deriv ($${minStake.toFixed(2)}).`
      };
    }
    if (maxStake > 0 && num > maxStake + 1e-9) {
      return {
        valid: false,
        code: 'ABOVE_MAX_LIMIT',
        rawValue: num,
        stake: null,
        precisionAdjusted: false,
        error: `Stake adaptada ($${num.toFixed(2)}) excede o limite máximo permitido ($${maxStake.toFixed(2)}).`
      };
    }
    const rounded = round2(num);
    const precisionAdjusted = Math.abs(num - rounded) > 1e-6;
    if (rounded < minStake) {
      return {
        valid: false,
        code: 'BELOW_DERIV_MIN',
        rawValue: num,
        stake: null,
        precisionAdjusted,
        error: `Stake adaptada ($${rounded.toFixed(2)}) abaixo do mínimo da Deriv ($${minStake.toFixed(2)}).`
      };
    }
    return {
      valid: true,
      code: 'OK',
      rawValue: num,
      stake: rounded,
      precisionAdjusted,
      error: null
    };
  }

  function checkLongcodeCompatibility(longcode, spec) {
    if (!longcode || typeof longcode !== 'string') return { ok: true };
    const lc = longcode.toLowerCase();
    const ct = spec.contract_type;
    const bar = spec.barrier !== null && spec.barrier !== undefined ? String(spec.barrier) : '';

    if (ct === 'DIGITOVER' && (lc.includes('strictly lower') || lc.includes('differs') || lc.includes('equals') || lc.includes('even') || lc.includes('odd'))) {
      return { ok: false, reason: `Longcode contradiz DIGITOVER: "${longcode}"` };
    }
    if (ct === 'DIGITUNDER' && (lc.includes('strictly higher') || lc.includes('differs') || lc.includes('equals') || lc.includes('even') || lc.includes('odd'))) {
      return { ok: false, reason: `Longcode contradiz DIGITUNDER: "${longcode}"` };
    }
    if (ct === 'DIGITDIFF' && (lc.includes('strictly higher') || lc.includes('strictly lower') || lc.includes('equals') || lc.includes('even') || lc.includes('odd'))) {
      return { ok: false, reason: `Longcode contradiz DIGITDIFF: "${longcode}"` };
    }
    if (ct === 'DIGITMATCH' && (lc.includes('strictly higher') || lc.includes('strictly lower') || lc.includes('differs') || lc.includes('even') || lc.includes('odd'))) {
      return { ok: false, reason: `Longcode contradiz DIGITMATCH: "${longcode}"` };
    }
    if (ct === 'DIGITEVEN' && (lc.includes('odd') || lc.includes('differs') || lc.includes('strictly'))) {
      return { ok: false, reason: `Longcode contradiz DIGITEVEN: "${longcode}"` };
    }
    if (ct === 'DIGITODD' && (lc.includes('even') || lc.includes('differs') || lc.includes('strictly'))) {
      return { ok: false, reason: `Longcode contradiz DIGITODD: "${longcode}"` };
    }
    if (DIGIT_BARRIER_CONTRACTS.has(ct) && bar !== '') {
      // Check if longcode explicitly cites a different digit at "than X" / "from X" / "equals X"
      const m = lc.match(/(?:higher than|lower than|differs from|equals)\s+(\d)/i);
      if (m && m[1] !== bar) {
        return { ok: false, reason: `Barreira na resposta (${m[1]}) difere da solicitada (${bar}).` };
      }
    }
    return { ok: true };
  }

  function validateProposalResponse(rawResponse, reqSpec, requestedAmount, nowMs = Date.now()) {
    if (!rawResponse || typeof rawResponse !== 'object') {
      return { ok: false, status: 'unavailable', error: 'CONSULTA INDISPONÍVEL: resposta vazia da Deriv.' };
    }
    if (rawResponse.error) {
      return {
        ok: false,
        status: 'unavailable',
        error: `CONSULTA INDISPONÍVEL: ${rawResponse.error.message || 'Erro Deriv API'}`,
        errorCode: rawResponse.error.code || null
      };
    }

    const pr = rawResponse.proposal || rawResponse;
    if (!pr || typeof pr !== 'object' || !pr.id) {
      return { ok: false, status: 'incompatible', error: 'ERRO DE COMPATIBILIDADE DA PROPOSTA: ID de proposal ausente.' };
    }

    const isAccu = reqSpec.contract_type === 'ACCU';
    const isTurbo = TURBO_CONTRACTS.has(reqSpec.contract_type);
    const ask = Number(pr.ask_price ?? requestedAmount);
    const rawPayout = pr.payout ?? pr.contract_details?.maximum_payout;
    const payout = (isAccu || isTurbo) ? Number(rawPayout || ask) : Number(pr.payout);

    if (!Number.isFinite(ask) || ask <= 0) {
      return { ok: false, status: 'incompatible', error: 'ERRO DE COMPATIBILIDADE DA PROPOSTA: ask_price inválido.' };
    }
    if (!isAccu && !isTurbo && (!Number.isFinite(payout) || payout <= 0)) {
      return { ok: false, status: 'incompatible', error: 'ERRO DE COMPATIBILIDADE DA PROPOSTA: payout ausente ou inválido.' };
    }

    // Check expiration
    const nowSec = Math.floor(nowMs / 1000);
    if (pr.date_expiry !== undefined && pr.date_expiry !== null) {
      const exp = Number(pr.date_expiry);
      if (Number.isFinite(exp) && exp <= nowSec) {
        return {
          ok: false,
          status: 'incompatible',
          error: 'ERRO DE COMPATIBILIDADE DA PROPOSTA: proposal já expirada.'
        };
      }
    }

    // Check echoed fields when present in Deriv payload
    const echoedType = pr.contract_type ? String(pr.contract_type).toUpperCase() : null;
    if (echoedType && echoedType !== reqSpec.contract_type) {
      return {
        ok: false,
        status: 'incompatible',
        error: `ERRO DE COMPATIBILIDADE DA PROPOSTA: contrato retornado (${echoedType}) difere do solicitado (${reqSpec.contract_type}).`
      };
    }

    const echoedSymbol = pr.symbol || pr.underlying_symbol || null;
    if (echoedSymbol && String(echoedSymbol) !== String(reqSpec.market)) {
      return {
        ok: false,
        status: 'incompatible',
        error: `ERRO DE COMPATIBILIDADE DA PROPOSTA: mercado retornado (${echoedSymbol}) difere do solicitado (${reqSpec.market}).`
      };
    }

    if (pr.currency && String(pr.currency).toUpperCase() !== String(reqSpec.currency).toUpperCase()) {
      return {
        ok: false,
        status: 'incompatible',
        error: `ERRO DE COMPATIBILIDADE DA PROPOSTA: moeda retornada (${pr.currency}) difere da solicitada (${reqSpec.currency}).`
      };
    }

    const echoedBarrier = pr.barrier ?? pr.contract_details?.barrier;
    if (DIGIT_BARRIER_CONTRACTS.has(reqSpec.contract_type) && echoedBarrier !== undefined && echoedBarrier !== null) {
      if (String(echoedBarrier) !== String(reqSpec.barrier)) {
        return {
          ok: false,
          status: 'incompatible',
          error: `ERRO DE COMPATIBILIDADE DA PROPOSTA: barreira retornada (${echoedBarrier}) difere da solicitada (${reqSpec.barrier}).`
        };
      }
    }

    // Check ask vs requested amount coherence (allowing small Deriv pricing tick variance up to max(0.05, 3%))
    const maxAskDrift = Math.max(0.05, requestedAmount * 0.03);
    if (Math.abs(ask - requestedAmount) > maxAskDrift) {
      return {
        ok: false,
        status: 'incompatible',
        error: `ERRO DE COMPATIBILIDADE DA PROPOSTA: valor ask_price ($${ask.toFixed(2)}) diverge da stake solicitada ($${requestedAmount.toFixed(2)}).`
      };
    }

    // Check longcode alignment
    const lcCheck = checkLongcodeCompatibility(pr.longcode, reqSpec);
    if (!lcCheck.ok) {
      return {
        ok: false,
        status: 'incompatible',
        error: `ERRO DE COMPATIBILIDADE DA PROPOSTA: ${lcCheck.reason}`
      };
    }

    const netProfit = round2(payout - ask);
    const payoutRatio = +(payout / ask).toFixed(4);
    const pct = +(payout / ask * 100).toFixed(2);

    return {
      ok: true,
      status: 'ok',
      data: {
        success: true,
        source: 'deriv',
        market: reqSpec.market,
        contract_type: reqSpec.contract_type,
        barrier: echoedBarrier ?? reqSpec.barrier ?? null,
        duration: reqSpec.duration,
        duration_unit: reqSpec.duration_unit,
        currency: reqSpec.currency,
        payout: round2(payout),
        ask: round2(ask),
        stake: round2(requestedAmount),
        netProfit,
        payoutRatio,
        pct,
        id: String(pr.id),
        date_expiry: pr.date_expiry !== undefined && pr.date_expiry !== null ? Number(pr.date_expiry) : null,
        spot: pr.spot !== undefined ? Number(pr.spot) : null,
        longcode: pr.longcode || '',
        contract_details: pr.contract_details || null
      }
    };
  }

  function isProposalValidForBuy(proposalData, reqSpec, nowMs = Date.now()) {
    if (!proposalData || !proposalData.id) {
      return { valid: false, reason: 'Proposal ausente ou sem ID.' };
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (proposalData.date_expiry !== undefined && proposalData.date_expiry !== null) {
      if (Number(proposalData.date_expiry) <= nowSec) {
        return { valid: false, reason: 'Proposal expirada antes da compra. Solicitando nova proposta.' };
      }
    }
    if (reqSpec) {
      if (proposalData.market && proposalData.market !== reqSpec.market) {
        return { valid: false, reason: 'Mercado da proposal não corresponde à ordem atual.' };
      }
      if (proposalData.contract_type && proposalData.contract_type !== reqSpec.contract_type) {
        return { valid: false, reason: 'Contrato da proposal não corresponde à ordem atual.' };
      }
      if (DIGIT_BARRIER_CONTRACTS.has(reqSpec.contract_type) && String(proposalData.barrier ?? '') !== String(reqSpec.barrier ?? '')) {
        return { valid: false, reason: 'Barreira da proposal não corresponde à ordem atual.' };
      }
    }
    return { valid: true };
  }

  function computeProportionalAdaptation(customMg, strategyBaseStake, opts = {}) {
    const refStake = Number(customMg?.referenceStake || 0.35);
    const stratBase = Number(strategyBaseStake);
    if (!Number.isFinite(refStake) || refStake <= 0) {
      return { ok: false, error: 'Stake de referência do Martingale inválida.' };
    }
    if (!Number.isFinite(stratBase) || stratBase < DERIV_MIN_STAKE) {
      return { ok: false, error: `Stake inicial da estratégia inválida ($${stratBase}). Mínimo Deriv: $${DERIV_MIN_STAKE.toFixed(2)}.` };
    }

    const calcMethod = customMg?.calcMethod || 'proportional';
    const rawSteps = Array.isArray(customMg?.steps) ? customMg.steps.slice(0, Number(customMg?.levelsCount || customMg.steps.length)) : [];
    if (!rawSteps.length) {
      return { ok: false, error: 'Martingale Personalizado sem degraus definidos.' };
    }

    const factor = calcMethod === 'exact_steps' ? 1 : (stratBase / refStake);
    const levels = [];
    let hasInvalidStake = false;
    let firstError = null;
    let accOriginal = 0;
    let accAdapted = 0;

    for (let i = 0; i < rawSteps.length; i++) {
      const originalStake = round2(Number(rawSteps[i]));
      const rawAdapted = originalStake * factor;
      const check = validateAdaptedStake(rawAdapted, {
        minStake: opts.minStake || DERIV_MIN_STAKE,
        maxStake: opts.maxStake || DERIV_MAX_STAKE
      });
      accOriginal = round2(accOriginal + originalStake);
      if (check.valid) {
        accAdapted = round2(accAdapted + check.stake);
      } else {
        hasInvalidStake = true;
        if (!firstError) firstError = `G${i + 1}: ${check.error}`;
      }
      levels.push({
        levelIndex: i + 1,
        label: `G${i + 1}`,
        originalStake,
        rawAdaptedStake: rawAdapted,
        adaptedStake: check.stake,
        valid: check.valid,
        precisionAdjusted: check.precisionAdjusted,
        error: check.error,
        accumulatedOriginalAfterLoss: accOriginal,
        accumulatedAdaptedAfterLoss: check.valid ? accAdapted : null
      });
    }

    return {
      ok: !hasInvalidStake,
      error: firstError,
      referenceStake: round2(refStake),
      strategyBaseStake: round2(stratBase),
      factor,
      calcMethod,
      levels,
      adaptedSteps: levels.every(l => l.valid) ? levels.map(l => l.adaptedStake) : []
    };
  }

  function isMartingaleContractCompatible(family, contractType) {
    const fam = String(family || 'ALL').toUpperCase();
    const ct = String(contractType || 'DIGITOVER').toUpperCase();
    if (fam === 'ALL' || fam === 'ANY') return { compatible: true, familyLabel: 'Universal' };
    if (fam === 'DIGITS') {
      const isDigit = ['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH', 'DIGITEVEN', 'DIGITODD'].includes(ct);
      return { compatible: isDigit, familyLabel: 'Dígitos' };
    }
    if (fam === 'DIGITEVEN_ODD') {
      const isEvenOdd = ['DIGITEVEN', 'DIGITODD'].includes(ct);
      return { compatible: isEvenOdd, familyLabel: 'Par / Ímpar' };
    }
    if (fam === 'CALL_PUT') {
      const isCallPut = ['CALL', 'PUT', 'CALLE', 'PUTE'].includes(ct);
      return { compatible: isCallPut, familyLabel: 'CALL / PUT' };
    }
    if (fam === ct) {
      return { compatible: true, familyLabel: fam };
    }
    return { compatible: false, familyLabel: fam };
  }

  const api = {
    DERIV_MIN_STAKE,
    DERIV_MAX_STAKE,
    DIGIT_BARRIER_CONTRACTS,
    NO_BARRIER_CONTRACTS,
    round2,
    extractContractSpec,
    validateContractSpec,
    buildContractSignature,
    buildDerivProposalPayload,
    validateAdaptedStake,
    validateProposalResponse,
    isProposalValidForBuy,
    computeProportionalAdaptation,
    isMartingaleContractCompatible
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.DerivProposalValidator = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
