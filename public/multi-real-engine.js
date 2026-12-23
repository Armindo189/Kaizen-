(function (window) {
  'use strict';

  const MAX_ROBOTS = 10;
  const MAX_TICKS = 60;

  const FALLBACK_MARKETS = [
    { id: '1HZ100V', short: 'V100(1s)', name: 'Volatility 100 (1s)', pip: 2 },
    { id: 'R_100', short: 'V100', name: 'Volatility 100', pip: 2 },
    { id: 'R_75', short: 'V75', name: 'Volatility 75', pip: 4 },
    { id: 'R_50', short: 'V50', name: 'Volatility 50', pip: 4 },
    { id: 'R_25', short: 'V25', name: 'Volatility 25', pip: 3 },
    { id: 'R_10', short: 'V10', name: 'Volatility 10', pip: 3 },
    { id: '1HZ75V', short: 'V75(1s)', name: 'Volatility 75 (1s)', pip: 2 },
    { id: '1HZ50V', short: 'V50(1s)', name: 'Volatility 50 (1s)', pip: 2 },
    { id: '1HZ25V', short: 'V25(1s)', name: 'Volatility 25 (1s)', pip: 2 },
    { id: '1HZ10V', short: 'V10(1s)', name: 'Volatility 10 (1s)', pip: 2 }
  ];

  function getMarketsDef() {
    if (Array.isArray(window.HIBRIDA_MARKETS_DEF) && window.HIBRIDA_MARKETS_DEF.length) {
      return window.HIBRIDA_MARKETS_DEF;
    }
    return FALLBACK_MARKETS;
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getDigit(price, pipSize) {
    if (typeof window.getLastDigit === 'function') {
      return window.getLastDigit(price, pipSize);
    }
    const fixed = Number(price).toFixed(Math.min(8, Number(pipSize ?? 2)));
    return Number(fixed.replace('.', '').slice(-1));
  }

  function isAiStrat(s) {
    if (typeof window.isAiGeneratedStrategy === 'function') return window.isAiGeneratedStrategy(s);
    const id = String(s?.id || '');
    return Boolean(s?.createdByAI || s?.aiGenerated || s?.aiSource === 'kaizen' || id.startsWith('kaizen-') || id.startsWith('ai-'));
  }

  function isHybridStrat(s) {
    if (typeof window.isHybridStrategy === 'function') return window.isHybridStrategy(s);
    return Boolean(s?.type === 'hybrid' || s?.hybrid === true || s?.config?.type === 'hybrid');
  }

  function aiIcon(size = 13) {
    if (typeof window.getAiSvgIcon === 'function') return window.getAiSvgIcon(size);
    return '✨';
  }

  function isLocked(s) {
    if (typeof window.isStrategyLockedForUser === 'function') return window.isStrategyLockedForUser(s);
    return false;
  }

  function formatContract(c) {
    if (!c || !c.type) return 'DIGITOVER';
    const t = String(c.type).toUpperCase();
    if (['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'].includes(t)) return `${t} (${c.duration || 1}t)`;
    return `${t} ${c.barrier ?? 0} (${c.duration || 1}t)`;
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

  function candleColor(p) {
    if (p <= 4) return '#ff5570';
    if (p < 16) return '#ff9f43';
    return '#00f5a0';
  }

  // Réplica fiel do gráfico de velas de dígitos do Dashboard principal (#liveCanvas)
  function drawMultiRealCandleChart(canvas, ticks, pipSize) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width || canvas.clientWidth || 300;
    const height = rect.height || canvas.clientHeight || 138;
    if (width < 20 || height < 20) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#071012';
    ctx.fillRect(0, 0, width, height);

    const top = 14;
    const bottom = 22;
    const left = 6;
    const right = 6;
    const gh = Math.max(20, height - top - bottom);
    const maxP = 25;

    [0, 8, 16, 25].forEach(p => {
      const y = top + gh - (p / maxP) * gh;
      ctx.strokeStyle = p === 0 ? 'rgba(255,255,255,.16)' : 'rgba(60,110,99,.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(width - right, y);
      ctx.stroke();

      ctx.fillStyle = '#5e7771';
      ctx.font = '8px Segoe UI,Arial';
      ctx.textAlign = 'left';
      ctx.fillText(p + '%', left + 2, Math.max(9, y - 2));
    });

    const recent = (ticks || []).slice(-25);
    const counts = new Array(10).fill(0);
    recent.forEach(t => {
      const d = Number.isInteger(t.digit) ? t.digit : getDigit(t.price, pipSize);
      if (d >= 0 && d <= 9) counts[d]++;
    });
    const total = recent.length || 1;
    const pcts = counts.map(c => Number(((c / total) * 100).toFixed(1)));
    const lastDigit = recent.length ? recent[recent.length - 1].digit : -1;

    const area = width - left - right;
    const slot = area / 10;
    const bodyW = Math.max(10, Math.min(20, slot * 0.5));

    pcts.forEach((p, digit) => {
      const cx = left + slot * digit + slot / 2;
      const cl = candleColor(p);
      const clampedP = Math.min(maxP, p);
      const barH = Math.max(p > 0 ? 4 : 2, (clampedP / maxP) * gh);
      const y = top + gh - barH;

      ctx.strokeStyle = cl;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, Math.max(top, y - 4));
      ctx.lineTo(cx, top + gh);
      ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.fillStyle = cl;
      ctx.shadowBlur = p > 0 ? 7 : 0;
      ctx.shadowColor = cl;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(cx - bodyW / 2, y, bodyW, barH, 3);
      } else {
        ctx.rect(cx - bodyW / 2, y, bodyW, barH);
      }
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.fillStyle = '#e6fff7';
      ctx.font = 'bold 8.5px Segoe UI,Arial';
      ctx.textAlign = 'center';
      const label = (p % 1 ? p.toFixed(1) : p.toFixed(0)) + '%';
      ctx.fillText(label, cx, Math.max(9, y - 3));

      ctx.fillStyle = digit === lastDigit ? '#00f5a0' : '#7f9891';
      ctx.font = 'bold 10.5px Segoe UI,Arial';
      ctx.fillText(String(digit), cx, height - 6);
    });
  }

  // Avaliador isolado (compatível com nós visuais, percent_guard, price_move e Híbrida)
  function compareVal(a, op, b, currentDigit) {
    const rhs = b === 'current' ? currentDigit : Number(b);
    switch (op) {
      case '==': return Number(a) === rhs;
      case '!=': return Number(a) !== rhs;
      case '>': return Number(a) > rhs;
      case '>=': return Number(a) >= rhs;
      case '<': return Number(a) < rhs;
      case '<=': return Number(a) <= rhs;
      default: return false;
    }
  }

  function evalVisualNode(node, ticks, pipSize) {
    if (!node || !ticks.length) return false;
    if (node.op === 'AND') return (node.rules || []).every(r => evalVisualNode(r, ticks, pipSize));
    if (node.op === 'OR') return (node.rules || []).some(r => evalVisualNode(r, ticks, pipSize));

    const last = ticks[ticks.length - 1];
    const digit = last.digit;
    const winN = Math.max(1, Number(node.window) || 20);
    const recent = ticks.slice(-winN).map(t => t.digit);
    const counts = new Array(10).fill(0);
    recent.forEach(d => { if (d >= 0 && d <= 9) counts[d]++; });

    switch (node.type) {
      case 'last_digit': return compareVal(digit, node.op, node.value, digit);
      case 'digit_at': {
        const idx = Math.max(0, ticks.length - 1 - (Number(node.offset) || 0));
        return compareVal(ticks[idx]?.digit ?? digit, node.op, node.value, digit);
      }
      case 'frequency': {
        const d = node.digit === 'current' ? digit : Number(node.digit);
        return compareVal(counts[d] || 0, node.op, Number(node.value), digit);
      }
      case 'frequency_pct': {
        const d = node.digit === 'current' ? digit : Number(node.digit);
        const pct = recent.length ? ((counts[d] || 0) / recent.length) * 100 : 0;
        return compareVal(pct, node.op, Number(node.value), digit);
      }
      case 'hot_digit': {
        const hot = counts.indexOf(Math.max(...counts));
        return compareVal(hot, node.op, node.value === 'current' ? digit : Number(node.value), digit);
      }
      case 'cold_digit': {
        const cold = counts.indexOf(Math.min(...counts));
        return node.value === 'current' ? cold === digit : compareVal(cold, node.op, Number(node.value), digit);
      }
      case 'sequence': {
        const seq = String(node.value || '').replace(/[^0-9]/g, '').split('').map(Number);
        if (!seq.length || recent.length < seq.length) return false;
        const tail = recent.slice(-seq.length);
        return tail.every((v, i) => v === seq[i]);
      }
      case 'streak': {
        const n = Math.max(2, Number(node.value) || 2);
        if (recent.length < n) return false;
        const tail = recent.slice(-n);
        return tail.every(v => v === tail[0]);
      }
      case 'even_odd':
        return node.value === 'even' ? digit % 2 === 0 : digit % 2 !== 0;
      case 'quote':
        return compareVal(last.price, node.op, Number(node.value), digit);
      case 'change': {
        const off = Math.max(1, Number(node.window) || 1);
        if (ticks.length <= off) return false;
        return compareVal(last.price - ticks[ticks.length - 1 - off].price, node.op, Number(node.value), digit);
      }
      default:
        return false;
    }
  }

  // Hub WebSocket exclusivo para os mercados utilizados pelos robôs Multi-Real
  const MultiRealMarketHub = {
    sockets: {},
    cache: {},
    listeners: new Set(),
    lastTickAt: {},
    _watchdogTimer: null,

    startWatchdog() {
      if (this._watchdogTimer) return;
      this._watchdogTimer = setInterval(() => {
        if (!window.MultiRealEngine || !Array.isArray(window.MultiRealEngine.robots)) return;
        const needed = new Set(window.MultiRealEngine.robots.filter(r => r && r.running).map(r => r.market));
        const now = Date.now();
        needed.forEach((mkt) => {
          const last = Number(this.lastTickAt[mkt] || 0);
          const ws = this.sockets[mkt];
          const stale = last > 0 && (now - last > 15000);
          const dead = !ws || ws.readyState > 1;
          if (dead || stale) {
            try { if (ws) ws.close(); } catch (_) {}
            delete this.sockets[mkt];
            this.lastTickAt[mkt] = now;
            this.subscribeMarket(mkt);
          }
        });
      }, 5000);
    },

    subscribeMarket(marketId) {
      if (!marketId) return;
      this.startWatchdog();
      if (!this.cache[marketId]) {
        const def = getMarketsDef().find(m => m.id === marketId);
        this.cache[marketId] = { ticks: [], pipSize: def?.pip || 2, price: 0, digit: null, connected: false };
      }
      if (this.sockets[marketId] && (this.sockets[marketId].readyState === 0 || this.sockets[marketId].readyState === 1)) {
        return;
      }
      this.lastTickAt[marketId] = Date.now();
      const wsUrl = window.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
      try {
        const ws = new WebSocket(wsUrl);
        this.sockets[marketId] = ws;

        ws.onopen = () => {
          if (this.sockets[marketId] !== ws) return;
          this.cache[marketId].connected = true;
          this.lastTickAt[marketId] = Date.now();
          try {
            ws.send(JSON.stringify({
              ticks_history: marketId,
              end: 'latest',
              count: 35,
              style: 'ticks',
              subscribe: 1,
              req_id: (window.state ? window.state.req++ : Math.floor(Math.random() * 1e6))
            }));
          } catch (_) {}
        };

        ws.onmessage = (evt) => {
          if (this.sockets[marketId] !== ws) return;
          this.lastTickAt[marketId] = Date.now();
          try {
            const d = JSON.parse(evt.data);
            const store = this.cache[marketId];
            if (d.msg_type === 'history' && d.history) {
              const prices = d.history.prices || [];
              const times = d.history.times || [];
              const pip = d.pip_size !== undefined ? Number(d.pip_size) : store.pipSize;
              store.pipSize = pip;
              store.ticks = prices.map((p, idx) => {
                const price = Number(p);
                const epoch = Number(times[idx]);
                const digit = getDigit(price, pip);
                return { price, epoch, digit, pip_size: pip, tickId: `${marketId}_${epoch}_${price}`, outcome: null };
              }).slice(-MAX_TICKS);
              if (store.ticks.length) {
                const last = store.ticks[store.ticks.length - 1];
                store.price = last.price;
                store.digit = last.digit;
              }
              this._emit(marketId, null, store);
            } else if (d.msg_type === 'tick' && d.tick) {
              const t = d.tick;
              if (t.symbol && t.symbol !== marketId) return;
              const price = Number(t.quote);
              const epoch = Number(t.epoch);
              const pip = t.pip_size !== undefined ? Number(t.pip_size) : store.pipSize;
              const digit = getDigit(price, pip);
              const tickObj = {
                market: marketId,
                symbol: marketId,
                price,
                quote: price,
                epoch,
                digit,
                pip_size: pip,
                tickId: `${marketId}_${epoch}_${price}`,
                outcome: null
              };
              store.pipSize = pip;
              store.price = price;
              store.digit = digit;
              store.ticks.push(tickObj);
              if (store.ticks.length > MAX_TICKS) store.ticks.shift();
              this._emit(marketId, tickObj, store);
            }
          } catch (_) {}
        };

        ws.onclose = () => {
          if (this.sockets[marketId] === ws) {
            delete this.sockets[marketId];
            if (this.cache[marketId]) this.cache[marketId].connected = false;
            setTimeout(() => {
              if (window.MultiRealEngine && window.MultiRealEngine.needsMarket(marketId)) {
                this.subscribeMarket(marketId);
              }
            }, 2500);
          }
        };

        ws.onerror = () => {
          try { ws.close(); } catch (_) {}
        };
      } catch (_) {}
    },

    syncMarkets(neededMarkets) {
      const needed = new Set(neededMarkets || []);
      Object.keys(this.sockets).forEach(mkt => {
        if (!needed.has(mkt)) {
          try { this.sockets[mkt].close(); } catch (_) {}
          delete this.sockets[mkt];
        }
      });
      needed.forEach(mkt => this.subscribeMarket(mkt));
    },

    stopAll() {
      if (this._watchdogTimer) {
        clearInterval(this._watchdogTimer);
        this._watchdogTimer = null;
      }
      Object.keys(this.sockets).forEach(mkt => {
        try { this.sockets[mkt].close(); } catch (_) {}
        delete this.sockets[mkt];
      });
    },

    _emit(marketId, tickObj, store) {
      this.listeners.forEach(fn => {
        try { fn(marketId, tickObj, store); } catch (_) {}
      });
    }
  };

  // Avaliador fiel de regras Free-v2 / Híbridas
  function evalHybridFreeV2Script(script, ticks, pipSize) {
    if (!script || !Array.isArray(ticks) || !ticks.length) return null;
    if (typeof window.evalHybridFreeV2 === 'function') {
      try {
        return window.evalHybridFreeV2(script, ticks, pipSize);
      } catch (_) {}
    }
    const subMap = new Map();
    const subs = Array.isArray(script.subStrategies) ? script.subStrategies : [];
    for (const sub of subs) {
      if (!sub || !sub.id) continue;
      let res = false;
      if (sub.rule) res = evalVisualNode(sub.rule, ticks, pipSize);
      else if (sub.logic) res = evalVisualNode(sub.logic, ticks, pipSize);
      else if (Array.isArray(sub.rules)) {
        res = sub.op === 'OR'
          ? sub.rules.some(r => evalVisualNode(r, ticks, pipSize))
          : sub.rules.every(r => evalVisualNode(r, ticks, pipSize));
      }
      subMap.set(String(sub.id), Boolean(res));
    }
    const entryNode = script.entry;
    if (!entryNode) return null;
    const evalEntry = (node) => {
      if (!node) return false;
      if (node.subId !== undefined) return Boolean(subMap.get(String(node.subId)));
      if (node.op === 'AND') return (node.rules || []).every(evalEntry);
      if (node.op === 'OR') return (node.rules || []).some(evalEntry);
      if (node.op === 'NOT') return !evalEntry(node.rule || node.rules?.[0]);
      if (node.type) return evalVisualNode(node, ticks, pipSize);
      return false;
    };
    return Boolean(evalEntry(entryNode));
  }

  class MultiRealRobot {
    constructor(opts) {
      this.id = opts.id || ('mr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6));
      this.strategyId = opts.strategyId;
      this.strategy = JSON.parse(JSON.stringify(opts.strategy));
      this.market = opts.market || this.strategy.market || '1HZ100V';

      const dashRisk = typeof window.runtimeRisk === 'function' ? window.runtimeRisk() : null;
      const baseStake = Math.max(0.35, Number(opts.params?.stake ?? dashRisk?.stake ?? this.strategy.stake ?? 0.35));
      const baseMg = Number(opts.params?.mgFactor ?? dashRisk?.mg?.factor ?? 2);
      const baseStopWin = Number(opts.params?.stopWin ?? this.strategy.risk?.stopWin ?? 5);
      const baseStopLoss = Number(opts.params?.stopLoss ?? this.strategy.risk?.stopLoss ?? 5);
      const baseMaxStake = opts.params?.maxStake !== undefined
        ? Math.max(0, Number(opts.params.maxStake))
        : Math.max(0.35, Number(dashRisk?.maxStake ?? this.strategy.risk?.maxStake ?? 15));
      const rawPassedMgType = opts.params?.mgType || 'dashboard';
      const resolvedMgType = rawPassedMgType === 'strategy' ? 'dashboard' : rawPassedMgType;
      const rawMgStages = Math.round(Number(opts.params?.mgStages ?? 2));
      const resolvedStages = (Number.isFinite(rawMgStages) && rawMgStages >= 2) ? Math.min(20, rawMgStages) : 2;

      this.params = {
        stake: baseStake,
        mgType: resolvedMgType,
        mgStages: resolvedStages,
        mgFactor: Math.max(1.01, baseMg > 1 ? baseMg : 2),
        maxStake: baseMaxStake,
        stopWin: baseStopWin,
        stopLoss: baseStopLoss,
        cooldown: opts.params?.cooldown !== undefined ? Math.max(0, Number(opts.params.cooldown) || 0) : undefined,
        contractType: opts.params?.contractType || 'STRATEGY_DEFAULT',
        barrier: opts.params?.barrier !== undefined ? opts.params.barrier : (this.strategy.contract?.barrier ?? 1),
        duration: Math.max(1, Number(opts.params?.duration || this.strategy.contract?.duration || 1)),
        mgLibraryId: opts.params?.mgLibraryId || (resolvedMgType.startsWith('lib:') ? resolvedMgType.slice(4) : (resolvedMgType.startsWith('ai:') ? resolvedMgType.slice(3) : null))
      };

      this.ticks = [];
      this.pipSize = getMarketsDef().find(m => m.id === this.market)?.pip || 2;
      this.lastPrice = 0;
      this.lastDigit = null;

      this.running = Boolean(opts.autoStart);
      this.paused = false;
      this.status = this.running ? 'A ANALISAR' : 'PARADO';
      this.ops = 0;
      this.wins = 0;
      this.losses = 0;
      this.netProfit = 0;
      this.winStreak = 0;
      this.lossStreak = 0;
      this.maxWinStreak = 0;
      this.maxLossStreak = 0;
      this.universalMg = null;
      this.parceledMgr = null;
      this._initMartingaleEngine(opts.universalMgState || null, opts.parceledState || null);
      this.processedTradeIds = new Set(Array.isArray(opts.processedTradeIds) ? opts.processedTradeIds : []);
      this.lastSignal = 'A aguardar ticks...';
      this.lastResult = null;
      this.pendingContractId = null;
      this.isPlacing = false;
      this.lastTradeAtMs = 0;
      this._lastEvaluatedTickKey = null;
      this._lastPlacedTickKey = null;
      this.pendingTickOutcomes = [];
      this.history = [];
      this._sandbox = null;
      this._sandboxMarket = null;
    }

    _resolveUniversalMgConfig() {
      const um = window.UniversalMartingale;
      if (!um) return null;
      const t = String(this.params.mgType || 'dashboard');
      if (t === 'dashboard' || t === 'strategy') {
        const rr = typeof window.runtimeRisk === 'function' ? window.runtimeRisk() : null;
        if (rr?.mg && typeof um.resolveModeSelection === 'function') {
          return um.resolveModeSelection({
            mode: rr.mg.mode === 'strategy' ? 'dashboard' : (rr.mg.mode || 'dashboard'),
            strategy: this.strategy,
            libraryId: rr.mg.libraryId,
            aiMethodId: rr.mg.aiMethodId,
            dashboardConfig: rr.mg
          }).config;
        }
        return um.normalizeMethodConfig({ type: 'none' });
      }
      if (t === 'none') return um.normalizeMethodConfig({ type: 'none' });
      if (t.startsWith('lib:') || t.startsWith('ai:')) {
        const lid = t.startsWith('lib:') ? t.slice(4) : t.slice(3);
        const found = um.library.getById(lid);
        if (found) return found;
      }
      if (t === 'parcels' || t === 'parceled') {
        return um.normalizeMethodConfig({ id: `mr-parceled-${this.params.mgStages}`, name: `Parcelado ${this.params.mgStages} Etapas`, type: 'parceled', stages: this.params.mgStages, factor: this.params.mgFactor });
      }
      if (t === 'classic' || t === 'multiplier') {
        return um.normalizeMethodConfig({ id: 'mr-mult', name: `Multiplicador ${this.params.mgFactor}x`, type: 'multiplier', factor: this.params.mgFactor });
      }
      if (t === 'target_recovery') {
        return um.normalizeMethodConfig({ id: 'mr-target', name: 'Recuperação Exata', type: 'target_recovery', recoveryPct: 100 });
      }
      if (t === 'accumulated_recovery') {
        return um.normalizeMethodConfig({ id: 'mr-acc', name: 'Acumulado + Alvo', type: 'accumulated_recovery', recoveryPct: 100, targetProfitPct: 20 });
      }
      if (t === 'fibonacci') {
        return um.normalizeMethodConfig({ id: 'mr-fib', name: 'Fibonacci', type: 'fibonacci' });
      }
      if (t === 'anti') {
        return um.normalizeMethodConfig({ id: 'mr-anti', name: 'Anti-Martingale', type: 'anti', factor: this.params.mgFactor });
      }
      if (t === 'custom' || t === 'sequence') {
        return um.normalizeMethodConfig({ id: 'mr-seq', name: 'Sequência Personalizada', type: 'sequence', sequence: this.params.mgSequence || '1,2,3,5,8' });
      }
      if (t === 'custom_formula') {
        return um.normalizeMethodConfig({ id: 'mr-formula', name: 'Fórmula Personalizada', type: 'custom_formula', formula: this.params.mgFormula || 'baseStake' });
      }
      return um.normalizeMethodConfig({ type: 'none' });
    }

    _initMartingaleEngine(universalState = null, parceledState = null) {
      const um = window.UniversalMartingale;
      const t = String(this.params.mgType || 'dashboard');
      if (um) {
        const cfg = this._resolveUniversalMgConfig();
        const modeKey = t === 'none'
          ? 'none'
          : (t === 'dashboard' || t === 'strategy'
              ? 'dashboard'
              : (t.startsWith('ai:') ? 'ai' : 'library'));
        this.universalMg = new um.UniversalMartingaleInstance({
          instanceKey: `mr::${this.id}::${this.market}`,
          screen: 'multi-real',
          instanceId: this.id,
          market: this.market,
          mode: modeKey,
          baseStake: this.params.stake,
          maxStake: this.params.maxStake > 0 ? this.params.maxStake : 0,
          stopLoss: this.params.stopLoss,
          config: cfg,
          state: universalState || undefined
        });
        if (parceledState && cfg?.type === 'parceled' && this.universalMg._parceledMgr) {
          this.universalMg._parceledMgr.restoreState(parceledState);
          this.universalMg.syncFromParceled();
        }
        this.parceledMgr = this.universalMg._parceledMgr || null;
        this.currentStake = this.universalMg.getStake({ maxStake: this.params.maxStake > 0 ? this.params.maxStake : 0 });
        this.lossStreak = this.universalMg.lossStreak || 0;
      } else {
        this.universalMg = null;
        this.parceledMgr = (window.ParceledMartingaleManager && t === 'parcels')
          ? new window.ParceledMartingaleManager({
            baseStake: this.params.stake,
            stages: this.params.mgStages,
            maxStake: this.params.maxStake,
            state: parceledState || undefined
          })
          : null;
        this.currentStake = this.parceledMgr
          ? this.parceledMgr.getStake({ maxStake: this.params.maxStake })
          : this.params.stake;
        if (this.parceledMgr && parceledState) {
          this.lossStreak = this.parceledMgr.lossStreak;
        }
      }
    }

    getEffectiveContract() {
      const base = this.strategy.contract || { type: 'DIGITOVER', barrier: 1, duration: 1, duration_unit: 't' };
      const type = this.params.contractType && this.params.contractType !== 'STRATEGY_DEFAULT'
        ? String(this.params.contractType).toUpperCase()
        : String(base.type || 'DIGITOVER').toUpperCase();
      const duration = Math.max(1, Number(this.params.duration || base.duration || 1));
      const noBarrier = ['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'].includes(type);
      const barrier = noBarrier ? undefined : Number(this.params.barrier ?? base.barrier ?? 1);
      return {
        type,
        barrier,
        duration,
        duration_unit: base.duration_unit || 't'
      };
    }

    getWinRate() {
      return this.ops > 0 ? Math.round((this.wins / this.ops) * 100) : 0;
    }

    initSandbox(forceReset = false) {
      const code = this.strategy.code || this.strategy.script?.code;
      if (!code || !code.includes('onTick')) {
        this._sandbox = null;
        return null;
      }
      if (!this._sandbox || forceReset || this._sandboxMarket !== this.market) {
        if (typeof window.buildUnifiedStrategySandbox === 'function') {
          this._sandbox = window.buildUnifiedStrategySandbox(code, {
            name: this.strategy.name,
            market: this.market,
            isHybrid: isHybridStrat(this.strategy),
            stake: this.params.stake,
            maxStake: this.params.maxStake,
            stages: this.params.mgStages,
            forceParceled: this.params.mgType === 'parcels',
            isMgOverridden: () => true,
            hasOpenPosition: () => Boolean(this.isPlacing || this.pendingContractId)
          });
          this._sandboxMarket = this.market;
          if (typeof this._sandbox.onStart === 'function') {
            this._sandbox.onStart({
              market: this.market,
              markets: [this.market],
              parameters: {
                stake: this.params.stake,
                martingale: this.params.mgFactor,
                stages: this.params.mgStages
              },
              balance: Number(window.state?.auth?.activeAccount?.balance || 0),
              positions: [],
              recovery: this.parceledMgr ? this.parceledMgr.getSnapshot() : { recoveryActive: false, recoveryDebt: 0, recoveryWins: 0, recoveryStep: 0, stages: this.params.mgStages, currentStake: this.currentStake },
              session: { profit: this.netProfit, trades: this.ops, wins: this.wins, losses: this.losses }
            });
          }
        }
      }
      return this._sandbox;
    }

    stampOutcome(settlementOrEpoch, exitPrice, win, meta = {}) {
      const m = window.DerivTickOutcomeMatcher;
      const scope = `mr_${this.id}`;
      const settlement = (settlementOrEpoch && typeof settlementOrEpoch === 'object')
        ? settlementOrEpoch
        : { epoch: Number(settlementOrEpoch || 0), price: exitPrice };
      if (m) {
        const res = m.matchOrQueue({
          scope,
          sessionId: m.getSessionId(scope, this.market),
          contractId: meta.contractId || null,
          marketId: this.market,
          ticks: this.ticks,
          settlement,
          entryEpoch: Number(meta.entryEpoch || 0),
          win: Boolean(win),
          pendingQueue: this.pendingTickOutcomes,
          createIfMissing: true,
          pipSize: this.pipSize,
          maxTicks: MAX_TICKS,
          onUncertain: info => {
            if (typeof window.log === 'function') {
              window.log('WARN', `[MULTI-REAL] Tick de liquidação incerto (${info.reason}) #${meta.contractId || '—'} em ${this.market}.`);
            }
          }
        });
        return res;
      }

      const targetOutcome = win ? 'win' : 'loss';
      const targetEpoch = Number(settlement.epoch || 0);
      const targetPrice = settlement.price != null ? Number(settlement.price) : null;
      let match = null;
      for (let i = this.ticks.length - 1; i >= 0; i--) {
        const tk = this.ticks[i];
        if (settlement.tickId && tk.tickId === settlement.tickId) { match = tk; break; }
        if (targetEpoch > 0 && tk.epoch === targetEpoch && (targetPrice === null || Math.abs(tk.price - targetPrice) < 1e-6)) {
          match = tk; break;
        }
      }
      if (match) {
        match.outcome = targetOutcome;
      } else if (targetEpoch > 0) {
        this.pendingTickOutcomes.push({
          epoch: targetEpoch,
          price: targetPrice,
          marketId: this.market,
          contractId: meta.contractId || null,
          win: Boolean(win),
          outcome: targetOutcome,
          expiresAt: Date.now() + 15000
        });
      }
    }

    onHistorySync(store) {
      if (!store || !Array.isArray(store.ticks)) return;
      this.pipSize = store.pipSize;
      // Preservar outcomes já marcados apenas do mesmo mercado e tickId exato
      const existingByTickId = new Map();
      this.ticks.forEach(t => {
        if (t.outcome && (!t.market || t.market === this.market)) {
          existingByTickId.set(t.tickId, { outcome: t.outcome, outcomeContractId: t.outcomeContractId });
        }
      });
      this.ticks = store.ticks.map(t => {
        const prev = existingByTickId.get(t.tickId);
        return {
          ...t,
          market: this.market,
          outcome: prev?.outcome || t.outcome || null,
          outcomeContractId: prev?.outcomeContractId || t.outcomeContractId || null
        };
      });
      if (this.ticks.length) {
        const last = this.ticks[this.ticks.length - 1];
        this.lastPrice = last.price;
        this.lastDigit = last.digit;
      }
    }

    onTick(tickObj, store = {}) {
      this.pipSize = Number(store?.pipSize ?? tickObj?.pip_size ?? this.pipSize ?? 2) || 2;
      const numPrice = Number(tickObj?.price ?? tickObj?.quote ?? 0);
      const numDigit = (tickObj?.digit !== undefined && tickObj?.digit !== null)
        ? Number(tickObj.digit)
        : Number(numPrice.toFixed(this.pipSize).slice(-1));
      const cloned = {
        ...tickObj,
        price: numPrice,
        digit: numDigit,
        market: tickObj?.market || this.market,
        outcome: null
      };

      const m = window.DerivTickOutcomeMatcher;
      if (m) {
        const scope = `mr_${this.id}`;
        m.applyPendingToTick({
          scope,
          sessionId: m.getSessionId(scope, this.market),
          marketId: this.market,
          tick: cloned,
          pendingQueue: this.pendingTickOutcomes
        });
      } else if (this.pendingTickOutcomes.length) {
        const now = Date.now();
        this.pendingTickOutcomes = this.pendingTickOutcomes.filter(p => p.expiresAt > now && (!p.marketId || p.marketId === this.market));
        const idx = this.pendingTickOutcomes.findIndex(p =>
          (p.tickId && cloned.tickId && p.tickId === cloned.tickId) ||
          (p.epoch > 0 && p.epoch === cloned.epoch && (p.price == null || Math.abs(p.price - cloned.price) < 1e-6))
        );
        if (idx >= 0) {
          cloned.outcome = this.pendingTickOutcomes[idx].outcome;
          this.pendingTickOutcomes.splice(idx, 1);
        }
      }

      if (m && typeof m.upsertIncomingTick === 'function') {
        m.upsertIncomingTick(this.ticks, cloned, MAX_TICKS);
      } else {
        const dup = this.ticks.findLast?.(x => x && ((x.tickId && cloned.tickId && x.tickId === cloned.tickId) || (x.epoch === cloned.epoch && Math.abs(x.price - cloned.price) < 1e-6)));
        if (dup) {
          if (!dup.outcome && cloned.outcome) dup.outcome = cloned.outcome;
        } else {
          this.ticks.push(cloned);
          if (this.ticks.length > MAX_TICKS) this.ticks.shift();
        }
      }
      this.lastPrice = cloned.price;
      this.lastDigit = cloned.digit;

      if (!this.running || this.paused) return null;
      const tickKey = cloned.tickId || `${this.market}_${cloned.epoch}_${cloned.price}`;
      if (this._lastEvaluatedTickKey === tickKey) return null;
      this._lastEvaluatedTickKey = tickKey;

      if (this.isPlacing || this.pendingContractId) {
        this.status = 'OPERANDO';
        return null;
      }

      // Stop checks
      if (this.params.stopWin > 0 && this.netProfit >= this.params.stopWin) {
        this.running = false;
        this.status = 'STOP WIN';
        this.lastSignal = `Meta Stop Win atingida (+$${this.netProfit.toFixed(2)})`;
        return null;
      }
      if (this.params.stopLoss > 0 && this.netProfit <= -Math.abs(this.params.stopLoss)) {
        this.running = false;
        this.status = 'STOP LOSS';
        this.lastSignal = `Limite Stop Loss atingido (-$${Math.abs(this.netProfit).toFixed(2)})`;
        return null;
      }

      // Respeita cooldown real da estratégia/parâmetro (sem piso artificial de 2s)
      const globalCdEnabled = window.HybridStrategyEngine ? window.HybridStrategyEngine.cooldownEnabled !== false : true;
      const rawCd = this.params.cooldown !== undefined ? Number(this.params.cooldown) : Number(this.strategy.cooldown ?? 0);
      const cooldownSec = (!globalCdEnabled && this.params.cooldown === undefined) ? 0 : Math.max(0, Number.isFinite(rawCd) ? rawCd : 0);
      if (cooldownSec > 0 && this.lastTradeAtMs && (Date.now() - this.lastTradeAtMs) < cooldownSec * 1000) {
        return null;
      }

      if (this.ticks.length < 10) {
        this.status = 'A ANALISAR';
        this.lastSignal = `A recolher ticks (${this.ticks.length}/10)...`;
        return null;
      }

      // Avalia entrada fiel da estratégia
      const effectiveContract = this.getEffectiveContract();
      const sb = this.initSandbox();
      let signalOrder = null;
      const maxStakeLimit = this.params.maxStake > 0 ? this.params.maxStake : Infinity;
      const activeRecSnap = this.universalMg
        ? this.universalMg.getSnapshot()
        : (this.parceledMgr ? this.parceledMgr.getSnapshot() : { recoveryActive: false, recoveryDebt: 0, recoveryWins: 0, recoveryStep: 0, stages: this.params.mgStages, currentStake: this.currentStake });

      if (sb) {
        try {
          if (sb.isPaused && sb.isPaused()) {
            this.status = 'PAUSADO';
            this.lastSignal = `Pausa interna (${sb.getPauseSeconds()}s)`;
            return null;
          }
          const recent25 = this.ticks.slice(-25);
          const counts = new Array(10).fill(0);
          recent25.forEach(tk => counts[tk.digit]++);
          const total = Math.max(1, recent25.length);
          const digitPercentages = counts.map(c => Number(((c / total) * 100).toFixed(2)));
          const lastDigits = recent25.map(tk => tk.digit);

          const ctx = {
            market: this.market,
            markets: [this.market],
            tickInterval: recent25.length,
            digitPercentages,
            digitFrequencies: digitPercentages,
            analysis: {
              market: this.market,
              tickInterval: recent25.length,
              ticks: recent25,
              digitFrequencies: digitPercentages,
              digitPercentages,
              lastDigits
            },
            ticks: recent25,
            lastDigits,
            balance: Number(window.state?.auth?.activeAccount?.balance || 0),
            parameters: {
              stake: this.params.stake,
              martingale: this.params.mgFactor,
              stages: this.params.mgStages
            },
            recovery: activeRecSnap,
            positions: [],
            session: { profit: this.netProfit, trades: this.ops, wins: this.wins, losses: this.losses }
          };

          if (isHybridStrat(this.strategy)) {
            ctx.graphs = {
              1: {
                index: 1,
                graphIndex: 0,
                market: this.market,
                short: this.market,
                price: this.lastPrice,
                lastDigit: this.lastDigit,
                ticks: recent25,
                stake: this.currentStake,
                digitAnalysis: {
                  counts,
                  percentages: digitPercentages
                }
              }
            };
          }

          sb.clearOrders();
          sb.onTick(cloned, ctx);
          const orders = sb.getOrders();
          if (orders && orders.length) {
            const o = orders[0];
            const cType = this.params.contractType !== 'STRATEGY_DEFAULT'
              ? effectiveContract.type
              : String(o.contract_type || effectiveContract.type).toUpperCase();
            const cBar = ['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'].includes(cType)
              ? undefined
              : (this.params.contractType !== 'STRATEGY_DEFAULT' ? effectiveContract.barrier : (o.barrier ?? effectiveContract.barrier));
            const cDurUnit = o.duration_unit || effectiveContract.duration_unit || 't';
            const rawDur = Math.max(1, Number(o.duration || effectiveContract.duration || 1));
            const cDur = (['CALL', 'PUT'].includes(cType) && cDurUnit === 't') ? Math.max(5, rawDur) : rawDur;

            const ratio = resolvePayoutRatioLocal(this.strategy, this.market, { type: cType, barrier: cBar, duration: cDur });
            const availBal = Number(window.state?.auth?.activeAccount?.balance || 0);
            let orderStake = this.currentStake;
            if (this.universalMg) {
              const guard = this.universalMg.validateNextTrade({
                balance: availBal > 0 ? availBal : null,
                payoutRatio: ratio,
                maxStake: this.params.maxStake > 0 ? this.params.maxStake : 0
              });
              if (!guard.allowed) {
                this.running = false;
                this.status = 'PROTEÇÃO MG';
                this.lastSignal = guard.reason || 'Bloqueado pela proteção de Martingale';
                return null;
              }
              orderStake = guard.stake;
            }

            signalOrder = {
              tickKey,
              contract: {
                type: cType,
                barrier: cBar,
                duration: cDur,
                duration_unit: cDurUnit
              },
              payoutRatio: ratio,
              stake: Math.min(maxStakeLimit, Math.max(0.35, orderStake)),
              reason: `Sinal JS em ${this.market} (Dígito ${cloned.digit})`
            };
          }
        } catch (err) {
          this.lastSignal = `Erro JS: ${err.message}`;
          return null;
        }
      } else {
        // Avaliação estrita das regras reais da estratégia (sem fallback genérico)
        let hit = false;
        let hasValidRule = false;
        let matchReason = `Condição confirmada em ${this.market} (Dígito ${cloned.digit})`;
        const logic = this.strategy.logic || this.strategy.entry;

        if (this.strategy.hybrid?.script) {
          hasValidRule = true;
          hit = Boolean(evalHybridFreeV2Script(this.strategy.hybrid.script, this.ticks, this.pipSize));
          matchReason = `Script Híbrido v2 em ${this.market} (Dígito ${cloned.digit})`;
        } else if (Array.isArray(this.strategy.hybrid?.strategies) && this.strategy.hybrid.strategies.length) {
          hasValidRule = true;
          const childIds = this.strategy.hybrid.strategies.map(x => typeof x === 'string' ? x : x?.id).filter(Boolean);
          const libList = Array.isArray(window.state?.strategies) ? window.state.strategies : [];
          const subResults = [];
          for (const cid of childIds) {
            const subS = libList.find(s => String(s.id) === String(cid));
            if (!subS) continue;
            const subLogic = subS.logic || subS.entry;
            if (subLogic?.type === 'percent_guard') {
              const recent = this.ticks.slice(-(Number(subLogic.window) || 25));
              const counts = new Array(10).fill(0);
              recent.forEach(tk => counts[tk.digit]++);
              const pct = counts.map(c => (c / Math.max(1, recent.length)) * 100);
              const digits = Array.isArray(subLogic.digits) && subLogic.digits.length
                ? subLogic.digits
                : (typeof window.contractRelevantDigits === 'function' ? window.contractRelevantDigits(subS.contract || effectiveContract) : [0, 1]);
              const thr = Number(subLogic.threshold ?? 10);
              const tests = digits.map(d => subLogic.mode === 'above' ? pct[d] > thr : pct[d] < thr);
              subResults.push(subLogic.require === 'any' ? tests.some(Boolean) : tests.every(Boolean));
            } else if (subLogic) {
              subResults.push(evalVisualNode(subLogic, this.ticks, this.pipSize));
            }
          }
          if (subResults.length) {
            const cMode = this.strategy.hybrid.combineMode || 'majority';
            const positives = subResults.filter(Boolean).length;
            hit = cMode === 'all'
              ? positives === subResults.length
              : (cMode === 'any' ? positives >= 1 : positives >= Math.ceil(subResults.length / 2));
            matchReason = `Combinação Híbrida (${positives}/${subResults.length}) em ${this.market}`;
          }
        } else if (logic?.type === 'percent_guard') {
          hasValidRule = true;
          const recent = this.ticks.slice(-(Number(logic.window) || 25));
          const counts = new Array(10).fill(0);
          recent.forEach(tk => counts[tk.digit]++);
          const pct = counts.map(c => (c / Math.max(1, recent.length)) * 100);
          const digits = Array.isArray(logic.digits) && logic.digits.length
            ? logic.digits
            : (typeof window.contractRelevantDigits === 'function' ? window.contractRelevantDigits(effectiveContract) : [0, 1]);
          const threshold = Number(logic.threshold ?? 10);
          const tests = digits.map(d => logic.mode === 'above' ? pct[d] > threshold : pct[d] < threshold);
          hit = logic.require === 'any' ? tests.some(Boolean) : tests.every(Boolean);
        } else if (logic?.type === 'price_move') {
          hasValidRule = true;
          const n = Math.max(1, Number(logic.window) || 3);
          if (this.ticks.length > n) {
            const a = this.ticks[this.ticks.length - 1 - n].price;
            const b = cloned.price;
            const ch = ((b - a) / Math.abs(a || 1)) * 100;
            hit = effectiveContract.type === 'CALL' ? ch >= Number(logic.threshold || 0) : ch <= -Number(logic.threshold || 0);
          }
        } else if (logic && (logic.type || logic.op)) {
          hasValidRule = true;
          hit = evalVisualNode(logic, this.ticks, this.pipSize);
        } else if (this.strategy.decisionMode) {
          hasValidRule = true;
          const dm = this.strategy.decisionMode;
          const recent = this.ticks.slice(-(Number(dm.window) || 25));
          const minWin = Number(dm.minWinPct ?? 55);
          if (typeof window.ScannerModules?.evalHybridDecisionMode === 'function') {
            hit = Boolean(window.ScannerModules.evalHybridDecisionMode(dm, recent, effectiveContract));
          } else {
            const counts = new Array(10).fill(0);
            recent.forEach(tk => counts[tk.digit]++);
            let winTicks = 0;
            if (effectiveContract.type === 'DIGITOVER') {
              for (let d = Number(effectiveContract.barrier ?? 1) + 1; d <= 9; d++) winTicks += counts[d];
            } else if (effectiveContract.type === 'DIGITUNDER') {
              for (let d = 0; d < Number(effectiveContract.barrier ?? 7); d++) winTicks += counts[d];
            } else if (effectiveContract.type === 'DIGITEVEN') {
              for (let d = 0; d <= 9; d += 2) winTicks += counts[d];
            } else if (effectiveContract.type === 'DIGITODD') {
              for (let d = 1; d <= 9; d += 2) winTicks += counts[d];
            } else if (effectiveContract.type === 'DIGITMATCH') {
              winTicks = counts[Number(effectiveContract.barrier ?? 0)] || 0;
            } else if (effectiveContract.type === 'DIGITDIFF') {
              winTicks = recent.length - (counts[Number(effectiveContract.barrier ?? 0)] || 0);
            }
            hit = recent.length >= 10 && ((winTicks / Math.max(1, recent.length)) * 100 >= minWin);
          }
          matchReason = `Modo decisão (${minWin}%) em ${this.market}`;
        }

        if (!hasValidRule) {
          this.status = 'A ANALISAR';
          this.lastSignal = 'Estratégia sem regra de entrada configurada';
          return null;
        }

        if (hit) {
          const ratio = resolvePayoutRatioLocal(this.strategy, this.market, effectiveContract);
          const availBal = Number(window.state?.auth?.activeAccount?.balance || 0);
          let calcStake = this.currentStake;
          if (this.universalMg) {
            const guard = this.universalMg.validateNextTrade({
              balance: availBal > 0 ? availBal : null,
              payoutRatio: ratio,
              maxStake: this.params.maxStake > 0 ? this.params.maxStake : 0
            });
            if (!guard.allowed) {
              this.running = false;
              this.status = 'PROTEÇÃO MG';
              this.lastSignal = guard.reason || 'Bloqueado pela proteção de Martingale';
              return null;
            }
            calcStake = guard.stake;
          }
          signalOrder = {
            tickKey,
            contract: effectiveContract,
            payoutRatio: ratio,
            stake: Math.min(maxStakeLimit, Math.max(0.35, calcStake)),
            reason: matchReason
          };
        }
      }

      if (!signalOrder) {
        this.status = 'A ANALISAR';
        return null;
      }

      this.lastSignal = signalOrder.reason;
      this.status = 'OPERANDO';
      return signalOrder;
    }

    onTradeSettled(res) {
      this.pendingContractId = null;
      this.isPlacing = false;
      const cid = res.contractId != null && res.contractId !== '' ? String(res.contractId) : null;
      if (cid && this.processedTradeIds.has(cid)) {
        return;
      }
      if (cid) {
        this.processedTradeIds.add(cid);
        if (this.processedTradeIds.size > 300) {
          const oldest = this.processedTradeIds.values().next().value;
          this.processedTradeIds.delete(oldest);
        }
      }

      this.ops++;
      this.netProfit = +(this.netProfit + res.profit).toFixed(2);
      if (res.win) {
        this.wins++;
        this.winStreak++;
        this.lossStreak = 0;
        if (this.winStreak > this.maxWinStreak) this.maxWinStreak = this.winStreak;
      } else {
        this.losses++;
        this.lossStreak++;
        this.winStreak = 0;
        if (this.lossStreak > this.maxLossStreak) this.maxLossStreak = this.lossStreak;
      }

      const settledRatio = (Number(res.stake) > 0 && Number(res.payout) > Number(res.stake))
        ? +(Number(res.payout) / Number(res.stake)).toFixed(4)
        : resolvePayoutRatioLocal(this.strategy, this.market, res.contract || {
            type: this.params.contractType !== 'STRATEGY_DEFAULT' ? this.params.contractType : (this.strategy.contract?.type || 'DIGITOVER'),
            barrier: this.params.barrier ?? this.strategy.contract?.barrier,
            duration: this.params.duration ?? this.strategy.contract?.duration
          });

      if (this.universalMg) {
        const snap = this.universalMg.recordTrade({
          tradeId: cid,
          win: Boolean(res.win),
          stake: Number(res.stake || this.currentStake),
          profit: Number(res.profit || 0),
          payout: Number(res.payout || 0),
          expectedPayout: Number(res.expectedPayout || 0),
          payoutRatio: settledRatio,
          contractType: res.contract?.type,
          market: this.market,
          volatility: this.market
        }, {
          maxStake: this.params.maxStake > 0 ? this.params.maxStake : 0,
          payoutRatio: settledRatio,
          balance: Number(window.state?.auth?.activeAccount?.balance || 0)
        });
        this.currentStake = snap.currentStake;
        this.lossStreak = snap.lossStreak;
        this.parceledMgr = this.universalMg._parceledMgr || null;
      } else {
        this.currentStake = this.params.stake;
      }

      this.lastResult = {
        win: res.win,
        profit: res.profit,
        stake: res.stake,
        time: new Date().toLocaleTimeString()
      };
      this.history.unshift({
        time: this.lastResult.time,
        market: this.market,
        contract: formatContract(res.contract),
        stake: res.stake,
        profit: res.profit,
        win: res.win,
        contractId: res.contractId
      });
      if (this.history.length > 60) this.history.pop();

      if (window.TradeSoundEngine) {
        window.TradeSoundEngine.notifyResult({
          tradeId: cid || `mr_${this.id}_${this.ops}_${Date.now()}`,
          win: Boolean(res.win),
          profit: Number(res.profit || 0),
          settled: true
        });
      }

      this.stampOutcome(
        res.settlement || { epoch: res.exitEpoch, price: res.exitPrice },
        res.exitPrice,
        res.win,
        { contractId: res.contractId, entryEpoch: res.entryEpoch }
      );

      if (this._sandbox && typeof this._sandbox.onTrade === 'function') {
        try {
          this._sandbox.onTrade({
            contractId: res.contractId,
            market: this.market,
            profit: res.profit,
            win: res.win,
            payout: res.payout,
            stake: res.stake,
            contract: res.contract
          }, {
            market: this.market,
            balance: Number(window.state?.auth?.activeAccount?.balance || 0),
            parameters: { stake: this.params.stake, martingale: this.params.mgFactor, stages: this.params.mgStages },
            recovery: this.universalMg ? this.universalMg.getSnapshot() : (this.parceledMgr ? this.parceledMgr.getSnapshot() : undefined)
          });
        } catch (_) {}
      }

      if (this.params.stopWin > 0 && this.netProfit >= this.params.stopWin) {
        this.running = false;
        this.status = 'STOP WIN';
        this.lastSignal = `Meta Stop Win atingida (+$${this.netProfit.toFixed(2)})`;
      } else if (this.params.stopLoss > 0 && this.netProfit <= -Math.abs(this.params.stopLoss)) {
        this.running = false;
        this.status = 'STOP LOSS';
        this.lastSignal = `Limite Stop Loss atingido (-$${Math.abs(this.netProfit).toFixed(2)})`;
      } else {
        this.status = this.running ? (this.paused ? 'PAUSADO' : 'A ANALISAR') : 'PARADO';
      }
    }

    exportState() {
      return {
        id: this.id,
        strategyId: this.strategyId,
        strategy: this.strategy,
        market: this.market,
        params: this.params,
        universalMgState: this.universalMg ? this.universalMg.exportState() : null,
        parceledState: this.parceledMgr ? this.parceledMgr.exportState() : null,
        processedTradeIds: Array.from(this.processedTradeIds).slice(-300),
        ops: this.ops,
        wins: this.wins,
        losses: this.losses,
        netProfit: this.netProfit,
        maxWinStreak: this.maxWinStreak,
        maxLossStreak: this.maxLossStreak,
        history: this.history.slice(0, 30)
      };
    }
  }

  const MultiRealEngine = {
    robots: [],
    activeContracts: {}, // contractId -> { robotId, contract, stake, market }
    volFilter: 'ALL',
    pickerMode: 'add',
    replaceTargetId: null,
    editingParamsId: null,
    maxConcurrentOps: 0, // 0 = ilimitado (até 10 em paralelo); >0 impõe teto global síncrono
    generalHistory: [],
    _renderTimer: null,
    _initialized: false,

    flushRender() {
      if (this._renderTimer) {
        clearTimeout(this._renderTimer);
        this._renderTimer = null;
      }
      this.renderAll();
    },

    init(savedData) {
      if (!this._initialized) {
        this._initialized = true;
        MultiRealMarketHub.listeners.add((mkt, tickObj, store) => this._onHubTick(mkt, tickObj, store));
        if (window.UniversalMartingale?.library?.subscribe) {
          window.UniversalMartingale.library.subscribe(() => {
            this._syncMgModalOptions();
            this.renderRobotCards();
          });
        }
        if (!this._contractWatchdogTimer) {
          this._contractWatchdogTimer = setInterval(() => this._reconcileStalledOrders(), 6000);
        }
      }

      this.robots = [];
      this.activeContracts = {};
      if (savedData && Array.isArray(savedData.robots)) {
        savedData.robots.slice(0, MAX_ROBOTS).forEach(r => {
          const liveStrat = (window.state?.strategies || []).find(s => s.id === r.strategyId) || r.strategy;
          if (!liveStrat) return;
          const robot = new MultiRealRobot({
            id: r.id,
            strategyId: r.strategyId,
            strategy: liveStrat,
            market: r.market,
            params: r.params,
            universalMgState: r.universalMgState || null,
            parceledState: r.parceledState || null,
            processedTradeIds: r.processedTradeIds || [],
            autoStart: false
          });
          robot.ops = Number(r.ops || 0);
          robot.wins = Number(r.wins || 0);
          robot.losses = Number(r.losses || 0);
          robot.netProfit = Number(r.netProfit || 0);
          robot.maxWinStreak = Number(r.maxWinStreak || 0);
          robot.maxLossStreak = Number(r.maxLossStreak || 0);
          robot.history = Array.isArray(r.history) ? r.history : [];
          if (window.DerivTickOutcomeMatcher) {
            window.DerivTickOutcomeMatcher.resetSession(`mr_${robot.id}`, robot.market);
          }
          this.robots.push(robot);
        });
      }
      this.generalHistory = Array.isArray(savedData?.generalHistory) ? savedData.generalHistory : [];
      this.populateFilterOptions();
      this.renderAll();
    },

    needsMarket(marketId) {
      return this.robots.some(r => r.market === marketId);
    },

    onScreenActivated() {
      this.populateFilterOptions();
      MultiRealMarketHub.syncMarkets(this.robots.map(r => r.market));
      this.robots.forEach(r => {
        const store = MultiRealMarketHub.cache[r.market];
        if (store && store.ticks.length && !r.ticks.length) {
          r.onHistorySync(store);
        }
      });
      this.renderAll();
    },

    hasContract(contractId) {
      return Boolean(contractId && this.activeContracts[contractId]);
    },

    getInFlightCount() {
      const placing = this.robots.filter(r => r.isPlacing).length;
      return placing + Object.keys(this.activeContracts).length;
    },

    _onHubTick(marketId, tickObj, store) {
      let touched = false;
      this.robots.forEach(r => {
        if (r.market !== marketId) return;
        touched = true;
        if (!tickObj) {
          r.onHistorySync(store);
        } else {
          const order = r.onTick(tickObj, store);
          if (order) {
            this.executeRealOrderForRobot(r, order);
          }
        }
      });
      if (touched) {
        this.scheduleRender();
      }
    },

    async executeRealOrderForRobot(robot, order) {
      if (!robot || !robot.running || robot.paused) return;
      if (robot.isPlacing || robot.pendingContractId) return;
      if (order?.tickKey && robot._lastPlacedTickKey === order.tickKey) return;
      if (this.maxConcurrentOps > 0 && this.getInFlightCount() >= this.maxConcurrentOps) return;

      // Reserva síncrona imediata antes de qualquer await para impedir compras duplicadas
      robot.isPlacing = true;
      robot._placingStartedAt = Date.now();
      if (order?.tickKey) robot._lastPlacedTickKey = order.tickKey;

      if (window.AuthSystem && typeof window.AuthSystem.isApiAllowed === 'function' && !window.AuthSystem.isApiAllowed()) {
        robot.isPlacing = false;
        robot.running = false;
        robot.status = 'BLOQUEADO (<18)';
        robot.lastSignal = 'Operações reais bloqueadas para menores de 18 anos.';
        this.flushRender();
        return;
      }

      const authWs = window.state?.authWs;
      const activeAcc = window.state?.auth?.activeAccount;
      if (!window.state?.auth || window.state.auth.status !== 'connected' || !authWs || authWs.readyState !== 1 || !activeAcc) {
        robot.isPlacing = false;
        robot.running = false;
        robot.status = 'SEM API DERIV';
        robot.lastSignal = 'Conecte o seu token Deriv na aba API / Conta.';
        if (typeof window.toast === 'function') window.toast('⚠ Conecte sua conta Deriv para operar no Multi-Real.');
        this.flushRender();
        return;
      }

      const stake = Math.max(0.35, Number(order.stake || robot.currentStake || 0.35));
      if (stake > Number(activeAcc.balance || 0)) {
        robot.isPlacing = false;
        robot.running = false;
        robot.status = 'SALDO INSUF.';
        robot.lastSignal = `Saldo insuficiente ($${Number(activeAcc.balance || 0).toFixed(2)}) para stake $${stake.toFixed(2)}`;
        this.flushRender();
        return;
      }

      robot.lastTradeAtMs = Date.now();
      robot.status = 'A ENVIAR ORDEM';
      this.flushRender();

      try {
        const contract = order.contract;
        const propReqId = window.state.req++;
        const durUnit = contract.duration_unit || 't';
        const rawDur = Math.max(1, Number(contract.duration || 1));
        const safeDur = (['CALL', 'PUT'].includes(contract.type) && durUnit === 't') ? Math.max(5, rawDur) : rawDur;
        const payload = {
          proposal: 1,
          amount: stake,
          basis: 'stake',
          contract_type: contract.type,
          currency: activeAcc.currency || 'USD',
          duration: safeDur,
          duration_unit: durUnit,
          underlying_symbol: robot.market,
          req_id: propReqId
        };
        if (['DIGITDIFF', 'DIGITMATCH', 'DIGITOVER', 'DIGITUNDER'].includes(contract.type)) {
          payload.barrier = String(contract.barrier ?? 1);
        }

        const sendProposalOnce = async (reqAmount) => {
          const propReqId = window.state.req++;
          const reqPayload = { ...payload, amount: reqAmount, req_id: propReqId };
          return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              if (window.state?.proposalWaiters) delete window.state.proposalWaiters[propReqId];
              reject(new Error('Timeout proposta Deriv'));
            }, 10000);
            window.state.proposalWaiters = window.state.proposalWaiters || {};
            window.state.proposalWaiters[propReqId] = {
              resolve: v => { clearTimeout(timer); delete window.state.proposalWaiters[propReqId]; resolve(v); },
              reject: e => { clearTimeout(timer); delete window.state.proposalWaiters[propReqId]; reject(e); }
            };
            authWs.send(JSON.stringify(reqPayload));
          });
        };

        let proposal = await sendProposalOnce(stake);
        let finalStake = stake;

        // Recalcula stake dinâmica com base no payout real da cotação Deriv (sem loop infinito)
        if (robot.universalMg && robot.universalMg.recoveryActive && Number(proposal?.payout || 0) > finalStake) {
          const liveRatio = Number(proposal.payout) / Math.max(0.01, Number(proposal.ask_price || finalStake));
          const guardQuote = robot.universalMg.validateNextTrade({
            payoutRatio: liveRatio,
            maxStake: robot.params.maxStake > 0 ? robot.params.maxStake : 0,
            balance: Number(activeAcc.balance || 0)
          });
          if (!guardQuote.allowed) {
            robot.isPlacing = false;
            robot.running = false;
            robot.status = 'PROTEÇÃO MG';
            robot.lastSignal = guardQuote.reason;
            this.flushRender();
            return;
          }
          if (Math.abs(guardQuote.stake - finalStake) >= 0.02) {
            finalStake = guardQuote.stake;
            proposal = await sendProposalOnce(finalStake);
          }
        }

        if (!robot.running) {
          robot.isPlacing = false;
          robot.status = 'PARADO';
          this.scheduleRender();
          return;
        }

        const buyReqId = window.state.req++;
        const buyRes = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (window.state?.buyWaiters) delete window.state.buyWaiters[buyReqId];
            reject(new Error('Timeout compra Deriv'));
          }, 12000);
          window.state.buyWaiters = window.state.buyWaiters || {};
          window.state.buyWaiters[buyReqId] = {
            resolve: v => { clearTimeout(timer); delete window.state.buyWaiters[buyReqId]; resolve(v); },
            reject: e => { clearTimeout(timer); delete window.state.buyWaiters[buyReqId]; reject(e); }
          };
          const askPrice = Number(proposal.ask_price || finalStake);
          authWs.send(JSON.stringify({
            buy: proposal.id,
            price: +Math.max(askPrice, askPrice * 1.03).toFixed(2),
            req_id: buyReqId
          }));
        });

        const contractId = buyRes.contract_id;
        const paidStake = Number(buyRes.buy_price || finalStake);
        if (buyRes.balance_after !== undefined) {
          activeAcc.balance = Number(buyRes.balance_after);
          if (typeof window.renderAccountCardUI === 'function') window.renderAccountCardUI();
        }

        robot.isPlacing = false;
        robot._placingStartedAt = 0;
        robot.pendingContractId = contractId;
        robot.status = 'OPERANDO';

        this.activeContracts[contractId] = {
          robotId: robot.id,
          market: robot.market,
          contract,
          stake: paidStake,
          expectedPayout: Number(proposal?.payout || 0),
          entryEpoch: Number(buyRes.start_time || robot.ticks.at(-1)?.epoch || 0),
          openedAt: Date.now()
        };

        authWs.send(JSON.stringify({
          proposal_open_contract: 1,
          contract_id: contractId,
          subscribe: 1,
          req_id: window.state.req++
        }));

        if (typeof window.log === 'function') {
          window.log('TRADE', `[MULTI-REAL] ${robot.strategy.name} (${robot.market}) · Compra #${contractId} · ${formatContract(contract)} · Stake $${paidStake.toFixed(2)}`);
        }
        this.flushRender();
      } catch (err) {
        robot.isPlacing = false;
        robot.pendingContractId = null;
        robot.status = robot.running ? 'A ANALISAR' : 'PARADO';
        robot.lastSignal = `Erro ordem: ${err.message || err}`;
        if (typeof window.log === 'function') {
          window.log('ERROR', `[MULTI-REAL] ${robot.strategy.name}: ${err.message || err}`);
        }
        this.flushRender();
      }
    },

    handleOpenContract(poc) {
      if (!poc || !poc.contract_id) return;
      const meta = this.activeContracts[poc.contract_id];
      if (!meta) return;
      const isFinished = poc.is_sold === 1 || ['won', 'lost'].includes(poc.status);
      if (!isFinished) return;

      delete this.activeContracts[poc.contract_id];
      const robot = this.robots.find(r => r.id === meta.robotId);
      const win = poc.status === 'won' || Number(poc.profit) > 0;
      const profit = Number(poc.profit || 0);
      const payout = Number(poc.payout || (win ? meta.stake + profit : 0));
      const hint = window.DerivTickOutcomeMatcher
        ? window.DerivTickOutcomeMatcher.extractSettlementHint(poc)
        : {
            epoch: poc.exit_tick_time ? Number(poc.exit_tick_time) : 0,
            price: poc.exit_tick !== undefined ? Number(poc.exit_tick) : null
          };

      if (window.state?.auth?.activeAccount) {
        if (poc.balance_after !== undefined) {
          window.state.auth.activeAccount.balance = Number(poc.balance_after);
        } else if (win && (!window.state?.authWs || window.state.authWs.readyState !== 1)) {
          window.state.auth.activeAccount.balance = +(Number(window.state.auth.activeAccount.balance || 0) + payout).toFixed(2);
        }
        if (typeof window.renderAccountCardUI === 'function') window.renderAccountCardUI();
        if (typeof window.updateStats === 'function') window.updateStats();
      }

      if (robot) {
        robot.onTradeSettled({
          win,
          profit,
          payout,
          expectedPayout: meta.expectedPayout || payout,
          stake: meta.stake,
          contract: meta.contract,
          contractId: poc.contract_id,
          entryEpoch: Number(poc.entry_tick_time || meta.entryEpoch || 0),
          settlement: hint,
          exitEpoch: hint.epoch,
          exitPrice: hint.price
        });

        this.generalHistory.unshift({
          time: new Date().toLocaleTimeString(),
          strategyName: robot.strategy.name,
          market: robot.market,
          contract: formatContract(meta.contract),
          stake: meta.stake,
          profit,
          win,
          contractId: poc.contract_id
        });
        if (this.generalHistory.length > 120) this.generalHistory.pop();
      }

      try {
        const ws = (window.state?.authWs?.readyState === 1) ? window.state.authWs : null;
        if (ws) {
          if (poc.id) ws.send(JSON.stringify({ forget: poc.id, req_id: window.state.req++ }));
          ws.send(JSON.stringify({ balance: 1, req_id: window.state.req++ }));
        }
      } catch (_) {}

      this._persist();
      this.flushRender();
    },

    _persist() {
      if (!window.state) return;
      window.state.multiReal = this.exportState();
      if (typeof window.saveState === 'function') window.saveState();
    },

    exportState() {
      return {
        robots: this.robots.map(r => r.exportState()),
        generalHistory: this.generalHistory.slice(0, 120)
      };
    },

    _reconcileStalledOrders() {
      const now = Date.now();
      this.robots.forEach((r) => {
        if (r.isPlacing && r._placingStartedAt && (now - r._placingStartedAt > 20000)) {
          r.isPlacing = false;
          r._placingStartedAt = 0;
          r.status = r.running ? 'A ANALISAR' : 'PARADO';
        }
      });
      const entries = Object.entries(this.activeContracts || {});
      if (!entries.length) return;
      const gw = window.DerivCentralExecutionGateway;
      const wsReady = window.state?.authWs?.readyState === 1;
      if (!wsReady || !gw || typeof gw.fetchOpenContractOnce !== 'function') return;
      entries.forEach(([cid, meta]) => {
        if (meta && meta.openedAt && (now - meta.openedAt > 18000) && (!meta._lastPollAt || now - meta._lastPollAt > 8000)) {
          meta._lastPollAt = now;
          gw.fetchOpenContractOnce(cid).then((poc) => {
            if (poc && (poc.is_sold === 1 || ['won', 'lost'].includes(poc.status))) {
              this.handleOpenContract(poc);
            }
          }).catch(() => {});
        }
      });
    },

    _buildMgSelectOptions() {
      const um = window.UniversalMartingale;
      const libs = um?.library ? um.library.getAll() : [];
      return `
        <optgroup label="Métodos de Martingale (Dashboard / Universal)">
          <option value="dashboard">⚙ Parâmetros da Dashboard</option>
          <option value="none">🚫 Não usar (Stake Fixa)</option>
          <option value="classic">📈 Clássico (Multiplicador)</option>
          <option value="parcels">⚖ Parcelado (N etapas)</option>
          <option value="target_recovery">🎯 Recuperação Exata (Payout)</option>
          <option value="accumulated_recovery">💰 Acumulado + Lucro Alvo</option>
          <option value="fibonacci">🌀 Fibonacci</option>
          <option value="anti">🔥 Anti-Martingale</option>
          <option value="custom">🔢 Sequência Personalizada</option>
        </optgroup>
        ${libs.length ? `
          <optgroup label="📚 Biblioteca Universal">
            ${libs.map(m => `<option value="lib:${esc(m.id)}">${m.aiGenerated ? '✨ ' : (m.type === 'parceled' ? '⚖ ' : '📘 ')}${esc(m.name)}</option>`).join('')}
          </optgroup>
        ` : ''}
      `;
    },

    _syncMgModalOptions() {
      const optsHtml = this._buildMgSelectOptions();
      ['mrPickMgType', 'mrParamMgType'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const prev = el.value;
        el.innerHTML = optsHtml;
        if (Array.from(el.options || []).some(o => o.value === prev)) el.value = prev;
      });
    },

    populateFilterOptions() {
      const sel = document.getElementById('multiRealVolFilter');
      if (!sel) return;
      const cur = this.volFilter || 'ALL';
      const defs = getMarketsDef();
      sel.innerHTML = `<option value="ALL">Todas as volatilidades</option>` +
        defs.map(m => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.short)} — ${esc(m.name)}</option>`).join('');
      sel.value = cur;
    },

    setVolFilter(mkt) {
      this.volFilter = mkt || 'ALL';
      this.renderRobotCards();
    },

    openPicker(mode = 'add', replaceRobotId = null) {
      if (mode === 'add' && this.robots.length >= MAX_ROBOTS) {
        if (typeof window.toast === 'function') window.toast(`Limite máximo de ${MAX_ROBOTS} robôs simultâneos atingido.`);
        return;
      }
      this.pickerMode = mode;
      this.replaceTargetId = replaceRobotId;

      const titleEl = document.getElementById('multiRealPickerTitle');
      if (titleEl) {
        titleEl.textContent = mode === 'replace' ? '⇄ Substituir Robô (Multi-Real)' : '＋ Adicionar Robô ao Multi-Real';
      }

      this._syncMgModalOptions();
      const defs = getMarketsDef();
      const rep = replaceRobotId ? this.robots.find(r => r.id === replaceRobotId) : null;
      const mktSel = document.getElementById('mrPickMarket');
      if (mktSel) {
        mktSel.innerHTML = defs.map(m => `<option value="${esc(m.id)}">${esc(m.short)} — ${esc(m.name)}</option>`).join('');
        mktSel.value = rep?.market || window.state?.market || '1HZ100V';
      }
      const cTypeSel = document.getElementById('mrPickContractType');
      const barInp = document.getElementById('mrPickBarrier');
      const durInp = document.getElementById('mrPickDuration');
      const stInp = document.getElementById('mrPickStake');
      const mgSel = document.getElementById('mrPickMgType');
      const mgStagesSel = document.getElementById('mrPickMgStages');
      const mgStagesWrap = document.getElementById('mrPickMgStagesWrap');
      const mgFacInp = document.getElementById('mrPickMgFactor');
      const cdInp = document.getElementById('mrPickCooldown');
      const swInp = document.getElementById('mrPickStopWin');
      const slInp = document.getElementById('mrPickStopLoss');

      if (cTypeSel) cTypeSel.value = rep?.params?.contractType || 'STRATEGY_DEFAULT';
      if (barInp) barInp.value = String(rep?.params?.barrier ?? 1);
      if (durInp) durInp.value = String(rep?.params?.duration ?? 1);
      if (stInp) stInp.value = String(rep?.params?.stake ?? 0.35);
      if (mgSel) mgSel.value = (rep?.params?.mgType && rep.params.mgType !== 'strategy') ? rep.params.mgType : 'dashboard';
      if (mgStagesSel) mgStagesSel.value = String(rep?.params?.mgStages ?? 2);
      if (mgStagesWrap) mgStagesWrap.style.display = (mgSel?.value === 'parcels') ? 'block' : 'none';
      if (mgFacInp) mgFacInp.value = String(rep?.params?.mgFactor ?? 2.0);
      if (cdInp) cdInp.value = String(rep?.params?.cooldown ?? 0);
      if (swInp) swInp.value = String(rep?.params?.stopWin ?? 5);
      if (slInp) slInp.value = String(rep?.params?.stopLoss ?? 5);

      const listEl = document.getElementById('multiRealPickerList');
      const strategies = window.state?.strategies || [];
      if (listEl) {
        if (!strategies.length) {
          listEl.innerHTML = '<div class="notice warn">Nenhuma estratégia disponível.</div>';
        } else {
          listEl.innerHTML = strategies.map(s => {
            const locked = isLocked(s);
            const activeElsewhere = this.robots.some(r => r.strategyId === s.id && r.id !== replaceRobotId);
            const isAi = isAiStrat(s);
            const isHyb = isHybridStrat(s);
            const icon = isAi ? aiIcon(15) : (isHyb ? '⚡' : '🤖');
            const disabled = locked || activeElsewhere;
            const btnText = locked ? '🔑 Chave Premium' : (activeElsewhere ? 'Já no Multi-Real' : (mode === 'replace' ? 'Substituir' : 'Adicionar e Iniciar'));
            return `
              <div class="sin-picker-item ${disabled ? 'disabled' : ''}">
                <div class="sin-picker-meta">
                  <div class="sin-picker-title">
                    ${icon} <b>${esc(s.name)}</b>
                    ${locked ? '<span class="premium-lock-badge">🔑 Chave Premium</span>' : ''}
                  </div>
                  <div class="sin-picker-sub">${isAi ? 'IA Kaizén' : (isHyb ? 'Híbrida' : 'Padrão')} · ${esc(formatContract(s.contract))} · Stake base $${Number(s.stake || 0.35).toFixed(2)}</div>
                </div>
                <button class="btn small ${disabled ? '' : 'primary'}" ${disabled ? 'disabled' : ''} onclick="window.MultiRealEngine.confirmPickerSelection('${esc(s.id)}')">${btnText}</button>
              </div>
            `;
          }).join('');
        }
      }

      if (typeof window.openModal === 'function') window.openModal('multiRealPickerModal');
    },

    _readPickerParams() {
      const rawStages = Math.round(Number(document.getElementById('mrPickMgStages')?.value || 2));
      const rawCd = document.getElementById('mrPickCooldown')?.value;
      return {
        market: document.getElementById('mrPickMarket')?.value || '1HZ100V',
        contractType: document.getElementById('mrPickContractType')?.value || 'STRATEGY_DEFAULT',
        barrier: Number(document.getElementById('mrPickBarrier')?.value ?? 1),
        duration: Math.max(1, Number(document.getElementById('mrPickDuration')?.value || 1)),
        stake: Math.max(0.35, Number(document.getElementById('mrPickStake')?.value || 0.35)),
        mgType: document.getElementById('mrPickMgType')?.value || 'dashboard',
        mgStages: (Number.isFinite(rawStages) && rawStages >= 2) ? Math.min(20, rawStages) : 2,
        mgFactor: Math.max(1.01, Number(document.getElementById('mrPickMgFactor')?.value || 2)),
        cooldown: rawCd !== undefined && rawCd !== '' ? Math.max(0, Number(rawCd) || 0) : undefined,
        stopWin: Math.max(0, Number(document.getElementById('mrPickStopWin')?.value || 0)),
        stopLoss: Math.max(0, Number(document.getElementById('mrPickStopLoss')?.value || 0))
      };
    },

    confirmPickerSelection(strategyId) {
      const strat = (window.state?.strategies || []).find(s => s.id === strategyId);
      if (!strat) return;
      if (isLocked(strat)) {
        if (typeof window.toast === 'function') window.toast('🔑 Chave Premium: este robô está fechado pela administração.');
        return;
      }

      const cfg = this._readPickerParams();
      if (this.pickerMode === 'replace' && this.replaceTargetId) {
        const idx = this.robots.findIndex(r => r.id === this.replaceTargetId);
        if (idx === -1) return;
        const old = this.robots[idx];
        old.running = false;
        const rep = new MultiRealRobot({
          strategyId: strat.id,
          strategy: strat,
          market: cfg.market,
          params: cfg,
          autoStart: true
        });
        this.robots[idx] = rep;
      } else {
        if (this.robots.length >= MAX_ROBOTS) {
          if (typeof window.toast === 'function') window.toast(`Limite máximo de ${MAX_ROBOTS} robôs atingido.`);
          return;
        }
        if (this.robots.some(r => r.strategyId === strategyId)) {
          if (typeof window.toast === 'function') window.toast('Esta estratégia já está na tela Multi-Real.');
          return;
        }
        const robot = new MultiRealRobot({
          strategyId: strat.id,
          strategy: strat,
          market: cfg.market,
          params: cfg,
          autoStart: true
        });
        this.robots.push(robot);
      }

      MultiRealMarketHub.syncMarkets(this.robots.map(r => r.market));
      this.robots.forEach(r => {
        const store = MultiRealMarketHub.cache[r.market];
        if (store && store.ticks.length && !r.ticks.length) {
          r.onHistorySync(store);
        }
      });
      this._persist();
      this.flushRender();
      if (typeof window.closeModal === 'function') window.closeModal('multiRealPickerModal');
      if (typeof window.toast === 'function') window.toast(`⚡ Robô "${strat.name}" adicionado ao Multi-Real (${cfg.market}).`);
    },

    openParamsModal(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      if (!r) return;
      this.editingParamsId = robotId;
      this._syncMgModalOptions();
      const defs = getMarketsDef();
      const mktSel = document.getElementById('mrParamMarket');
      if (mktSel) {
        mktSel.innerHTML = defs.map(m => `<option value="${esc(m.id)}">${esc(m.short)} — ${esc(m.name)}</option>`).join('');
        mktSel.value = r.market;
      }
      document.getElementById('mrParamTitle').textContent = `⚙ Parâmetros — ${r.strategy.name}`;
      document.getElementById('mrParamContractType').value = r.params.contractType || 'STRATEGY_DEFAULT';
      document.getElementById('mrParamBarrier').value = String(r.params.barrier ?? 1);
      document.getElementById('mrParamDuration').value = String(r.params.duration ?? 1);
      document.getElementById('mrParamStake').value = String(r.params.stake ?? 0.35);
      const paramMgEl = document.getElementById('mrParamMgType');
      const targetMg = (r.params.mgType && r.params.mgType !== 'strategy') ? r.params.mgType : 'dashboard';
      if (paramMgEl) {
        if (!Array.from(paramMgEl.options || []).some(o => o.value === targetMg)) {
          const opt = document.createElement('option');
          opt.value = targetMg;
          opt.textContent = targetMg;
          paramMgEl.appendChild(opt);
        }
        paramMgEl.value = targetMg;
      }
      const paramStagesEl = document.getElementById('mrParamMgStages');
      const paramStagesWrap = document.getElementById('mrParamMgStagesWrap');
      if (paramStagesEl) paramStagesEl.value = String(r.params.mgStages ?? 2);
      if (paramStagesWrap) paramStagesWrap.style.display = (r.params.mgType === 'parcels') ? 'block' : 'none';
      document.getElementById('mrParamMgFactor').value = String(r.params.mgFactor ?? 2);
      document.getElementById('mrParamMaxStake').value = String(r.params.maxStake ?? 15);
      const cdParamEl = document.getElementById('mrParamCooldown');
      if (cdParamEl) cdParamEl.value = String(r.params.cooldown ?? r.strategy?.cooldown ?? 0);
      document.getElementById('mrParamStopWin').value = String(r.params.stopWin ?? 5);
      document.getElementById('mrParamStopLoss').value = String(r.params.stopLoss ?? 5);

      if (typeof window.openModal === 'function') window.openModal('multiRealParamsModal');
    },

    saveParamsModal() {
      const r = this.robots.find(x => x.id === this.editingParamsId);
      if (!r) return;
      const newMkt = document.getElementById('mrParamMarket')?.value || r.market;
      const mktChanged = newMkt !== r.market;
      r.market = newMkt;
      r.params.contractType = document.getElementById('mrParamContractType')?.value || 'STRATEGY_DEFAULT';
      r.params.barrier = Number(document.getElementById('mrParamBarrier')?.value ?? 1);
      r.params.duration = Math.max(1, Number(document.getElementById('mrParamDuration')?.value || 1));
      r.params.stake = Math.max(0.35, Number(document.getElementById('mrParamStake')?.value || 0.35));
      r.params.mgType = document.getElementById('mrParamMgType')?.value || 'dashboard';
      const rawStages = Math.round(Number(document.getElementById('mrParamMgStages')?.value || 2));
      r.params.mgStages = (Number.isFinite(rawStages) && rawStages >= 2) ? Math.min(20, rawStages) : 2;
      r.params.mgFactor = Math.max(1.01, Number(document.getElementById('mrParamMgFactor')?.value || 2));
      const rawMaxS = Number(document.getElementById('mrParamMaxStake')?.value ?? 15);
      r.params.maxStake = rawMaxS === 0 ? 0 : Math.max(r.params.stake, rawMaxS || 15);
      const rawCdParam = document.getElementById('mrParamCooldown')?.value;
      if (rawCdParam !== undefined && rawCdParam !== '') {
        r.params.cooldown = Math.max(0, Number(rawCdParam) || 0);
      }
      r.params.stopWin = Math.max(0, Number(document.getElementById('mrParamStopWin')?.value || 0));
      r.params.stopLoss = Math.max(0, Number(document.getElementById('mrParamStopLoss')?.value || 0));
      r._initMartingaleEngine(null, null);

      if (mktChanged) {
        r.ticks = [];
        r.pendingTickOutcomes = [];
        r._sandbox = null;
        if (window.DerivTickOutcomeMatcher) {
          window.DerivTickOutcomeMatcher.resetSession(`mr_${r.id}`, r.market);
        }
        MultiRealMarketHub.syncMarkets(this.robots.map(x => x.market));
        const store = MultiRealMarketHub.cache[r.market];
        if (store && store.ticks.length) r.onHistorySync(store);
      }

      this._persist();
      this.flushRender();
      if (typeof window.closeModal === 'function') window.closeModal('multiRealParamsModal');
      if (typeof window.toast === 'function') window.toast('✓ Parâmetros atualizados com sucesso.');
    },

    startRobot(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      if (!r) return;
      if (isLocked(r.strategy)) {
        if (typeof window.toast === 'function') window.toast('🔑 Chave Premium: este robô está fechado pela administração.');
        return;
      }
      if (window.AuthSystem && typeof window.AuthSystem.isApiAllowed === 'function' && !window.AuthSystem.isApiAllowed()) {
        if (typeof window.toast === 'function') window.toast('Operações reais bloqueadas para menores de 18 anos.');
        return;
      }
      if (!window.state?.auth || window.state.auth.status !== 'connected' || !window.state?.authWs || window.state.authWs.readyState !== 1) {
        if (typeof window.toast === 'function') window.toast('⚠ Conecte sua conta Deriv (API / Conta) antes de iniciar operações reais.');
        if (typeof window.go === 'function') window.go('api');
        return;
      }
      r.running = true;
      r.paused = false;
      r.status = 'A ANALISAR';
      MultiRealMarketHub.syncMarkets(this.robots.map(x => x.market));
      this.renderAll();
      if (typeof window.toast === 'function') window.toast(`▶ ${r.strategy.name} iniciado em REAL (${r.market}).`);
    },

    stopRobot(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      if (!r) return;
      r.running = false;
      r.paused = false;
      r.isPlacing = false;
      r.status = 'PARADO';
      r.lastSignal = 'Parado pelo botão STOP';
      this.renderAll();
      if (typeof window.toast === 'function') window.toast(`⏹ ${r.strategy.name} parado.`);
    },

    toggleRobot(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      if (!r) return;
      if (r.running) this.stopRobot(robotId);
      else this.startRobot(robotId);
    },

    startAll() {
      if (!this.robots.length) {
        this.openPicker('add');
        return { started: false, reason: 'Nenhum robô no Multi-Real. Selecione um robô primeiro.' };
      }
      if (window.AuthSystem && typeof window.AuthSystem.isApiAllowed === 'function' && !window.AuthSystem.isApiAllowed()) {
        if (typeof window.toast === 'function') window.toast('Operações reais bloqueadas para menores de 18 anos.');
        return { started: false, reason: 'Operações reais bloqueadas.' };
      }
      if (!window.state?.auth || window.state.auth.status !== 'connected' || !window.state?.authWs || window.state.authWs.readyState !== 1) {
        if (typeof window.toast === 'function') window.toast('⚠ Conecte sua conta Deriv (API / Conta) antes de iniciar o Multi-Real.');
        if (typeof window.go === 'function') window.go('api');
        return { started: false, reason: 'API Deriv desconectada.' };
      }
      let startedCount = 0;
      this.robots.forEach(r => {
        if (isLocked(r.strategy)) return;
        r.running = true;
        r.paused = false;
        r.status = 'A ANALISAR';
        startedCount++;
      });
      if (!startedCount) {
        return { started: false, reason: 'Nenhum robô desbloqueado disponível no Multi-Real.' };
      }
      MultiRealMarketHub.syncMarkets(this.robots.map(x => x.market));
      this.renderAll();
      if (typeof window.toast === 'function') window.toast(`▶ ${startedCount} robô(s) iniciados no Multi-Real.`);
      return { started: true, startedCount };
    },

    stopAll() {
      this.robots.forEach(r => {
        r.running = false;
        r.paused = false;
        r.isPlacing = false;
        r.status = 'PARADO';
        r.lastSignal = 'Todos os robôs parados';
      });
      this.renderAll();
      if (typeof window.toast === 'function') window.toast('⏹ Todos os robôs do Multi-Real foram parados.');
    },

    removeRobot(robotId) {
      const target = this.robots.find(r => r.id === robotId);
      if (target && window.DerivTickOutcomeMatcher) {
        window.DerivTickOutcomeMatcher.resetSession(`mr_${target.id}`, target.market);
      }
      this.robots = this.robots.filter(r => r.id !== robotId);
      Object.keys(this.activeContracts).forEach(cid => {
        if (this.activeContracts[cid].robotId === robotId) delete this.activeContracts[cid];
      });
      MultiRealMarketHub.syncMarkets(this.robots.map(x => x.market));
      this._persist();
      this.renderAll();
    },

    scheduleRender() {
      if (this._renderTimer) return;
      this._renderTimer = setTimeout(() => {
        this._renderTimer = null;
        this.renderAll();
      }, 150);
    },

    renderAll() {
      this.renderHeader();
      this.renderRobotCards();
      this.renderHistory();
    },

    renderHeader() {
      const cntEl = document.getElementById('multiRealActiveCount');
      if (cntEl) cntEl.textContent = `${this.robots.length} / ${MAX_ROBOTS}`;
      const addBtn = document.getElementById('multiRealAddBtn');
      if (addBtn) addBtn.disabled = this.robots.length >= MAX_ROBOTS;

      const activeRunning = this.robots.filter(r => r.running && !r.paused).length;
      const ops = this.robots.reduce((a, r) => a + r.ops, 0);
      const wins = this.robots.reduce((a, r) => a + r.wins, 0);
      const losses = this.robots.reduce((a, r) => a + r.losses, 0);
      const wr = ops > 0 ? Math.round((wins / ops) * 100) : 0;
      const pl = this.robots.reduce((a, r) => a + r.netProfit, 0);
      const bal = Number(window.state?.auth?.activeAccount?.balance || 0);
      const isConn = window.state?.auth?.status === 'connected' && window.state?.authWs?.readyState === 1;

      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('mrSumRunning', `${activeRunning}/${this.robots.length}`);
      setTxt('mrSumOps', String(ops));
      setTxt('mrSumWL', `${wins}W / ${losses}L`);
      setTxt('mrSumWinRate', `${wr}%`);
      setTxt('mrSumBalance', isConn ? `${window.state.auth.activeAccount?.currency || 'USD'} ${bal.toFixed(2)}` : 'Desconectado');
      const plEl = document.getElementById('mrSumProfit');
      if (plEl) {
        plEl.textContent = `${pl >= 0 ? '+' : '-'}$${Math.abs(pl).toFixed(2)}`;
        plEl.className = `sin-sum-val ${pl >= 0 ? 'profit' : 'loss'}`;
      }

      const apiPill = document.getElementById('multiRealApiBadge');
      if (apiPill) {
        apiPill.className = `sin-sys-pill ${isConn ? 'live' : 'warn'}`;
        apiPill.textContent = isConn ? `⚡ REAL DERIV · ${window.state.auth.activeAccount?.loginid || 'CONECTADO'}` : '⚠ API DERIV DESCONECTADA';
      }
    },

    renderRobotCards() {
      const grid = document.getElementById('multiRealCardsGrid');
      if (!grid) return;

      const filtered = this.volFilter === 'ALL'
        ? this.robots
        : this.robots.filter(r => r.market === this.volFilter);

      if (!filtered.length) {
        grid.innerHTML = `
          <div class="sin-empty-state">
            <div class="sin-empty-icon">⚡</div>
            <h3>${this.robots.length ? 'Nenhum robô nesta volatilidade filtrada' : 'Nenhum robô adicionado ao Multi-Real'}</h3>
            <p>Adicione até <b>10 robôs em simultâneo</b> para efetuar operações reais concorrentes na sua conta Deriv, com gráfico no estilo Dashboard, ticks em tempo real e botão STOP individual.</p>
            <button class="btn primary" onclick="window.MultiRealEngine.openPicker('add')">＋ Adicionar Robô Real</button>
          </div>
        `;
        return;
      }

      grid.innerHTML = filtered.map((r, idx) => {
        const mktDef = getMarketsDef().find(m => m.id === r.market) || { short: r.market };
        const isAi = isAiStrat(r.strategy);
        const isHyb = isHybridStrat(r.strategy);
        const wr = r.getWinRate();
        const contractStr = formatContract(r.getEffectiveContract());
        const visible10 = r.ticks.slice(-10);
        const lastTick = r.ticks.length ? r.ticks[r.ticks.length - 1] : null;
        const priceStr = lastTick ? Number(lastTick.price).toFixed(Math.min(6, r.pipSize || 2)) : '—';
        const digitStr = lastTick ? String(lastTick.digit) : '—';

        const statusCls = r.running ? 'ativo' : (r.status.includes('STOP') ? 'concluido' : 'pausado');

        const ticksHtml = Array.from({ length: 10 }, (_, i) => {
          if (i >= visible10.length) {
            return `<div class="h-tick-box">—</div>`;
          }
          const tk = visible10[i];
          const isLast = i === visible10.length - 1;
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

        const lastResHtml = r.lastResult
          ? `<span class="sin-res-pill ${r.lastResult.win ? 'win' : 'loss'}">${r.lastResult.win ? '✓ WIN' : '✗ LOSS'} ${r.lastResult.profit >= 0 ? '+' : '-'}$${Math.abs(r.lastResult.profit).toFixed(2)}</span>`
          : `<span class="sin-res-pill neutral">Sem ops</span>`;

        return `
          <article class="sin-card ${r.running ? '' : 'paused'}" data-mr-id="${esc(r.id)}">
            <div class="sin-card-head">
              <div class="sin-card-title-col">
                <div class="sin-card-badges">
                  <span class="sin-slot-num">#${idx + 1}</span>
                  ${isAi ? `<span class="sin-type-badge ai">${aiIcon(12)} IA</span>` : (isHyb ? `<span class="sin-type-badge hyb">⚡ Híbrida</span>` : `<span class="sin-type-badge std">🤖 Padrão</span>`)}
                  <span class="sin-status-pill ${statusCls}">${esc(r.status)}</span>
                </div>
                <h3 class="sin-card-name" title="${esc(r.strategy.name)}">${esc(r.strategy.name)}</h3>
              </div>
              <div class="sin-card-mkt-col">
                <span class="sin-mkt-pill best">${esc(mktDef.short)}</span>
                <span class="sin-contract-chip">${esc(contractStr)}</span>
              </div>
            </div>

            <div class="candle-live" style="padding:6px 10px">
              <div>
                <div class="sin-micro-lbl">PREÇO AO VIVO (${esc(mktDef.short)})</div>
                <div class="live-price" style="font-weight:800;color:#d6f5ec;font-size:13px">${priceStr}</div>
              </div>
              <div style="text-align:right">
                <div class="sin-micro-lbl">DÍGITO ATUAL</div>
                <div class="live-digit" style="font-size:19px">${digitStr}</div>
              </div>
            </div>

            <div class="mr-chart-box">
              <canvas id="mrChart_${esc(r.id)}"></canvas>
            </div>

            <div>
              <div class="sin-micro-lbl" style="margin-bottom:4px">TICKS EM TEMPO REAL (ÚLTIMOS 10)</div>
              <div class="h-ticks-row">${ticksHtml}</div>
            </div>

            <div class="sin-stats-grid">
              <div class="sin-stat"><label>P/L Real</label><b class="${r.netProfit >= 0 ? 'profit' : 'loss'}">${r.netProfit >= 0 ? '+' : '-'}$${Math.abs(r.netProfit).toFixed(2)}</b></div>
              <div class="sin-stat win"><label>WIN</label><b>${r.wins}</b></div>
              <div class="sin-stat loss"><label>LOSS</label><b>${r.losses}</b></div>
              <div class="sin-stat"><label>Ops</label><b>${r.ops}</b></div>
              <div class="sin-stat"><label>Acerto</label><b>${wr}%</b></div>
              <div class="sin-stat"><label>Stake Atual</label><b>$${r.currentStake.toFixed(2)}${r.universalMg?.recoveryActive ? ` <small style="color:var(--warn)">(${r.universalMg.config.type === 'parceled' ? `${r.universalMg.recoveryWins}/${r.universalMg.stages}` : `G${r.universalMg.currentLevel} -$${r.universalMg.recoveryDebt.toFixed(2)}`})</small>` : (r.params.mgType === 'parcels' && r.parceledMgr?.recoveryActive ? ` <small style="color:var(--warn)">(${r.parceledMgr.recoveryWins}/${r.parceledMgr.stages})</small>` : '')}</b></div>
            </div>

            <div class="sin-activity-box">
              <div class="sin-act-row"><span>Sinal</span><b>${esc(r.lastSignal)}</b></div>
              <div class="sin-act-row"><span>Último res.</span>${lastResHtml}</div>
              <div class="sin-act-row"><span>Stop W/L</span><b>$${r.params.stopWin.toFixed(2)} / $${r.params.stopLoss.toFixed(2)}</b></div>
            </div>

            <div class="sin-card-actions">
              <button type="button"
                      class="btn small ${r.running ? 'danger mr-stop-btn' : 'primary'}"
                      onclick="window.MultiRealEngine.toggleRobot('${esc(r.id)}')">
                ${r.running ? '■ STOP' : '▶ START'}
              </button>
              <button class="btn small" onclick="window.MultiRealEngine.openParamsModal('${esc(r.id)}')" title="Configurar volatilidade e parâmetros">⚙ Parâmetros</button>
              <button class="btn small" onclick="window.MultiRealEngine.openPicker('replace', '${esc(r.id)}')" title="Substituir estratégia">⇄</button>
              <button class="btn small danger" onclick="window.MultiRealEngine.removeRobot('${esc(r.id)}')" title="Remover">🗑</button>
            </div>
          </article>
        `;
      }).join('');

      // Desenha os gráficos estilo candle Dashboard após injetar os canvas
      filtered.forEach(r => {
        const cv = document.getElementById(`mrChart_${r.id}`);
        if (cv) drawMultiRealCandleChart(cv, r.ticks, r.pipSize);
      });
    },

    renderHistory() {
      const tbody = document.getElementById('multiRealHistoryBody');
      if (!tbody) return;
      if (!this.generalHistory.length) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:16px">Sem operações reais efetuadas neste painel ainda.</td></tr>';
        return;
      }
      tbody.innerHTML = this.generalHistory.slice(0, 60).map(item => `
        <tr>
          <td>${esc(item.time)}</td>
          <td><b>${esc(item.strategyName)}</b></td>
          <td>${esc(item.market)}</td>
          <td>${esc(item.contract)}</td>
          <td>$${Number(item.stake || 0).toFixed(2)}</td>
          <td><span class="${item.win ? 'h-tag-win' : 'h-tag-loss'}">${item.win ? 'WIN' : 'LOSS'} ${item.profit >= 0 ? '+' : '-'}$${Math.abs(Number(item.profit || 0)).toFixed(2)}</span></td>
        </tr>
      `).join('');
    }
  };

  window.MultiRealEngine = MultiRealEngine;
  window.MultiRealMarketHub = MultiRealMarketHub;
})(window);
