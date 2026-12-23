/**
 * ============================================================================
 * KAIZÉN DERIV PRO BOT — TRADE RESULT SOUND ENGINE (WIN / LOSS)
 * Síntese Web Audio 100% offline/nativa, sem dependência de arquivos externos.
 * Deduplicação rigorosa por tradeId e controle de autoplay em Desktop/Android.
 * ============================================================================
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TradeSoundEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const STORAGE_KEY = 'deriv_pro_sound_settings_v1';
  const MAX_SEEN_IDS = 400;

  function clampVol(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.7;
    return Math.min(1, Math.max(0, Math.round(n * 100) / 100));
  }

  class SoundEngineClass {
    constructor() {
      this.settings = {
        enabled: true,
        volume: 0.7,
        winTone: 'poker_cash',
        lossTone: 'poker_thud',
        updatedAt: 0
      };
      this._ctx = null;
      this._seenIds = [];
      this._seenSet = new Set();
      this._autoplayBlocked = false;
      this._unlocked = false;
      this._listeners = new Set();
      this._gestureBound = false;
      this._loadFromStorage();
      this._bindGestureUnlock();
    }

    _loadFromStorage() {
      if (typeof localStorage === 'undefined') return;
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const rawWin = String(parsed.winTone || 'poker_cash');
          const rawLoss = String(parsed.lossTone || 'poker_thud');
          this.settings = {
            enabled: parsed.enabled !== false,
            volume: clampVol(parsed.volume ?? 0.7),
            winTone: (rawWin === 'chime' || !rawWin) ? 'poker_cash' : rawWin,
            lossTone: (rawLoss === 'soft_drop' || !rawLoss) ? 'poker_thud' : rawLoss,
            updatedAt: Number(parsed.updatedAt || 0)
          };
        }
      } catch (_) {}
    }

    _saveToStorage() {
      if (typeof localStorage === 'undefined') return;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
      } catch (_) {}
      try {
        if (typeof window !== 'undefined' && window.state && typeof window.state === 'object') {
          window.state.soundSettings = { ...this.settings };
          if (typeof window.saveState === 'function') window.saveState();
        }
      } catch (_) {}
    }

    getSettings() {
      return { ...this.settings };
    }

    applySettings(partial = {}, opts = {}) {
      if (!partial || typeof partial !== 'object') return this.getSettings();
      const rawWin = partial.winTone ? String(partial.winTone) : this.settings.winTone;
      const rawLoss = partial.lossTone ? String(partial.lossTone) : this.settings.lossTone;
      const next = {
        enabled: partial.enabled !== undefined ? Boolean(partial.enabled) : this.settings.enabled,
        volume: partial.volume !== undefined ? clampVol(partial.volume) : this.settings.volume,
        winTone: rawWin === 'chime' ? 'poker_cash' : rawWin,
        lossTone: rawLoss === 'soft_drop' ? 'poker_thud' : rawLoss,
        updatedAt: Number(partial.updatedAt || Date.now())
      };
      this.settings = next;
      if (opts.persist !== false) this._saveToStorage();
      this._emitStatus();
      return this.getSettings();
    }

    syncFromState(stateObj) {
      if (!stateObj || typeof stateObj !== 'object' || !stateObj.soundSettings) return;
      const incoming = stateObj.soundSettings;
      if (Number(incoming.updatedAt || 0) >= Number(this.settings.updatedAt || 0)) {
        this.applySettings(incoming, { persist: false });
        if (typeof localStorage !== 'undefined') {
          try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings)); } catch (_) {}
        }
      }
    }

    subscribe(fn) {
      if (typeof fn === 'function') this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emitStatus() {
      const status = this.getStatus();
      this._listeners.forEach(fn => {
        try { fn(status); } catch (_) {}
      });
    }

    getStatus() {
      const Ctx = this._getAudioContextCtor();
      const ctxState = this._ctx ? this._ctx.state : (Ctx ? 'uninitialized' : 'unsupported');
      return {
        supported: Boolean(Ctx),
        enabled: this.settings.enabled,
        volume: this.settings.volume,
        ctxState,
        unlocked: this._unlocked || ctxState === 'running',
        autoplayBlocked: this._autoplayBlocked
      };
    }

    _getAudioContextCtor() {
      if (typeof window === 'undefined') return null;
      return window.AudioContext || window.webkitAudioContext || null;
    }

    _ensureContext() {
      if (this._ctx) return this._ctx;
      const Ctx = this._getAudioContextCtor();
      if (!Ctx) return null;
      try {
        this._ctx = new Ctx();
      } catch (_) {
        this._ctx = null;
      }
      return this._ctx;
    }

    _bindGestureUnlock() {
      if (this._gestureBound || typeof window === 'undefined' || typeof document === 'undefined') return;
      this._gestureBound = true;
      const unlockHandler = () => {
        if (!this._unlocked || (this._ctx && this._ctx.state === 'suspended')) {
          this.unlock().catch(() => {});
        }
      };
      ['pointerdown', 'touchstart', 'keydown', 'click'].forEach(evt => {
        document.addEventListener(evt, unlockHandler, { passive: true, capture: true });
      });
    }

    async unlock() {
      const ctx = this._ensureContext();
      if (!ctx) return { unlocked: false, reason: 'Web Audio API não suportada neste navegador.' };
      try {
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          await ctx.resume();
        }
        this._unlocked = ctx.state === 'running';
        this._autoplayBlocked = !this._unlocked;
        this._emitStatus();
        return { unlocked: this._unlocked, state: ctx.state };
      } catch (err) {
        this._autoplayBlocked = true;
        this._emitStatus();
        return { unlocked: false, reason: err?.message || 'Áudio aguardando interação do utilizador.' };
      }
    }

    hasSeenTrade(tradeId) {
      if (tradeId === undefined || tradeId === null || tradeId === '') return false;
      return this._seenSet.has(String(tradeId));
    }

    _markTradeSeen(tradeId) {
      if (tradeId === undefined || tradeId === null || tradeId === '') return;
      const key = String(tradeId);
      if (this._seenSet.has(key)) return;
      this._seenSet.add(key);
      this._seenIds.push(key);
      while (this._seenIds.length > MAX_SEEN_IDS) {
        const oldest = this._seenIds.shift();
        this._seenSet.delete(oldest);
      }
    }

    _scheduleNotes(notes, volume, noiseBursts = []) {
      const ctx = this._ensureContext();
      if (!ctx) return { played: false, reason: 'unsupported' };
      if (ctx.state === 'suspended') {
        this._autoplayBlocked = true;
        this._emitStatus();
        ctx.resume().then(() => {
          if (ctx.state === 'running') {
            this._autoplayBlocked = false;
            this._unlocked = true;
            this._emitStatus();
          }
        }).catch(() => {});
        return { played: false, blocked: true, reason: 'autoplay_suspended' };
      }
      this._autoplayBlocked = false;
      this._unlocked = true;

      const baseNow = ctx.currentTime + 0.015;
      notes.forEach(n => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = n.wave || 'sine';
        const t0 = baseNow + (n.offset || 0);
        const dur = Math.max(0.025, Number(n.duration || 0.16));
        const attack = Math.max(0.002, Math.min(dur * 0.35, Number(n.attack || 0.008)));
        osc.frequency.setValueAtTime(n.freq, t0);
        if (n.slideToFreq) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, n.slideToFreq), t0 + dur);
        }
        const peak = Math.max(0.001, Math.min(0.45, Number(volume) * (n.gainScale || 0.32)));
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(peak, t0 + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      });

      if (Array.isArray(noiseBursts) && noiseBursts.length > 0 && typeof ctx.createBuffer === 'function') {
        noiseBursts.forEach(b => {
          try {
            const sampleRate = ctx.sampleRate || 44100;
            const dur = Math.max(0.015, Math.min(0.12, Number(b.duration || 0.03)));
            const frames = Math.max(128, Math.floor(sampleRate * dur));
            const buffer = ctx.createBuffer(1, frames, sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < frames; i++) {
              data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (frames * 0.28));
            }
            const src = ctx.createBufferSource();
            src.buffer = buffer;
            const filter = ctx.createBiquadFilter();
            filter.type = 'bandpass';
            filter.frequency.value = Number(b.freq || 3400);
            filter.Q.value = Number(b.q || 2.4);
            const gain = ctx.createGain();
            const t0 = baseNow + (b.offset || 0);
            const peak = Math.max(0.001, Math.min(0.35, Number(volume) * (b.gainScale || 0.22)));
            gain.gain.setValueAtTime(peak, t0);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
            src.connect(filter);
            filter.connect(gain);
            gain.connect(ctx.destination);
            src.start(t0);
            src.stop(t0 + dur + 0.01);
          } catch (_) {}
        });
      }
      return { played: true, tone: notes.length ? 'custom' : 'empty' };
    }

    playWin(forceTest = false) {
      if (!forceTest && !this.settings.enabled) return { played: false, reason: 'disabled' };
      const vol = this.settings.volume;
      if (vol <= 0 && !forceTest) return { played: false, reason: 'muted' };
      const effectiveVol = forceTest ? Math.max(0.4, vol) : vol;
      // Estilo Poker / Cash-out ("Ka-Ching!"):
      // 1) Clique seco de fichas cerâmicas de poker (0.00s + 0.048s)
      // 2) Campainha metálica brilhante "Ka-Ching!" de caixa/mesa (0.095s + 0.155s)
      return this._scheduleNotes([
        // Poker chip click #1 + #2
        { freq: 2750, slideToFreq: 1350, offset: 0.000, duration: 0.032, attack: 0.002, wave: 'triangle', gainScale: 0.26 },
        { freq: 3350, slideToFreq: 1650, offset: 0.048, duration: 0.034, attack: 0.002, wave: 'triangle', gainScale: 0.28 },
        // "KA-" (pre-bell snap)
        { freq: 1318.51, offset: 0.095, duration: 0.11, attack: 0.003, wave: 'triangle', gainScale: 0.26 },
        { freq: 1975.53, offset: 0.095, duration: 0.12, attack: 0.003, wave: 'sine', gainScale: 0.20 },
        // "-CHING!" (cash register metallic chime harmonics)
        { freq: 1661.22, offset: 0.155, duration: 0.34, attack: 0.004, wave: 'sine', gainScale: 0.30 },
        { freq: 2093.00, offset: 0.155, duration: 0.38, attack: 0.004, wave: 'sine', gainScale: 0.34 },
        { freq: 2637.02, offset: 0.155, duration: 0.42, attack: 0.003, wave: 'triangle', gainScale: 0.22 },
        { freq: 3951.07, offset: 0.158, duration: 0.28, attack: 0.003, wave: 'sine', gainScale: 0.14 }
      ], effectiveVol, [
        { offset: 0.000, duration: 0.026, freq: 3600, q: 2.8, gainScale: 0.20 },
        { offset: 0.048, duration: 0.028, freq: 4200, q: 3.0, gainScale: 0.22 },
        { offset: 0.155, duration: 0.042, freq: 5200, q: 1.8, gainScale: 0.15 }
      ]);
    }

    playLoss(forceTest = false) {
      if (!forceTest && !this.settings.enabled) return { played: false, reason: 'disabled' };
      const vol = this.settings.volume;
      if (vol <= 0 && !forceTest) return { played: false, reason: 'muted' };
      const effectiveVol = forceTest ? Math.max(0.4, vol) : vol;
      // Poker fold / low table thud (duplo toque grave de mesa/ficha)
      return this._scheduleNotes([
        { freq: 215.0, slideToFreq: 112.0, offset: 0.00, duration: 0.13, attack: 0.004, wave: 'triangle', gainScale: 0.30 },
        { freq: 155.0, slideToFreq: 76.0, offset: 0.11, duration: 0.22, attack: 0.005, wave: 'sine', gainScale: 0.32 }
      ], effectiveVol, [
        { offset: 0.00, duration: 0.032, freq: 650, q: 1.5, gainScale: 0.12 }
      ]);
    }

    /**
     * Dispara apenas após encerramento confirmado da operação.
     * Ignora replay, backtest, entradas virtuais e IDs já processados.
     */
    notifyResult(outcome = {}) {
      if (!this.settings.enabled) return { played: false, reason: 'disabled' };
      if (!outcome || typeof outcome !== 'object') return { played: false, reason: 'invalid' };
      if (outcome.isVirtual || outcome.isBacktest || outcome.isReplay) {
        return { played: false, reason: 'non_live_suppressed' };
      }
      if (outcome.settled === false) {
        return { played: false, reason: 'not_settled' };
      }
      const rawId = outcome.tradeId ?? outcome.contractId ?? outcome.id ?? null;
      if (rawId !== null && rawId !== undefined && rawId !== '') {
        if (this.hasSeenTrade(rawId)) {
          return { played: false, reason: 'duplicate_trade_id' };
        }
        this._markTradeSeen(rawId);
      }

      const profitNum = Number(outcome.profit ?? outcome.pl ?? 0);
      const win = outcome.win !== undefined ? Boolean(outcome.win) : (profitNum >= 0);
      return win ? this.playWin(false) : this.playLoss(false);
    }

    async testWin() {
      await this.unlock();
      return this.playWin(true);
    }

    async testLoss() {
      await this.unlock();
      return this.playLoss(true);
    }
  }

  const instance = new SoundEngineClass();
  return {
    STORAGE_KEY,
    SoundEngineClass,
    engine: instance,
    notifyResult: (o) => instance.notifyResult(o),
    playWin: (f) => instance.playWin(f),
    playLoss: (f) => instance.playLoss(f),
    testWin: () => instance.testWin(),
    testLoss: () => instance.testLoss(),
    unlock: () => instance.unlock(),
    getSettings: () => instance.getSettings(),
    applySettings: (p, opts) => instance.applySettings(p, opts),
    syncFromState: (s) => instance.syncFromState(s),
    getStatus: () => instance.getStatus(),
    subscribe: (fn) => instance.subscribe(fn),
    hasSeenTrade: (id) => instance.hasSeenTrade(id)
  };
});
