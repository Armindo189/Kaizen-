/**
 * ============================================================================
 * KAIZÉN MULTI-AI & VOICE CONTROLLER
 * - Painel GESTÃO MULTI-AI integrado na aba de Definições do KAIZÉN AI
 * - Descoberta dinâmica, catálogos separados por serviço, ranking independente
 * - Experiência de Voz Premium (STT com pré-visualização/edição + TTS com controlos)
 * - ZERO API Keys no frontend ou localStorage (100% server-side)
 * ============================================================================
 */
(function (window) {
  'use strict';

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.toast === 'function') window.toast(msg);
  }

  function getAuthHeaders(extra = {}) {
    return {
      'Content-Type': 'application/json',
      ...(window.AuthSystem?.getSessionHeaders?.() || {}),
      ...extra
    };
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...opts,
      headers: getAuthHeaders(opts.headers || {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Erro HTTP ${res.status}`);
    }
    return data;
  }

  const SERVICE_META = [
    { id: 'conversation', cat: 'conversation', icon: '💬', label: 'Conversação', desc: 'Chat, dúvidas e explicações do Kaizén' },
    { id: 'strategy_generation', cat: 'strategy_generation', icon: '⚡', label: 'Geração de Estratégias', desc: 'Criação de estratégias Dashboard, Híbrida e Rise/Fall' },
    { id: 'coding', cat: 'coding', icon: '💻', label: 'Programação e Código', desc: 'Scripts JS, correção e validação no motor' },
    { id: 'analysis', cat: 'analysis', icon: '🔬', label: 'Análise Técnica', desc: 'Diagnósticos de risco, relatórios e estatísticas' },
    { id: 'interpretation', cat: 'analysis', icon: '🧠', label: 'Interpretação Livre', desc: 'Planeamento de pedidos em linguagem natural' },
    { id: 'stt', cat: 'stt', icon: '🎙️', label: 'Speech-to-Text (Voz → Texto)', desc: 'Apenas modelos de transcrição de áudio' },
    { id: 'tts', cat: 'tts', icon: '🔊', label: 'Text-to-Speech (Texto → Voz)', desc: 'Apenas modelos de síntese de voz falada' }
  ];

  const CATEGORY_TABS = [
    { id: 'conversation', label: 'Conversação' },
    { id: 'strategy_generation', label: 'Estratégias' },
    { id: 'coding', label: 'Programação' },
    { id: 'analysis', label: 'Análise' },
    { id: 'stt', label: 'STT (Áudio→Texto)' },
    { id: 'tts', label: 'TTS (Texto→Voz)' },
    { id: 'multimodal', label: 'Multimodais' },
    { id: 'image_generation', label: 'Imagens IA' }
  ];

  const PROVIDER_ORDER = ['groq', 'openrouter', 'gemini', 'huggingface'];

  function statusBadgeHtml(status) {
    const map = {
      connected: { bg: '#052e16', border: '#00f5a0', color: '#00f5a0', text: '🟢 Conectado' },
      limited: { bg: '#1e1b06', border: '#f59e0b', color: '#fbbf24', text: '🟡 Free Tier' },
      credits_required: { bg: '#271206', border: '#fb923c', color: '#fdba74', text: '🟠 Créditos (402)' },
      auth_error: { bg: '#2a0810', border: '#ff4d6d', color: '#ff4d6d', text: '🔴 Erro Auth' },
      offline: { bg: '#1e293b', border: '#64748b', color: '#94a3b8', text: '⚪ Offline' },
      unconfigured: { bg: '#1e293b', border: '#475569', color: '#94a3b8', text: '⚪ Não configurado' }
    };
    const s = map[status] || map.offline;
    return `<span style="display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:800;background:${s.bg};border:1px solid ${s.border};color:${s.color}">${s.text}</span>`;
  }

  function costTagHtml(costTier) {
    if (costTier === 'free') return '<span style="color:#00f5a0;font-weight:800;font-size:10px">GRÁTIS</span>';
    if (costTier === 'freemium') return '<span style="color:#38bdf8;font-weight:800;font-size:10px">FREEMIUM</span>';
    if (costTier === 'credits_required') return '<span style="color:#fb923c;font-weight:800;font-size:10px">CRÉDITOS</span>';
    if (costTier === 'paid') return '<span style="color:#ffd166;font-weight:800;font-size:10px">PAGO</span>';
    return '<span style="color:#94a3b8;font-size:10px">—</span>';
  }

  function refKey(ref) {
    return ref && ref.provider && ref.model ? `${ref.provider}::${ref.model}` : '';
  }

  function parseRefKey(val) {
    if (!val || !val.includes('::')) return null;
    const idx = val.indexOf('::');
    return { provider: val.slice(0, idx), model: val.slice(idx + 2) };
  }

  const KaizenMultiAi = {
    initialized: false,
    loading: false,
    providers: {},
    categories: {},
    preferences: null,
    usage: null,
    activeCatalogTab: 'conversation',
    activeSectionTab: 'providers', // 'providers' | 'services' | 'catalog' | 'usage'
    testResults: {},

    // Voice runtime state
    voice: {
      mediaRecorder: null,
      mediaStream: null,
      audioCtx: null,
      analyser: null,
      rafId: null,
      chunks: [],
      blob: null,
      blobUrl: null,
      mimeType: 'audio/webm',
      recording: false,
      transcribing: false,
      speaking: false,
      targetInputId: null,
      targetMode: 'chat', // 'chat' | 'strategy' | 'rise_fall'
      currentAudioEl: null
    },

    async init() {
      if (this.initialized) return;
      this.initialized = true;
      this.injectStyles();
      this.mountSettingsContainer();
      this.mountVoiceControlsInChat();
      this.mountVoiceButtonForPrompt('aiPromptInput', 'strategy');
      await this.loadAll(false);
    },

    injectStyles() {
      if (document.getElementById('kaizenMultiAiStyles')) return;
      const style = document.createElement('style');
      style.id = 'kaizenMultiAiStyles';
      style.textContent = `
        .kma-grid-4 { display:grid; grid-template-columns:repeat(auto-fit,minmax(230px,1fr)); gap:10px; }
        .kma-card { background:#061015; border:1px solid #1b343e; border-radius:12px; padding:12px; transition:border-color .2s; }
        .kma-card:hover { border-color:#38bdf8; }
        .kma-tabs { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:12px; }
        .kma-tab { padding:6px 12px; border-radius:8px; border:1px solid #1e3340; background:#071217; color:#94a3b8; font-size:11.5px; font-weight:700; cursor:pointer; }
        .kma-tab.active { background:linear-gradient(135deg,#9333ea,#2563eb); border-color:#a855f7; color:#fff; }
        .kma-select { width:100%; background:#040a0e; border:1px solid #1e3a46; color:#e2e8f0; border-radius:7px; padding:7px 8px; font-size:11.5px; }
        .kma-table-wrap { overflow-x:auto; border:1px solid #162b33; border-radius:10px; }
        .kma-table { width:100%; border-collapse:collapse; font-size:11.5px; }
        .kma-table th { background:#0b1a22; color:#7dd3fc; text-align:left; padding:8px; font-weight:800; white-space:nowrap; border-bottom:1px solid #1e3a46; }
        .kma-table td { padding:7px 8px; border-bottom:1px solid #11222a; color:#cbd5e1; vertical-align:middle; }
        .kma-table tr:hover td { background:rgba(56,189,248,0.05); }
        .kma-voice-bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:8px; padding:8px 10px; background:#060f16; border:1px solid #1e3445; border-radius:10px; }
        .kma-mic-btn { display:inline-flex; align-items:center; justify-content:center; gap:5px; padding:8px 12px; border-radius:10px; border:1px solid #38bdf8; background:rgba(56,189,248,0.12); color:#7dd3fc; font-weight:800; font-size:12px; cursor:pointer; transition:all .2s; white-space:nowrap; }
        .kma-mic-btn:hover { background:rgba(56,189,248,0.25); }
        .kma-mic-btn.recording { background:#7f1d1d; border-color:#ff4d6d; color:#fff; animation:kmaPulse 1.2s infinite; }
        @keyframes kmaPulse { 0%,100% { box-shadow:0 0 0 0 rgba(255,77,109,.55); } 50% { box-shadow:0 0 0 8px rgba(255,77,109,0); } }
        .kma-wave-box { display:none; align-items:center; gap:10px; flex-wrap:wrap; margin-top:8px; padding:10px 12px; background:linear-gradient(135deg,#0f0a1e,#05131c); border:1px solid #7c3aed; border-radius:12px; }
        .kma-wave-box.active { display:flex; }
        .kma-wave-canvas { width:180px; max-width:100%; height:36px; border-radius:6px; background:#040812; }
        .kma-speaking-pill { display:inline-flex; align-items:center; gap:6px; padding:3px 10px; border-radius:999px; background:#140e29; border:1px solid #a855f7; color:#e9d5ff; font-size:11px; font-weight:700; }
      `;
      document.head.appendChild(style);
    },

    mountSettingsContainer() {
      const settingsPane = document.getElementById('aiPane-settings');
      if (!settingsPane || document.getElementById('kaizenMultiAiPanel')) return;
      const panel = document.createElement('div');
      panel.id = 'kaizenMultiAiPanel';
      panel.className = 'card';
      panel.style.cssText = 'background:#071016;border:1px solid #6d28d9;box-shadow:0 0 24px rgba(109,40,217,0.18);margin-bottom:14px;padding:16px';
      panel.innerHTML = `<div style="color:#c084fc;font-size:12px">⏳ A carregar ecossistema KAIZÉN MULTI-AI...</div>`;
      settingsPane.prepend(panel);
    },

    async loadAll(forceRefresh = false) {
      if (this.loading) return;
      if (!window.AuthSystem?.authenticated) {
        this.renderPanel();
        return;
      }
      this.loading = true;
      try {
        if (forceRefresh) {
          await apiJson('/api/multi-ai/models/refresh', { method: 'POST' });
        }
        const [modelsRes, prefsRes, usageRes] = await Promise.all([
          apiJson('/api/multi-ai/models'),
          apiJson('/api/multi-ai/preferences'),
          apiJson('/api/multi-ai/usage')
        ]);
        this.providers = modelsRes.providers || {};
        this.categories = modelsRes.categories || {};
        this.preferences = prefsRes.preferences || null;
        this.usage = usageRes.usage || null;
        this.updateHeaderBadge();
      } catch (err) {
        console.warn('[KaizenMultiAi] Erro ao carregar:', err.message);
      } finally {
        this.loading = false;
        this.renderPanel();
        this.syncVoiceControlsFromPrefs();
        if (window.KaizenRobotImages && window.AuthSystem?.authenticated) {
          window.KaizenRobotImages.refreshLibrary?.();
          window.KaizenRobotImages.refreshImageModels?.(false);
        }
      }
    },

    updateHeaderBadge() {
      const pill = document.getElementById('aiWorkerPill');
      if (!pill || !this.preferences) return;
      const conv = this.preferences.services?.conversation?.primary;
      if (conv) {
        const shortModel = String(conv.model || '').split('/').pop();
        pill.innerHTML = `🟢 Multi-AI: ${esc(conv.provider.toUpperCase())} · ${esc(shortModel)}`;
      }
    },

    setSectionTab(tab) {
      this.activeSectionTab = tab;
      this.renderPanel();
      if (tab === 'images' && window.KaizenRobotImages) {
        window.KaizenRobotImages.refreshLibrary?.();
        window.KaizenRobotImages.refreshImageModels?.(false);
      }
    },

    setCatalogTab(cat) {
      this.activeCatalogTab = cat;
      this.renderPanel();
    },

    async refreshModels() {
      toast('🔄 A descobrir modelos reais nas 4 APIs...');
      await this.loadAll(true);
      toast('✅ Catálogos Multi-AI atualizados!');
    },

    async testProvider(pid) {
      this.testResults[pid] = { testing: true };
      this.renderPanel();
      try {
        const res = await apiJson(`/api/multi-ai/providers/${encodeURIComponent(pid)}/test`, { method: 'POST' });
        this.testResults[pid] = res;
        if (res.meta) this.providers[pid] = res.meta;
        if (res.ok) {
          toast(`✅ ${pid.toUpperCase()} operacional (${res.latencyMs}ms)!`);
        } else {
          toast(`⚠️ ${pid.toUpperCase()}: ${res.error || 'Falha no teste'}`);
        }
      } catch (err) {
        this.testResults[pid] = { ok: false, error: err.message };
        toast(`❌ ${pid.toUpperCase()}: ${err.message}`);
      }
      this.renderPanel();
    },

    async savePreferences(partial) {
      try {
        const res = await apiJson('/api/multi-ai/preferences', {
          method: 'PUT',
          body: JSON.stringify(partial)
        });
        this.preferences = res.preferences;
        this.updateHeaderBadge();
        this.syncVoiceControlsFromPrefs();
        toast('💾 Preferências Multi-AI guardadas!');
        this.renderPanel();
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    },

    onServiceSelectChange(serviceId, slot, rawVal) {
      const cur = this.preferences?.services?.[serviceId] || { enableFallback: true };
      const parsed = parseRefKey(rawVal);
      if (slot === 'primary' && !parsed) return;
      const nextService = { ...cur, [slot]: parsed };
      this.savePreferences({ services: { [serviceId]: nextService } });
    },

    onServiceFallbackToggle(serviceId, enabled) {
      const cur = this.preferences?.services?.[serviceId];
      if (!cur) return;
      this.savePreferences({ services: { [serviceId]: { ...cur, enableFallback: Boolean(enabled) } } });
    },

    toggleProviderDisabled(pid) {
      const curList = Array.isArray(this.preferences?.budget?.disabledProviders)
        ? [...this.preferences.budget.disabledProviders]
        : [];
      const idx = curList.indexOf(pid);
      if (idx >= 0) curList.splice(idx, 1);
      else curList.push(pid);
      this.savePreferences({ budget: { ...this.preferences.budget, disabledProviders: curList } });
    },

    toggleBlockPaid(checked) {
      this.savePreferences({ budget: { ...this.preferences.budget, blockPaidModels: Boolean(checked) } });
    },

    saveMonthlyBudget() {
      const el = document.getElementById('kmaBudgetInput');
      const val = el && el.value.trim() !== '' ? Math.max(0, Number(el.value)) : null;
      this.savePreferences({ budget: { ...this.preferences.budget, monthlyBudgetUsd: Number.isFinite(val) ? val : null } });
    },

    renderModelOptions(category, selectedRef, includeEmpty = false) {
      const list = this.categories[category] || [];
      const selVal = refKey(selectedRef);
      let html = includeEmpty ? `<option value="">— Nenhum —</option>` : '';
      if (!list.length) {
        html += `<option value="${esc(selVal)}" selected>Sem modelos descobertos (${esc(selVal || 'nenhum')})</option>`;
        return html;
      }
      list.forEach((m, i) => {
        const val = `${m.provider}::${m.id}`;
        const score = m.scores?.[category];
        const costLabel = m.costTier === 'free' ? 'GRÁTIS' : (m.costTier === 'credits_required' ? 'CRÉDITOS' : (m.costTier === 'paid' ? 'PAGO' : 'FREEMIUM'));
        const ptTag = (category === 'stt' || category === 'tts') ? (m.supportsPortuguese ? ' · PT✓' : ' · Sem PT') : '';
        const availTag = m.availability === 'credits_required' ? ' [Requer créditos]' : '';
        html += `<option value="${esc(val)}" ${val === selVal ? 'selected' : ''}>#${i + 1} ${esc(m.name)} — ${esc(m.providerLabel)} (${costLabel}${ptTag}${score ? ` · Q${score}` : ''})${availTag}</option>`;
      });
      return html;
    },

    renderPanel() {
      const panel = document.getElementById('kaizenMultiAiPanel');
      if (!panel) return;

      if (!window.AuthSystem?.authenticated) {
        panel.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
            <div>
              <div class="label" style="color:#c084fc;font-weight:900">🌐 GESTÃO MULTI-AI</div>
              <div style="font-size:12px;color:#94a3b8;margin-top:4px">Inicie sessão para gerir fornecedores (Groq, OpenRouter, Gemini, Hugging Face), modelos dinâmicos e voz.</div>
            </div>
          </div>`;
        return;
      }

      const activeTab = this.activeSectionTab;
      panel.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:15px;font-weight:900;color:#f3e8ff">🌐 GESTÃO MULTI-AI</span>
              <span style="font-size:10px;font-weight:800;padding:2px 8px;border-radius:999px;background:#1e1b4b;border:1px solid #7c3aed;color:#c084fc">4 Fornecedores · Modelos Dinâmicos</span>
            </div>
            <div style="font-size:11px;color:#94a3b8;margin-top:3px">Escolha independente por serviço, ranking separado por qualidade e voz bidirecional (STT + TTS). Todas as chaves permanecem protegidas no servidor.</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn small" style="border-color:#38bdf8;color:#7dd3fc" onclick="KaizenMultiAi.refreshModels()">🔄 Atualizar Modelos</button>
          </div>
        </div>

        <div class="kma-tabs">
          <button type="button" class="kma-tab ${activeTab === 'providers' ? 'active' : ''}" onclick="KaizenMultiAi.setSectionTab('providers')">1. Fornecedores</button>
          <button type="button" class="kma-tab ${activeTab === 'services' ? 'active' : ''}" onclick="KaizenMultiAi.setSectionTab('services')">2. Seleção por Serviço</button>
          <button type="button" class="kma-tab ${activeTab === 'catalog' ? 'active' : ''}" onclick="KaizenMultiAi.setSectionTab('catalog')">3. Catálogo & Ranking</button>
          <button type="button" class="kma-tab ${activeTab === 'usage' ? 'active' : ''}" onclick="KaizenMultiAi.setSectionTab('usage')">4. Quotas & Custos</button>
          <button type="button" class="kma-tab ${activeTab === 'images' ? 'active' : ''}" onclick="KaizenMultiAi.setSectionTab('images')">5. Imagens IA</button>
        </div>

        <div>${activeTab === 'providers'
          ? this.renderProvidersHtml()
          : activeTab === 'services'
          ? this.renderServicesHtml()
          : activeTab === 'catalog'
          ? this.renderCatalogHtml()
          : activeTab === 'images'
          ? (window.KaizenRobotImages ? window.KaizenRobotImages.renderMultiAiImagesTabHtml() : '<div class="notice">Carregando estúdio de imagens...</div>')
          : this.renderUsageHtml()}</div>
      `;
    },

    renderProvidersHtml() {
      const disabled = this.preferences?.budget?.disabledProviders || [];
      return `<div class="kma-grid-4">
        ${PROVIDER_ORDER.map(pid => {
          const p = this.providers[pid] || { provider: pid, label: pid.toUpperCase(), status: 'unconfigured', modelsCount: 0, freeModelsCount: 0, configured: false };
          const isDis = disabled.includes(pid);
          const tr = this.testResults[pid];
          return `
            <div class="kma-card" style="opacity:${isDis ? 0.55 : 1}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px">
                <b style="color:#f1f5f9;font-size:13px">${esc(p.label)}</b>
                ${statusBadgeHtml(p.status)}
              </div>
              <div style="font-size:11px;color:#94a3b8;line-height:1.45;margin-bottom:8px">
                🔑 Chave: <b style="color:${p.configured ? '#00f5a0' : '#ff4d6d'}">${p.configured ? `Configurada (${esc(p.keySource === 'env' ? 'Servidor' : 'Cofre AES-256')})` : 'Ausente'}</b><br>
                📦 Modelos ativos: <b style="color:#e2e8f0">${p.modelsCount || 0}</b> (${p.freeModelsCount || 0} grátis/freemiuns)<br>
                🏷️ Plano: <span style="color:#cbd5e1">${esc(p.quotaInfo?.tierLabel || '—')}</span>
                ${p.quotaInfo?.dailyRemaining !== null && p.quotaInfo?.dailyRemaining !== undefined ? `<br>📊 Grátis hoje: <b style="color:#fbbf24">${p.quotaInfo.dailyRemaining}/${p.quotaInfo.dailyLimit} restantes</b>` : ''}
                ${p.lastError ? `<div style="margin-top:5px;padding:5px 7px;background:#250d12;border:1px solid #7f1d1d;border-radius:6px;color:#fca5a5;font-size:10.5px">${esc(p.lastError)}</div>` : ''}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <button type="button" class="btn small" style="border-color:#0284c7;color:#7dd3fc;font-size:10.5px" onclick="KaizenMultiAi.testProvider('${pid}')" ${tr?.testing ? 'disabled' : ''}>${tr?.testing ? '⏳ Testando...' : '⚡ Testar Conexão'}</button>
                <button type="button" class="btn small" style="font-size:10.5px;border-color:${isDis ? '#00f5a0' : '#475569'};color:${isDis ? '#00f5a0' : '#94a3b8'}" onclick="KaizenMultiAi.toggleProviderDisabled('${pid}')">${isDis ? 'Reativar' : 'Desativar'}</button>
              </div>
              ${tr && !tr.testing ? `
                <div style="margin-top:8px;padding:6px 8px;border-radius:7px;font-size:10.5px;background:${tr.ok ? '#052218' : '#260d13'};border:1px solid ${tr.ok ? '#00f5a0' : '#ff4d6d'};color:${tr.ok ? '#bbf7d0' : '#fecaca'}">
                  ${tr.ok
                    ? `✓ OK · <b>${esc(tr.testedModel)}</b> · ${tr.latencyMs}ms<br><span style="color:#94a3b8">"${esc((tr.sampleReply || '').slice(0, 90))}"</span>`
                    : `✕ ${esc(tr.error || 'Indisponível')}`}
                </div>` : ''}
            </div>`;
        }).join('')}
      </div>`;
    },

    renderServicesHtml() {
      const prefs = this.preferences;
      if (!prefs) return '<div style="color:#94a3b8;font-size:12px">Carregando preferências...</div>';
      return `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(310px,1fr));gap:10px">
          ${SERVICE_META.map(s => {
            const sel = prefs.services?.[s.id] || { enableFallback: true };
            return `
              <div class="kma-card">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                  <div>
                    <b style="color:#f3e8ff;font-size:12.5px">${s.icon} ${esc(s.label)}</b>
                    <div style="font-size:10.5px;color:#94a3b8">${esc(s.desc)}</div>
                  </div>
                  <label style="font-size:10px;color:#7dd3fc;display:flex;align-items:center;gap:4px;cursor:pointer">
                    <input type="checkbox" ${sel.enableFallback ? 'checked' : ''} onchange="KaizenMultiAi.onServiceFallbackToggle('${s.id}', this.checked)"> Fallback
                  </label>
                </div>
                <div style="display:grid;gap:6px">
                  <div>
                    <div style="font-size:10px;color:#00f5a0;font-weight:800;margin-bottom:2px">Principal</div>
                    <select class="kma-select" onchange="KaizenMultiAi.onServiceSelectChange('${s.id}','primary',this.value)">
                      ${this.renderModelOptions(s.cat, sel.primary, false)}
                    </select>
                  </div>
                  <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
                    <div>
                      <div style="font-size:10px;color:#38bdf8;font-weight:700;margin-bottom:2px">Secundário</div>
                      <select class="kma-select" onchange="KaizenMultiAi.onServiceSelectChange('${s.id}','secondary',this.value)">
                        ${this.renderModelOptions(s.cat, sel.secondary, true)}
                      </select>
                    </div>
                    <div>
                      <div style="font-size:10px;color:#ffd166;font-weight:700;margin-bottom:2px">Reserva</div>
                      <select class="kma-select" onchange="KaizenMultiAi.onServiceSelectChange('${s.id}','fallback',this.value)">
                        ${this.renderModelOptions(s.cat, sel.fallback, true)}
                      </select>
                    </div>
                  </div>
                </div>
              </div>`;
          }).join('')}
        </div>`;
    },

    renderCatalogHtml() {
      const cat = this.activeCatalogTab;
      const list = this.categories[cat] || [];
      return `
        <div class="kma-tabs" style="margin-bottom:8px">
          ${CATEGORY_TABS.map(t => `<button type="button" class="kma-tab ${cat === t.id ? 'active' : ''}" style="font-size:10.5px;padding:4px 9px" onclick="KaizenMultiAi.setCatalogTab('${t.id}')">${esc(t.label)} (${(this.categories[t.id] || []).length})</button>`).join('')}
        </div>
        <div style="font-size:10.5px;color:#94a3b8;margin-bottom:8px">
          Classificação independente por categoria. Modelos com teste real nesta sessão aparecem como <b style="color:#00f5a0">Avaliado</b>; os restantes como <b style="color:#ffd166">Provisória</b>.
        </div>
        <div class="kma-table-wrap">
          <table class="kma-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Modelo</th>
                <th>Fornecedor</th>
                <th>Capacidades</th>
                <th>Qualidade</th>
                <th>Velocidade</th>
                <th>Estado</th>
                <th>Condições</th>
              </tr>
            </thead>
            <tbody>
              ${list.length ? list.map((m, i) => `
                <tr>
                  <td><b>#${i + 1}</b></td>
                  <td>
                    <b style="color:#f1f5f9">${esc(m.name)}</b>
                    <div style="font-size:9.5px;color:#64748b;font-family:monospace">${esc(m.id)}</div>
                  </td>
                  <td>${esc(m.providerLabel)}</td>
                  <td style="font-size:10.5px">${esc((m.modalitiesIn || []).join('+'))} → ${esc((m.modalitiesOut || []).join('+'))}${m.supportsPortuguese ? ' · <span style="color:#00f5a0">PT✓</span>' : ' · <span style="color:#fb923c">Sem PT</span>'}</td>
                  <td>
                    <b style="color:#e9d5ff">${m.scores?.[cat] ?? '—'}</b>
                    <span style="font-size:9.5px;color:${m.evaluationStatus === 'evaluated' ? '#00f5a0' : '#ffd166'};margin-left:3px">${m.evaluationStatus === 'evaluated' ? 'Avaliado' : 'Provisória'}</span>
                  </td>
                  <td style="font-family:monospace;font-size:10.5px">${m.speedMs ? `${m.speedMs}ms` : esc(m.speedRating)}</td>
                  <td>${m.availability === 'available' ? '<span style="color:#00f5a0">Operacional</span>' : m.availability === 'limited' ? '<span style="color:#fbbf24">Limitado</span>' : m.availability === 'credits_required' ? '<span style="color:#fb923c">Créditos (402)</span>' : '<span style="color:#94a3b8">Indisp.</span>'}</td>
                  <td>${costTagHtml(m.costTier)}<div style="font-size:9.5px;color:#64748b">${esc(m.usageTerms || '')}</div></td>
                </tr>`).join('') : '<tr><td colspan="8" style="text-align:center;color:#94a3b8">Sem modelos nesta categoria.</td></tr>'}
            </tbody>
          </table>
        </div>`;
    },

    renderUsageHtml() {
      const u = this.usage || { totals: {}, byProvider: [], recentErrors: [] };
      const t = u.totals || {};
      const budget = this.preferences?.budget || {};
      return `
        <div class="kma-grid-4" style="margin-bottom:12px">
          <div class="kma-card"><div style="font-size:10px;color:#94a3b8">PEDIDOS TOTAIS</div><b style="font-size:18px;color:#38bdf8">${t.totalRequests || 0}</b><div style="font-size:10px;color:#00f5a0">${t.okRequests || 0} OK · <span style="color:#ff4d6d">${t.errorRequests || 0} erros</span></div></div>
          <div class="kma-card"><div style="font-size:10px;color:#94a3b8">TOKENS (ENTRADA / SAÍDA)</div><b style="font-size:16px;color:#e9d5ff">${(t.inputTokens || 0).toLocaleString()} / ${(t.outputTokens || 0).toLocaleString()}</b><div style="font-size:10px;color:#94a3b8">Medidos pelas APIs</div></div>
          <div class="kma-card"><div style="font-size:10px;color:#94a3b8">ÁUDIO PROCESSADO (STT/TTS)</div><b style="font-size:18px;color:#00f5a0">${(t.audioSeconds || 0).toFixed(1)}s</b><div style="font-size:10px;color:#94a3b8">Transcrito / sintetizado</div></div>
          <div class="kma-card"><div style="font-size:10px;color:#94a3b8">TROCAS DE FALLBACK</div><b style="font-size:18px;color:#ffd166">${t.fallbackSwitches || 0}</b><div style="font-size:10px;color:#94a3b8">Continuidade automática</div></div>
        </div>

        <div class="kma-card" style="margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
            <label style="font-size:11.5px;color:#e2e8f0;display:flex;align-items:center;gap:6px;cursor:pointer">
              <input type="checkbox" ${budget.blockPaidModels ? 'checked' : ''} onchange="KaizenMultiAi.toggleBlockPaid(this.checked)">
              Bloquear modelos pagos (usar apenas gratuitos/freemiuns)
            </label>
            <div style="display:flex;align-items:center;gap:6px">
              <span style="font-size:11px;color:#94a3b8">Alerta orçamento mensal ($):</span>
              <input id="kmaBudgetInput" type="number" min="0" step="1" value="${budget.monthlyBudgetUsd ?? ''}" placeholder="Ex: 10" style="width:80px;padding:4px 6px;font-size:11px;background:#040a0e;border:1px solid #1e3a46;color:#fff;border-radius:6px">
              <button type="button" class="btn small" onclick="KaizenMultiAi.saveMonthlyBudget()">Guardar</button>
            </div>
          </div>
        </div>

        <div class="kma-table-wrap">
          <table class="kma-table">
            <thead>
              <tr><th>Fornecedor</th><th>Pedidos</th><th>Erros</th><th>Tokens In</th><th>Tokens Out</th><th>Áudio (s)</th><th>Latência Média</th></tr>
            </thead>
            <tbody>
              ${(u.byProvider || []).length ? u.byProvider.map(r => `
                <tr>
                  <td><b>${esc(String(r.provider || '').toUpperCase())}</b></td>
                  <td>${r.requests}</td>
                  <td style="color:${r.errorRequests > 0 ? '#ff4d6d' : '#00f5a0'}">${r.errorRequests}</td>
                  <td>${r.inputTokens.toLocaleString()}</td>
                  <td>${r.outputTokens.toLocaleString()}</td>
                  <td>${r.audioSeconds.toFixed(1)}s</td>
                  <td>${r.avgLatencyMs ? `${r.avgLatencyMs}ms` : '—'}</td>
                </tr>`).join('') : '<tr><td colspan="7" style="text-align:center;color:#94a3b8">Ainda sem utilização registada nesta sessão.</td></tr>'}
            </tbody>
          </table>
        </div>`;
    },

    // ==================== VOICE EXPERIENCE (STT + TTS) ====================
    mountVoiceControlsInChat() {
      const input = document.getElementById('aiQuestionInput');
      if (!input || document.getElementById('kmaChatVoiceToolbar')) return;
      const row = input.parentElement;
      if (!row) return;

      // Add Mic button right next to Send button
      const micBtn = document.createElement('button');
      micBtn.type = 'button';
      micBtn.id = 'kmaChatMicBtn';
      micBtn.className = 'kma-mic-btn';
      micBtn.title = 'Falar com o Kaizén (Voz → Texto)';
      micBtn.innerHTML = '🎙️ Falar';
      micBtn.onclick = () => this.toggleRecording('aiQuestionInput', 'chat');
      row.insertBefore(micBtn, document.getElementById('aiAskSendBtn') || null);

      // Wave / Preview / Editable transcription box below chat input
      const waveBox = document.createElement('div');
      waveBox.id = 'kmaWavePanel-chat';
      waveBox.className = 'kma-wave-box';
      row.insertAdjacentElement('afterend', waveBox);

      // TTS Output Settings Bar
      const toolbar = document.createElement('div');
      toolbar.id = 'kmaChatVoiceToolbar';
      toolbar.className = 'kma-voice-bar';
      toolbar.innerHTML = `
        <span style="font-size:11px;color:#c084fc;font-weight:800">🔊 Resposta Oral:</span>
        <select id="kmaTtsMode" class="kma-select" style="width:auto;padding:4px 6px;font-size:11px" onchange="KaizenMultiAi.updateVoicePref('ttsMode', this.value)">
          <option value="text_only">Apenas texto</option>
          <option value="text_and_voice">Texto e voz</option>
          <option value="voice_only">Apenas voz (auto-ler)</option>
        </select>
        <select id="kmaTtsVoice" class="kma-select" style="width:auto;padding:4px 6px;font-size:11px" onchange="KaizenMultiAi.updateVoicePref('ttsVoice', this.value)">
          <option value="Kore">Voz: Kore</option>
          <option value="Puck">Voz: Puck</option>
          <option value="Charon">Voz: Charon</option>
          <option value="Fenrir">Voz: Fenrir</option>
          <option value="Zephyr">Voz: Zephyr</option>
        </select>
        <select id="kmaTtsLang" class="kma-select" style="width:auto;padding:4px 6px;font-size:11px" onchange="KaizenMultiAi.updateVoicePref('ttsLanguage', this.value)">
          <option value="pt-BR">Português (BR/Neutro)</option>
          <option value="pt-PT">Português (PT/AO)</option>
          <option value="en-US">Inglês</option>
        </select>
        <label style="font-size:10.5px;color:#94a3b8;display:flex;align-items:center;gap:4px">
          Vel. <input id="kmaTtsSpeed" type="range" min="0.8" max="1.35" step="0.05" value="1" style="width:55px" onchange="KaizenMultiAi.updateVoicePref('ttsSpeed', Number(this.value))">
        </label>
        <label style="font-size:10.5px;color:#94a3b8;display:flex;align-items:center;gap:4px">
          Vol. <input id="kmaTtsVolume" type="range" min="0" max="1" step="0.05" value="0.9" style="width:55px" oninput="KaizenMultiAi.setLiveVolume(Number(this.value))" onchange="KaizenMultiAi.updateVoicePref('ttsVolume', Number(this.value))">
        </label>
        <button type="button" id="kmaStopSpeakBtn" class="btn small" style="display:none;border-color:#ff4d6d;color:#ff4d6d;font-size:10.5px" onclick="KaizenMultiAi.stopSpeaking()">⏹ Parar Voz</button>
      `;
      waveBox.insertAdjacentElement('afterend', toolbar);
    },

    mountVoiceButtonForPrompt(textareaId, mode) {
      const ta = document.getElementById(textareaId);
      if (!ta || document.getElementById(`kmaMicBtn-${textareaId}`)) return;
      const bar = document.createElement('div');
      bar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px';
      bar.innerHTML = `
        <button type="button" id="kmaMicBtn-${textareaId}" class="kma-mic-btn" onclick="KaizenMultiAi.toggleRecording('${textareaId}', '${mode}')">🎙️ Ditar Estratégia por Voz</button>
        <span style="font-size:10.5px;color:#64748b">Português (incl. Angola) · Números, %, RISE/FALL e mercados preservados</span>
      `;
      const waveBox = document.createElement('div');
      waveBox.id = `kmaWavePanel-${mode}`;
      waveBox.className = 'kma-wave-box';
      ta.insertAdjacentElement('afterend', bar);
      bar.insertAdjacentElement('afterend', waveBox);
    },

    syncVoiceControlsFromPrefs() {
      const v = this.preferences?.voice;
      if (!v) return;
      const setVal = (id, val) => { const el = document.getElementById(id); if (el && val !== undefined) el.value = String(val); };
      setVal('kmaTtsMode', v.ttsMode);
      setVal('kmaTtsVoice', v.ttsVoice);
      setVal('kmaTtsLang', v.ttsLanguage);
      setVal('kmaTtsSpeed', v.ttsSpeed);
      setVal('kmaTtsVolume', v.ttsVolume);
    },

    updateVoicePref(key, val) {
      const cur = this.preferences?.voice || {};
      this.savePreferences({ voice: { ...cur, [key]: val } });
    },

    setLiveVolume(vol) {
      if (this.voice.currentAudioEl) {
        this.voice.currentAudioEl.volume = Math.max(0, Math.min(1, vol));
      }
    },

    async toggleRecording(targetInputId, mode) {
      if (this.voice.recording) {
        this.stopRecording();
        return;
      }
      this.voice.targetInputId = targetInputId;
      this.voice.targetMode = mode;

      if (!navigator.mediaDevices?.getUserMedia) {
        toast('❌ O seu navegador não suporta gravação de microfone.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.voice.mediaStream = stream;
        this.voice.chunks = [];
        const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
        const chosenMime = preferredTypes.find(t => window.MediaRecorder?.isTypeSupported?.(t)) || '';
        const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
        this.voice.mimeType = recorder.mimeType || chosenMime || 'audio/webm';
        this.voice.mediaRecorder = recorder;

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) this.voice.chunks.push(ev.data);
        };
        recorder.onstop = () => this.onRecordingStopped();
        recorder.start(200);
        this.voice.recording = true;

        this.updateMicButtonsUI(true);
        this.renderWaveformPanel(mode, 'recording');
        this.startWaveformVisualizer(stream, mode);
      } catch (err) {
        toast('❌ Permissão do microfone negada ou indisponível. Verifique as permissões do navegador.');
      }
    },

    stopRecording() {
      if (this.voice.rafId) {
        cancelAnimationFrame(this.voice.rafId);
        this.voice.rafId = null;
      }
      if (this.voice.mediaRecorder && this.voice.mediaRecorder.state !== 'inactive') {
        try { this.voice.mediaRecorder.stop(); } catch {}
      }
      if (this.voice.mediaStream) {
        this.voice.mediaStream.getTracks().forEach(t => t.stop());
        this.voice.mediaStream = null;
      }
      if (this.voice.audioCtx) {
        try { this.voice.audioCtx.close(); } catch {}
        this.voice.audioCtx = null;
      }
      this.voice.recording = false;
      this.updateMicButtonsUI(false);
    },

    cancelRecording() {
      this.stopRecording();
      if (this.voice.blobUrl) {
        URL.revokeObjectURL(this.voice.blobUrl);
        this.voice.blobUrl = null;
      }
      this.voice.blob = null;
      this.hideWavePanel(this.voice.targetMode);
    },

    updateMicButtonsUI(recording) {
      const ids = ['kmaChatMicBtn', 'kmaMicBtn-aiPromptInput', 'kmaMicBtn-rfAiPrompt'];
      ids.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('recording', recording && id.includes(this.voice.targetInputId || 'chat') || (recording && id === 'kmaChatMicBtn' && this.voice.targetMode === 'chat'));
        if (el.classList.contains('recording')) {
          el.innerHTML = '⏹ Parar Gravação';
        } else {
          el.innerHTML = id === 'kmaChatMicBtn' ? '🎙️ Falar' : '🎙️ Ditar Estratégia por Voz';
        }
      });
    },

    startWaveformVisualizer(stream, mode) {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        src.connect(analyser);
        this.voice.audioCtx = ctx;
        this.voice.analyser = analyser;
        const data = new Uint8Array(analyser.frequencyBinCount);

        const draw = () => {
          const canvas = document.getElementById(`kmaWaveCanvas-${mode}`);
          if (!canvas || !this.voice.recording) return;
          const g = canvas.getContext('2d');
          analyser.getByteFrequencyData(data);
          g.clearRect(0, 0, canvas.width, canvas.height);
          const barW = canvas.width / data.length;
          for (let i = 0; i < data.length; i++) {
            const h = Math.max(3, (data[i] / 255) * (canvas.height - 4));
            g.fillStyle = i % 2 === 0 ? '#a855f7' : '#38bdf8';
            g.fillRect(i * barW + 1, (canvas.height - h) / 2, Math.max(2, barW - 2), h);
          }
          this.voice.rafId = requestAnimationFrame(draw);
        };
        draw();
      } catch {}
    },

    onRecordingStopped() {
      if (!this.voice.chunks.length) {
        this.hideWavePanel(this.voice.targetMode);
        return;
      }
      const blob = new Blob(this.voice.chunks, { type: this.voice.mimeType || 'audio/webm' });
      this.voice.blob = blob;
      if (this.voice.blobUrl) URL.revokeObjectURL(this.voice.blobUrl);
      this.voice.blobUrl = URL.createObjectURL(blob);
      this.renderWaveformPanel(this.voice.targetMode, 'preview');
    },

    renderWaveformPanel(mode, state, extra = {}) {
      const box = document.getElementById(`kmaWavePanel-${mode}`);
      if (!box) return;
      box.className = 'kma-wave-box active';

      if (state === 'recording') {
        box.innerHTML = `
          <span class="kma-speaking-pill" style="border-color:#ff4d6d;color:#fecaca">🔴 Ouvindo...</span>
          <canvas id="kmaWaveCanvas-${mode}" class="kma-wave-canvas" width="200" height="36"></canvas>
          <button type="button" class="btn small primary" style="background:#9333ea;border:0" onclick="KaizenMultiAi.stopRecording()">⏹ Concluir</button>
          <button type="button" class="btn small" onclick="KaizenMultiAi.cancelRecording()">✕ Cancelar</button>
        `;
      } else if (state === 'preview') {
        box.innerHTML = `
          <span class="kma-speaking-pill">🎧 Pré-visualizar</span>
          <audio controls src="${esc(this.voice.blobUrl || '')}" style="height:32px;max-width:220px"></audio>
          <button type="button" class="btn small primary" style="background:#00f5a0;color:#03120d;border:0;font-weight:900" onclick="KaizenMultiAi.transcribeCurrentAudio()">📝 Transcrever</button>
          <button type="button" class="btn small" onclick="KaizenMultiAi.cancelRecording()">✕ Cancelar</button>
        `;
      } else if (state === 'transcribing') {
        box.innerHTML = `<span class="kma-speaking-pill">⏳ A transcrever com o modelo STT selecionado...</span>`;
      } else if (state === 'review') {
        box.innerHTML = `
          <div style="width:100%">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
              <span class="kma-speaking-pill" style="border-color:#00f5a0;color:#00f5a0">✓ Transcrição (${esc(extra.provider)}/${esc(extra.model)} · ${extra.latencyMs}ms)</span>
              ${extra.lowConfidence ? `<span style="font-size:10.5px;color:#ffd166">⚠️ ${esc(extra.confidenceNote || 'Verifique o texto.')}</span>` : ''}
            </div>
            <textarea id="kmaTranscriptEdit-${mode}" style="width:100%;min-height:60px;background:#040812;border:1px solid #38bdf8;border-radius:8px;color:#f1f5f9;padding:8px;font-size:12px">${esc(extra.text || '')}</textarea>
            <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap">
              <button type="button" class="btn small primary" style="background:#9333ea;border:0;font-weight:800" onclick="KaizenMultiAi.confirmTranscript('${mode}', true)">🚀 Confirmar e Enviar</button>
              <button type="button" class="btn small" style="border-color:#00f5a0;color:#00f5a0" onclick="KaizenMultiAi.confirmTranscript('${mode}', false)">📋 Inserir no Campo</button>
              <button type="button" class="btn small" onclick="KaizenMultiAi.hideWavePanel('${mode}')">✕ Fechar</button>
            </div>
          </div>
        `;
      }
    },

    hideWavePanel(mode) {
      const box = document.getElementById(`kmaWavePanel-${mode}`);
      if (box) {
        box.className = 'kma-wave-box';
        box.innerHTML = '';
      }
    },

    async transcribeCurrentAudio() {
      const mode = this.voice.targetMode;
      if (!this.voice.blob) return;
      this.renderWaveformPanel(mode, 'transcribing');
      try {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const s = String(reader.result || '');
            resolve(s.includes(',') ? s.split(',')[1] : s);
          };
          reader.onerror = () => reject(new Error('Falha ao ler áudio.'));
          reader.readAsDataURL(this.voice.blob);
        });

        const res = await apiJson('/api/multi-ai/voice/stt', {
          method: 'POST',
          body: JSON.stringify({
            audioBase64: base64,
            mimeType: this.voice.mimeType || 'audio/webm',
            language: this.preferences?.voice?.sttLanguage || 'pt-AO'
          })
        });

        if (res.switchedFrom) {
          toast(`ℹ️ STT alternado automaticamente para ${res.provider}/${res.model}.`);
        }
        this.renderWaveformPanel(mode, 'review', res);
      } catch (err) {
        toast(`❌ Transcrição falhou: ${err.message}`);
        this.renderWaveformPanel(mode, 'preview');
      }
    },

    confirmTranscript(mode, sendNow) {
      const edit = document.getElementById(`kmaTranscriptEdit-${mode}`);
      const text = edit ? edit.value.trim() : '';
      if (!text) {
        toast('⚠️ Transcrição vazia.');
        return;
      }
      const targetEl = document.getElementById(this.voice.targetInputId);
      if (targetEl) targetEl.value = text;
      this.hideWavePanel(mode);

      if (sendNow) {
        if (mode === 'chat' && window.DerivAiPro?.askQuestion) {
          window.DerivAiPro.askQuestion(text);
        } else if (mode === 'strategy' && window.DerivAiPro?.createStrategy) {
          window.DerivAiPro.createStrategy();
        } else if (mode === 'rise_fall' && window.RiseFallEngine?.generateAiPlan) {
          window.RiseFallEngine.generateAiPlan();
        }
      }
    },

    // Called automatically after an AI chat reply completes
    onAssistantReplyComplete(text) {
      const v = this.preferences?.voice;
      if (!v || v.ttsMode === 'text_only') return;
      // Avoid auto-speaking heavy code blocks unless user clicks Listen manually
      if (/```/.test(String(text || '')) || String(text || '').length > 1000) return;
      this.speakText(text);
    },

    async speakText(text) {
      const clean = String(text || '').trim();
      if (!clean) return;
      this.stopSpeaking();
      const stopBtn = document.getElementById('kmaStopSpeakBtn');
      if (stopBtn) {
        stopBtn.style.display = 'inline-flex';
        stopBtn.textContent = '⏳ Gerando voz...';
      }
      try {
        const v = this.preferences?.voice || {};
        const res = await apiJson('/api/multi-ai/voice/tts', {
          method: 'POST',
          body: JSON.stringify({
            text: clean,
            voice: v.ttsVoice || 'Kore',
            language: v.ttsLanguage || 'pt-BR',
            speed: Number(v.ttsSpeed || 1.0)
          })
        });
        if (res.warning) toast(`⚠️ ${res.warning}`);
        const audio = new Audio(`data:${res.mimeType || 'audio/wav'};base64,${res.audioBase64}`);
        audio.volume = Math.max(0, Math.min(1, Number(v.ttsVolume ?? 0.9)));
        audio.playbackRate = Math.max(0.75, Math.min(1.5, Number(v.ttsSpeed || 1.0)));
        this.voice.currentAudioEl = audio;
        this.voice.speaking = true;
        if (stopBtn) stopBtn.textContent = '⏹ Parar Voz';
        audio.onended = () => this.stopSpeaking();
        audio.onerror = () => this.stopSpeaking();
        await audio.play();
      } catch (err) {
        toast(`❌ TTS: ${err.message}`);
        this.stopSpeaking();
      }
    },

    stopSpeaking() {
      if (this.voice.currentAudioEl) {
        try {
          this.voice.currentAudioEl.pause();
          this.voice.currentAudioEl.currentTime = 0;
        } catch {}
        this.voice.currentAudioEl = null;
      }
      this.voice.speaking = false;
      const stopBtn = document.getElementById('kmaStopSpeakBtn');
      if (stopBtn) {
        stopBtn.style.display = 'none';
        stopBtn.textContent = '⏹ Parar Voz';
      }
    }
  };

  window.KaizenMultiAi = KaizenMultiAi;
})(window);
