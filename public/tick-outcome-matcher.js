/**
 * ============================================================================
 * DERIV TICK OUTCOME MATCHER — IDENTIFICAÇÃO EXATA DO TICK DE LIQUIDAÇÃO
 * - Elimina heurísticas frouxas (±2s / Date.now()) e atrasos visuais
 * - Isolamento estrito por (scope, sessionId, marketId) e deduplicação por contractId
 * - Suporte a ticks imediatos, confirmações atrasadas após novos ticks e fila pendente
 * - Se não for possível identificar o tick com precisão segura, abstém-se e regista aviso
 * ============================================================================
 */
(function (global) {
  'use strict';

  const DEFAULT_TTL_MS = 18000;
  const PRICE_EPS = 1e-6;
  const MAX_SETTLED_CACHE = 400;

  let _sessionSeq = 0;
  const _activeSessions = new Map(); // scope::market -> sessionId
  const _settledByScope = new Map(); // scope -> { list: [], set: Set }

  function _scopeKey(scope, marketId) {
    return `${String(scope || 'default')}::${String(marketId || '*')}`;
  }

  function _getSettledTracker(scope) {
    const k = String(scope || 'default');
    let tracker = _settledByScope.get(k);
    if (!tracker) {
      tracker = { list: [], set: new Set() };
      _settledByScope.set(k, tracker);
    }
    return tracker;
  }

  function _markContractSettled(scope, contractId) {
    if (!contractId) return;
    const cid = String(contractId);
    const tracker = _getSettledTracker(scope);
    if (tracker.set.has(cid)) return;
    tracker.set.add(cid);
    tracker.list.push(cid);
    if (tracker.list.length > MAX_SETTLED_CACHE) {
      const oldest = tracker.list.shift();
      tracker.set.delete(oldest);
    }
  }

  function _hasContractSettled(scope, contractId) {
    if (!contractId) return false;
    return _getSettledTracker(scope).set.has(String(contractId));
  }

  function getSessionId(scope, marketId) {
    const key = _scopeKey(scope, marketId);
    if (!_activeSessions.has(key)) {
      _activeSessions.set(key, `${key}#${++_sessionSeq}`);
    }
    return _activeSessions.get(key);
  }

  function resetSession(scope, marketId) {
    const key = _scopeKey(scope, marketId);
    const nextId = `${key}#${++_sessionSeq}`;
    _activeSessions.set(key, nextId);
    return nextId;
  }

  function _numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function _priceMatches(a, b) {
    const na = _numOrNull(a);
    const nb = _numOrNull(b);
    if (na === null || nb === null) return false;
    return Math.abs(na - nb) < PRICE_EPS;
  }

  function _computeDigit(price, pipSize, displayValue) {
    if (displayValue !== null && displayValue !== undefined) {
      const cleaned = String(displayValue).trim().replace(/[^0-9]/g, '');
      if (cleaned.length > 0) {
        return Number(cleaned.slice(-1));
      }
    }
    const n = _numOrNull(price);
    if (n === null) return 0;
    const pip = _numOrNull(pipSize);
    if (pip !== null) {
      const fixed = n.toFixed(Math.min(8, Math.max(0, Math.floor(pip))));
      return Number(fixed.replace('.', '').slice(-1));
    }
    const parts = String(price).split('.');
    const tail = parts[1] ? parts[1].slice(-1) : parts[0].slice(-1);
    return Number(tail || 0);
  }

  /**
   * Extrai exclusivamente coordenadas autoritativas do tick de encerramento.
   * Nunca recorre a Date.now() nem a aproximações artificiais.
   */
  function extractSettlementHint(src) {
    if (!src || typeof src !== 'object') {
      return { tickId: null, epoch: 0, price: null, displayValue: null, source: 'none' };
    }

    const statusLow = String(src.status || '').toLowerCase();
    const isClosed =
      src.is_sold === 1 ||
      src.is_sold === true ||
      statusLow === 'won' ||
      statusLow === 'lost' ||
      Number(src.is_expired) === 1;

    let tickId = src.exitTickId || src.exit_tick_id || src.tickId || null;
    let epoch = _numOrNull(
      src.exit_tick_time ??
      src.exitEpoch ??
      src.exit_spot_time ??
      src.sell_spot_time ??
      src.date_expiry ??
      (isClosed ? src.current_spot_time : null)
    );
    let price = _numOrNull(
      src.exit_tick ??
      src.exitPrice ??
      src.exit_spot ??
      src.sell_spot ??
      (isClosed ? src.current_spot : null)
    );
    let displayValue =
      src.exit_tick_display_value ??
      src.exitDisplayValue ??
      src.exit_spot_display_value ??
      src.sell_spot_display_value ??
      (isClosed ? src.current_spot_display_value : null) ??
      null;
    let source = (src.exit_tick_time || src.exitEpoch)
      ? 'exit_tick_time'
      : (epoch && epoch > 0 ? 'spot_expiry_time' : (tickId ? 'tick_id' : 'none'));

    // Se houver audit_details.tick_stream da Deriv, usar o tick de encerramento oficial
    const stream = src.audit_details && Array.isArray(src.audit_details.tick_stream)
      ? src.audit_details.tick_stream
      : null;
    if (stream && stream.length) {
      let exitStreamTick = null;
      if (epoch && epoch > 0) {
        exitStreamTick = stream.find(st => Number(st.epoch) === epoch && (price === null || _priceMatches(st.tick ?? st.quote ?? st.price, price)));
      }
      if (!exitStreamTick) {
        const flagged = stream.filter(st => st && (st.flag === 'exit_tick' || st.is_exit_tick));
        if (flagged.length) exitStreamTick = flagged[flagged.length - 1];
      }
      if (!exitStreamTick && isClosed) {
        exitStreamTick = stream[stream.length - 1];
      }
      if (exitStreamTick) {
        const stEpoch = _numOrNull(exitStreamTick.epoch);
        const stPrice = _numOrNull(exitStreamTick.tick ?? exitStreamTick.quote ?? exitStreamTick.price);
        const stDisp = exitStreamTick.tick_display_value ?? exitStreamTick.display_value ?? null;
        if (stEpoch && stEpoch > 0 && (!epoch || Math.abs(epoch - stEpoch) <= 2)) {
          epoch = stEpoch;
          source = 'audit_tick_stream';
        }
        if (stPrice !== null && (price === null || _priceMatches(price, stPrice))) {
          price = stPrice;
        }
        if (!displayValue && stDisp) {
          displayValue = stDisp;
        }
      }
    }

    return {
      tickId: tickId ? String(tickId) : null,
      epoch: epoch && epoch > 0 ? Math.floor(epoch) : 0,
      price,
      displayValue: displayValue != null ? String(displayValue) : null,
      source
    };
  }

  function _tickMatchesStrict(tick, target, strictAfterEpoch = 0) {
    if (!tick) return false;
    const tEpoch = Number(tick.epoch || 0);
    const tPrice = _numOrNull(tick.price ?? tick.quote);
    const targetPrice = _numOrNull(target.price);

    // 1. Correspondência exata por tickId
    if (target.tickId && tick.tickId && String(tick.tickId) === String(target.tickId)) {
      if (!target.marketId || !tick.market || String(tick.market) === String(target.marketId)) {
        return true;
      }
    }

    // 2. Correspondência exata por epoch (com verificação de preço se ambos existirem)
    if (target.epoch && target.epoch > 0) {
      if (tEpoch === target.epoch) {
        if (targetPrice !== null && tPrice !== null && !_priceMatches(tPrice, targetPrice)) {
          return false;
        }
        return true;
      }
      // 2b. Tolerância segura ±2s quando o epoch veio de sell_spot_time/date_expiry, exigindo preço idêntico
      if (
        tEpoch > 0 &&
        targetPrice !== null &&
        tPrice !== null &&
        _priceMatches(tPrice, targetPrice) &&
        Math.abs(tEpoch - target.epoch) <= 2 &&
        (strictAfterEpoch <= 0 || tEpoch >= strictAfterEpoch)
      ) {
        return true;
      }
      return false;
    }

    // 3. Sem epoch: exige entryEpoch e preço exato posterior à entrada
    if (targetPrice !== null && tPrice !== null && strictAfterEpoch > 0 && tEpoch > strictAfterEpoch) {
      return _priceMatches(tPrice, targetPrice);
    }

    return false;
  }

  /**
   * Insere ou mescla tick em ordem cronológica preservando marcação win/loss pré-carimbada
   * pelo retorno autoritativo da Deriv (evitando duplicados quando publicWs chega depois).
   */
  function upsertIncomingTick(ticks, tickObj, maxTicks = 500) {
    if (!Array.isArray(ticks) || !tickObj) {
      return { inserted: false, updated: false, tick: tickObj || null, dropped: null };
    }
    const tEpoch = Number(tickObj.epoch || 0);
    const tPrice = _numOrNull(tickObj.price ?? tickObj.quote);

    let existing = null;
    for (let i = ticks.length - 1; i >= 0; i--) {
      const tk = ticks[i];
      if (!tk) continue;
      if (tickObj.tickId && tk.tickId && String(tk.tickId) === String(tickObj.tickId)) {
        existing = tk;
        break;
      }
      const tkEpoch = Number(tk.epoch || 0);
      if (tEpoch > 0 && tkEpoch === tEpoch) {
        if (tPrice === null || _priceMatches(tk.price ?? tk.quote, tPrice)) {
          existing = tk;
          break;
        }
      } else if (
        tk.fromSettlement &&
        tEpoch > 0 &&
        tkEpoch > 0 &&
        Math.abs(tkEpoch - tEpoch) <= 2 &&
        tPrice !== null &&
        _priceMatches(tk.price ?? tk.quote, tPrice)
      ) {
        existing = tk;
        break;
      } else if (tEpoch > 0 && tkEpoch > 0 && tkEpoch < tEpoch - 5) {
        break;
      }
    }

    if (existing) {
      const preservedOutcome = existing.outcome || tickObj.outcome || null;
      const preservedCid = existing.outcomeContractId || tickObj.outcomeContractId;
      if (existing.fromSettlement && !tickObj.fromSettlement && tEpoch > 0) existing.epoch = tEpoch;
      if (tickObj.market && !existing.market) existing.market = tickObj.market;
      if (tickObj.symbol && !existing.symbol) existing.symbol = tickObj.symbol;
      if (tickObj.tickId && (!existing.tickId || existing.fromSettlement)) existing.tickId = tickObj.tickId;
      if (tickObj.pip_size != null) existing.pip_size = tickObj.pip_size;
      if (tickObj.digit !== undefined && existing.digit === undefined) existing.digit = tickObj.digit;
      if (tickObj.dedupKey && !existing.dedupKey) existing.dedupKey = tickObj.dedupKey;
      if (tPrice !== null && existing.price === undefined) existing.price = tPrice;
      if (tPrice !== null && existing.quote === undefined) existing.quote = tPrice;
      if (existing.fromSettlement && !tickObj.fromSettlement) delete existing.fromSettlement;
      existing.outcome = preservedOutcome;
      if (preservedCid) existing.outcomeContractId = preservedCid;
      return { inserted: false, updated: true, tick: existing, dropped: null };
    }

    if (!ticks.length || tEpoch <= 0 || Number(ticks[ticks.length - 1]?.epoch || 0) <= tEpoch) {
      ticks.push(tickObj);
    } else {
      let idx = ticks.length;
      while (idx > 0 && Number(ticks[idx - 1]?.epoch || 0) > tEpoch) {
        idx--;
      }
      ticks.splice(idx, 0, tickObj);
    }

    let dropped = null;
    if (maxTicks > 0 && ticks.length > maxTicks) {
      dropped = ticks.shift();
    }
    return { inserted: true, updated: false, tick: tickObj, dropped };
  }

  function matchOrQueue({
    scope = 'default',
    sessionId = null,
    contractId = null,
    marketId = '',
    ticks = [],
    settlement = {},
    entryEpoch = 0,
    win = false,
    pendingQueue = null,
    onUncertain = null,
    createIfMissing = false,
    pipSize = null,
    maxTicks = 500
  }) {
    const activeSid = getSessionId(scope, marketId);
    const effectiveSid = sessionId || activeSid;
    if (effectiveSid !== activeSid) {
      return { matched: false, staleSession: true, reason: 'session_mismatch' };
    }

    const cid = contractId ? String(contractId) : null;
    if (cid && _hasContractSettled(scope, cid)) {
      return { matched: false, duplicate: true, reason: 'contract_already_marked' };
    }

    const hint = settlement && (settlement.epoch || settlement.tickId || settlement.price !== undefined)
      ? {
          tickId: settlement.tickId ? String(settlement.tickId) : null,
          epoch: _numOrNull(settlement.epoch) > 0 ? Math.floor(Number(settlement.epoch)) : 0,
          price: _numOrNull(settlement.price),
          displayValue: settlement.displayValue ?? settlement.exit_tick_display_value ?? null,
          marketId: String(marketId || settlement.marketId || '')
        }
      : extractSettlementHint(settlement);

    const outcome = win ? 'win' : 'loss';
    const arr = Array.isArray(ticks) ? ticks : [];

    // Caso A: Procurar correspondência exata na lista atual (do mais recente para o mais antigo)
    let matchedTick = null;
    if (hint.tickId || hint.epoch > 0) {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (_tickMatchesStrict(arr[i], hint, Number(entryEpoch || 0))) {
          matchedTick = arr[i];
          break;
        }
      }
    } else if (hint.price !== null && entryEpoch > 0) {
      // Sem epoch: exige unicidade estrita após a entrada para evitar marcar tick errado
      const candidates = [];
      for (let i = arr.length - 1; i >= 0; i--) {
        if (_tickMatchesStrict(arr[i], hint, entryEpoch)) {
          candidates.push(arr[i]);
        }
      }
      if (candidates.length === 1) {
        matchedTick = candidates[0];
      } else if (candidates.length > 1) {
        if (typeof onUncertain === 'function') {
          onUncertain({ reason: 'ambiguous_price_without_epoch', contractId: cid, marketId, candidates: candidates.length });
        }
        return { matched: false, uncertain: true, reason: 'ambiguous_price_without_epoch' };
      }
    }

    if (matchedTick) {
      matchedTick.outcome = outcome;
      if (cid) {
        matchedTick.outcomeContractId = cid;
        _markContractSettled(scope, cid);
      }
      return { matched: true, tick: matchedTick, outcome };
    }

    // Caso B: Coordenadas insuficientes -> abster-se sem marcar tick errado
    if (!hint.tickId && hint.epoch <= 0 && (hint.price === null || !entryEpoch)) {
      if (typeof onUncertain === 'function') {
        onUncertain({ reason: 'missing_settlement_coordinates', contractId: cid, marketId });
      }
      return { matched: false, uncertain: true, reason: 'missing_settlement_coordinates' };
    }

    // Caso C: Se os ticks atuais já avançaram além de um epoch perdido fora da janela do gráfico, não enfileirar no futuro
    if (hint.epoch > 0 && arr.length > 0) {
      const oldestEpoch = Number(arr[0]?.epoch || 0);
      if (oldestEpoch > 0 && hint.epoch < oldestEpoch && (!createIfMissing || (maxTicks > 0 && arr.length >= maxTicks))) {
        if (typeof onUncertain === 'function') {
          onUncertain({ reason: 'settlement_tick_predates_visible_buffer', contractId: cid, marketId, settlementEpoch: hint.epoch, oldestEpoch });
        }
        return { matched: false, uncertain: true, reason: 'settlement_tick_predates_visible_buffer' };
      }
    }

    // Caso C2 (Zero-Delay): Se temos retorno autoritativo da Deriv (epoch + price) e o stream público ainda não entregou o tick,
    // inserimos e acendemos o tick imediatamente com base nos dados oficiais da Deriv!
    if (createIfMissing && Array.isArray(ticks) && hint.epoch > 0 && hint.price !== null) {
      const mkt = String(marketId || hint.marketId || '');
      const pip = _numOrNull(pipSize);
      const digit = _computeDigit(hint.price, pip, hint.displayValue);
      const createdTick = {
        market: mkt,
        symbol: mkt,
        price: hint.price,
        quote: hint.price,
        epoch: hint.epoch,
        digit,
        pip_size: pip !== null ? pip : undefined,
        tickId: hint.tickId || `${mkt || 'MKT'}_${hint.epoch}_${hint.price}`,
        outcome,
        outcomeContractId: cid || undefined,
        fromSettlement: true
      };
      upsertIncomingTick(arr, createdTick, maxTicks);
      if (cid) {
        _markContractSettled(scope, cid);
      }
      return { matched: true, created: true, tick: createdTick, outcome };
    }

    // Caso D: Tick de liquidação ainda vai chegar pelo stream -> guardar na fila isolada por sessão/mercado
    if (Array.isArray(pendingQueue)) {
      const existsIdx = cid ? pendingQueue.findIndex(p => p && p.contractId && String(p.contractId) === cid) : -1;
      const entry = {
        scope,
        sessionId: effectiveSid,
        marketId: String(marketId || ''),
        contractId: cid,
        tickId: hint.tickId,
        epoch: hint.epoch,
        price: hint.price,
        displayValue: hint.displayValue || null,
        entryEpoch: Number(entryEpoch || 0),
        win: Boolean(win),
        outcome,
        expiresAt: Date.now() + DEFAULT_TTL_MS
      };
      if (existsIdx >= 0) pendingQueue[existsIdx] = entry;
      else pendingQueue.push(entry);
      return { matched: false, queued: true };
    }

    return { matched: false, uncertain: true, reason: 'no_queue_available' };
  }

  function applyPendingToTick({
    scope = 'default',
    sessionId = null,
    marketId = '',
    tick = null,
    pendingQueue = null
  }) {
    if (!tick || !Array.isArray(pendingQueue) || !pendingQueue.length) return null;

    const activeSid = getSessionId(scope, marketId);
    const effectiveSid = sessionId || activeSid;
    const nowMs = Date.now();
    const tEpoch = Number(tick.epoch || 0);

    // Purga apenas itens expirados, de sessão obsoleta daquele mercado, ou ultrapassados no mesmo mercado
    for (let i = pendingQueue.length - 1; i >= 0; i--) {
      const p = pendingQueue[i];
      if (!p || p.expiresAt <= nowMs) {
        pendingQueue.splice(i, 1);
      } else if (p.sessionId && p.marketId && p.sessionId !== getSessionId(scope, p.marketId)) {
        pendingQueue.splice(i, 1);
      } else if ((!p.marketId || !marketId || p.marketId === marketId)) {
        if (p.sessionId && p.sessionId !== effectiveSid) {
          pendingQueue.splice(i, 1);
        } else if (p.epoch > 0 && tEpoch > 0 && tEpoch > p.epoch + 60) {
          // Tick já avançou muito além do epoch alvo sem ter correspondido (evitar colisão tardia)
          pendingQueue.splice(i, 1);
        }
      }
    }

    const matchIdx = pendingQueue.findIndex(p => {
      if (p.marketId && marketId && p.marketId !== marketId) return false;
      if (p.sessionId && p.sessionId !== effectiveSid) return false;
      if (p.contractId && _hasContractSettled(scope, p.contractId)) return false;
      return _tickMatchesStrict(tick, p, p.entryEpoch || 0);
    });

    if (matchIdx < 0) return null;

    const matchedItem = pendingQueue.splice(matchIdx, 1)[0];
    tick.outcome = matchedItem.outcome || (matchedItem.win ? 'win' : 'loss');
    if (matchedItem.contractId) {
      tick.outcomeContractId = matchedItem.contractId;
      _markContractSettled(scope, matchedItem.contractId);
    }
    return matchedItem;
  }

  function prunePending({ sessionId = null, marketId = null, pendingQueue = null }) {
    if (!Array.isArray(pendingQueue)) return;
    for (let i = pendingQueue.length - 1; i >= 0; i--) {
      const p = pendingQueue[i];
      if (!p) {
        pendingQueue.splice(i, 1);
        continue;
      }
      if ((marketId && p.marketId !== marketId) || (sessionId && p.sessionId !== sessionId)) {
        pendingQueue.splice(i, 1);
      }
    }
  }

  global.DerivTickOutcomeMatcher = {
    getSessionId,
    resetSession,
    extractSettlementHint,
    matchOrQueue,
    applyPendingToTick,
    upsertIncomingTick,
    prunePending
  };
})(typeof window !== 'undefined' ? window : globalThis);
