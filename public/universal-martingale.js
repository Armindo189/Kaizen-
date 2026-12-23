/**
 * ============================================================================
 * DERIV PRO BOT — UNIVERSAL MARTINGALE ENGINE & CENTRAL LIBRARY
 * Motor universal de recuperação e progressão de stakes compartilhado entre:
 * Dashboard, Híbrida Dash, Kaizén Autonomous, Multi-Real e Sinais.
 *
 * Compatível com Browser (window.UniversalMartingale) e Node (module.exports).
 * ZERO eval / new Function para fórmulas matemáticas (parser seguro em AST).
 * ============================================================================
 */
(function (root, factory) {
  let ParceledMod = null;
  if (typeof module === 'object' && module.exports) {
    try {
      ParceledMod = require('./parceled-martingale.js');
    } catch (_) {
      ParceledMod = null;
    }
    module.exports = factory(ParceledMod);
  } else {
    ParceledMod = root.ParceledMartingale || (root.ParceledMartingaleManager ? { ParceledMartingaleManager: root.ParceledMartingaleManager } : null);
    const api = factory(ParceledMod);
    root.UniversalMartingale = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (ParceledMod) {
  'use strict';

  const LIB_STORAGE_KEY = 'deriv_pro_universal_mg_lib_v1';
  const INST_STORAGE_KEY = 'deriv_pro_universal_mg_instances_v1';
  const DEBT_EPSILON = 0.005;
  const MAX_SAFE_STAKE = 1000000;
  const MAX_PROCESSED_IDS = 300;
  const RECENT_HISTORY_LIMIT = 50;

  function round2(n) {
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function round4(n) {
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 10000) / 10000;
  }

  function safeClone(obj, fallback = null) {
    try {
      return JSON.parse(JSON.stringify(obj));
    } catch (_) {
      return fallback;
    }
  }

  function getParceledClass() {
    if (ParceledMod && typeof ParceledMod.ParceledMartingaleManager === 'function') {
      return ParceledMod.ParceledMartingaleManager;
    }
    if (typeof globalThis !== 'undefined' && typeof globalThis.ParceledMartingaleManager === 'function') {
      return globalThis.ParceledMartingaleManager;
    }
    return null;
  }

  // ============================================================================
  // SAFE MATH & BOOLEAN EXPRESSION PARSER (NO eval / NO new Function)
  // ============================================================================
  const SAFE_FUNCTIONS = {
    min: (...args) => Math.min(...args),
    max: (...args) => Math.max(...args),
    abs: (x) => Math.abs(x),
    ceil: (x) => Math.ceil(x),
    floor: (x) => Math.floor(x),
    round: (x, decimals = 0) => {
      const f = Math.pow(10, Math.max(0, Math.min(6, Math.round(Number(decimals) || 0))));
      return Math.round(Number(x) * f) / f;
    },
    pow: (a, b) => Math.pow(a, b),
    sqrt: (x) => Math.sqrt(Math.max(0, x)),
    clamp: (v, lo, hi) => Math.min(Math.max(v, lo), hi),
    iff: (cond, a, b) => (cond ? a : b)
  };

  function tokenizeExpr(expr) {
    const src = String(expr || '').trim();
    if (!src) throw new Error('Expressão vazia');
    if (src.length > 600) throw new Error('Expressão excede o limite de 600 caracteres');
    const tokens = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      // Two-char operators
      const two = src.slice(i, i + 2);
      if (two === '>=' || two === '<=' || two === '==' || two === '!=' || two === '&&' || two === '||' || two === '**') {
        tokens.push({ type: 'op', value: two === '**' ? '^' : two });
        i += 2;
        continue;
      }
      if ('+-*/%^<>!()?,:'.includes(ch)) {
        if (ch === '(' || ch === ')') tokens.push({ type: 'paren', value: ch });
        else if (ch === ',') tokens.push({ type: 'comma', value: ch });
        else if (ch === '?' || ch === ':') tokens.push({ type: 'ternary', value: ch });
        else tokens.push({ type: 'op', value: ch });
        i++;
        continue;
      }
      // Number literal
      if (/[0-9.]/.test(ch)) {
        let numStr = '';
        let dotCount = 0;
        while (i < src.length && /[0-9.]/.test(src[i])) {
          if (src[i] === '.') dotCount++;
          if (dotCount > 1) throw new Error('Número inválido na fórmula');
          numStr += src[i++];
        }
        const n = Number(numStr);
        if (!Number.isFinite(n)) throw new Error(`Número inválido: ${numStr}`);
        tokens.push({ type: 'num', value: n });
        continue;
      }
      // Identifier
      if (/[a-zA-Z_$]/.test(ch)) {
        let id = '';
        while (i < src.length && /[a-zA-Z0-9_$]/.test(src[i])) {
          id += src[i++];
        }
        const lower = id.toLowerCase();
        if (lower === 'true') tokens.push({ type: 'num', value: 1 });
        else if (lower === 'false') tokens.push({ type: 'num', value: 0 });
        else if (lower === 'and') tokens.push({ type: 'op', value: '&&' });
        else if (lower === 'or') tokens.push({ type: 'op', value: '||' });
        else if (lower === 'not') tokens.push({ type: 'op', value: '!' });
        else tokens.push({ type: 'id', value: id });
        continue;
      }
      throw new Error(`Caractere não permitido na fórmula: "${ch}"`);
    }
    return tokens;
  }

  function evaluateSafeExpression(expr, scope = {}) {
    const tokens = tokenizeExpr(expr);
    let pos = 0;

    function peek() { return tokens[pos] || null; }
    function consume() { return tokens[pos++] || null; }

    function parseTernary() {
      let cond = parseOr();
      if (peek() && peek().type === 'ternary' && peek().value === '?') {
        consume();
        const whenTrue = parseTernary();
        const colon = consume();
        if (!colon || colon.type !== 'ternary' || colon.value !== ':') {
          throw new Error('Esperado ":" no operador condicional');
        }
        const whenFalse = parseTernary();
        return cond ? whenTrue : whenFalse;
      }
      return cond;
    }

    function parseOr() {
      let left = parseAnd();
      while (peek() && peek().type === 'op' && peek().value === '||') {
        consume();
        const right = parseAnd();
        left = (Boolean(left) || Boolean(right)) ? 1 : 0;
      }
      return left;
    }

    function parseAnd() {
      let left = parseEquality();
      while (peek() && peek().type === 'op' && peek().value === '&&') {
        consume();
        const right = parseEquality();
        left = (Boolean(left) && Boolean(right)) ? 1 : 0;
      }
      return left;
    }

    function parseEquality() {
      let left = parseComparison();
      while (peek() && peek().type === 'op' && (peek().value === '==' || peek().value === '!=')) {
        const op = consume().value;
        const right = parseComparison();
        left = (op === '==' ? (Number(left) === Number(right)) : (Number(left) !== Number(right))) ? 1 : 0;
      }
      return left;
    }

    function parseComparison() {
      let left = parseAddSub();
      while (peek() && peek().type === 'op' && ['>', '>=', '<', '<='].includes(peek().value)) {
        const op = consume().value;
        const right = parseAddSub();
        if (op === '>') left = Number(left) > Number(right) ? 1 : 0;
        else if (op === '>=') left = Number(left) >= Number(right) ? 1 : 0;
        else if (op === '<') left = Number(left) < Number(right) ? 1 : 0;
        else if (op === '<=') left = Number(left) <= Number(right) ? 1 : 0;
      }
      return left;
    }

    function parseAddSub() {
      let left = parseMulDiv();
      while (peek() && peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const right = parseMulDiv();
        left = op === '+' ? (Number(left) + Number(right)) : (Number(left) - Number(right));
      }
      return left;
    }

    function parseMulDiv() {
      let left = parsePower();
      while (peek() && peek().type === 'op' && ['*', '/', '%'].includes(peek().value)) {
        const op = consume().value;
        const right = parsePower();
        if (op === '*') left = Number(left) * Number(right);
        else if (op === '/') {
          const den = Number(right);
          if (Math.abs(den) < 1e-12) throw new Error('Divisão por zero na fórmula');
          left = Number(left) / den;
        } else {
          const den = Number(right);
          if (Math.abs(den) < 1e-12) throw new Error('Módulo por zero na fórmula');
          left = Number(left) % den;
        }
      }
      return left;
    }

    function parsePower() {
      let left = parseUnary();
      if (peek() && peek().type === 'op' && peek().value === '^') {
        consume();
        const right = parsePower();
        left = Math.pow(Number(left), Number(right));
      }
      return left;
    }

    function parseUnary() {
      if (peek() && peek().type === 'op' && (peek().value === '-' || peek().value === '+' || peek().value === '!')) {
        const op = consume().value;
        const val = parseUnary();
        if (op === '-') return -Number(val);
        if (op === '+') return +Number(val);
        return val ? 0 : 1;
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();
      if (!tok) throw new Error('Fim inesperado da fórmula');
      if (tok.type === 'num') {
        consume();
        return tok.value;
      }
      if (tok.type === 'paren' && tok.value === '(') {
        consume();
        const val = parseTernary();
        const close = consume();
        if (!close || close.type !== 'paren' || close.value !== ')') {
          throw new Error('Parêntese não fechado na fórmula');
        }
        return val;
      }
      if (tok.type === 'id') {
        consume();
        const name = tok.value;
        if (peek() && peek().type === 'paren' && peek().value === '(') {
          consume();
          const args = [];
          if (!(peek() && peek().type === 'paren' && peek().value === ')')) {
            while (true) {
              args.push(parseTernary());
              if (peek() && peek().type === 'comma') {
                consume();
              } else {
                break;
              }
            }
          }
          const close = consume();
          if (!close || close.type !== 'paren' || close.value !== ')') {
            throw new Error(`Parêntese não fechado na função ${name}`);
          }
          const fn = SAFE_FUNCTIONS[name] || SAFE_FUNCTIONS[name.toLowerCase()];
          if (!fn) throw new Error(`Função não permitida: ${name}`);
          return fn(...args);
        }
        if (Object.prototype.hasOwnProperty.call(scope, name)) {
          const val = scope[name];
          return typeof val === 'boolean' ? (val ? 1 : 0) : Number(val || 0);
        }
        return 0;
      }
      throw new Error(`Token inesperado: ${tok.value}`);
    }

    const res = parseTernary();
    if (pos < tokens.length) {
      throw new Error(`Expressão malformada perto de "${tokens[pos].value}"`);
    }
    const numRes = Number(res);
    if (!Number.isFinite(numRes)) {
      throw new Error('Resultado numérico inválido na fórmula');
    }
    return numRes;
  }

  function validateSafeExpression(expr) {
    try {
      const sampleScope = {
        baseStake: 1, currentStake: 1, lastStake: 1, recoveryDebt: 2,
        accumulatedLoss: 2, accumulatedProfit: 0, netProfit: 0, lastProfit: -1,
        payoutRatio: 1.95, netPayoutRatio: 0.95, wins: 1, losses: 1, ops: 2,
        winStreak: 0, lossStreak: 1, recoveryWins: 0, recoveryStep: 1, stages: 2,
        level: 1, balance: 100, maxStake: 50, prevWin: 0, lastLossAmount: 1,
        targetProfit: 0.5, recentWinRate: 50, step: 1
      };
      evaluateSafeExpression(expr, sampleScope);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  // ============================================================================
  // NORMALIZATION OF CONFIG & RULE SCHEMAS
  // ============================================================================
  function normalizeRuleType(rawMode) {
    const m = String(rawMode || 'none').toLowerCase().trim();
    if (m === 'none' || m === 'fixed' || m === 'fixo') return 'none';
    if (m === 'classic' || m === 'multiplier' || m === 'multiplicador' || m === 'mathematical' || m === 'matematico') return 'multiplier';
    if (m === 'parcels' || m === 'parceled' || m === 'parcelado' || m === 'etapas') return 'parceled';
    if (m === 'target_recovery' || m === 'recover_all' || m === 'exact_recovery' || m === 'payout_recovery') return 'target_recovery';
    if (m === 'accumulated_recovery' || m === 'acumulado' || m === 'loss_plus_target') return 'accumulated_recovery';
    if (m === 'sequence' || m === 'sequencia' || m === 'custom') return 'sequence';
    if (m === 'fibonacci' || m === 'fib') return 'fibonacci';
    if (m === 'anti' || m === 'anti_martingale' || m === 'soros') return 'anti';
    if (m === 'formula' || m === 'custom_formula' || m === 'math_formula') return 'custom_formula';
    if (m === 'hybrid_rules' || m === 'history_adaptive' || m === 'adaptive' || m === 'conditional') return 'hybrid_rules';
    if (m === 'custom_steps' || m === 'personalizado' || m === 'g1_g15' || m === 'campos') return 'custom_steps';
    return 'multiplier';
  }

  function normalizeMethodConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const r = (src.rule && typeof src.rule === 'object') ? src.rule : src;
    const type = normalizeRuleType(r.type || r.mode || src.type || src.mode || 'multiplier');
    const factor = Number(r.factor ?? r.multiplier ?? src.factor ?? 2.0);
    const stagesRaw = Math.round(Number(r.stages ?? r.parts ?? src.stages ?? 2));
    const stages = Number.isFinite(stagesRaw) && stagesRaw >= 2 ? Math.min(20, stagesRaw) : 2;
    const delayStartLoss = Math.max(1, Math.round(Number(r.delayStartLoss ?? r.delay ?? 1) || 1));
    const recoveryPct = Math.max(1, Number(r.recoveryPct ?? r.recoveryPctPerWin ?? 100) || 100);
    const targetProfitPct = Math.max(0, Number(r.targetProfitPct ?? 0) || 0);
    const targetProfitFixed = Math.max(0, Number(r.targetProfitFixed ?? 0) || 0);
    const maxLevels = Math.max(0, Math.round(Number(r.maxLevels ?? r.maxSteps ?? 0) || 0));
    const maxStakeRaw = Number(r.maxStake ?? src.maxStake ?? 0);
    const maxStake = Number.isFinite(maxStakeRaw) && maxStakeRaw > 0 ? round2(maxStakeRaw) : 0;
    const maxStakeMultiplierRaw = Number(r.maxStakeMultiplier ?? src.maxStakeMultiplier ?? 0);
    const maxStakeMultiplier = Number.isFinite(maxStakeMultiplierRaw) && maxStakeMultiplierRaw > 0 ? maxStakeMultiplierRaw : 0;
    const maxExposureRaw = Number(r.maxExposure ?? src.maxExposure ?? 0);
    const maxExposure = Number.isFinite(maxExposureRaw) && maxExposureRaw > 0 ? round2(maxExposureRaw) : 0;
    const maxRecoveryBudgetRaw = Number(r.maxRecoveryBudget ?? src.maxRecoveryBudget ?? 0);
    const maxRecoveryBudget = Number.isFinite(maxRecoveryBudgetRaw) && maxRecoveryBudgetRaw > 0 ? round2(maxRecoveryBudgetRaw) : 0;
    const maxAccumulatedLossRaw = Number(r.maxAccumulatedLoss ?? src.maxAccumulatedLoss ?? 0);
    const maxAccumulatedLoss = Number.isFinite(maxAccumulatedLossRaw) && maxAccumulatedLossRaw > 0 ? round2(maxAccumulatedLossRaw) : 0;
    const minBalanceRaw = Number(r.minBalance ?? src.minBalance ?? 0);
    const minBalance = Number.isFinite(minBalanceRaw) && minBalanceRaw > 0 ? round2(minBalanceRaw) : 0;
    const maxSimExpRaw = Number(r.maxSimultaneousExposure ?? src.maxSimultaneousExposure ?? 0);
    const maxSimultaneousExposure = Number.isFinite(maxSimExpRaw) && maxSimExpRaw > 0 ? Math.round(maxSimExpRaw) : 0;
    const onMaxLevel = ['cap', 'reset', 'stop'].includes(String(r.onMaxLevel || '').toLowerCase())
      ? String(r.onMaxLevel).toLowerCase()
      : 'cap';

    let sequence = [];
    if (Array.isArray(r.sequence)) {
      sequence = r.sequence.map(Number).filter(n => Number.isFinite(n) && n > 0);
    } else if (typeof r.sequence === 'string' && r.sequence.trim()) {
      sequence = r.sequence.split(/[,;\s]+/).map(Number).filter(n => Number.isFinite(n) && n > 0);
    }
    if (!sequence.length && type === 'sequence') {
      sequence = [1, 2, 4, 8];
    }

    let customSteps = [];
    if (Array.isArray(r.customSteps)) {
      customSteps = r.customSteps.map(Number).filter(n => Number.isFinite(n) && n > 0).slice(0, 15).map(round2);
    } else {
      const arr = [];
      for (let k = 1; k <= 15; k++) {
        const val = Number(r[`g${k}`] ?? r[`step${k}`] ?? src[`g${k}`] ?? 0);
        if (val > 0) arr.push(round2(val));
      }
      if (arr.length) customSteps = arr;
    }
    if (!customSteps.length && type === 'custom_steps') {
      customSteps = [];
    }

    const formula = typeof r.formula === 'string' ? r.formula.trim() : '';
    const onWinFormula = typeof r.onWinFormula === 'string' ? r.onWinFormula.trim() : '';
    const onLossFormula = typeof r.onLossFormula === 'string' ? r.onLossFormula.trim() : '';
    const resetCondition = typeof r.resetCondition === 'string' ? r.resetCondition.trim() : '';
    const sequenceMode = r.sequenceMode === 'stake' ? 'stake' : 'multiplier';

    const customVars = {};
    if (r.customVars && typeof r.customVars === 'object') {
      Object.keys(r.customVars).slice(0, 16).forEach(k => {
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) {
          const val = Number(r.customVars[k]);
          if (Number.isFinite(val)) customVars[k] = val;
        }
      });
    }

    const transitions = Array.isArray(r.transitions) ? r.transitions.slice(0, 12).map(tr => ({
      on: tr?.on === 'win' ? 'win' : (tr?.on === 'loss' ? 'loss' : 'any'),
      condition: typeof tr?.condition === 'string' ? tr.condition.trim() : '1',
      action: ['formula', 'set_var', 'reset', 'next_stage', 'stop'].includes(tr?.action) ? tr.action : 'formula',
      varName: typeof tr?.varName === 'string' ? tr.varName.trim() : '',
      expr: typeof tr?.expr === 'string' ? tr.expr.trim() : ''
    })) : [];

    return {
      id: src.id || r.id || ('mg-' + Date.now()),
      name: String(src.name || src.gale_name || r.name || 'Martingale Personalizado').trim(),
      description: String(src.description || r.description || '').trim(),
      explanation: String(src.explanation || r.explanation || '').trim(),
      riskNotes: String(src.riskNotes || src.risks || r.riskNotes || '').trim(),
      source: src.source || (src.builtin ? 'builtin' : (src.aiGenerated ? 'ai' : 'custom')),
      builtin: Boolean(src.builtin),
      aiGenerated: Boolean(src.aiGenerated),
      type,
      factor: Number.isFinite(factor) && factor > 0 ? round4(factor) : 2.0,
      stages,
      delayStartLoss,
      recoveryPct: round2(recoveryPct),
      targetProfitPct: round2(targetProfitPct),
      targetProfitFixed: round2(targetProfitFixed),
      maxLevels,
      onMaxLevel,
      maxStake,
      maxStakeMultiplier,
      maxExposure,
      maxRecoveryBudget,
      maxAccumulatedLoss,
      minBalance,
      maxSimultaneousExposure,
      sequence,
      sequenceMode,
      customSteps,
      customAuthError: typeof r.customAuthError === 'string' ? r.customAuthError : (typeof src.customAuthError === 'string' ? src.customAuthError : ''),
      customMartingaleId: r.customMartingaleId || src.customMartingaleId || null,
      martingaleVersion: r.martingaleVersion || src.martingaleVersion || null,
      authorizationId: r.authorizationId || src.authorizationId || null,
      formula,
      onWinFormula,
      onLossFormula,
      resetCondition,
      customVars,
      transitions,
      resetOnWin: r.resetOnWin !== false,
      historyWindow: Math.max(2, Math.min(50, Math.round(Number(r.historyWindow || 10))))
    };
  }

  // ============================================================================
  // BUILT-IN PRE-REGISTERED LIBRARY METHODS
  // ============================================================================
  function getBuiltinMethods() {
    return [
      normalizeMethodConfig({
        id: 'builtin-parceled-2',
        name: 'MARTINGALE PARCELADO EM 2 ETAPAS',
        description: 'Divide a recuperação da perda em 2 vitórias pelo payout real; nunca volta à stake base após a 1ª vitória parcial.',
        explanation: 'Ao perder, calcula a dívida acumulada e divide a recuperação em 2 parcelas proporcionais ao payout líquido real do contrato. Após a 1ª vitória na recuperação, abate o lucro obtido e mantém/recalcula a 2ª parcela até quitar a dívida; só reinicia a stake base após completar as 2 etapas com a dívida quitada.',
        riskNotes: 'Se ocorrer nova perda durante a recuperação, a dívida acumula e é recalculada pelas etapas restantes. Configure Stop Loss e maxStake adequados à sua banca.',
        builtin: true,
        source: 'builtin',
        type: 'parceled',
        stages: 2,
        factor: 2.0,
        maxLevels: 0
      }),
      normalizeMethodConfig({
        id: 'builtin-parceled-3',
        name: 'Martingale Parcelado em 3 Etapas',
        description: 'Dilui a recuperação de perdas em 3 vitórias consecutivas/parciais com exposição menor por operação.',
        explanation: 'Similar ao parcelado em 2 etapas, porém distribui a dívida por 3 parcelas, reduzindo drasticamente a altura da stake necessária após cada loss.',
        riskNotes: 'Requer 3 acertos de recuperação para encerrar o ciclo e voltar à stake base.',
        builtin: true,
        source: 'builtin',
        type: 'parceled',
        stages: 3,
        factor: 1.5,
        maxLevels: 0
      }),
      normalizeMethodConfig({
        id: 'builtin-parceled-4',
        name: 'Martingale Parcelado em 4 Etapas',
        description: 'Recuperação ultra suave dividida em 4 parcelas com base no payout real confirmado.',
        explanation: 'Fatiamento da dívida acumulada em 4 etapas para maximizar a sobrevivência da banca em mercados com payout médio ou alto.',
        riskNotes: 'Ciclo de recuperação mais longo até voltar à stake inicial.',
        builtin: true,
        source: 'builtin',
        type: 'parceled',
        stages: 4,
        factor: 1.35,
        maxLevels: 0
      }),
      normalizeMethodConfig({
        id: 'builtin-classic-2x',
        name: 'Martingale Clássico (2.0x)',
        description: 'Multiplica a stake por 2.0x a cada perda consecutiva e retorna à stake base ao vencer.',
        explanation: 'Progressão matemática clássica com multiplicador 2.0x sobre a stake anterior após cada loss.',
        riskNotes: 'Crescimento exponencial em sequências longas de perdas.',
        builtin: true,
        source: 'builtin',
        type: 'multiplier',
        factor: 2.0,
        delayStartLoss: 1,
        maxLevels: 6
      }),
      normalizeMethodConfig({
        id: 'builtin-target-recovery',
        name: 'Recuperação Exata por Payout Real',
        description: 'Calcula dinamicamente a stake exata para recuperar 100% da dívida numa vitória considerando o payout real.',
        explanation: 'Utiliza a fórmula (dívida × %recuperação) / (payoutRatio - 1) usando sempre o retorno líquido confirmado do contrato atual.',
        riskNotes: 'Em contratos de payout baixo (ex: DIGITDIFF), a stake calculada pode ser elevada.',
        builtin: true,
        source: 'builtin',
        type: 'target_recovery',
        recoveryPct: 100,
        targetProfitPct: 0,
        maxLevels: 6
      }),
      normalizeMethodConfig({
        id: 'builtin-accumulated-profit',
        name: 'Recuperação Acumulada + Lucro Alvo',
        description: 'Recupera toda a perda acumulada do ciclo adicionando um lucro líquido extra de 25% da stake base.',
        explanation: 'Soma todas as perdas líquidas do ciclo + 25% da stake base e divide pelo retorno líquido real para sair do ciclo positivo.',
        riskNotes: 'Exige banca compatível para sequências de perdas em contratos com payout < 1.95x.',
        builtin: true,
        source: 'builtin',
        type: 'accumulated_recovery',
        recoveryPct: 100,
        targetProfitPct: 25,
        maxLevels: 6
      }),
      normalizeMethodConfig({
        id: 'builtin-fibonacci',
        name: 'Martingale Fibonacci',
        description: 'Aumenta os multiplicadores seguindo a sequência de Fibonacci (1, 1, 2, 3, 5, 8, 13...).',
        explanation: 'Progressão mais gradual que o dobramento clássico, reduzindo o impacto em sequências curtas de perdas.',
        riskNotes: 'Pode não recuperar integralmente a dívida em 1 acerto se o payout for menor que 2.0x.',
        builtin: true,
        source: 'builtin',
        type: 'fibonacci',
        maxLevels: 8
      }),
      normalizeMethodConfig({
        id: 'builtin-anti-soros',
        name: 'Anti-Martingale (Soros)',
        description: 'Reinveste ganhos multiplicando por 1.8x após WIN até 3 níveis e retorna à stake base após LOSS.',
        explanation: 'Aproveita sequências vencedoras mantendo o risco inicial limitado à stake base em caso de perda.',
        riskNotes: 'Um loss no nível 2 ou 3 devolve o lucro acumulado na sequência.',
        builtin: true,
        source: 'builtin',
        type: 'anti',
        factor: 1.8,
        maxLevels: 3
      })
    ];
  }

  // ============================================================================
  // CENTRAL SHARED MARTINGALE LIBRARY (CROSS-SCREEN SYNCHRONIZED)
  // ============================================================================
  class UniversalMartingaleLibrary {
    constructor() {
      this._listeners = new Set();
      this._customMethods = [];
      this._loaded = false;
      this.reload();
    }

    reload() {
      this._customMethods = [];
      try {
        if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem(LIB_STORAGE_KEY);
          if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) {
              this._customMethods = arr.map(normalizeMethodConfig).filter(m => !m.builtin);
            }
          }
        }
      } catch (_) {}

      // Import legacy window.state.kaizenGales if not yet in central library
      try {
        const legacy = (typeof globalThis !== 'undefined' && Array.isArray(globalThis.state?.kaizenGales))
          ? globalThis.state.kaizenGales
          : [];
        legacy.forEach(item => {
          if (!item || !item.id) return;
          if (!this._customMethods.some(m => m.id === item.id)) {
            this._customMethods.push(normalizeMethodConfig({
              ...item,
              ...(item.rule || {}),
              id: item.id,
              name: item.name || item.gale_name || 'Gale Kaizén IA',
              aiGenerated: true,
              source: item.source || 'ai'
            }));
          }
        });
      } catch (_) {}

      this._loaded = true;
      this._syncLegacyState();
    }

    _persist() {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(LIB_STORAGE_KEY, JSON.stringify(this._customMethods));
        }
      } catch (_) {}
      this._syncLegacyState();
      this._emitChange();
    }

    _syncLegacyState() {
      try {
        if (typeof globalThis !== 'undefined' && globalThis.state && typeof globalThis.state === 'object') {
          globalThis.state.martingaleLibrary = this.getAll();
          // Keep legacy kaizenGales synchronized cleanly without duplicates
          const aiAndCustom = this._customMethods.map(m => ({
            id: m.id,
            name: m.name,
            description: m.description,
            explanation: m.explanation,
            riskNotes: m.riskNotes,
            rule: safeClone(m, {}),
            universalConfig: safeClone(m, {}),
            aiGenerated: m.aiGenerated,
            source: m.source,
            createdAt: m.createdAt || new Date().toISOString()
          }));
          globalThis.state.kaizenGales = aiAndCustom;
        }
      } catch (_) {}
    }

    subscribe(fn) {
      if (typeof fn === 'function') this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emitChange() {
      const snapshot = this.getAll();
      this._listeners.forEach(fn => {
        try { fn(snapshot); } catch (_) {}
      });
      try {
        if (typeof globalThis !== 'undefined' && typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
          globalThis.dispatchEvent(new globalThis.CustomEvent('universalMartingaleLibraryChanged', { detail: snapshot }));
        }
      } catch (_) {}
    }

    getBuiltins() {
      return getBuiltinMethods();
    }

    getAll() {
      if (!this._loaded) this.reload();
      return [...getBuiltinMethods(), ...this._customMethods.map(m => safeClone(m, m))];
    }

    getById(id) {
      if (!id) return null;
      return this.getAll().find(m => m.id === id) || null;
    }

    saveMethod(rawMethod) {
      if (!this._loaded) this.reload();
      const norm = normalizeMethodConfig(rawMethod);
      if (norm.builtin) {
        // Never overwrite immutable builtin ID; create custom copy if cloned
        norm.builtin = false;
        norm.source = 'custom';
        norm.id = 'mg-custom-' + Date.now();
      }
      if (!norm.id || String(norm.id).startsWith('builtin-')) {
        norm.id = 'mg-custom-' + Date.now();
      }
      norm.createdAt = rawMethod?.createdAt || new Date().toISOString();
      norm.updatedAt = new Date().toISOString();

      const idx = this._customMethods.findIndex(m => m.id === norm.id);
      if (idx >= 0) this._customMethods[idx] = norm;
      else this._customMethods.unshift(norm);

      this._persist();
      return safeClone(norm, norm);
    }

    removeMethod(id) {
      if (!this._loaded) this.reload();
      const target = this._customMethods.find(m => m.id === id);
      if (!target) return false;
      this._customMethods = this._customMethods.filter(m => m.id !== id);
      this._persist();
      return true;
    }
  }

  const library = new UniversalMartingaleLibrary();

  // ============================================================================
  // STRATEGY COMPATIBILITY CHECKER & MODE PRECEDENCE RESOLVER
  // ============================================================================
  function extractStrategyMartingaleConfig(strategy) {
    if (!strategy || typeof strategy !== 'object') return null;
    // Regra global: nenhuma estratégia controla Martingale internamente; tudo é governado pelos parâmetros da Dashboard/Motor Universal.
    return normalizeMethodConfig({
      id: `strat-${strategy.id || 'none'}`,
      name: 'Controlado pela Dashboard (Stake Base)',
      description: 'Nenhuma estratégia usa Martingale interno; toda progressão é definida pela Dashboard.',
      type: 'none',
      internalScriptControlled: false,
      source: 'dashboard'
    });
  }

  /**
   * Resolve explicit precedence:
   * - 'none' -> No martingale regardless of strategy
   * - 'library' -> Selected method from Universal Library
   * - 'ai' -> AI-selected or AI-generated rule
   * - 'dashboard' (any legacy 'strategy' falls back cleanly to dashboard/none)
   */
  function resolveModeSelection(opts = {}) {
    const rawMode = String(opts.mode || 'none').toLowerCase();
    const dashCfg = (opts.dashboardConfig && typeof opts.dashboardConfig === 'object') ? opts.dashboardConfig : null;
    let mode = rawMode === 'strategy' ? 'none' : rawMode;
    if (mode === 'dashboard') {
      const dashSubMode = String(dashCfg?.mode || '').toLowerCase();
      if (dashSubMode === 'library' && (opts.libraryId || dashCfg?.libraryId)) {
        mode = 'library';
      } else if (dashSubMode === 'ai' && (opts.aiConfig || opts.aiMethodId || dashCfg?.aiMethodId)) {
        mode = 'ai';
      } else if (dashCfg && dashCfg.type && dashCfg.type !== 'none' && dashCfg.type !== 'strategy') {
        return {
          mode: 'dashboard',
          precedenceSource: 'dashboard_user',
          config: normalizeMethodConfig({
            ...dashCfg,
            id: dashCfg.id || `dash-${dashCfg.type}`,
            name: dashCfg.name || `Dashboard · ${dashCfg.type}`,
            internalScriptControlled: false,
            source: 'dashboard'
          })
        };
      } else {
        mode = 'none';
      }
    }
    const strategy = opts.strategy || null;
    const libraryId = opts.libraryId || opts.methodId || dashCfg?.libraryId || null;
    const aiConfig = opts.aiConfig || (opts.aiMethodId ? library.getById(opts.aiMethodId) : null);

    if (mode === 'none') {
      return {
        mode: 'none',
        precedenceSource: 'dashboard_user',
        config: normalizeMethodConfig({
          id: 'mode-none',
          name: 'Sem Martingale',
          description: 'Stake fixa em todas as operações. Controlado exclusivamente pela Dashboard.',
          type: 'none',
          internalScriptControlled: false,
          source: 'user'
        })
      };
    }

    if (mode === 'library') {
      const libMethod = library.getById(libraryId) || library.getBuiltins()[0];
      return {
        mode: 'library',
        precedenceSource: 'universal_library',
        config: normalizeMethodConfig({ ...libMethod, internalScriptControlled: false, source: libMethod.builtin ? 'builtin' : 'library' })
      };
    }

    if (mode === 'ai') {
      if (aiConfig && typeof aiConfig === 'object') {
        return {
          mode: 'ai',
          precedenceSource: 'ai_config',
          config: normalizeMethodConfig({ ...aiConfig, aiGenerated: true, internalScriptControlled: false, source: 'ai' })
        };
      }
      const cType = String(strategy?.contract?.type || 'DIGITOVER').toUpperCase();
      const chosenId = (cType === 'DIGITDIFF')
        ? 'builtin-target-recovery'
        : 'builtin-parceled-2';
      const fallback = library.getById(chosenId) || library.getBuiltins()[0];
      return {
        mode: 'ai',
        precedenceSource: 'ai_adaptive_default',
        config: normalizeMethodConfig({ ...fallback, internalScriptControlled: false, source: 'ai', name: `IA · ${fallback.name}` })
      };
    }

    return {
      mode: 'none',
      precedenceSource: 'dashboard_default',
      config: normalizeMethodConfig({
        id: 'mode-none',
        name: 'Controlado pela Dashboard',
        description: 'Gestão controlada exclusivamente pela Dashboard.',
        type: 'none',
        internalScriptControlled: false,
        source: 'dashboard'
      })
    };
  }

  // ============================================================================
  // PERSISTENT ISOLATED RUNTIME INSTANCE
  // ============================================================================
  class UniversalMartingaleInstance {
    constructor(options = {}) {
      this.instanceKey = String(options.instanceKey || `${options.screen || 'default'}::${options.instanceId || 'main'}::${options.market || 'GLOBAL'}`);
      this.screen = String(options.screen || 'default');
      this.instanceId = String(options.instanceId || 'main');
      this.market = String(options.market || 'GLOBAL');
      this.baseStake = Math.max(0.01, round2(Number(options.baseStake ?? 0.35) || 0.35));
      this.globalMaxStake = Number(options.maxStake ?? 0) > 0 ? round2(Number(options.maxStake)) : 0;
      this.globalStopLoss = Number(options.stopLoss ?? 0) > 0 ? round2(Number(options.stopLoss)) : 0;
      this.globalMaxExposure = Number(options.maxExposure ?? 0) > 0 ? round2(Number(options.maxExposure)) : 0;
      this.globalMaxAccumulatedLoss = Number(options.maxAccumulatedLoss ?? 0) > 0 ? round2(Number(options.maxAccumulatedLoss)) : 0;
      this.globalMinBalance = Number(options.minBalance ?? 0) > 0 ? round2(Number(options.minBalance)) : 0;
      this.globalMaxSimultaneousExposure = Number(options.maxSimultaneousExposure ?? 0) > 0 ? Math.round(Number(options.maxSimultaneousExposure)) : 0;
      this.mode = String(options.mode || 'library');
      this.config = normalizeMethodConfig(options.config || library.getBuiltins()[0]);
      this.lastPayoutRatio = (Number.isFinite(Number(options.payoutRatio)) && Number(options.payoutRatio) > 1.001)
        ? Number(options.payoutRatio)
        : 1.95;

      this._autoPersist = options.autoPersist !== false;
      this._parceledMgr = null;
      this._processedSet = new Set();
      this.processedTradeIds = [];
      this.tradeTelemetryHistory = [];
      this.lastTelemetry = null;
      this.reset({ persist: false });

      if (options.state && typeof options.state === 'object') {
        this.restoreState(options.state);
      } else if (this._autoPersist) {
        this._tryLoadPersisted();
      }
    }

    _effectiveMaxStake(overrideMaxStake) {
      const caps = [
        overrideMaxStake !== undefined ? Number(overrideMaxStake) : 0,
        this.globalMaxStake,
        this.config.maxStake,
        this.config.maxStakeMultiplier > 0 ? round2(this.baseStake * this.config.maxStakeMultiplier) : 0
      ].filter(n => Number.isFinite(n) && n > 0);
      return caps.length ? Math.min(...caps) : 0;
    }

    _clampStake(rawStake, overrideMaxStake) {
      let s = Number(rawStake);
      if (!Number.isFinite(s) || s <= 0) s = this.baseStake;
      s = Math.min(MAX_SAFE_STAKE, Math.max(this.baseStake, round2(s)));
      const cap = this._effectiveMaxStake(overrideMaxStake);
      if (cap > 0) {
        s = Math.min(s, Math.max(this.baseStake, cap));
      }
      return round2(s);
    }

    _syncParceledInstance() {
      const ParceledClass = getParceledClass();
      if (this.config.type === 'parceled' && this.config.stages >= 2 && this.config.stages <= 4 && ParceledClass) {
        if (!this._parceledMgr) {
          this._parceledMgr = new ParceledClass({
            baseStake: this.baseStake,
            stages: this.config.stages,
            maxStake: this._effectiveMaxStake(),
            payoutRatio: this.lastPayoutRatio
          });
        } else {
          this._parceledMgr.configure({
            baseStake: this.baseStake,
            stages: this.config.stages,
            maxStake: this._effectiveMaxStake(),
            payoutRatio: this.lastPayoutRatio
          });
        }
      } else {
        this._parceledMgr = null;
      }
    }

    configure(options = {}) {
      if (options.baseStake !== undefined && Number(options.baseStake) > 0) {
        this.baseStake = Math.max(0.01, round2(Number(options.baseStake)));
      }
      if (options.maxStake !== undefined) {
        this.globalMaxStake = Number(options.maxStake) > 0 ? round2(Number(options.maxStake)) : 0;
      }
      if (options.stopLoss !== undefined) {
        this.globalStopLoss = Number(options.stopLoss) > 0 ? round2(Number(options.stopLoss)) : 0;
      }
      if (options.maxExposure !== undefined) {
        this.globalMaxExposure = Number(options.maxExposure) > 0 ? round2(Number(options.maxExposure)) : 0;
      }
      if (options.maxAccumulatedLoss !== undefined) {
        this.globalMaxAccumulatedLoss = Number(options.maxAccumulatedLoss) > 0 ? round2(Number(options.maxAccumulatedLoss)) : 0;
      }
      if (options.minBalance !== undefined) {
        this.globalMinBalance = Number(options.minBalance) > 0 ? round2(Number(options.minBalance)) : 0;
      }
      if (options.maxSimultaneousExposure !== undefined) {
        this.globalMaxSimultaneousExposure = Number(options.maxSimultaneousExposure) > 0 ? Math.round(Number(options.maxSimultaneousExposure)) : 0;
      }
      if (options.mode !== undefined) {
        this.mode = String(options.mode);
      }
      if (options.config && typeof options.config === 'object') {
        const prevType = this.config.type;
        const prevId = this.config.id;
        this.config = normalizeMethodConfig(options.config);
        this._initCustomVars();
        if (prevId !== this.config.id || prevType !== this.config.type) {
          this._syncParceledInstance();
        }
      }
      if (options.payoutRatio !== undefined && Number(options.payoutRatio) > 1.001) {
        this.lastPayoutRatio = Number(options.payoutRatio);
      }
      this._syncParceledInstance();
      if (this.config.type === 'none') {
        this.recoveryActive = false;
        this.recoveryDebt = 0;
        this.currentLevel = 0;
        this.currentStake = this._clampStake(this.baseStake);
      } else if (this._parceledMgr) {
        this.currentStake = this._parceledMgr.getStake({
          payoutRatio: this.lastPayoutRatio,
          maxStake: this._effectiveMaxStake()
        });
      } else if (!this.recoveryActive && (this.config.type !== 'anti' || this.winStreak === 0)) {
        this.currentStake = this._clampStake(this.baseStake);
      }
      return this;
    }

    _initCustomVars() {
      const nextVars = {};
      if (this.config.customVars && typeof this.config.customVars === 'object') {
        Object.entries(this.config.customVars).forEach(([k, v]) => {
          if (Number.isFinite(Number(v))) nextVars[k] = Number(v);
        });
      }
      this.customVars = nextVars;
    }

    reset(opts = {}) {
      this.recoveryActive = false;
      this.recoveryDebt = 0;
      this.recoveryWins = 0;
      this.recoveryStep = 0;
      this.currentLevel = 0;
      this.ops = 0;
      this.wins = 0;
      this.losses = 0;
      this.winStreak = 0;
      this.lossStreak = 0;
      this.accumulatedLoss = 0;
      this.accumulatedProfit = 0;
      this.netProfit = 0;
      this.lastProfit = 0;
      this.lastLossAmount = 0;
      this.lastStake = this.baseStake;
      this.recentOutcomes = [];
      this.tradeTelemetryHistory = [];
      this.lastTelemetry = null;
      this.stoppedByGuard = false;
      this.guardReason = '';
      this._initCustomVars();
      this._syncParceledInstance();
      if (this._parceledMgr) {
        this._parceledMgr.reset();
        this.currentStake = this._parceledMgr.getStake({ maxStake: this._effectiveMaxStake() });
      } else {
        this.currentStake = this._clampStake(this.baseStake);
      }
      this._processedSet = new Set();
      this.processedTradeIds = [];
      if (opts?.persist !== false) this._persistInstance();
      return this.getSnapshot();
    }

    _buildScope(extra = {}) {
      const recentLen = this.recentOutcomes.length;
      const recentWins = this.recentOutcomes.filter(Boolean).length;
      return {
        baseStake: this.baseStake,
        currentStake: this.currentStake,
        lastStake: this.lastStake,
        recoveryDebt: this.recoveryDebt,
        accumulatedLoss: this.accumulatedLoss,
        accumulatedProfit: this.accumulatedProfit,
        netProfit: this.netProfit,
        lastProfit: this.lastProfit,
        lastLossAmount: this.lastLossAmount,
        payoutRatio: this.lastPayoutRatio,
        netPayoutRatio: Math.max(0.05, this.lastPayoutRatio - 1),
        wins: this.wins,
        losses: this.losses,
        ops: this.ops,
        winStreak: this.winStreak,
        lossStreak: this.lossStreak,
        recoveryActive: this.recoveryActive ? 1 : 0,
        recoveryWins: this.recoveryWins,
        recoveryStep: this.recoveryStep,
        stages: this.config.stages,
        level: this.currentLevel,
        step: this.currentLevel,
        maxStake: this._effectiveMaxStake(),
        targetProfit: this.config.targetProfitFixed > 0
          ? this.config.targetProfitFixed
          : round2(this.baseStake * (this.config.targetProfitPct / 100)),
        recentWinRate: recentLen > 0 ? round2((recentWins / recentLen) * 100) : 0,
        prevWin: this.recentOutcomes.length ? (this.recentOutcomes[this.recentOutcomes.length - 1] ? 1 : 0) : 0,
        ...this.customVars,
        ...extra
      };
    }

    _resolvePayoutRatio(res = {}, opts = {}) {
      const stake = Number(res.stake);
      const payout = Number(res.payout);
      const profit = Number(res.profit ?? res.pl);
      const isWin = Boolean(res.win !== undefined ? res.win : (Number.isFinite(profit) && profit > 0));

      if (isWin && Number.isFinite(stake) && stake > 0) {
        if (Number.isFinite(payout) && payout > stake) {
          const r = payout / stake;
          if (r > 1.001) return r;
        }
        if (Number.isFinite(profit) && profit > 0) {
          const r = (stake + profit) / stake;
          if (r > 1.001) return r;
        }
      }
      const explicit = Number(res.payoutRatio ?? opts.payoutRatio);
      if (Number.isFinite(explicit) && explicit > 1.001) return explicit;
      return (Number.isFinite(this.lastPayoutRatio) && this.lastPayoutRatio > 1.001) ? this.lastPayoutRatio : 1.95;
    }

    hasProcessed(tradeId) {
      if (tradeId === undefined || tradeId === null || tradeId === '') return false;
      return this._processedSet.has(String(tradeId));
    }

    _markProcessed(tradeId) {
      if (tradeId === undefined || tradeId === null || tradeId === '') return;
      const key = String(tradeId);
      if (this._processedSet.has(key)) return;
      this._processedSet.add(key);
      this.processedTradeIds.push(key);
      while (this.processedTradeIds.length > MAX_PROCESSED_IDS) {
        const oldest = this.processedTradeIds.shift();
        this._processedSet.delete(oldest);
      }
    }

    recalculateForQuote(opts = {}) {
      let ratio = Number(opts.payoutRatio);
      const qPayout = Number(opts.payout ?? opts.expectedPayout);
      const qStake = Number(opts.stake || this.currentStake || this.baseStake);
      if ((!Number.isFinite(ratio) || ratio <= 1.001) && Number.isFinite(qPayout) && Number.isFinite(qStake) && qStake > 0 && qPayout > qStake) {
        ratio = qPayout / qStake;
      }
      const prevRatio = this.lastPayoutRatio;
      if (Number.isFinite(ratio) && ratio > 1.001) {
        this.lastPayoutRatio = round4(ratio);
      }
      const effectiveRatio = this.lastPayoutRatio;
      const netRatio = Math.max(0.05, effectiveRatio - 1);
      const stake = this.getStake({ payoutRatio: effectiveRatio, maxStake: opts.maxStake });
      if (this.config.type === 'custom_formula' || this.config.type === 'hybrid_rules') {
        const expr = this.config.formula;
        if (expr && this.recoveryActive) {
          try {
            const evaluated = evaluateSafeExpression(expr, this._buildScope({ payoutRatio: effectiveRatio, netPayoutRatio: netRatio }));
            const stakeChanged = Math.abs(this.currentStake - Number(opts.stake ?? this.currentStake)) >= 0.01;
            const ratioChanged = Math.abs(effectiveRatio - prevRatio) > 0.002;
            return {
              stake: this.currentStake,
              payoutRatio: effectiveRatio,
              netPayoutRatio: round4(netRatio),
              recalculated: ratioChanged,
              changed: ratioChanged || stakeChanged
            };
          } catch (_) {}
        }
      }
      const prevStakeOpt = Number(opts.stake ?? this.currentStake);
      const ratioChanged = Math.abs(effectiveRatio - prevRatio) > 0.002;
      const stakeChanged = Math.abs(stake - prevStakeOpt) >= 0.01;
      this.currentStake = stake;
      return {
        stake,
        payoutRatio: effectiveRatio,
        netPayoutRatio: round4(netRatio),
        recalculated: ratioChanged,
        changed: ratioChanged || stakeChanged
      };
    }

    /**
     * Validate before executing next order: checks balance, minBalance,
     * maxExposure, maxSimultaneousExposure, maxRecoveryBudget, maxAccumulatedLoss,
     * maxLevels, stopLoss, payout validity, overflow.
     */
    validateNextTrade(opts = {}) {
      const recalc = this.recalculateForQuote(opts);
      const payoutRatio = recalc.payoutRatio;
      const nextStake = recalc.stake;
      const balance = opts.balance !== undefined && opts.balance !== null ? Number(opts.balance) : null;
      const openExposure = Math.max(0, Number(opts.openExposure || 0));
      const openCount = Math.max(0, Math.round(Number(opts.openCount || 0)));

      if (this.stoppedByGuard) {
        return { allowed: false, code: 'GUARD_STOPPED', reason: this.guardReason || 'Bloqueado por proteção de recuperação.', stake: nextStake };
      }
      if (this.config.type === 'custom_steps') {
        if (this.config.customAuthError) {
          return { allowed: false, code: 'CUSTOM_MG_UNAUTHORIZED', reason: this.config.customAuthError, stake: this.baseStake };
        }
        if (!Array.isArray(this.config.customSteps) || !this.config.customSteps.length) {
          return { allowed: false, code: 'CUSTOM_MG_UNAUTHORIZED', reason: 'Martingale personalizado não autorizado ou sem degraus G1–G15 válidos.', stake: this.baseStake };
        }
      }
      if (!Number.isFinite(nextStake) || nextStake < 0.01 || nextStake > MAX_SAFE_STAKE) {
        return { allowed: false, code: 'INVALID_STAKE', reason: 'Stake calculada inválida ou fora dos limites numéricos.', stake: this.baseStake };
      }
      if (['parceled', 'target_recovery', 'accumulated_recovery'].includes(this.config.type)) {
        if (!Number.isFinite(payoutRatio) || payoutRatio <= 1.001) {
          return { allowed: false, code: 'INVALID_PAYOUT', reason: 'Payout inválido para cálculo de recuperação.', stake: this.baseStake };
        }
      }
      if (this.config.maxLevels > 0 && this.config.onMaxLevel === 'stop' && this.recoveryActive && this.currentLevel >= this.config.maxLevels) {
        return { allowed: false, code: 'MAX_LEVELS', reason: `Limite máximo de níveis de recuperação (${this.config.maxLevels}) atingido.`, stake: nextStake };
      }
      if (this.globalStopLoss > 0 && this.netProfit <= -Math.abs(this.globalStopLoss)) {
        return { allowed: false, code: 'STOP_LOSS', reason: `Stop Loss atingido (-$${Math.abs(this.netProfit).toFixed(2)}).`, stake: nextStake };
      }
      const maxAccLoss = this.globalMaxAccumulatedLoss > 0 && this.config.maxAccumulatedLoss > 0
        ? Math.min(this.globalMaxAccumulatedLoss, this.config.maxAccumulatedLoss)
        : (this.globalMaxAccumulatedLoss || this.config.maxAccumulatedLoss || 0);
      if (maxAccLoss > 0 && this.accumulatedLoss >= maxAccLoss) {
        return { allowed: false, code: 'MAX_ACC_LOSS', reason: `Perda acumulada atingiu o limite ($${this.accumulatedLoss.toFixed(2)} >= $${maxAccLoss.toFixed(2)}).`, stake: nextStake };
      }
      const maxBudget = this.config.maxRecoveryBudget;
      if (maxBudget > 0 && this.recoveryDebt > maxBudget) {
        return { allowed: false, code: 'MAX_RECOVERY_BUDGET', reason: `Orçamento máximo de recuperação excedido ($${this.recoveryDebt.toFixed(2)} > $${maxBudget.toFixed(2)}).`, stake: nextStake };
      }
      const maxSim = this.globalMaxSimultaneousExposure > 0 && this.config.maxSimultaneousExposure > 0
        ? Math.min(this.globalMaxSimultaneousExposure, this.config.maxSimultaneousExposure)
        : (this.globalMaxSimultaneousExposure || this.config.maxSimultaneousExposure || 0);
      if (maxSim > 0 && openCount >= maxSim) {
        return { allowed: false, code: 'MAX_SIMULTANEOUS', reason: `Máximo de exposições simultâneas (${maxSim}) em aberto.`, stake: nextStake };
      }
      const maxExp = this.globalMaxExposure > 0 && this.config.maxExposure > 0
        ? Math.min(this.globalMaxExposure, this.config.maxExposure)
        : (this.globalMaxExposure || this.config.maxExposure || 0);
      if (maxExp > 0 && (openExposure + nextStake) > maxExp) {
        return { allowed: false, code: 'MAX_EXPOSURE', reason: `Exposição máxima excedida ($${(openExposure + nextStake).toFixed(2)} > $${maxExp.toFixed(2)}).`, stake: nextStake };
      }
      if (balance !== null && Number.isFinite(balance)) {
        if (nextStake > balance) {
          return { allowed: false, code: 'INSUFFICIENT_BALANCE', reason: `Saldo insuficiente ($${balance.toFixed(2)}) para stake $${nextStake.toFixed(2)}.`, stake: nextStake };
        }
        const minBal = this.globalMinBalance > 0 && this.config.minBalance > 0
          ? Math.max(this.globalMinBalance, this.config.minBalance)
          : (this.globalMinBalance || this.config.minBalance || 0);
        if (minBal > 0 && (balance - nextStake) < minBal) {
          return { allowed: false, code: 'MIN_BALANCE', reason: `Reserva mínima de segurança ($${minBal.toFixed(2)}) seria violada com stake $${nextStake.toFixed(2)}.`, stake: nextStake };
        }
      }
      return { allowed: true, code: 'OK', reason: '', stake: nextStake, payoutRatio };
    }

    getStake(opts = {}) {
      if (this.config.type === 'none') {
        return this._clampStake(this.baseStake, opts.maxStake);
      }
      const explicitRatio = Number(opts.payoutRatio);
      const ratio = (Number.isFinite(explicitRatio) && explicitRatio > 1.001) ? explicitRatio : this.lastPayoutRatio;
      const cap = opts.maxStake;

      if (this._parceledMgr) {
        return this._parceledMgr.getStake({ payoutRatio: ratio, maxStake: this._effectiveMaxStake(cap) });
      }
      if (!this.recoveryActive || this.currentLevel === 0) {
        return this._clampStake(this.baseStake, cap);
      }
      if (this.config.type === 'parceled' && this.recoveryActive && this.recoveryDebt > DEBT_EPSILON) {
        const netRatio = Math.max(0.05, ratio - 1);
        const rem = Math.max(1, this.config.stages - this.recoveryWins);
        const needed = (this.recoveryDebt / rem) / netRatio;
        return this._clampStake(Math.max(this.baseStake, needed), cap);
      }
      if ((this.config.type === 'target_recovery' || this.config.type === 'accumulated_recovery') && this.recoveryActive && this.recoveryDebt > DEBT_EPSILON) {
        const netRatio = Math.max(0.05, ratio - 1);
        const targetExtra = this.config.type === 'accumulated_recovery'
          ? (this.config.targetProfitFixed > 0 ? this.config.targetProfitFixed : round2(this.baseStake * (this.config.targetProfitPct / 100)))
          : 0;
        const targetDebt = (this.recoveryDebt * (this.config.recoveryPct / 100)) + targetExtra;
        const needed = targetDebt / netRatio;
        return this._clampStake(Math.max(this.baseStake, needed), cap);
      }
      if (this.config.type === 'custom_steps' && this.recoveryActive && this.currentLevel > 0) {
        const steps = Array.isArray(this.config.customSteps) ? this.config.customSteps : [];
        if (!steps.length) return this._clampStake(this.baseStake, cap);
        const idx = Math.min(steps.length - 1, Math.max(0, this.currentLevel - 1));
        return this._clampStake(steps[idx], cap);
      }
      return this._clampStake(this.currentStake, cap);
    }

    _computeGeneralizedParceledAfterTrade(win, stake, netProfit, lossAmount, netRatio) {
      if (win) {
        if (this.recoveryActive) {
          this.recoveryDebt = Math.max(0, round2(this.recoveryDebt - Math.max(0, netProfit)));
          this.recoveryWins += 1;
          if (this.recoveryWins >= this.config.stages) {
            if (this.recoveryDebt <= DEBT_EPSILON) {
              this.recoveryActive = false;
              this.recoveryDebt = 0;
              this.recoveryWins = 0;
              this.recoveryStep = 0;
              this.currentLevel = 0;
              this.currentStake = this._clampStake(this.baseStake);
            } else {
              this.recoveryActive = true;
              this.recoveryWins = 0;
              this.recoveryStep = 1;
              this.currentLevel = 1;
              const needed = (this.recoveryDebt / this.config.stages) / netRatio;
              this.currentStake = this._clampStake(Math.max(this.baseStake, needed));
            }
          } else {
            this.recoveryActive = true;
            this.recoveryStep = this.recoveryWins + 1;
            this.currentLevel = this.recoveryStep;
            if (this.recoveryDebt > DEBT_EPSILON) {
              const rem = Math.max(1, this.config.stages - this.recoveryWins);
              const needed = (this.recoveryDebt / rem) / netRatio;
              this.currentStake = this._clampStake(Math.max(this.baseStake, needed));
            } else {
              this.currentStake = this._clampStake(Math.max(this.baseStake, this.currentStake, stake));
            }
          }
        } else {
          this.recoveryActive = false;
          this.recoveryDebt = 0;
          this.recoveryWins = 0;
          this.recoveryStep = 0;
          this.currentLevel = 0;
          this.currentStake = this._clampStake(this.baseStake);
        }
      } else {
        this.recoveryDebt = round2(this.recoveryDebt + Math.max(0, lossAmount));
        if (!this.recoveryActive) {
          this.recoveryActive = true;
          this.recoveryWins = 0;
          this.recoveryStep = 1;
        } else {
          this.recoveryActive = true;
          this.recoveryStep = Math.min(this.config.stages, this.recoveryWins + 1);
        }
        this.currentLevel = this.recoveryStep;
        const rem = Math.max(1, this.config.stages - this.recoveryWins);
        const needed = (this.recoveryDebt / rem) / netRatio;
        this.currentStake = this._clampStake(Math.max(this.baseStake, needed));
      }
    }

    recordTrade(res = {}, opts = {}) {
      const tradeId = res.tradeId ?? res.contractId ?? null;
      if (this.hasProcessed(tradeId)) {
        return this.getSnapshot({ duplicate: true });
      }
      if (tradeId !== null && tradeId !== undefined && tradeId !== '') {
        this._markProcessed(tradeId);
      }

      const rawStake = Number(res.stake);
      const stake = (Number.isFinite(rawStake) && rawStake > 0) ? round2(rawStake) : this.currentStake;
      const rawProfit = res.profit !== undefined ? Number(res.profit) : (res.pl !== undefined ? Number(res.pl) : NaN);
      const rawPayout = res.payout !== undefined ? Number(res.payout) : NaN;
      const win = Boolean(res.win !== undefined ? res.win : (Number.isFinite(rawProfit) && rawProfit > 0));

      const ratio = this._resolvePayoutRatio({ ...res, stake, win, profit: rawProfit, payout: rawPayout }, opts);
      this.lastPayoutRatio = ratio;
      const netRatio = Math.max(0.05, ratio - 1);

      let confirmedProfit;
      if (win) {
        if (Number.isFinite(rawProfit) && rawProfit > 0) {
          confirmedProfit = round2(rawProfit);
        } else if (Number.isFinite(rawPayout) && rawPayout > stake) {
          // Total payout minus confirmed stake = net profit (never confuse total payout with net profit)
          confirmedProfit = round2(rawPayout - stake);
        } else {
          confirmedProfit = round2(stake * netRatio);
        }
      } else {
        const lossAmt = Number.isFinite(res.loss)
          ? Math.abs(Number(res.loss))
          : ((Number.isFinite(rawProfit) && rawProfit < 0) ? Math.abs(rawProfit) : stake);
        confirmedProfit = -round2(lossAmt);
      }

      const expectedPayout = Number.isFinite(Number(res.expectedPayout)) && Number(res.expectedPayout) > 0
        ? round2(Number(res.expectedPayout))
        : round2(stake * ratio);
      const expectedNetProfit = round2(Math.max(0, expectedPayout - stake));
      const confirmedPayout = Number.isFinite(rawPayout) && rawPayout >= 0
        ? round2(rawPayout)
        : (win ? round2(stake + confirmedProfit) : 0);
      const payoutPct = stake > 0 ? round2((confirmedPayout > 0 ? (confirmedPayout / stake) : ratio) * 100) : round2(ratio * 100);
      const realizedLoss = confirmedProfit < 0 ? round2(Math.abs(confirmedProfit)) : 0;

      this.ops += 1;
      this.lastStake = stake;
      this.lastProfit = confirmedProfit;
      this.netProfit = round2(this.netProfit + confirmedProfit);
      this.recentOutcomes.push(win);
      if (this.recentOutcomes.length > RECENT_HISTORY_LIMIT) this.recentOutcomes.shift();

      if (win) {
        this.wins += 1;
        this.winStreak += 1;
        this.lossStreak = 0;
        this.accumulatedProfit = round2(this.accumulatedProfit + confirmedProfit);
      } else {
        this.losses += 1;
        this.lossStreak += 1;
        this.winStreak = 0;
        this.lastLossAmount = Math.abs(confirmedProfit);
        this.accumulatedLoss = round2(this.accumulatedLoss + Math.abs(confirmedProfit));
      }

      // Check recovery budget guard
      if (this.config.maxRecoveryBudget > 0 && (this.recoveryDebt + (win ? 0 : Math.abs(confirmedProfit))) > this.config.maxRecoveryBudget) {
        this.stoppedByGuard = true;
        this.guardReason = `Orçamento máximo de recuperação atingido ($${this.config.maxRecoveryBudget.toFixed(2)}).`;
      }
      const maxAccLossCfg = this.globalMaxAccumulatedLoss > 0 && this.config.maxAccumulatedLoss > 0
        ? Math.min(this.globalMaxAccumulatedLoss, this.config.maxAccumulatedLoss)
        : (this.globalMaxAccumulatedLoss || this.config.maxAccumulatedLoss || 0);
      if (maxAccLossCfg > 0 && this.accumulatedLoss >= maxAccLossCfg) {
        this.stoppedByGuard = true;
        this.guardReason = `Perda acumulada atingiu o teto ($${this.accumulatedLoss.toFixed(2)} >= $${maxAccLossCfg.toFixed(2)}).`;
      }

      // Apply transitions first if defined (for custom/hybrid methods)
      let handledByTransition = false;
      if (Array.isArray(this.config.transitions) && this.config.transitions.length) {
        for (const tr of this.config.transitions) {
          if (tr.on === 'win' && !win) continue;
          if (tr.on === 'loss' && win) continue;
          let condMet = true;
          if (tr.condition && tr.condition !== '1') {
            try {
              condMet = Boolean(evaluateSafeExpression(tr.condition, this._buildScope()));
            } catch (_) {
              condMet = false;
            }
          }
          if (!condMet) continue;
          if (tr.action === 'set_var' && tr.varName && tr.expr) {
            try {
              this.customVars[tr.varName] = round4(evaluateSafeExpression(tr.expr, this._buildScope()));
            } catch (_) {}
          } else if (tr.action === 'reset') {
            this.recoveryActive = false;
            this.recoveryDebt = 0;
            this.recoveryWins = 0;
            this.recoveryStep = 0;
            this.currentLevel = 0;
            this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
            handledByTransition = true;
          } else if (tr.action === 'stop') {
            this.stoppedByGuard = true;
            this.guardReason = 'Regra condicional encerrou progressão.';
            handledByTransition = true;
          } else if (tr.action === 'formula' && tr.expr) {
            try {
              const nextVal = evaluateSafeExpression(tr.expr, this._buildScope());
              this.currentStake = this._clampStake(nextVal, opts.maxStake);
              this.recoveryActive = this.recoveryDebt > DEBT_EPSILON || !win;
              handledByTransition = true;
            } catch (_) {}
          }
        }
      }

      if (!handledByTransition) {
        if (this.config.type === 'none') {
          this.recoveryActive = false;
          this.recoveryDebt = 0;
          this.recoveryWins = 0;
          this.recoveryStep = 0;
          this.currentLevel = 0;
          this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
        } else if (this._parceledMgr) {
          const snap = this._parceledMgr.recordTrade({
            tradeId,
            win,
            stake,
            profit: confirmedProfit,
            payout: Number.isFinite(rawPayout) ? rawPayout : (win ? stake + confirmedProfit : 0),
            payoutRatio: ratio
          }, { maxStake: this._effectiveMaxStake(opts.maxStake), payoutRatio: ratio });
          this.recoveryActive = snap.recoveryActive;
          this.recoveryDebt = snap.recoveryDebt;
          this.recoveryWins = snap.recoveryWins;
          this.recoveryStep = snap.recoveryStep;
          this.currentLevel = snap.recoveryStep;
          this.currentStake = snap.currentStake;
        } else if (this.config.type === 'parceled') {
          this._computeGeneralizedParceledAfterTrade(win, stake, confirmedProfit, Math.abs(confirmedProfit), netRatio);
        } else if (this.config.type === 'anti') {
          if (win) {
            this.currentLevel += 1;
            if (this.config.maxLevels > 0 && this.currentLevel > this.config.maxLevels) {
              this.currentLevel = 0;
              this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
            } else {
              this.currentStake = this._clampStake(stake * Math.max(1.01, this.config.factor), opts.maxStake);
            }
          } else {
            this.currentLevel = 0;
            this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
          }
          this.recoveryActive = false;
          this.recoveryDebt = 0;
        } else if (this.config.type === 'target_recovery' || this.config.type === 'accumulated_recovery') {
          if (win) {
            this.recoveryDebt = Math.max(0, round2(this.recoveryDebt - Math.max(0, confirmedProfit)));
            if (this.recoveryDebt <= DEBT_EPSILON || this.config.resetOnWin) {
              if (this.recoveryDebt <= DEBT_EPSILON) {
                this.recoveryActive = false;
                this.recoveryDebt = 0;
                this.currentLevel = 0;
                this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
              } else {
                const targetExtra = this.config.type === 'accumulated_recovery'
                  ? (this.config.targetProfitFixed > 0 ? this.config.targetProfitFixed : round2(this.baseStake * (this.config.targetProfitPct / 100)))
                  : 0;
                const needed = ((this.recoveryDebt * (this.config.recoveryPct / 100)) + targetExtra) / netRatio;
                this.currentStake = this._clampStake(Math.max(this.baseStake, needed), opts.maxStake);
              }
            } else {
              const targetExtra = this.config.type === 'accumulated_recovery'
                ? (this.config.targetProfitFixed > 0 ? this.config.targetProfitFixed : round2(this.baseStake * (this.config.targetProfitPct / 100)))
                : 0;
              const needed = ((this.recoveryDebt * (this.config.recoveryPct / 100)) + targetExtra) / netRatio;
              this.currentStake = this._clampStake(Math.max(this.baseStake, needed), opts.maxStake);
            }
          } else {
            this.recoveryDebt = round2(this.recoveryDebt + Math.abs(confirmedProfit));
            if (this.lossStreak >= this.config.delayStartLoss) {
              this.recoveryActive = true;
              this.currentLevel += 1;
              if (this.config.maxLevels > 0 && this.currentLevel > this.config.maxLevels) {
                if (this.config.onMaxLevel === 'reset') {
                  this.currentLevel = 0;
                  this.recoveryActive = false;
                  this.recoveryDebt = 0;
                  this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
                } else if (this.config.onMaxLevel === 'stop') {
                  this.stoppedByGuard = true;
                  this.guardReason = `Limite máximo de níveis (${this.config.maxLevels}) atingido.`;
                } else {
                  this.currentLevel = this.config.maxLevels;
                }
              }
              if (this.recoveryActive) {
                const targetExtra = this.config.type === 'accumulated_recovery'
                  ? (this.config.targetProfitFixed > 0 ? this.config.targetProfitFixed : round2(this.baseStake * (this.config.targetProfitPct / 100)))
                  : 0;
                const needed = ((this.recoveryDebt * (this.config.recoveryPct / 100)) + targetExtra) / netRatio;
                this.currentStake = this._clampStake(Math.max(this.baseStake, needed), opts.maxStake);
              }
            } else {
              this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
            }
          }
        } else if (this.config.type === 'custom_formula' || this.config.type === 'hybrid_rules') {
          if (win) {
            this.recoveryDebt = Math.max(0, round2(this.recoveryDebt - Math.max(0, confirmedProfit)));
          } else {
            this.recoveryDebt = round2(this.recoveryDebt + Math.abs(confirmedProfit));
            this.currentLevel += 1;
          }

          let shouldReset = false;
          if (this.config.resetCondition) {
            try {
              shouldReset = Boolean(evaluateSafeExpression(this.config.resetCondition, this._buildScope()));
            } catch (_) {
              shouldReset = false;
            }
          } else if (win && this.config.resetOnWin && this.recoveryDebt <= DEBT_EPSILON) {
            shouldReset = true;
          }

          if (shouldReset) {
            this.recoveryActive = false;
            this.recoveryDebt = 0;
            this.currentLevel = 0;
            this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
          } else {
            const expr = (win && this.config.onWinFormula)
              ? this.config.onWinFormula
              : ((!win && this.config.onLossFormula) ? this.config.onLossFormula : this.config.formula);
            if (expr) {
              try {
                const computed = evaluateSafeExpression(expr, this._buildScope());
                this.currentStake = this._clampStake(computed, opts.maxStake);
              } catch (_) {
                this.currentStake = this._clampStake(win ? this.baseStake : stake * this.config.factor, opts.maxStake);
              }
            } else if (!win && this.lossStreak >= this.config.delayStartLoss) {
              this.currentStake = this._clampStake(stake * Math.max(1.01, this.config.factor), opts.maxStake);
            } else if (win) {
              this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
            }
            this.recoveryActive = this.recoveryDebt > DEBT_EPSILON;
          }
        } else if (this.config.type === 'fibonacci') {
          if (win) {
            this.recoveryActive = false;
            this.recoveryDebt = 0;
            this.currentLevel = 0;
            this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
          } else {
            this.recoveryDebt = round2(this.recoveryDebt + Math.abs(confirmedProfit));
            if (this.lossStreak >= this.config.delayStartLoss) {
              this.currentLevel += 1;
              if (this.config.maxLevels > 0 && this.currentLevel > this.config.maxLevels) {
                if (this.config.onMaxLevel === 'reset') {
                  this.currentLevel = 0;
                  this.recoveryActive = false;
                  this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
                } else {
                  this.currentLevel = this.config.maxLevels;
                }
              }
              if (this.currentLevel > 0) {
                this.recoveryActive = true;
                let a = 1, b = 1;
                for (let k = 1; k < this.currentLevel; k++) {
                  const next = a + b;
                  a = b;
                  b = next;
                }
                this.currentStake = this._clampStake(this.baseStake * a, opts.maxStake);
              }
            }
          }
        } else if (this.config.type === 'sequence') {
          if (win) {
            this.recoveryActive = false;
            this.recoveryDebt = 0;
            this.currentLevel = 0;
            this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
          } else {
            this.recoveryDebt = round2(this.recoveryDebt + Math.abs(confirmedProfit));
            if (this.lossStreak >= this.config.delayStartLoss) {
              this.currentLevel += 1;
              if (this.config.maxLevels > 0 && this.currentLevel > this.config.maxLevels && this.config.onMaxLevel === 'reset') {
                this.currentLevel = 0;
                this.recoveryActive = false;
                this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
              } else {
                this.recoveryActive = true;
                const seq = this.config.sequence.length ? this.config.sequence : [1, 2, 4, 8];
                const idx = Math.min(seq.length - 1, Math.max(0, this.currentLevel - 1));
                const rawVal = Number(seq[idx] || 1);
                const computed = this.config.sequenceMode === 'stake' ? rawVal : (this.baseStake * rawVal);
                this.currentStake = this._clampStake(computed, opts.maxStake);
              }
            }
          }
        } else if (this.config.type === 'custom_steps') {
          if (win) {
            this.recoveryActive = false;
            this.recoveryDebt = 0;
            this.currentLevel = 0;
            this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
          } else {
            this.recoveryDebt = round2(this.recoveryDebt + Math.abs(confirmedProfit));
            if (this.lossStreak >= this.config.delayStartLoss) {
              const steps = Array.isArray(this.config.customSteps) ? this.config.customSteps : [];
              if (!steps.length) {
                this.stoppedByGuard = true;
                this.guardReason = 'Martingale personalizado sem degraus autorizados.';
              } else {
                this.currentLevel += 1;
                if (this.currentLevel > steps.length) {
                  if (this.config.onMaxLevel === 'reset') {
                    this.currentLevel = 0;
                    this.recoveryActive = false;
                    this.recoveryDebt = 0;
                    this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
                  } else if (this.config.onMaxLevel === 'stop') {
                    this.currentLevel = steps.length;
                    this.stoppedByGuard = true;
                    this.guardReason = `Limite máximo de ${steps.length} degraus personalizados (G1–G${steps.length}) atingido.`;
                  } else {
                    this.currentLevel = steps.length;
                    this.recoveryActive = true;
                    const lastVal = steps[steps.length - 1];
                    this.currentStake = this._clampStake(lastVal, opts.maxStake);
                  }
                } else {
                  this.recoveryActive = true;
                  const stepVal = steps[this.currentLevel - 1];
                  this.currentStake = this._clampStake(stepVal, opts.maxStake);
                }
              }
            } else {
              this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
            }
          }
        } else {
          // Default: mathematical / classic multiplier
          if (win) {
            this.recoveryDebt = Math.max(0, round2(this.recoveryDebt - Math.max(0, confirmedProfit)));
            if (this.config.resetOnWin || this.recoveryDebt <= DEBT_EPSILON) {
              this.recoveryActive = false;
              this.recoveryDebt = 0;
              this.currentLevel = 0;
              this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
            } else {
              // Partial WIN when resetOnWin === false: keep recovery proportional to remaining debt
              this.recoveryActive = true;
              const needed = this.recoveryDebt / netRatio;
              this.currentStake = this._clampStake(Math.max(this.baseStake, needed), opts.maxStake);
            }
          } else {
            this.recoveryDebt = round2(this.recoveryDebt + Math.abs(confirmedProfit));
            if (this.lossStreak >= this.config.delayStartLoss) {
              this.currentLevel += 1;
              if (this.config.maxLevels > 0 && this.currentLevel > this.config.maxLevels) {
                if (this.config.onMaxLevel === 'reset') {
                  this.currentLevel = 0;
                  this.recoveryActive = false;
                  this.recoveryDebt = 0;
                  this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
                } else if (this.config.onMaxLevel === 'stop') {
                  this.stoppedByGuard = true;
                  this.guardReason = `Limite máximo de degraus (${this.config.maxLevels}) atingido.`;
                } else {
                  this.currentLevel = this.config.maxLevels;
                  this.recoveryActive = true;
                  this.currentStake = this._clampStake(this.baseStake * Math.pow(Math.max(1.01, this.config.factor), this.currentLevel), opts.maxStake);
                }
              } else {
                this.recoveryActive = true;
                this.currentStake = this._clampStake(this.baseStake * Math.pow(Math.max(1.01, this.config.factor), this.currentLevel), opts.maxStake);
              }
            } else {
              this.currentStake = this._clampStake(this.baseStake, opts.maxStake);
            }
          }
        }
      }

      const telemetry = {
        tradeId: tradeId ? String(tradeId) : `t_${this.ops}`,
        screen: this.screen,
        market: res.market || this.market,
        volatility: res.volatility || res.market || this.market,
        contractType: res.contractType || res.contract?.type || '—',
        methodName: this.config.name,
        methodType: this.config.type,
        mode: this.mode,
        baseStake: this.baseStake,
        stakeUsed: stake,
        expectedPayout,
        confirmedPayout,
        payoutPct,
        expectedNetProfit,
        confirmedNetProfit: confirmedProfit,
        realizedLoss,
        recoveryDebt: round2(this.recoveryDebt),
        balanceAfter: opts.balance !== undefined && Number.isFinite(Number(opts.balance)) ? round2(Number(opts.balance)) : null,
        currentLevel: this.currentLevel,
        recoveryStep: this.recoveryStep,
        stages: this.config.stages,
        nextStake: this.currentStake,
        outcome: win ? 'WIN' : 'LOSS',
        at: Date.now()
      };
      this.lastTelemetry = telemetry;
      this.tradeTelemetryHistory.push(telemetry);
      if (this.tradeTelemetryHistory.length > RECENT_HISTORY_LIMIT) {
        this.tradeTelemetryHistory.shift();
      }

      this._persistInstance();
      return this.getSnapshot();
    }

    getSnapshot(extra = {}) {
      const pSnap = this._parceledMgr ? this._parceledMgr.getSnapshot() : null;
      return {
        instanceKey: this.instanceKey,
        screen: this.screen,
        instanceId: this.instanceId,
        market: this.market,
        mode: this.mode,
        methodId: this.config.id,
        methodName: this.config.name,
        methodType: this.config.type,
        recoveryActive: pSnap ? pSnap.recoveryActive : Boolean(this.recoveryActive),
        recoveryDebt: pSnap ? pSnap.recoveryDebt : round2(this.recoveryDebt),
        recoveryWins: pSnap ? pSnap.recoveryWins : this.recoveryWins,
        recoveryStep: pSnap ? pSnap.recoveryStep : this.recoveryStep,
        stages: pSnap ? pSnap.stages : this.config.stages,
        currentLevel: this.currentLevel,
        baseStake: this.baseStake,
        currentStake: pSnap ? pSnap.currentStake : this.currentStake,
        lastStake: this.lastStake,
        maxStake: this._effectiveMaxStake(),
        ops: this.ops,
        wins: this.wins,
        losses: this.losses,
        winStreak: this.winStreak,
        lossStreak: this.lossStreak,
        accumulatedLoss: this.accumulatedLoss,
        accumulatedProfit: this.accumulatedProfit,
        netProfit: this.netProfit,
        lastProfit: this.lastProfit,
        lastPayoutRatio: this.lastPayoutRatio,
        stoppedByGuard: this.stoppedByGuard,
        guardReason: this.guardReason,
        lastTelemetry: this.lastTelemetry,
        customVars: { ...this.customVars },
        ...extra
      };
    }

    exportState() {
      return {
        ...this.getSnapshot(),
        config: safeClone(this.config, {}),
        recentOutcomes: this.recentOutcomes.slice(-RECENT_HISTORY_LIMIT),
        tradeTelemetryHistory: this.tradeTelemetryHistory.slice(-20),
        parceledState: this._parceledMgr ? this._parceledMgr.exportState() : null,
        processedTradeIds: this.processedTradeIds.slice(-MAX_PROCESSED_IDS)
      };
    }

    restoreState(data) {
      if (!data || typeof data !== 'object') return this;
      if (data.config && typeof data.config === 'object') {
        this.config = normalizeMethodConfig(data.config);
      }
      if (data.baseStake !== undefined) this.baseStake = Math.max(0.01, round2(Number(data.baseStake) || 0.35));
      if (Number.isFinite(Number(data.lastPayoutRatio)) && Number(data.lastPayoutRatio) > 1.001) {
        this.lastPayoutRatio = Number(data.lastPayoutRatio);
      }
      this.recoveryActive = Boolean(data.recoveryActive);
      this.recoveryDebt = Math.max(0, round2(Number(data.recoveryDebt || 0)));
      this.recoveryWins = Math.max(0, Math.floor(Number(data.recoveryWins || 0)));
      this.recoveryStep = Math.max(0, Math.floor(Number(data.recoveryStep || 0)));
      this.currentLevel = Math.max(0, Math.floor(Number(data.currentLevel || 0)));
      this.ops = Math.max(0, Math.floor(Number(data.ops || 0)));
      this.wins = Math.max(0, Math.floor(Number(data.wins || 0)));
      this.losses = Math.max(0, Math.floor(Number(data.losses || 0)));
      this.winStreak = Math.max(0, Math.floor(Number(data.winStreak || 0)));
      this.lossStreak = Math.max(0, Math.floor(Number(data.lossStreak || 0)));
      this.accumulatedLoss = Math.max(0, round2(Number(data.accumulatedLoss || 0)));
      this.accumulatedProfit = Math.max(0, round2(Number(data.accumulatedProfit || 0)));
      this.netProfit = round2(Number(data.netProfit || 0));
      this.lastProfit = round2(Number(data.lastProfit || 0));
      this.lastStake = Math.max(0.01, round2(Number(data.lastStake || this.baseStake)));
      this.recentOutcomes = Array.isArray(data.recentOutcomes) ? data.recentOutcomes.map(Boolean).slice(-RECENT_HISTORY_LIMIT) : [];
      this.customVars = (data.customVars && typeof data.customVars === 'object') ? { ...data.customVars } : {};
      this.stoppedByGuard = Boolean(data.stoppedByGuard);
      this.guardReason = String(data.guardReason || '');
      this.processedTradeIds = Array.isArray(data.processedTradeIds)
        ? data.processedTradeIds.map(String).slice(-MAX_PROCESSED_IDS)
        : [];
      this._processedSet = new Set(this.processedTradeIds);

      this._syncParceledInstance();
      if (this._parceledMgr && data.parceledState) {
        this._parceledMgr.restoreState(data.parceledState);
        const pSnap = this._parceledMgr.getSnapshot();
        this.recoveryActive = Boolean(pSnap.recoveryActive);
        this.recoveryDebt = round2(pSnap.recoveryDebt);
        this.recoveryWins = pSnap.recoveryWins;
        this.recoveryStep = pSnap.recoveryStep;
        this.currentStake = pSnap.currentStake;
      } else if (this.config.type === 'none' || (!this.recoveryActive && !(this.config.type === 'anti' && this.winStreak > 0))) {
        this.recoveryActive = this.config.type === 'none' ? false : this.recoveryActive;
        this.currentStake = this._clampStake(this.baseStake);
      } else {
        this.currentStake = this._clampStake(Number(data.currentStake) || this.baseStake);
      }
      return this;
    }

    _persistInstance() {
      if (!this._autoPersist || typeof localStorage === 'undefined' || !this.instanceKey || this.instanceKey.startsWith('sim::')) return;
      try {
        const all = JSON.parse(localStorage.getItem(INST_STORAGE_KEY) || '{}') || {};
        all[this.instanceKey] = this.exportState();
        // Keep registry bounded to latest 60 keys
        const keys = Object.keys(all);
        if (keys.length > 60) {
          delete all[keys[0]];
        }
        localStorage.setItem(INST_STORAGE_KEY, JSON.stringify(all));
      } catch (_) {}
    }

    _tryLoadPersisted() {
      if (typeof localStorage === 'undefined' || !this.instanceKey || this.instanceKey.startsWith('sim::')) return;
      try {
        const all = JSON.parse(localStorage.getItem(INST_STORAGE_KEY) || '{}') || {};
        if (all[this.instanceKey]) {
          this.restoreState(all[this.instanceKey]);
        }
      } catch (_) {}
    }
  }

  // ============================================================================
  // INSTANCE REGISTRY (ISOLATED BY SCREEN + ROBOT/GRAPH + MARKET)
  // ============================================================================
  const instances = new Map();

  function getOrCreateInstance(opts = {}) {
    const key = String(opts.instanceKey || `${opts.screen || 'default'}::${opts.instanceId || 'main'}::${opts.market || 'GLOBAL'}`);
    let inst = instances.get(key);
    if (!inst) {
      inst = new UniversalMartingaleInstance({ ...opts, instanceKey: key });
      instances.set(key, inst);
    } else {
      inst.configure(opts);
    }
    return inst;
  }

  function clearInstance(key) {
    instances.delete(key);
    if (typeof localStorage !== 'undefined') {
      try {
        const all = JSON.parse(localStorage.getItem(INST_STORAGE_KEY) || '{}') || {};
        delete all[key];
        localStorage.setItem(INST_STORAGE_KEY, JSON.stringify(all));
      } catch (_) {}
    }
  }

  // ============================================================================
  // SEQUENCE SIMULATOR FOR PRE-SAVE VERIFICATION & NUMERIC EXAMPLES
  // ============================================================================
  function simulateSequence(methodOrConfig, outcomes = ['L', 'W', 'W'], opts = {}) {
    const baseStake = Math.max(0.01, Number(opts.baseStake ?? 35) || 35);
    const payoutRatio = (Number.isFinite(Number(opts.payoutRatio)) && Number(opts.payoutRatio) > 1.001)
      ? Number(opts.payoutRatio)
      : 1.95;
    const initialBalance = Math.max(baseStake, Number(opts.balance ?? 1000) || 1000);
    const config = normalizeMethodConfig(methodOrConfig);
    const simInst = new UniversalMartingaleInstance({
      instanceKey: `sim::${Date.now()}::${Math.random()}`,
      baseStake,
      maxStake: opts.maxStake ?? config.maxStake ?? 0,
      stopLoss: opts.stopLoss ?? 0,
      payoutRatio,
      config,
      autoPersist: false
    });

    let balance = initialBalance;
    let peak = initialBalance;
    let maxDrawdown = 0;
    let maxStakeUsed = baseStake;
    const steps = [];

    const seq = Array.isArray(outcomes) ? outcomes : String(outcomes || 'L,W,W').split(/[\s,;]+/).filter(Boolean);
    seq.forEach((rawOut, i) => {
      const token = typeof rawOut === 'boolean' ? (rawOut ? 'W' : 'L') : String(rawOut).trim().toUpperCase();
      const win = token === 'W' || token === 'WIN' || token === '1' || token === 'TRUE';
      const guard = simInst.validateNextTrade({ balance, payoutRatio });
      const stakeUsed = simInst.getStake({ payoutRatio });
      maxStakeUsed = Math.max(maxStakeUsed, stakeUsed);
      const netRatio = Math.max(0.05, payoutRatio - 1);
      const profit = win ? round2(stakeUsed * netRatio) : -round2(stakeUsed);
      balance = round2(balance + profit);
      peak = Math.max(peak, balance);
      maxDrawdown = Math.max(maxDrawdown, round2(peak - balance));

      const snap = simInst.recordTrade({
        tradeId: `sim_step_${i + 1}`,
        win,
        stake: stakeUsed,
        profit,
        payout: win ? round2(stakeUsed + profit) : 0,
        payoutRatio
      });

      steps.push({
        step: i + 1,
        outcome: win ? 'WIN' : 'LOSS',
        stakeUsed,
        profit,
        balance,
        recoveryActive: snap.recoveryActive,
        recoveryDebt: snap.recoveryDebt,
        recoveryWins: snap.recoveryWins,
        recoveryStep: snap.recoveryStep,
        nextStake: snap.currentStake,
        guardAllowed: guard.allowed,
        guardReason: guard.reason
      });
    });

    return {
      method: config,
      initialBalance,
      finalBalance: balance,
      netProfit: round2(balance - initialBalance),
      maxStakeUsed: round2(maxStakeUsed),
      maxDrawdown: round2(maxDrawdown),
      finalSnapshot: simInst.getSnapshot(),
      steps
    };
  }

  function validateGaleCoherence(methodOrConfig, opts = {}) {
    const cfg = normalizeMethodConfig(methodOrConfig);
    const baseStake = Math.max(0.35, Number(opts.baseStake ?? 1) || 1);
    const payoutRatio = Math.max(1.01, Number(opts.payoutRatio ?? 1.95) || 1.95);
    const netRatio = Math.max(0.01, payoutRatio - 1);
    const balance = Number(opts.balance ?? baseStake * 50) || (baseStake * 50);
    const errors = [];
    const warnings = [];

    if (cfg.type === 'parceled' && cfg.stages < 2) {
      errors.push('O modo Parcelado exige pelo menos 2 etapas.');
    }
    if (cfg.type === 'multiplier' && (!Number.isFinite(cfg.factor) || cfg.factor <= 1.0)) {
      errors.push('O fator multiplicador deve ser maior que 1.00x.');
    }
    if ((cfg.type === 'target_recovery' || cfg.type === 'accumulated_recovery') && cfg.recoveryPct <= 0) {
      errors.push('A percentagem de recuperação deve ser positiva.');
    }
    if (cfg.maxStake > 0 && cfg.maxStake < baseStake) {
      errors.push(`Stake máxima ($${cfg.maxStake.toFixed(2)}) não pode ser menor que a stake base ($${baseStake.toFixed(2)}).`);
    }
    if (cfg.maxRecoveryBudget > 0 && cfg.maxRecoveryBudget < baseStake) {
      errors.push(`Orçamento máximo de recuperação ($${cfg.maxRecoveryBudget.toFixed(2)}) é menor que 1 stake base.`);
    }
    if (cfg.type === 'custom_formula' || cfg.type === 'hybrid_rules') {
      const exprs = [cfg.formula, cfg.onWinFormula, cfg.onLossFormula, cfg.resetCondition].filter(Boolean);
      if (!exprs.length) {
        errors.push('Fórmula matemática vazia para regra personalizada.');
      }
      exprs.forEach(expr => {
        const res = validateSafeExpression(expr);
        if (!res.ok) errors.push(`Erro de sintaxe na fórmula: ${res.error}`);
      });
    }
    if (payoutRatio <= 1.15 && cfg.type === 'multiplier' && cfg.factor <= 2.0 && cfg.resetOnWin) {
      warnings.push(`Payout baixo (${payoutRatio.toFixed(2)}x): fator ${cfg.factor}x não recupera a perda em apenas 1 vitória; considere "Recuperação Exata" ou "Parcelado".`);
    }

    const sim = simulateSequence(cfg, opts.outcomes || ['L', 'L', 'W', 'W'], { baseStake, payoutRatio, balance });
    if (sim.maxStakeUsed > balance) {
      warnings.push(`Na simulação (L,L,W,W), a stake necessária ($${sim.maxStakeUsed.toFixed(2)}) ultrapassa o saldo de referência ($${balance.toFixed(2)}).`);
    }
    if (cfg.type === 'parceled' && netRatio > 0) {
      const firstRecStep = sim.steps.find(s => s.outcome === 'LOSS');
      if (firstRecStep && firstRecStep.nextStake > (baseStake * 25) && payoutRatio < 1.25) {
        warnings.push(`Atenção: com payout ${((payoutRatio - 1) * 100).toFixed(1)}%, cada parcela exige stake elevada ($${firstRecStep.nextStake.toFixed(2)}).`);
      }
    }

    return {
      ok: errors.length === 0,
      feasible: errors.length === 0 && warnings.length === 0,
      errors,
      warnings,
      config: cfg,
      projection: sim
    };
  }

  return {
    LIB_STORAGE_KEY,
    INST_STORAGE_KEY,
    DEBT_EPSILON,
    library,
    UniversalMartingaleLibrary,
    UniversalMartingaleInstance,
    getOrCreateInstance,
    clearInstance,
    normalizeRuleType,
    normalizeMethodConfig,
    extractStrategyMartingaleConfig,
    resolveModeSelection,
    evaluateSafeExpression,
    validateSafeExpression,
    validateGaleCoherence,
    simulateSequence
  };
});
