/**
 * ============================================================================
 * DERIV PRO BOT — ParceledMartingaleManager (2, 3 ou 4 Etapas)
 * Gestão Universal de Martingale com Recuperação Parcelada em N Etapas
 * Compatível com Browser (window.ParceledMartingaleManager) e Node (module.exports)
 * ============================================================================
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.ParceledMartingaleManager = api.ParceledMartingaleManager;
    root.ParceledMartingale = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const DEBT_EPSILON = 0.005;
  const MAX_PROCESSED_IDS = 300;
  const MAX_SAFE_STAKE = 1000000;

  function round2(n) {
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function normalizeStages(val) {
    const n = Math.round(Number(val));
    if (n === 2 || n === 3 || n === 4) return n;
    if (Number.isFinite(n) && n >= 2 && n <= 4) return n;
    return 2;
  }

  function normalizeBaseStake(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0.35;
    return Math.max(0.01, round2(n));
  }

  function normalizeMaxStake(val) {
    if (val === undefined || val === null || val === '') return 0;
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return round2(n);
  }

  class ParceledMartingaleManager {
    constructor(options = {}) {
      this.baseStake = normalizeBaseStake(options.baseStake ?? options.stake ?? 0.35);
      this.stages = normalizeStages(options.stages ?? options.parts ?? 2);
      this.maxStake = normalizeMaxStake(options.maxStake ?? 0);
      this.lastPayoutRatio = (Number.isFinite(Number(options.payoutRatio)) && Number(options.payoutRatio) > 1.001)
        ? Number(options.payoutRatio)
        : 1.95;
      this.processedTradeIds = [];
      this._processedSet = new Set();
      this.reset();
      if (options.state && typeof options.state === 'object') {
        this.restoreState(options.state);
      }
    }

    configure(options = {}) {
      if (options.baseStake !== undefined || options.stake !== undefined) {
        this.baseStake = normalizeBaseStake(options.baseStake ?? options.stake);
      }
      if (options.stages !== undefined || options.parts !== undefined) {
        this.stages = normalizeStages(options.stages ?? options.parts);
      }
      if (options.maxStake !== undefined) {
        this.maxStake = normalizeMaxStake(options.maxStake);
      }
      if (options.payoutRatio !== undefined && Number.isFinite(Number(options.payoutRatio)) && Number(options.payoutRatio) > 1.001) {
        this.lastPayoutRatio = Number(options.payoutRatio);
      }
      if (!this.recoveryActive) {
        this.currentStake = this._clampStake(this.baseStake);
      } else {
        this.currentStake = this._computeRecoveryStake(this.lastPayoutRatio);
      }
      return this;
    }

    reset() {
      this.recoveryActive = false;
      this.recoveryDebt = 0;
      this.recoveryWins = 0;
      this.recoveryStep = 0;
      this.currentStake = this._clampStake(this.baseStake);
      this.totalLossInCycle = 0;
      this.totalProfitInCycle = 0;
      this.lossStreak = 0;
      this.processedTradeIds = [];
      this._processedSet = new Set();
      return this.getSnapshot();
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

    _clampStake(rawStake, overrideMaxStake) {
      let s = Number(rawStake);
      if (!Number.isFinite(s) || s <= 0) s = this.baseStake;
      s = Math.min(MAX_SAFE_STAKE, Math.max(this.baseStake, round2(s)));
      const cap = overrideMaxStake !== undefined ? normalizeMaxStake(overrideMaxStake) : this.maxStake;
      if (cap > 0) {
        s = Math.min(s, Math.max(this.baseStake, cap));
      }
      return round2(s);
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

      const explicitRatio = Number(res.payoutRatio ?? opts.payoutRatio);
      if (Number.isFinite(explicitRatio) && explicitRatio > 1.001) {
        return explicitRatio;
      }

      if (Number.isFinite(this.lastPayoutRatio) && this.lastPayoutRatio > 1.001) {
        return this.lastPayoutRatio;
      }
      return 1.95;
    }

    _computeRecoveryStake(payoutRatio, overrideMaxStake) {
      const ratio = (Number.isFinite(payoutRatio) && payoutRatio > 1.001) ? payoutRatio : this.lastPayoutRatio;
      const netRatio = Math.max(0.05, ratio - 1);
      const remainingStages = Math.max(1, this.stages - this.recoveryWins);
      if (this.recoveryDebt <= DEBT_EPSILON) {
        return this._clampStake(Math.max(this.baseStake, this.currentStake), overrideMaxStake);
      }
      const needed = (this.recoveryDebt / remainingStages) / netRatio;
      return this._clampStake(Math.max(this.baseStake, needed), overrideMaxStake);
    }

    getStake(opts = {}) {
      if (!this.recoveryActive) {
        return this._clampStake(this.baseStake, opts.maxStake);
      }
      const explicitRatio = Number(opts.payoutRatio);
      if (Number.isFinite(explicitRatio) && explicitRatio > 1.001 && this.recoveryDebt > DEBT_EPSILON) {
        return this._computeRecoveryStake(explicitRatio, opts.maxStake);
      }
      return this._clampStake(this.currentStake, opts.maxStake);
    }

    /**
     * Registra o resultado de uma operação liquidada.
     * Regras obrigatórias A, B, C e D:
     * A) Loss fora de recuperação -> inicia recuperação em N etapas.
     * B) Win em recuperação -> reduz dívida, incrementa recoveryWins; NUNCA reinicia antes de completar N etapas.
     * C) Loss em recuperação -> soma à dívida, preserva recoveryWins já conquistadas e recalcula pelas etapas restantes.
     * D) Ao atingir recoveryWins >= stages -> finaliza se debt <= 0.005, senão inicia novo ciclo parcelado p/ dívida restante.
     */
    recordTrade(res = {}, opts = {}) {
      const tradeId = res.tradeId ?? res.contractId ?? null;
      if (this.hasProcessed(tradeId)) {
        return this.getSnapshot({ duplicate: true });
      }
      if (tradeId !== null && tradeId !== undefined && tradeId !== '') {
        this._markProcessed(tradeId);
      }

      if (opts.payoutRatio !== undefined && Number.isFinite(Number(opts.payoutRatio)) && Number(opts.payoutRatio) > 1.001) {
        this.lastPayoutRatio = Number(opts.payoutRatio);
      }
      if (opts.maxStake !== undefined) {
        this.maxStake = normalizeMaxStake(opts.maxStake);
      }

      const rawStake = Number(res.stake);
      const stake = (Number.isFinite(rawStake) && rawStake > 0) ? rawStake : this.currentStake;
      const rawProfit = res.profit !== undefined ? Number(res.profit) : (res.pl !== undefined ? Number(res.pl) : NaN);
      const rawPayout = res.payout !== undefined ? Number(res.payout) : NaN;
      const win = Boolean(res.win !== undefined ? res.win : (Number.isFinite(rawProfit) && rawProfit > 0));

      const payoutRatio = this._resolvePayoutRatio({ ...res, stake, win, profit: rawProfit, payout: rawPayout }, opts);
      this.lastPayoutRatio = payoutRatio;
      const netRatio = Math.max(0.05, payoutRatio - 1);

      if (win) {
        const netProfit = (Number.isFinite(rawProfit) && rawProfit > 0)
          ? rawProfit
          : ((Number.isFinite(rawPayout) && rawPayout > stake) ? (rawPayout - stake) : (stake * netRatio));
        this.lossStreak = 0;

        if (this.recoveryActive) {
          // Regra B: abate lucro líquido da dívida e avança etapa
          this.recoveryDebt = Math.max(0, round2(this.recoveryDebt - Math.max(0, netProfit)));
          this.totalProfitInCycle = round2(this.totalProfitInCycle + Math.max(0, netProfit));
          this.recoveryWins += 1;

          // Regra D: verificação de conclusão de etapas
          if (this.recoveryWins >= this.stages) {
            if (this.recoveryDebt <= DEBT_EPSILON) {
              // Ciclo parcelado concluído com dívida quitada
              this.recoveryActive = false;
              this.recoveryDebt = 0;
              this.recoveryWins = 0;
              this.recoveryStep = 0;
              this.totalLossInCycle = 0;
              this.totalProfitInCycle = 0;
              this.currentStake = this._clampStake(this.baseStake);
            } else {
              // Sobrou dívida (ex.: payout baixo ou cap de maxStake) -> inicia novo ciclo parcelado
              this.recoveryActive = true;
              this.recoveryWins = 0;
              this.recoveryStep = 1;
              const needed = (this.recoveryDebt / this.stages) / netRatio;
              this.currentStake = this._clampStake(Math.max(this.baseStake, needed));
            }
          } else {
            // Ainda faltam etapas (recoveryWins < stages): NUNCA reiniciar para stake base
            this.recoveryActive = true;
            this.recoveryStep = this.recoveryWins + 1;
            if (this.recoveryDebt > DEBT_EPSILON) {
              const remainingStages = Math.max(1, this.stages - this.recoveryWins);
              const needed = (this.recoveryDebt / remainingStages) / netRatio;
              this.currentStake = this._clampStake(Math.max(this.baseStake, needed));
            } else {
              // Se a dívida já zerou antecipadamente no meio das etapas, mantém a stake da parcela atual
              this.currentStake = this._clampStake(Math.max(this.baseStake, this.currentStake, stake));
            }
          }
        } else {
          // Win fora da recuperação mantém stake base
          this.recoveryActive = false;
          this.recoveryDebt = 0;
          this.recoveryWins = 0;
          this.recoveryStep = 0;
          this.totalLossInCycle = 0;
          this.totalProfitInCycle = 0;
          this.currentStake = this._clampStake(this.baseStake);
        }
      } else {
        // LOSS
        const lossAmount = Number.isFinite(res.loss)
          ? Math.abs(Number(res.loss))
          : ((Number.isFinite(rawProfit) && rawProfit < 0) ? Math.abs(rawProfit) : stake);

        this.lossStreak += 1;
        this.recoveryDebt = round2(this.recoveryDebt + Math.max(0, lossAmount));
        this.totalLossInCycle = round2(this.totalLossInCycle + Math.max(0, lossAmount));

        if (!this.recoveryActive) {
          // Regra A: perda fora de recuperação -> ativa N etapas
          this.recoveryActive = true;
          this.recoveryWins = 0;
          this.recoveryStep = 1;
          const needed = (this.recoveryDebt / this.stages) / netRatio;
          this.currentStake = this._clampStake(Math.max(this.baseStake, needed));
        } else {
          // Regra C: perda durante recuperação -> preserva recoveryWins já conquistados
          this.recoveryActive = true;
          this.recoveryStep = Math.min(this.stages, this.recoveryWins + 1);
          const remainingStages = Math.max(1, this.stages - this.recoveryWins);
          const needed = (this.recoveryDebt / remainingStages) / netRatio;
          this.currentStake = this._clampStake(Math.max(this.baseStake, needed));
        }
      }

      return this.getSnapshot();
    }

    getSnapshot(extra = {}) {
      return {
        recoveryActive: Boolean(this.recoveryActive),
        recoveryDebt: round2(this.recoveryDebt),
        recoveryWins: this.recoveryWins,
        recoveryStep: this.recoveryStep,
        stages: this.stages,
        baseStake: this.baseStake,
        currentStake: this.currentStake,
        maxStake: this.maxStake,
        totalLossInCycle: round2(this.totalLossInCycle),
        totalProfitInCycle: round2(this.totalProfitInCycle),
        lossStreak: this.lossStreak,
        lastPayoutRatio: this.lastPayoutRatio,
        ...extra
      };
    }

    exportState() {
      return {
        ...this.getSnapshot(),
        processedTradeIds: this.processedTradeIds.slice(-MAX_PROCESSED_IDS)
      };
    }

    restoreState(data) {
      if (!data || typeof data !== 'object') return this;
      if (data.baseStake !== undefined) this.baseStake = normalizeBaseStake(data.baseStake);
      if (data.stages !== undefined) this.stages = normalizeStages(data.stages);
      if (data.maxStake !== undefined) this.maxStake = normalizeMaxStake(data.maxStake);
      if (Number.isFinite(Number(data.lastPayoutRatio)) && Number(data.lastPayoutRatio) > 1.001) {
        this.lastPayoutRatio = Number(data.lastPayoutRatio);
      }
      this.recoveryActive = Boolean(data.recoveryActive);
      this.recoveryDebt = Math.max(0, round2(Number(data.recoveryDebt || 0)));
      this.recoveryWins = Math.max(0, Math.floor(Number(data.recoveryWins || 0)));
      this.recoveryStep = Math.max(0, Math.floor(Number(data.recoveryStep || 0)));
      this.totalLossInCycle = Math.max(0, round2(Number(data.totalLossInCycle || 0)));
      this.totalProfitInCycle = Math.max(0, round2(Number(data.totalProfitInCycle || 0)));
      this.lossStreak = Math.max(0, Math.floor(Number(data.lossStreak || 0)));
      this.currentStake = this._clampStake(
        this.recoveryActive ? (Number(data.currentStake) || this.baseStake) : this.baseStake
      );
      this.processedTradeIds = Array.isArray(data.processedTradeIds)
        ? data.processedTradeIds.map(String).slice(-MAX_PROCESSED_IDS)
        : [];
      this._processedSet = new Set(this.processedTradeIds);
      return this;
    }
  }

  return {
    ParceledMartingaleManager,
    DEBT_EPSILON,
    normalizeStages
  };
});
