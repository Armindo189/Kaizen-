/**
 * ============================================================================
 * KAIZÉN STRATEGY SANDBOX (Isolated Free-JS Runtime v1.0)
 * - Permite que qualquer estratégia (Rise & Fall, Dashboard, Híbrida, etc.)
 *   execute lógica JavaScript totalmente livre:
 *     * Funções auxiliares próprias, classes, recursão, closures
 *     * Cálculos matemáticos/estatísticos livres (EMA, RSI, Z-Score, Markov,
 *       entropia, volatilidade, regressão, matrizes, padrões de dígitos, etc.)
 *     * Memória persistente local por estratégia e por gráfico (`ctx.store`)
 *     * Análise multi-gráfico em modo só-leitura (`ctx.allCharts`)
 * - ISOLAMENTO TOTAL: o script NÃO tem acesso ao DOM, window, document, fetch,
 *   WebSocket, localStorage, cookies, sessões, credenciais ou estado do sistema.
 *   Tudo o que o script cria fica estritamente confinado à própria estratégia.
 * ============================================================================
 */
(function (window) {
  'use strict';

  const STORE_LS_PREFIX = 'kaizen_strat_store_v1:';
  const MAX_STORE_JSON_BYTES = 120_000;
  const MAX_LOGS_PER_STRAT = 60;

  const BLOCKED_IDENTIFIERS = [
    'window', 'document', 'globalThis', 'self', 'top', 'parent', 'frames',
    'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Beacon', 'sendBeacon',
    'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'cookieStore',
    'navigator', 'location', 'history', 'screen', 'opener',
    'alert', 'confirm', 'prompt', 'open', 'close', 'print', 'postMessage',
    'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame',
    'importScripts', 'Worker', 'SharedWorker', 'ServiceWorker',
    'Function', 'AsyncFunction', 'GeneratorFunction',
    'process', 'require', 'module', 'exports', 'Buffer', '__dirname', '__filename',
    'DerivAiPro', 'KaizenMultiAi', 'RiseFallEngine', 'HybridStrategyEngine',
    'KaizenEngine', 'AccumulatorsEngine', 'TurbosEngine', 'AuthSystem',
    'KaizenRobotImages', 'state', 'ws'
  ];

  // Static check blocks obvious sandbox escape patterns while leaving normal JS 100% free
  const FORBIDDEN_PATTERNS = [
    { re: /\bconstructor\s*\.\s*constructor\b/, msg: 'Acesso a constructor.constructor não é permitido.' },
    { re: /\[\s*['"]constructor['"]\s*\]/, msg: 'Acesso dinâmico a constructor não é permitido.' },
    { re: /\b__proto__\b/, msg: 'Modificação de __proto__ não é permitida.' },
    { re: /\bimport\s*\(/, msg: 'Importação dinâmica não é permitida dentro da estratégia.' },
    { re: /\bglobalThis\b/, msg: 'Acesso a globalThis não é permitido.' },
    { re: /\bwindow\s*[.\[]/, msg: 'Acesso ao objeto window não é permitido.' },
    { re: /\bdocument\s*[.\[]/, msg: 'Acesso ao DOM (document) não é permitido.' },
    { re: /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/, msg: 'Use ctx.store em vez de armazenamento do navegador.' },
    { re: /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/, msg: 'Pedidos de rede externos não são permitidos dentro da estratégia.' },
    { re: /\beval\s*\(/, msg: 'Chamada a eval() não é permitida dentro da estratégia.' },
    { re: /\bnew\s+Function\s*\(/, msg: 'Criação dinâmica de Function não é permitida dentro da estratégia.' },
    { re: /\bprocess\s*[.\[]|\brequire\s*\(/, msg: 'Acesso ao ambiente do servidor não é permitido.' }
  ];

  // Built-in math/quant helper library (completely pure & read-only)
  const HELPERS = Object.freeze({
    sum(arr) {
      if (!Array.isArray(arr) || !arr.length) return 0;
      let s = 0;
      for (let i = 0; i < arr.length; i++) s += Number(arr[i]) || 0;
      return s;
    },
    mean(arr) {
      if (!Array.isArray(arr) || !arr.length) return 0;
      return HELPERS.sum(arr) / arr.length;
    },
    median(arr) {
      if (!Array.isArray(arr) || !arr.length) return 0;
      const sorted = arr.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      if (!sorted.length) return 0;
      const m = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
    },
    stdDev(arr) {
      if (!Array.isArray(arr) || arr.length < 2) return 0;
      const mu = HELPERS.mean(arr);
      let acc = 0;
      for (let i = 0; i < arr.length; i++) {
        const d = (Number(arr[i]) || 0) - mu;
        acc += d * d;
      }
      return Math.sqrt(acc / arr.length);
    },
    zScore(value, arr) {
      const sd = HELPERS.stdDev(arr);
      if (!sd) return 0;
      return ((Number(value) || 0) - HELPERS.mean(arr)) / sd;
    },
    sma(arr, period) {
      const p = Math.max(1, Math.round(Number(period) || 5));
      if (!Array.isArray(arr) || arr.length < p) return null;
      return HELPERS.mean(arr.slice(-p));
    },
    ema(arr, period) {
      const p = Math.max(1, Math.round(Number(period) || 5));
      if (!Array.isArray(arr) || arr.length < p) return null;
      const k = 2 / (p + 1);
      let val = HELPERS.mean(arr.slice(0, p));
      for (let i = p; i < arr.length; i++) {
        val = (Number(arr[i]) || 0) * k + val * (1 - k);
      }
      return val;
    },
    rsi(prices, period = 14) {
      const p = Math.max(2, Math.round(Number(period) || 14));
      if (!Array.isArray(prices) || prices.length <= p) return null;
      let gains = 0, losses = 0;
      for (let i = prices.length - p; i < prices.length; i++) {
        const diff = (Number(prices[i]) || 0) - (Number(prices[i - 1]) || 0);
        if (diff >= 0) gains += diff;
        else losses += Math.abs(diff);
      }
      if (losses === 0) return 100;
      const rs = (gains / p) / (losses / p);
      return 100 - (100 / (1 + rs));
    },
    slope(arr, period) {
      const slice = period ? (arr || []).slice(-Math.max(2, period)) : (arr || []);
      const n = slice.length;
      if (n < 2) return 0;
      let sx = 0, sy = 0, sxy = 0, sx2 = 0;
      for (let i = 0; i < n; i++) {
        const y = Number(slice[i]) || 0;
        sx += i; sy += y; sxy += i * y; sx2 += i * i;
      }
      const denom = n * sx2 - sx * sx;
      return denom === 0 ? 0 : (n * sxy - sx * sy) / denom;
    },
    streak(moves) {
      if (!Array.isArray(moves) || !moves.length) return { type: 'none', count: 0 };
      const last = moves[moves.length - 1];
      let count = 0;
      for (let i = moves.length - 1; i >= 0; i--) {
        if (moves[i] === last) count++;
        else break;
      }
      return { type: last, count };
    },
    percent(arr, predicateOrVal) {
      if (!Array.isArray(arr) || !arr.length) return 0;
      const fn = typeof predicateOrVal === 'function'
        ? predicateOrVal
        : (x) => x === predicateOrVal;
      let hit = 0;
      for (let i = 0; i < arr.length; i++) if (fn(arr[i], i)) hit++;
      return (hit / arr.length) * 100;
    },
    digitDistribution(digits) {
      const counts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      const list = Array.isArray(digits) ? digits : [];
      for (let i = 0; i < list.length; i++) {
        const d = Number(list[i]);
        if (d >= 0 && d <= 9) counts[d]++;
      }
      const total = list.length || 1;
      const pcts = counts.map(c => (c / total) * 100);
      return { counts, pcts, total: list.length };
    },
    markovProb(seq, fromState, toState) {
      if (!Array.isArray(seq) || seq.length < 2) return 0;
      let occ = 0, match = 0;
      for (let i = 0; i < seq.length - 1; i++) {
        if (seq[i] === fromState) {
          occ++;
          if (seq[i + 1] === toState) match++;
        }
      }
      return occ ? match / occ : 0;
    },
    clamp(val, min, max) {
      return Math.max(min, Math.min(max, Number(val) || 0));
    },
    round(val, dec = 2) {
      const f = Math.pow(10, Math.max(0, Math.min(8, Math.round(dec))));
      return Math.round((Number(val) || 0) * f) / f;
    }
  });

  // In-memory strategy state cache (isolated per strategyId + scopeKey)
  const storeCache = new Map();
  const compiledCache = new Map();
  const logBuffers = new Map();

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function validateCodeSafety(code) {
    const src = String(code || '').trim();
    if (!src) return { ok: false, error: 'Script da estratégia está vazio.' };
    if (src.length > 60_000) return { ok: false, error: 'Script excede o limite de segurança (60 KB).' };
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.re.test(src)) {
        return { ok: false, error: rule.msg };
      }
    }
    return { ok: true };
  }

  function getIsolatedStore(strategyId, scopeKey = 'global', persist = true) {
    const fullKey = `${strategyId}::${scopeKey}`;
    if (storeCache.has(fullKey)) return storeCache.get(fullKey);
    let obj = {};
    if (persist) {
      try {
        const raw = window.localStorage.getItem(STORE_LS_PREFIX + fullKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed;
        }
      } catch (_) {}
    }
    storeCache.set(fullKey, obj);
    return obj;
  }

  function saveIsolatedStore(strategyId, scopeKey = 'global') {
    const fullKey = `${strategyId}::${scopeKey}`;
    const obj = storeCache.get(fullKey);
    if (!obj) return;
    try {
      const json = JSON.stringify(obj);
      if (json.length <= MAX_STORE_JSON_BYTES) {
        window.localStorage.setItem(STORE_LS_PREFIX + fullKey, json);
      }
    } catch (_) {}
  }

  function clearStrategyStore(strategyId) {
    const prefix = `${strategyId}::`;
    for (const k of Array.from(storeCache.keys())) {
      if (k.startsWith(prefix)) storeCache.delete(k);
    }
    try {
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const lk = window.localStorage.key(i);
        if (lk && lk.startsWith(STORE_LS_PREFIX + prefix)) {
          window.localStorage.removeItem(lk);
        }
      }
    } catch (_) {}
  }

  function pushLog(strategyId, args) {
    if (!logBuffers.has(strategyId)) logBuffers.set(strategyId, []);
    const buf = logBuffers.get(strategyId);
    const line = args.map(a => {
      if (typeof a === 'object' && a !== null) {
        try { return JSON.stringify(a).slice(0, 220); } catch (_) { return String(a); }
      }
      return String(a);
    }).join(' ').slice(0, 320);
    buf.unshift({ ts: new Date().toLocaleTimeString(), text: line });
    if (buf.length > MAX_LOGS_PER_STRAT) buf.length = MAX_LOGS_PER_STRAT;
  }

  function compileStrategy(code) {
    const safety = validateCodeSafety(code);
    if (!safety.ok) return { ok: false, error: safety.error };

    const cacheKey = hashString(code);
    if (compiledCache.has(cacheKey)) return compiledCache.get(cacheKey);

    try {
      // Shadow dangerous globals explicitly as undefined parameters
      const paramNames = ['Math', 'Date', 'Array', 'Object', 'Map', 'Set', 'Number', 'String', 'Boolean', 'JSON', 'RegExp', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'console', ...BLOCKED_IDENTIFIERS];
      const wrappedBody = `
        "use strict";
        let __stratExport = null;
        const __moduleObj = { exports: null };
        ${code}
        if (typeof strategy !== 'undefined' && strategy) __stratExport = strategy;
        else if (typeof module !== 'undefined' && module && module.exports) __stratExport = module.exports;
        else if (typeof onTick === 'function') {
          __stratExport = {
            onInit: typeof onInit === 'function' ? onInit : null,
            onTick: onTick,
            onResult: typeof onResult === 'function' ? onResult : null,
            analyze: typeof analyze === 'function' ? analyze : null
          };
        } else if (typeof analyze === 'function') {
          __stratExport = {
            onInit: typeof onInit === 'function' ? onInit : null,
            onTick: analyze,
            onResult: typeof onResult === 'function' ? onResult : null
          };
        }
        return __stratExport;
      `;

      // eslint-disable-next-line no-new-func
      const factory = new Function(...paramNames, wrappedBody);
      const safeConsole = Object.freeze({
        log: () => {},
        info: () => {},
        warn: () => {},
        error: () => {}
      });
      const args = [
        Math, Date, Array, Object, Map, Set, Number, String, Boolean, JSON, RegExp,
        parseInt, parseFloat, isNaN, isFinite, safeConsole,
        ...BLOCKED_IDENTIFIERS.map(() => undefined)
      ];
      const instance = factory.apply(Object.create(null), args);
      if (!instance || (typeof instance !== 'object' && typeof instance !== 'function')) {
        return {
          ok: false,
          error: 'O script deve definir um objeto "strategy" com onTick(ctx), OU uma função onTick(ctx) / analyze(ctx).'
        };
      }
      const handler = typeof instance === 'function'
        ? { onTick: instance, onInit: null, onResult: null }
        : {
            name: instance.name || null,
            onInit: typeof instance.onInit === 'function' ? instance.onInit.bind(instance) : null,
            onTick: typeof instance.onTick === 'function'
              ? instance.onTick.bind(instance)
              : (typeof instance.analyze === 'function' ? instance.analyze.bind(instance) : null),
            onResult: typeof instance.onResult === 'function' ? instance.onResult.bind(instance) : null,
            state: instance.state && typeof instance.state === 'object' ? instance.state : {}
          };

      if (!handler.onTick) {
        return {
          ok: false,
          error: 'O script precisa implementar a função onTick(ctx) (ou analyze(ctx)) que devolve a decisão.'
        };
      }

      const result = { ok: true, handler, cacheKey };
      compiledCache.set(cacheKey, result);
      return result;
    } catch (err) {
      return { ok: false, error: `Erro de sintaxe/compilação no script: ${err?.message || String(err)}` };
    }
  }

  function normalizeRiseFallDecision(raw) {
    if (raw === null || raw === undefined || raw === false || raw === '') return null;
    if (typeof raw === 'string') {
      const up = raw.trim().toUpperCase();
      if (up === 'RISE' || up === 'CALL' || up === 'SUBIDA' || up === 'UP') {
        return { action: 'RISE', dir: 'up', reason: 'Sinal personalizado (Script Livre)', score: 75 };
      }
      if (up === 'FALL' || up === 'PUT' || up === 'DESCIDA' || up === 'DOWN') {
        return { action: 'FALL', dir: 'down', reason: 'Sinal personalizado (Script Livre)', score: 75 };
      }
      return null;
    }
    if (typeof raw === 'object') {
      const actRaw = String(raw.action || raw.direction || raw.signal || raw.side || '').trim().toUpperCase();
      let action = null;
      if (actRaw === 'RISE' || actRaw === 'CALL' || actRaw === 'SUBIDA' || actRaw === 'UP') action = 'RISE';
      else if (actRaw === 'FALL' || actRaw === 'PUT' || actRaw === 'DESCIDA' || actRaw === 'DOWN') action = 'FALL';
      else return null;
      return {
        action,
        dir: action === 'RISE' ? 'up' : 'down',
        duration: Number.isFinite(Number(raw.duration)) ? Math.max(1, Math.min(10, Math.round(Number(raw.duration)))) : null,
        independent: typeof raw.independent === 'boolean' ? raw.independent : null,
        reason: String(raw.reason || raw.label || 'Sinal do Script Livre').slice(0, 160),
        score: Number.isFinite(Number(raw.score)) ? Number(raw.score) : 80,
        debug: raw.debug !== undefined ? raw.debug : null
      };
    }
    return null;
  }

  function normalizeGenericDecision(raw) {
    if (raw === null || raw === undefined || raw === false) return { signal: false };
    if (raw === true) return { signal: true, reason: 'Script Livre acionado' };
    if (typeof raw === 'string') {
      const up = raw.trim().toUpperCase();
      if (['BUY', 'CALL', 'PUT', 'RISE', 'FALL', 'SIGNAL', 'ENTER'].includes(up)) {
        return { signal: true, action: up, contractType: up === 'RISE' ? 'CALL' : (up === 'FALL' ? 'PUT' : up) };
      }
      return { signal: false };
    }
    if (typeof raw === 'object') {
      const sig = Boolean(raw.signal || (raw.action && !['WAIT', 'HOLD', 'NONE'].includes(String(raw.action).toUpperCase())));
      return {
        signal: sig,
        action: raw.action || null,
        contractType: raw.contractType || raw.contract_type || null,
        barrier: raw.barrier !== undefined ? raw.barrier : null,
        duration: raw.duration !== undefined ? raw.duration : null,
        reason: raw.reason ? String(raw.reason).slice(0, 160) : null,
        score: Number.isFinite(Number(raw.score)) ? Number(raw.score) : 0,
        debug: raw.debug !== undefined ? raw.debug : null
      };
    }
    return { signal: false };
  }

  function buildRiseFallContext(strat, graph, allGraphs, extra = {}) {
    const ticks = Array.isArray(graph?.ticks) ? graph.ticks.slice(-250) : [];
    const prices = ticks.map(t => Number(t.price));
    const moves = ticks.map(t => t.move);
    const digits = ticks.map(t => Number(t.digit ?? String(t.price).slice(-1)));
    const epochs = ticks.map(t => Number(t.epoch || 0));
    const deltas = [];
    for (let i = 1; i < prices.length; i++) deltas.push(prices[i] - prices[i - 1]);

    const last = ticks[ticks.length - 1] || {};
    const prev = ticks[ticks.length - 2] || {};
    const store = getIsolatedStore(strat.id, graph.symbol || `g${graph.index}`, extra.persist !== false);
    const globalStore = getIsolatedStore(strat.id, '__all_charts__', extra.persist !== false);

    const allCharts = Array.isArray(allGraphs) ? allGraphs.map(g => ({
      index: g.index,
      symbol: g.symbol,
      short: g.short,
      enabled: Boolean(g.enabled),
      price: g.lastPrice ?? null,
      upPct: g.stats?.upPct ?? 0,
      downPct: g.stats?.downPct ?? 0,
      streak: g.stats?.currentStreak ? { ...g.stats.currentStreak } : { type: 'none', count: 0 },
      ticksCount: Array.isArray(g.ticks) ? g.ticks.length : 0
    })) : [];

    return Object.freeze({
      symbol: graph.symbol,
      market: graph.symbol,
      short: graph.short || graph.symbol,
      chartIndex: graph.index,
      tickSeq: Number(graph.tickSeq || ticks.length),
      price: Number(last.price ?? 0),
      previousPrice: Number(prev.price ?? last.price ?? 0),
      lastMove: last.move || 'flat',
      lastDigit: Number(last.digit ?? 0),
      epoch: Number(last.epoch || 0),
      ticks: Object.freeze(ticks.map(t => Object.freeze({ ...t }))),
      prices: Object.freeze(prices),
      moves: Object.freeze(moves),
      digits: Object.freeze(digits),
      epochs: Object.freeze(epochs),
      deltas: Object.freeze(deltas),
      stats: Object.freeze({
        upPct: Number(graph.stats?.upPct || 0),
        downPct: Number(graph.stats?.downPct || 0),
        currentStreak: Object.freeze({ ...(graph.stats?.currentStreak || { type: 'none', count: 0 }) }),
        mean: HELPERS.mean(prices),
        stdDev: HELPERS.stdDev(prices),
        min: prices.length ? Math.min(...prices) : 0,
        max: prices.length ? Math.max(...prices) : 0,
        evenPct: HELPERS.percent(digits, d => d % 2 === 0),
        oddPct: HELPERS.percent(digits, d => d % 2 !== 0),
        highPct: HELPERS.percent(digits, d => d >= 5),
        lowPct: HELPERS.percent(digits, d => d <= 4)
      }),
      allCharts: Object.freeze(allCharts),
      openOpsCount: Number(extra.openOpsCount || 0),
      lossStreak: Number(extra.lossStreak || 0),
      winStreak: Number(extra.winStreak || 0),
      currentStake: Number(extra.currentStake || 0),
      lastResult: extra.lastResult ? Object.freeze({ ...extra.lastResult }) : null,
      helpers: HELPERS,
      store,        // private persistent memory for THIS chart & THIS strategy
      globalStore,  // private persistent memory shared ONLY among charts of THIS strategy
      log: (...args) => pushLog(strat.id, args)
    });
  }

  function runRiseFallTick(strat, graph, allGraphs, extra = {}) {
    if (!strat?.scriptCode) return null;
    const compiled = compileStrategy(strat.scriptCode);
    if (!compiled.ok) {
      pushLog(strat.id, ['[ERRO COMPILAÇÃO]', compiled.error]);
      return null;
    }
    const ctx = buildRiseFallContext(strat, graph, allGraphs, extra);
    const initKey = `${strat.id}::${graph.symbol || graph.index}`;
    if (!ctx.store.__kaizenInitialized && compiled.handler.onInit) {
      try {
        compiled.handler.onInit(ctx);
        ctx.store.__kaizenInitialized = true;
      } catch (err) {
        pushLog(strat.id, ['[ERRO onInit]', err?.message || String(err)]);
      }
    }
    let raw;
    try {
      raw = compiled.handler.onTick(ctx);
      if (extra.persist !== false) {
        saveIsolatedStore(strat.id, graph.symbol || `g${graph.index}`);
        saveIsolatedStore(strat.id, '__all_charts__');
      }
    } catch (err) {
      pushLog(strat.id, ['[ERRO onTick]', err?.message || String(err)]);
      return null;
    }
    const dec = normalizeRiseFallDecision(raw);
    if (!dec) return null;
    return {
      ...dec,
      ruleIdx: 0,
      orderPos: 0,
      groupKey: dec.dir || 'custom_js',
      orderedRuleIndices: [0],
      cascadeDirection: dec.dir,
      fromSandbox: true,
      initKey
    };
  }

  function notifyRiseFallResult(strat, graph, result) {
    if (!strat?.scriptCode) return;
    const compiled = compileStrategy(strat.scriptCode);
    if (!compiled.ok || !compiled.handler.onResult) return;
    const ctx = buildRiseFallContext(strat, graph || { symbol: 'global', ticks: [] }, [], { lastResult: result });
    try {
      compiled.handler.onResult(result, ctx);
      saveIsolatedStore(strat.id, (graph && graph.symbol) || 'global');
      saveIsolatedStore(strat.id, '__all_charts__');
    } catch (err) {
      pushLog(strat.id, ['[ERRO onResult]', err?.message || String(err)]);
    }
  }

  function testScript(code, mode = 'rise_fall') {
    const t0 = performance.now();
    const compiled = compileStrategy(code);
    if (!compiled.ok) {
      return {
        ok: false,
        errors: [compiled.error],
        signalsTriggered: 0,
        sampleSignals: [],
        logs: [],
        storeKeys: [],
        elapsedMs: Math.round(performance.now() - t0)
      };
    }

    const tempId = `__test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const mockStrat = { id: tempId, scriptCode: code };
    const ticks = [];
    let price = 1000.00;
    const sampleSignals = [];
    let signalsTriggered = 0;
    const errors = [];

    for (let i = 0; i < 65; i++) {
      const prev = price;
      const step = (Math.sin(i / 4) * 0.6) + ((i % 7 < 4 ? 1 : -1) * 0.45);
      price = Math.round((price + step) * 100) / 100;
      const move = price > prev ? 'up' : (price < prev ? 'down' : 'flat');
      const digit = Math.abs(Math.round(price * 100)) % 10;
      ticks.push({ price, move, digit, epoch: 1700000000 + i * 2, delta: price - prev });

      const streak = HELPERS.streak(ticks.map(t => t.move));
      const upPct = HELPERS.percent(ticks.map(t => t.move), 'up');
      const downPct = HELPERS.percent(ticks.map(t => t.move), 'down');
      const graph = {
        index: 0,
        symbol: 'R_100',
        short: 'V100',
        enabled: true,
        tickSeq: i + 1,
        lastPrice: price,
        ticks,
        stats: { upPct, downPct, currentStreak: streak }
      };

      try {
        const ctx = buildRiseFallContext(mockStrat, graph, [graph], { persist: false, currentStake: 0.35 });
        if (i === 0 && compiled.handler.onInit) compiled.handler.onInit(ctx);
        const raw = compiled.handler.onTick(ctx);
        const dec = mode === 'rise_fall' ? normalizeRiseFallDecision(raw) : normalizeGenericDecision(raw);
        if ((mode === 'rise_fall' && dec) || (mode !== 'rise_fall' && dec.signal)) {
          signalsTriggered++;
          if (sampleSignals.length < 5) {
            sampleSignals.push(`Tick #${i + 1} (${price}): ${dec.action || 'SIGNAL'} ${dec.reason ? '— ' + dec.reason : ''}`);
          }
        }
      } catch (err) {
        errors.push(`Tick #${i + 1}: ${err?.message || String(err)}`);
        break;
      }
    }

    const tempStore = storeCache.get(`${tempId}::R_100`) || {};
    const storeKeys = Object.keys(tempStore).filter(k => k !== '__kaizenInitialized');
    const logs = (logBuffers.get(tempId) || []).slice(0, 12);
    storeCache.delete(`${tempId}::R_100`);
    storeCache.delete(`${tempId}::__all_charts__`);
    logBuffers.delete(tempId);

    return {
      ok: errors.length === 0,
      errors,
      signalsTriggered,
      sampleSignals,
      logs,
      storeKeys,
      detectedName: compiled.handler.name || null,
      elapsedMs: Math.round(performance.now() - t0)
    };
  }

  window.KaizenStrategySandbox = {
    compileStrategy,
    validateCodeSafety,
    runRiseFallTick,
    notifyRiseFallResult,
    testScript,
    normalizeGenericDecision,
    clearStrategyStore,
    getLogs: (stratId) => (logBuffers.get(stratId) || []).slice(),
    helpers: HELPERS
  };
})(window);
