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

    subscribeMarket(marketId) {
      if (!marketId) return;
      if (!this.cache[marketId]) {
        const def = getMarketsDef().find(m => m.id === marketId);
        this.cache[marketId] = { ticks: [], pipSize: def?.pip || 2, price: 0, digit: null, connected: false };
      }
      if (this.sockets[marketId] && (this.sockets[marketId].readyState === 0 || this.sockets[marketId].readyState === 1)) {
        return;
      }
      const wsUrl = window.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
      try {
        const ws = new WebSocket(wsUrl);
        this.sockets[marketId] = ws;

        ws.onopen = () => {
          if (this.sockets[marketId] !== ws) return;
          this.cache[marketId].connected = true;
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

  class MultiRealRobot {
    constructor(opts) {
      this.id = opts.id || ('mr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6));
      this.strategyId = opts.strategyId;
      this.strategy = JSON.parse(JSON.stringify(opts.strategy));
      this.market = opts.market || this.strategy.market || '1HZ100V';

      const baseStake = Math.max(0.35, Number(opts.params?.stake ?? this.strategy.stake ?? 0.35));
      const baseMg = Number(opts.params?.mgFactor ?? this.strategy.risk?.martingale ?? 2);
      const baseStopWin = Number(opts.params?.stopWin ?? this.strategy.risk?.stopWin ?? 5);
      const baseStopLoss = Number(opts.params?.stopLoss ?? this.strategy.risk?.stopLoss ?? 5);
      const baseMaxStake = Math.max(0.35, Number(opts.params?.maxStake ?? this.strategy.risk?.maxStake ?? 15));

      this.params = {
        stake: baseStake,
        mgType: opts.params?.mgType || (baseMg > 1 ? 'classic' : 'none'),
        mgFactor: baseMg > 1 ? baseMg : 2,
        maxStake: baseMaxStake,
        stopWin: baseStopWin,
        stopLoss: baseStopLoss,
        contractType: opts.params?.contractType || 'STRATEGY_DEFAULT',
        barrier: opts.params?.barrier !== undefined ? opts.params.barrier : (this.strategy.contract?.barrier ?? 1),
        duration: Math.max(1, Number(opts.params?.duration || this.strategy.contract?.duration || 1))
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
      this.currentStake = baseStake;
      this.lastSignal = 'A aguardar ticks...';
      this.lastResult = null;
      this.pendingContractId = null;
      this.isPlacing = false;
      this.lastTradeAtMs = 0;
      this.pendingTickOutcomes = [];
      this.history = [];
      this._sandbox = null;
      this._sandboxMarket = null;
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
            isHybrid: isHybridStrat(this.strategy)
          });
          this._sandboxMarket = this.market;
          if (typeof this._sandbox.onStart === 'function') {
            this._sandbox.onStart({
              market: this.market,
              markets: [this.market],
              parameters: {
                stake: this.params.stake,
                martingale: this.params.mgFactor
              },
              balance: Number(window.state?.auth?.activeAccount?.balance || 0),
              positions: [],
              session: { profit: this.netProfit, trades: this.ops, wins: this.wins, losses: this.losses }
            });
          }
        }
      }
      return this._sandbox;
    }

    stampOutcome(epoch, exitPrice, win) {
      const targetOutcome = win ? 'win' : 'loss';
      let match = null;
      for (let i = this.ticks.length - 1; i >= 0; i--) {
        const tk = this.ticks[i];
        if (epoch && tk.epoch === epoch) { match = tk; break; }
        if (exitPrice != null && Math.abs(tk.price - exitPrice) < 1e-8 && (!epoch || Math.abs(tk.epoch - epoch) <= 2)) {
          match = tk; break;
        }
      }
      if (match) {
        match.outcome = targetOutcome;
      } else if (epoch || exitPrice != null) {
        this.pendingTickOutcomes.push({
          epoch: epoch || 0,
          price: exitPrice,
          outcome: targetOutcome,
          expiresAt: Date.now() + 12000
        });
      }
    }

    onHistorySync(store) {
      if (!store || !Array.isArray(store.ticks)) return;
      this.pipSize = store.pipSize;
      // Preservar outcomes já marcados por ticks anteriores se coincidirem
      const existingByTickId = new Map();
      this.ticks.forEach(t => { if (t.outcome) existingByTickId.set(t.tickId, t.outcome); });
      this.ticks = store.ticks.map(t => ({
        ...t,
        outcome: existingByTickId.get(t.tickId) || t.outcome || null
      }));
      if (this.ticks.length) {
        const last = this.ticks[this.ticks.length - 1];
        this.lastPrice = last.price;
        this.lastDigit = last.digit;
      }
    }

    onTick(tickObj, store) {
      this.pipSize = store.pipSize;
      const cloned = {
        ...tickObj,
        outcome: null
      };

      if (this.pendingTickOutcomes.length) {
        const now = Date.now();
        this.pendingTickOutcomes = this.pendingTickOutcomes.filter(p => p.expiresAt > now);
        const idx = this.pendingTickOutcomes.findIndex(p =>
          (p.epoch && p.epoch === cloned.epoch) ||
          (p.price != null && Math.abs(p.price - cloned.price) < 1e-8 && (!p.epoch || Math.abs(p.epoch - cloned.epoch) <= 2))
        );
        if (idx >= 0) {
          cloned.outcome = this.pendingTickOutcomes[idx].outcome;
          this.pendingTickOutcomes.splice(idx, 1);
        }
      }

      this.ticks.push(cloned);
      if (this.ticks.length > MAX_TICKS) this.ticks.shift();
      this.lastPrice = cloned.price;
      this.lastDigit = cloned.digit;

      if (!this.running || this.paused) return null;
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

      const cooldownSec = Math.max(2, Number(this.strategy.cooldown ?? 2));
      if (this.lastTradeAtMs && (Date.now() - this.lastTradeAtMs) < cooldownSec * 1000) {
        return null;
      }

      if (this.ticks.length < 10) {
        this.status = 'A ANALISAR';
        this.lastSignal = `A recolher ticks (${this.ticks.length}/10)...`;
        return null;
      }

      // Avalia entrada da estratégia
      const effectiveContract = this.getEffectiveContract();
      const sb = this.initSandbox();
      let signalOrder = null;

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
              martingale: this.params.mgFactor
            },
            positions: [],
            session: { profit: this.netProfit, trades: this.ops, wins: this.wins, losses: this.losses }
          };

          // Se for estratégia híbrida com ctx.graphs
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
            const useStratMg = this.strategy.config?.management?.martingale?.mode === 'strategy' && this.params.mgType === 'none';
            const orderStake = (useStratMg && Number(o.amount) >= 0.35) ? Number(o.amount) : this.currentStake;
            signalOrder = {
              contract: {
                type: cType,
                barrier: cBar,
                duration: Math.max(1, Number(o.duration || effectiveContract.duration || 1)),
                duration_unit: o.duration_unit || 't'
              },
              stake: Math.min(this.params.maxStake, Math.max(0.35, orderStake)),
              reason: `Sinal JS em ${this.market} (Dígito ${cloned.digit})`
            };
          }
        } catch (err) {
          this.lastSignal = `Erro JS: ${err.message}`;
          return null;
        }
      } else {
        // Estratégia visual ou híbrida sem script JS
        let hit = false;
        const logic = this.strategy.logic || this.strategy.entry;
        if (logic?.type === 'percent_guard') {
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
          const n = Math.max(1, Number(logic.window) || 3);
          if (this.ticks.length > n) {
            const a = this.ticks[this.ticks.length - 1 - n].price;
            const b = cloned.price;
            const ch = ((b - a) / Math.abs(a || 1)) * 100;
            hit = effectiveContract.type === 'CALL' ? ch >= Number(logic.threshold || 0) : ch <= -Number(logic.threshold || 0);
          }
        } else if (logic) {
          hit = evalVisualNode(logic, this.ticks, this.pipSize);
        } else {
          // Fallback para híbrida visual (ex: Híbrida Over 1)
          const recent25 = this.ticks.slice(-25);
          const counts = new Array(10).fill(0);
          recent25.forEach(tk => counts[tk.digit]++);
          if (effectiveContract.type === 'DIGITOVER') {
            let winTicks = 0;
            for (let d = Number(effectiveContract.barrier || 1) + 1; d <= 9; d++) winTicks += counts[d];
            hit = (winTicks / Math.max(1, recent25.length)) * 100 >= 55;
          } else if (effectiveContract.type === 'DIGITUNDER') {
            let winTicks = 0;
            for (let d = 0; d < Number(effectiveContract.barrier || 7); d++) winTicks += counts[d];
            hit = (winTicks / Math.max(1, recent25.length)) * 100 >= 55;
          } else {
            hit = recent25.length >= 15;
          }
        }

        if (hit) {
          signalOrder = {
            contract: effectiveContract,
            stake: Math.min(this.params.maxStake, Math.max(0.35, this.currentStake)),
            reason: `Condição confirmada em ${this.market} (Dígito ${cloned.digit})`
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
      this.ops++;
      this.netProfit = +(this.netProfit + res.profit).toFixed(2);
      if (res.win) {
        this.wins++;
        this.winStreak++;
        this.lossStreak = 0;
        if (this.winStreak > this.maxWinStreak) this.maxWinStreak = this.winStreak;
        this.currentStake = this.params.stake;
      } else {
        this.losses++;
        this.lossStreak++;
        this.winStreak = 0;
        if (this.lossStreak > this.maxLossStreak) this.maxLossStreak = this.lossStreak;
        if (this.params.mgType === 'classic') {
          this.currentStake = Math.min(this.params.maxStake, +(this.currentStake * this.params.mgFactor).toFixed(2));
        } else if (this.params.mgType === 'anti') {
          this.currentStake = this.params.stake;
        } else {
          this.currentStake = this.params.stake;
        }
      }
      if (this.params.mgType === 'anti' && res.win) {
        this.currentStake = Math.min(this.params.maxStake, +(this.currentStake * this.params.mgFactor).toFixed(2));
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

      this.stampOutcome(res.exitEpoch, res.exitPrice, res.win);

      if (this._sandbox && typeof this._sandbox.onTrade === 'function') {
        try {
          this._sandbox.onTrade({
            market: this.market,
            profit: res.profit,
            win: res.win,
            payout: res.payout,
            stake: res.stake,
            contract: res.contract
          }, {
            market: this.market,
            balance: Number(window.state?.auth?.activeAccount?.balance || 0),
            parameters: { stake: this.params.stake, martingale: this.params.mgFactor }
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
    generalHistory: [],
    _renderTimer: null,
    _initialized: false,

    init(savedData) {
      if (!this._initialized) {
        this._initialized = true;
        MultiRealMarketHub.listeners.add((mkt, tickObj, store) => this._onHubTick(mkt, tickObj, store));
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
            autoStart: false
          });
          robot.ops = Number(r.ops || 0);
          robot.wins = Number(r.wins || 0);
          robot.losses = Number(r.losses || 0);
          robot.netProfit = Number(r.netProfit || 0);
          robot.maxWinStreak = Number(r.maxWinStreak || 0);
          robot.maxLossStreak = Number(r.maxLossStreak || 0);
          robot.history = Array.isArray(r.history) ? r.history : [];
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

      if (window.AuthSystem && typeof window.AuthSystem.isApiAllowed === 'function' && !window.AuthSystem.isApiAllowed()) {
        robot.running = false;
        robot.status = 'BLOQUEADO (<18)';
        robot.lastSignal = 'Operações reais bloqueadas para menores de 18 anos.';
        this.scheduleRender();
        return;
      }

      const authWs = window.state?.authWs;
      const activeAcc = window.state?.auth?.activeAccount;
      if (!window.state?.auth || window.state.auth.status !== 'connected' || !authWs || authWs.readyState !== 1 || !activeAcc) {
        robot.running = false;
        robot.status = 'SEM API DERIV';
        robot.lastSignal = 'Conecte o seu token Deriv na aba API / Conta.';
        if (typeof window.toast === 'function') window.toast('⚠ Conecte sua conta Deriv para operar no Multi-Real.');
        this.scheduleRender();
        return;
      }

      const stake = Math.max(0.35, Number(order.stake || robot.currentStake || 0.35));
      if (stake > Number(activeAcc.balance || 0)) {
        robot.running = false;
        robot.status = 'SALDO INSUF.';
        robot.lastSignal = `Saldo insuficiente ($${Number(activeAcc.balance || 0).toFixed(2)}) para stake $${stake.toFixed(2)}`;
        this.scheduleRender();
        return;
      }

      robot.isPlacing = true;
      robot.lastTradeAtMs = Date.now();
      robot.status = 'A ENVIAR ORDEM';
      this.scheduleRender();

      try {
        const contract = order.contract;
        const propReqId = window.state.req++;
        const payload = {
          proposal: 1,
          amount: stake,
          basis: 'stake',
          contract_type: contract.type,
          currency: activeAcc.currency || 'USD',
          duration: Math.max(1, Number(contract.duration || 1)),
          duration_unit: contract.duration_unit || 't',
          underlying_symbol: robot.market,
          req_id: propReqId
        };
        if (['DIGITDIFF', 'DIGITMATCH', 'DIGITOVER', 'DIGITUNDER'].includes(contract.type)) {
          payload.barrier = String(contract.barrier ?? 1);
        }

        const proposal = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (window.state?.proposalWaiters) delete window.state.proposalWaiters[propReqId];
            reject(new Error('Timeout proposta Deriv'));
          }, 10000);
          window.state.proposalWaiters = window.state.proposalWaiters || {};
          window.state.proposalWaiters[propReqId] = {
            resolve: v => { clearTimeout(timer); delete window.state.proposalWaiters[propReqId]; resolve(v); },
            reject: e => { clearTimeout(timer); delete window.state.proposalWaiters[propReqId]; reject(e); }
          };
          authWs.send(JSON.stringify(payload));
        });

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
          authWs.send(JSON.stringify({
            buy: proposal.id,
            price: Number(proposal.ask_price || stake),
            req_id: buyReqId
          }));
        });

        const contractId = buyRes.contract_id;
        const paidStake = Number(buyRes.buy_price || stake);
        if (buyRes.balance_after !== undefined) {
          activeAcc.balance = Number(buyRes.balance_after);
          if (typeof window.renderAccountCardUI === 'function') window.renderAccountCardUI();
        }

        robot.isPlacing = false;
        robot.pendingContractId = contractId;
        robot.status = 'OPERANDO';

        this.activeContracts[contractId] = {
          robotId: robot.id,
          market: robot.market,
          contract,
          stake: paidStake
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
        this.scheduleRender();
      } catch (err) {
        robot.isPlacing = false;
        robot.pendingContractId = null;
        robot.status = robot.running ? 'A ANALISAR' : 'PARADO';
        robot.lastSignal = `Erro ordem: ${err.message || err}`;
        if (typeof window.log === 'function') {
          window.log('ERROR', `[MULTI-REAL] ${robot.strategy.name}: ${err.message || err}`);
        }
        this.scheduleRender();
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
      const exitPrice = poc.exit_tick !== undefined ? Number(poc.exit_tick) : null;
      const exitEpoch = poc.exit_tick_time ? Number(poc.exit_tick_time) : 0;

      if (window.state?.auth?.activeAccount) {
        if (poc.balance_after !== undefined) {
          window.state.auth.activeAccount.balance = Number(poc.balance_after);
        } else if (win) {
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
          stake: meta.stake,
          contract: meta.contract,
          contractId: poc.contract_id,
          exitEpoch,
          exitPrice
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
      this.renderAll();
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
      const mgFacInp = document.getElementById('mrPickMgFactor');
      const swInp = document.getElementById('mrPickStopWin');
      const slInp = document.getElementById('mrPickStopLoss');

      if (cTypeSel) cTypeSel.value = rep?.params?.contractType || 'STRATEGY_DEFAULT';
      if (barInp) barInp.value = String(rep?.params?.barrier ?? 1);
      if (durInp) durInp.value = String(rep?.params?.duration ?? 1);
      if (stInp) stInp.value = String(rep?.params?.stake ?? 0.35);
      if (mgSel) mgSel.value = rep?.params?.mgType || 'classic';
      if (mgFacInp) mgFacInp.value = String(rep?.params?.mgFactor ?? 2.0);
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
      return {
        market: document.getElementById('mrPickMarket')?.value || '1HZ100V',
        contractType: document.getElementById('mrPickContractType')?.value || 'STRATEGY_DEFAULT',
        barrier: Number(document.getElementById('mrPickBarrier')?.value ?? 1),
        duration: Math.max(1, Number(document.getElementById('mrPickDuration')?.value || 1)),
        stake: Math.max(0.35, Number(document.getElementById('mrPickStake')?.value || 0.35)),
        mgType: document.getElementById('mrPickMgType')?.value || 'classic',
        mgFactor: Math.max(1, Number(document.getElementById('mrPickMgFactor')?.value || 2)),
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
      this.renderAll();
      if (typeof window.closeModal === 'function') window.closeModal('multiRealPickerModal');
      if (typeof window.toast === 'function') window.toast(`⚡ Robô "${strat.name}" adicionado ao Multi-Real (${cfg.market}).`);
    },

    openParamsModal(robotId) {
      const r = this.robots.find(x => x.id === robotId);
      if (!r) return;
      this.editingParamsId = robotId;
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
      document.getElementById('mrParamMgType').value = r.params.mgType || 'classic';
      document.getElementById('mrParamMgFactor').value = String(r.params.mgFactor ?? 2);
      document.getElementById('mrParamMaxStake').value = String(r.params.maxStake ?? 15);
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
      r.params.mgType = document.getElementById('mrParamMgType')?.value || 'classic';
      r.params.mgFactor = Math.max(1, Number(document.getElementById('mrParamMgFactor')?.value || 2));
      r.params.maxStake = Math.max(r.params.stake, Number(document.getElementById('mrParamMaxStake')?.value || 15));
      r.params.stopWin = Math.max(0, Number(document.getElementById('mrParamStopWin')?.value || 0));
      r.params.stopLoss = Math.max(0, Number(document.getElementById('mrParamStopLoss')?.value || 0));
      r.currentStake = r.params.stake;

      if (mktChanged) {
        r.ticks = [];
        r._sandbox = null;
        MultiRealMarketHub.syncMarkets(this.robots.map(x => x.market));
        const store = MultiRealMarketHub.cache[r.market];
        if (store && store.ticks.length) r.onHistorySync(store);
      }

      this._persist();
      this.renderAll();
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
              <div class="sin-stat"><label>Stake Atual</label><b>$${r.currentStake.toFixed(2)}</b></div>
            </div>

            <div class="sin-activity-box">
              <div class="sin-act-row"><span>Sinal</span><b>${esc(r.lastSignal)}</b></div>
              <div class="sin-act-row"><span>Último res.</span>${lastResHtml}</div>
              <div class="sin-act-row"><span>Stop W/L</span><b>$${r.params.stopWin.toFixed(2)} / $${r.params.stopLoss.toFixed(2)}</b></div>
            </div>

            <div class="sin-card-actions">
              ${r.running
                ? `<button class="btn small danger mr-stop-btn" onclick="window.MultiRealEngine.stopRobot('${esc(r.id)}')">⏹ STOP</button>`
                : `<button class="btn small primary" onclick="window.MultiRealEngine.startRobot('${esc(r.id)}')">▶ START</button><button class="btn small danger mr-stop-btn" onclick="window.MultiRealEngine.stopRobot('${esc(r.id)}')">⏹ STOP</button>`
              }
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
