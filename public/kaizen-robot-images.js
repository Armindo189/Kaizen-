/**
 * ============================================================================
 * KAIZÉN ROBOT IMAGES MANAGER v2.0
 * - Galeria integrada com 56+ imagens (6 renders 3D + 50 retratos) + IA/Importadas
 * - Descoberta dinâmica de modelos de imagem de TODAS as provedoras configuradas:
 *   OpenRouter, Hugging Face, Google Gemini (Groq reportado honestamente como 0 imagem)
 * - Prioriza automaticamente modelos GRÁTIS e exibe estado real de créditos (402/429)
 * - Pré-visualização imediata, sincronização automática pós-login e persistência SQLite
 * ============================================================================
 */
(function (window) {
  'use strict';

  const ASSIGN_CACHE_LS = 'kaizen_robot_img_assign_v1';
  const CATEGORIES = ['Todos', '3D Realista', 'Cyber', 'Quantum', 'Mecha', 'Gold VIP', 'Tactical', 'Stealth', 'IA Geradas', 'Importadas'];
  const STYLE_PRESETS = [
    '3D realista futurista metálico neon',
    'mecha tático de carbono preto e esmeralda',
    'androide executivo preto e dourado 24k',
    'cyberpunk holográfico azul e roxo',
    'sentinel minimalista de titânio escovado',
    'drone quântico de vidro e luz ciano'
  ];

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

  function hashKey(str) {
    let h = 2166136261;
    const s = String(str || 'robot');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  }

  function loadAssignCache() {
    try {
      const raw = window.localStorage.getItem(ASSIGN_CACHE_LS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (_) {}
    return {};
  }

  function saveAssignCache(map) {
    try {
      window.localStorage.setItem(ASSIGN_CACHE_LS, JSON.stringify(map || {}));
    } catch (_) {}
  }

  function compressImageFileToSquareDataUrl(file, targetSize = 512) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//.test(file.type || '')) {
        return reject(new Error('Selecione um ficheiro de imagem válido (PNG, JPG ou WebP).'));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Falha ao ler a imagem selecionada.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Não foi possível processar esta imagem.'));
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = targetSize;
          canvas.height = targetSize;
          const ctx = canvas.getContext('2d');
          const side = Math.min(img.width, img.height);
          const sx = (img.width - side) / 2;
          const sy = (img.height - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);
          const outUrl = canvas.toDataURL('image/webp', 0.88);
          resolve(outUrl.startsWith('data:image/webp') ? outUrl : canvas.toDataURL('image/jpeg', 0.88));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function costLabelForModel(m) {
    if (m.costTier === 'free') return 'GRÁTIS';
    if (m.costTier === 'freemium') return 'FREEMIUM';
    if (m.costTier === 'credits_required') return 'CRÉDITOS';
    if (m.costTier === 'paid') return 'PAGO';
    return '—';
  }

  function modelValue(m) {
    return `${m.provider}::${m.id}`;
  }

  function parseModelValue(raw) {
    const s = String(raw || '').trim();
    if (s.includes('::')) {
      const idx = s.indexOf('::');
      return { provider: s.slice(0, idx), model: s.slice(idx + 2) };
    }
    return { provider: 'gemini', model: s || 'gemini-3.1-flash-lite-image' };
  }

  const KaizenRobotImages = {
    initialized: false,
    catalog: [],
    builtinCount: 56,
    customCount: 0,
    assignments: loadAssignCache(),
    imageModels: [],
    imageEditModels: [],
    imageProviders: [],
    imageModelsLoaded: false,
    imageModelsLoading: false,
    freeImageModelsCount: 0,
    activeModal: {
      robotKey: null,
      robotName: '',
      tab: 'gallery',
      category: 'Todos',
      search: '',
      genName: '',
      genPrompt: '',
      genStyle: '',
      genModel: '',
      genResult: null,
      editSourceUrl: '',
      editSourceName: '',
      editName: '',
      editPrompt: '',
      editModel: '',
      editResultUrl: '',
      uploadPreviewUrl: '',
      uploadName: '',
      busy: false,
      error: '',
      onSelect: null
    },
    mAiState: {
      busy: false,
      error: '',
      lastGenerated: null,
      genName: '',
      genPrompt: '',
      genStyle: '',
      genModel: '',
      editSourceUrl: '',
      editSourceName: '',
      editName: '',
      editPrompt: '',
      editModel: ''
    },

    async init() {
      if (this.initialized) return;
      this.initialized = true;
      this.injectStyles();
      await this.loadBuiltinFallback();
      if (window.AuthSystem?.authenticated) {
        await Promise.all([this.refreshLibrary(), this.refreshImageModels(false)]);
      }
      this.broadcastChange();
    },

    injectStyles() {
      if (document.getElementById('kaizenRobotImagesStyles')) return;
      const st = document.createElement('style');
      st.id = 'kaizenRobotImagesStyles';
      st.textContent = `
        .kzn-bot-avatar {
          border-radius: 50%;
          object-fit: cover;
          display: inline-block;
          flex-shrink: 0;
          border: 1.5px solid rgba(0, 245, 160, 0.55);
          background: #06131a;
          box-shadow: 0 0 10px rgba(0, 245, 160, 0.16);
          vertical-align: middle;
        }
        .kzn-bot-avatar.is-lg { border-width: 2px; box-shadow: 0 0 16px rgba(56, 189, 248, 0.28); }
        .kzn-img-btn {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 8px;
          border-radius: 7px;
          border: 1px solid rgba(56, 189, 248, 0.45);
          background: rgba(8, 25, 36, 0.9);
          color: #7dd3fc;
          font-size: 10.5px;
          font-weight: 700;
          cursor: pointer;
          white-space: nowrap;
        }
        .kzn-img-btn:hover { background: rgba(56, 189, 248, 0.2); border-color: #38bdf8; }
        .kri-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(2, 6, 12, 0.84);
          backdrop-filter: blur(6px);
          z-index: 9998;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 12px;
        }
        .kri-modal {
          width: min(880px, 100%);
          max-height: 92vh;
          display: flex;
          flex-direction: column;
          background: #071018;
          border: 1px solid #284c5e;
          border-radius: 16px;
          box-shadow: 0 24px 60px rgba(0, 0, 0, 0.72);
          overflow: hidden;
        }
        .kri-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 14px 16px;
          background: linear-gradient(135deg, #0b1925, #110d24);
          border-bottom: 1px solid #1e3746;
        }
        .kri-tabs {
          display: flex;
          gap: 6px;
          flex-wrap: wrap;
          padding: 10px 16px;
          background: #050c12;
          border-bottom: 1px solid #162a35;
        }
        .kri-tab {
          padding: 6px 12px;
          border-radius: 8px;
          border: 1px solid #1e3542;
          background: #09151e;
          color: #94a3b8;
          font-size: 11.5px;
          font-weight: 700;
          cursor: pointer;
        }
        .kri-tab.active {
          background: linear-gradient(135deg, #0284c7, #7c3aed);
          border-color: #7dd3fc;
          color: #fff;
        }
        .kri-body { padding: 14px 16px; overflow-y: auto; flex: 1; }
        .kri-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(108px, 1fr));
          gap: 10px;
        }
        .kri-item {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 6px;
          padding: 10px 8px;
          border-radius: 12px;
          border: 1px solid #18303b;
          background: #050c12;
          cursor: pointer;
          transition: all 0.16s;
          text-align: center;
        }
        .kri-item:hover { border-color: #38bdf8; transform: translateY(-2px); background: #0a1824; }
        .kri-item.selected { border-color: #00f5a0; background: rgba(0, 245, 160, 0.08); box-shadow: 0 0 14px rgba(0, 245, 160, 0.22); }
        .kri-item img {
          width: 66px;
          height: 66px;
          border-radius: 50%;
          object-fit: cover;
          border: 2px solid #284b5c;
        }
        .kri-item.selected img { border-color: #00f5a0; }
        .kri-del-btn {
          position: absolute;
          top: 4px;
          right: 4px;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          border: 0;
          background: rgba(127, 29, 29, 0.9);
          color: #fecaca;
          font-size: 11px;
          cursor: pointer;
          line-height: 1;
        }
        .kri-chips { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
        .kri-chip {
          padding: 4px 10px;
          border-radius: 999px;
          border: 1px solid #1e3645;
          background: #08131b;
          color: #94a3b8;
          font-size: 10.5px;
          font-weight: 700;
          cursor: pointer;
        }
        .kri-chip.active { background: #0c4a6e; border-color: #38bdf8; color: #e0f2fe; }
        .kri-input {
          width: 100%;
          background: #040a0f;
          border: 1px solid #1e3a4a;
          border-radius: 8px;
          color: #f1f5f9;
          padding: 8px 10px;
          font-size: 12px;
        }
        .kri-prov-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
          gap: 8px;
        }
        .kri-prov-card {
          background: #050d14;
          border: 1px solid #1b3444;
          border-radius: 10px;
          padding: 9px 10px;
          font-size: 10.5px;
          line-height: 1.4;
        }
        .kri-preview-card {
          display: flex;
          gap: 14px;
          align-items: center;
          flex-wrap: wrap;
          padding: 12px;
          border-radius: 12px;
          background: linear-gradient(135deg, rgba(0,245,160,0.08), rgba(56,189,248,0.08));
          border: 1px solid rgba(0,245,160,0.45);
        }
      `;
      document.head.appendChild(st);
    },

    async loadBuiltinFallback() {
      try {
        const res = await fetch('/assets/robots/catalog.json', { credentials: 'same-origin' });
        if (res.ok) {
          const list = await res.json();
          if (Array.isArray(list) && list.length) {
            this.catalog = list;
            this.builtinCount = list.length;
          }
        }
      } catch (_) {}
    },

    async refreshLibrary() {
      if (!window.AuthSystem?.authenticated) return;
      try {
        const res = await fetch('/api/multi-ai/images/library', {
          credentials: 'same-origin',
          headers: getAuthHeaders()
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.ok) {
          if (Array.isArray(data.images) && data.images.length) {
            this.catalog = data.images;
            this.builtinCount = Number(data.builtinCount || 0);
            this.customCount = Number(data.customCount || 0);
          }
          if (data.assignments && typeof data.assignments === 'object') {
            this.assignments = { ...this.assignments, ...data.assignments };
            saveAssignCache(this.assignments);
          }
          this.broadcastChange(false);
          if (document.getElementById('kriBackdrop')) this.renderModal();
        }
      } catch (_) {}
    },

    async refreshImageModels(force = false) {
      if (!window.AuthSystem?.authenticated || this.imageModelsLoading) return;
      if (this.imageModelsLoaded && !force) return;
      this.imageModelsLoading = true;
      try {
        const url = `/api/multi-ai/images/models${force ? '?refresh=1' : ''}`;
        const res = await fetch(url, {
          credentials: 'same-origin',
          headers: getAuthHeaders()
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.ok) {
          this.imageModels = Array.isArray(data.models) ? data.models : [];
          this.imageEditModels = Array.isArray(data.editModels) ? data.editModels : [];
          this.imageProviders = Array.isArray(data.providers) ? data.providers : [];
          this.freeImageModelsCount = Number(data.freeCount || 0);
          this.imageModelsLoaded = true;
          if (!this.mAiState.genModel && this.imageModels.length) {
            this.mAiState.genModel = modelValue(this.imageModels[0]);
          }
          if (!this.mAiState.editModel && this.imageEditModels.length) {
            this.mAiState.editModel = modelValue(this.imageEditModels[0]);
          }
          if (!this.activeModal.genModel && this.imageModels.length) {
            this.activeModal.genModel = modelValue(this.imageModels[0]);
          }
          if (!this.activeModal.editModel && this.imageEditModels.length) {
            this.activeModal.editModel = modelValue(this.imageEditModels[0]);
          }
          if (force) toast(`✅ ${this.imageModels.length} modelos de imagem atualizados (${this.freeImageModelsCount} grátis).`);
        }
      } catch (_) {
        // Keep existing cached list
      } finally {
        this.imageModelsLoading = false;
        if (document.getElementById('kriBackdrop')) this.renderModal();
        if (window.KaizenMultiAi?.activeSectionTab === 'images') {
          window.KaizenMultiAi.renderPanel();
        }
      }
    },

    buildModelOptionsHtml(editOnly = false, selectedValue = '') {
      const list = editOnly ? this.imageEditModels : this.imageModels;
      if (!list.length) {
        return `<option value="gemini::gemini-3.1-flash-lite-image">Gemini 3.1 Flash Lite Image (a descobrir modelos...)</option>`;
      }
      const order = ['openrouter', 'huggingface', 'gemini'];
      const labels = {
        openrouter: 'OpenRouter (FLUX, Seedream, Recraft, Qwen, GPT, Gemini)',
        huggingface: 'Hugging Face (FLUX.1, SDXL, Z-Image, Qwen-Image, SD3)',
        gemini: 'Google Gemini (Nano Banana)'
      };
      const cur = selectedValue || modelValue(list[0]);
      let html = '';
      for (const pid of order) {
        const group = list.filter(m => m.provider === pid);
        if (!group.length) continue;
        html += `<optgroup label="${esc(labels[pid] || pid.toUpperCase())} — ${group.length}">`;
        for (const m of group) {
          const val = modelValue(m);
          const costTag = costLabelForModel(m);
          const editTag = m.supportsImageEdit ? ' · Editar✓' : '';
          const availTag = m.availability === 'credits_required' ? ' [Créditos/402-429]' : '';
          html += `<option value="${esc(val)}" ${val === cur ? 'selected' : ''}>${esc(m.name)} (${costTag}${editTag})${availTag}</option>`;
        }
        html += `</optgroup>`;
      }
      return html;
    },

    renderProvidersStatusHtml(compact = false) {
      if (!this.imageProviders.length) {
        return `<div style="font-size:11px;color:#94a3b8">${this.imageModelsLoading ? '⏳ A consultar modelos de imagem nas 4 provedoras...' : 'Sem estado de provedoras carregado.'}</div>`;
      }
      return `
        <div class="kri-prov-grid" style="${compact ? 'grid-template-columns:repeat(auto-fit,minmax(160px,1fr))' : ''}">
          ${this.imageProviders.map(p => {
            const st = p.imageStatus;
            const color = st === 'available' ? '#00f5a0' : (st === 'credits_required' ? '#fbbf24' : '#94a3b8');
            const badge = st === 'available'
              ? 'Operacional'
              : (st === 'unsupported' ? 'Sem imagem' : (st === 'credits_required' ? 'Créditos/Plano' : 'Indisp.'));
            return `
              <div class="kri-prov-card">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:4px">
                  <b style="color:#f1f5f9">${esc(p.label)}</b>
                  <span style="font-size:9.5px;font-weight:800;color:${color}">${badge}</span>
                </div>
                <div style="color:#7dd3fc;margin-top:2px">
                  ${p.imageModelsCount || 0} modelos · <b style="color:${p.freeImageModelsCount > 0 ? '#00f5a0' : '#fbbf24'}">${p.freeImageModelsCount || 0} grátis</b>
                  ${p.editModelsCount ? ` · ${p.editModelsCount} edição` : ''}
                </div>
                ${!compact && p.imageStatusNote ? `<div style="color:#94a3b8;font-size:9.8px;margin-top:3px">${esc(p.imageStatusNote)}</div>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `;
    },

    resolveAvatarUrl(robotKey, fallbackSeed = '') {
      const key = String(robotKey || fallbackSeed || 'kaizen-bot');
      const assigned = this.assignments[key];
      if (assigned?.url) return assigned.url;
      if (this.catalog.length) {
        const built = this.catalog.filter(i => !i.isCustom);
        const pool = built.length ? built : this.catalog;
        const idx = hashKey(key) % pool.length;
        return pool[idx]?.url || '/assets/robots/kaizen-prime.jpg';
      }
      const num = String((hashKey(key) % 50) + 1).padStart(2, '0');
      return `/assets/robots/bot-${num}.svg`;
    },

    avatarHtml(robotKey, robotName = 'Robô', size = 34, extraClass = '') {
      const url = this.resolveAvatarUrl(robotKey, robotName);
      const cls = `kzn-bot-avatar${size >= 42 ? ' is-lg' : ''}${extraClass ? ' ' + extraClass : ''}`;
      return `<img class="${cls}" src="${esc(url)}" alt="${esc(robotName)}" referrerpolicy="no-referrer" style="width:${size}px;height:${size}px" data-kzn-avatar-key="${esc(robotKey)}" onerror="this.onerror=null;this.src='/assets/robots/kaizen-prime.jpg'" />`;
    },

    pickerButtonHtml(robotKey, robotName = 'Robô', label = 'Imagem') {
      return `<button type="button" class="kzn-img-btn" onclick="event.stopPropagation();KaizenRobotImages.openPicker('${esc(robotKey)}','${esc(String(robotName).replace(/'/g, ''))}')" title="Adicionar, escolher, gerar ou editar imagem do robô">🖼️ ${esc(label)}</button>`;
    },

    broadcastChange(rerenderMultiAi = true) {
      try {
        document.querySelectorAll('img[data-kzn-avatar-key]').forEach(img => {
          const rk = img.getAttribute('data-kzn-avatar-key');
          if (rk) {
            const next = this.resolveAvatarUrl(rk);
            if (img.getAttribute('src') !== next) img.setAttribute('src', next);
          }
        });
      } catch (_) {}
      try {
        window.dispatchEvent(new CustomEvent('kaizen:robot-image-changed', { detail: { assignments: this.assignments } }));
      } catch (_) {}
      if (rerenderMultiAi && window.KaizenMultiAi && typeof window.KaizenMultiAi.renderPanel === 'function' && window.KaizenMultiAi.activeSectionTab === 'images') {
        window.KaizenMultiAi.renderPanel();
      }
    },

    syncMultiAiInputsToState() {
      const gn = document.getElementById('kmaImgGenName');
      const gm = document.getElementById('kmaImgGenModel');
      const gs = document.getElementById('kmaImgGenStyle');
      const gp = document.getElementById('kmaImgGenPrompt');
      const en = document.getElementById('kmaImgEditName');
      const em = document.getElementById('kmaImgEditModel');
      const ep = document.getElementById('kmaImgEditPrompt');
      if (gn) this.mAiState.genName = gn.value;
      if (gm) this.mAiState.genModel = gm.value;
      if (gs) this.mAiState.genStyle = gs.value;
      if (gp) this.mAiState.genPrompt = gp.value;
      if (en) this.mAiState.editName = en.value;
      if (em) this.mAiState.editModel = em.value;
      if (ep) this.mAiState.editPrompt = ep.value;
    },

    syncModalInputsToState() {
      const gn = document.getElementById('kriGenName');
      const gm = document.getElementById('kriGenModel');
      const gs = document.getElementById('kriGenStyle');
      const gp = document.getElementById('kriGenPrompt');
      const en = document.getElementById('kriEditName');
      const em = document.getElementById('kriEditModel');
      const ep = document.getElementById('kriEditPrompt');
      if (gn) this.activeModal.genName = gn.value;
      if (gm) this.activeModal.genModel = gm.value;
      if (gs) this.activeModal.genStyle = gs.value;
      if (gp) this.activeModal.genPrompt = gp.value;
      if (en) this.activeModal.editName = en.value;
      if (em) this.activeModal.editModel = em.value;
      if (ep) this.activeModal.editPrompt = ep.value;
    },

    prependUniqueImage(img) {
      if (!img?.id) return;
      this.catalog = [img, ...this.catalog.filter(i => i.id !== img.id)];
      this.customCount = this.catalog.filter(i => i.isCustom).length;
    },

    async assignImage(robotKey, image) {
      if (!robotKey || !image?.url) return;
      this.assignments[robotKey] = {
        imageId: image.id || 'custom',
        url: image.url,
        name: image.name || '',
        updatedAt: new Date().toISOString()
      };
      saveAssignCache(this.assignments);
      this.broadcastChange(false);

      if (window.AuthSystem?.authenticated) {
        try {
          const res = await fetch('/api/multi-ai/images/assign', {
            method: 'POST',
            credentials: 'same-origin',
            headers: getAuthHeaders(),
            body: JSON.stringify({
              robotKey,
              imageId: image.id || 'custom',
              imageUrl: image.url,
              imageName: image.name || ''
            })
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            toast(`⚠️ Associação guardada localmente (servidor: ${errData.error || res.status}).`);
          }
        } catch (_) {}
      }

      toast(`🖼️ Imagem "${image.name || 'selecionada'}" aplicada ao robô!`);
      if (typeof this.activeModal.onSelect === 'function') {
        try { this.activeModal.onSelect(image); } catch (_) {}
      }
    },

    async deleteCustomImage(imageId) {
      if (!window.AuthSystem?.authenticated) return;
      try {
        const res = await fetch(`/api/multi-ai/images/${encodeURIComponent(imageId)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: getAuthHeaders()
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || 'Falha ao eliminar.');
        this.catalog = this.catalog.filter(i => i.id !== imageId);
        this.customCount = this.catalog.filter(i => i.isCustom).length;
        if (this.mAiState.lastGenerated?.id === imageId) this.mAiState.lastGenerated = null;
        Object.keys(this.assignments).forEach(rk => {
          if (this.assignments[rk]?.imageId === imageId) delete this.assignments[rk];
        });
        saveAssignCache(this.assignments);
        this.broadcastChange(true);
        if (document.getElementById('kriBackdrop')) this.renderModal();
        toast('🗑️ Imagem removida da galeria.');
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    },

    async generateImageViaApi(prompt, name, style, rawModelValue) {
      const { provider, model } = parseModelValue(rawModelValue);
      const res = await fetch('/api/multi-ai/images/generate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getAuthHeaders(),
        body: JSON.stringify({ provider, model, prompt, name, style, allowFallback: true })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.image) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      this.prependUniqueImage(data.image);
      this.broadcastChange(false);
      return { image: data.image, latencyMs: data.latencyMs, switchedFrom: data.switchedFrom };
    },

    async editImageViaApi({ prompt, name, sourceUrl, sourceDataUrl, rawModelValue }) {
      const { provider, model } = parseModelValue(rawModelValue);
      const res = await fetch('/api/multi-ai/images/edit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getAuthHeaders(),
        body: JSON.stringify({ provider, model, prompt, name, sourceUrl, sourceDataUrl })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.image) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      this.prependUniqueImage(data.image);
      this.broadcastChange(false);
      return { image: data.image, latencyMs: data.latencyMs };
    },

    async uploadImageViaApi(dataUrl, name) {
      const res = await fetch('/api/multi-ai/images/upload', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getAuthHeaders(),
        body: JSON.stringify({ dataUrl, name })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.image) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      this.prependUniqueImage(data.image);
      this.broadcastChange(false);
      return data.image;
    },

    // ==================== PICKER MODAL ====================
    openPicker(robotKey, robotName = 'Robô', onSelect = null) {
      const currentUrl = this.resolveAvatarUrl(robotKey, robotName);
      this.activeModal = {
        robotKey,
        robotName: robotName || robotKey,
        tab: 'gallery',
        category: 'Todos',
        search: '',
        genName: `${robotName || 'Robô'} IA`,
        genPrompt: '',
        genStyle: '',
        genModel: this.imageModels[0] ? modelValue(this.imageModels[0]) : 'gemini::gemini-3.1-flash-lite-image',
        genResult: null,
        editSourceUrl: currentUrl,
        editSourceName: robotName || 'Atual',
        editName: `${robotName || 'Robô'} Editado`,
        editPrompt: '',
        editModel: this.imageEditModels[0] ? modelValue(this.imageEditModels[0]) : 'gemini::gemini-3.1-flash-lite-image',
        editResultUrl: '',
        uploadPreviewUrl: '',
        uploadName: `${robotName || 'Robô'} (Foto)`,
        busy: false,
        error: '',
        onSelect
      };
      this.refreshLibrary();
      this.refreshImageModels(false);
      this.renderModal();
    },

    closePicker() {
      const el = document.getElementById('kriBackdrop');
      if (el) el.remove();
    },

    setModalTab(tab) {
      this.syncModalInputsToState();
      this.activeModal.tab = tab;
      this.activeModal.error = '';
      this.renderModal();
      if (tab === 'generate' || tab === 'edit') this.refreshImageModels(false);
    },

    setModalCategory(cat) {
      this.activeModal.category = cat;
      this.renderModal();
    },

    setModalSearch(val) {
      this.activeModal.search = val;
      this.renderModal();
    },

    selectFromModal(imageId) {
      const img = this.catalog.find(i => i.id === imageId);
      if (!img) return;
      this.assignImage(this.activeModal.robotKey, img);
      this.renderModal();
    },

    useForEditInModal(imageId) {
      const img = this.catalog.find(i => i.id === imageId);
      if (!img) return;
      this.activeModal.editSourceUrl = img.url;
      this.activeModal.editSourceName = img.name;
      this.activeModal.editResultUrl = '';
      this.activeModal.tab = 'edit';
      this.activeModal.error = '';
      this.renderModal();
    },

    async handleModalGenerate() {
      this.syncModalInputsToState();
      const m = this.activeModal;
      const prompt = String(m.genPrompt || '').trim();
      const name = String(m.genName || `${m.robotName} IA`).trim();
      const style = m.genStyle || '';
      const rawModel = m.genModel || (this.imageModels[0] ? modelValue(this.imageModels[0]) : 'gemini::gemini-3.1-flash-lite-image');
      if (!prompt) { m.error = 'Descreva como quer o robô.'; this.renderModal(); return; }
      m.busy = true;
      m.error = '';
      m.genResult = null;
      this.renderModal();
      try {
        const res = await this.generateImageViaApi(prompt, name, style, rawModel);
        m.genResult = res.image;
        await this.assignImage(m.robotKey, res.image);
        toast(`✨ "${res.image.name}" gerada, guardada na galeria e aplicada!`);
      } catch (err) {
        m.error = err.message;
      } finally {
        m.busy = false;
        this.renderModal();
      }
    },

    async handleModalEdit() {
      this.syncModalInputsToState();
      const m = this.activeModal;
      const prompt = String(m.editPrompt || '').trim();
      const name = String(m.editName || `${m.robotName} Editado`).trim();
      const rawModel = m.editModel || (this.imageEditModels[0] ? modelValue(this.imageEditModels[0]) : 'gemini::gemini-3.1-flash-lite-image');
      const srcUrl = m.editSourceUrl;
      if (!prompt) { m.error = 'Descreva a alteração desejada.'; this.renderModal(); return; }
      m.busy = true;
      m.error = '';
      this.renderModal();
      try {
        const isData = String(srcUrl).startsWith('data:image/');
        const res = await this.editImageViaApi({
          prompt,
          name,
          sourceUrl: isData ? '' : srcUrl,
          sourceDataUrl: isData ? srcUrl : '',
          rawModelValue: rawModel
        });
        m.editResultUrl = res.image.url;
        await this.assignImage(m.robotKey, res.image);
      } catch (err) {
        m.error = err.message;
      } finally {
        m.busy = false;
        this.renderModal();
      }
    },

    async handleModalFileInput(inputEl) {
      const file = inputEl?.files?.[0];
      if (!file) return;
      try {
        this.activeModal.error = '';
        const dataUrl = await compressImageFileToSquareDataUrl(file, 512);
        this.activeModal.uploadPreviewUrl = dataUrl;
        if (!this.activeModal.uploadName) this.activeModal.uploadName = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
        this.renderModal();
      } catch (err) {
        this.activeModal.error = err.message;
        this.renderModal();
      }
    },

    async handleModalSaveUpload() {
      if (!this.activeModal.uploadPreviewUrl) return;
      const name = document.getElementById('kriUploadName')?.value?.trim() || `${this.activeModal.robotName} (Foto)`;
      this.activeModal.busy = true;
      this.activeModal.error = '';
      this.renderModal();
      try {
        const img = await this.uploadImageViaApi(this.activeModal.uploadPreviewUrl, name);
        await this.assignImage(this.activeModal.robotKey, img);
        this.activeModal.uploadPreviewUrl = '';
        this.activeModal.tab = 'gallery';
        this.activeModal.category = 'Importadas';
      } catch (err) {
        this.activeModal.error = err.message;
      } finally {
        this.activeModal.busy = false;
        this.renderModal();
      }
    },

    renderModal() {
      let backdrop = document.getElementById('kriBackdrop');
      if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = 'kriBackdrop';
        backdrop.className = 'kri-backdrop';
        backdrop.onclick = (e) => { if (e.target === backdrop) this.closePicker(); };
        document.body.appendChild(backdrop);
      }
      const m = this.activeModal;
      const currentUrl = this.resolveAvatarUrl(m.robotKey, m.robotName);
      const currentAssigned = this.assignments[m.robotKey]?.url;

      const filtered = this.catalog.filter(img => {
        const matchCat = m.category === 'Todos' || img.category === m.category;
        const q = String(m.search || '').trim().toLowerCase();
        const matchSearch = !q || String(img.name || '').toLowerCase().includes(q) || String(img.category || '').toLowerCase().includes(q);
        return matchCat && matchSearch;
      });

      const bodyHtml = m.tab === 'gallery' ? `
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;align-items:center">
          <input class="kri-input" style="flex:1;min-width:180px" type="text" placeholder="Pesquisar robô por nome ou categoria..." value="${esc(m.search)}" oninput="KaizenRobotImages.setModalSearch(this.value)">
          <span style="font-size:11px;color:#7dd3fc;font-weight:700">${this.catalog.length} imagens (${this.customCount} guardadas)</span>
        </div>
        <div class="kri-chips">
          ${CATEGORIES.map(cat => `<button type="button" class="kri-chip ${m.category === cat ? 'active' : ''}" onclick="KaizenRobotImages.setModalCategory('${cat}')">${esc(cat)}</button>`).join('')}
        </div>
        <div class="kri-grid">
          ${filtered.map(img => {
            const isSel = currentAssigned === img.url || (!currentAssigned && currentUrl === img.url);
            const canEdit = !String(img.url || '').endsWith('.svg');
            return `
              <div class="kri-item ${isSel ? 'selected' : ''}" onclick="KaizenRobotImages.selectFromModal('${esc(img.id)}')">
                ${img.isCustom ? `<button type="button" class="kri-del-btn" title="Remover imagem" onclick="event.stopPropagation();KaizenRobotImages.deleteCustomImage('${esc(img.id)}')">×</button>` : ''}
                <img src="${esc(img.url)}" alt="${esc(img.name)}" referrerpolicy="no-referrer" loading="lazy" onerror="this.onerror=null;this.src='/assets/robots/kaizen-prime.jpg'">
                <div style="font-size:10.5px;font-weight:700;color:#e2e8f0;line-height:1.2">${esc(img.name)}</div>
                <div style="font-size:9px;color:#64748b">${esc(img.category)}${img.provider ? ` · ${esc(img.provider)}` : ''}</div>
                ${canEdit ? `<button type="button" class="kzn-img-btn" style="font-size:9px;padding:2px 6px" onclick="event.stopPropagation();KaizenRobotImages.useForEditInModal('${esc(img.id)}')">🪄 Editar</button>` : ''}
              </div>
            `;
          }).join('') || '<div style="grid-column:1/-1;text-align:center;color:#94a3b8;padding:24px">Nenhuma imagem encontrada neste filtro.</div>'}
        </div>
      ` : m.tab === 'generate' ? `
        <div style="display:grid;gap:10px">
          ${this.renderProvidersStatusHtml(true)}
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px">
            <div>
              <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">Nome na galeria</label>
              <input id="kriGenName" class="kri-input" value="${esc(m.genName)}" oninput="KaizenRobotImages.activeModal.genName=this.value">
            </div>
            <div>
              <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">Fornecedor e Modelo de Imagem (${this.imageModels.length})</label>
              <select id="kriGenModel" class="kri-input" onchange="KaizenRobotImages.activeModal.genModel=this.value">
                ${this.buildModelOptionsHtml(false, m.genModel)}
              </select>
            </div>
          </div>
          <div>
            <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">Estilo visual (opcional)</label>
            <select id="kriGenStyle" class="kri-input" onchange="KaizenRobotImages.activeModal.genStyle=this.value">
              <option value="" ${!m.genStyle ? 'selected' : ''}>Automático</option>
              ${STYLE_PRESETS.map(s => `<option value="${esc(s)}" ${m.genStyle === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">Descrição do robô</label>
            <textarea id="kriGenPrompt" class="kri-input" style="min-height:80px" placeholder="Ex.: Robô samurai metálico preto com viseira verde esmeralda brilhante e detalhes dourados..." oninput="KaizenRobotImages.activeModal.genPrompt=this.value">${esc(m.genPrompt)}</textarea>
          </div>
          ${m.error ? `<div class="notice warn">${esc(m.error)}</div>` : ''}
          ${m.genResult ? `
            <div class="kri-preview-card">
              <img src="${esc(m.genResult.url)}" style="width:88px;height:88px;border-radius:50%;object-fit:cover;border:2px solid #00f5a0" referrerpolicy="no-referrer">
              <div style="flex:1;min-width:160px">
                <div style="font-size:12px;font-weight:800;color:#00f5a0">✓ Gerada, Guardada e Aplicada!</div>
                <div style="font-size:11px;color:#e2e8f0;margin-top:2px">${esc(m.genResult.name)}</div>
                <div style="font-size:10px;color:#94a3b8">${esc(m.genResult.provider)} / ${esc(m.genResult.model)}</div>
              </div>
              <button type="button" class="btn small" onclick="KaizenRobotImages.setModalCategory('IA Geradas');KaizenRobotImages.setModalTab('gallery')">Ver na Galeria</button>
            </div>
          ` : ''}
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button type="button" class="btn primary" ${m.busy ? 'disabled' : ''} onclick="KaizenRobotImages.handleModalGenerate()">${m.busy ? '⏳ A gerar imagem com IA...' : '✨ Gerar, Guardar e Aplicar'}</button>
            <button type="button" class="btn small" onclick="KaizenRobotImages.refreshImageModels(true)">🔄 Atualizar Modelos</button>
          </div>
        </div>
      ` : m.tab === 'edit' ? `
        <div style="display:grid;gap:12px">
          <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap;justify-content:center;padding:12px;background:#040a0f;border:1px solid #1a3140;border-radius:12px">
            <div style="text-align:center">
              <img src="${esc(m.editSourceUrl)}" style="width:106px;height:106px;border-radius:50%;object-fit:cover;border:2px solid #38bdf8" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='/assets/robots/kaizen-prime.jpg'">
              <div style="font-size:10.5px;color:#94a3b8;margin-top:4px">Original (${esc(m.editSourceName)})</div>
            </div>
            ${m.editResultUrl ? `
              <div style="font-size:20px;color:#00f5a0">→</div>
              <div style="text-align:center">
                <img src="${esc(m.editResultUrl)}" style="width:106px;height:106px;border-radius:50%;object-fit:cover;border:2px solid #00f5a0" referrerpolicy="no-referrer">
                <div style="font-size:10.5px;color:#00f5a0;margin-top:4px">Editada &amp; Aplicada ✓</div>
              </div>
            ` : ''}
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px">
            <div>
              <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">Nome da nova versão</label>
              <input id="kriEditName" class="kri-input" value="${esc(m.editName)}" oninput="KaizenRobotImages.activeModal.editName=this.value">
            </div>
            <div>
              <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">Modelo de Edição (Gemini / OpenRouter)</label>
              <select id="kriEditModel" class="kri-input" onchange="KaizenRobotImages.activeModal.editModel=this.value">
                ${this.buildModelOptionsHtml(true, m.editModel)}
              </select>
            </div>
          </div>
          <div>
            <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">O que pretende alterar na imagem?</label>
            <textarea id="kriEditPrompt" class="kri-input" style="min-height:76px" placeholder="Ex.: Mudar os olhos para vermelho néon, adicionar coroa dourada e reflexos cibernéticos azuis..." oninput="KaizenRobotImages.activeModal.editPrompt=this.value">${esc(m.editPrompt)}</textarea>
          </div>
          <div style="font-size:10.5px;color:#94a3b8">💡 Pode também escolher qualquer avatar 3D/IA/foto na aba Galeria e clicar em "🪄 Editar".</div>
          ${m.error ? `<div class="notice warn">${esc(m.error)}</div>` : ''}
          <div>
            <button type="button" class="btn primary" ${m.busy ? 'disabled' : ''} onclick="KaizenRobotImages.handleModalEdit()">${m.busy ? '⏳ A editar com IA...' : '🪄 Editar, Guardar e Aplicar'}</button>
          </div>
        </div>
      ` : `
        <div style="display:grid;gap:12px">
          <div class="notice" style="font-size:11.5px">📱 Importe uma imagem diretamente do repositório do telefone ou computador. Ela é recortada automaticamente em quadrado HD (512×512) para ficar perfeita no formato circular e guardada no servidor.</div>
          <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
            <input type="file" accept="image/*" class="kri-input" style="flex:1" onchange="KaizenRobotImages.handleModalFileInput(this)">
            <input id="kriUploadName" class="kri-input" style="width:200px" value="${esc(m.uploadName)}" placeholder="Nome na galeria">
          </div>
          ${m.uploadPreviewUrl ? `
            <div style="display:flex;flex-direction:column;align-items:center;gap:10px;padding:14px;background:#040a0f;border:1px solid #00f5a0;border-radius:12px">
              <img src="${esc(m.uploadPreviewUrl)}" style="width:128px;height:128px;border-radius:50%;object-fit:cover;border:3px solid #00f5a0">
              <button type="button" class="btn primary" ${m.busy ? 'disabled' : ''} onclick="KaizenRobotImages.handleModalSaveUpload()">${m.busy ? '⏳ A guardar...' : '💾 Guardar na Galeria e Aplicar'}</button>
            </div>
          ` : ''}
          ${m.error ? `<div class="notice warn">${esc(m.error)}</div>` : ''}
        </div>
      `;

      backdrop.innerHTML = `
        <div class="kri-modal" onclick="event.stopPropagation()">
          <div class="kri-head">
            <div style="display:flex;align-items:center;gap:12px">
              <img src="${esc(currentUrl)}" style="width:46px;height:46px;border-radius:50%;object-fit:cover;border:2px solid #00f5a0" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='/assets/robots/kaizen-prime.jpg'">
              <div>
                <div style="font-size:14px;font-weight:900;color:#f8fafc">🖼️ Imagem do Robô</div>
                <div style="font-size:11.5px;color:#7dd3fc">${esc(m.robotName)}</div>
              </div>
            </div>
            <button type="button" class="close" onclick="KaizenRobotImages.closePicker()">×</button>
          </div>
          <div class="kri-tabs">
            <button type="button" class="kri-tab ${m.tab === 'gallery' ? 'active' : ''}" onclick="KaizenRobotImages.setModalTab('gallery')">🖼️ Galeria (${this.catalog.length})</button>
            <button type="button" class="kri-tab ${m.tab === 'generate' ? 'active' : ''}" onclick="KaizenRobotImages.setModalTab('generate')">✨ Gerar com IA (${this.imageModels.length})</button>
            <button type="button" class="kri-tab ${m.tab === 'edit' ? 'active' : ''}" onclick="KaizenRobotImages.setModalTab('edit')">🪄 Editar com IA</button>
            <button type="button" class="kri-tab ${m.tab === 'upload' ? 'active' : ''}" onclick="KaizenRobotImages.setModalTab('upload')">📱 Importar Foto</button>
          </div>
          <div class="kri-body">${bodyHtml}</div>
        </div>
      `;
    },

    // ==================== MULTI-AI MANAGEMENT TAB ("5. Imagens IA") ====================
    async handleMultiAiGenerate() {
      this.syncMultiAiInputsToState();
      const s = this.mAiState;
      const prompt = String(s.genPrompt || '').trim();
      const name = String(s.genName || 'Avatar Robô IA').trim();
      const style = s.genStyle || '';
      const rawModel = s.genModel || (this.imageModels[0] ? modelValue(this.imageModels[0]) : 'gemini::gemini-3.1-flash-lite-image');
      if (!prompt) { s.error = 'Descreva a imagem que pretende gerar.'; window.KaizenMultiAi?.renderPanel(); return; }
      s.busy = true;
      s.error = '';
      window.KaizenMultiAi?.renderPanel();
      try {
        const res = await this.generateImageViaApi(prompt, name, style, rawModel);
        s.lastGenerated = { ...res.image, latencyMs: res.latencyMs, switchedFrom: res.switchedFrom };
        s.editSourceUrl = res.image.url;
        s.editSourceName = res.image.name;
        toast(`✨ "${res.image.name}" gerada (${res.image.provider}/${res.image.model}) e guardada na galeria!`);
      } catch (err) {
        s.error = err.message;
        toast(`❌ ${err.message}`);
      } finally {
        s.busy = false;
        window.KaizenMultiAi?.renderPanel();
      }
    },

    async handleMultiAiEdit() {
      this.syncMultiAiInputsToState();
      const s = this.mAiState;
      const prompt = String(s.editPrompt || '').trim();
      const name = String(s.editName || 'Avatar Editado IA').trim();
      const rawModel = s.editModel || (this.imageEditModels[0] ? modelValue(this.imageEditModels[0]) : 'gemini::gemini-3.1-flash-lite-image');
      const srcUrl = s.editSourceUrl || '/assets/robots/kaizen-prime.jpg';
      if (!prompt) { s.error = 'Descreva a edição desejada.'; window.KaizenMultiAi?.renderPanel(); return; }
      s.busy = true;
      s.error = '';
      window.KaizenMultiAi?.renderPanel();
      try {
        const isData = srcUrl.startsWith('data:image/');
        const res = await this.editImageViaApi({
          prompt,
          name,
          sourceUrl: isData ? '' : srcUrl,
          sourceDataUrl: isData ? srcUrl : '',
          rawModelValue: rawModel
        });
        s.lastGenerated = { ...res.image, latencyMs: res.latencyMs };
        s.editSourceUrl = res.image.url;
        s.editSourceName = res.image.name;
        toast(`🪄 "${res.image.name}" editada e guardada na galeria!`);
      } catch (err) {
        s.error = err.message;
        toast(`❌ ${err.message}`);
      } finally {
        s.busy = false;
        window.KaizenMultiAi?.renderPanel();
      }
    },

    async handleMultiAiFileUpload(inputEl) {
      const file = inputEl?.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await compressImageFileToSquareDataUrl(file, 512);
        const name = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Foto Importada';
        const img = await this.uploadImageViaApi(dataUrl, name);
        this.mAiState.lastGenerated = img;
        this.mAiState.editSourceUrl = img.url;
        this.mAiState.editSourceName = img.name;
        this.mAiState.error = '';
        toast(`📱 "${img.name}" importada e guardada na galeria!`);
      } catch (err) {
        this.mAiState.error = err.message;
        toast(`❌ ${err.message}`);
      }
      window.KaizenMultiAi?.renderPanel();
    },

    pickForMultiAiEdit(imageId) {
      this.syncMultiAiInputsToState();
      const img = this.catalog.find(i => i.id === imageId);
      if (!img) return;
      this.mAiState.editSourceUrl = img.url;
      this.mAiState.editSourceName = img.name;
      window.KaizenMultiAi?.renderPanel();
    },

    renderMultiAiImagesTabHtml() {
      const s = this.mAiState;
      const editSrc = s.editSourceUrl || '/assets/robots/kaizen-prime.jpg';
      const customImgs = this.catalog.filter(i => i.isCustom);
      const flagship = this.catalog.filter(i => i.isFlagship);
      const curGenModel = s.genModel || (this.imageModels[0] ? modelValue(this.imageModels[0]) : 'gemini::gemini-3.1-flash-lite-image');
      const curEditModel = s.editModel || (this.imageEditModels[0] ? modelValue(this.imageEditModels[0]) : 'gemini::gemini-3.1-flash-lite-image');

      return `
        <div style="display:grid;gap:12px">
          <div class="kma-card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
            <div>
              <b style="color:#f3e8ff;font-size:13px">🎨 Estúdio de Imagens IA Multi-Fornecedor (Galeria Global)</b>
              <div style="font-size:11px;color:#94a3b8">
                Galeria: <b style="color:#00f5a0">${this.catalog.length} imagens</b> (${this.builtinCount} nativas + ${customImgs.length} criadas/importadas) ·
                Modelos descobertos: <b style="color:#38bdf8">${this.imageModels.length}</b> (<b style="color:${this.freeImageModelsCount > 0 ? '#00f5a0' : '#fbbf24'}">${this.freeImageModelsCount} grátis</b>)
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn small" style="border-color:#7c3aed;color:#e9d5ff" onclick="KaizenRobotImages.refreshImageModels(true)">🔄 Atualizar Modelos</button>
              <label class="btn small" style="border-color:#38bdf8;color:#7dd3fc;cursor:pointer">
                📱 Importar do Telefone/PC
                <input type="file" accept="image/*" style="display:none" onchange="KaizenRobotImages.handleMultiAiFileUpload(this)">
              </label>
            </div>
          </div>

          <div class="kma-card">
            <b style="color:#cbd5e1;font-size:11.5px;display:block;margin-bottom:6px">📡 Estado Real de Geração de Imagem por Fornecedor</b>
            ${this.renderProvidersStatusHtml(false)}
          </div>

          ${s.lastGenerated ? `
            <div class="kri-preview-card">
              <img src="${esc(s.lastGenerated.url)}" style="width:92px;height:92px;border-radius:50%;object-fit:cover;border:2px solid #00f5a0" referrerpolicy="no-referrer">
              <div style="flex:1;min-width:190px">
                <div style="font-size:12.5px;font-weight:900;color:#00f5a0">✓ Imagem Guardada na Galeria!</div>
                <div style="font-size:12px;color:#f8fafc;margin-top:2px"><b>${esc(s.lastGenerated.name)}</b></div>
                <div style="font-size:10.5px;color:#94a3b8;margin-top:2px">
                  ${s.lastGenerated.provider ? `Fornecedor: <b style="color:#7dd3fc">${esc(s.lastGenerated.provider)}</b> · Modelo: ${esc(s.lastGenerated.model || '')}` : 'Importada do dispositivo'}
                  ${s.lastGenerated.latencyMs ? ` · ${s.lastGenerated.latencyMs}ms` : ''}
                </div>
                ${s.lastGenerated.switchedFrom ? `<div style="font-size:10px;color:#ffd166;margin-top:2px">Alternado automaticamente de ${esc(s.lastGenerated.switchedFrom)}</div>` : ''}
              </div>
              <button type="button" class="btn small" style="border-color:#a855f7;color:#e9d5ff" onclick="KaizenRobotImages.pickForMultiAiEdit('${esc(s.lastGenerated.id)}')">🪄 Editar Esta</button>
            </div>
          ` : ''}

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px">
            <div class="kma-card">
              <b style="color:#38bdf8;font-size:12.5px">✨ Gerar Nova Imagem de Robô</b>
              <div style="display:grid;gap:7px;margin-top:8px">
                <input id="kmaImgGenName" class="kma-select" placeholder="Nome do avatar (ex.: Samurai Quant)" value="${esc(s.genName)}" oninput="KaizenRobotImages.mAiState.genName=this.value">
                <select id="kmaImgGenModel" class="kma-select" onchange="KaizenRobotImages.mAiState.genModel=this.value">
                  ${this.buildModelOptionsHtml(false, curGenModel)}
                </select>
                <select id="kmaImgGenStyle" class="kma-select" onchange="KaizenRobotImages.mAiState.genStyle=this.value">
                  <option value="" ${!s.genStyle ? 'selected' : ''}>Estilo automático</option>
                  ${STYLE_PRESETS.map(p => `<option value="${esc(p)}" ${s.genStyle === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
                </select>
                <textarea id="kmaImgGenPrompt" class="kma-select" style="min-height:68px" placeholder="Descreva o robô (ex.: Robô águia prateado com viseira verde néon e circuito dourado)..." oninput="KaizenRobotImages.mAiState.genPrompt=this.value">${esc(s.genPrompt)}</textarea>
                <button type="button" class="btn small primary" ${s.busy ? 'disabled' : ''} onclick="KaizenRobotImages.handleMultiAiGenerate()">${s.busy ? '⏳ A processar...' : '✨ Gerar e Guardar na Galeria'}</button>
              </div>
            </div>

            <div class="kma-card">
              <b style="color:#c084fc;font-size:12.5px">🪄 Editar Imagem com IA</b>
              <div style="display:flex;gap:10px;align-items:center;margin:8px 0">
                <img src="${esc(editSrc)}" style="width:64px;height:64px;border-radius:50%;object-fit:cover;border:2px solid #a855f7" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='/assets/robots/kaizen-prime.jpg'">
                <div style="font-size:11px;color:#cbd5e1">Base selecionada: <b>${esc(s.editSourceName || 'Kaizén Prime 3D')}</b><br><span style="color:#64748b">Clique numa imagem abaixo para trocar a base.</span></div>
              </div>
              <div style="display:grid;gap:7px">
                <input id="kmaImgEditName" class="kma-select" placeholder="Nome da versão editada" value="${esc(s.editName)}" oninput="KaizenRobotImages.mAiState.editName=this.value">
                <select id="kmaImgEditModel" class="kma-select" onchange="KaizenRobotImages.mAiState.editModel=this.value">
                  ${this.buildModelOptionsHtml(true, curEditModel)}
                </select>
                <textarea id="kmaImgEditPrompt" class="kma-select" style="min-height:58px" placeholder="Ex.: Adicionar olhos vermelhos brilhantes, armadura dourada e raios azuis..." oninput="KaizenRobotImages.mAiState.editPrompt=this.value">${esc(s.editPrompt)}</textarea>
                <button type="button" class="btn small" style="border-color:#a855f7;color:#e9d5ff" ${s.busy ? 'disabled' : ''} onclick="KaizenRobotImages.handleMultiAiEdit()">${s.busy ? '⏳ A editar...' : '🪄 Editar e Guardar Nova Versão'}</button>
              </div>
            </div>
          </div>

          ${s.error ? `<div class="notice warn">${esc(s.error)}</div>` : ''}

          <div class="kma-card">
            <b style="color:#00f5a0;font-size:12px;display:block;margin-bottom:8px">💾 Imagens Criadas &amp; Importadas Guardadas (${customImgs.length})</b>
            ${customImgs.length ? `
              <div class="kri-grid">
                ${customImgs.map(img => `
                  <div class="kri-item" onclick="KaizenRobotImages.pickForMultiAiEdit('${esc(img.id)}')">
                    <button type="button" class="kri-del-btn" title="Remover" onclick="event.stopPropagation();KaizenRobotImages.deleteCustomImage('${esc(img.id)}')">×</button>
                    <img src="${esc(img.url)}" alt="${esc(img.name)}" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='/assets/robots/kaizen-prime.jpg'">
                    <div style="font-size:10px;font-weight:700;color:#e2e8f0">${esc(img.name)}</div>
                    <div style="font-size:9px;color:#00f5a0">${esc(img.provider || img.category)}</div>
                  </div>
                `).join('')}
              </div>
            ` : `<div style="font-size:11px;color:#94a3b8;padding:8px 0">Ainda não há imagens geradas/importadas guardadas nesta conta. Importe uma foto do telefone/PC ou gere com IA quando um fornecedor tiver quota/créditos ativos.</div>`}
          </div>

          <div class="kma-card">
            <b style="color:#f1f5f9;font-size:12px;display:block;margin-bottom:8px">🤖 Avatares 3D Nativos Principais (clique para usar como base de edição)</b>
            <div class="kri-grid">
              ${flagship.map(img => `
                <div class="kri-item" onclick="KaizenRobotImages.pickForMultiAiEdit('${esc(img.id)}')">
                  <img src="${esc(img.url)}" alt="${esc(img.name)}" referrerpolicy="no-referrer">
                  <div style="font-size:10px;font-weight:700;color:#e2e8f0">${esc(img.name)}</div>
                  <div style="font-size:9px;color:#7dd3fc">3D Base</div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      `;
    }
  };

  window.KaizenRobotImages = KaizenRobotImages;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => KaizenRobotImages.init());
  } else {
    KaizenRobotImages.init();
  }
})(window);
