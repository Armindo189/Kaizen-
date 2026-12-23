/**
 * DERIV PRO BOT — KAIZÉN (IA ESTRATEGISTA INTERNA)
 * Inteligência Artificial Estrategista de Alta Performance
 * Modelo: Google Gemini (gemini-3.5-flash-lite)
 * 
 * Regra de Ouro: "A IA pode PROPOR. O MOTOR decide se pode EXECUTAR."
 */

(function(window) {
  'use strict';

  const DEFAULT_WORKER_URL = '';
  const STORAGE_KEY_WORKER = 'deriv_ai_worker_endpoint';
  const STORAGE_KEY_HISTORY = 'deriv_ai_history_v1';

  function formatAiError(errData, status) {
    const code = errData?.code || '';
    if (code === 'AI_NOT_CONFIGURED') {
      return 'Kaizén IA aguarda configuração da chave GEMINI_API_KEY neste servidor. As restantes funções de trading continuam disponíveis.';
    }
    if (code === 'AI_RATE_LIMITED') {
      return errData?.error || 'Muitos pedidos à Kaizén IA em sequência. Aguarde alguns segundos.';
    }
    if (code === 'AI_TIMEOUT') {
      return errData?.error || 'Tempo limite excedido ao comunicar com os modelos Gemini. Tente novamente.';
    }
    if (code === 'AUTH_REQUIRED' || status === 401) {
      return 'Sessão expirada. Inicie sessão novamente para usar a Kaizén IA.';
    }
    return errData?.error || `Erro HTTP ${status || 500}`;
  }

  function aiIconSvg(size = 15) {
    if (typeof window.getAiSvgIcon === 'function') {
      return window.getAiSvgIcon(size);
    }
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" style="vertical-align:middle;flex-shrink:0" aria-label="IA"><path d="M12 2L14.4 7.6L20 10L14.4 12.4L12 18L9.6 12.4L4 10L9.6 7.6L12 2Z" fill="#a855f7" stroke="#e9d5ff" stroke-width="1.5" stroke-linejoin="round"/><circle cx="19" cy="18" r="2.1" fill="#38bdf8"/><circle cx="5" cy="18" r="1.6" fill="#c084fc"/></svg>`;
  }

  function isAiStrat(s) {
    if (typeof window.isAiGeneratedStrategy === 'function') {
      return window.isAiGeneratedStrategy(s);
    }
    if (!s) return false;
    if (s.createdByAI || s.aiGenerated || s.aiSource === 'kaizen') return true;
    const id = String(s.id || '');
    return id.startsWith('kaizen-') || id.startsWith('ai-');
  }

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function loadAiHistory() {
    if (window.state && Array.isArray(window.state.aiHistory)) {
      return window.state.aiHistory;
    }
    try {
      const key = window.AuthSystem?.getScopedStorageKey ? `${window.AuthSystem.getScopedStorageKey()}_ai_hist` : STORAGE_KEY_HISTORY;
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  function saveAiHistory(history) {
    const trimmed = Array.isArray(history) ? history.slice(0, 50) : [];
    if (window.state) {
      window.state.aiHistory = trimmed;
      if (typeof window.saveState === 'function') window.saveState();
    }
    try {
      const key = window.AuthSystem?.getScopedStorageKey ? `${window.AuthSystem.getScopedStorageKey()}_ai_hist` : STORAGE_KEY_HISTORY;
      localStorage.setItem(key, JSON.stringify(trimmed));
    } catch (_) {}
  }

  function addHistoryItem(item) {
    const history = [...loadAiHistory()];
    history.unshift({
      id: 'kaizen-' + Date.now(),
      timestamp: new Date().toISOString(),
      ...item
    });
    saveAiHistory(history);
  }

  function isAffirmativeReply(text) {
    const t = String(text || '').trim().toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (!t) return false;
    if (/\b(nao|nunca|agora nao|cancela|cancelar|negativo|pare)\b/.test(t)) return false;
    return /^(sim|s|yes|claro|com certeza|pode|pode criar|cria|criar|quero|faz|fazer|manda|bora|ok|ok pode|beleza|aceito|confirmo)(\b|\s|,|!|\.)/.test(t)
      || /\b(sim[,!\s]+(pode|cria|criar|quero|faz|para|no|na)|pode criar|cria essa|faz essa|cria agora)\b/.test(t);
  }

  function detectTargetFromText(text, fallbackText) {
    const t = String(text || '').toLowerCase();
    if (/\b(h[ií]brida?|multi[-\s]?gr[aá]ficos?|6\s*gr[aá]ficos?)\b/i.test(t)) return 'hybrid';
    if (/\b(dashboard|dash\s*principal|gr[aá]fico\s*[uú]nico)\b/i.test(t)) return 'dashboard';
    const fb = String(fallbackText || '').toLowerCase();
    if (/\b(h[ií]brida?|multi[-\s]?gr[aá]ficos?)\b/i.test(fb) && !/\bdashboard\b/i.test(fb)) return 'hybrid';
    return 'dashboard';
  }

  function isStrategyOfferResponse(question, answer) {
    const q = String(question || '');
    const a = String(answer || '');
    if (/deseja que eu.*cri|quer que eu.*cri|posso criar.*estrat|gostaria que eu.*cri|responda\s*["'*]*sim|crie e guarde/i.test(a)) {
      return true;
    }
    if (/\b(estrat[eé]gia|setup|dica|como operar|qual contrato|digitover|digitunder|digitdiff|digitmatch|digiteven|digitodd|martingale|call|put)\b/i.test(q)
      && /\b(estrat[eé]gia|digit|contrato|stake|barreira|ticks|martingale|call|put)\b/i.test(a)) {
      return true;
    }
    return false;
  }

  function makeRequestId(prefix = 'ai') {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function isAiCreationQuotaBlocked() {
    const q = window.AuthSystem?.quota;
    if (!q || q.unlimited) return { blocked: false, quota: q || null };
    if (q.canGenerate === false || (typeof q.remaining === 'number' && q.remaining <= 0)) {
      return { blocked: true, quota: q };
    }
    return { blocked: false, quota: q };
  }

  function renderQuotaBlockedHtml(q) {
    const limitNum = q?.limit ?? 2;
    const usedNum = q?.used ?? limitNum;
    return `
      <div class="card" style="border:2px solid #ffd166;background:#1a1306;padding:18px">
        <h3 style="margin:0 0 8px;color:#ffd166">🔒 Limite de ${limitNum} Estratégias IA Atingido (${usedNum}/${limitNum})</h3>
        <p style="margin:0 0 12px;font-size:13px;color:#f1f5f9;line-height:1.5">
          A criação de novas estratégias por IA está bloqueada porque a tua cota foi totalmente utilizada. O chat "Perguntar ao Kaizén" continua ativo para tirar dúvidas.
        </p>
        <button class="btn primary" onclick="AuthSystem.openUnlimitedRequestFromAi()">✨ SOLICITAR AUMENTO / ILIMITADO</button>
      </div>
    `;
  }

  const DerivAiPro = {
    name: 'Kaizén',
    activeSubTab: 'create',
    currentTarget: 'dashboard',
    currentProposal: null,
    currentVersion: 1,
    isProcessing: false,
    _askInFlight: false,
    _analyzeInFlight: false,
    history: loadAiHistory(),
    analyzedStrategy: null,
    chatHistory: [],
    lastChatSuggestion: null,
    chatSuggestionsMap: {},

    init() {
      this.history = loadAiHistory();
      if (window.state && Array.isArray(window.state.aiChatHistory)) {
        this.chatHistory = window.state.aiChatHistory;
      }
      this.bindEvents();
      this.populateAnalyzeSelect();
      this.populateValidateSelect();
      this.renderHistoryList();
      this.renderAiSavedList();
      this.updateWorkerStatusUI();
      this.updateAdminReportVisibility();
      if (window.AuthSystem && typeof window.AuthSystem.updateAiQuotaUI === 'function') {
        window.AuthSystem.updateAiQuotaUI();
      }
      if (window.KaizenMultiAi && typeof window.KaizenMultiAi.init === 'function') {
        window.KaizenMultiAi.init();
      }
    },

    getWorkerUrl() {
      return localStorage.getItem(STORAGE_KEY_WORKER) || DEFAULT_WORKER_URL;
    },

    setWorkerUrl(url) {
      if (url && url.trim()) {
        localStorage.setItem(STORAGE_KEY_WORKER, url.trim());
      } else {
        localStorage.removeItem(STORAGE_KEY_WORKER);
      }
      this.updateWorkerStatusUI();
    },

    updateWorkerStatusUI() {
      const url = this.getWorkerUrl();
      const pill = document.getElementById('aiWorkerPill');
      const input = document.getElementById('aiWorkerEndpointInput');
      if (input) input.value = url;
      if (pill) {
        pill.className = 'badge ok';
        pill.style.background = '#102b23';
        pill.style.color = '#00f5a0';
        pill.style.border = '1px solid #00f5a0';
        pill.innerHTML = '🟢 Kaizén Conectado (IA em Tempo Real)';
      }
    },

    setPromptTemplate(text, target) {
      if (target === 'hybrid' || target === 'dashboard') {
        this.setTarget(target);
      }
      const input = document.getElementById('aiPromptInput');
      if (input) {
        input.value = text || '';
        input.focus();
      }
    },

    async testCloudConnection() {
      const statusEl = document.getElementById('aiConnectionTestResult');
      if (statusEl) {
        statusEl.innerHTML = '<span style="color:#38bdf8">⏳ Enviando requisição de teste para o modelo de IA do Kaizén...</span>';
      }
      const t0 = Date.now();
      try {
        const res = await fetch('/api/ai/ask', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', ...(window.AuthSystem?.getSessionHeaders?.() || {}) },
          body: JSON.stringify({ question: 'Teste de conexão: responda de forma ultra concisa que o Kaizén está 100% ativo.' })
        });
        const elapsed = Date.now() - t0;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(formatAiError(data, res.status));
        if (statusEl) {
          statusEl.innerHTML = `
            <div style="background:#091a1e;border:1px solid #00f5a0;border-radius:8px;padding:10px;margin-top:8px">
              <div style="color:#00f5a0;font-weight:700">✓ Kaizén Conectado com Sucesso!</div>
              <div style="font-size:11px;color:#94a3b8;margin-top:4px">
                Modelo: <b style="color:#f3e8ff">${esc(data.model || 'Cloud Model')}</b> · Tempo: <b>${elapsed}ms</b>
              </div>
              <div style="font-size:12px;color:#e2e8f0;margin-top:6px;background:#050d10;padding:6px 10px;border-radius:6px">
                "${esc(data.answer || 'Kaizén pronto para criar e analisar estratégias.')}"
              </div>
            </div>
          `;
        }
      } catch (err) {
        if (statusEl) {
          statusEl.innerHTML = `
            <div style="background:#260d13;border:1px solid #ff4d6d;border-radius:8px;padding:10px;margin-top:8px">
              <div style="color:#ff4d6d;font-weight:700">✕ Erro de conexão com a IA:</div>
              <div style="font-size:11px;color:#cbd5e1;margin-top:4px">${esc(err.message || String(err))}</div>
            </div>
          `;
        }
      }
    },

    saveWorkerEndpoint() {
      const input = document.getElementById('aiWorkerEndpointInput');
      const val = input ? input.value.trim() : '';
      this.setWorkerUrl(val);
      if (window.toast) {
        window.toast(val ? '✓ Endpoint do Worker Cloudflare salvo!' : '✓ Endpoint padrão restaurado.');
      }
    },

    updateAdminReportVisibility() {
      const btn = document.getElementById('aiSubTabBtn-report');
      const isAdmin = window.AuthSystem?.subjectType === 'admin';
      if (btn) btn.style.display = isAdmin ? 'inline-flex' : 'none';
      if (!isAdmin && this.activeSubTab === 'report') {
        this.switchSubTab('create');
      }
    },

    switchSubTab(tabName) {
      if (tabName === 'report' && window.AuthSystem?.subjectType !== 'admin') {
        return;
      }
      this.activeSubTab = tabName;
      const tabs = ['create', 'saved', 'analyze', 'ask', 'validate', 'history', 'settings', 'report'];
      tabs.forEach(t => {
        const pane = document.getElementById('aiPane-' + t);
        const btn = document.getElementById('aiSubTabBtn-' + t);
        if (pane) pane.style.display = (t === tabName) ? 'block' : 'none';
        if (btn) {
          if (t === 'report') {
            btn.style.display = window.AuthSystem?.subjectType === 'admin' ? 'inline-flex' : 'none';
          }
          if (t === tabName) {
            btn.className = 'btn primary small';
            btn.style.borderColor = t === 'report' ? '#f59e0b' : '#a855f7';
            btn.style.background = t === 'report' ? '#b45309' : '#9333ea';
            btn.style.color = '#ffffff';
          } else {
            btn.className = 'btn small ghost';
            btn.style.borderColor = '';
            btn.style.background = 'transparent';
            btn.style.color = t === 'report' ? '#ffd166' : '#c084fc';
          }
        }
      });

      if (tabName === 'history') {
        this.renderHistoryList();
      } else if (tabName === 'saved') {
        this.renderAiSavedList();
      } else if (tabName === 'analyze') {
        this.populateAnalyzeSelect();
      } else if (tabName === 'validate') {
        this.populateValidateSelect();
      } else if (tabName === 'report') {
        this.loadAdminReportData();
      } else if (tabName === 'settings') {
        if (window.KaizenMultiAi) {
          if (!window.KaizenMultiAi.initialized) window.KaizenMultiAi.init();
          else window.KaizenMultiAi.loadAll(false);
        }
      }
    },

    setTarget(target) {
      this.currentTarget = target === 'hybrid' ? 'hybrid' : 'dashboard';
      const dashBtn = document.getElementById('aiTargetDashBtn');
      const hybBtn = document.getElementById('aiTargetHybBtn');
      const dashRadio = document.getElementById('aiTargetRadioDash');
      const hybRadio = document.getElementById('aiTargetRadioHyb');
      const hybConfigFields = document.getElementById('aiHybExtraConfig');

      if (this.currentTarget === 'dashboard') {
        if (dashRadio) dashRadio.checked = true;
        if (hybRadio) hybRadio.checked = false;
        if (dashBtn) {
          dashBtn.style.border = '2px solid #38bdf8';
          dashBtn.style.background = 'rgba(56, 189, 248, 0.12)';
        }
        if (hybBtn) {
          hybBtn.style.border = '1px solid #1f2937';
          hybBtn.style.background = '#091114';
        }
        if (hybConfigFields) hybConfigFields.style.display = 'none';
      } else {
        if (dashRadio) dashRadio.checked = false;
        if (hybRadio) hybRadio.checked = true;
        if (hybBtn) {
          hybBtn.style.border = '2px solid #00f5a0';
          hybBtn.style.background = 'rgba(0, 245, 160, 0.12)';
        }
        if (dashBtn) {
          dashBtn.style.border = '1px solid #1f2937';
          dashBtn.style.background = '#091114';
        }
        if (hybConfigFields) hybConfigFields.style.display = 'block';
      }
    },

    setPipelineStep(stepText, progressPct) {
      const bar = document.getElementById('aiPipelineBar');
      const text = document.getElementById('aiStepText');
      const progress = document.getElementById('aiStepProgress');
      if (bar) bar.style.display = 'block';
      if (text) text.textContent = stepText;
      if (progress) progress.style.width = progressPct + '%';
    },

    hidePipeline() {
      const bar = document.getElementById('aiPipelineBar');
      if (bar) bar.style.display = 'none';
    },

    getAllAvailableStrategies() {
      const list = [];
      const seen = new Set();

      function add(s) {
        if (!s || !s.id || seen.has(s.id)) return;
        seen.add(s.id);
        list.push(s);
      }

      if (window.state && Array.isArray(window.state.strategies)) {
        window.state.strategies.forEach(add);
      }
      if (typeof window.builtInStrategies === 'function') {
        window.builtInStrategies().forEach(add);
      }
      try {
        const raw = JSON.parse(localStorage.getItem('deriv_pro_single_v3') || '{}');
        if (Array.isArray(raw.strategies)) raw.strategies.forEach(add);
      } catch (_) {}

      return list;
    },

    populateAnalyzeSelect() {
      const sel = document.getElementById('aiAnalyzeSelect');
      if (!sel) return;

      const all = this.getAllAvailableStrategies();
      if (!all.length) {
        sel.innerHTML = '<option value="">Nenhuma estratégia encontrada</option>';
        return;
      }

      const aiStrats = all.filter(s => isAiStrat(s));
      const hybridStrats = all.filter(s => !isAiStrat(s) && (window.isHybridStrategy ? window.isHybridStrategy(s) : (s.type === 'hybrid' || s.hybrid)));
      const dashStrats = all.filter(s => !isAiStrat(s) && !(window.isHybridStrategy ? window.isHybridStrategy(s) : (s.type === 'hybrid' || s.hybrid)));

      let html = '';
      if (aiStrats.length) {
        html += '<optgroup label="✨ Estratégias Geradas pela IA">';
        html += aiStrats.map(s => `<option value="${esc(s.id)}">✨ [IA] ${esc(s.name || s.id)}</option>`).join('');
        html += '</optgroup>';
      }
      if (hybridStrats.length) {
        html += '<optgroup label="⚡ Estratégias Híbridas (Multi-Gráficos)">';
        html += hybridStrats.map(s => `<option value="${esc(s.id)}">⚡ ${esc(s.name || s.id)}</option>`).join('');
        html += '</optgroup>';
      }
      if (dashStrats.length) {
        html += '<optgroup label="🤖 Estratégias Dashboard Principal">';
        html += dashStrats.map(s => `<option value="${esc(s.id)}">🤖 ${esc(s.name || s.id)}</option>`).join('');
        html += '</optgroup>';
      }

      sel.innerHTML = html;
      this.updateAnalyzePreview();
    },

    updateAnalyzePreview() {
      const sel = document.getElementById('aiAnalyzeSelect');
      const previewEl = document.getElementById('aiAnalyzeStratPreview');
      if (!sel || !previewEl) return;

      const stratId = sel.value;
      const all = this.getAllAvailableStrategies();
      const strat = all.find(s => s.id === stratId);

      if (!strat) {
        previewEl.innerHTML = '';
        return;
      }

      const isHyb = window.isHybridStrategy ? window.isHybridStrategy(strat) : (strat.type === 'hybrid' || strat.hybrid);
      const isAi = isAiStrat(strat);
      const cType = strat.contract?.type || 'DIGITOVER';
      const cDur = strat.contract?.duration || 1;
      const bar = (strat.contract?.barrier !== undefined && strat.contract?.barrier !== null) ? `Barreira: ${strat.contract.barrier}` : '';
      const mgMode = 'Dashboard Universal';
      const typeDisplay = isAi
        ? `${aiIconSvg(13)} ${isHyb ? 'IA · Híbrida Multi-Gráficos' : 'IA · Dashboard'}`
        : (isHyb ? '⚡ Híbrida Multi-Gráficos' : '🤖 Dashboard');

      previewEl.innerHTML = `
        <div style="background:#050d12;border:1px solid #163038;border-radius:8px;padding:10px;margin-top:8px;display:flex;flex-wrap:wrap;gap:12px;font-size:12px">
          <div><span style="color:#64748b">Tipo:</span> <b style="color:${isAi ? '#c084fc' : (isHyb ? '#00f5a0' : '#38bdf8')};display:inline-flex;align-items:center;gap:4px">${typeDisplay}</b></div>
          <div><span style="color:#64748b">Contrato:</span> <b style="color:#f3e8ff">${esc(cType)} (${cDur}t) ${esc(bar)}</b></div>
          <div><span style="color:#64748b">Martingale:</span> <b style="color:#c084fc">${esc(mgMode)}</b></div>
          <div><span style="color:#64748b">Stake Padrão:</span> <b style="color:#00f5a0">$${Number(strat.stake || 0.35).toFixed(2)}</b></div>
        </div>
      `;
    },

    async runStrategyAnalysis() {
      if (this._analyzeInFlight) return;
      const sel = document.getElementById('aiAnalyzeSelect');
      const questionSel = document.getElementById('aiAnalyzeQuestionSelect');
      const customInput = document.getElementById('aiAnalyzeCustomQuestion');
      const stratId = sel ? sel.value : null;

      const all = this.getAllAvailableStrategies();
      const strat = all.find(s => s.id === stratId);
      if (!strat) {
        if (window.toast) window.toast('Seleciona uma estratégia para analisar.');
        return;
      }

      const question = (customInput && customInput.value.trim()) 
        ? customInput.value.trim() 
        : (questionSel ? questionSel.value : 'Análise completa de risco e aderência ao motor');

      const resultBox = document.getElementById('aiAnalyzeResultBox');
      if (resultBox) {
        resultBox.style.display = 'block';
        resultBox.innerHTML = `
          <div class="card" style="border:1px solid #38bdf8;background:#091217;padding:18px">
            <div style="display:flex;align-items:center;gap:10px">
              <span class="dot live" style="background:#38bdf8;box-shadow:0 0 12px #38bdf8"></span>
              <b style="color:#38bdf8;font-size:13px">🔬 Kaizén examinando arquitetura, código e calibragem de risco...</b>
            </div>
          </div>
        `;
      }

      const isHyb = window.isHybridStrategy ? window.isHybridStrategy(strat) : (strat.type === 'hybrid' || strat.hybrid);
      const isAi = isAiStrat(strat);
      const strategyCode = strat.code || (typeof strat.script?.code === 'string' ? strat.script.code : JSON.stringify(strat, null, 2));

      this._analyzeInFlight = true;
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 65000) : null;

      try {
        const res = await fetch('/api/ai/analyze', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', ...(window.AuthSystem?.getSessionHeaders?.() || {}) },
          signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({
            requestId: makeRequestId('analyze'),
            strategyCode,
            strategyName: strat.name,
            question,
            isHybrid: isHyb
          })
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(formatAiError(errData, res.status));
        }

        const data = await res.json();
        const modelBadge = `<span class="badge" style="background:#1e1b4b;border:1px solid #7c3aed;color:#c084fc;font-size:10px">${esc(data.ai_model || 'Kaizén AI')}</span>`;

        const strengthsHtml = (data.strengths || []).map(s => `<li>✓ ${esc(s)}</li>`).join('');
        const weaknessesHtml = (data.weaknesses || []).map(w => `<li>⚠ ${esc(w)}</li>`).join('');

        const suggestionsHtml = (data.suggestions || []).map((sg, idx) => `
          <div style="background:#091114;border:1px solid #1e293b;border-radius:8px;padding:10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
            <div style="font-size:12px;color:#f3e8ff;flex:1">💡 <b>Melhoria ${idx + 1}:</b> ${esc(sg)}</div>
            <button class="btn primary small" style="background:#9333ea;border:0;color:#fff;font-weight:700" onclick="DerivAiPro.applyAnalyzedSuggestion('${esc(strat.id)}', ${idx})">⚡ Aplicar com Kaizén</button>
          </div>
        `).join('');

        const originText = isAi
          ? `${aiIconSvg(12)} ${isHyb ? 'Estratégia IA · Híbrida Multi-Gráficos' : 'Estratégia IA · Dashboard Principal'}`
          : (isHyb ? '⚡ Híbrida Multi-Gráficos' : '🤖 Dashboard Principal');

        const analysisHtml = `
          <div class="card" style="border:1px solid #38bdf8;background:#091217;margin-top:14px;padding:18px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px">
              <div>
                <b style="font-size:16px;color:#38bdf8">🔬 Diagnóstico Kaizén: ${esc(strat.name)}</b>
                <div style="font-size:11px;color:#94a3b8;margin-top:2px;display:flex;align-items:center;gap:5px">${originText}</div>
              </div>
              ${modelBadge}
            </div>

            <div style="font-size:12px;color:#cbd5e1;line-height:1.6">
              <p><b>Foco da Consulta:</b> "${esc(question)}"</p>
              
              <div style="background:#0c1820;border-left:3px solid #38bdf8;padding:12px;border-radius:6px;margin:10px 0">
                <b style="color:#38bdf8">Parecer do Kaizén:</b>
                <div style="margin-top:4px;color:#f1f5f9">${esc(data.diagnostic)}</div>
              </div>

              ${strengthsHtml ? `<div style="margin-top:10px"><b style="color:#00f5a0">Pontos Fortes:</b><ul style="margin:4px 0;padding-left:20px">${strengthsHtml}</ul></div>` : ''}
              ${weaknessesHtml ? `<div style="margin-top:10px"><b style="color:#ff5570">Pontos de Atenção / Risco (${esc(data.riskRating || 'MODERADO')}):</b><ul style="margin:4px 0;padding-left:20px">${weaknessesHtml}</ul></div>` : ''}

              <div style="margin-top:14px">
                <b style="color:#c084fc;font-size:13px">💡 Melhorias Sugeridas pelo Kaizén (Clique para Implementar):</b>
                <div style="margin-top:8px">${suggestionsHtml}</div>
              </div>

              <div style="background:#0a0e14;border:1px solid #2e1065;border-radius:8px;padding:12px;margin-top:14px">
                <span style="color:#c084fc;font-weight:700;font-size:12px">✍️ Quer uma melhoria personalizada para esta estratégia?</span>
                <div style="display:flex;gap:8px;margin-top:8px">
                  <input id="aiCustomImprovementFromAnalyze" placeholder="Ex: Mudar para contrato DIGITOVER 1 com proteção de pausa após 2 losses e stake $0.50..." style="font-size:12px;flex:1">
                  <button class="btn primary small" style="background:linear-gradient(135deg,#9333ea,#4f46e5);border:0;color:#fff;font-weight:800" onclick="DerivAiPro.applyCustomImprovementFromAnalyze('${esc(strat.id)}')">⚡ Implementar Versão Melhorada</button>
                </div>
              </div>
            </div>
          </div>
        `;

        if (resultBox) resultBox.innerHTML = analysisHtml;
        this.analyzedStrategy = { strat, data };

      } catch (err) {
        const msg = err?.name === 'AbortError'
          ? 'Tempo limite excedido (65s) ao analisar a estratégia.'
          : (err?.message || String(err));
        console.error('[Kaizén] Erro na análise:', err);
        if (resultBox) {
          resultBox.innerHTML = `<div class="notice warn">✕ Falha ao obter diagnóstico da IA: ${esc(msg)}</div>`;
        }
      } finally {
        if (timer) clearTimeout(timer);
        this._analyzeInFlight = false;
      }
    },

    async applyAnalyzedSuggestion(stratId, suggestionIdx) {
      const all = this.getAllAvailableStrategies();
      const strat = all.find(s => s.id === stratId);
      if (!strat) return;

      const suggestion = this.analyzedStrategy?.data?.suggestions?.[suggestionIdx] || 'Aplicar otimizações recomendadas';
      const prompt = `Melhorar a estratégia "${strat.name}" implementando: ${suggestion}`;

      this.switchSubTab('create');
      const isHyb = window.isHybridStrategy ? window.isHybridStrategy(strat) : (strat.type === 'hybrid' || strat.hybrid);
      this.setTarget(isHyb ? 'hybrid' : 'dashboard');

      const input = document.getElementById('aiPromptInput');
      if (input) input.value = prompt;

      await this.createStrategy({
        prompt,
        version: 2,
        previousStrategy: strat
      });
    },

    async applyCustomImprovementFromAnalyze(stratId) {
      const all = this.getAllAvailableStrategies();
      const strat = all.find(s => s.id === stratId);
      if (!strat) return;

      const input = document.getElementById('aiCustomImprovementFromAnalyze');
      const text = input ? input.value.trim() : '';
      if (!text) {
        if (window.toast) window.toast('Digite a melhoria que você deseja aplicar.');
        return;
      }

      const prompt = `Melhorar a estratégia "${strat.name}" aplicando a seguinte melhoria solicitada: ${text}`;

      this.switchSubTab('create');
      const isHyb = window.isHybridStrategy ? window.isHybridStrategy(strat) : (strat.type === 'hybrid' || strat.hybrid);
      this.setTarget(isHyb ? 'hybrid' : 'dashboard');

      const promptInput = document.getElementById('aiPromptInput');
      if (promptInput) promptInput.value = prompt;

      await this.createStrategy({
        prompt,
        version: 2,
        previousStrategy: strat
      });
    },

    async applyCustomImprovement() {
      if (!this.currentProposal) {
        if (window.toast) window.toast('Nenhuma estratégia ativa para melhorar.');
        return;
      }

      const input = document.getElementById('aiCustomImprovementInput');
      const text = input ? input.value.trim() : '';
      if (!text) {
        if (window.toast) window.toast('Digite a melhoria desejada para implementar.');
        return;
      }

      const prev = this.currentProposal;
      const currentV = parseInt(String(prev.version || 'v1').replace(/\D/g, ''), 10) || 1;
      const nextV = currentV + 1;

      const enhancedPrompt = `${prev.strategy_name} — versão v${nextV} com melhoria: ${text}`;
      const promptInput = document.getElementById('aiPromptInput');
      if (promptInput) promptInput.value = enhancedPrompt;

      await this.createStrategy({
        prompt: enhancedPrompt,
        version: nextV,
        previousStrategy: prev
      });
    },

    // Assistente de Dúvidas com memória e bloqueio rígido se cota de criação acabou
    async askQuestion(customQ) {
      if (this._askInFlight) return;
      const input = document.getElementById('aiQuestionInput');
      const sendBtn = document.getElementById('aiAskSendBtn');
      const q = customQ || (input ? input.value.trim() : '');
      if (!q) {
        if (window.toast) window.toast('Escreve uma pergunta sobre o Deriv Pro Bot.');
        return;
      }

      const chatBox = document.getElementById('aiChatHistory');
      if (!chatBox) return;

      this._askInFlight = true;
      if (sendBtn) sendBtn.disabled = true;
      if (input) {
        if (!customQ) input.value = '';
        input.disabled = true;
      }

      try {
        chatBox.innerHTML += `
          <div style="margin-bottom:8px;text-align:right">
            <div style="display:inline-block;background:#1e1b4b;color:#f3e8ff;padding:8px 12px;border-radius:12px 12px 2px 12px;font-size:12px;max-width:85%">${esc(q)}</div>
          </div>
        `;
        chatBox.scrollTop = chatBox.scrollHeight;

        // Verifica se o usuário está respondendo "Sim" a uma sugestão de criação anterior
        if (this.lastChatSuggestion && isAffirmativeReply(q)) {
          const quotaCheck = isAiCreationQuotaBlocked();
          if (quotaCheck.blocked) {
            this.lastChatSuggestion = null;
            chatBox.innerHTML += `
              <div style="margin-bottom:12px">
                ${renderQuotaBlockedHtml(quotaCheck.quota)}
              </div>
            `;
            chatBox.scrollTop = chatBox.scrollHeight;
            return;
          }
          const ctxSuggestion = this.lastChatSuggestion;
          this.lastChatSuggestion = null;
          this.chatHistory.push({ role: 'user', text: q });
          const target = detectTargetFromText(q, ctxSuggestion.assistantText + ' ' + ctxSuggestion.userQuestion);
          await this.createAndSaveFromChat({
            target,
            userMessage: q,
            suggestionContext: ctxSuggestion
          });
          return;
        }

        const bubbleId = 'kaizen-ans-' + Date.now();
        chatBox.innerHTML += `
          <div style="margin-bottom:12px">
            <div style="display:inline-block;background:#091217;border:1px solid #1e3a40;color:#e2e8f0;padding:12px 16px;border-radius:12px 12px 12px 2px;font-size:12px;max-width:92%;line-height:1.6">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:10px">
                <b style="color:#c084fc;display:inline-flex;align-items:center;gap:5px">${aiIconSvg(14)} Kaizén</b>
                <span id="${bubbleId}-model" style="font-size:10px;color:#64748b;background:#030712;padding:2px 6px;border-radius:4px">Kaizén AI</span>
              </div>
              <div id="${bubbleId}" style="white-space:pre-line;color:#f1f5f9"><span style="color:#38bdf8">Digitando...</span></div>
              <div id="${bubbleId}-actions" style="display:none;margin-top:10px;padding-top:8px;border-top:1px solid #1a2d33"></div>
            </div>
          </div>
        `;
        chatBox.scrollTop = chatBox.scrollHeight;

        const answerEl = document.getElementById(bubbleId);
        const modelEl = document.getElementById(`${bubbleId}-model`);

        const finalizeChatAnswer = (finalText) => {
          answerEl.innerHTML = esc(finalText);
          this.chatHistory.push({ role: 'user', text: q });
          this.chatHistory.push({ role: 'assistant', text: finalText });
          if (this.chatHistory.length > 20) this.chatHistory = this.chatHistory.slice(-20);
          if (window.state) {
            window.state.aiChatHistory = this.chatHistory;
            if (typeof window.saveState === 'function') window.saveState();
          }

          const quotaCheck = isAiCreationQuotaBlocked();
          if (isStrategyOfferResponse(q, finalText)) {
            if (quotaCheck.blocked) {
              this.lastChatSuggestion = null;
              const actBox = document.getElementById(`${bubbleId}-actions`);
              if (actBox) {
                actBox.style.display = 'block';
                actBox.innerHTML = `<span style="font-size:11px;color:#ffd166">🔒 Limite de criação de estratégias IA atingido (${quotaCheck.quota?.used ?? 0}/${quotaCheck.quota?.limit ?? 2}). O chat de dúvidas continua disponível.</span>`;
              }
            } else {
              const sugObj = {
                id: bubbleId,
                userQuestion: q,
                assistantText: finalText,
                timestamp: Date.now()
              };
              this.lastChatSuggestion = sugObj;
              this.chatSuggestionsMap[bubbleId] = sugObj;
              const actBox = document.getElementById(`${bubbleId}-actions`);
              if (actBox) {
                actBox.style.display = 'flex';
                actBox.style.gap = '8px';
                actBox.style.flexWrap = 'wrap';
                actBox.innerHTML = `
                  <button class="btn small primary" style="background:linear-gradient(135deg,#9333ea,#4f46e5);border:0;color:#fff;font-weight:700;display:inline-flex;align-items:center;gap:5px" onclick="DerivAiPro.triggerChatStrategyCreation('${bubbleId}', 'dashboard')">${aiIconSvg(13)} Sim, criar para Dashboard</button>
                  <button class="btn small" style="border-color:#00f5a0;color:#00f5a0;background:rgba(0,245,160,0.08);font-weight:700" onclick="DerivAiPro.triggerChatStrategyCreation('${bubbleId}', 'hybrid')">⚡ Sim, criar para Híbrida</button>
                `;
              }
            }
          } else {
            this.lastChatSuggestion = null;
          }
          // Botão "Ouvir" em cada resposta + auto-TTS quando ativado nas preferências
          const msgHeader = modelEl?.parentElement;
          if (msgHeader && !document.getElementById(`${bubbleId}-ttsBtn`)) {
            const ttsBtn = document.createElement('button');
            ttsBtn.type = 'button';
            ttsBtn.id = `${bubbleId}-ttsBtn`;
            ttsBtn.className = 'btn small';
            ttsBtn.style.cssText = 'padding:1px 6px;font-size:10px;border-color:#7c3aed;color:#e9d5ff;background:transparent';
            ttsBtn.textContent = '🔊 Ouvir';
            ttsBtn.onclick = () => window.KaizenMultiAi?.speakText?.(finalText);
            msgHeader.appendChild(ttsBtn);
          }
          if (window.KaizenMultiAi?.onAssistantReplyComplete) {
            window.KaizenMultiAi.onAssistantReplyComplete(finalText);
          }
          chatBox.scrollTop = chatBox.scrollHeight;
        };

        async function typeWords(el, text, speed = 18) {
          const words = (text || '').split(' ');
          el.innerHTML = '';
          let currentText = '';
          for (let i = 0; i < words.length; i++) {
            currentText += (i === 0 ? '' : ' ') + words[i];
            el.innerHTML = esc(currentText) + (i < words.length - 1 ? '<span style="color:#a855f7"> ▊</span>' : '');
            chatBox.scrollTop = chatBox.scrollHeight;
            await new Promise(r => setTimeout(r, speed));
          }
          finalizeChatAnswer(text);
        }

        let answerText = '';
        let streamSucceeded = false;
        let skipFallback = false;
        const reqId = makeRequestId('ask');
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let timeout = controller ? setTimeout(() => controller.abort(), 65000) : null;

        try {
          const response = await fetch('/api/ai/ask', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream',
              ...(window.AuthSystem?.getSessionHeaders?.() || {})
            },
            body: JSON.stringify({
              requestId: reqId,
              question: q,
              history: this.chatHistory.slice(-6),
              stream: true
            }),
            signal: controller ? controller.signal : undefined
          });

          if (!response.ok) {
            if (timeout) clearTimeout(timeout);
            const errData = await response.json().catch(() => ({}));
            if ([400, 401, 403, 429].includes(response.status) || errData?.code === 'AI_NOT_CONFIGURED') {
              skipFallback = true;
            }
            throw new Error(formatAiError(errData, response.status));
          }

          if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            answerEl.innerHTML = '';

            const processSseLine = (rawLine) => {
              const trimmed = rawLine.trim();
              if (!trimmed || !trimmed.startsWith('data:')) return false;
              const payload = trimmed.replace(/^data:\s*/, '');
              if (payload === '[DONE]') return true;

              let parsed;
              try { parsed = JSON.parse(payload); } catch (_) { return false; }
              if (parsed.error) {
                if (['AI_NOT_CONFIGURED', 'AUTH_REQUIRED', 'AI_RATE_LIMITED'].includes(parsed.code)) {
                  skipFallback = true;
                }
                throw new Error(parsed.error);
              }
              const chunkVal = parsed.chunk || parsed.answer || '';
              if (chunkVal) {
                answerText += chunkVal;
                answerEl.innerHTML = esc(answerText) + '<span style="color:#a855f7"> ▊</span>';
                chatBox.scrollTop = chatBox.scrollHeight;
                streamSucceeded = true;
              }
              if (parsed.model && modelEl) {
                modelEl.textContent = parsed.switchedFrom
                  ? `${parsed.model} (fallback de ${parsed.switchedFrom})`
                  : parsed.model;
                if (parsed.switchedFrom) {
                  modelEl.style.color = '#ffd166';
                }
              }
              return Boolean(parsed.done);
            };

            readLoop: while (true) {
              const { done, value } = await reader.read();
              if (timeout) clearTimeout(timeout);
              if (done) {
                if (buffer.trim()) {
                  for (const leftover of buffer.split('\n')) {
                    if (processSseLine(leftover)) break;
                  }
                }
                break readLoop;
              }
              timeout = controller ? setTimeout(() => controller.abort(), 30000) : null;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                if (processSseLine(line)) {
                  try { reader.cancel(); } catch (_) {}
                  break readLoop;
                }
              }
            }
            if (timeout) clearTimeout(timeout);

            if (streamSucceeded && answerText.trim()) {
              finalizeChatAnswer(answerText.trim());
              return;
            }
          } else {
            if (timeout) clearTimeout(timeout);
            const data = await response.json().catch(() => ({}));
            if (modelEl && data.model) modelEl.textContent = data.model;
            await typeWords(answerEl, data.answer || 'Sem resposta.');
            return;
          }
        } catch (streamErr) {
          if (timeout) clearTimeout(timeout);
          if (streamSucceeded && answerText.trim()) {
            finalizeChatAnswer(answerText.trim());
            return;
          }
          if (skipFallback) {
            if (answerEl) {
              answerEl.innerHTML = `<span style="color:#ff5570">✕ Erro ao comunicar com o Kaizén: ${esc(streamErr.message || String(streamErr))}</span>`;
            }
            return;
          }
          console.warn('[Kaizén] Primeira tentativa SSE falhou ou veio vazia, tentando fallback automático:', streamErr);
          if (answerEl) {
            answerEl.innerHTML = `<span style="color:#38bdf8">Digitando...</span>`;
          }
        }

        // Fallback único apenas se o streaming terminou sem erro HTTP, sem AbortError e sem texto
        const fbCtrl = typeof AbortController === 'function' ? new AbortController() : null;
        const fbTimer = fbCtrl ? setTimeout(() => fbCtrl.abort(), 45000) : null;
        try {
          const res = await fetch('/api/ai/ask', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', ...(window.AuthSystem?.getSessionHeaders?.() || {}) },
            signal: fbCtrl ? fbCtrl.signal : undefined,
            body: JSON.stringify({
              requestId: makeRequestId('askfb'),
              question: q,
              history: this.chatHistory.slice(-6),
              stream: false
            })
          });

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(formatAiError(errData, res.status));
          }

          const data = await res.json();
          if (modelEl && data.model) modelEl.textContent = data.model;
          await typeWords(answerEl, data.answer || 'Sem resposta.');
        } catch (fallbackErr) {
          console.error('[Kaizén] Erro no chat:', fallbackErr);
          if (answerEl) {
            answerEl.innerHTML = `<span style="color:#ff5570">✕ Erro ao comunicar com o Kaizén: ${esc(fallbackErr.message || String(fallbackErr))}</span>`;
          }
        } finally {
          if (fbTimer) clearTimeout(fbTimer);
        }
      } finally {
        this._askInFlight = false;
        if (sendBtn) sendBtn.disabled = false;
        if (input) input.disabled = false;
      }
    },

    async triggerChatStrategyCreation(suggestionId, target) {
      const quotaCheck = isAiCreationQuotaBlocked();
      if (quotaCheck.blocked) {
        const chatBox = document.getElementById('aiChatHistory');
        if (chatBox) {
          chatBox.innerHTML += `<div style="margin-bottom:12px">${renderQuotaBlockedHtml(quotaCheck.quota)}</div>`;
          chatBox.scrollTop = chatBox.scrollHeight;
        }
        if (window.toast) window.toast('🔒 Limite de criação de estratégias IA atingido.');
        return;
      }
      const sug = this.chatSuggestionsMap[suggestionId] || this.lastChatSuggestion;
      if (!sug) return;
      this.lastChatSuggestion = null;
      const chatBox = document.getElementById('aiChatHistory');
      if (chatBox) {
        chatBox.innerHTML += `
          <div style="margin-bottom:8px;text-align:right">
            <div style="display:inline-block;background:#1e1b4b;color:#f3e8ff;padding:8px 12px;border-radius:12px 12px 2px 12px;font-size:12px;max-width:85%">Sim, cria para ${target === 'hybrid' ? 'Híbrida Dash' : 'Dashboard Principal'}</div>
          </div>
        `;
      }
      await this.createAndSaveFromChat({
        target,
        userMessage: `Sim, criar para ${target}`,
        suggestionContext: sug
      });
    },

    async createAndSaveFromChat({ target, userMessage, suggestionContext }) {
      const chatBox = document.getElementById('aiChatHistory');
      if (!chatBox) return;

      const quotaCheck = isAiCreationQuotaBlocked();
      if (quotaCheck.blocked) {
        chatBox.innerHTML += `<div style="margin-bottom:12px">${renderQuotaBlockedHtml(quotaCheck.quota)}</div>`;
        chatBox.scrollTop = chatBox.scrollHeight;
        return;
      }
      if (this.isProcessing) return;
      this.isProcessing = true;

      const statusId = 'kaizen-create-' + Date.now();
      chatBox.innerHTML += `
        <div style="margin-bottom:12px">
          <div id="${statusId}" style="display:inline-block;background:#0d0919;border:1px solid #7c3aed;color:#e2e8f0;padding:12px 16px;border-radius:12px 12px 12px 2px;font-size:12px;max-width:94%;line-height:1.6">
            <div style="display:flex;align-items:center;gap:7px;color:#c084fc;font-weight:700">
              ${aiIconSvg(15)} <span>Criando e guardando a estratégia automaticamente...</span>
            </div>
            <div style="font-size:11px;color:#94a3b8;margin-top:4px">Analisando regras do motor, compilando código e salvando na secção de Estratégias IA...</div>
          </div>
        </div>
      `;
      chatBox.scrollTop = chatBox.scrollHeight;

      const boxEl = document.getElementById(statusId);
      const chosenTarget = target === 'hybrid' ? 'hybrid' : 'dashboard';
      const baseStake = document.getElementById('aiBaseStakeInput')?.value || '0.35';
      const mgMode = 'dashboard';
      const graphCount = document.getElementById('aiHybGraphCount')?.value || '10';
      const markets = document.getElementById('aiHybMarkets')?.value || 'R_10, R_25, R_50, R_75, R_100, 1HZ10V, 1HZ25V, 1HZ50V, 1HZ75V, 1HZ100V';

      const combinedPrompt = `Criar a estratégia sugerida na conversa para ${chosenTarget === 'hybrid' ? 'Híbrida Dash' : 'Dashboard Principal'}. Pedido original: "${suggestionContext.userQuestion || ''}". Detalhes sugeridos pelo Kaizén: "${(suggestionContext.assistantText || '').slice(0, 700)}". Confirmação do usuário: "${userMessage || 'Sim'}".`;

      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 80000) : null;

      try {
        const res = await fetch('/api/ai/strategy', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', ...(window.AuthSystem?.getSessionHeaders?.() || {}) },
          signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({
            requestId: makeRequestId('chatstrat'),
            prompt: combinedPrompt,
            target: chosenTarget,
            graphCount,
            mgMode,
            baseStake,
            markets,
            version: 1,
            fromChatContext: suggestionContext.assistantText || ''
          })
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          if (res.status === 403 && errData.code === 'AI_QUOTA_EXCEEDED') {
            if (errData.quota && window.AuthSystem) window.AuthSystem.setQuota(errData.quota);
            if (boxEl) {
              boxEl.style.borderColor = '#ffd166';
              boxEl.style.background = '#1d1507';
              boxEl.innerHTML = `
                <div style="font-weight:800;color:#ffd166;margin-bottom:6px">🔒 Limite de ${errData.quota?.limit ?? 2} Estratégias IA Atingido</div>
                <div style="font-size:12px;color:#f1f5f9;margin-bottom:10px">${esc(errData.error)}</div>
                <button class="btn small primary" onclick="AuthSystem.openUnlimitedRequestFromAi()">✨ SOLICITAR AUMENTO / ILIMITADO</button>
              `;
            }
            return;
          }
          throw new Error(formatAiError(errData, res.status));
        }

        const proposal = await res.json();
        if (proposal.quota && window.AuthSystem) {
          window.AuthSystem.setQuota(proposal.quota);
        }
        this.validateProposalStrict(proposal);

        const savedStrat = this.saveProposalToEngine(proposal, { activate: true, clearProposalBox: false });
        const isHybrid = savedStrat.type === 'hybrid' || savedStrat.hybrid === true;
        const otherTarget = isHybrid ? 'dashboard' : 'hybrid';
        const cloneBtnId = 'kaizen-clone-' + Date.now();
        this.chatSuggestionsMap[cloneBtnId] = {
          userQuestion: `Criar versão para ${otherTarget}: ${savedStrat.name}`,
          assistantText: proposal.logic || proposal.explanation || savedStrat.name
        };

        if (boxEl) {
          boxEl.style.borderColor = '#00f5a0';
          boxEl.style.background = '#071412';
          boxEl.innerHTML = `
            <div style="display:flex;align-items:center;gap:7px;color:#00f5a0;font-weight:800;margin-bottom:6px">
              ${aiIconSvg(16)} <span>Estratégia Criada e Guardada com Sucesso!</span>
            </div>
            <div style="background:#091114;border:1px solid #1e2e34;border-radius:8px;padding:10px;margin-bottom:8px">
              <div style="font-weight:800;color:#f8fafc;display:flex;align-items:center;gap:6px">
                ${aiIconSvg(14)} <span>${esc(savedStrat.name)}</span>
                <span class="tag" style="background:#2e1065;color:#e9d5ff;font-size:10px">${isHybrid ? 'IA · HÍBRIDA' : 'IA · DASHBOARD'}</span>
              </div>
              <div style="font-size:11px;color:#94a3b8;margin-top:4px">
                Contrato: <b style="color:#38bdf8">${esc(savedStrat.contract?.type)} ${savedStrat.contract?.barrier != null ? savedStrat.contract.barrier : ''}</b> (${savedStrat.contract?.duration || 1}t) · Stake: <b style="color:#00f5a0">$${Number(savedStrat.stake || 0.35).toFixed(2)}</b>
              </div>
              <div style="font-size:11px;color:#cbd5e1;margin-top:4px">${esc(proposal.logic || proposal.explanation || '')}</div>
            </div>
            <div style="font-size:11px;color:#a7f3d0;margin-bottom:8px">
              ✓ Guardada na secção <b>Estratégias IA</b>, em <b>Guardadas</b> e disponível na seleção de robô do <b>${isHybrid ? 'Híbrida Dash' : 'Dashboard'}</b>!
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button class="btn small primary" onclick="DerivAiPro.switchSubTab('saved')">🧠 Ver em Estratégias IA</button>
              <button class="btn small" style="border-color:#00f5a0;color:#00f5a0" onclick="go('${isHybrid ? 'hibrida-dash' : 'dashboard'}')">▶ Abrir ${isHybrid ? 'Híbrida Dash' : 'Dashboard'}</button>
              <button class="btn small" style="border-color:#7c3aed;color:#e9d5ff" onclick="DerivAiPro.triggerChatStrategyCreation('${cloneBtnId}', '${otherTarget}')">${otherTarget === 'hybrid' ? '⚡ Criar também p/ Híbrida' : '✨ Criar também p/ Dashboard'}</button>
            </div>
          `;
        }
        this.chatHistory.push({ role: 'assistant', text: `Estratégia "${savedStrat.name}" criada e guardada para ${isHybrid ? 'Híbrida Dash' : 'Dashboard Principal'}.` });
        if (window.state) {
          window.state.aiChatHistory = this.chatHistory;
          if (typeof window.saveState === 'function') window.saveState();
        }
        if (window.toast) window.toast(`✓ Estratégia "${savedStrat.name}" criada e guardada!`);
        chatBox.scrollTop = chatBox.scrollHeight;
      } catch (err) {
        const msg = err?.name === 'AbortError'
          ? 'Tempo limite excedido (80s) ao gerar a estratégia.'
          : (err?.message || String(err));
        console.error('[Kaizén] Erro ao criar estratégia pelo chat:', err);
        if (boxEl) {
          boxEl.style.borderColor = '#ff5570';
          boxEl.innerHTML = `<span style="color:#ff5570">✕ Não foi possível criar a estratégia automaticamente: ${esc(msg)}</span>`;
        }
      } finally {
        if (timer) clearTimeout(timer);
        this.isProcessing = false;
      }
    },

    async createStrategy(options = {}) {
      if (this.isProcessing) return;

      const quotaCheck = isAiCreationQuotaBlocked();
      if (quotaCheck.blocked) {
        const propBox = document.getElementById('aiProposalBox');
        if (propBox) {
          propBox.style.display = 'block';
          propBox.innerHTML = renderQuotaBlockedHtml(quotaCheck.quota);
        }
        if (window.toast) window.toast('🔒 Limite de criação de estratégias IA atingido.');
        return;
      }

      this.isProcessing = true;
      const createBtn = document.getElementById('aiCreateBtn');
      const promptInput = document.getElementById('aiPromptInput');
      const prompt = options.prompt || (promptInput ? promptInput.value.trim() : '');
      const target = options.target || this.currentTarget;
      const graphCount = document.getElementById('aiHybGraphCount')?.value || '10';
      const mgMode = 'dashboard';
      const baseStake = document.getElementById('aiBaseStakeInput')?.value || '0.35';
      const markets = document.getElementById('aiHybMarkets')?.value || 'R_10, R_25, R_50, R_75, R_100, 1HZ10V, 1HZ25V, 1HZ50V, 1HZ75V, 1HZ100V';
      const version = options.version || this.currentVersion || 1;

      if (!prompt) {
        if (window.toast) window.toast('⚠️ Descreve como queres que a estratégia funcione.');
        this.isProcessing = false;
        return;
      }

      if (createBtn) createBtn.disabled = true;
      this.setPipelineStep('🧠 KAIZÉN ANALISANDO DESCRIÇÃO LIVRE...', 25);

      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 80000) : null;

      try {
        await new Promise(r => setTimeout(r, 120));
        this.setPipelineStep('✨ KAIZÉN ESTRUTURANDO CÓDIGO E CONTRATOS DO MOTOR...', 55);

        const res = await fetch('/api/ai/strategy', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', ...(window.AuthSystem?.getSessionHeaders?.() || {}) },
          signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({
            requestId: makeRequestId('strat'),
            prompt,
            target,
            graphCount,
            mgMode,
            baseStake,
            markets,
            version,
            previousStrategy: options.previousStrategy || null
          })
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          if (res.status === 403 && errData.code === 'AI_QUOTA_EXCEEDED') {
            if (errData.quota && window.AuthSystem) window.AuthSystem.setQuota(errData.quota);
            this.hidePipeline();
            const propBox = document.getElementById('aiProposalBox');
            if (propBox) {
              propBox.style.display = 'block';
              propBox.innerHTML = renderQuotaBlockedHtml(errData.quota);
            }
            if (window.toast) window.toast(`⚠ Limite de ${errData.quota?.limit ?? 2} estratégias IA atingido.`);
            return;
          }
          throw new Error(formatAiError(errData, res.status));
        }

        this.setPipelineStep('🛡️ VALIDANDO REGRAS DO MOTOR DE EXECUÇÃO...', 80);
        const proposal = await res.json();
        if (proposal.quota && window.AuthSystem) {
          window.AuthSystem.setQuota(proposal.quota);
        }

        this.validateProposalStrict(proposal);

        this.setPipelineStep('✓ PROPOSTA PRONTA PARA AVALIAÇÃO!', 100);
        await new Promise(r => setTimeout(r, 220));
        this.hidePipeline();

        this.currentProposal = proposal;
        this.renderProposalCard(proposal);

        if (window.toast) {
          window.toast(`✓ Proposta v${version} gerada pelo Kaizén! Revise e aceite para guardar.`);
        }

      } catch (err) {
        const msg = err?.name === 'AbortError'
          ? 'Tempo limite excedido (80s) ao gerar a estratégia.'
          : (err?.message || String(err));
        console.error('[Kaizén] Erro na criação da estratégia:', err);
        this.hidePipeline();
        const propBox = document.getElementById('aiProposalBox');
        if (propBox) {
          propBox.style.display = 'block';
          propBox.innerHTML = `
            <div class="card" style="border:1px solid #ff5570;background:#1a0c12;padding:16px">
              <div style="font-weight:800;color:#ff5570;margin-bottom:6px">✕ Falha ao gerar estratégia com o Kaizén</div>
              <div style="font-size:12px;color:#f1f5f9;margin-bottom:10px">${esc(msg)}</div>
              <button class="btn small primary" style="background:#9333ea;border:0;color:#fff" onclick="DerivAiPro.createStrategy()">↻ Tentar Novamente</button>
            </div>
          `;
        }
        if (window.toast) window.toast(`✕ Falha ao criar estratégia: ${msg}`);
      } finally {
        if (timer) clearTimeout(timer);
        this.isProcessing = false;
        if (createBtn) createBtn.disabled = false;
        if (window.AuthSystem?.updateAiQuotaUI) window.AuthSystem.updateAiQuotaUI();
      }
    },

    validateProposalStrict(p) {
      if (!p || !p.strategy_name) throw new Error('Estratégia sem nome definido pela IA.');
      if (!p.contract || !p.contract.type) throw new Error('Contrato inválido retornado pela IA.');
      const validContracts = ['DIGITOVER', 'DIGITUNDER', 'DIGITDIFF', 'DIGITMATCH', 'DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'];
      if (!validContracts.includes(p.contract.type)) {
        throw new Error(`Tipo de contrato desconhecido retornado pela IA: ${p.contract.type}`);
      }
      if (!p.js_code || !p.js_code.includes('onTick')) {
        throw new Error('Código JavaScript incompleto ou sem manipulador onTick.');
      }
      if (typeof window.buildUnifiedStrategySandbox === 'function') {
        try {
          window.buildUnifiedStrategySandbox(p.js_code, {
            name: p.strategy_name,
            isHybrid: p.strategy_target === 'hybrid',
            isMgOverridden: () => true
          });
        } catch (compileErr) {
          throw new Error('Erro de sintaxe no código gerado pela IA: ' + compileErr.message);
        }
      }
      if (typeof window.testUnifiedStrategySandbox === 'function') {
        try {
          const report = window.testUnifiedStrategySandbox(p.js_code, {
            name: p.strategy_name,
            isHybrid: p.strategy_target === 'hybrid',
            isMgOverridden: () => true
          });
          if (report && report.ok === false) {
            throw new Error((report.details || ['Falha de execução no sandbox']).join(' · '));
          }
        } catch (runErr) {
          throw new Error('Erro de validação no sandbox: ' + (runErr?.message || runErr));
        }
      }
      return true;
    },

    renderProposalCard(p) {
      const box = document.getElementById('aiProposalBox');
      if (!box) return;

      const isHybrid = p.strategy_target === 'hybrid';
      const versionTag = p.version || 'v1';
      const nextVersion = (parseInt(String(versionTag).replace(/\D/g, ''), 10) || 1) + 1;

      const improvementsHtml = (p.suggested_improvements || []).map((imp, idx) => `
        <div style="background:#050d12;border:1px solid #163038;border-radius:8px;padding:10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="font-size:12px;color:#f3e8ff;flex:1">
            <b>${esc(imp.title)}:</b> ${esc(imp.description)}
            <small style="display:block;color:#94a3b8;margin-top:2px">Impacto: ${esc(imp.impact || 'Otimização')}</small>
          </div>
          <button class="btn primary small" style="background:#9333ea;border:0;color:#fff;font-weight:700" onclick="DerivAiPro.applyImprovement(${idx})">⚡ Aplicar Esta Melhoria (v${nextVersion})</button>
        </div>
      `).join('');

      box.innerHTML = `
        <div class="card" style="border:2px solid ${isHybrid ? '#00f5a0' : '#a855f7'};background:#091217;box-shadow:0 0 24px rgba(0,0,0,0.5);padding:18px">
          
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px">
            <div>
              <div style="display:flex;align-items:center;gap:8px">
                <span class="tag" style="background:${isHybrid ? '#102b23' : '#2e1065'};color:${isHybrid ? '#00f5a0' : '#e9d5ff'};font-weight:800;padding:3px 8px;border-radius:6px;display:inline-flex;align-items:center;gap:5px">
                  ${aiIconSvg(13)} ${isHybrid ? 'IA · HÍBRIDA DASH' : 'IA · DASHBOARD PRINCIPAL'}
                </span>
                <span class="tag" style="background:#2e1065;color:#c084fc;font-weight:800;padding:3px 8px;border-radius:6px">${esc(versionTag)}</span>
              </div>
              <h3 style="margin:6px 0 0;font-size:18px;color:#f8fafc;font-weight:800;display:flex;align-items:center;gap:8px">${aiIconSvg(18)}<span>${esc(p.strategy_name)}</span></h3>
            </div>
            <div>
              <span class="badge" style="background:#1e1b4b;border:1px solid #7c3aed;color:#c084fc;font-size:10px">Kaizén AI Pro</span>
            </div>
          </div>

          <div class="notice ok" style="background:#071217;border-left-color:${isHybrid ? '#00f5a0' : '#a855f7'};color:#cbd5e1;margin-bottom:14px;font-size:12px;line-height:1.5">
            ${esc(p.explanation || p.analysis)}
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(140px, 1fr));gap:10px;margin-bottom:14px">
            <div style="background:#091114;border:1px solid #18282b;border-radius:8px;padding:10px">
              <span class="label">🎯 Contrato</span>
              <div style="font-weight:800;color:#38bdf8;font-size:14px;margin-top:4px">
                ${esc(p.contract?.type)} ${p.contract?.barrier !== undefined && p.contract?.barrier !== null ? '(' + p.contract.barrier + ')' : ''}
              </div>
              <small style="color:#64748b">Duração: ${p.contract?.duration || 1} tick(s)</small>
            </div>

            <div style="background:#091114;border:1px solid #18282b;border-radius:8px;padding:10px">
              <span class="label">💰 Gestão & Stake</span>
              <div style="font-weight:800;color:#00f5a0;font-size:14px;margin-top:4px">
                $${Number(p.management?.stake || 0.35).toFixed(2)}
              </div>
              <small style="color:#64748b">Martingale: Controlado pela Dashboard</small>
            </div>

            ${isHybrid ? `
            <div style="background:#091114;border:1px solid #18282b;border-radius:8px;padding:10px">
              <span class="label">📊 Limite de Gráficos</span>
              <div style="font-weight:800;color:#facc15;font-size:14px;margin-top:4px">
                ${p.graphCount || 10} Gráficos Ativos
              </div>
              <small style="color:#64748b">Decisão: ${esc(p.decisionMode || 'Multi-Mkt')}</small>
            </div>
            ` : `
            <div style="background:#091114;border:1px solid #18282b;border-radius:8px;padding:10px">
              <span class="label">⚡ Execução</span>
              <div style="font-weight:800;color:#facc15;font-size:14px;margin-top:4px">
                Dashboard Principal
              </div>
              <small style="color:#64748b">Mercado: Dinâmico</small>
            </div>
            `}
          </div>

          <div style="background:#091114;border:1px solid #18282b;border-radius:8px;padding:10px;margin-bottom:12px">
            <span class="label">📊 Lógica de Entrada & Condições</span>
            <div style="font-size:12px;color:#cbd5e1;margin-top:4px;line-height:1.5">${esc(p.logic)}</div>
            <div style="font-size:11px;color:#94a3b8;margin-top:4px"><b>Condição de Disparo:</b> ${esc(p.conditions)}</div>
          </div>

          <div style="background:#091114;border:1px solid #18282b;border-radius:8px;padding:10px;margin-bottom:12px">
            <span class="label">⚠️ Comportamento e Proteções de Risco</span>
            <div style="font-size:12px;color:#cbd5e1;margin-top:4px">${esc(p.behavior)}</div>
          </div>

          ${improvementsHtml ? `
          <div style="margin-bottom:14px">
            <span class="label" style="color:#c084fc">💡 Melhorias Sugeridas pelo Kaizén:</span>
            <div style="margin-top:8px">${improvementsHtml}</div>
          </div>
          ` : ''}

          <div style="background:#070f14;border:1px solid #2e1065;border-radius:8px;padding:12px;margin-bottom:14px">
            <div style="color:#c084fc;font-weight:700;font-size:12px;margin-bottom:6px">✍️ Deseja personalizar ou aplicar outra melhoria nesta estratégia?</div>
            <div style="display:flex;gap:8px">
              <input id="aiCustomImprovementInput" placeholder="Ex: Mudar para contrato DIGITOVER 2 com stake $0.50 e pausa após 2 losses..." style="font-size:12px;flex:1" onkeydown="if(event.key==='Enter')DerivAiPro.applyCustomImprovement()">
              <button class="btn primary small" style="background:linear-gradient(135deg,#9333ea,#4f46e5);border:0;color:#fff;font-weight:800" onclick="DerivAiPro.applyCustomImprovement()">⚡ Implementar com Kaizén</button>
            </div>
          </div>

          <details style="background:#05090b;border:1px solid #152225;border-radius:8px;padding:8px 10px;margin-bottom:14px">
            <summary style="cursor:pointer;color:#38bdf8;font-size:12px;font-weight:700">💻 Ver Código JavaScript Executável da Estratégia</summary>
            <pre style="margin:8px 0 0;font-size:11px;color:#94a3b8;max-height:220px;overflow:auto;background:#020608;padding:10px;border-radius:6px"><code>${esc(p.js_code)}</code></pre>
          </details>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;border-top:1px solid #1f2937;padding-top:12px">
            <div>
              <button class="btn danger" onclick="DerivAiPro.rejectProposal()">✕ RECUSAR</button>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn" onclick="DerivAiPro.testProposalInSandbox()">🧪 Testar Sandbox</button>
              <button class="btn primary" style="background:linear-gradient(135deg,#00f5a0,#00b878);color:#03120d;font-weight:900;border:0;padding:10px 18px" onclick="DerivAiPro.acceptAndSaveProposal()">✓ ACEITAR E GUARDAR</button>
            </div>
          </div>
        </div>
      `;

      box.style.display = 'block';
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    },

    rejectProposal() {
      if (this.currentProposal) {
        addHistoryItem({
          name: this.currentProposal.strategy_name,
          target: this.currentProposal.strategy_target,
          status: 'RECUSADA',
          version: this.currentProposal.version
        });
      }
      this.currentProposal = null;
      const box = document.getElementById('aiProposalBox');
      if (box) box.style.display = 'none';
      if (window.toast) window.toast('Proposta descartada.');
    },

    async applyImprovement(improvementIndex) {
      if (!this.currentProposal) return;
      const imp = this.currentProposal.suggested_improvements?.[improvementIndex];
      const prev = this.currentProposal;
      const currentV = parseInt(String(prev.version || 'v1').replace(/\D/g, ''), 10) || 1;
      const nextVersion = currentV + 1;

      if (window.toast) window.toast(`✨ Kaizén aplicando melhoria: ${imp?.title || 'v' + nextVersion}...`);

      const promptInput = document.getElementById('aiPromptInput');
      const enhancedPrompt = `${prev.strategy_name} — versão v${nextVersion} com melhoria: ${imp?.title} - ${imp?.description}`;
      if (promptInput) promptInput.value = enhancedPrompt;

      await this.createStrategy({
        prompt: enhancedPrompt,
        version: nextVersion,
        previousStrategy: prev
      });
    },

    testProposalInSandbox() {
      if (!this.currentProposal) return;
      const code = this.currentProposal.js_code;
      if (typeof window.testUnifiedStrategySandbox === 'function') {
        const report = window.testUnifiedStrategySandbox(code, { name: this.currentProposal.strategy_name });
        const summary = report.ok 
          ? `✓ Sandbox OK! ${report.ticksProcessed} ticks processados. buy() interceptado: ${report.buyIntercepted ? 'SIM' : 'NÃO'}.`
          : `✕ Falha no Sandbox: ${(report.details || []).join(' · ')}`;
        if (window.toast) window.toast(summary);
      }
    },

    saveProposalToEngine(p, options = {}) {
      const isHybrid = p.strategy_target === 'hybrid';
      const id = (isHybrid ? 'kaizen-hyb-' : 'kaizen-dash-') + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
      const name = p.strategy_name;
      const stake = Math.max(0.35, Number(p.management?.stake) || 0.35);
      const payoutRatio = typeof window.getDerivContractPayoutRatio === 'function'
        ? window.getDerivContractPayoutRatio(p.contract?.type, p.contract?.barrier)
        : 1.95;
      const payoutPct = +(payoutRatio * 100).toFixed(2);
      const mgMeta = {
        mode: 'dashboard',
        type: 'none'
      };
      const cleanCode = String(p.js_code || '').replace(/mode\s*:\s*["']strategy["']/g, 'mode: "dashboard"');

      let strat;
      if (isHybrid) {
        strat = {
          id,
          name,
          type: 'hybrid',
          hybrid: true,
          createdByAI: true,
          aiGenerated: true,
          aiSource: 'kaizen',
          createdAt: new Date().toISOString(),
          aiLogic: p.logic || '',
          aiAnalysis: p.analysis || '',
          config: {
            type: 'hybrid',
            markets: p.markets || ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V', '1HZ25V', '1HZ50V', '1HZ75V', '1HZ100V'],
            parameters: {
              stake: { type: 'number', label: 'Stake Base', required: true, default: stake }
            },
            management: {
              martingale: { ...mgMeta }
            },
            hybrid: {
              graphCount: p.graphCount || 10,
              signalPolicy: 'strategy'
            }
          },
          graphCount: p.graphCount || 10,
          contract: p.contract,
          decisionMode: p.decisionMode || 'cold_barrier',
          markets: p.markets || ['R_10', 'R_25', 'R_50', 'R_75', 'R_100', '1HZ10V', '1HZ25V', '1HZ50V', '1HZ75V', '1HZ100V'],
          market: (p.markets && p.markets[0]) || 'R_10',
          stake,
          cooldown: 0,
          code: cleanCode,
          payoutConfig: {
            mode: 'manual',
            value: payoutPct,
            source: 'manual'
          },
          risk: {
            stake,
            stopWin: p.management?.stop_win || 5,
            stopLoss: p.management?.stop_loss || 5,
            maxStake: 0,
            maxTrades: 50
          }
        };
      } else {
        strat = {
          id,
          name,
          type: 'js-ai',
          engine: 'unified-js-v1',
          hybrid: false,
          createdByAI: true,
          aiGenerated: true,
          aiSource: 'kaizen',
          createdAt: new Date().toISOString(),
          aiLogic: p.logic || '',
          aiAnalysis: p.analysis || '',
          code: cleanCode,
          config: {
            type: 'dashboard',
            parameters: {
              stake: { type: 'number', label: 'Stake Base', required: true, default: stake }
            },
            management: {
              martingale: { ...mgMeta }
            }
          },
          contract: p.contract,
          market: (window.state && window.state.market) || '1HZ100V',
          payoutConfig: { mode: 'manual', value: payoutPct, source: 'manual' },
          cooldown: 0,
          stake,
          risk: {
            stake,
            stopWin: p.management?.stop_win || 5,
            stopLoss: p.management?.stop_loss || 5,
            maxStake: 0,
            maxTrades: 50
          }
        };
      }

      if (typeof window.sanitizeStrategyNoInternalMartingale === 'function') {
        strat = window.sanitizeStrategyNoInternalMartingale(strat);
      }

      if (!window.state) {
        throw new Error('Estado principal da aplicação não inicializado.');
      }
      if (!Array.isArray(window.state.strategies)) {
        window.state.strategies = [];
      }

      window.state.strategies.unshift(strat);
      if (!isHybrid && options.activate !== false) {
        window.state.activeStrategy = strat;
      }

      if (typeof window.saveState === 'function') window.saveState();
      if (typeof window.renderSaved === 'function') window.renderSaved();
      if (typeof window.updateStrategyUI === 'function') window.updateStrategyUI();
      if (typeof window.renderStrategyPicker === 'function') window.renderStrategyPicker();

      if (window.HybridStrategyEngine) {
        if (typeof window.HybridStrategyEngine.syncStrategies === 'function') {
          window.HybridStrategyEngine.syncStrategies();
        }
        if (isHybrid && options.activate !== false && typeof window.HybridStrategyEngine.selectStrategy === 'function') {
          window.HybridStrategyEngine.selectStrategy(id);
        }
      }

      addHistoryItem({
        id,
        name,
        target: isHybrid ? 'hybrid' : 'dashboard',
        status: 'ACEITA E GUARDADA',
        version: p.version || 'v1'
      });

      if (options.clearProposalBox !== false) {
        this.currentProposal = null;
        const propBox = document.getElementById('aiProposalBox');
        if (propBox) propBox.style.display = 'none';
      }

      this.populateAnalyzeSelect();
      this.populateValidateSelect();
      this.renderAiSavedList();
      this.renderHistoryList();

      return strat;
    },

    acceptAndSaveProposal() {
      const p = this.currentProposal;
      if (!p) return;

      try {
        const strat = this.saveProposalToEngine(p, { activate: true, clearProposalBox: true });
        const isHybrid = strat.type === 'hybrid' || strat.hybrid === true;
        if (window.toast) {
          window.toast(isHybrid
            ? `✓ Estratégia IA Híbrida "${strat.name}" guardada! Disponível em Guardadas IA e na Híbrida Dash.`
            : `✓ Estratégia IA "${strat.name}" guardada e ativada! Disponível em Guardadas IA e na seleção do Dashboard.`);
        }
      } catch (err) {
        console.error('[Kaizén] Erro ao guardar estratégia:', err);
        if (window.toast) window.toast(`✕ Erro ao guardar estratégia: ${err.message || String(err)}`);
      }
    },

    renderAiSavedList() {
      const listEl = document.getElementById('aiSavedStrategiesList');
      const badgeEl = document.getElementById('aiSavedCountBadge');
      const strategies = (window.state && Array.isArray(window.state.strategies)) ? window.state.strategies : [];
      const aiStrats = strategies.filter(s => isAiStrat(s));

      if (badgeEl) badgeEl.textContent = String(aiStrats.length);
      if (!listEl) return;

      if (!aiStrats.length) {
        listEl.innerHTML = `
          <div class="notice" style="border-left:3px solid #7c3aed;color:#cbd5e1">
            Ainda não há estratégias geradas pela IA guardadas. Descreva uma estratégia em <b>✨ Criar Estratégia</b> ou peça uma sugestão no chat <b>📚 Perguntar ao Kaizén</b>!
          </div>
        `;
        return;
      }

      listEl.innerHTML = aiStrats.map(s => {
        const isHyb = window.isHybridStrategy ? window.isHybridStrategy(s) : (s.type === 'hybrid' || s.hybrid);
        const isActive = isHyb
          ? (window.HybridStrategyEngine && window.HybridStrategyEngine.activeStrategyId === s.id)
          : (window.state?.activeStrategy?.id === s.id);
        const cType = s.contract?.type || 'DIGITOVER';
        const cBar = (s.contract?.barrier !== undefined && s.contract?.barrier !== null) ? ` ${s.contract.barrier}` : '';
        const payoutStr = typeof window.payoutLabel === 'function' ? window.payoutLabel(s) : `${s.payoutConfig?.value || 195}%`;

        return `
          <div class="rule" style="border-color:${isActive ? '#00f5a0' : 'rgba(168,85,247,0.45)'};background:${isActive ? 'rgba(0,245,160,0.05)' : 'rgba(168,85,247,0.05)'};margin-bottom:10px">
            <div class="strategy-mini">
              <div style="flex:1">
                <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
                  ${aiIconSvg(16)}
                  <b style="color:#f8fafc;font-size:14px">${esc(s.name)}</b>
                  <span class="tag" style="background:${isHyb ? '#102b23' : '#2e1065'};color:${isHyb ? '#00f5a0' : '#e9d5ff'};font-size:10px;padding:2px 7px">${isHyb ? 'IA · HÍBRIDA' : 'IA · DASHBOARD'}</span>
                  ${isActive ? '<span class="badge" style="background:var(--green);color:#000;font-size:10px;padding:2px 6px;font-weight:800">ATIVA</span>' : ''}
                </div>
                <div class="label" style="margin-top:5px;color:#94a3b8">
                  Contrato: <b style="color:#38bdf8">${esc(cType)}${esc(cBar)}</b> (${s.contract?.duration || 1}t) · Stake: <b style="color:#00f5a0">$${Number(s.stake || 0.35).toFixed(2)}</b> · Payout: ${esc(payoutStr)} ${isHyb ? `· ${s.graphCount || 10} gráficos` : ''}
                </div>
                ${s.aiLogic ? `<div style="font-size:11px;color:#cbd5e1;margin-top:4px">${esc(s.aiLogic)}</div>` : ''}
              </div>
              <div class="actions" style="margin:0">
                <button class="btn small ${isActive ? '' : 'primary'}" onclick="activateStrategy('${esc(s.id)}')">${isActive ? '✓ Ativa' : (isHyb ? '⚡ Usar na Híbrida' : '▶ Usar no Dashboard')}</button>
                <button class="btn small" onclick="DerivAiPro.inspectSavedAiStrategy('${esc(s.id)}')">🔎 Analisar</button>
                <button class="btn small danger" onclick="moveToTrash('${esc(s.id)}')">🗑</button>
              </div>
            </div>
          </div>
        `;
      }).join('');
    },

    inspectSavedAiStrategy(stratId) {
      this.switchSubTab('analyze');
      this.populateAnalyzeSelect();
      const sel = document.getElementById('aiAnalyzeSelect');
      if (sel) {
        sel.value = stratId;
        this.updateAnalyzePreview();
      }
    },

    populateValidateSelect() {
      const sel = document.getElementById('aiValidateSelect');
      if (!sel) return;
      const all = this.getAllAvailableStrategies();
      sel.innerHTML = all.map(s => {
        const isHyb = window.isHybridStrategy ? window.isHybridStrategy(s) : (s.type === 'hybrid' || s.hybrid);
        const isAi = isAiStrat(s);
        const prefix = isAi ? (isHyb ? '✨ [IA · HÍBRIDA]' : '✨ [IA · DASHBOARD]') : (isHyb ? '⚡ [HÍBRIDA]' : '🤖 [DASHBOARD]');
        return `<option value="${esc(s.id)}">${prefix} ${esc(s.name)}</option>`;
      }).join('');
    },

    runValidationCheck() {
      const sel = document.getElementById('aiValidateSelect');
      const customCodeInput = document.getElementById('aiValidateCodeInput');
      const customCode = customCodeInput ? customCodeInput.value.trim() : '';
      const stratId = sel ? sel.value : null;
      const all = this.getAllAvailableStrategies();
      const strat = all.find(s => s.id === stratId);

      const out = document.getElementById('aiValidateReportBox') || document.getElementById('aiValidationOutput');
      if (!out) return;
      out.style.display = 'block';

      if (!customCode && !strat) {
        if (window.toast) window.toast('Seleciona uma estratégia para validar.');
        return;
      }

      const code = customCode || strat.code || (typeof strat.script?.code === 'string' ? strat.script.code : null);
      const labelName = customCode ? 'Código Customizado' : strat.name;

      if (!code) {
        out.innerHTML = `
          <div class="notice ok" style="margin-top:10px">
            <b>✓ Estratégia Padrão Visual:</b> "${esc(labelName)}" validada com sucesso pelo validador do motor.
          </div>
        `;
        return;
      }

      if (typeof window.testUnifiedStrategySandbox === 'function') {
        const res = window.testUnifiedStrategySandbox(code, { name: labelName });
        out.innerHTML = `
          <div class="card" style="border:1px solid ${res.ok ? '#00f5a0' : '#ff4d6d'};background:#091217;margin-top:10px">
            <b style="color:${res.ok ? '#00f5a0' : '#ff4d6d'}">${res.ok ? '✓ Estratégia Segura e Compatível com o Motor' : '✕ Incompatibilidade Detectada no Sandbox'}</b>
            <div style="font-size:12px;color:#cbd5e1;margin-top:6px">
              Ticks processados: <b>${res.ticksProcessed}</b> · buy() interceptado: <b>${res.buyIntercepted ? 'SIM' : 'NÃO'}</b>
            </div>
            ${res.details?.length ? `
              <ul style="font-size:11px;color:#94a3b8;margin-top:6px;padding-left:18px">
                ${res.details.map(d => `<li>${esc(d)}</li>`).join('')}
              </ul>
            ` : ''}
          </div>
        `;
      }
    },

    renderHistoryList() {
      const listEl = document.getElementById('aiHistoryContainer') || document.getElementById('aiHistoryList');
      if (!listEl) return;

      const history = loadAiHistory();
      if (!history.length) {
        listEl.innerHTML = '<div style="color:#64748b;font-size:12px;padding:12px">Nenhuma estratégia gerada pelo Kaizén até o momento.</div>';
        return;
      }

      listEl.innerHTML = history.map(item => `
        <div style="background:#091217;border:1px solid #1a2a30;border-radius:8px;padding:10px 14px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <div>
            <b style="display:inline-flex;align-items:center;gap:6px">${aiIconSvg(14)}<span>${esc(item.name || 'Proposta Kaizén')}</span></b>
            <div style="font-size:11px;color:#94a3b8;margin-top:2px">
              Destino: <b>${esc((item.target || 'dashboard').toUpperCase())}</b> · Versão: <b>${esc(item.version || 'v1')}</b> · ${new Date(item.timestamp).toLocaleTimeString()}
            </div>
          </div>
          <div>
            <span class="tag" style="background:${item.status === 'RECUSADA' ? '#2f1217' : '#0c271e'};color:${item.status === 'RECUSADA' ? '#ff4d6d' : '#00f5a0'};font-size:11px">
              ${esc(item.status)}
            </span>
          </div>
        </div>
      `).join('');
    },

    formatReportMarkdown(md) {
      const safe = esc(String(md || ''));
      return safe
        .replace(/^### (.+)$/gm, '<h4 style="margin:10px 0 6px;color:#ffd166">$1</h4>')
        .replace(/^## (.+)$/gm, '<h3 style="margin:12px 0 6px;color:#00f5a0">$1</h3>')
        .replace(/^# (.+)$/gm, '<h3 style="margin:12px 0 6px;color:#00f5a0">$1</h3>')
        .replace(/\*\*(.+?)\*\*/g, '<b style="color:#f8fafc">$1</b>')
        .replace(/^- (.+)$/gm, '<div style="padding-left:12px">• $1</div>')
        .replace(/\n/g, '<br>');
    },

    async loadAdminReportData() {
      if (window.AuthSystem?.subjectType !== 'admin') return;
      const sumEl = document.getElementById('aiAdminReportSummary');
      const outEl = document.getElementById('aiAdminReportOutput');
      const tabEl = document.getElementById('aiAdminActivityTables');
      if (sumEl) sumEl.innerHTML = '<div class="notice">⏳ A carregar atividade da Kaizén AI...</div>';

      try {
        const res = await fetch('/api/admin/kaizen-activity', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { ...(window.AuthSystem?.getSessionHeaders?.() || {}) }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);

        const cs = data.chatStats || {};
        const gs = data.genStats || {};
        if (sumEl) {
          sumEl.innerHTML = `
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px">
              <div class="card" style="background:#060c0f;padding:10px 12px"><div class="label">Perguntas no Chat</div><div class="value" style="font-size:20px;color:#38bdf8">${Number(cs.totalQuestions || 0)}</div></div>
              <div class="card" style="background:#060c0f;padding:10px 12px"><div class="label">Utilizadores Únicos (Chat)</div><div class="value" style="font-size:20px;color:#c084fc">${Number(cs.uniqueUsers || 0)}</div></div>
              <div class="card" style="background:#060c0f;padding:10px 12px"><div class="label">Tentativas de Criação</div><div class="value" style="font-size:20px;color:#e2e8f0">${Number(gs.totalGenerations || 0)}</div></div>
              <div class="card" style="background:#060c0f;padding:10px 12px"><div class="label">Estratégias Criadas (OK)</div><div class="value" style="font-size:20px;color:#00f5a0">${Number(gs.successfulGenerations || 0)}</div></div>
            </div>
          `;
        }

        const reports = data.reports || [];
        if (outEl) {
          if (reports.length) {
            const latest = reports[0];
            outEl.innerHTML = `
              <div style="background:#081014;border:1px solid #b45309;border-radius:10px;padding:14px">
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px">
                  <b style="color:#ffd166">📋 Último Relatório Executivo IA</b>
                  <span style="font-size:11px;color:#94a3b8">${esc(latest.scope_summary || '')} · Modelo: ${esc(latest.model || '—')} · ${latest.created_at ? new Date(latest.created_at).toLocaleString('pt-PT') : ''}</span>
                </div>
                <div style="font-size:12px;color:#cbd5e1;line-height:1.6">${this.formatReportMarkdown(latest.report_markdown)}</div>
              </div>
            `;
          } else {
            outEl.innerHTML = '<div class="notice">Nenhum relatório executivo gerado ainda. Clique em <b>✨ Gerar Relatório IA</b> para sintetizar a atividade dos utilizadores.</div>';
          }
        }

        const chats = data.chatLogs || [];
        const gens = data.generationLogs || [];
        if (tabEl) {
          tabEl.innerHTML = `
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px">
              <div style="background:#060c0f;border:1px solid #16262b;border-radius:10px;padding:12px">
                <div class="label" style="color:#38bdf8;margin-bottom:8px">💬 Perguntas Recentes no Chat (${chats.length})</div>
                <div class="tablewrap" style="max-height:280px">
                  <table>
                    <thead><tr><th>Data</th><th>Utilizador</th><th>Pergunta</th></tr></thead>
                    <tbody>
                      ${chats.length ? chats.map(c => `
                        <tr>
                          <td style="white-space:nowrap">${c.created_at ? new Date(c.created_at).toLocaleString('pt-PT') : '—'}</td>
                          <td><b>${esc(c.user_name || '—')}</b><br><small style="color:#64748b">${esc(c.user_email || '—')}</small></td>
                          <td style="font-size:11px;color:#e2e8f0">${esc(String(c.question || '').slice(0, 180))}</td>
                        </tr>
                      `).join('') : '<tr><td colspan="3" style="color:#64748b;text-align:center">Sem perguntas registadas ainda.</td></tr>'}
                    </tbody>
                  </table>
                </div>
              </div>

              <div style="background:#060c0f;border:1px solid #16262b;border-radius:10px;padding:12px">
                <div class="label" style="color:#c084fc;margin-bottom:8px">⚡ Estratégias Criadas / Pedidas (${gens.length})</div>
                <div class="tablewrap" style="max-height:280px">
                  <table>
                    <thead><tr><th>Data</th><th>Utilizador</th><th>Estratégia / Pedido</th><th>Estado</th></tr></thead>
                    <tbody>
                      ${gens.length ? gens.map(g => `
                        <tr>
                          <td style="white-space:nowrap">${g.created_at ? new Date(g.created_at).toLocaleString('pt-PT') : '—'}</td>
                          <td><b>${esc(g.user_name || '—')}</b><br><small style="color:#64748b">${esc(g.user_email || '—')}</small></td>
                          <td style="font-size:11px"><b>${esc(g.strategy_name || '—')}</b><br><small style="color:#94a3b8">${esc(String(g.prompt_summary || '').slice(0, 140))}</small></td>
                          <td>${g.success ? '<span style="color:#00f5a0">✓ OK</span>' : '<span style="color:#ff4d6d">✕ Falha</span>'}</td>
                        </tr>
                      `).join('') : '<tr><td colspan="4" style="color:#64748b;text-align:center">Sem criações registadas ainda.</td></tr>'}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          `;
        }
      } catch (err) {
        if (sumEl) sumEl.innerHTML = `<div class="notice warn">❌ Erro ao carregar relatório: ${esc(err.message)}</div>`;
      }
    },

    async generateAdminReport() {
      if (window.AuthSystem?.subjectType !== 'admin') return;
      const btn = document.getElementById('aiGenerateReportBtn');
      const outEl = document.getElementById('aiAdminReportOutput');
      if (btn) btn.disabled = true;
      if (outEl) outEl.innerHTML = '<div class="notice">🤖 A Kaizén AI está a analisar todas as interações e a redigir o relatório executivo...</div>';

      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 60000) : null;

      try {
        const res = await fetch('/api/admin/kaizen-report', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', ...(window.AuthSystem?.getSessionHeaders?.() || {}) },
          signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({ requestId: makeRequestId('report') })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
        if (window.toast) window.toast('✓ Relatório administrativo Kaizén gerado!');
        await this.loadAdminReportData();
      } catch (err) {
        const msg = err?.name === 'AbortError'
          ? 'Tempo limite excedido (60s) ao gerar relatório.'
          : (err?.message || String(err));
        if (outEl) outEl.innerHTML = `<div class="notice warn">❌ Falha ao gerar relatório: ${esc(msg)}</div>`;
      } finally {
        if (timer) clearTimeout(timer);
        if (btn) btn.disabled = false;
      }
    },

    bindEvents() {
      const sel = document.getElementById('aiAnalyzeSelect');
      if (sel && !sel.dataset.kaizenBound) {
        sel.dataset.kaizenBound = '1';
        sel.addEventListener('change', () => this.updateAnalyzePreview());
        sel.addEventListener('focus', () => this.populateAnalyzeSelect());
      }
    }
  };

  window.DerivAiPro = DerivAiPro;
  window.KaizenAI = DerivAiPro;

})(window);
