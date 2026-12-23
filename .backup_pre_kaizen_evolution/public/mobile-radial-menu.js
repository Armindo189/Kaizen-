/**
 * ============================================================================
 * MENU RADIAL HOLOGRÁFICO MOBILE — DERIV PRO BOT
 * Substitui a barra inferior em telas móveis (<= 650px), preservando a sidebar desktop.
 * Animações exclusivas em compositor GPU (transform, opacity) + safe-area + botão Voltar.
 * ============================================================================
 */
(function (window) {
  'use strict';

  const COMPATIBLE_SCANNER_SCREENS = new Set(['dashboard', 'hibrida-dash', 'sinais', 'multi-real']);

  const ITEMS = [
    // Anel Interno (4 ações principais de operação)
    { id: 'dashboard', screen: 'dashboard', label: 'Dashboard', icon: '⌂', ring: 'inner' },
    { id: 'hibrida-dash', screen: 'hibrida-dash', label: 'Híbrida', icon: '⚡', ring: 'inner' },
    { id: 'sinais', screen: 'sinais', label: 'Sinais', icon: '📡', ring: 'inner' },
    { id: 'multi-real', screen: 'multi-real', label: 'Multi-Real', icon: '🔥', ring: 'inner' },

    // Anel Externo (8 destinos complementares + Scanner)
    { id: 'strategies', screen: 'strategies', label: 'Estratégias', icon: '🧠', ring: 'outer' },
    { id: 'scanner', screen: null, label: 'Scanner AI', icon: '🔍', ring: 'outer', isAction: true },
    { id: 'backtest', screen: 'backtest', label: 'Backtest', icon: '📈', ring: 'outer' },
    { id: 'management', screen: 'settings', label: 'Gerenc.', icon: '💰', ring: 'outer' },
    { id: 'api', screen: 'api', label: 'API', icon: '🔐', ring: 'outer' },
    { id: 'notifications', screen: 'notifications', label: 'Notif.', icon: '🔔', ring: 'outer' },
    { id: 'logs', screen: 'logs', label: 'Logs', icon: '📜', ring: 'outer' },
    { id: 'settings', screen: 'settings', label: 'Definições', icon: '⚙', ring: 'outer' }
  ];

  function getAiFabSvg() {
    return `
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 2.2L14.5 8.1L20.5 10.5L14.5 12.9L12 18.8L9.5 12.9L3.5 10.5L9.5 8.1L12 2.2Z"
              fill="currentColor" stroke="#e9fff8" stroke-width="1.2" stroke-linejoin="round"/>
        <circle cx="19" cy="18.2" r="2" fill="#38bdf8"/>
        <circle cx="5.2" cy="18.2" r="1.5" fill="#c084fc"/>
      </svg>
    `;
  }

  const MobileRadialMenu = {
    initialized: false,
    isOpen: false,
    pushedHistory: false,
    activeLogicalId: 'dashboard',
    _resizeRaf: null,

    init() {
      if (this.initialized) return;
      this.initialized = true;
      this.ensureDom();
      this.bindEvents();
      this.syncActiveScreen();
      this.syncVisibility();
    },

    ensureDom() {
      if (document.getElementById('mobileRadialRoot')) return;

      const root = document.createElement('div');
      root.id = 'mobileRadialRoot';
      root.className = 'mrm-root';
      root.innerHTML = `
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
        <button type="button" id="mobileRadialFab" class="mrm-fab" aria-label="Abrir Menu Radial IA" aria-expanded="false">
          <span class="mrm-fab-pulse"></span>
          <span class="mrm-fab-icon">${getAiFabSvg()}</span>
        </button>
      `;
      document.body.appendChild(root);
      this.renderItems();
    },

    renderItems() {
      const layer = document.getElementById('mrmItemsLayer');
      if (!layer) return;

      layer.innerHTML = ITEMS.map(item => `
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

      const vw = window.innerWidth || 375;
      const vh = window.innerHeight || 667;
      const maxRadiusX = Math.max(106, (vw / 2) - 34);
      const maxRadiusY = Math.max(106, (vh / 2) - 44);
      const maxAllowedOuter = Math.min(168, maxRadiusX, maxRadiusY);
      const rOuter = Math.max(106, maxAllowedOuter);
      const rInner = Math.max(60, Math.min(92, Math.round(rOuter * 0.56)));

      if (ringInnerEl) {
        ringInnerEl.style.width = `${rInner * 2}px`;
        ringInnerEl.style.height = `${rInner * 2}px`;
      }
      if (ringOuterEl) {
        ringOuterEl.style.width = `${rOuter * 2}px`;
        ringOuterEl.style.height = `${rOuter * 2}px`;
      }

      const innerItems = ITEMS.filter(i => i.ring === 'inner');
      const outerItems = ITEMS.filter(i => i.ring === 'outer');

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
        const angle = (-Math.PI / 2) + (Math.PI / outerItems.length) + (idx * (2 * Math.PI) / outerItems.length);
        const x = Math.round(Math.cos(angle) * rOuter);
        const y = Math.round(Math.sin(angle) * rOuter);
        const btn = layer.querySelector(`[data-mrm-id="${item.id}"]`);
        if (btn) {
          btn.style.setProperty('--tx', `${x}px`);
          btn.style.setProperty('--ty', `${y}px`);
          btn.style.setProperty('--delay', `${60 + idx * 18}ms`);
        }
      });
    },

    bindEvents() {
      const fab = document.getElementById('mobileRadialFab');
      const backdrop = document.getElementById('mobileRadialBackdrop');
      const closeBtn = document.getElementById('mrmHubCloseBtn');

      if (fab) {
        fab.addEventListener('click', ev => {
          ev.stopPropagation();
          this.toggle();
        });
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
          this.layoutRadialPositions();
          this.syncVisibility();
        });
      });

      window.addEventListener('orientationchange', () => {
        setTimeout(() => {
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

      // Observa mudanças no appShell (Auth gate / Admin console) para ocultar FAB com segurança
      const appShell = document.getElementById('appShell');
      if (appShell && typeof MutationObserver === 'function') {
        const mo = new MutationObserver(() => this.syncVisibility());
        mo.observe(appShell, { attributes: true, attributeFilter: ['style'] });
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
      const show = this.isMobileViewport() && this.isShellVisible();
      root.style.display = show ? 'block' : 'none';
      if (!show && this.isOpen) {
        this.close({ fromPopstate: true });
      }
    },

    syncActiveScreen(explicitId = null) {
      if (explicitId) {
        this.activeLogicalId = explicitId;
      } else {
        const act = document.querySelector('.screen.active');
        if (act && act.id) {
          const raw = act.id.replace(/^screen-/, '');
          if (raw !== 'settings' || (this.activeLogicalId !== 'management' && this.activeLogicalId !== 'settings')) {
            this.activeLogicalId = raw;
          }
        }
      }

      const layer = document.getElementById('mrmItemsLayer');
      if (!layer) return;
      layer.querySelectorAll('.mrm-item').forEach(btn => {
        btn.classList.toggle('is-active', btn.dataset.mrmId === this.activeLogicalId);
      });
    },

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    },

    open() {
      this.init();
      if (!this.isShellVisible()) return;
      this.layoutRadialPositions();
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
        if (!COMPATIBLE_SCANNER_SCREENS.has(curScreen) && typeof window.go === 'function') {
          window.go('dashboard');
          this.syncActiveScreen('dashboard');
        }
        if (window.DerivScanner && typeof window.DerivScanner.open === 'function') {
          window.DerivScanner.open(targetScreen);
        }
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
    }
  };

  window.MobileRadialMenu = MobileRadialMenu;
})(window);
