/**
 * FOREX AI TRADE — Motor Central de Dados & Provedores de Execução
 * Separação rigorosa:
 *   1) MarketDataProvider          — Dados REAIS da Deriv (reutiliza WS existente sem interferir!)
 *   2) SimulationExecutionProvider — Execução SIMULADA com preços reais Ask/Bid (único ativo v1)
 *   3) DerivExecutionProvider      — Isolado e DESATIVADO nesta versão (pronto para futuro)
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ForexDataEngine = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const TIMEFRAMES = [
    { id: '10s', label: '10s', sec: 10, derivGranularity: null, tickAggregated: true },
    { id: '30s', label: '30s', sec: 30, derivGranularity: null, tickAggregated: true },
    { id: '1m', label: '1m', sec: 60, derivGranularity: 60, tickAggregated: false },
    { id: '5m', label: '5m', sec: 300, derivGranularity: 300, tickAggregated: false },
    { id: '15m', label: '15m', sec: 900, derivGranularity: 900, tickAggregated: false },
    { id: '30m', label: '30m', sec: 1800, derivGranularity: 1800, tickAggregated: false },
    { id: '1h', label: '1h', sec: 3600, derivGranularity: 3600, tickAggregated: false },
    { id: '4h', label: '4h', sec: 14400, derivGranularity: 14400, tickAggregated: false },
    { id: '1d', label: '1d', sec: 86400, derivGranularity: 86400, tickAggregated: false }
  ];

  function getTfMeta(tfId) {
    return TIMEFRAMES.find((t) => t.id === tfId) || TIMEFRAMES[2]; // default 1m
  }

  function getIndicators() {
    if (root && root.ForexIndicators) return root.ForexIndicators;
    if (typeof require === 'function') {
      try { return require('./forex-indicators.js'); } catch {}
    }
    return null;
  }

  // ── 1) DERIV EXECUTION PROVIDER (PRONTO PARA REAL VIA GATEWAY CENTRAL) ────
  const DerivExecutionProvider = {
    name: 'DerivExecutionProvider',
    mode: 'REAL',
    enabled: true,
    reason: 'Execução real Forex integrada ao DerivCentralExecutionGateway (opções CALL/PUT com confirmação explícita).',

    getGateway() {
      return root && root.DerivCentralExecutionGateway ? root.DerivCentralExecutionGateway : null;
    },

    preflight() {
      const gw = this.getGateway();
      if (!gw) {
        return { ok: false, error: 'DerivCentralExecutionGateway indisponível.' };
      }
      if (typeof gw.isApiAllowed === 'function' && !gw.isApiAllowed()) {
        return { ok: false, error: 'Acesso à API Deriv restrito para esta conta.' };
      }
      if (typeof gw.isSocketOpen === 'function' && !gw.isSocketOpen()) {
        return { ok: false, error: 'Conecte primeiro a sua conta Deriv em "API / Conta" para operar em modo REAL.' };
      }
      const acc = root?.state?.auth?.activeAccount || null;
      return {
        ok: true,
        accountId: acc?.account_id || acc?.loginid || 'CONTA CONECTADA',
        accountType: acc?.is_virtual === 1 ? 'DEMO' : 'REAL',
        currency: acc?.currency || 'USD',
        balance: Number(acc?.balance || 0)
      };
    },

    async openTrade({ symbol, direction, stake, duration = 1, durationUnit = 'd', currency = 'USD', confirmed = false }) {
      if (!confirmed) {
        throw new Error('Confirmação explícita obrigatória antes de enviar ordem REAL para a Deriv.');
      }
      const pre = this.preflight();
      if (!pre.ok) throw new Error(pre.error);
      const gw = this.getGateway();
      const cType = direction === 'BUY' ? 'CALL' : 'PUT';
      const amount = Math.max(0.35, Number(stake) || 1);
      const dur = Math.max(1, Math.round(Number(duration) || 1));
      const unit = ['t', 's', 'm', 'h', 'd'].includes(String(durationUnit)) ? String(durationUnit) : 'd';

      const params = {
        amount,
        basis: 'stake',
        contract_type: cType,
        currency: currency || pre.currency || 'USD',
        duration: dur,
        duration_unit: unit,
        symbol
      };
      const buyRes = await gw.buyDirect(params, amount, { subscribe: 1 });
      if (!buyRes || !buyRes.contract_id) {
        throw new Error('Deriv não devolveu contract_id válido na ordem REAL.');
      }
      return {
        ok: true,
        contractId: String(buyRes.contract_id),
        buyPrice: Number(buyRes.buy_price ?? amount),
        payout: Number(buyRes.payout ?? 0),
        longcode: buyRes.longcode || '',
        startTime: buyRes.start_time || null
      };
    },

    async closeTrade(contractId) {
      const pre = this.preflight();
      if (!pre.ok) throw new Error(pre.error);
      const gw = this.getGateway();
      if (typeof gw.sellContract !== 'function') {
        throw new Error('Venda antecipada não suportada neste gateway.');
      }
      return await gw.sellContract(contractId, 0);
    }
  };

  // ── 2) SIMULATION EXECUTION PROVIDER (Ask/Bid real, sem fake spread) ──────
  function createSimulationProvider(opts = {}) {
    const config = {
      maxConcurrentOps: opts.maxConcurrentOps || 5,
      maxExposure: opts.maxExposure || 50,
      sessionMaxLoss: opts.sessionMaxLoss || 100,
      staleThresholdMs: opts.staleThresholdMs || 15000
    };

    const usedSignalIds = new Set();
    let sessionRealizedLoss = 0;

    function getPipValue(pipDigits) {
      const ind = getIndicators();
      return ind ? ind.pipValueFromDecimals(pipDigits) : (pipDigits === 3 ? 0.01 : 0.0001);
    }

    /**
     * Calcula preço de entrada/saída respeitando Bid/Ask reais:
     * BUY: entra Ask, fecha Bid
     * SELL: entra Bid, fecha Ask
     * Se Bid/Ask não vierem na mensagem da Deriv, usa quote real e sinaliza `quote_only` (nunca inventa spread!).
     */
    function resolveEntryPricing(direction, quoteObj) {
      const quote = Number(quoteObj?.quote ?? quoteObj?.price ?? 0);
      const bid = Number.isFinite(Number(quoteObj?.bid)) && Number(quoteObj.bid) > 0 ? Number(quoteObj.bid) : null;
      const ask = Number.isFinite(Number(quoteObj?.ask)) && Number(quoteObj.ask) > 0 ? Number(quoteObj.ask) : null;
      const hasBidAsk = bid !== null && ask !== null && ask >= bid;

      if (hasBidAsk) {
        return {
          entryPrice: direction === 'BUY' ? ask : bid,
          bid,
          ask,
          spread: Number((ask - bid).toFixed(8)),
          priceSource: 'bid_ask'
        };
      }
      return {
        entryPrice: quote,
        bid,
        ask,
        spread: null,
        priceSource: 'quote_only'
      };
    }

    function resolveExitPrice(direction, quoteObj) {
      const quote = Number(quoteObj?.quote ?? quoteObj?.price ?? 0);
      const bid = Number.isFinite(Number(quoteObj?.bid)) && Number(quoteObj.bid) > 0 ? Number(quoteObj.bid) : null;
      const ask = Number.isFinite(Number(quoteObj?.ask)) && Number(quoteObj.ask) > 0 ? Number(quoteObj.ask) : null;
      if (bid !== null && ask !== null && ask >= bid) {
        return direction === 'BUY' ? bid : ask;
      }
      return quote;
    }

    /**
     * PnL simulado transparente:
     * 1 unidade de volume = $0.10 por pip (mini-unidade pedagógica clara) — exibido explicitamente na UI.
     */
    function computeSimulatedPnl(trade, currentQuoteObj, pipDigits = 5) {
      const pip = getPipValue(pipDigits);
      const exitPrice = resolveExitPrice(trade.direction, currentQuoteObj);
      if (!exitPrice || !trade.entryPrice) return { pnl: 0, exitPrice: trade.entryPrice || 0, pips: 0 };
      const diff = trade.direction === 'BUY'
        ? (exitPrice - trade.entryPrice)
        : (trade.entryPrice - exitPrice);
      const pips = diff / pip;
      const valuePerPip = Number(trade.volume) * 0.1;
      return {
        pips: Number(pips.toFixed(2)),
        pnl: Number((pips * valuePerPip).toFixed(4)),
        exitPrice
      };
    }

    function computeSlTpPrices(direction, entryPrice, slPips, tpPips, pipDigits = 5) {
      const pip = getPipValue(pipDigits);
      const slN = Number(slPips) > 0 ? Number(slPips) : 0;
      const tpN = Number(tpPips) > 0 ? Number(tpPips) : 0;
      let slPrice = null;
      let tpPrice = null;
      if (slN > 0) {
        slPrice = direction === 'BUY' ? entryPrice - slN * pip : entryPrice + slN * pip;
        slPrice = Number(slPrice.toFixed(pipDigits));
      }
      if (tpN > 0) {
        tpPrice = direction === 'BUY' ? entryPrice + tpN * pip : entryPrice - tpN * pip;
        tpPrice = Number(tpPrice.toFixed(pipDigits));
      }
      return { slPrice, tpPrice };
    }

    function validateOpen({ direction, volume, quoteObj, openTrades, signalId, isStale, wsConnected, nowMs }) {
      if (wsConnected === false) return { ok: false, error: 'Feed Deriv desconectado. Operação bloqueada por proteção.' };
      const tickAge = quoteObj?.receivedAt ? (nowMs || Date.now()) - quoteObj.receivedAt : 0;
      if (isStale || (quoteObj?.receivedAt && tickAge > config.staleThresholdMs)) {
        return { ok: false, error: 'Preço desatualizado (stale). Aguardando ticks reais da Deriv.' };
      }
      if (direction !== 'BUY' && direction !== 'SELL') {
        return { ok: false, error: 'Direção inválida.' };
      }
      const vol = Number(volume);
      if (!Number.isFinite(vol) || vol <= 0) {
        return { ok: false, error: 'Volume/stake inválido.' };
      }
      const q = Number(quoteObj?.quote ?? quoteObj?.price ?? 0);
      if (!Number.isFinite(q) || q <= 0) {
        return { ok: false, error: 'Sem preço real válido para executar.' };
      }
      if (signalId && usedSignalIds.has(signalId)) {
        return { ok: false, error: 'Sinal duplicado bloqueado (já originou operação).' };
      }
      const active = Array.isArray(openTrades) ? openTrades.filter((t) => t.status === 'ABERTA') : [];
      if (active.length >= config.maxConcurrentOps) {
        return { ok: false, error: `Limite máximo de ${config.maxConcurrentOps} operações simultâneas atingido.` };
      }
      const curExposure = active.reduce((sum, t) => sum + Number(t.volume || 0), 0);
      if (curExposure + vol > config.maxExposure) {
        return { ok: false, error: `Exposição máxima (${config.maxExposure}) seria ultrapassada.` };
      }
      if (config.sessionMaxLoss > 0 && sessionRealizedLoss >= config.sessionMaxLoss) {
        return { ok: false, error: `Limite de perda da sessão ($${config.sessionMaxLoss.toFixed(2)}) atingido.` };
      }
      return { ok: true };
    }

    function openTrade(params) {
      const check = validateOpen(params);
      if (!check.ok) return check;
      const pricing = resolveEntryPricing(params.direction, params.quoteObj);
      const pipDigits = params.pipDigits || 5;
      const slTp = computeSlTpPrices(params.direction, pricing.entryPrice, params.slPips, params.tpPips, pipDigits);
      const id = params.id || `fxtr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      if (params.signalId) usedSignalIds.add(params.signalId);

      const trade = {
        id,
        executionMode: 'SIMULADOR',
        symbol: params.symbol,
        pairName: params.pairName || params.symbol,
        direction: params.direction,
        sourceType: params.sourceType || 'MANUAL',
        sourceId: params.sourceId || null,
        sourceName: params.sourceName || 'Manual',
        strategyId: params.strategyId || null,
        aiId: params.aiId || null,
        robotId: params.robotId || null,
        signalId: params.signalId || null,
        timeframe: params.timeframe || '1m',
        volume: Number(params.volume),
        entryPrice: pricing.entryPrice,
        exitPrice: null,
        bidAtEntry: pricing.bid,
        askAtEntry: pricing.ask,
        spreadAtEntry: pricing.spread,
        priceSource: pricing.priceSource,
        slPrice: slTp.slPrice,
        tpPrice: slTp.tpPrice,
        pnl: 0,
        outcome: 'OPEN',
        status: 'ABERTA',
        openedAt: new Date(params.nowMs || Date.now()).toISOString(),
        closedAt: null,
        durationSec: 0,
        notes: params.notes || ''
      };
      return { ok: true, trade };
    }

    function checkAutoClose(trade, quoteObj, pipDigits = 5) {
      if (!trade || trade.status !== 'ABERTA') return null;
      const exitPrice = resolveExitPrice(trade.direction, quoteObj);
      if (!exitPrice) return null;
      let hit = null;
      if (trade.direction === 'BUY') {
        if (trade.slPrice !== null && exitPrice <= trade.slPrice) hit = 'SL';
        else if (trade.tpPrice !== null && exitPrice >= trade.tpPrice) hit = 'TP';
      } else {
        if (trade.slPrice !== null && exitPrice >= trade.slPrice) hit = 'SL';
        else if (trade.tpPrice !== null && exitPrice <= trade.tpPrice) hit = 'TP';
      }
      if (!hit) return null;
      return { reason: hit, ...computeSimulatedPnl(trade, quoteObj, pipDigits) };
    }

    function closeTrade(trade, quoteObj, pipDigits = 5, reason = 'MANUAL', nowMs) {
      const calc = computeSimulatedPnl(trade, quoteObj, pipDigits);
      const closedMs = nowMs || Date.now();
      const openedMs = new Date(trade.openedAt).getTime() || closedMs;
      const outcome = calc.pnl > 0 ? 'WIN' : calc.pnl < 0 ? 'LOSS' : 'NEUTRAL';
      const status = outcome === 'WIN' ? 'WIN' : outcome === 'LOSS' ? 'LOSS' : 'FECHADA';
      if (calc.pnl < 0) sessionRealizedLoss += Math.abs(calc.pnl);
      return {
        ...trade,
        exitPrice: calc.exitPrice,
        pnl: calc.pnl,
        outcome,
        status,
        closedAt: new Date(closedMs).toISOString(),
        durationSec: Math.max(0, Math.round((closedMs - openedMs) / 1000)),
        notes: trade.notes ? `${trade.notes} | Saída: ${reason}` : `Saída: ${reason}`
      };
    }

    function setLimits(next) {
      if (Number.isFinite(Number(next.maxConcurrentOps))) config.maxConcurrentOps = Math.max(1, Number(next.maxConcurrentOps));
      if (Number.isFinite(Number(next.maxExposure))) config.maxExposure = Math.max(0.01, Number(next.maxExposure));
      if (Number.isFinite(Number(next.sessionMaxLoss))) config.sessionMaxLoss = Math.max(0, Number(next.sessionMaxLoss));
    }

    function resetSessionLoss() {
      sessionRealizedLoss = 0;
    }

    return {
      name: 'SimulationExecutionProvider',
      mode: 'SIMULADOR',
      enabled: true,
      config,
      getSessionLoss: () => sessionRealizedLoss,
      resetSessionLoss,
      setLimits,
      resolveEntryPricing,
      resolveExitPrice,
      computeSimulatedPnl,
      computeSlTpPrices,
      validateOpen,
      openTrade,
      checkAutoClose,
      closeTrade,
      registerUsedSignal: (id) => { if (id) usedSignalIds.add(id); }
    };
  }

  // ── 3) MARKET DATA PROVIDER (reutiliza conexão Deriv existente!) ──────────
  function createMarketDataProvider() {
    let attachedWs = null;
    let dedicatedFallbackWs = null;
    let messageHandler = null;
    let openHandler = null;
    let closeHandler = null;
    let reqCounter = 910000;
    const pending = new Map(); // reqId -> { resolve, reject, timer, sentAt }
    const activeSubs = new Map(); // symbol -> subscription_id

    const state = {
      wsState: 'DISCONNECTED', // CONNECTED | RECONNECTING | DISCONNECTED
      wsSource: 'none', // 'shared_public' | 'shared_auth' | 'dedicated_public_fallback'
      lastTickAt: 0,
      lastLatencyMs: null,
      tickTimestamps: [],
      errorCount: 0,
      lastError: null,
      discoveredPairs: [],
      contractsCache: {},
      dedupeKeys: new Set(),
      dedupeQueue: []
    };

    const listeners = {
      symbols: [],
      tick: [],
      candles: [],
      status: []
    };

    function emit(ev, payload) {
      const arr = listeners[ev] || [];
      for (const fn of arr) {
        try { fn(payload); } catch (e) { console.warn('[ForexData] listener err:', e); }
      }
    }

    function on(ev, fn) {
      if (listeners[ev] && typeof fn === 'function') listeners[ev].push(fn);
    }

    function getSharedWsCandidate() {
      if (root?.state?.publicWs && root.state.publicWs.readyState === 1) {
        return { ws: root.state.publicWs, source: 'shared_public' };
      }
      if (root?.state?.authWs && root.state.authWs.readyState === 1) {
        return { ws: root.state.authWs, source: 'shared_auth' };
      }
      return null;
    }

    function handleRawMessage(ev) {
      let msg = null;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (!msg) return;

      // Resolver request/response pendentes do módulo Forex (req_id >= 910000)
      if (msg.req_id && pending.has(msg.req_id)) {
        const p = pending.get(msg.req_id);
        pending.delete(msg.req_id);
        clearTimeout(p.timer);
        if (p.sentAt) state.lastLatencyMs = Math.max(1, Date.now() - p.sentAt);
        if (msg.error) {
          state.errorCount += 1;
          state.lastError = msg.error.message || msg.error.code || 'Erro Deriv';
          p.reject(new Error(state.lastError));
        } else {
          p.resolve(msg);
        }
      }

      // Tick em tempo real (aceita todos os ticks Forex ativos e atualiza preço sem travar)
      if (msg.msg_type === 'tick' && msg.tick) {
        const t = msg.tick;
        const sym = String(t.symbol || '');
        if (!sym || (!activeSubs.has(sym) && !/^frx/i.test(sym))) return;
        if (t.id && activeSubs.has(sym)) {
          activeSubs.set(sym, t.id);
        }
        const quote = Number(t.quote);
        const epoch = Number(t.epoch);
        if (!Number.isFinite(quote) || !Number.isFinite(epoch) || quote <= 0) return;

        // Dedupe inclui subId/bid/ask/epoch para NUNCA descartar variação real no mesmo segundo
        const bid = Number.isFinite(Number(t.bid)) ? Number(t.bid) : null;
        const ask = Number.isFinite(Number(t.ask)) ? Number(t.ask) : null;
        const key = `${sym}|${epoch}|${quote}|${bid ?? ''}|${ask ?? ''}`;
        if (state.dedupeKeys.has(key)) return;
        state.dedupeKeys.add(key);
        state.dedupeQueue.push(key);
        if (state.dedupeQueue.length > 600) {
          const old = state.dedupeQueue.shift();
          state.dedupeKeys.delete(old);
        }

        const spread = bid !== null && ask !== null && ask >= bid ? Number((ask - bid).toFixed(8)) : null;
        const ind = getIndicators();
        const pipDigits = ind ? ind.pipDigitsFromStep(t.pip_size ?? 5) : 5;
        const nowMs = Date.now();
        state.lastTickAt = nowMs;
        state.tickTimestamps.push(nowMs);
        while (state.tickTimestamps.length && nowMs - state.tickTimestamps[0] > 10000) {
          state.tickTimestamps.shift();
        }

        emit('tick', {
          symbol: sym,
          price: quote,
          quote,
          bid,
          ask,
          spread,
          pipDigits,
          epoch,
          subId: t.id || null,
          receivedAt: nowMs
        });
      }
    }

    function detachCurrentWs() {
      if (attachedWs && messageHandler) {
        try { attachedWs.removeEventListener('message', messageHandler); } catch {}
        try { attachedWs.removeEventListener('close', closeHandler); } catch {}
      }
      attachedWs = null;
      messageHandler = null;
    }

    let reconnectTimer = null;
    let isDisposed = false;
    let connectPromise = null;

    function attachWs(ws, source) {
      if (attachedWs === ws) return;
      detachCurrentWs();
      attachedWs = ws;
      state.wsSource = source;
      state.wsState = ws.readyState === 1 ? 'CONNECTED' : 'RECONNECTING';
      messageHandler = handleRawMessage;
      closeHandler = () => {
        if (attachedWs === ws) {
          state.wsState = 'DISCONNECTED';
          attachedWs = null;
          dedicatedFallbackWs = null;
          // Rejeitar pendentes antigos para nunca travar promises na troca de par
          for (const [rid, p] of pending.entries()) {
            clearTimeout(p.timer);
            pending.delete(rid);
            p.reject(new Error('Conexão Deriv fechada; a reconectar...'));
          }
          emit('status', getHealth());
          if (!isDisposed && !reconnectTimer) {
            reconnectTimer = setTimeout(async () => {
              reconnectTimer = null;
              try {
                await ensureConnected();
                // Resubscrever símbolos ativos após reconexão
                const syms = [...activeSubs.keys()];
                activeSubs.clear();
                for (const s of syms) {
                  try { await subscribeTicks(s); } catch {}
                }
              } catch {}
            }, 2500);
          }
        }
      };
      ws.addEventListener('message', messageHandler);
      ws.addEventListener('close', closeHandler);
      emit('status', getHealth());
    }

    async function ensureConnected() {
      // Usa SEMPRE o stream público isolado do módulo Forex para que
      // `forget_all: 'ticks'` da tela Digits/Híbrida/etc. NUNCA congele os candles Forex!
      // (Nenhuma segunda autenticação é criada — continua usando o mesmo PUBLIC_WS da app.)
      if (dedicatedFallbackWs && dedicatedFallbackWs.readyState === 1) {
        attachWs(dedicatedFallbackWs, 'forex_public_stream');
        return dedicatedFallbackWs;
      }
      if (connectPromise) return connectPromise;

      const wsUrl = root?.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
      state.wsState = 'RECONNECTING';
      emit('status', getHealth());

      connectPromise = new Promise((resolve, reject) => {
        let settled = false;
        const ws = new WebSocket(wsUrl);
        dedicatedFallbackWs = ws;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          connectPromise = null;
          try { ws.close(); } catch {}
          state.wsState = 'DISCONNECTED';
          state.lastError = 'Timeout ao ligar ao stream público Deriv.';
          emit('status', getHealth());
          reject(new Error(state.lastError));
        }, 12000);
        openHandler = () => {
          if (settled) return;
          settled = true;
          connectPromise = null;
          clearTimeout(timer);
          attachWs(ws, 'forex_public_stream');
          resolve(ws);
        };
        ws.addEventListener('open', openHandler, { once: true });
        ws.addEventListener('error', () => {
          if (settled) return;
          settled = true;
          connectPromise = null;
          clearTimeout(timer);
          state.wsState = 'DISCONNECTED';
          state.errorCount += 1;
          state.lastError = 'Erro de rede no WebSocket Deriv.';
          emit('status', getHealth());
          reject(new Error(state.lastError));
        }, { once: true });
      });
      return connectPromise;
    }

    async function sendRequest(payload, timeoutMs = 12000) {
      const ws = await ensureConnected();
      if (!ws || ws.readyState !== 1) throw new Error('WebSocket Deriv ainda não está aberto.');
      const id = ++reqCounter;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          state.errorCount += 1;
          state.lastError = 'Timeout na resposta da Deriv.';
          reject(new Error(state.lastError));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer, sentAt: Date.now() });
        try {
          ws.send(JSON.stringify({ ...payload, req_id: id }));
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(err);
        }
      });
    }

    function normalizeSymbol(raw) {
      const sym = raw.underlying_symbol || raw.symbol || '';
      const name = raw.underlying_symbol_name || raw.display_name || sym;
      const parts = name.includes('/') ? name.split('/') : [sym.slice(3, 6), sym.slice(6, 9)];
      const ind = getIndicators();
      const rawPip = raw.pip_size ?? raw.pip ?? 0.00001;
      const pipDigits = ind ? ind.pipDigitsFromStep(rawPip) : 5;
      return {
        symbol: sym,
        pairName: name,
        baseCurrency: (parts[0] || '').trim(),
        quoteCurrency: (parts[1] || '').trim(),
        submarket: raw.submarket || 'forex',
        pipStep: Number(rawPip) > 0 && Number(rawPip) < 1 ? Number(rawPip) : Math.pow(10, -pipDigits),
        pipDigits,
        isOpen: Number(raw.exchange_is_open) === 1 && Number(raw.is_trading_suspended) !== 1,
        isSuspended: Number(raw.is_trading_suspended) === 1,
        tradeCount: Number(raw.trade_count) || 0
      };
    }

    async function discoverForexSymbols() {
      // Sem product_type — verificado ao vivo na Deriv v1 options WS
      const res = await sendRequest({ active_symbols: 'brief' });
      const all = Array.isArray(res.active_symbols) ? res.active_symbols : [];
      const forex = all
        .filter((s) => s.market === 'forex' || /^frx/i.test(s.underlying_symbol || s.symbol || ''))
        .map(normalizeSymbol)
        .filter((s) => s.symbol)
        .sort((a, b) => {
          if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
          if (a.submarket !== b.submarket) return a.submarket === 'major_pairs' ? -1 : 1;
          return a.pairName.localeCompare(b.pairName);
        });
      state.discoveredPairs = forex;
      emit('symbols', forex);
      return forex;
    }

    async function inspectContractsFor(symbol) {
      if (state.contractsCache[symbol]) return state.contractsCache[symbol];
      try {
        // Sem currency — verificado ao vivo na Deriv v1 options WS
        const res = await sendRequest({ contracts_for: symbol });
        const avail = res.contracts_for?.available || [];
        const cats = [...new Set(avail.map((c) => c.contract_category_display || c.contract_category).filter(Boolean))];
        const info = {
          symbol,
          count: avail.length,
          categories: cats,
          sample: avail.slice(0, 6).map((c) => ({
            type: c.contract_type,
            category: c.contract_category,
            minDur: c.min_contract_duration,
            maxDur: c.max_contract_duration
          })),
          checkedAt: Date.now()
        };
        state.contractsCache[symbol] = info;
        return info;
      } catch (err) {
        return { symbol, count: 0, categories: [], error: err.message, checkedAt: Date.now() };
      }
    }

    async function fetchCandles(symbol, tfId = '1m', count = 180) {
      const tf = getTfMeta(tfId);
      if (!tf.derivGranularity) {
        // Timeframes sub-minuto (10s/30s): constrói candles a partir de ticks reais históricos
        const res = await sendRequest({
          ticks_history: symbol,
          end: 'latest',
          count: Math.min(400, Math.max(120, count * 6)),
          style: 'ticks'
        });
        const ind = getIndicators();
        const pipDigits = ind ? ind.pipDigitsFromStep(res.pip_size ?? 5) : 5;
        const times = res.history?.times || [];
        const prices = res.history?.prices || [];
        const buckets = new Map();
        for (let i = 0; i < times.length; i++) {
          const ep = Number(times[i]);
          const pr = Number(prices[i]);
          if (!Number.isFinite(ep) || !Number.isFinite(pr)) continue;
          const bEp = Math.floor(ep / tf.sec) * tf.sec;
          const ex = buckets.get(bEp);
          if (!ex) buckets.set(bEp, { epoch: bEp, open: pr, high: pr, low: pr, close: pr });
          else {
            ex.high = Math.max(ex.high, pr);
            ex.low = Math.min(ex.low, pr);
            ex.close = pr;
          }
        }
        const candles = [...buckets.values()].sort((a, b) => a.epoch - b.epoch).slice(-count);
        emit('candles', { symbol, timeframe: tfId, candles, pipDigits, tickAggregated: true });
        return { candles, pipDigits, tickAggregated: true };
      }

      const res = await sendRequest({
        ticks_history: symbol,
        end: 'latest',
        count: Math.min(500, Math.max(30, count)),
        granularity: tf.derivGranularity,
        style: 'candles'
      });
      const ind = getIndicators();
      const pipDigits = ind ? ind.pipDigitsFromStep(res.pip_size ?? 5) : 5;
      const candles = (res.candles || []).map((c) => ({
        epoch: Number(c.epoch),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close)
      })).sort((a, b) => a.epoch - b.epoch);
      emit('candles', { symbol, timeframe: tfId, candles, pipDigits, tickAggregated: false });
      return { candles, pipDigits, tickAggregated: false };
    }

    async function switchSymbolTicks(newSymbol) {
      // Como este socket é dedicado ao módulo Forex, forget_all:'ticks' aqui
      // NUNCA afeta o socket principal de Digits/Híbrida/Rise&Fall/Accumulators/Turbos!
      activeSubs.clear();
      try {
        await sendRequest({ forget_all: 'ticks' }, 6000);
      } catch {}
      return subscribeTicks(newSymbol);
    }

    async function subscribeTicks(symbol) {
      if (activeSubs.has(symbol) && activeSubs.get(symbol)) return;
      activeSubs.set(symbol, null);
      try {
        const res = await sendRequest({ ticks: symbol, subscribe: 1 });
        if (res.subscription?.id) {
          activeSubs.set(symbol, res.subscription.id);
        }
      } catch (err) {
        if (/already subscribed/i.test(String(err?.message || ''))) {
          return;
        }
        activeSubs.delete(symbol);
        throw err;
      }
    }

    async function unsubscribeTicks(symbol) {
      const subId = activeSubs.get(symbol);
      activeSubs.delete(symbol);
      if (subId && attachedWs && attachedWs.readyState === 1) {
        try { attachedWs.send(JSON.stringify({ forget: subId, req_id: ++reqCounter })); } catch {}
      }
    }

    async function ping() {
      const t0 = Date.now();
      try {
        await sendRequest({ ping: 1 }, 6000);
        state.lastLatencyMs = Math.max(1, Date.now() - t0);
        return state.lastLatencyMs;
      } catch {
        return null;
      }
    }

    function getHealth() {
      const now = Date.now();
      const wsOpen = Boolean(attachedWs && attachedWs.readyState === 1);
      const tickAgeMs = state.lastTickAt ? now - state.lastTickAt : null;
      const stale = !wsOpen || tickAgeMs === null || tickAgeMs > 12000;
      const recentTicks10s = state.tickTimestamps.filter((ts) => now - ts <= 10000).length;
      const tickRate = Number((recentTicks10s / 10).toFixed(2));
      return {
        wsConnected: wsOpen,
        wsState: wsOpen ? 'CONNECTED' : state.wsState,
        wsSource: state.wsSource,
        tickAgeMs,
        stale,
        tickRatePerSec: tickRate,
        latencyMs: state.lastLatencyMs,
        errorCount: state.errorCount,
        lastError: state.lastError,
        subscribedSymbols: [...activeSubs.keys()],
        discoveredCount: state.discoveredPairs.length
      };
    }

    function updateCandleWithTick(candles, tick, tfId) {
      const tf = getTfMeta(tfId);
      const bucketEpoch = Math.floor(tick.epoch / tf.sec) * tf.sec;
      const list = Array.isArray(candles) ? candles : [];
      const last = list[list.length - 1];
      let closedJustNow = null;

      if (!last || bucketEpoch > last.epoch) {
        if (last) {
          last.finalized = true;
          closedJustNow = { ...last };
        }
        list.push({
          epoch: bucketEpoch,
          open: tick.price,
          high: tick.price,
          low: tick.price,
          close: tick.price,
          finalized: false
        });
        if (list.length > 500) list.shift();
      } else if (bucketEpoch === last.epoch) {
        last.high = Math.max(last.high, tick.price);
        last.low = Math.min(last.low, tick.price);
        last.close = tick.price;
      }
      // Ignora ticks fora de ordem para candle anterior já fechado
      return { candles: list, closedJustNow, openCandle: list[list.length - 1] || null };
    }

    function dispose() {
      isDisposed = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      for (const sym of [...activeSubs.keys()]) {
        unsubscribeTicks(sym);
      }
      detachCurrentWs();
      if (dedicatedFallbackWs) {
        try { dedicatedFallbackWs.close(); } catch {}
        dedicatedFallbackWs = null;
      }
    }

    return {
      on,
      ensureConnected,
      discoverForexSymbols,
      inspectContractsFor,
      fetchCandles,
      subscribeTicks,
      switchSymbolTicks,
      unsubscribeTicks,
      updateCandleWithTick,
      ping,
      getHealth,
      getPairs: () => state.discoveredPairs,
      dispose
    };
  }

  return {
    TIMEFRAMES,
    getTfMeta,
    createMarketDataProvider,
    createSimulationProvider,
    DerivExecutionProvider
  };
});
