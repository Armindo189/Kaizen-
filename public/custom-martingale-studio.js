/**
 * KAIZÉN DERIV PRO BOT — ESTÚDIO INDEPENDENTE DE MARTINGALE PERSONALIZADO
 * Aba dedicada dentro da tela ESTRATÉGIAS:
 *   1. Criar Martingale (G1–G15, stake de referência, família, método, versionamento)
 *   2. Meus Martingales personalizados (Editar -> nova versão, Duplicar, Eliminar, Consultar)
 *   3. Consultar e adaptar à estratégia (Adaptação proporcional real + Consulta Deriv isolada + UTILIZAR/RECUSAR + Consulta individual)
 *   4. Associações e autorizações (Vínculo versionado Martingale <-> Estratégia, invalidação automática)
 *   5. Histórico de consultas (Auditoria completa persistida em SQLite)
 */
(function (window) {
  'use strict';

  const V = () => window.DerivProposalValidator;

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtMoney(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '—';
    return `${num < 0 ? '-' : ''}$${Math.abs(num).toFixed(2)}`;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('pt-PT', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch (_) {
      return String(iso);
    }
  }

  async function apiJson(url, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(window.AuthSystem?.getSessionHeaders ? window.AuthSystem.getSessionHeaders() : {}),
      ...(options.headers || {})
    };
    const res = await fetch(url, { credentials: 'same-origin', ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Erro HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  const CustomMartingaleStudio = {
    initialized: false,
    items: [],
    authorizations: [],
    consultations: [],
    recoverySessions: [],
    editingId: null,
    deleteConfirmId: null,
    selectedMgIdForConsult: '',
    selectedStratIdForConsult: '',
    lastConsultationReport: null,
    isConsulting: false,
    isIndividualConsulting: false,

    init() {
      if (this.initialized) return;
      this.initialized = true;
      this.renderAll();
      if (window.AuthSystem?.authenticated) {
        this.hydrateFromServer().catch(() => {});
      }
    },

    resetInMemory() {
      this.items = [];
      this.authorizations = [];
      this.consultations = [];
      this.recoverySessions = [];
      this.editingId = null;
      this.deleteConfirmId = null;
      this.selectedMgIdForConsult = '';
      this.selectedStratIdForConsult = '';
      this.lastConsultationReport = null;
      this.renderAll();
    },

    async hydrateFromServer() {
      if (!window.AuthSystem?.authenticated) return;
      try {
        const res = await apiJson('/api/custom-martingales', { method: 'GET' });
        this.items = Array.isArray(res.items) ? res.items : [];
        this.authorizations = Array.isArray(res.authorizations) ? res.authorizations : [];
        this.consultations = Array.isArray(res.consultations) ? res.consultations : [];
        this.recoverySessions = Array.isArray(res.recoverySessions) ? res.recoverySessions : [];

        if (!this.selectedMgIdForConsult && this.items.length) {
          this.selectedMgIdForConsult = this.items[0].id;
        }
        const activeId = window.state?.activeStrategy?.id;
        if (!this.selectedStratIdForConsult && activeId) {
          this.selectedStratIdForConsult = activeId;
        }

        // Restaurar sessão de recuperação se compatível com estratégia ativa
        this.restoreActiveRecoveryToRuntime();
        this.renderAll();
        if (typeof window.renderMartingaleConfig === 'function') {
          try { window.renderMartingaleConfig(); } catch (_) {}
        }
      } catch (err) {
        console.warn('[CustomMartingaleStudio hydrate]:', err?.message || err);
      }
    },

    restoreActiveRecoveryToRuntime() {
      try {
        const st = window.state;
        if (!st || !st.activeStrategy || !window.UniversalMartingale) return;
        const mg = st.runtimeRisk?.mg;
        if (!mg || mg.type !== 'custom_steps') return;
        const rec = this.recoverySessions.find(
          r => r.screen === 'dashboard' && r.strategyId === st.activeStrategy.id && r.status === 'active'
        );
        if (rec && rec.state && typeof window.getDashboardUniversalMgInstance === 'function') {
          const inst = window.getDashboardUniversalMgInstance();
          if (inst && typeof inst.restoreState === 'function') {
            inst.restoreState(rec.state);
          }
        }
      } catch (_) {}
    },

    async persistRecoverySession(screen, strategyId, snapshot, mgMeta = {}) {
      if (!window.AuthSystem?.authenticated || !strategyId) return;
      try {
        await apiJson('/api/custom-martingales/recovery-sessions', {
          method: 'PUT',
          body: JSON.stringify({
            screen: screen || 'dashboard',
            strategyId,
            martingaleId: mgMeta.martingaleId || null,
            martingaleVersion: mgMeta.martingaleVersion || null,
            authorizationId: mgMeta.authorizationId || null,
            state: snapshot || {},
            status: snapshot?.recoveryActive ? 'active' : 'completed'
          })
        });
      } catch (_) {}
    },

    getStrategiesList() {
      const list = Array.isArray(window.state?.strategies) ? window.state.strategies : [];
      return list.filter(s => s && !s.deleted);
    },

    getStrategyById(id) {
      return this.getStrategiesList().find(s => s.id === id) || window.state?.activeStrategy || null;
    },

    getStrategyContractSpec(strategy) {
      const validator = V();
      if (!strategy) return null;
      const isDashActive = window.state?.activeStrategy?.id === strategy.id;
      const execMarket = isDashActive && typeof window.getExecutionMarket === 'function' ? window.getExecutionMarket() : null;
      const fallbackMarket = execMarket || strategy.market || strategy.symbol || (Array.isArray(strategy.markets) ? strategy.markets[0] : '') || window.state?.market || 'R_100';
      const currency = window.state?.auth?.activeAccount?.currency || 'USD';
      if (validator) {
        return validator.extractContractSpec(strategy, { market: fallbackMarket, currency });
      }
      const c = strategy.contract || {};
      return {
        market: fallbackMarket,
        contract_type: String(c.type || 'DIGITDIFF').toUpperCase(),
        duration: Number(c.duration || 1),
        duration_unit: c.duration_unit || 't',
        barrier: c.barrier ?? null,
        currency
      };
    },

    getStrategyInitialStake(strategy, strategyIdOverride = null) {
      const rStake = Number(window.runtimeRisk ? window.runtimeRisk().stake : (window.state?.runtimeRisk?.stake || 0));
      const activeId = window.state?.activeStrategy?.id;
      const targetId = strategyIdOverride || strategy?.id;
      if (targetId && activeId && targetId === activeId && Number.isFinite(rStake) && rStake >= 0.35) {
        return Math.round(rStake * 100) / 100;
      }
      const sStake = Number(strategy?.parameterValues?.stake ?? strategy?.stake ?? rStake ?? 0.35);
      return Math.round(Math.max(0.35, Number.isFinite(sStake) ? sStake : 0.35) * 100) / 100;
    },

    getContractSignature(strategy, baseStake = null) {
      const validator = V();
      const spec = this.getStrategyContractSpec(strategy);
      if (!spec) return '';
      if (validator) return validator.buildContractSignature(spec, baseStake);
      return `${spec.market}|${spec.contract_type}|${spec.barrier ?? '-'}|${spec.duration}|${spec.duration_unit}|${spec.currency}|base:${Number(baseStake || 0).toFixed(2)}`;
    },

    getAuthorizedForStrategy(strategy, baseStakeOverride = null) {
      if (!strategy) return [];
      const baseStake = baseStakeOverride !== null ? Number(baseStakeOverride) : this.getStrategyInitialStake(strategy);
      const currentSig = this.getContractSignature(strategy, baseStake);

      return this.authorizations.filter(auth => {
        if (auth.status !== 'authorized') return false;
        if (auth.strategyId !== strategy.id) return false;
        const mg = this.items.find(m => m.id === auth.martingaleId);
        if (!mg || Number(mg.version) !== Number(auth.martingaleVersion)) return false;
        if (auth.contractSignature !== currentSig) return false;
        return true;
      });
    },

    resolveActiveAuthorization(strategy, requestedMg = {}) {
      if (!strategy) return { valid: false, reason: 'Nenhuma estratégia ativa selecionada.' };
      const baseStake = this.getStrategyInitialStake(strategy);
      const currentSig = this.getContractSignature(strategy, baseStake);
      const authId = requestedMg?.authorizationId;
      const mgId = requestedMg?.customMartingaleId || requestedMg?.martingaleId;

      let candidate = null;
      if (authId) {
        candidate = this.authorizations.find(a => a.id === authId);
      }
      if (!candidate && mgId) {
        candidate = this.authorizations.find(
          a => a.martingaleId === mgId && a.strategyId === strategy.id && a.status === 'authorized'
        );
      }

      if (!candidate) {
        return {
          valid: false,
          reason: 'Martingale personalizado não autorizado para esta estratégia. Realize a consulta e clique em UTILIZAR na aba Martingale Personalizado.'
        };
      }
      if (candidate.status !== 'authorized') {
        return {
          valid: false,
          reason: candidate.invalidationReason || `Autorização "${candidate.status}". É obrigatória nova consulta e autorização.`
        };
      }
      if (candidate.strategyId !== strategy.id) {
        return {
          valid: false,
          reason: 'Esta autorização pertence a outra estratégia. Realize nova consulta para a estratégia atual.'
        };
      }

      const mg = this.items.find(m => m.id === candidate.martingaleId);
      if (!mg) {
        return {
          valid: false,
          reason: 'O Martingale Personalizado associado foi eliminado.'
        };
      }
      if (Number(mg.version) !== Number(candidate.martingaleVersion)) {
        return {
          valid: false,
          reason: `O Martingale "${mg.name}" foi editado (v${mg.version}) após a autorização (v${candidate.martingaleVersion}). Realize nova consulta e autorização.`
        };
      }
      if (candidate.contractSignature !== currentSig) {
        return {
          valid: false,
          reason: 'Os parâmetros da estratégia (mercado, contrato, barreira, duração ou stake inicial) mudaram após a autorização. Realize nova consulta.'
        };
      }
      if (!Array.isArray(candidate.adaptedSteps) || candidate.adaptedSteps.length !== Number(mg.levelsCount)) {
        return {
          valid: false,
          reason: 'Degraus adaptados incompatíveis com o Martingale atual.'
        };
      }

      return { valid: true, authorization: candidate, martingale: mg };
    },

    async invalidateIncompatibleForStrategy(strategy, reason = 'Parâmetros da estratégia alterados após autorização.') {
      if (!strategy?.id || !window.AuthSystem?.authenticated) return;
      const baseStake = this.getStrategyInitialStake(strategy);
      const sig = this.getContractSignature(strategy, baseStake);
      const hasMismatch = this.authorizations.some(
        a => a.status === 'authorized' && a.strategyId === strategy.id && a.contractSignature !== sig
      );
      if (!hasMismatch) return;
      try {
        await apiJson('/api/custom-martingales/authorizations/invalidate', {
          method: 'POST',
          body: JSON.stringify({
            strategyId: strategy.id,
            contractSignature: sig,
            reason
          })
        });
        await this.hydrateFromServer();
      } catch (_) {}
    },

    renderAll() {
      const pane = document.getElementById('customMgPane');
      if (!pane) return;
      pane.innerHTML = this._buildPaneHtml();
      this._bindFormDynamicEvents();
      this.renderConsultationPreview();
    },

    _getEditingSeed() {
      if (this.editingId) {
        const found = this.items.find(m => m.id === this.editingId);
        if (found) return found;
      }
      return {
        id: null,
        name: '',
        contractFamily: 'DIGITS',
        referenceStake: 0.35,
        levelsCount: 5,
        steps: [0.70, 1.40, 3.00, 6.50, 14.00],
        calcMethod: 'proportional',
        onMaxLevel: 'cap',
        description: '',
        version: 1
      };
    },

    _buildPaneHtml() {
      const seed = this._getEditingSeed();
      const levelsCount = Math.min(15, Math.max(1, Number(seed.levelsCount || 5)));
      const isEditing = Boolean(this.editingId && seed.id);

      const strategies = this.getStrategiesList();
      if (!this.selectedStratIdForConsult && strategies.length) {
        this.selectedStratIdForConsult = window.state?.activeStrategy?.id || strategies[0].id;
      }
      if (!this.selectedMgIdForConsult && this.items.length) {
        this.selectedMgIdForConsult = this.items[0].id;
      }

      const selMg = this.items.find(m => m.id === this.selectedMgIdForConsult) || null;
      const selStrat = this.getStrategyById(this.selectedStratIdForConsult) || null;

      return `
        <div class="notice ok" style="margin-bottom:14px;border-left-color:#00f5a0;background:#071518">
          <b>📐 Estúdio Independente de Martingale Personalizado (G1–G15)</b><br>
          Crie modelos de recuperação com stakes definidas por si de <b>G1 a G15</b>, guarde na sua biblioteca dedicada, adapte proporcionalmente à stake inicial real da estratégia, consulte propostas reais na <b>Deriv WebSocket API</b> e autorize explicitamente o vínculo antes de operar. Nenhuma estratégia utiliza martingale interno.
        </div>

        <!-- SECÇÃO 1: CRIAR MARTINGALE -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b3b42">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <div>
              <h3 style="margin:0;color:#00f5a0;font-size:15px">${isEditing ? `✏️ 1. Editar Martingale "${esc(seed.name)}" (Atual: v${seed.version} → Nova: v${Number(seed.version) + 1})` : '➕ 1. Criar Martingale Personalizado'}</h3>
              <small style="color:#8ba7a0">${isEditing ? 'Editar gera uma nova versão e invalida autorizações antigas para exigir nova consulta.' : 'Defina a stake de referência e apenas os degraus G1–G15 que pretende utilizar.'}</small>
            </div>
            ${isEditing ? `<button type="button" class="btn small" onclick="window.CustomMartingaleStudio.cancelEdit()">✕ Cancelar Edição</button>` : ''}
          </div>

          <div class="row">
            <div class="field" style="flex:1.4">
              <label>Nome do Martingale</label>
              <input id="cmgName" value="${esc(seed.name)}" placeholder="Ex: Recuperação Conservadora G1–G5">
            </div>
            <div class="field">
              <label>Tipo / Família de Contrato Compatível</label>
              <select id="cmgContractFamily">
                <option value="DIGITS" ${seed.contractFamily === 'DIGITS' ? 'selected' : ''}>Dígitos (Over / Under / Diff / Match / Par / Ímpar)</option>
                <option value="DIGITOVER" ${seed.contractFamily === 'DIGITOVER' ? 'selected' : ''}>DIGITOVER (Acima)</option>
                <option value="DIGITUNDER" ${seed.contractFamily === 'DIGITUNDER' ? 'selected' : ''}>DIGITUNDER (Abaixo)</option>
                <option value="DIGITDIFF" ${seed.contractFamily === 'DIGITDIFF' ? 'selected' : ''}>DIGITDIFF (Diferente)</option>
                <option value="DIGITMATCH" ${seed.contractFamily === 'DIGITMATCH' ? 'selected' : ''}>DIGITMATCH (Igual)</option>
                <option value="DIGITEVEN_ODD" ${seed.contractFamily === 'DIGITEVEN_ODD' ? 'selected' : ''}>Par / Ímpar</option>
                <option value="CALL_PUT" ${seed.contractFamily === 'CALL_PUT' ? 'selected' : ''}>CALL / PUT (Sobe / Desce)</option>
                <option value="ALL" ${seed.contractFamily === 'ALL' ? 'selected' : ''}>Universal (Qualquer Contrato)</option>
              </select>
            </div>
            <div class="field">
              <label>Stake de Referência ($ USD)</label>
              <input id="cmgRefStake" type="number" min="0.35" step="0.01" value="${Number(seed.referenceStake || 0.35).toFixed(2)}">
              <small>Base usada para calcular a adaptação proporcional para qualquer estratégia.</small>
            </div>
          </div>

          <div class="row" style="margin-top:10px">
            <div class="field">
              <label>Quantidade de Níveis (G1 a G15)</label>
              <select id="cmgLevelsCount">
                ${Array.from({ length: 15 }, (_, i) => {
                  const n = i + 1;
                  return `<option value="${n}" ${n === levelsCount ? 'selected' : ''}>${n} ${n === 1 ? 'nível (G1)' : `níveis (G1–G${n})`}</option>`;
                }).join('')}
              </select>
            </div>
            <div class="field">
              <label>Método de Adaptação à Estratégia</label>
              <select id="cmgCalcMethod">
                <option value="proportional" ${seed.calcMethod === 'proportional' ? 'selected' : ''}>Proporcional (Stake × StakeInicial / StakeRef)</option>
                <option value="exact_steps" ${seed.calcMethod === 'exact_steps' ? 'selected' : ''}>Stakes Exatas (Sem Multiplicador de Escala)</option>
              </select>
            </div>
            <div class="field">
              <label>Ao Atingir o Nível Máximo (G${levelsCount})</label>
              <select id="cmgOnMaxLevel">
                <option value="cap" ${seed.onMaxLevel === 'cap' ? 'selected' : ''}>Manter último degrau definido</option>
                <option value="reset" ${seed.onMaxLevel === 'reset' ? 'selected' : ''}>Reiniciar para stake inicial</option>
                <option value="stop" ${seed.onMaxLevel === 'stop' ? 'selected' : ''}>Parar robô por segurança</option>
              </select>
            </div>
          </div>

          <div style="margin-top:12px">
            <label style="font-size:11.5px;font-weight:800;color:#8be3c9;display:block;margin-bottom:6px">
              Degraus de Recuperação Ativos (G1 até G<span id="cmgActiveCountLbl">${levelsCount}</span>) — Não afeta a stake inicial da estratégia
            </label>
            <div id="cmgStepsGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(108px,1fr));gap:8px">
              ${this._buildStepsGridHtml(levelsCount, seed.steps)}
            </div>
          </div>

          <div class="field" style="margin-top:10px">
            <label>Descrição Opcional</label>
            <input id="cmgDescription" value="${esc(seed.description)}" placeholder="Ex: Ideal para contratos Over 2 com recuperação progressiva controlada">
          </div>

          <div id="cmgFormFeedback" class="notice" style="display:none;margin-top:10px"></div>

          <div class="actions" style="margin-top:12px">
            <button type="button" id="cmgSaveBtn" class="btn primary" onclick="window.CustomMartingaleStudio.saveFromForm()">
              ${isEditing ? `💾 Guardar Nova Versão (v${Number(seed.version) + 1})` : '💾 GUARDAR MARTINGALE'}
            </button>
            <button type="button" class="btn" onclick="window.CustomMartingaleStudio.resetForm()">↺ Limpar Formulário</button>
          </div>
        </div>

        <!-- SECÇÃO 2: MEUS MARTINGALES PERSONALIZADOS -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b3b42">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h3 style="margin:0;font-size:15px">📚 2. Meus Martingales Personalizados <span class="tag">${this.items.length}</span></h3>
            <button type="button" class="btn small" onclick="window.CustomMartingaleStudio.hydrateFromServer()">↻ Atualizar Lista</button>
          </div>
          <div id="cmgLibraryContainer">
            ${this._buildLibraryHtml()}
          </div>
        </div>

        <!-- SECÇÃO 3: CONSULTAR E ADAPTAR À ESTRATÉGIA -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b4d3e;background:linear-gradient(180deg,rgba(7,24,27,0.95),rgba(7,15,18,0.98))">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <div>
              <h3 style="margin:0;color:#38bdf8;font-size:15px">🌐 3. Consultar e Adaptar à Estratégia (Deriv API Real)</h3>
              <small style="color:#8ba7a0">Adaptação proporcional: <code>Fator = Stake inicial da estratégia / Stake de referência</code> · <code>Stake adaptada = Stake original × Fator</code></small>
            </div>
          </div>

          <div class="row">
            <div class="field">
              <label>Selecionar Martingale Personalizado</label>
              <select id="cmgConsultMgSelect" onchange="window.CustomMartingaleStudio.onConsultSelectionChange()">
                ${this.items.length
                  ? this.items.map(m => `<option value="${esc(m.id)}" ${m.id === (selMg?.id || '') ? 'selected' : ''}>${esc(m.name)} (v${m.version} · G1–G${m.levelsCount} · Ref $${Number(m.referenceStake).toFixed(2)})</option>`).join('')
                  : '<option value="">Nenhum Martingale personalizado guardado ainda</option>'}
              </select>
            </div>
            <div class="field">
              <label>Selecionar Estratégia Existente</label>
              <select id="cmgConsultStratSelect" onchange="window.CustomMartingaleStudio.onConsultSelectionChange()">
                ${strategies.length
                  ? strategies.map(s => `<option value="${esc(s.id)}" ${s.id === (selStrat?.id || '') ? 'selected' : ''}>${esc(s.name)} (${esc(s.contract?.type || 'DIGITDIFF')} · ${esc(s.market || (s.markets && s.markets[0]) || 'R_100')})</option>`).join('')
                  : '<option value="">Nenhuma estratégia disponível</option>'}
              </select>
            </div>
            <div class="field" style="max-width:210px">
              <label>Stake Inicial da Estratégia ($)</label>
              <input id="cmgConsultBaseStake" type="number" min="0.35" step="0.01" value="${selStrat ? this.getStrategyInitialStake(selStrat, selStrat.id).toFixed(2) : '0.35'}" oninput="window.CustomMartingaleStudio.renderConsultationPreview()">
              <small>Lida da estratégia / Dashboard.</small>
            </div>
          </div>

          <div id="cmgAdaptationSummaryBox" style="margin-top:10px"></div>

          <div class="actions" style="margin-top:10px">
            <button type="button" id="cmgRunConsultBtn" class="btn primary" onclick="window.CustomMartingaleStudio.runFullDerivConsultation()">🌐 Consultar Deriv Real (G1–GN)</button>
            <button type="button" id="cmgAuthorizeBtn" class="btn" style="background:#0c3b2e;border-color:#00f5a0;color:#00f5a0;font-weight:800;display:none" onclick="window.CustomMartingaleStudio.authorizeCurrentConsultation()">✅ UTILIZAR (Autorizar para esta Estratégia)</button>
            <button type="button" id="cmgRejectBtn" class="btn danger" style="display:none" onclick="window.CustomMartingaleStudio.rejectCurrentConsultation()">❌ RECUSAR</button>
          </div>

          <div id="cmgConsultStatusBox" class="notice" style="display:none;margin-top:10px"></div>
          <div id="cmgConsultTableWrap" class="tablewrap" style="margin-top:10px"></div>

          <!-- Consulta Individual de Stake -->
          <div style="margin-top:14px;padding:12px;background:#061014;border:1px solid #163036;border-radius:10px">
            <div style="font-size:12px;font-weight:800;color:#7dd3fc;margin-bottom:8px">🔍 Consulta Individual de Stake na Deriv (Payout &amp; Lucro Real)</div>
            <div class="row">
              <div class="field">
                <label>Mercado</label>
                <select id="cmgIndMarket">
                  <option value="R_100">V100 (R_100)</option>
                  <option value="R_75">V75 (R_75)</option>
                  <option value="R_50">V50 (R_50)</option>
                  <option value="R_25">V25 (R_25)</option>
                  <option value="R_10">V10 (R_10)</option>
                  <option value="1HZ100V" selected>V100 1s (1HZ100V)</option>
                  <option value="1HZ75V">V75 1s (1HZ75V)</option>
                  <option value="1HZ50V">V50 1s (1HZ50V)</option>
                  <option value="1HZ25V">V25 1s (1HZ25V)</option>
                  <option value="1HZ10V">V10 1s (1HZ10V)</option>
                </select>
              </div>
              <div class="field">
                <label>Contrato Deriv</label>
                <select id="cmgIndContract" onchange="window.CustomMartingaleStudio.onIndContractChange()">
                  <option value="DIGITOVER">DIGITOVER (Acima)</option>
                  <option value="DIGITUNDER">DIGITUNDER (Abaixo)</option>
                  <option value="DIGITDIFF">DIGITDIFF (Diferente)</option>
                  <option value="DIGITMATCH">DIGITMATCH (Igual)</option>
                  <option value="DIGITEVEN">DIGITEVEN (Par)</option>
                  <option value="DIGITODD">DIGITODD (Ímpar)</option>
                  <option value="CALL">CALL (Sobe · mín 5 ticks)</option>
                  <option value="PUT">PUT (Desce · mín 5 ticks)</option>
                </select>
              </div>
              <div class="field" id="cmgIndBarrierWrap">
                <label>Barreira / Dígito</label>
                <input id="cmgIndBarrier" type="number" min="0" max="9" step="1" value="2">
              </div>
              <div class="field">
                <label>Duração (ticks)</label>
                <input id="cmgIndDuration" type="number" min="1" max="10" step="1" value="1">
              </div>
              <div class="field">
                <label>Stake ($ USD)</label>
                <input id="cmgIndStake" type="number" min="0.35" step="0.01" value="1.00">
              </div>
            </div>
            <div class="actions" style="margin-top:8px">
              <button type="button" id="cmgIndConsultBtn" class="btn small primary" onclick="window.CustomMartingaleStudio.runIndividualStakeConsult()">🌐 Consultar Stake na Deriv</button>
            </div>
            <div id="cmgIndResultBox" class="notice" style="display:none;margin-top:8px"></div>
          </div>
        </div>

        <!-- SECÇÃO 4: ASSOCIAÇÕES E AUTORIZAÇÕES -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b3b42">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h3 style="margin:0;font-size:15px">🔐 4. Associações e Autorizações <span class="tag">${this.authorizations.length}</span></h3>
          </div>
          <div id="cmgAuthorizationsContainer">
            ${this._buildAuthorizationsHtml()}
          </div>
        </div>

        <!-- SECÇÃO 5: HISTÓRICO DE CONSULTAS -->
        <div class="card" style="border:1px solid #1b3b42">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h3 style="margin:0;font-size:15px">📜 5. Histórico de Consultas Deriv <span class="tag">${this.consultations.length}</span></h3>
            <button type="button" class="btn small" onclick="window.CustomMartingaleStudio.hydrateFromServer()">↻ Atualizar Histórico</button>
          </div>
          <div id="cmgConsultHistoryContainer" class="tablewrap" style="max-height:360px">
            ${this._buildConsultHistoryHtml()}
          </div>
        </div>
      `;
    },

    _buildStepsGridHtml(levelsCount, stepsArr = []) {
      let html = '';
      for (let i = 1; i <= levelsCount; i++) {
        const defaultVal = i === 1 ? 0.70 : Math.round((Number(stepsArr[i - 2] || 0.70) * 2.05) * 100) / 100;
        const val = Number(stepsArr[i - 1] ?? defaultVal);
        html += `
          <div style="background:#08161a;border:1px solid #17493d;border-radius:8px;padding:8px">
            <div style="font-size:10.5px;font-weight:900;color:#00f5a0;margin-bottom:4px">G${i} ($ USD)</div>
            <input id="cmgStepG${i}" type="number" min="0.35" step="0.01" value="${(Number.isFinite(val) && val > 0 ? val : 0.35).toFixed(2)}" style="width:100%;padding:5px;font-size:12px">
          </div>
        `;
      }
      return html;
    },

    _bindFormDynamicEvents() {
      const sel = document.getElementById('cmgLevelsCount');
      if (sel) {
        sel.onchange = () => {
          const nextCount = Math.min(15, Math.max(1, parseInt(sel.value, 10) || 5));
          const currentSteps = [];
          for (let i = 1; i <= 15; i++) {
            const el = document.getElementById(`cmgStepG${i}`);
            if (el) {
              const v = parseFloat(el.value);
              if (Number.isFinite(v) && v > 0) currentSteps[i - 1] = v;
            }
          }
          const seed = this._getEditingSeed();
          const merged = Array.from({ length: nextCount }, (_, idx) => {
            if (Number.isFinite(currentSteps[idx])) return currentSteps[idx];
            if (Array.isArray(seed.steps) && Number.isFinite(seed.steps[idx])) return seed.steps[idx];
            const prev = idx > 0 ? Number(currentSteps[idx - 1] || 0.70) : 0.35;
            return Math.round(prev * 2 * 100) / 100;
          });
          const grid = document.getElementById('cmgStepsGrid');
          const lbl = document.getElementById('cmgActiveCountLbl');
          if (lbl) lbl.textContent = String(nextCount);
          if (grid) grid.innerHTML = this._buildStepsGridHtml(nextCount, merged);
        };
      }
      this.onIndContractChange();
    },

    onIndContractChange() {
      const ct = String(document.getElementById('cmgIndContract')?.value || 'DIGITOVER').toUpperCase();
      const barWrap = document.getElementById('cmgIndBarrierWrap');
      const durEl = document.getElementById('cmgIndDuration');
      const noBar = ['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'].includes(ct);
      if (barWrap) barWrap.style.display = noBar ? 'none' : '';
      if (durEl && ['CALL', 'PUT'].includes(ct) && Number(durEl.value) < 5) {
        durEl.value = '5';
      }
    },

    _setFormFeedback(msg, cls = 'warn') {
      const box = document.getElementById('cmgFormFeedback');
      if (!box) return;
      if (!msg) {
        box.style.display = 'none';
        box.textContent = '';
        return;
      }
      box.style.display = 'block';
      box.className = `notice ${cls}`;
      box.textContent = msg;
    },

    async saveFromForm() {
      const name = String(document.getElementById('cmgName')?.value || '').trim();
      const contractFamily = String(document.getElementById('cmgContractFamily')?.value || 'DIGITS');
      const referenceStakeRaw = String(document.getElementById('cmgRefStake')?.value || '').trim();
      const referenceStake = Number(referenceStakeRaw);
      const levelsCount = parseInt(document.getElementById('cmgLevelsCount')?.value || '5', 10);
      const calcMethod = String(document.getElementById('cmgCalcMethod')?.value || 'proportional');
      const onMaxLevel = String(document.getElementById('cmgOnMaxLevel')?.value || 'cap');
      const description = String(document.getElementById('cmgDescription')?.value || '').trim();

      if (name.length < 2) {
        this._setFormFeedback('Informe um nome válido (mínimo 2 caracteres).', 'warn');
        return;
      }
      if (!Number.isFinite(referenceStake) || referenceStake < 0.35) {
        this._setFormFeedback('Stake de referência inválida (mínimo Deriv: $0.35).', 'warn');
        return;
      }
      if (Math.abs(referenceStake - Math.round(referenceStake * 100) / 100) > 1e-6) {
        this._setFormFeedback('Stake de referência deve ter no máximo 2 casas decimais.', 'warn');
        return;
      }

      const steps = [];
      for (let i = 1; i <= levelsCount; i++) {
        const rawVal = String(document.getElementById(`cmgStepG${i}`)?.value || '').trim();
        const num = Number(rawVal);
        if (!Number.isFinite(num) || num < 0.35) {
          this._setFormFeedback(`Degrau G${i} inválido ($${rawVal || '0'}). O mínimo exigido pela Deriv é $0.35.`, 'warn');
          return;
        }
        if (Math.abs(num - Math.round(num * 100) / 100) > 1e-6) {
          this._setFormFeedback(`Degrau G${i} ($${rawVal}) excede 2 casas decimais exigidas pela Deriv.`, 'warn');
          return;
        }
        steps.push(Math.round(num * 100) / 100);
      }

      const btn = document.getElementById('cmgSaveBtn');
      if (btn) btn.disabled = true;

      try {
        const payload = {
          name,
          contractFamily,
          referenceStake: Math.round(referenceStake * 100) / 100,
          levelsCount,
          steps,
          calcMethod,
          onMaxLevel,
          description
        };

        let savedItem = null;
        let invalidatedCount = 0;
        if (this.editingId) {
          const res = await apiJson(`/api/custom-martingales/${encodeURIComponent(this.editingId)}`, {
            method: 'PUT',
            body: JSON.stringify(payload)
          });
          savedItem = res.item;
          invalidatedCount = Number(res.invalidatedAuthorizations || 0);
        } else {
          const res = await apiJson('/api/custom-martingales', {
            method: 'POST',
            body: JSON.stringify(payload)
          });
          savedItem = res.item;
        }

        this.editingId = null;
        if (savedItem?.id) this.selectedMgIdForConsult = savedItem.id;
        await this.hydrateFromServer();

        const msg = invalidatedCount > 0
          ? `✅ Nova versão v${savedItem.version} guardada! ${invalidatedCount} autorização(ões) anterior(es) invalidada(s) — execute nova consulta antes de operar.`
          : `✅ Martingale "${savedItem.name}" (v${savedItem.version}) guardado com sucesso!`;
        this._setFormFeedback(msg, 'ok');
        if (typeof window.toast === 'function') window.toast(msg);
      } catch (err) {
        this._setFormFeedback(`❌ ${err.message || 'Erro ao guardar Martingale.'}`, 'warn');
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    resetForm() {
      this.editingId = null;
      this.renderAll();
    },

    cancelEdit() {
      this.editingId = null;
      this.renderAll();
    },

    startEdit(id) {
      const target = this.items.find(m => m.id === id);
      if (!target) return;
      this.editingId = target.id;
      this.renderAll();
      const pane = document.getElementById('customMgPane');
      if (pane) pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },

    async duplicateItem(id) {
      try {
        const res = await apiJson(`/api/custom-martingales/${encodeURIComponent(id)}/duplicate`, {
          method: 'POST',
          body: JSON.stringify({})
        });
        if (res.item?.id) this.selectedMgIdForConsult = res.item.id;
        await this.hydrateFromServer();
        if (typeof window.toast === 'function') window.toast(`📑 Martingale duplicado: ${res.item.name}`);
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`❌ ${err.message}`);
      }
    },

    requestDelete(id) {
      this.deleteConfirmId = id;
      const box = document.getElementById('cmgLibraryContainer');
      if (box) box.innerHTML = this._buildLibraryHtml();
    },

    cancelDelete() {
      this.deleteConfirmId = null;
      const box = document.getElementById('cmgLibraryContainer');
      if (box) box.innerHTML = this._buildLibraryHtml();
    },

    async confirmDelete(id) {
      try {
        await apiJson(`/api/custom-martingales/${encodeURIComponent(id)}`, { method: 'DELETE' });
        this.deleteConfirmId = null;
        if (this.editingId === id) this.editingId = null;
        if (this.selectedMgIdForConsult === id) this.selectedMgIdForConsult = '';
        await this.hydrateFromServer();
        if (typeof window.toast === 'function') window.toast('🗑 Martingale Personalizado eliminado.');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`❌ ${err.message}`);
      }
    },

    selectForConsult(id) {
      this.selectedMgIdForConsult = id;
      this.lastConsultationReport = null;
      const sel = document.getElementById('cmgConsultMgSelect');
      if (sel) sel.value = id;
      this.renderConsultationPreview();
      const box = document.getElementById('cmgAdaptationSummaryBox');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },

    _buildLibraryHtml() {
      if (!this.items.length) {
        return '<div class="notice">Nenhum Martingale Personalizado criado ainda. Utilize a Secção 1 acima para criar o primeiro.</div>';
      }
      return `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:10px">
          ${this.items.map(m => {
            const authCount = this.authorizations.filter(a => a.martingaleId === m.id && a.martingaleVersion === m.version && a.status === 'authorized').length;
            const stepsPreview = (m.steps || []).slice(0, m.levelsCount).map((s, idx) => `G${idx + 1}:$${Number(s).toFixed(2)}`).join(' · ');
            const isDeleting = this.deleteConfirmId === m.id;
            return `
              <div style="background:#081418;border:1px solid ${this.selectedMgIdForConsult === m.id ? '#00f5a0' : '#163036'};border-radius:10px;padding:12px">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                  <div>
                    <b style="color:#f1f5f9;font-size:13.5px">${esc(m.name)}</b>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px">
                      <span class="tag" style="background:#0e2e26;color:#00f5a0;font-size:10px">v${m.version}</span>
                      <span class="tag" style="font-size:10px">G1–G${m.levelsCount}</span>
                      <span class="tag" style="font-size:10px">Ref: $${Number(m.referenceStake).toFixed(2)}</span>
                      <span class="tag" style="font-size:10px">${esc(m.contractFamily)}</span>
                      ${authCount > 0 ? `<span class="tag ok" style="font-size:10px">🔐 ${authCount} ativa(s)</span>` : ''}
                    </div>
                  </div>
                </div>
                ${m.description ? `<div style="font-size:11px;color:#94a3b8;margin-top:6px">${esc(m.description)}</div>` : ''}
                <div style="font-size:11px;font-family:monospace;color:#8be3c9;margin-top:8px;padding:6px;background:#050d10;border-radius:6px;word-break:break-word">
                  ${esc(stepsPreview)}
                </div>
                <div style="font-size:10px;color:#64748b;margin-top:6px">Atualizado: ${fmtDate(m.updatedAt)}</div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                  <button type="button" class="btn small primary" onclick="window.CustomMartingaleStudio.selectForConsult('${esc(m.id)}')">📊 Consultar</button>
                  <button type="button" class="btn small" onclick="window.CustomMartingaleStudio.startEdit('${esc(m.id)}')">✏ Editar</button>
                  <button type="button" class="btn small" onclick="window.CustomMartingaleStudio.duplicateItem('${esc(m.id)}')">📑 Duplicar</button>
                  ${isDeleting
                    ? `<button type="button" class="btn small danger" onclick="window.CustomMartingaleStudio.confirmDelete('${esc(m.id)}')">✓ Confirmar</button>
                       <button type="button" class="btn small" onclick="window.CustomMartingaleStudio.cancelDelete()">Cancelar</button>`
                    : `<button type="button" class="btn small danger" onclick="window.CustomMartingaleStudio.requestDelete('${esc(m.id)}')">🗑</button>`}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    },

    onConsultSelectionChange() {
      const mgSel = document.getElementById('cmgConsultMgSelect');
      const stSel = document.getElementById('cmgConsultStratSelect');
      if (mgSel) this.selectedMgIdForConsult = mgSel.value;
      if (stSel) {
        this.selectedStratIdForConsult = stSel.value;
        const strat = this.getStrategyById(this.selectedStratIdForConsult);
        const bsEl = document.getElementById('cmgConsultBaseStake');
        if (bsEl && strat) {
          bsEl.value = this.getStrategyInitialStake(strat, strat.id).toFixed(2);
        }
      }
      this.lastConsultationReport = null;
      const authBtn = document.getElementById('cmgAuthorizeBtn');
      const rejBtn = document.getElementById('cmgRejectBtn');
      if (authBtn) authBtn.style.display = 'none';
      if (rejBtn) rejBtn.style.display = 'none';
      this.renderConsultationPreview();
    },

    renderConsultationPreview() {
      const summaryBox = document.getElementById('cmgAdaptationSummaryBox');
      const tableWrap = document.getElementById('cmgConsultTableWrap');
      if (!summaryBox || !tableWrap) return;

      const mg = this.items.find(m => m.id === this.selectedMgIdForConsult);
      const strat = this.getStrategyById(this.selectedStratIdForConsult);
      if (!mg || !strat) {
        summaryBox.innerHTML = '<div class="notice">Selecione um Martingale Personalizado e uma Estratégia para calcular a adaptação proporcional e consultar a Deriv API.</div>';
        tableWrap.innerHTML = '';
        return;
      }

      const validator = V();
      const spec = this.getStrategyContractSpec(strat);
      const baseStakeEl = document.getElementById('cmgConsultBaseStake');
      const stratBaseStake = Number(baseStakeEl?.value || this.getStrategyInitialStake(strat, strat.id));
      const adaptation = validator
        ? validator.computeProportionalAdaptation(mg, stratBaseStake)
        : { ok: false, error: 'Validador Deriv indisponível.' };

      const sig = this.getContractSignature(strat, stratBaseStake);
      const existingAuth = this.authorizations.find(
        a => a.status === 'authorized' && a.martingaleId === mg.id && a.martingaleVersion === mg.version && a.strategyId === strat.id && a.contractSignature === sig
      );

      const barrierDisplay = (spec.barrier !== null && spec.barrier !== undefined) ? spec.barrier : '— (Sem barreira)';
      summaryBox.innerHTML = `
        <div style="background:#051014;border:1px solid ${adaptation.ok ? '#194a3e' : '#7f1d1d'};border-radius:10px;padding:12px">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:8px;font-size:12px">
            <div><span class="label">Stake de Ref. (Martingale)</span><br><b style="color:#e2e8f0">$${Number(mg.referenceStake).toFixed(2)}</b></div>
            <div><span class="label">Stake Inicial (Estratégia)</span><br><b style="color:#00f5a0">$${Number(stratBaseStake).toFixed(2)}</b></div>
            <div><span class="label">Fator de Adaptação</span><br><b style="color:#38bdf8">${Number(adaptation.factor || 1).toFixed(4)}x</b> <small style="color:#8ba7a0">(${mg.calcMethod === 'exact_steps' ? 'Fixo exato' : 'Proporcional'})</small></div>
            <div><span class="label">Contrato Real</span><br><b style="color:#ffd166">${esc(spec.contract_type)} · ${esc(spec.market)}</b></div>
            <div><span class="label">Barreira / Duração</span><br><b style="color:#e2e8f0">${esc(String(barrierDisplay))} · ${spec.duration}${esc(spec.duration_unit)}</b></div>
            <div><span class="label">Estado Autorização</span><br>${existingAuth ? '<b style="color:#00f5a0">🟢 AUTORIZADA (v' + existingAuth.martingaleVersion + ')</b>' : '<b style="color:#ffd166">⏳ Pendente Consulta / Autorização</b>'}</div>
          </div>
          ${!adaptation.ok ? `<div class="notice warn" style="margin-top:8px">⚠️ <b>Adaptação bloqueada:</b> ${esc(adaptation.error)} (Nenhum arredondamento silencioso aplicado.)</div>` : ''}
        </div>
      `;

      // Se já temos resultado real da consulta para esta combinação, manter tabela real; caso contrário mostrar prévia de adaptação (sem inventar payout!)
      if (this.lastConsultationReport &&
          this.lastConsultationReport.martingaleId === mg.id &&
          this.lastConsultationReport.martingaleVersion === mg.version &&
          this.lastConsultationReport.strategyId === strat.id &&
          this.lastConsultationReport.contractSignature === sig) {
        tableWrap.innerHTML = this._buildConsultResultTableHtml(this.lastConsultationReport);
      } else {
        tableWrap.innerHTML = this._buildAdaptationPreviewTableHtml(adaptation, spec, stratBaseStake);
      }
    },

    _buildAdaptationPreviewTableHtml(adaptation, spec, stratBaseStake) {
      if (!adaptation || !Array.isArray(adaptation.levels) || !adaptation.levels.length) return '';
      const barrierText = spec.barrier !== null && spec.barrier !== undefined ? spec.barrier : '—';
      let runningLossBefore = Number(stratBaseStake || 0);
      return `
        <table>
          <thead>
            <tr>
              <th>Nível</th>
              <th>Stake original</th>
              <th>Stake adaptada</th>
              <th>Contrato real</th>
              <th>Barreira real</th>
              <th>Payout</th>
              <th>Lucro líquido</th>
              <th>Perda acumulada (antes)</th>
              <th>Exposição total</th>
              <th>Resultado possível</th>
            </tr>
          </thead>
          <tbody>
            ${adaptation.levels.map(lvl => {
              const exposure = runningLossBefore + (lvl.valid ? lvl.adaptedStake : Number(lvl.rawAdaptedStake || 0));
              const rowHtml = `
                <tr style="${lvl.valid ? '' : 'background:rgba(255,77,109,0.08)'}">
                  <td><b>${esc(lvl.label)}</b></td>
                  <td style="font-family:monospace">$${lvl.originalStake.toFixed(2)}</td>
                  <td style="font-family:monospace">${lvl.valid ? `<b>$${lvl.adaptedStake.toFixed(2)}</b>${lvl.precisionAdjusted ? ` <small style="color:#ffd166" title="Valor proporcional exato">$${lvl.rawAdaptedStake.toFixed(4)}→2d</small>` : ''}` : `<span style="color:#ff6b86">${esc(lvl.error)}</span>`}</td>
                  <td>${esc(spec.contract_type)} (${esc(spec.market)})</td>
                  <td>${esc(String(barrierText))}</td>
                  <td style="color:#64748b">Aguarda consulta Deriv</td>
                  <td style="color:#64748b">—</td>
                  <td style="font-family:monospace;color:#ff9aaa">$${runningLossBefore.toFixed(2)}</td>
                  <td style="font-family:monospace;color:#ffd166">$${exposure.toFixed(2)}</td>
                  <td style="color:#64748b">—</td>
                </tr>
              `;
              runningLossBefore = exposure;
              return rowHtml;
            }).join('')}
          </tbody>
        </table>
      `;
    },

    async runFullDerivConsultation() {
      if (this.isConsulting) return;
      const mg = this.items.find(m => m.id === this.selectedMgIdForConsult);
      const strat = this.getStrategyById(this.selectedStratIdForConsult);
      const statusBox = document.getElementById('cmgConsultStatusBox');
      const tableWrap = document.getElementById('cmgConsultTableWrap');
      const authBtn = document.getElementById('cmgAuthorizeBtn');
      const rejBtn = document.getElementById('cmgRejectBtn');

      if (!mg || !strat) {
        if (statusBox) {
          statusBox.style.display = 'block';
          statusBox.className = 'notice warn';
          statusBox.textContent = 'Selecione um Martingale Personalizado e uma Estratégia antes de consultar.';
        }
        return;
      }

      const validator = V();
      const spec = this.getStrategyContractSpec(strat);
      const specCheck = validator.validateContractSpec(spec);
      if (!specCheck.ok) {
        if (statusBox) {
          statusBox.style.display = 'block';
          statusBox.className = 'notice warn';
          statusBox.textContent = `⚠️ ${specCheck.error}`;
        }
        return;
      }

      const stratBaseStake = Number(document.getElementById('cmgConsultBaseStake')?.value || this.getStrategyInitialStake(strat, strat.id));
      const adaptation = validator.computeProportionalAdaptation(mg, stratBaseStake);
      if (!adaptation.ok) {
        if (statusBox) {
          statusBox.style.display = 'block';
          statusBox.className = 'notice warn';
          statusBox.textContent = `❌ Adaptação inválida (${adaptation.error}). Ajuste a stake de referência ou a stake inicial sem arredondamentos silenciosos.`;
        }
        if (authBtn) authBtn.style.display = 'none';
        return;
      }

      this.isConsulting = true;
      const runBtn = document.getElementById('cmgRunConsultBtn');
      if (runBtn) runBtn.disabled = true;
      if (authBtn) authBtn.style.display = 'none';
      if (rejBtn) rejBtn.style.display = 'none';

      if (statusBox) {
        statusBox.style.display = 'block';
        statusBox.className = 'notice';
        statusBox.textContent = `⏳ A consultar propostas reais isoladas na Deriv API para ${mg.levelsCount} degraus (G1–G${mg.levelsCount}) em ${spec.contract_type} (${spec.market})...`;
      }

      const sessionId = `cmgs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const rows = [];
      let accLossBefore = Math.round(stratBaseStake * 100) / 100;
      let allOk = true;
      let hasCompatibilityErr = false;

      try {
        for (const lvl of adaptation.levels) {
          const exposure = Math.round((accLossBefore + lvl.adaptedStake) * 100) / 100;
          let propRes;
          try {
            propRes = await window.fetchOnlinePayout({
              market: spec.market,
              currency: spec.currency,
              contract: {
                type: spec.contract_type,
                duration: spec.duration,
                duration_unit: spec.duration_unit,
                barrier: spec.barrier
              }
            }, lvl.adaptedStake, null, true);
          } catch (err) {
            propRes = { success: false, status: 'unavailable', error: err.message || 'Falha WebSocket Deriv' };
          }

          if (propRes && propRes.success && propRes.id) {
            const netProfit = Math.round((Number(propRes.payout) - lvl.adaptedStake) * 100) / 100;
            const possibleResult = Math.round((netProfit - accLossBefore) * 100) / 100;
            rows.push({
              levelIndex: lvl.levelIndex,
              label: lvl.label,
              originalStake: lvl.originalStake,
              rawAdaptedStake: lvl.rawAdaptedStake,
              adaptedStake: lvl.adaptedStake,
              precisionAdjusted: lvl.precisionAdjusted,
              contractType: spec.contract_type,
              market: spec.market,
              barrier: spec.barrier,
              duration: spec.duration,
              durationUnit: spec.duration_unit,
              currency: spec.currency,
              payout: Number(propRes.payout),
              pct: Number(propRes.pct),
              netProfit,
              accumulatedLoss: accLossBefore,
              exposure,
              possibleResult,
              proposalId: propRes.id,
              dateExpiry: propRes.date_expiry || null,
              longcode: propRes.longcode || '',
              status: 'ok',
              errorMessage: null
            });
          } else {
            allOk = false;
            const st = propRes?.status === 'incompatible' || String(propRes?.error || '').includes('COMPATIBILIDADE')
              ? 'incompatible'
              : 'unavailable';
            if (st === 'incompatible') hasCompatibilityErr = true;
            rows.push({
              levelIndex: lvl.levelIndex,
              label: lvl.label,
              originalStake: lvl.originalStake,
              rawAdaptedStake: lvl.rawAdaptedStake,
              adaptedStake: lvl.adaptedStake,
              precisionAdjusted: lvl.precisionAdjusted,
              contractType: spec.contract_type,
              market: spec.market,
              barrier: spec.barrier,
              duration: spec.duration,
              durationUnit: spec.duration_unit,
              currency: spec.currency,
              payout: null,
              pct: null,
              netProfit: null,
              accumulatedLoss: accLossBefore,
              exposure,
              possibleResult: null,
              proposalId: null,
              dateExpiry: null,
              longcode: '',
              status: st,
              errorMessage: propRes?.error || 'CONSULTA INDISPONÍVEL'
            });
          }
          accLossBefore = exposure;
        }

        const report = {
          sessionId,
          martingaleId: mg.id,
          martingaleName: mg.name,
          martingaleVersion: mg.version,
          strategyId: strat.id,
          strategyName: strat.name,
          strategyVersion: Number(strat.version || 1),
          contractSignature: this.getContractSignature(strat, stratBaseStake),
          spec,
          referenceStake: adaptation.referenceStake,
          strategyBaseStake: adaptation.strategyBaseStake,
          scaleFactor: adaptation.factor,
          adaptedSteps: adaptation.adaptedSteps,
          totalMaxExposure: accLossBefore,
          rows,
          allOk,
          createdAt: new Date().toISOString()
        };

        this.lastConsultationReport = report;
        if (tableWrap) tableWrap.innerHTML = this._buildConsultResultTableHtml(report);

        // Persistir auditoria das consultas no servidor
        await apiJson('/api/custom-martingales/consultations', {
          method: 'POST',
          body: JSON.stringify({
            sessionId,
            entries: rows.map(r => ({
              martingaleId: mg.id,
              martingaleName: mg.name,
              martingaleVersion: mg.version,
              strategyId: strat.id,
              strategyName: strat.name,
              strategyVersion: Number(strat.version || 1),
              levelIndex: r.levelIndex,
              contract: spec,
              originalStake: r.originalStake,
              adaptedStake: r.adaptedStake,
              payout: r.payout,
              netProfit: r.netProfit,
              accumulatedLoss: r.accumulatedLoss,
              exposure: r.exposure,
              possibleResult: r.possibleResult,
              proposalId: r.proposalId,
              dateExpiry: r.dateExpiry,
              rawSummary: { pct: r.pct, longcode: r.longcode },
              status: r.status,
              errorMessage: r.errorMessage
            }))
          })
        }).catch(() => {});

        await this.hydrateFromServer();
        this.lastConsultationReport = report;
        const tw = document.getElementById('cmgConsultTableWrap');
        if (tw) tw.innerHTML = this._buildConsultResultTableHtml(report);

        const stBox = document.getElementById('cmgConsultStatusBox');
        const aBtn = document.getElementById('cmgAuthorizeBtn');
        const rBtn = document.getElementById('cmgRejectBtn');

        if (allOk) {
          if (stBox) {
            stBox.style.display = 'block';
            stBox.className = 'notice ok';
            stBox.textContent = `🟢 Consulta real Deriv concluída (Sessão ${sessionId}) para todos os ${rows.length} degraus! Exposição máxima acumulada: $${accLossBefore.toFixed(2)}. Clique em UTILIZAR para autorizar este Martingale nesta estratégia (sem iniciar operações).`;
          }
          if (aBtn) aBtn.style.display = '';
          if (rBtn) rBtn.style.display = '';
        } else {
          if (stBox) {
            stBox.style.display = 'block';
            stBox.className = 'notice warn';
            stBox.textContent = hasCompatibilityErr
              ? '❌ ERRO DE COMPATIBILIDADE DA PROPOSTA em um ou mais degraus. Autorização bloqueada até nova consulta válida.'
              : '⚠️ CONSULTA INDISPONÍVEL em um ou mais degraus (verifique ligação Deriv WebSocket). Autorização bloqueada.';
          }
          if (aBtn) aBtn.style.display = 'none';
          if (rBtn) rBtn.style.display = '';
        }
      } finally {
        this.isConsulting = false;
        const rb = document.getElementById('cmgRunConsultBtn');
        if (rb) rb.disabled = false;
      }
    },

    _buildConsultResultTableHtml(report) {
      if (!report || !Array.isArray(report.rows)) return '';
      const lastRow = report.rows[report.rows.length - 1];
      const allPos = report.rows.every(r => r.status === 'ok' && r.possibleResult >= 0);
      return `
        <div class="notice ${report.allOk ? 'ok' : 'warn'}" style="margin-bottom:8px;font-size:12px">
          <b>Resumo Global (Sessão ${esc(report.sessionId)}):</b>
          ${report.rows.length} degraus (G1–G${report.rows.length}) ·
          Stake inicial: <b>$${report.strategyBaseStake.toFixed(2)}</b> ·
          Exposição Máxima Acumulada (Base + G1..G${report.rows.length}): <b style="color:#ffd166">$${Number(lastRow?.exposure || report.totalMaxExposure).toFixed(2)}</b> ·
          Cobertura de recuperação: <b style="color:${allPos ? '#00f5a0' : '#ffd166'}">${allPos ? 'Recupera 100% + lucro em todos os níveis' : 'Recuperação parcial em alguns níveis'}</b>
        </div>
        <table>
          <thead>
            <tr>
              <th>Nível</th>
              <th>Stake original</th>
              <th>Stake adaptada</th>
              <th>Contrato real</th>
              <th>Barreira real</th>
              <th>Payout (Total)</th>
              <th>Lucro líquido</th>
              <th>Perda acumulada (antes)</th>
              <th>Exposição</th>
              <th>Resultado possível</th>
              <th>Estado Deriv</th>
            </tr>
          </thead>
          <tbody>
            ${report.rows.map(r => {
              const barDisp = (r.barrier !== null && r.barrier !== undefined) ? r.barrier : '—';
              const resColor = r.possibleResult === null ? '#64748b' : (r.possibleResult >= 0 ? '#00f5a0' : '#ffd166');
              return `
                <tr>
                  <td><b style="color:#00f5a0">${esc(r.label)}</b></td>
                  <td style="font-family:monospace">$${Number(r.originalStake).toFixed(2)}</td>
                  <td style="font-family:monospace"><b>$${Number(r.adaptedStake).toFixed(2)}</b>${r.precisionAdjusted ? ` <small style="color:#ffd166">(${r.rawAdaptedStake.toFixed(4)}→2d)</small>` : ''}</td>
                  <td>${esc(r.contractType)} (${esc(r.market)})</td>
                  <td>${esc(String(barDisp))}</td>
                  <td style="font-family:monospace">${r.payout !== null ? `$${r.payout.toFixed(2)} (${r.pct.toFixed(2)}%)` : '—'}</td>
                  <td style="font-family:monospace;color:#00f5a0">${r.netProfit !== null ? `+$${r.netProfit.toFixed(2)}` : '—'}</td>
                  <td style="font-family:monospace;color:#ff9aaa">$${Number(r.accumulatedLoss).toFixed(2)}</td>
                  <td style="font-family:monospace;color:#ffd166">$${Number(r.exposure).toFixed(2)}</td>
                  <td style="font-family:monospace;font-weight:800;color:${resColor}">${r.possibleResult !== null ? `${r.possibleResult >= 0 ? '+' : '-'}$${Math.abs(r.possibleResult).toFixed(2)}` : '—'}</td>
                  <td>${r.status === 'ok' ? `<span class="tag ok" title="${esc(r.longcode)}">🟢 ${esc(String(r.proposalId).slice(0, 10))}</span>` : `<span class="tag err">${esc(r.errorMessage || r.status)}</span>`}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    },

    async authorizeCurrentConsultation() {
      const r = this.lastConsultationReport;
      if (!r || !r.allOk) {
        if (typeof window.toast === 'function') window.toast('⚠️ Realize primeiro uma consulta real 100% válida antes de autorizar.');
        return;
      }
      try {
        const res = await apiJson('/api/custom-martingales/authorizations', {
          method: 'POST',
          body: JSON.stringify({
            martingaleId: r.martingaleId,
            martingaleVersion: r.martingaleVersion,
            strategyId: r.strategyId,
            strategyName: r.strategyName,
            strategyVersion: r.strategyVersion,
            contractSignature: r.contractSignature,
            contract: r.spec,
            strategyBaseStake: r.strategyBaseStake,
            referenceStake: r.referenceStake,
            scaleFactor: r.scaleFactor,
            adaptedSteps: r.adaptedSteps,
            consultedLevels: r.rows.length,
            consultationSessionId: r.sessionId,
            status: 'authorized'
          })
        });

        await this.hydrateFromServer();

        // Selecionar na Dashboard sem iniciar operações automaticamente!
        if (window.state) {
          window.state.runtimeRisk = window.state.runtimeRisk || {};
          window.state.runtimeRisk.stake = r.strategyBaseStake;
          window.state.runtimeRisk.mg = {
            type: 'custom_steps',
            sourceMode: 'custom_authorized',
            customMartingaleId: r.martingaleId,
            martingaleVersion: r.martingaleVersion,
            authorizationId: res.item.id,
            adaptedSteps: r.adaptedSteps
          };
          if (typeof window.fillConfig === 'function') window.fillConfig();
          if (typeof window.saveState === 'function') window.saveState();
        }

        if (typeof window.toast === 'function') {
          window.toast(`✅ Martingale "${r.martingaleName}" v${r.martingaleVersion} autorizado para "${r.strategyName}". START continua sob seu controlo.`);
        }
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`❌ ${err.message}`);
      }
    },

    async rejectCurrentConsultation() {
      const r = this.lastConsultationReport;
      if (!r) return;
      try {
        await apiJson('/api/custom-martingales/authorizations', {
          method: 'POST',
          body: JSON.stringify({
            martingaleId: r.martingaleId,
            martingaleVersion: r.martingaleVersion,
            strategyId: r.strategyId,
            strategyName: r.strategyName,
            strategyVersion: r.strategyVersion,
            contractSignature: r.contractSignature,
            contract: r.spec,
            strategyBaseStake: r.strategyBaseStake,
            referenceStake: r.referenceStake,
            scaleFactor: r.scaleFactor,
            adaptedSteps: [],
            consultedLevels: r.rows?.length || 0,
            consultationSessionId: r.sessionId,
            status: 'rejected',
            reason: 'Recusado pelo utilizador na etapa de consulta.'
          })
        });

        // Garantir que runtimeRisk não mantenha este vínculo ativo
        if (window.state?.runtimeRisk?.mg?.customMartingaleId === r.martingaleId) {
          window.state.runtimeRisk.mg = { type: 'none', sourceMode: 'none' };
          if (typeof window.fillConfig === 'function') window.fillConfig();
          if (typeof window.saveState === 'function') window.saveState();
        }

        await this.hydrateFromServer();
        if (typeof window.toast === 'function') window.toast('❌ Associação recusada e bloqueada.');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`❌ ${err.message}`);
      }
    },

    async revokeAuthorization(authId) {
      try {
        await apiJson('/api/custom-martingales/authorizations/invalidate', {
          method: 'POST',
          body: JSON.stringify({ id: authId, reason: 'Revogada manualmente pelo utilizador.' })
        });
        if (window.state?.runtimeRisk?.mg?.authorizationId === authId) {
          window.state.runtimeRisk.mg = { type: 'none', sourceMode: 'none' };
          if (typeof window.fillConfig === 'function') window.fillConfig();
          if (typeof window.saveState === 'function') window.saveState();
        }
        await this.hydrateFromServer();
        if (typeof window.toast === 'function') window.toast('⛔ Autorização revogada.');
      } catch (err) {
        if (typeof window.toast === 'function') window.toast(`❌ ${err.message}`);
      }
    },

    async runIndividualStakeConsult() {
      if (this.isIndividualConsulting) return;
      const market = String(document.getElementById('cmgIndMarket')?.value || '1HZ100V');
      const contractType = String(document.getElementById('cmgIndContract')?.value || 'DIGITOVER').toUpperCase();
      const barrierRaw = document.getElementById('cmgIndBarrier')?.value;
      const duration = Math.max(1, Math.round(Number(document.getElementById('cmgIndDuration')?.value || 1)));
      const stake = Number(document.getElementById('cmgIndStake')?.value || 1);
      const resBox = document.getElementById('cmgIndResultBox');
      if (!resBox) return;

      const validator = V();
      const spec = validator.extractContractSpec({
        market,
        currency: window.state?.auth?.activeAccount?.currency || 'USD',
        contract: {
          type: contractType,
          duration,
          duration_unit: 't',
          barrier: ['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'].includes(contractType) ? null : barrierRaw
        }
      });

      const specCheck = validator.validateContractSpec(spec);
      if (!specCheck.ok) {
        resBox.style.display = 'block';
        resBox.className = 'notice warn';
        resBox.textContent = `⚠️ ${specCheck.error}`;
        return;
      }

      const stakeCheck = validator.validateAdaptedStake(stake);
      if (!stakeCheck.valid || stakeCheck.precisionAdjusted) {
        resBox.style.display = 'block';
        resBox.className = 'notice warn';
        resBox.textContent = stakeCheck.error || 'Stake individual deve ter no máximo 2 casas decimais e mínimo $0.35.';
        return;
      }

      this.isIndividualConsulting = true;
      const btn = document.getElementById('cmgIndConsultBtn');
      if (btn) btn.disabled = true;
      resBox.style.display = 'block';
      resBox.className = 'notice';
      resBox.textContent = '⏳ A consultar proposta real isolada na Deriv API...';

      try {
        const res = await window.fetchOnlinePayout({
          market: spec.market,
          currency: spec.currency,
          contract: {
            type: spec.contract_type,
            duration: spec.duration,
            duration_unit: spec.duration_unit,
            barrier: spec.barrier
          }
        }, stakeCheck.stake, null, true);

        const sessionId = `cmgi-${Date.now()}`;
        if (res && res.success) {
          resBox.className = 'notice ok';
          resBox.innerHTML = `
            <div><b>Contrato:</b> ${esc(spec.contract_type)} · ${esc(spec.market)} · ${spec.barrier !== null ? `Barreira ${esc(spec.barrier)} · ` : ''}${spec.duration}${esc(spec.duration_unit)}</div>
            <div style="margin-top:4px">
              Stake: <b>$${stakeCheck.stake.toFixed(2)}</b> ·
              Payout Total: <b style="color:#38bdf8">$${Number(res.payout).toFixed(2)} (${Number(res.pct).toFixed(2)}%)</b> ·
              Lucro Líquido: <b style="color:#00f5a0">+$${Number(res.netProfit).toFixed(2)}</b> ·
              Proposal: <code>${esc(res.id)}</code>
            </div>
            ${res.longcode ? `<div style="font-size:11px;color:#94a3b8;margin-top:4px">${esc(res.longcode)}</div>` : ''}
          `;
          await apiJson('/api/custom-martingales/consultations', {
            method: 'POST',
            body: JSON.stringify({
              sessionId,
              entries: [{
                martingaleId: 'individual',
                martingaleName: 'Consulta Individual',
                martingaleVersion: 1,
                strategyId: null,
                strategyName: 'Individual',
                strategyVersion: 1,
                levelIndex: 0,
                contract: spec,
                originalStake: stakeCheck.stake,
                adaptedStake: stakeCheck.stake,
                payout: res.payout,
                netProfit: res.netProfit,
                accumulatedLoss: 0,
                exposure: stakeCheck.stake,
                possibleResult: res.netProfit,
                proposalId: res.id,
                dateExpiry: res.date_expiry || null,
                rawSummary: { pct: res.pct, longcode: res.longcode },
                status: 'ok'
              }]
            })
          }).catch(() => {});
          await this.hydrateFromServer();
        } else {
          resBox.className = 'notice warn';
          resBox.textContent = `❌ ${res?.error || 'CONSULTA INDISPONÍVEL'}`;
        }
      } catch (err) {
        resBox.className = 'notice warn';
        resBox.textContent = `❌ ${err.message || 'CONSULTA INDISPONÍVEL'}`;
      } finally {
        this.isIndividualConsulting = false;
        if (btn) btn.disabled = false;
      }
    },

    _buildAuthorizationsHtml() {
      if (!this.authorizations.length) {
        return '<div class="notice">Nenhuma associação registada. Realize uma consulta na Secção 3 e clique em <b>UTILIZAR</b> para autorizar um Martingale para uma estratégia.</div>';
      }
      return `
        <div class="tablewrap" style="max-height:300px">
          <table>
            <thead>
              <tr>
                <th>Martingale</th>
                <th>Estratégia</th>
                <th>Assinatura Contrato</th>
                <th>Fator / Stakes Adaptadas</th>
                <th>Estado</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              ${this.authorizations.map(a => {
                const mg = this.items.find(m => m.id === a.martingaleId);
                const mgName = mg ? mg.name : a.martingaleId;
                const isStaleVersion = mg && Number(mg.version) !== Number(a.martingaleVersion);
                const statusBadge = a.status === 'authorized' && !isStaleVersion
                  ? '<span class="tag ok">🟢 AUTORIZADA</span>'
                  : (a.status === 'rejected'
                    ? '<span class="tag err">❌ RECUSADA</span>'
                    : `<span class="tag warn">⚠️ INVALIDADA${isStaleVersion ? ` (Editado para v${mg.version})` : ''}</span>`);
                return `
                  <tr>
                    <td><b>${esc(mgName)}</b><br><small>v${a.martingaleVersion}</small></td>
                    <td><b>${esc(a.strategyName || a.strategyId)}</b><br><small>Base: $${Number(a.strategyBaseStake).toFixed(2)}</small></td>
                    <td style="font-family:monospace;font-size:10.5px">${esc(a.contractSignature)}</td>
                    <td style="font-family:monospace;font-size:10.5px">${Number(a.scaleFactor).toFixed(4)}x<br>${(a.adaptedSteps || []).map((v, i) => `G${i + 1}:$${Number(v).toFixed(2)}`).join(' · ') || '—'}</td>
                    <td>${statusBadge}${a.invalidationReason ? `<div style="font-size:10px;color:#fca5a5;margin-top:3px">${esc(a.invalidationReason)}</div>` : ''}</td>
                    <td>
                      <div style="display:flex;gap:5px;flex-wrap:wrap">
                        <button type="button" class="btn small" onclick="window.CustomMartingaleStudio.reconsultPair('${esc(a.martingaleId)}','${esc(a.strategyId)}')">↻ Reconsultar</button>
                        ${a.status === 'authorized' ? `<button type="button" class="btn small danger" onclick="window.CustomMartingaleStudio.revokeAuthorization('${esc(a.id)}')">⛔ Revogar</button>` : ''}
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    },

    reconsultPair(martingaleId, strategyId) {
      this.selectedMgIdForConsult = martingaleId;
      this.selectedStratIdForConsult = strategyId;
      this.lastConsultationReport = null;
      this.renderAll();
      const box = document.getElementById('cmgAdaptationSummaryBox');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },

    _buildConsultHistoryHtml() {
      if (!this.consultations.length) {
        return '<div class="notice">Sem consultas Deriv registadas ainda.</div>';
      }
      return `
        <table>
          <thead>
            <tr>
              <th>Data/Hora</th>
              <th>Martingale</th>
              <th>Estratégia</th>
              <th>Nível</th>
              <th>Contrato</th>
              <th>Orig / Adapt</th>
              <th>Payout</th>
              <th>Lucro Líq.</th>
              <th>Exposição</th>
              <th>Res. Possível</th>
              <th>Proposal</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            ${this.consultations.map(c => `
              <tr>
                <td style="font-size:10.5px">${fmtDate(c.createdAt)}</td>
                <td>${esc(c.martingaleName || c.martingaleId)} <small>v${c.martingaleVersion}</small></td>
                <td>${esc(c.strategyName || c.strategyId || 'Individual')}</td>
                <td><b>${c.levelIndex === 0 ? 'Individual' : `G${c.levelIndex}`}</b></td>
                <td style="font-size:10.5px">${esc(c.contract?.contract_type || '—')} (${esc(c.contract?.market || '—')})${c.contract?.barrier !== null && c.contract?.barrier !== undefined ? ` · B:${esc(String(c.contract.barrier))}` : ''}</td>
                <td style="font-family:monospace;font-size:10.5px">$${Number(c.originalStake).toFixed(2)} / <b>$${Number(c.adaptedStake).toFixed(2)}</b></td>
                <td style="font-family:monospace">${c.payout !== null ? `$${Number(c.payout).toFixed(2)}` : '—'}</td>
                <td style="font-family:monospace;color:#00f5a0">${c.netProfit !== null ? `+$${Number(c.netProfit).toFixed(2)}` : '—'}</td>
                <td style="font-family:monospace;color:#ffd166">${c.exposure !== null ? `$${Number(c.exposure).toFixed(2)}` : '—'}</td>
                <td style="font-family:monospace">${c.possibleResult !== null ? fmtMoney(c.possibleResult) : '—'}</td>
                <td style="font-family:monospace;font-size:10px">${esc(c.proposalId ? String(c.proposalId).slice(0, 10) : '—')}</td>
                <td>${c.status === 'ok' ? '<span class="tag ok">OK</span>' : `<span class="tag err" title="${esc(c.errorMessage || '')}">${esc(c.status)}</span>`}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    },

    openStudioTab() {
      if (typeof window.go === 'function') window.go('strategies');
      if (typeof window.showStrategyPane === 'function') window.showStrategyPane('custom-mg');
      if (typeof window.closeModal === 'function') window.closeModal('configModal');
      this.renderAll();
    }
  };

  window.CustomMartingaleStudio = CustomMartingaleStudio;
})(window);
