/**
 * DERIV PRO BOT — GESTOR DE ATUALIZAÇÕES SEGURAS E CACHE CONTROLADA
 * - Verifica nova versão sem recarregar à força
 * - NUNCA interrompe ou reinicia o aplicativo durante operações reais ativas
 * - Garante backup automático antes de qualquer atualização aplicada
 */
(function (window) {
  'use strict';

  const POLL_INTERVAL_MS = 5 * 60 * 1000;
  let pollTimer = null;
  let pendingRemoteVersion = null;
  let swRegistration = null;

  function getCurrentMeta() {
    return window.APP_VERSION_META || {
      version: '1.0.0',
      channel: 'LITE',
      releaseTag: 'v1.0.0 LITE',
      dataSchemaVersion: 1,
      buildId: '2026.11.29-lite.1'
    };
  }

  function isAnyRealOperationActive() {
    try {
      const st = window.state;
      if (st) {
        const inRealMode = st.mode === 'real';
        if (inRealMode && (st.running || st.hybridRunning || st.isPlacingRealTrade || st.pendingRealTrade)) {
          return true;
        }
        if (Array.isArray(st.pendingPositions) && st.pendingPositions.some(p => p && p.mode === 'real')) {
          return true;
        }
      }
      if (window.MultiRealEngine && Array.isArray(window.MultiRealEngine.robots)) {
        if (window.MultiRealEngine.robots.some(r => r && r.running && r.mode !== 'simulado')) {
          return true;
        }
      }
      if (window.KaizenEngine) {
        const kState = window.KaizenEngine.state;
        const activeK = ['running', 'recovering', 'executing', 'stopping'].includes(kState);
        if (activeK && window.KaizenEngine.mode === 'real') return true;
      }
      if (window.AccumulatorsEngine && window.AccumulatorsEngine.running && window.AccumulatorsEngine.mode === 'real') {
        return true;
      }
      if (window.TurbosEngine && window.TurbosEngine.running && window.TurbosEngine.mode === 'real') {
        return true;
      }
      if (window.RiseFallEngine && window.RiseFallEngine.running && window.RiseFallEngine.mode === 'real') {
        return true;
      }
    } catch (_) {}
    return false;
  }

  function renderUpdateBanner(remote) {
    const banner = document.getElementById('appUpdateBanner');
    if (!banner || !remote) return;

    const busyReal = isAnyRealOperationActive();
    const label = `${remote.releaseTag || ('v' + remote.version)} (${remote.buildId || ''})`;

    banner.style.display = 'flex';
    if (busyReal) {
      banner.style.borderColor = '#ffd166';
      banner.style.background = 'rgba(38, 28, 8, 0.96)';
      banner.innerHTML = `
        <div style="flex:1;min-width:220px;font-size:12px;color:#fef3c7">
          <b>🔄 Nova atualização disponível (${label})</b> — Operação REAL em curso: a atualização NÃO será aplicada automaticamente agora para proteger o seu contrato.
        </div>
        <span class="tag" style="background:#3f2d0a;color:#ffd166">Aguardar fim da operação</span>
      `;
    } else {
      banner.style.borderColor = '#00f5a0';
      banner.style.background = 'rgba(7, 24, 19, 0.96)';
      banner.innerHTML = `
        <div style="flex:1;min-width:220px;font-size:12px;color:#d1fae5">
          <b>🚀 Nova versão disponível (${label})</b> — Os seus dados e estratégias serão preservados com backup automático antes da atualização.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn small primary" onclick="window.AppUpdateManager.applySafeUpdate()">⚡ Atualizar Agora</button>
          <button type="button" class="btn small ghost" onclick="window.AppUpdateManager.dismissBanner()">Depois</button>
        </div>
      `;
    }
  }

  const AppUpdateManager = {
    init() {
      this.registerServiceWorker();
      if (window.AppMigrationManager && typeof window.AppMigrationManager.renderSettingsCard === 'function') {
        window.AppMigrationManager.renderSettingsCard();
      }
      setTimeout(() => this.checkForUpdates({ manual: false }), 4000);
      if (!pollTimer) {
        pollTimer = setInterval(() => this.checkForUpdates({ manual: false }), POLL_INTERVAL_MS);
      }
    },

    isAnyRealOperationActive,

    registerServiceWorker() {
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
      const isSecure = window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (!isSecure) return;

      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          swRegistration = reg;
          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                if (!pendingRemoteVersion) {
                  pendingRemoteVersion = { ...getCurrentMeta(), swWaiting: true };
                }
                renderUpdateBanner(pendingRemoteVersion);
              }
            });
          });
        })
        .catch(() => {});
    },

    async checkForUpdates(opts = {}) {
      const cur = getCurrentMeta();
      try {
        let res = await fetch(`/api/version?_ts=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) {
          res = await fetch(`/version.json?_ts=${Date.now()}`, { cache: 'no-store' });
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const remote = await res.json();
        const hasNewVersion =
          (remote.version && remote.version !== cur.version) ||
          (remote.buildId && remote.buildId !== cur.buildId);

        if (hasNewVersion) {
          pendingRemoteVersion = remote;
          renderUpdateBanner(remote);
          return { updateAvailable: true, current: cur, remote };
        }

        if (opts.manual && typeof window.toast === 'function') {
          window.toast(`✓ Já está na versão mais recente (${cur.releaseTag}).`);
        }
        return { updateAvailable: false, current: cur, remote };
      } catch (err) {
        if (opts.manual && typeof window.toast === 'function') {
          window.toast('Não foi possível verificar atualizações agora.');
        }
        return { updateAvailable: false, error: err?.message || String(err) };
      }
    },

    async applySafeUpdate() {
      if (isAnyRealOperationActive()) {
        if (typeof window.toast === 'function') {
          window.toast('⚠ Operação REAL ativa: termine ou pare o robô real antes de atualizar.');
        }
        if (pendingRemoteVersion) renderUpdateBanner(pendingRemoteVersion);
        return { applied: false, reason: 'REAL_OPERATION_ACTIVE' };
      }

      if (window.AppMigrationManager && typeof window.AppMigrationManager.createManualBackupSnapshot === 'function') {
        window.AppMigrationManager.createManualBackupSnapshot('pre-update');
      }
      if (typeof window.saveState === 'function') {
        try { window.saveState(); } catch (_) {}
      }
      if (window.AuthSystem && window.AuthSystem.authenticated && window.AuthSystem.subjectType === 'user') {
        try { await window.AuthSystem.pushWorkspaceToServer(); } catch (_) {}
      }

      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
      } catch (_) {}

      if (swRegistration && swRegistration.waiting) {
        try {
          swRegistration.waiting.postMessage({ type: 'SKIP_WAITING_SAFE' });
        } catch (_) {}
      }

      window.location.reload();
      return { applied: true };
    },

    dismissBanner() {
      const banner = document.getElementById('appUpdateBanner');
      if (banner) banner.style.display = 'none';
    }
  };

  window.AppUpdateManager = AppUpdateManager;
})(window);
