/**
 * ============================================================================
 * MENU RADIAL HOLOGRÁFICO + DOCK FLUTUANTE FUTURISTA — DERIV PRO BOT
 * - Dock acoplado arrastável com 2 esferas futuristas:
 *   1) #mobileFloatingStartStopBtn (START / INIT / STOP / ERR por ecrã ativo)
 *   2) #mobileRadialFab (Menu Radial Holográfico)
 * - Visível em mobile e desktop sempre que #appShell estiver ativo
 * - Ajuste magnético automático à borda horizontal mais próxima + safe-areas
 * - ScreenEngineAdapter rigorosamente isolado por ecrã (sem acionar outros motores)
 * - Bloqueio de duplo-clique durante INITIALIZING e estado ERROR com retry
 * ============================================================================
 */
(function (window) {
  'use strict';

  const COMPATIBLE_SCANNER_SCREENS = new Set(['dashboard', 'hibrida-dash', 'rise-fall', 'sinais', 'multi-real', 'strategies']);
  const OPERATING_SCREENS = new Set(['dashboard', 'hibrida-dash', 'rise-fall', 'sinais', 'multi-real', 'kaizen', 'strategies', 'accumulators', 'turbos', 'forex']);
  const DRAG_THRESHOLD_PX = 8;
  const SPHERE_SIZE = 52;
  const DOCK_GAP = 10;
  const DOCK_WIDTH = SPHERE_SIZE * 2 + DOCK_GAP; // 114px
  const DOCK_HEIGHT = SPHERE_SIZE; // 52px
  const EDGE_MARGIN = 12;
  const TOP_SAFE_CLEARANCE = 68;
  const BOTTOM_SAFE_CLEARANCE = 16;
  const SYNC_INTERVAL_MS = 350;
  const MIN_INIT_LOCK_MS = 260;

  const ITEMS = [
    // Mercado DIGITS — anel interno (6 terminais principais)
    { id: 'dashboard', screen: 'dashboard', label: 'Dashboard', icon: '⌂', ring: 'inner', families: ['digits'] },
    { id: 'hibrida-dash', screen: 'hibrida-dash', label: 'Híbrida', icon: '⚡', ring: 'inner', families: ['digits'] },
    { id: 'rise-fall', screen: 'rise-fall', label: 'Rise & Fall', icon: '📈', ring: 'inner', families: ['digits'] },
    { id: 'sinais', screen: 'sinais', label: 'Sinais', icon: '📡', ring: 'inner', families: ['digits'] },
    { id: 'multi-real', screen: 'multi-real', label: 'Multi-Real', icon: '🔥', ring: 'inner', families: ['digits'] },
    { id: 'kaizen', screen: 'kaizen', label: 'Kaizén', icon: '🛰️', ring: 'inner', families: ['digits'] },

    // Mercado ACCUMULATORS — anel interno
    { id: 'accumulators', screen: 'accumulators', label: 'Acumuladores', icon: '💎', ring: 'inner', families: ['accumulators'] },

    // Mercado TURBOS — anel interno
    { id: 'turbos', screen: 'turbos', label: 'Turbos', icon: '⚡', ring: 'inner', families: ['turbos'] },

    // Anel Externo (DIGITS ferramentas + globais Config/API)
    { id: 'scanner', screen: 'scanner', label: 'Scanner', icon: '🔍', ring: 'outer', isAction: true, families: ['digits'] },
    { id: 'strategies', screen: 'strategies', label: 'Estratégias', icon: '🧠', ring: 'outer', families: ['digits'] },
    { id: 'forex', screen: 'forex', label: 'Forex AI', icon: '💱', ring: 'outer', families: ['digits', 'accumulators', 'turbos'] },
    { id: 'settings', screen: 'settings', label: 'Config', icon: '⚙', ring: 'outer', families: ['digits', 'accumulators', 'turbos'] },
    { id: 'api', screen: 'api', label: 'API', icon: '🔐', ring: 'outer', families: ['digits', 'accumulators', 'turbos'] }
  ];

  function getActiveMarketFamilySafe() {
    const raw = String(window.state?.activeMarketFamily || 'digits').toLowerCase();
    if (raw === 'accumulators' || raw === 'turbos') return raw;
    return 'digits';
  }

  function getScopedItems() {
    const fam = getActiveMarketFamilySafe();
    return ITEMS.filter(item => !Array.isArray(item.families) || item.families.includes(fam));
  }

  function getAiFabSvg() {
    return `
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 2.2L14.5 8.1L20.5 10.5L14.5 12.9L12 18.8L9.5 12.9L3.5 10.5L9.5 8.1L12 2.2Z"
              fill="currentColor" stroke="#e9fff8" stroke-width="1.2" stroke-linejoin="round"/>
        <circle cx="19" cy="18.2" r="2" fill="#38bdf8"/>
        <circle cx="5.2" cy="18.2" r="1.5" fill="#c084fc"/>
      </svg>
    `;
  }

  function clamp(val, min, max) {
    if (max < min) return min;
    return Math.min(max, Math.max(min, val));
  }

  function getDefaultPref() {
    return {
      side: 'right',
      yRatio: 0.86,
      locked: false
    };
  }

  function getActiveScreenIdFromDom() {
    const act = document.querySelector('.screen.active');
    if (act && act.id) {
      return act.id.replace(/^screen-/, '');
    }
    return 'dashboard';
  }

  function isElementVisible(el) {
    if (!el) return false;
    if (el.style && el.style.display === 'none') return false;
    if (window.getComputedStyle) {
      return window.getComputedStyle(el).display !== 'none';
    }
    return true;
  }

  const ScreenEngineAdapter = {
    isOperatingScreen(screenId) {
      return OPERATING_SCREENS.has(screenId);
    },

    getStatus(screenId) {
      if (!this.isOperatingScreen(screenId)) {
        return {
          screenId,
          supported: false,
          state: 'NO_ENGINE',
          label: 'Sem motor ativo neste ecrã',
          reason: null
        };
      }

      if (screenId === 'dashboard') {
        const st = window.state || {};
        if (st._stopping) {
          return { screenId, supported: true, state: 'STOPPING', label: 'Dashboard' };
        }
        const initializing = Boolean(st.isPlacingRealTrade);
        const running = Boolean(st.running);
        return {
          screenId,
          supported: true,
          state: initializing ? 'INITIALIZING' : (running ? 'RUNNING' : 'STOPPED'),
          label: 'Dashboard'
        };
      }

      if (screenId === 'hibrida-dash') {
        const h = window.HybridStrategyEngine;
        if (!h) {
          return { screenId, supported: true, state: 'ERROR', label: 'Híbrida Dash', reason: 'Motor Híbrida indisponível' };
        }
        if (h.stopping) {
          return { screenId, supported: true, state: 'STOPPING', label: 'Híbrida Dash' };
        }
        if (h.isExecutingTrade && !h.running) {
          return { screenId, supported: true, state: 'INITIALIZING', label: 'Híbrida Dash' };
        }
        return {
          screenId,
          supported: true,
          state: h.running ? 'RUNNING' : 'STOPPED',
          label: 'Híbrida Dash'
        };
      }

      if (screenId === 'rise-fall') {
        const rf = window.RiseFallEngine;
        if (!rf) {
          return { screenId, supported: true, state: 'ERROR', label: 'Rise & Fall', reason: 'Motor Rise & Fall indisponível' };
        }
        if (rf.isExecutingTrade && !rf.running) {
          return { screenId, supported: true, state: 'INITIALIZING', label: 'Rise & Fall' };
        }
        return {
          screenId,
          supported: true,
          state: rf.running ? 'RUNNING' : 'STOPPED',
          label: 'Rise & Fall'
        };
      }

      if (screenId === 'sinais') {
        const s = window.SinaisEngine;
        if (!s) {
          return { screenId, supported: true, state: 'ERROR', label: 'Sinais', reason: 'Motor Sinais indisponível' };
        }
        if (s.replayStatus?.active) {
          return { screenId, supported: true, state: 'INITIALIZING', label: 'Sinais' };
        }
        const robots = Array.isArray(s.robots) ? s.robots : [];
        const active = robots.filter(r => !r.completed && !r.paused);
        return {
          screenId,
          supported: true,
          state: active.length > 0 ? 'RUNNING' : 'STOPPED',
          activeCount: active.length,
          totalCount: robots.length,
          label: 'Sinais'
        };
      }

      if (screenId === 'multi-real') {
        const m = window.MultiRealEngine;
        if (!m) {
          return { screenId, supported: true, state: 'ERROR', label: 'Multi-Real', reason: 'Motor Multi-Real indisponível' };
        }
        if (m.stopping) {
          return { screenId, supported: true, state: 'STOPPING', label: 'Multi-Real' };
        }
        const robots = Array.isArray(m.robots) ? m.robots : [];
        const placing = robots.some(r => r.isPlacing && !r.running);
        const running = robots.some(r => r.running && !r.paused);
        return {
          screenId,
          supported: true,
          state: placing ? 'INITIALIZING' : (running ? 'RUNNING' : 'STOPPED'),
          totalCount: robots.length,
          label: 'Multi-Real'
        };
      }

      if (screenId === 'kaizen') {
        const k = window.KaizenEngine;
        if (!k || typeof k.getEngineStatus !== 'function') {
          return { screenId, supported: true, state: 'ERROR', label: 'Kaizén', reason: 'Motor Kaizén indisponível' };
        }
        const st = k.getEngineStatus() || {};
        if (st.error || st.state === 'ERROR') {
          return { screenId, supported: true, state: 'ERROR', label: 'Kaizén', reason: st.stopReason || 'Erro no motor Kaizén' };
        }
        if (st.stopping || st.state === 'STOPPING' || st.state === 'EMERGENCY_STOPPING') {
          return { screenId, supported: true, state: 'STOPPING', label: 'Kaizén' };
        }
        if (st.initializing) {
          return { screenId, supported: true, state: 'INITIALIZING', label: 'Kaizén' };
        }
        return {
          screenId,
          supported: true,
          state: st.running ? 'RUNNING' : 'STOPPED',
          label: 'Kaizén'
        };
      }

      if (screenId === 'accumulators') {
        const a = window.AccumulatorsEngine;
        if (!a || typeof a.getEngineStatus !== 'function') {
          return { screenId, supported: true, state: 'ERROR', label: 'Acumuladores', reason: 'Motor Acumuladores indisponível' };
        }
        const st = a.getEngineStatus() || {};
        if (st.error) {
          return { screenId, supported: true, state: 'ERROR', label: 'Acumuladores', reason: st.error };
        }
        if (st.stopping) {
          return { screenId, supported: true, state: 'STOPPING', label: 'Acumuladores' };
        }
        if (st.initializing) {
          return { screenId, supported: true, state: 'INITIALIZING', label: 'Acumuladores' };
        }
        const isActive = Boolean(st.running || st.hasOpenContracts);
        return {
          screenId,
          supported: true,
          state: isActive ? 'RUNNING' : 'STOPPED',
          label: 'Acumuladores'
        };
      }

      if (screenId === 'turbos') {
        const t = window.TurbosEngine;
        if (!t || typeof t.getEngineStatus !== 'function') {
          return { screenId, supported: true, state: 'ERROR', label: 'Turbos', reason: 'Motor Turbos indisponível' };
        }
        const st = t.getEngineStatus() || {};
        const isActive = Boolean(st.running || st.hasOpenContracts);
        return {
          screenId,
          supported: true,
          state: isActive ? 'RUNNING' : 'STOPPED',
          label: 'Turbos'
        };
      }

      if (screenId === 'strategies') {
        const sandboxRunning = Boolean(window._dpbStrategySandboxBusy);
        return {
          screenId,
          supported: true,
          state: sandboxRunning ? 'INITIALIZING' : 'STOPPED',
          label: 'Estratégias'
        };
      }

      if (screenId === 'forex') {
        const fx = window.ForexAiTrade;
        if (!fx || typeof fx.getDockStatus !== 'function') {
          return { screenId, supported: true, state: 'ERROR', label: 'Forex AI', reason: 'Motor Forex indisponível' };
        }
        const st = fx.getDockStatus() || {};
        return {
          screenId,
          supported: true,
          state: st.state === 'RUNNING' ? 'RUNNING' : 'STOPPED',
          label: st.label || 'Forex AI'
        };
      }

      return { screenId, supported: false, state: 'NO_ENGINE', label: 'Sem motor' };
    },

    async toggle(screenId) {
      if (!this.isOperatingScreen(screenId)) {
        return { ok: false, noEngine: true, message: 'Selecione um ecrã de operação (Dashboard, Híbrida, Rise & Fall, Sinais, Multi-Real ou Kaizén).' };
      }

      if (screenId === 'dashboard') {
        if (typeof window.toggleDashboardBot !== 'function') {
          return { ok: false, error: 'Controlador START/STOP do Dashboard indisponível.' };
        }
        const res = window.toggleDashboardBot();
        if (res && res.ok === false && res.error) {
          return { ok: false, error: res.error };
        }
        return { ok: true };
      }

      if (screenId === 'hibrida-dash') {
        const h = window.HybridStrategyEngine;
        if (!h || typeof h.toggleRobot !== 'function') {
          return { ok: false, error: 'Motor Híbrida Dash indisponível.' };
        }
        const res = await h.toggleRobot();
        if (res && res.ok === false && res.error) return { ok: false, error: res.error };
        return { ok: true };
      }

      if (screenId === 'rise-fall') {
        const rf = window.RiseFallEngine;
        if (!rf || typeof rf.toggleStart !== 'function') {
          return { ok: false, error: 'Motor Rise & Fall indisponível.' };
        }
        rf.toggleStart();
        return { ok: true };
      }

      if (screenId === 'sinais') {
        const s = window.SinaisEngine;
        if (!s) return { ok: false, error: 'Motor Sinais indisponível.' };
        if (s.replayStatus?.active) {
          return { ok: false, busy: true, message: 'Aguarde a conclusão do replay de Sinais.' };
        }
        const robots = Array.isArray(s.robots) ? s.robots : [];
        const active = robots.filter(r => !r.completed && !r.paused);
        if (active.length > 0) {
          if (typeof s.togglePauseRobot !== 'function') {
            return { ok: false, error: 'Função de pausa do Sinais indisponível.' };
          }
          active.forEach(r => s.togglePauseRobot(r.id));
          if (typeof window.toast === 'function') window.toast(`⏸ ${active.length} robô(s) de Sinais pausado(s).`);
          return { ok: true };
        }
        const resumable = robots.filter(r => !r.completed && r.paused);
        if (resumable.length > 0 && typeof s.togglePauseRobot === 'function') {
          resumable.forEach(r => s.togglePauseRobot(r.id));
          if (typeof window.toast === 'function') window.toast(`▶ ${resumable.length} robô(s) de Sinais retomado(s).`);
          return { ok: true };
        }
        if (robots.length > 0 && typeof s.restartRobot === 'function') {
          robots.forEach(r => { if (r.completed) s.restartRobot(r.id); });
          if (typeof window.toast === 'function') window.toast('↺ Robôs de Sinais reiniciados e ativos.');
          return { ok: true };
        }
        if (typeof s.openPicker === 'function') {
          s.openPicker('add');
        }
        if (typeof window.toast === 'function') window.toast('Adicione um robô no ecrã Sinais para iniciar.');
        return { ok: true, awaitingPicker: true };
      }

      if (screenId === 'multi-real') {
        const m = window.MultiRealEngine;
        if (!m) return { ok: false, error: 'Motor Multi-Real indisponível.' };
        const robots = Array.isArray(m.robots) ? m.robots : [];
        const anyRunning = robots.some(r => r.running && !r.paused);
        if (anyRunning) {
          if (typeof m.stopAll === 'function') m.stopAll();
          return { ok: true };
        }
        if (typeof m.startAll === 'function') {
          const res = m.startAll();
          if (res && res.started === false) {
            if (!robots.length) return { ok: true, awaitingPicker: true };
            return { ok: false, error: res.reason || 'Não foi possível iniciar Multi-Real.' };
          }
          return { ok: true };
        }
        return { ok: false, error: 'Método startAll do Multi-Real indisponível.' };
      }

      if (screenId === 'kaizen') {
        const k = window.KaizenEngine;
        if (!k || typeof k.toggleEngine !== 'function') {
          return { ok: false, error: 'Motor Kaizén indisponível.' };
        }
        const res = await k.toggleEngine();
        if (res && res.ok === false && res.error) {
          return { ok: false, error: res.error };
        }
        return { ok: true };
      }

      if (screenId === 'accumulators') {
        const a = window.AccumulatorsEngine;
        if (!a || typeof a.toggleAuto !== 'function') {
          return { ok: false, error: 'Motor Acumuladores indisponível.' };
        }
        const hasOpen = typeof a.hasOpenContracts === 'function' ? a.hasOpenContracts() : Boolean(Object.keys(a.openContracts || {}).length);
        if ((a.running || hasOpen) && typeof a.forceStopOrSellImmediate === 'function') {
          const res = await a.forceStopOrSellImmediate();
          if (res && res.ok === false && res.error) {
            return { ok: false, error: res.error };
          }
          return { ok: true };
        }
        const res = await a.toggleAuto();
        if (res && res.ok === false && res.error) {
          return { ok: false, error: res.error };
        }
        return { ok: true };
      }

      if (screenId === 'turbos') {
        const t = window.TurbosEngine;
        if (!t || typeof t.toggleAuto !== 'function') {
          return { ok: false, error: 'Motor Turbos indisponível.' };
        }
        const hasOpen = typeof t.hasOpenContracts === 'function' ? t.hasOpenContracts() : Boolean(Object.keys(t.openContracts || {}).length);
        if ((t.running || hasOpen) && typeof t.forceStopOrSellImmediate === 'function') {
          const res = await t.forceStopOrSellImmediate();
          if (res && res.ok === false && res.error) {
            return { ok: false, error: res.error };
          }
          return { ok: true };
        }
        const res = await t.toggleAuto();
        if (res && res.ok === false && res.error) {
          return { ok: false, error: res.error };
        }
        return { ok: true };
      }

      if (screenId === 'forex') {
        const fx = window.ForexAiTrade;
        if (!fx || typeof fx.toggleFloatingStartStop !== 'function') {
          return { ok: false, error: 'Controlador de robôs Forex indisponível.' };
        }
        const res = await fx.toggleFloatingStartStop();
        if (res && res.ok === false && res.error) {
          return { ok: false, error: res.error };
        }
        return { ok: true };
      }

      if (screenId === 'strategies') {
        const aiPane = document.getElementById('aiPane');
        if (isElementVisible(aiPane) && typeof window.testScriptSimulationOnly === 'function') {
          const codeEl = document.getElementById('strategyScript');
          if (codeEl && codeEl.value.trim()) {
            window._dpbStrategySandboxBusy = true;
            try {
              window.testScriptSimulationOnly();
            } finally {
              window._dpbStrategySandboxBusy = false;
            }
            return { ok: true };
          }
        }
        if (typeof window.toast === 'function') {
          window.toast('No ecrã Estratégias use "Testar execução" no painel JS IA ou abra um terminal operacional.');
        }
        return { ok: true, infoOnly: true };
      }

      return { ok: false, noEngine: true };
    }
  };

  const MobileRadialMenu = {
    initialized: false,
    isOpen: false,
    pushedHistory: false,
    activeLogicalId: 'dashboard',
    _resizeRaf: null,
    _dragState: null,
    _suppressClickUntil: 0,
    _syncInterval: null,
    _pendingActionLocks: {},
    _errorStateByScreen: {},
    fabPref: getDefaultPref(),
    currentPos: { x: 0, y: 0 },
    ScreenEngineAdapter,

    init() {
      if (this.initialized) return;
      this.initialized = true;
      this.ensureDom();
      this.loadPositionPref();
      this.bindEvents();
      this.applyStoredPosition();
      this.syncSettingsControls();
      this.syncActiveScreen();
      this.syncVisibility();
      this.syncFloatingEngineState();
      this._startStateSyncLoop();
    },

    getStorageKey() {
      const subject = window.AuthSystem?.subjectType;
      const uid = window.AuthSystem?.user?.id;
      if (subject === 'admin') return 'dpb_mrm_fab_admin';
      if (subject === 'user' && uid) return `dpb_mrm_fab_${uid}`;
      return 'dpb_mrm_fab_guest';
    },

    loadPositionPref() {
      try {
        const raw = localStorage.getItem(this.getStorageKey());
        if (raw) {
          const parsed = JSON.parse(raw);
          this.fabPref = {
            side: parsed.side === 'left' ? 'left' : 'right',
            yRatio: Number.isFinite(Number(parsed.yRatio)) ? clamp(Number(parsed.yRatio), 0, 1) : 0.86,
            locked: Boolean(parsed.locked)
          };
          return;
        }
      } catch (_) {}
      this.fabPref = getDefaultPref();
    },

    savePositionPref() {
      try {
        localStorage.setItem(this.getStorageKey(), JSON.stringify(this.fabPref));
      } catch (_) {}
    },

    refreshUserScope() {
      if (!this.initialized) return;
      this.loadPositionPref();
      this.applyStoredPosition();
      this.syncSettingsControls();
      this.syncVisibility();
      this.syncFloatingEngineState();
    },

    getSafeInsets() {
      const probe = document.getElementById('mrmSafeProbe');
      if (!probe || !window.getComputedStyle) {
        return { top: 0, right: 0, bottom: 0, left: 0 };
      }
      const cs = window.getComputedStyle(probe);
      return {
        top: parseFloat(cs.paddingTop) || 0,
        right: parseFloat(cs.paddingRight) || 0,
        bottom: parseFloat(cs.paddingBottom) || 0,
        left: parseFloat(cs.paddingLeft) || 0
      };
    },

    getViewportBounds() {
      const vw = Math.max(280, window.innerWidth || document.documentElement?.clientWidth || 375);
      const vh = Math.max(320, window.innerHeight || document.documentElement?.clientHeight || 667);
      const insets = this.getSafeInsets();

      const minX = insets.left + EDGE_MARGIN;
      const maxX = Math.max(minX, vw - DOCK_WIDTH - insets.right - EDGE_MARGIN);
      const minY = insets.top + TOP_SAFE_CLEARANCE;
      const maxY = Math.max(minY, vh - DOCK_HEIGHT - insets.bottom - BOTTOM_SAFE_CLEARANCE);

      return { vw, vh, minX, maxX, minY, maxY, insets, dockWidth: DOCK_WIDTH, dockHeight: DOCK_HEIGHT };
    },

    setDockCoordinates(x, y) {
      const dock = document.getElementById('mobileSphereDock');
      const fab = document.getElementById('mobileRadialFab');
      const bounds = this.getViewportBounds();
      const clampedX = Math.round(clamp(x, bounds.minX, bounds.maxX));
      const clampedY = Math.round(clamp(y, bounds.minY, bounds.maxY));
      this.currentPos = { x: clampedX, y: clampedY };
      if (dock) {
        dock.style.setProperty('--fab-x', `${clampedX}px`);
        dock.style.setProperty('--fab-y', `${clampedY}px`);
        dock.dataset.posX = String(clampedX);
        dock.dataset.posY = String(clampedY);
      }
      if (fab) {
        fab.dataset.posX = String(clampedX);
        fab.dataset.posY = String(clampedY);
      }
      return this.currentPos;
    },

    setFabCoordinates(x, y) {
      return this.setDockCoordinates(x, y);
    },

    applyStoredPosition() {
      const bounds = this.getViewportBounds();
      const x = this.fabPref.side === 'left' ? bounds.minX : bounds.maxX;
      const spanY = Math.max(0, bounds.maxY - bounds.minY);
      const y = bounds.minY + spanY * clamp(this.fabPref.yRatio, 0, 1);
      this.setDockCoordinates(x, y);
      this.updateLockVisualState();
    },

    snapToNearestEdge(rawX, rawY) {
      const bounds = this.getViewportBounds();
      const centerX = rawX + DOCK_WIDTH / 2;
      const side = centerX < (bounds.vw / 2) ? 'left' : 'right';
      const targetX = side === 'left' ? bounds.minX : bounds.maxX;
      const clampedY = clamp(rawY, bounds.minY, bounds.maxY);
      const spanY = bounds.maxY - bounds.minY;
      const yRatio = spanY > 0 ? +((clampedY - bounds.minY) / spanY).toFixed(4) : 0.86;

      this.fabPref.side = side;
      this.fabPref.yRatio = clamp(yRatio, 0, 1);
      this.savePositionPref();
      this.setDockCoordinates(targetX, clampedY);
      return { side, x: targetX, y: Math.round(clampedY), yRatio: this.fabPref.yRatio };
    },

    setPositionLocked(locked) {
      this.fabPref.locked = Boolean(locked);
      this.savePositionPref();
      this.updateLockVisualState();
      this.syncSettingsControls();
      if (typeof window.toast === 'function') {
        window.toast(this.fabPref.locked
          ? '🔒 Posição do dock flutuante bloqueada.'
          : '🔓 Posição do dock flutuante desbloqueada (pode arrastar).');
      }
    },

    isPositionLocked() {
      return Boolean(this.fabPref.locked);
    },

    resetPosition() {
      const keepLocked = Boolean(this.fabPref.locked);
      this.fabPref = { ...getDefaultPref(), locked: keepLocked };
      this.savePositionPref();
      this.applyStoredPosition();
      this.syncSettingsControls();
      if (typeof window.toast === 'function') {
        window.toast('↺ Posição do dock flutuante reposta para o padrão.');
      }
    },

    updateLockVisualState() {
      const dock = document.getElementById('mobileSphereDock');
      const fab = document.getElementById('mobileRadialFab');
      if (dock) dock.classList.toggle('is-locked', Boolean(this.fabPref.locked));
      if (fab) fab.classList.toggle('is-locked', Boolean(this.fabPref.locked));
    },

    syncSettingsControls() {
      const chk = document.getElementById('mrmLockPositionToggle');
      const tag = document.getElementById('mrmPositionStatusTag');
      if (chk) chk.checked = Boolean(this.fabPref.locked);
      if (tag) {
        tag.textContent = this.fabPref.locked ? '🔒 POSIÇÃO BLOQUEADA' : '🔓 POSIÇÃO LIVRE';
        tag.style.color = this.fabPref.locked ? '#7dd3fc' : 'var(--green)';
      }
    },

    ensureDom() {
      if (document.getElementById('mobileRadialRoot')) return;

      const root = document.createElement('div');
      root.id = 'mobileRadialRoot';
      root.className = 'mrm-root';
      root.innerHTML = `
        <div id="mrmSafeProbe" class="mrm-safe-probe" aria-hidden="true"></div>
        <div id="mobileRadialOverlay" class="mrm-overlay" aria-hidden="true">
          <div class="mrm-backdrop" id="mobileRadialBackdrop"></div>
          <div class="mrm-stage" id="mobileRadialStage" role="dialog" aria-modal="true" aria-label="Menu Radial Inteligente">
            <div class="mrm-ring mrm-ring-outer" id="mrmRingOuter"></div>
            <div class="mrm-ring mrm-ring-inner" id="mrmRingInner"></div>
            <div class="mrm-items-layer" id="mrmItemsLayer"></div>
            <button type="button" class="mrm-hub-close" id="mrmHubCloseBtn" aria-label="Fechar Menu Radial">
              <span class="mrm-hub-glyph">✕</span>
              <small>FECHAR</small>
            </button>
          </div>
        </div>
        <div id="mobileSphereDock" class="mrm-dock" role="toolbar" aria-label="Controlo Rápido e Menu Radial">
          <button type="button" id="mobileFloatingStartStopBtn" class="mrm-engine-fab" aria-label="Iniciar ou Parar motor do ecrã atual" title="Iniciar / Parar">
            <span class="mrm-eng-ring"></span>
            <span class="mrm-eng-glyph">▶</span>
            <span class="mrm-eng-lbl">START</span>
          </button>
          <button type="button" id="mobileRadialFab" class="mrm-fab" aria-label="Abrir Menu Radial IA" aria-expanded="false">
            <span class="mrm-fab-pulse"></span>
            <span class="mrm-fab-lock-dot" title="Posição bloqueada">🔒</span>
            <span class="mrm-fab-icon">${getAiFabSvg()}</span>
          </button>
        </div>
      `;
      document.body.appendChild(root);
      this.renderItems();
    },

    renderItems() {
      const layer = document.getElementById('mrmItemsLayer');
      if (!layer) return;

      const visibleItems = getScopedItems();
      this._lastRenderedFamily = getActiveMarketFamilySafe();

      layer.innerHTML = visibleItems.map(item => `
        <button type="button"
                class="mrm-item ${item.isAction ? 'mrm-item-scanner' : ''}"
                data-mrm-id="${item.id}"
                data-mrm-ring="${item.ring}"
                aria-label="${item.label}">
          <span class="mrm-item-orb">${item.icon}</span>
          <span class="mrm-item-lbl">${item.label}</span>
        </button>
      `).join('');

      layer.querySelectorAll('.mrm-item').forEach(btn => {
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          this.onSelectItem(btn.dataset.mrmId);
        });
      });

      this.layoutRadialPositions();
    },

    layoutRadialPositions() {
      const layer = document.getElementById('mrmItemsLayer');
      const ringInnerEl = document.getElementById('mrmRingInner');
      const ringOuterEl = document.getElementById('mrmRingOuter');
      if (!layer) return;

      const visibleItems = getScopedItems();
      const innerItems = visibleItems.filter(i => i.ring === 'inner');
      const outerItems = visibleItems.filter(i => i.ring === 'outer');

      const vw = window.innerWidth || 375;
      const vh = window.innerHeight || 667;
      const maxRadiusX = Math.max(106, (vw / 2) - 34);
      const maxRadiusY = Math.max(106, (vh / 2) - 44);
      const maxAllowedOuter = Math.min(170, maxRadiusX, maxRadiusY);
      const rOuter = Math.max(106, maxAllowedOuter);
      const rInner = Math.max(60, Math.min(92, Math.round(rOuter * 0.55)));

      if (ringInnerEl) {
        ringInnerEl.style.display = innerItems.length ? '' : 'none';
        ringInnerEl.style.width = `${rInner * 2}px`;
        ringInnerEl.style.height = `${rInner * 2}px`;
      }
      if (ringOuterEl) {
        ringOuterEl.style.display = outerItems.length ? '' : 'none';
        ringOuterEl.style.width = `${rOuter * 2}px`;
        ringOuterEl.style.height = `${rOuter * 2}px`;
      }

      innerItems.forEach((item, idx) => {
        const angle = (-Math.PI / 2) + (idx * (2 * Math.PI) / innerItems.length);
        const x = Math.round(Math.cos(angle) * rInner);
        const y = Math.round(Math.sin(angle) * rInner);
        const btn = layer.querySelector(`[data-mrm-id="${item.id}"]`);
        if (btn) {
          btn.style.setProperty('--tx', `${x}px`);
          btn.style.setProperty('--ty', `${y}px`);
          btn.style.setProperty('--delay', `${idx * 24}ms`);
        }
      });

      outerItems.forEach((item, idx) => {
        const angle = (-Math.PI / 2) + (outerItems.length > 1 ? Math.PI / outerItems.length : 0) + (idx * (2 * Math.PI) / outerItems.length);
        const x = Math.round(Math.cos(angle) * rOuter);
        const y = Math.round(Math.sin(angle) * rOuter);
        const btn = layer.querySelector(`[data-mrm-id="${item.id}"]`);
        if (btn) {
          btn.style.setProperty('--tx', `${x}px`);
          btn.style.setProperty('--ty', `${y}px`);
          btn.style.setProperty('--delay', `${60 + idx * 16}ms`);
        }
      });
    },

    _bindDockDrag(dock, engineBtn, fabBtn) {
      const startDrag = (clientX, clientY, pointerId = null) => {
        if (this.isOpen) return;
        this._dragState = {
          pointerId,
          startX: clientX,
          startY: clientY,
          origX: this.currentPos.x,
          origY: this.currentPos.y,
          moved: false
        };
      };

      const moveDrag = (clientX, clientY, ev) => {
        const ds = this._dragState;
        if (!ds) return;
        if (this.fabPref.locked) return;

        const dx = clientX - ds.startX;
        const dy = clientY - ds.startY;
        const dist = Math.hypot(dx, dy);

        if (!ds.moved && dist <= DRAG_THRESHOLD_PX) {
          return;
        }

        if (!ds.moved) {
          ds.moved = true;
          dock.classList.add('is-dragging');
        }
        if (ev && typeof ev.preventDefault === 'function' && ev.cancelable) {
          ev.preventDefault();
        }
        this.setDockCoordinates(ds.origX + dx, ds.origY + dy);
      };

      const endDrag = () => {
        const ds = this._dragState;
        if (!ds) return;
        this._dragState = null;
        dock.classList.remove('is-dragging');

        if (ds.moved) {
          this._suppressClickUntil = Date.now() + 360;
          this.snapToNearestEdge(this.currentPos.x, this.currentPos.y);
        }
      };

      if (typeof window.PointerEvent === 'function') {
        dock.addEventListener('pointerdown', ev => {
          if (ev.button && ev.button !== 0) return;
          startDrag(ev.clientX, ev.clientY, ev.pointerId);
          if (typeof dock.setPointerCapture === 'function') {
            try { dock.setPointerCapture(ev.pointerId); } catch (_) {}
          }
        });

        dock.addEventListener('pointermove', ev => {
          if (!this._dragState || (this._dragState.pointerId !== null && ev.pointerId !== this._dragState.pointerId)) return;
          moveDrag(ev.clientX, ev.clientY, ev);
        });

        dock.addEventListener('pointerup', ev => {
          if (!this._dragState || (this._dragState.pointerId !== null && ev.pointerId !== this._dragState.pointerId)) return;
          if (typeof dock.releasePointerCapture === 'function') {
            try { dock.releasePointerCapture(ev.pointerId); } catch (_) {}
          }
          endDrag();
        });

        dock.addEventListener('pointercancel', () => endDrag());
      } else {
        dock.addEventListener('touchstart', ev => {
          const t = ev.touches && ev.touches[0];
          if (!t) return;
          startDrag(t.clientX, t.clientY, null);
        }, { passive: true });

        dock.addEventListener('touchmove', ev => {
          const t = ev.touches && ev.touches[0];
          if (!t) return;
          moveDrag(t.clientX, t.clientY, ev);
        }, { passive: false });

        dock.addEventListener('touchend', () => endDrag());
        dock.addEventListener('touchcancel', () => endDrag());
      }

      if (fabBtn) {
        fabBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          if (Date.now() < this._suppressClickUntil) {
            ev.preventDefault();
            return;
          }
          this.toggle();
        });
      }

      if (engineBtn) {
        engineBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          if (Date.now() < this._suppressClickUntil) {
            ev.preventDefault();
            return;
          }
          this.toggleFloatingStartStop();
        });
      }
    },

    bindEvents() {
      const dock = document.getElementById('mobileSphereDock');
      const fab = document.getElementById('mobileRadialFab');
      const engineBtn = document.getElementById('mobileFloatingStartStopBtn');
      const backdrop = document.getElementById('mobileRadialBackdrop');
      const closeBtn = document.getElementById('mrmHubCloseBtn');

      if (dock) {
        this._bindDockDrag(dock, engineBtn, fab);
      }
      if (backdrop) {
        backdrop.addEventListener('click', () => this.close());
      }
      if (closeBtn) {
        closeBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          this.close();
        });
      }

      window.addEventListener('resize', () => {
        if (this._resizeRaf) cancelAnimationFrame(this._resizeRaf);
        this._resizeRaf = requestAnimationFrame(() => {
          this.applyStoredPosition();
          this.layoutRadialPositions();
          this.syncVisibility();
        });
      });

      window.addEventListener('orientationchange', () => {
        setTimeout(() => {
          this.applyStoredPosition();
          this.layoutRadialPositions();
          this.syncVisibility();
        }, 120);
      });

      window.addEventListener('keydown', ev => {
        if (ev.key === 'Escape' && this.isOpen) {
          this.close();
        }
      });

      window.addEventListener('popstate', () => {
        if (this.isOpen) {
          this.pushedHistory = false;
          this.close({ fromPopstate: true });
        }
      });

      const appShell = document.getElementById('appShell');
      if (appShell && typeof MutationObserver === 'function') {
        const mo = new MutationObserver(() => {
          this.syncVisibility();
          this.syncFloatingEngineState();
        });
        mo.observe(appShell, { attributes: true, attributeFilter: ['style'] });
      }
    },

    _startStateSyncLoop() {
      if (this._syncInterval) return;
      this._syncInterval = setInterval(() => {
        if (!this.isShellVisible()) return;
        this.syncFloatingEngineState();
      }, SYNC_INTERVAL_MS);
    },

    getActiveScreenId() {
      return getActiveScreenIdFromDom();
    },

    _getEffectiveEngineStatus(screenId) {
      const targetScreen = screenId || this.getActiveScreenId();
      const pendingLock = this._pendingActionLocks[targetScreen];
      const base = ScreenEngineAdapter.getStatus(targetScreen);

      if (pendingLock && pendingLock.locked && base.state !== 'ERROR') {
        return {
          ...base,
          state: pendingLock.kind === 'stop' ? 'STOPPING' : 'INITIALIZING',
          locked: true
        };
      }

      const storedErr = this._errorStateByScreen[targetScreen];
      if (storedErr && base.state !== 'RUNNING' && base.state !== 'INITIALIZING' && base.state !== 'STOPPING') {
        return {
          ...base,
          state: 'ERROR',
          reason: storedErr
        };
      }

      return base;
    },

    syncFloatingEngineState() {
      const btn = document.getElementById('mobileFloatingStartStopBtn');
      if (!btn) return;
      const screenId = this.getActiveScreenId();
      const status = this._getEffectiveEngineStatus(screenId);
      const glyphEl = btn.querySelector('.mrm-eng-glyph');
      const lblEl = btn.querySelector('.mrm-eng-lbl');

      btn.classList.remove('is-running', 'is-initializing', 'is-stopping', 'is-error', 'is-no-engine');
      btn.dataset.screenId = screenId;
      btn.dataset.engineState = status.state;

      if (status.state === 'NO_ENGINE') {
        btn.classList.add('is-no-engine');
        btn.style.opacity = '0.42';
        btn.setAttribute('aria-disabled', 'true');
        btn.setAttribute('aria-label', 'Ecrã sem motor de execução');
        btn.title = 'Ecrã sem motor de execução';
        if (glyphEl) glyphEl.textContent = '•';
        if (lblEl) lblEl.textContent = 'N/A';
        return;
      }

      btn.style.opacity = '';
      const isTransitioning = status.state === 'INITIALIZING' || status.state === 'STOPPING';
      btn.setAttribute('aria-disabled', isTransitioning ? 'true' : 'false');

      if (status.state === 'INITIALIZING') {
        btn.classList.add('is-initializing');
        btn.setAttribute('aria-label', `A iniciar ${status.label}`);
        btn.title = `A inicializar ${status.label}...`;
        if (glyphEl) glyphEl.textContent = '⏳';
        if (lblEl) lblEl.textContent = 'INIT';
      } else if (status.state === 'STOPPING') {
        btn.classList.add('is-stopping');
        btn.setAttribute('aria-label', `A parar ${status.label}`);
        btn.title = `A parar ${status.label}...`;
        if (glyphEl) glyphEl.textContent = '⏹';
        if (lblEl) lblEl.textContent = 'STOP...';
      } else if (status.state === 'RUNNING') {
        btn.classList.add('is-running');
        btn.setAttribute('aria-label', `Parar ${status.label}`);
        btn.title = `Parar ${status.label}`;
        if (glyphEl) glyphEl.textContent = '■';
        if (lblEl) lblEl.textContent = 'STOP';
      } else if (status.state === 'ERROR') {
        btn.classList.add('is-error');
        btn.setAttribute('aria-label', `Erro em ${status.label} — clique para tentar novamente`);
        btn.title = status.reason ? `Erro (${status.label}): ${status.reason}` : `Erro em ${status.label} — tentar novamente`;
        if (glyphEl) glyphEl.textContent = '!';
        if (lblEl) lblEl.textContent = 'ERR';
      } else {
        btn.setAttribute('aria-label', `Iniciar ${status.label}`);
        btn.title = `Iniciar ${status.label}`;
        if (glyphEl) glyphEl.textContent = '▶';
        if (lblEl) lblEl.textContent = 'START';
      }
    },

    async toggleFloatingStartStop() {
      const screenId = this.getActiveScreenId();
      if (!ScreenEngineAdapter.isOperatingScreen(screenId)) {
        if (typeof window.toast === 'function') {
          window.toast('Selecione um ecrã de operação (Dashboard, Híbrida, Rise & Fall, Sinais, Multi-Real ou Kaizén).');
        }
        this.syncFloatingEngineState();
        return { ok: false, noEngine: true, screenId };
      }

      const existingLock = this._pendingActionLocks[screenId];
      const preStatus = ScreenEngineAdapter.getStatus(screenId);
      if ((existingLock && existingLock.locked) || preStatus.state === 'INITIALIZING' || preStatus.state === 'STOPPING') {
        return { ok: false, ignored: true, reason: `${preStatus.state}_LOCKED`, screenId };
      }

      delete this._errorStateByScreen[screenId];
      const lockObj = { locked: true, kind: preStatus.state === 'RUNNING' ? 'stop' : 'start', startedAt: Date.now() };
      this._pendingActionLocks[screenId] = lockObj;
      this.syncFloatingEngineState();

      try {
        const res = await ScreenEngineAdapter.toggle(screenId);
        const elapsed = Date.now() - lockObj.startedAt;
        if (lockObj.kind !== 'stop' && elapsed < MIN_INIT_LOCK_MS) {
          await new Promise(resolve => setTimeout(resolve, MIN_INIT_LOCK_MS - elapsed));
        }
        if (res && res.ok === false && res.error) {
          this._errorStateByScreen[screenId] = res.error;
          if (typeof window.toast === 'function') window.toast(`⚠ ${res.error}`);
        }
        return res || { ok: true, screenId };
      } catch (err) {
        const msg = err?.message || 'Falha ao alternar o motor.';
        this._errorStateByScreen[screenId] = msg;
        if (typeof window.toast === 'function') window.toast(`⚠ ${msg}`);
        return { ok: false, error: msg, screenId };
      } finally {
        if (this._pendingActionLocks[screenId] === lockObj) {
          delete this._pendingActionLocks[screenId];
        }
        this.syncFloatingEngineState();
      }
    },

    isMobileViewport() {
      return window.matchMedia ? window.matchMedia('(max-width: 650px)').matches : (window.innerWidth <= 650);
    },

    isShellVisible() {
      const app = document.getElementById('appShell');
      if (!app) return false;
      const computed = window.getComputedStyle ? window.getComputedStyle(app).display : app.style.display;
      return app.style.display !== 'none' && computed !== 'none';
    },

    syncVisibility() {
      const root = document.getElementById('mobileRadialRoot');
      if (!root) return;
      const show = this.isShellVisible();
      root.style.display = show ? 'block' : 'none';
      if (show) {
        this.applyStoredPosition();
        this.syncFloatingEngineState();
      } else if (this.isOpen) {
        this.close({ fromPopstate: true });
      }
    },

    syncActiveScreen(explicitId = null) {
      if (explicitId) {
        this.activeLogicalId = explicitId;
      } else {
        const raw = getActiveScreenIdFromDom();
        if (raw !== 'settings' || (this.activeLogicalId !== 'management' && this.activeLogicalId !== 'settings')) {
          this.activeLogicalId = raw;
        }
      }

      const layer = document.getElementById('mrmItemsLayer');
      if (layer) {
        layer.querySelectorAll('.mrm-item').forEach(btn => {
          btn.classList.toggle('is-active', btn.dataset.mrmId === this.activeLogicalId);
        });
      }
      this.syncFloatingEngineState();
    },

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    },

    open() {
      this.init();
      if (!this.isShellVisible()) return;
      if (this._lastRenderedFamily !== getActiveMarketFamilySafe()) {
        this.renderItems();
      } else {
        this.layoutRadialPositions();
      }
      this.syncActiveScreen();
      this.isOpen = true;

      const overlay = document.getElementById('mobileRadialOverlay');
      const fab = document.getElementById('mobileRadialFab');
      if (overlay) {
        overlay.classList.add('open');
        overlay.setAttribute('aria-hidden', 'false');
      }
      if (fab) {
        fab.classList.add('is-open');
        fab.setAttribute('aria-expanded', 'true');
      }

      if (!this.pushedHistory && window.history && typeof window.history.pushState === 'function') {
        try {
          window.history.pushState({ mobileRadialOpen: true }, '');
          this.pushedHistory = true;
        } catch (_) {}
      }
    },

    close(opts = {}) {
      if (!this.isOpen && !opts.force) return;
      this.isOpen = false;
      const overlay = document.getElementById('mobileRadialOverlay');
      const fab = document.getElementById('mobileRadialFab');
      if (overlay) {
        overlay.classList.remove('open');
        overlay.setAttribute('aria-hidden', 'true');
      }
      if (fab) {
        fab.classList.remove('is-open');
        fab.setAttribute('aria-expanded', 'false');
      }

      if (this.pushedHistory && !opts.fromPopstate && window.history && typeof window.history.back === 'function') {
        this.pushedHistory = false;
        try {
          if (window.history.state && window.history.state.mobileRadialOpen) {
            window.history.back();
          }
        } catch (_) {}
      } else {
        this.pushedHistory = false;
      }
    },

    onSelectItem(itemId) {
      const item = ITEMS.find(x => x.id === itemId);
      if (!item) return;

      this.close();

      if (item.id === 'scanner') {
        const curAct = document.querySelector('.screen.active');
        const curScreen = curAct?.id ? curAct.id.replace(/^screen-/, '') : 'dashboard';
        const targetScreen = COMPATIBLE_SCANNER_SCREENS.has(curScreen) ? curScreen : 'dashboard';
        if (window.DerivScanner && typeof window.DerivScanner.open === 'function') {
          window.DerivScanner.open(targetScreen);
        } else if (typeof window.go === 'function') {
          window.go('scanner');
        }
        this.syncActiveScreen('scanner');
        return;
      }

      this.activeLogicalId = item.id;
      if (typeof window.go === 'function') {
        window.go(item.screen);
      }

      if (item.id === 'strategies' && typeof window.showStrategyPane === 'function') {
        window.showStrategyPane('saved');
      } else if (item.id === 'management') {
        setTimeout(() => {
          const mgmt = document.getElementById('screen-management');
          if (mgmt) mgmt.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 50);
      } else if (item.id === 'settings') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }

      this.syncActiveScreen(item.id);
    },

    getItems: () => getScopedItems().map(x => ({ ...x }))
  };

  window.MobileRadialMenu = MobileRadialMenu;
})(window);
