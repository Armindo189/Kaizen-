/**
 * DERIV PRO BOT — VERSIONAMENTO DE DADOS, MIGRAÇÕES CONTROLADAS, BACKUP & ROLLBACK
 * Garante que atualizações futuras preservem integralmente estratégias, configurações,
 * Martingale, preferências e histórico do utilizador, com backup automático e rollback
 * caso qualquer etapa de migração falhe.
 */
(function (root) {
  'use strict';

  const CURRENT_SCHEMA_VERSION = 2;
  const CURRENT_APP_VERSION = '1.0.0';
  const CURRENT_RELEASE_TAG = 'v1.0.0 LITE';
  const BUILD_ID = '2026.12.11-lite.2';

  const META_KEY = 'dpb_data_schema_meta_v1';
  const BACKUP_KEY = 'dpb_pre_migration_backup_v1';
  const KNOWN_SINGLE_KEYS = ['deriv_pro_single_v3', 'deriv_pro_guest'];

  root.APP_VERSION_META = {
    appName: 'KAIZÉN DERIV PRO BOT',
    shortName: 'Deriv Pro Bot',
    version: CURRENT_APP_VERSION,
    channel: 'LITE',
    releaseTag: CURRENT_RELEASE_TAG,
    dataSchemaVersion: CURRENT_SCHEMA_VERSION,
    buildId: BUILD_ID
  };

  function safeReadStorage(key) {
    try {
      if (typeof localStorage === 'undefined') return null;
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function safeWriteStorage(key, val) {
    try {
      if (typeof localStorage === 'undefined') return false;
      localStorage.setItem(key, val);
      return true;
    } catch (_) {
      return false;
    }
  }

  function parseJsonSafe(raw, fallback = null) {
    if (!raw || typeof raw !== 'string') return fallback;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function discoverWorkspaceKeys() {
    const found = new Set(KNOWN_SINGLE_KEYS);
    try {
      if (typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k) continue;
          if (
            k.startsWith('deriv_pro_user_') ||
            k.startsWith('deriv_pro_single_') ||
            k === 'dpb_universal_mg_library_v1' ||
            k === 'dpb_universal_mg_instances_v1'
          ) {
            found.add(k);
          }
        }
      }
    } catch (_) {}
    return Array.from(found);
  }

  function cloneJson(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function createSnapshotFromStorage(label = 'auto') {
    const entries = {};
    const keys = discoverWorkspaceKeys();
    for (const k of keys) {
      const raw = safeReadStorage(k);
      if (raw !== null) {
        entries[k] = raw;
      }
    }
    const snapshot = {
      snapshotId: 'snap-' + Date.now(),
      label,
      appVersion: CURRENT_APP_VERSION,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      keyCount: Object.keys(entries).length,
      entries
    };
    return snapshot;
  }

  function saveSnapshotBackup(snapshot) {
    try {
      const serialized = JSON.stringify(snapshot);
      // Limite preventivo de 2.5MB no localStorage para o backup local
      if (serialized.length > 2_500_000) {
        const compactEntries = {};
        for (const [k, raw] of Object.entries(snapshot.entries || {})) {
          const parsed = parseJsonSafe(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const copy = { ...parsed };
            if (Array.isArray(copy.logs)) copy.logs = copy.logs.slice(0, 60);
            if (Array.isArray(copy.trades)) copy.trades = copy.trades.slice(0, 100);
            compactEntries[k] = JSON.stringify(copy);
          } else {
            compactEntries[k] = raw;
          }
        }
        snapshot.entries = compactEntries;
        snapshot.compacted = true;
      }
      return safeWriteStorage(BACKUP_KEY, JSON.stringify(snapshot));
    } catch (_) {
      return false;
    }
  }

  function restoreSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.entries) {
      throw new Error('Snapshot de backup inválido ou incompleto.');
    }
    const entries = snapshot.entries;
    for (const [k, rawVal] of Object.entries(entries)) {
      if (typeof rawVal === 'string') {
        safeWriteStorage(k, rawVal);
      } else {
        safeWriteStorage(k, JSON.stringify(rawVal));
      }
    }
    return {
      restoredKeys: Object.keys(entries),
      snapshotId: snapshot.snapshotId || null,
      createdAt: snapshot.createdAt || null
    };
  }

  function sanitizeStratV2(raw) {
    if (!raw || typeof raw !== 'object') return raw;
    const s = { ...raw };
    delete s.martingale;
    delete s.martingaleType;
    delete s.martingaleStages;
    delete s.martingaleFactor;
    delete s.martingaleParts;
    delete s.mg;
    delete s.mgType;
    delete s.mgMode;
    if (s.risk && typeof s.risk === 'object') {
      const r = { ...s.risk };
      delete r.martingale;
      delete r.martingaleType;
      delete r.martingaleStages;
      delete r.martingaleFactor;
      delete r.martingaleParts;
      delete r.mg;
      delete r.signalPolicy;
      delete r.mgMode;
      s.risk = r;
    }
    if (s.config && typeof s.config === 'object') {
      const cfg = { ...s.config };
      if (cfg.parameters && typeof cfg.parameters === 'object') {
        const p = { ...cfg.parameters };
        delete p.martingale;
        delete p.martingaleType;
        delete p.martingaleStages;
        delete p.martingaleFactor;
        delete p.martingaleParts;
        delete p.martingale_mode;
        delete p.mg;
        delete p.mgType;
        delete p.mgFactor;
        delete p.mgParts;
        delete p.mgSequence;
        delete p.mgFormula;
        cfg.parameters = p;
      }
      const prevMgmt = (cfg.management && typeof cfg.management === 'object') ? { ...cfg.management } : {};
      prevMgmt.martingale = { mode: 'dashboard', type: 'none' };
      prevMgmt.martingale_mode = 'dashboard';
      cfg.management = prevMgmt;
      s.config = cfg;
    }
    if (typeof s.code === 'string' && s.code.length > 0) {
      s.code = s.code
        .replace(/mode\s*:\s*['"]strategy['"]/g, 'mode: "dashboard"')
        .replace(/mgMode\s*:\s*['"]strategy['"]/g, 'mgMode: "dashboard"')
        .replace(/martingale_mode\s*:\s*['"]strategy['"]/g, 'martingale_mode: "dashboard"');
    }
    return s;
  }

  function sanitizeRrV2(rr) {
    if (!rr || typeof rr !== 'object') return rr;
    const next = { ...rr };
    if (next.mgMode === 'strategy') next.mgMode = 'dashboard';
    if (next.mg && typeof next.mg === 'object') {
      next.mg = { ...next.mg };
      if (next.mg.mode === 'strategy') next.mg.mode = 'dashboard';
      if (next.mg.type === 'strategy') next.mg.type = 'none';
    }
    return next;
  }

  // Migrações incrementais v0 -> v1 -> v2 (estritamente preservadoras + remoção de Martingale interno)
  const MIGRATORS = {
    1(payload, key) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return payload;
      }
      const next = cloneJson(payload);
      if (key.startsWith('deriv_pro_')) {
        if (!Array.isArray(next.strategies)) next.strategies = [];
        if (!Array.isArray(next.trash)) next.trash = [];
        if (!Array.isArray(next.logs)) next.logs = [];
        if (!Array.isArray(next.kaizenGales)) next.kaizenGales = [];
        if (next.mode !== 'real' && next.mode !== 'simulado') {
          next.mode = 'simulado';
        }
        if (next.activeMarketFamily !== 'accumulators' && next.activeMarketFamily !== 'turbos') {
          next.activeMarketFamily = 'digits';
        }
      }
      next.schemaVersion = 1;
      next.appVersion = CURRENT_APP_VERSION;
      next.migratedAt = next.migratedAt || new Date().toISOString();
      return next;
    },
    2(payload, key) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return payload;
      }
      const next = cloneJson(payload);
      if (key === 'dpb_universal_mg_instances_v1') {
        for (const [instKey, instVal] of Object.entries(next)) {
          if (instVal && typeof instVal === 'object' && instVal.config && typeof instVal.config === 'object') {
            if (instVal.config.mode === 'strategy') {
              instVal.config.mode = 'dashboard';
            }
            if (instVal.config.type === 'strategy') {
              instVal.config.type = 'none';
            }
            next[instKey] = instVal;
          }
        }
      } else if (key.startsWith('deriv_pro_')) {
        if (Array.isArray(next.strategies)) {
          next.strategies = next.strategies.map(sanitizeStratV2);
        }
        if (Array.isArray(next.trash)) {
          next.trash = next.trash.map(sanitizeStratV2);
        }
        if (next.runtimeRisk) {
          next.runtimeRisk = sanitizeRrV2(next.runtimeRisk);
        }
        if (next.multiReal && typeof next.multiReal === 'object') {
          if (next.multiReal.mgMode === 'strategy') next.multiReal.mgMode = 'dashboard';
          if (next.multiReal.params && typeof next.multiReal.params === 'object') {
            if (next.multiReal.params.mgType === 'strategy') next.multiReal.params.mgType = 'dashboard';
            if (next.multiReal.params.mgMode === 'strategy') next.multiReal.params.mgMode = 'dashboard';
          }
        }
        if (next.sinais && typeof next.sinais === 'object') {
          if (next.sinais.mgMode === 'strategy') next.sinais.mgMode = 'dashboard';
        }
      }
      next.schemaVersion = 2;
      next.appVersion = CURRENT_APP_VERSION;
      next.migratedAt = new Date().toISOString();
      return next;
    }
  };

  function migratePayloadObject(rawPayload, key, opts = {}) {
    const targetVersion = Number(opts.targetVersion || CURRENT_SCHEMA_VERSION);
    const customMigrators = opts.migrators || MIGRATORS;

    if (Array.isArray(rawPayload)) {
      // Listas puras (ex: dpb_universal_mg_library_v1) permanecem intactas
      return { data: rawPayload, fromVersion: 1, toVersion: 1, changed: false };
    }
    if (!rawPayload || typeof rawPayload !== 'object') {
      return { data: rawPayload, fromVersion: targetVersion, toVersion: targetVersion, changed: false };
    }

    const startVersion = Number.isFinite(Number(rawPayload.schemaVersion))
      ? Number(rawPayload.schemaVersion)
      : 0;

    if (startVersion >= targetVersion) {
      return { data: rawPayload, fromVersion: startVersion, toVersion: startVersion, changed: false };
    }

    let current = cloneJson(rawPayload);
    for (let v = startVersion + 1; v <= targetVersion; v++) {
      const fn = customMigrators[v];
      if (typeof fn === 'function') {
        current = fn(current, key);
      }
      if (current && typeof current === 'object' && !Array.isArray(current)) {
        current.schemaVersion = v;
      }
    }

    return {
      data: current,
      fromVersion: startVersion,
      toVersion: targetVersion,
      changed: true
    };
  }

  const AppMigrationManager = {
    CURRENT_SCHEMA_VERSION,
    CURRENT_APP_VERSION,
    CURRENT_RELEASE_TAG,

    getStatus() {
      const meta = parseJsonSafe(safeReadStorage(META_KEY), null);
      const backup = parseJsonSafe(safeReadStorage(BACKUP_KEY), null);
      return {
        appVersion: CURRENT_APP_VERSION,
        releaseTag: CURRENT_RELEASE_TAG,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        meta,
        hasBackup: Boolean(backup && backup.entries),
        backupSummary: backup ? {
          snapshotId: backup.snapshotId,
          label: backup.label,
          createdAt: backup.createdAt,
          keyCount: backup.keyCount || Object.keys(backup.entries || {}).length
        } : null
      };
    },

    runAllMigrations(opts = {}) {
      const keys = discoverWorkspaceKeys();
      const pending = [];

      for (const k of keys) {
        const raw = safeReadStorage(k);
        if (!raw) continue;
        const parsed = parseJsonSafe(raw, null);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        const v = Number.isFinite(Number(parsed.schemaVersion)) ? Number(parsed.schemaVersion) : 0;
        if (v < CURRENT_SCHEMA_VERSION || opts.forceTestMigration) {
          pending.push({ key: k, parsed, fromVersion: v });
        }
      }

      if (!pending.length) {
        const existingMeta = parseJsonSafe(safeReadStorage(META_KEY), null);
        if (!existingMeta || Number(existingMeta.schemaVersion) !== CURRENT_SCHEMA_VERSION) {
          safeWriteStorage(META_KEY, JSON.stringify({
            schemaVersion: CURRENT_SCHEMA_VERSION,
            appVersion: CURRENT_APP_VERSION,
            lastCheckedAt: new Date().toISOString(),
            status: 'up_to_date',
            migratedKeys: []
          }));
        }
        return { ok: true, migrated: 0, rolledBack: false, keys: [] };
      }

      // 1. Backup completo ANTES de qualquer escrita
      const snapshot = createSnapshotFromStorage(`pre-migration-v${CURRENT_SCHEMA_VERSION}`);
      saveSnapshotBackup(snapshot);

      const migratedKeys = [];
      try {
        for (const item of pending) {
          const result = migratePayloadObject(item.parsed, item.key, opts);
          if (result.changed) {
            safeWriteStorage(item.key, JSON.stringify(result.data));
            migratedKeys.push({
              key: item.key,
              fromVersion: result.fromVersion,
              toVersion: result.toVersion
            });
          }
        }
        safeWriteStorage(META_KEY, JSON.stringify({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          appVersion: CURRENT_APP_VERSION,
          lastMigrationAt: new Date().toISOString(),
          lastCheckedAt: new Date().toISOString(),
          status: 'migrated',
          migratedKeys
        }));
        return { ok: true, migrated: migratedKeys.length, rolledBack: false, keys: migratedKeys };
      } catch (err) {
        // 2. Rollback automático se qualquer etapa falhar
        try {
          restoreSnapshot(snapshot);
        } catch (_) {}
        safeWriteStorage(META_KEY, JSON.stringify({
          schemaVersion: pending[0]?.fromVersion || 0,
          appVersion: CURRENT_APP_VERSION,
          lastCheckedAt: new Date().toISOString(),
          status: 'rolled_back',
          error: err?.message || String(err)
        }));
        return {
          ok: false,
          migrated: 0,
          rolledBack: true,
          error: err?.message || String(err)
        };
      }
    },

    createManualBackupSnapshot(label = 'manual') {
      const snap = createSnapshotFromStorage(label);
      const ok = saveSnapshotBackup(snap);
      return { ok, snapshot: snap };
    },

    rollbackLastMigration() {
      const backup = parseJsonSafe(safeReadStorage(BACKUP_KEY), null);
      if (!backup) {
        return { ok: false, error: 'Nenhum backup pré-migração encontrado.' };
      }
      const res = restoreSnapshot(backup);
      safeWriteStorage(META_KEY, JSON.stringify({
        schemaVersion: Number(backup.schemaVersion || 0),
        appVersion: CURRENT_APP_VERSION,
        lastCheckedAt: new Date().toISOString(),
        status: 'manual_rollback'
      }));
      return { ok: true, ...res };
    },

    exportBackupPayload() {
      const snapshot = createSnapshotFromStorage('user-export');
      return {
        format: 'kaizen-deriv-pro-bot-backup',
        formatVersion: 1,
        ...snapshot
      };
    },

    downloadBackupJson() {
      try {
        const payload = this.exportBackupPayload();
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `kaizen-deriv-pro-bot-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (typeof root.toast === 'function') {
          root.toast('✓ Backup completo exportado em JSON.');
        }
        return true;
      } catch (err) {
        if (typeof root.toast === 'function') {
          root.toast('❌ Falha ao exportar backup: ' + (err.message || String(err)));
        }
        return false;
      }
    },

    importBackupJson(jsonText) {
      const parsed = typeof jsonText === 'string' ? parseJsonSafe(jsonText, null) : jsonText;
      if (!parsed || parsed.format !== 'kaizen-deriv-pro-bot-backup' || !parsed.entries) {
        throw new Error('Ficheiro de backup inválido ou incompatível.');
      }
      const preRestore = createSnapshotFromStorage('pre-import');
      saveSnapshotBackup(preRestore);
      const res = restoreSnapshot(parsed);
      this.runAllMigrations();
      if (typeof root.loadState === 'function') {
        try { root.loadState(); } catch (_) {}
      }
      if (typeof root.renderSaved === 'function') {
        try { root.renderSaved(); } catch (_) {}
      }
      return { ok: true, ...res };
    },

    renderSettingsCard() {
      const el = typeof document !== 'undefined' ? document.getElementById('versionBackupStatusBox') : null;
      if (!el) return;
      const st = this.getStatus();
      const backupTxt = st.hasBackup
        ? `Backup local disponível (${st.backupSummary.keyCount} registos · ${new Date(st.backupSummary.createdAt).toLocaleString('pt-PT')})`
        : 'Nenhum snapshot pré-migração criado ainda.';
      el.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin-bottom:10px">
          <div style="background:#071013;border:1px solid #183036;border-radius:8px;padding:8px 10px">
            <div style="font-size:10px;color:var(--muted);text-transform:uppercase">Versão Atual</div>
            <div style="font-weight:800;color:var(--green);margin-top:2px">${st.releaseTag}</div>
          </div>
          <div style="background:#071013;border:1px solid #183036;border-radius:8px;padding:8px 10px">
            <div style="font-size:10px;color:var(--muted);text-transform:uppercase">Schema de Dados</div>
            <div style="font-weight:800;color:#e8fff6;margin-top:2px">v${st.schemaVersion} (${st.meta?.status || 'ok'})</div>
          </div>
          <div style="background:#071013;border:1px solid #183036;border-radius:8px;padding:8px 10px">
            <div style="font-size:10px;color:var(--muted);text-transform:uppercase">Build ID</div>
            <div style="font-weight:700;color:#93c5fd;margin-top:2px;font-size:12px">${BUILD_ID}</div>
          </div>
        </div>
        <div style="font-size:11.5px;color:#9db1ab">${backupTxt}</div>
      `;
    }
  };

  // Executa migração automática segura no carregamento inicial
  try {
    AppMigrationManager.runAllMigrations();
  } catch (_) {}

  root.AppMigrationManager = AppMigrationManager;
})(typeof window !== 'undefined' ? window : globalThis);
