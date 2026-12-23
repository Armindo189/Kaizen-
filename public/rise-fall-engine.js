/**
 * ============================================================================
 * KAIZÉN RISE AND FALL ENGINE — DERIV PRO BOT
 * - Módulo independente e completo para contratos Rise e Fall (CALL / PUT em ticks)
 * - 10 gráficos simultâneos com dimensões, modelos operacionais e responsividade da Híbrida Dash
 * - Varredura paralela em TODOS os 10 gráficos ativos com entrada instantânea (zero tick de espera)
 * - Execução direta em 1 único ciclo WebSocket (buy: 1 + subscribe: 1) sem atraso artificial
 * - Continuação opcional após perda (ignora cooldown até N ticks de preço consecutivos)
 * - Motor de estratégias próprio (KAIZÉN AI, Construtor Simples, Construtor Profissional)
 * ============================================================================
 */
(function (window) {
  'use strict';

  const RISE_FALL_MARKETS_DEF = [
    { id: 'R_10', name: 'Volatility 10 Index', short: 'V10', pip: 3 },
    { id: 'R_25', name: 'Volatility 25 Index', short: 'V25', pip: 3 },
    { id: 'R_50', name: 'Volatility 50 Index', short: 'V50', pip: 4 },
    { id: 'R_75', name: 'Volatility 75 Index', short: 'V75', pip: 4 },
    { id: 'R_100', name: 'Volatility 100 Index', short: 'V100', pip: 2 },
    { id: '1HZ10V', name: 'Volatility 10 (1s) Index', short: 'V10 1s', pip: 2 },
    { id: '1HZ25V', name: 'Volatility 25 (1s) Index', short: 'V25 1s', pip: 2 },
    { id: '1HZ50V', name: 'Volatility 50 (1s) Index', short: 'V50 1s', pip: 4 },
    { id: '1HZ75V', name: 'Volatility 75 (1s) Index', short: 'V75 1s', pip: 4 },
    { id: '1HZ100V', name: 'Volatility 100 (1s) Index', short: 'V100 1s', pip: 2 }
  ];

  function getDerivPublicWsUrl() {
    return window.PUBLIC_WS || 'wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL';
  }

  const RISE_FALL_PREFS_LS = 'deriv_pro_rise_fall_prefs_v2';
  const RISE_FALL_STRATEGIES_LS = 'deriv_pro_rise_fall_strategies_v2';
  const RF_CUSTOM_MG_LS = 'deriv_pro_rf_custom_martingales_v1';

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(str ?? ''));
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function log(tag, msg) {
    if (typeof window.log === 'function') window.log(tag, `[Rise&Fall] ${msg}`);
    else console.log(`[Rise&Fall][${tag}] ${msg}`);
  }

  function toast(msg) {
    if (typeof window.toast === 'function') window.toast(msg);
  }

  class RiseFallEngineClass {
    constructor() {
      this.running = false;
      this.mode = 'simulado'; // 'simulado' ou 'real'
      this.globalWindow = 25; // 5, 10, 15, 25, 50, 100
      this.cooldownEnabled = true;
      this.cooldownSeconds = 5;
      this.cooldownRemaining = 0;
      this.cooldownUntil = null;
      this.cooldownTimer = null;
      this.isEvaluating = false;
      this.isExecutingTrade = false;
      this.activeStrategyId = 'rf-momentum';
      this.activeStudioTab = 'ai';
      this.domRendered = false;

      this.flowStage = 'idle';
      this.lastResultLabel = '';
      this.lastResultUntil = 0;

      // Estado de continuação opcional pós-perda (ignora cooldown)
      this.continuation = {
        active: false,
        count: 0,
        maxTicks: 0,
        graphIndex: -1,
        lastAction: null
      };

      this.risk = {
        stake: 0.35,
        stopWin: 20,
        stopLoss: 50,
        maxStake: 25,
        duration: 1, // ticks
        martingaleType: 'classic', // 'none', 'classic', 'parcels', 'custom', 'custom_studio'
        martingaleFactor: 2.1,
        martingaleParts: 2,
        martingaleCustom: '0.70,1.50,3.20,6.80',
        customMartingaleId: '',
        customMartingaleName: ''
      };

      this.currentLossStreak = 0;
      this.currentStake = 0.35;
      this.recoveryDebt = 0;
      this._stopReasonPending = null;

      // Buffers de alta velocidade (<0.3s dispatch + zero bloqueio DOM)
      this._pendingBuyReqs = {};
      this.settledBalancePending = {};
      this._preparedSignalOrder = null;
      this._preparedContinuationOrder = null;
      this._scheduledCardIndices = new Set();
      this._cardRafId = null;
      this.lastDispatchLatencyMs = 0;
      this._cascadeCounter = 0;
      this._cascadesById = {};
      this._histCounter = 0;

      // Estado do Estúdio Martingale Personalizado Rise & Fall
      this.rfCmg = {
        items: [],
        authorizations: [],
        consultations: [],
        editingId: null,
        deleteConfirmId: null,
        selectedMgIdForConsult: '',
        selectedStratIdForConsult: '',
        consultDirection: 'CALL',
        consultMarket: '1HZ100V',
        consultDuration: 1,
        lastConsultationReport: null,
        isConsulting: false,
        isIndividualConsulting: false,
        hydratedOnce: false
      };
      this._loadLocalCustomMartingaleStore();

      this.stats = {
        balance: 100.00,
        profit: 0.00,
        winrate: 0,
        ops: 0,
        wins: 0,
        losses: 0
      };

      this.activeContracts = {};
      this.earlyPocBuffer = {};
      this.history = [];
      this.smsLogs = [];

      this.strategies = this.loadSavedStrategies();

      this.graphs = RISE_FALL_MARKETS_DEF.map((def, idx) => ({
        index: idx,
        marketId: def.id,
        name: def.name,
        short: def.short,
        pip: def.pip,
        enabled: true,
        isCompact: false,
        price: 0,
        prevPrice: 0,
        tickSeq: 0,
        ticks: [], // { price, epoch, move: 'up'|'down'|'flat', seq }
        stats: {
          upCount: 0,
          downCount: 0,
          flatCount: 0,
          upPct: 50,
          downPct: 50,
          currentStreak: { type: 'none', count: 0 }
        },
        ws: null,
        pingTimer: null,
        reconnectTimer: null,
        lastTickAt: 0,
        connected: false,
        lastEvalTickKey: '',
        totalTrades: 0,
        profit: 0,
        lastResultText: 'Sem operações ainda',
        lastResultWin: null,
        pendingOrder: null,
        pendingSimSettlements: [],
        pendingCooldownVirtual: null,
        pendingWaitSignal: null,
        activeCascade: {
          active: false,
          id: null,
          strategyId: null,
          direction: null,
          firedIndices: [],
          ops: [],
          sequenceFinished: false,
          baseLossStreak: 0,
          baseDebt: 0,
          baseStake: 0.35,
          lastTickSeq: 0,
          completedDirection: null,
          completedTickSeq: 0
        }
      }));

      const saved = this.loadPrefs();
      if (saved) {
        if ([5, 10, 15, 25, 50, 100].includes(Number(saved.globalWindow))) {
          this.globalWindow = Number(saved.globalWindow);
        }
        if (typeof saved.cooldownEnabled === 'boolean') this.cooldownEnabled = saved.cooldownEnabled;
        if (Number.isFinite(saved.cooldownSeconds)) this.cooldownSeconds = saved.cooldownSeconds;
        if (saved.risk && typeof saved.risk === 'object') {
          Object.assign(this.risk, saved.risk);
        }
        if (saved.activeStrategyId && this.strategies.some(s => s.id === saved.activeStrategyId)) {
          this.activeStrategyId = saved.activeStrategyId;
        }
        if (saved.markets && Array.isArray(saved.markets)) {
          saved.markets.forEach((mktId, i) => {
            if (this.graphs[i] && mktId) {
              const def = RISE_FALL_MARKETS_DEF.find(m => m.id === mktId);
              if (def) {
                this.graphs[i].marketId = def.id;
                this.graphs[i].name = def.name;
                this.graphs[i].short = def.short;
                this.graphs[i].pip = def.pip;
              }
            }
          });
        }
        if (saved.enabled && Array.isArray(saved.enabled)) {
          saved.enabled.forEach((en, i) => { if (this.graphs[i]) this.graphs[i].enabled = !!en; });
        }
        if (saved.compact && Array.isArray(saved.compact)) {
          saved.compact.forEach((cp, i) => { if (this.graphs[i]) this.graphs[i].isCompact = !!cp; });
        }
      }
      this.currentStake = Number(this.risk.stake || 0.35);
      this._prebuildNextOrders();
    }

    normalizeStrategy(raw) {
      if (!raw || typeof raw !== 'object') return raw;
      const s = { ...raw };
      if (!s.targetScope) {
        s.targetScope = (s.origin === 'manual_pro' && Number.isInteger(s.primaryGraph)) ? 'single' : 'all';
      }
      s.independentTickMode = Boolean(s.independentTickMode);
      s.engine = (s.engine === 'free_js' && typeof s.scriptCode === 'string' && s.scriptCode.trim()) ? 'free_js' : 'classic';
      if (typeof s.scriptCode !== 'string') s.scriptCode = '';
      s.waitTicks = Math.max(0, Math.min(15, Math.round(Number(s.waitTicks ?? 0) || 0)));
      if (!s.continueOnLoss || typeof s.continueOnLoss !== 'object') {
        s.continueOnLoss = { enabled: false, maxTicks: 3, direction: 'same' };
      } else {
        s.continueOnLoss = {
          enabled: Boolean(s.continueOnLoss.enabled),
          maxTicks: Math.max(1, Math.min(50, Math.round(Number(s.continueOnLoss.maxTicks || 3)))),
          direction: s.continueOnLoss.direction === 'reverse' ? 'reverse' : 'same'
        };
      }
      return s;
    }

    loadSavedStrategies() {
      const defaults = this.getDefaultStrategies();
      try {
        const raw = localStorage.getItem(RISE_FALL_STRATEGIES_LS);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed) || !parsed.length) return defaults;
        const map = new Map(defaults.map(s => [s.id, this.normalizeStrategy(s)]));
        parsed.forEach(p => {
          if (!p || !p.id) return;
          // Garantir que as estratégias do sistema nunca fiquem presas a 1 gráfico só
          if (p.origin === 'system') {
            p.targetScope = 'all';
            delete p.primaryGraph;
          }
          map.set(p.id, this.normalizeStrategy(p));
        });
        return Array.from(map.values());
      } catch (_) {
        return defaults;
      }
    }

    saveStrategies() {
      try {
        localStorage.setItem(RISE_FALL_STRATEGIES_LS, JSON.stringify(this.strategies));
      } catch (_) {}
    }

    getDefaultStrategies() {
      const now = new Date().toISOString();
      return [
        {
          id: 'rf-momentum',
          name: 'KAIZÉN IMPULSO CONTÍNUO',
          type: 'rise_fall',
          origin: 'system',
          targetScope: 'all',
          description: 'Analisa todos os gráficos ativos simultaneamente: 3 subidas consecutivas entram em Subida na hora; 3 descidas consecutivas entram em Descida na hora.',
          rules: [
            { type: 'streak', streakType: 'up', count: 3, action: 'RISE', label: '3 Subidas Consecutivas → Comprar Subida' },
            { type: 'streak', streakType: 'down', count: 3, action: 'FALL', label: '3 Descidas Consecutivas → Comprar Descida' }
          ],
          contractDuration: 1,
          continueOnLoss: { enabled: false, maxTicks: 3, direction: 'same' },
          createdAt: now
        },
        {
          id: 'rf-reversal',
          name: 'KAIZÉN REVERSÃO DE MOVIMENTO',
          type: 'rise_fall',
          origin: 'system',
          targetScope: 'all',
          description: 'Analisa todos os gráficos ativos simultaneamente: após 3 descidas + 1 subida entra em Subida na hora; após 3 subidas + 1 descida entra em Descida na hora.',
          rules: [
            { type: 'reversal', prevStreakType: 'down', count: 3, confirmMove: 'up', action: 'RISE', label: 'Após 3 Descidas + 1 Subida → Comprar Subida' },
            { type: 'reversal', prevStreakType: 'up', count: 3, confirmMove: 'down', action: 'FALL', label: 'Após 3 Subidas + 1 Descida → Comprar Descida' }
          ],
          contractDuration: 1,
          continueOnLoss: { enabled: false, maxTicks: 3, direction: 'same' },
          createdAt: now
        }
      ];
    }

    getActiveStrategy() {
      return this.strategies.find(s => s.id === this.activeStrategyId) || this.strategies[0];
    }

    init() {
      this.renderWorkspace();
      this.syncStrategiesSelect();
      this.syncCooldownUI();
      this.syncRiskSummaryUI();
      this.renderHistory();
      this.renderSmsFeed();
      this.setFlowStage('idle', '⚪ Robô parado');
      this.connectAllGraphs();
      this.hydrateCustomMartingales().catch(() => {});
      log('INIT', 'Módulo Kaizén Rise and Fall carregado e conectado.');
    }

    onScreenActivated() {
      this.connectAllGraphs();
      this.renderWorkspace();
      this.syncStats();
      this.syncCooldownUI();
      this.syncRiskSummaryUI();
      this.renderHistory();
      this.renderSmsFeed();
      this.renderStrategyStudio();
      this.hydrateCustomMartingales().catch(() => {});
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          this.graphs.forEach((_, idx) => this.renderCard(idx));
        });
      }
    }

    loadPrefs() {
      try {
        const raw = localStorage.getItem(RISE_FALL_PREFS_LS);
        return raw ? JSON.parse(raw) : null;
      } catch (_) { return null; }
    }

    savePrefs() {
      try {
        const payload = {
          globalWindow: this.globalWindow,
          cooldownEnabled: this.cooldownEnabled,
          cooldownSeconds: this.cooldownSeconds,
          activeStrategyId: this.activeStrategyId,
          risk: this.risk,
          markets: this.graphs.map(g => g.marketId),
          enabled: this.graphs.map(g => g.enabled),
          compact: this.graphs.map(g => g.isCompact)
        };
        localStorage.setItem(RISE_FALL_PREFS_LS, JSON.stringify(payload));
      } catch (_) {}
    }

    exportWorkspace() {
      return {
        strategies: this.strategies,
        activeStrategyId: this.activeStrategyId,
        globalWindow: this.globalWindow,
        cooldownEnabled: this.cooldownEnabled,
        cooldownSeconds: this.cooldownSeconds,
        risk: this.risk,
        history: this.history.filter(h => !h.pending && !h.failed).slice(0, 100)
      };
    }

    hydrateWorkspace(data) {
      if (!data) return;
      if (Array.isArray(data.strategies) && data.strategies.length) {
        const map = new Map(this.strategies.map(s => [s.id, this.normalizeStrategy(s)]));
        data.strategies.forEach(s => {
          if (s && s.id) map.set(s.id, this.normalizeStrategy(s));
        });
        this.strategies = Array.from(map.values());
      }
      if (data.activeStrategyId) this.activeStrategyId = data.activeStrategyId;
      if ([5, 10, 15, 25, 50, 100].includes(Number(data.globalWindow))) {
        this.globalWindow = Number(data.globalWindow);
      }
      if (typeof data.cooldownEnabled === 'boolean') this.cooldownEnabled = data.cooldownEnabled;
      if (Number.isFinite(data.cooldownSeconds)) this.cooldownSeconds = data.cooldownSeconds;
      if (data.risk && typeof data.risk === 'object') Object.assign(this.risk, data.risk);
      if (Array.isArray(data.history)) this.history = data.history;
      this.syncStrategiesSelect();
      this.syncCooldownUI();
      this.renderWorkspace();
      this.renderHistory();
    }

    // ==========================================
    // FLUXO NEON ECG + SMS FEED (MODELO HÍBRIDA)
    // ==========================================
    setFlowStage(stage, message) {
      this.flowStage = stage;
      const box = document.getElementById('rfStatusBox');
      const msg = document.getElementById('rfStatusMsg');
      const dot = document.getElementById('rfStatusDot');

      const modAnalisar = document.getElementById('rfFlowModAnalisar');
      const modCondicao = document.getElementById('rfFlowModCondicao');
      const modSinal = document.getElementById('rfFlowModSinal');
      const modEntrada = document.getElementById('rfFlowModEntrada');
      const modCooldown = document.getElementById('rfFlowModCooldown');

      const ecg1 = document.getElementById('rfEcgConnector1');
      const ecg2 = document.getElementById('rfEcgConnector2');
      const ecg3 = document.getElementById('rfEcgConnector3');
      const ecg4 = document.getElementById('rfEcgConnector4');

      if (modAnalisar) modAnalisar.className = 'h-flow-module normal';
      if (modCondicao) modCondicao.className = 'h-flow-module normal';
      if (modSinal) modSinal.className = 'h-flow-module normal';
      if (modEntrada) modEntrada.className = 'h-flow-module normal';
      if (modCooldown) modCooldown.className = 'h-flow-module normal';

      if (ecg1) ecg1.className = 'h-ecg-connector';
      if (ecg2) ecg2.className = 'h-ecg-connector';
      if (ecg3) ecg3.className = 'h-ecg-connector';
      if (ecg4) ecg4.className = 'h-ecg-connector';

      if (box) box.classList.remove('active');

      switch (stage) {
        case 'idle':
          if (msg) msg.textContent = message || '⚪ Robô parado';
          if (dot) { dot.style.background = '#5a6e69'; dot.style.boxShadow = 'none'; }
          break;
        case 'analyzing':
          if (box) box.classList.add('active');
          if (msg) msg.textContent = message || '🟡 Robô analisando os ticks nos mercados ativos...';
          if (dot) { dot.style.background = '#00d2ff'; dot.style.boxShadow = '0 0 10px #00d2ff'; }
          if (modAnalisar) modAnalisar.className = 'h-flow-module active';
          if (ecg1) ecg1.className = 'h-ecg-connector active';
          break;
        case 'condition':
          if (box) box.classList.add('active');
          if (msg) msg.textContent = message || '🟦 Verificando condição...';
          if (dot) { dot.style.background = '#00d2ff'; dot.style.boxShadow = '0 0 10px #00d2ff'; }
          if (modAnalisar) modAnalisar.className = 'h-flow-module completed';
          if (modCondicao) modCondicao.className = 'h-flow-module active';
          if (ecg1) ecg1.className = 'h-ecg-connector active';
          if (ecg2) ecg2.className = 'h-ecg-connector active';
          break;
        case 'signal':
          if (box) box.classList.add('active');
          if (msg) msg.textContent = message || '🟦 Sinal encontrado!';
          if (dot) { dot.style.background = '#00d2ff'; dot.style.boxShadow = '0 0 10px #00d2ff'; }
          if (modAnalisar) modAnalisar.className = 'h-flow-module completed';
          if (modCondicao) modCondicao.className = 'h-flow-module completed';
          if (modSinal) modSinal.className = 'h-flow-module active';
          if (ecg1) ecg1.className = 'h-ecg-connector active fast';
          if (ecg2) ecg2.className = 'h-ecg-connector active fast';
          if (ecg3) ecg3.className = 'h-ecg-connector active fast';
          break;
        case 'entry':
        case 'continuation':
          if (box) box.classList.add('active');
          if (msg) msg.textContent = message || (stage === 'continuation' ? '🔁 Continuação instantânea no tick seguinte...' : '🟢 Executando entrada instantânea no mercado...');
          if (dot) { dot.style.background = stage === 'continuation' ? '#38bdf8' : '#00ffaa'; dot.style.boxShadow = `0 0 14px ${stage === 'continuation' ? '#38bdf8' : '#00ffaa'}`; }
          if (modAnalisar) modAnalisar.className = 'h-flow-module completed';
          if (modCondicao) modCondicao.className = 'h-flow-module completed';
          if (modSinal) modSinal.className = 'h-flow-module completed';
          if (modEntrada) modEntrada.className = 'h-flow-module entry-active';
          if (ecg1) ecg1.className = 'h-ecg-connector active fast';
          if (ecg2) ecg2.className = 'h-ecg-connector active fast';
          if (ecg3) ecg3.className = 'h-ecg-connector active fast';
          if (ecg4) ecg4.className = 'h-ecg-connector active fast';
          break;
        case 'cooldown':
          if (box) box.classList.add('active');
          if (msg) msg.textContent = message || `⏳ COOLDOWN ${this.cooldownRemaining}s`;
          if (dot) { dot.style.background = '#ffd166'; dot.style.boxShadow = '0 0 10px #ffd166'; }
          if (modAnalisar) modAnalisar.className = 'h-flow-module normal';
          if (modCondicao) modCondicao.className = 'h-flow-module normal';
          if (modSinal) modSinal.className = 'h-flow-module normal';
          if (modEntrada) modEntrada.className = 'h-flow-module completed';
          if (modCooldown) modCooldown.className = 'h-flow-module cooldown-active';
          if (ecg4) ecg4.className = 'h-ecg-connector active amber';
          break;
        case 'success':
          if (box) box.classList.add('active');
          if (msg) msg.textContent = message || '✅ Operação concluída com sucesso!';
          if (dot) { dot.style.background = '#00f5a0'; dot.style.boxShadow = '0 0 10px #00f5a0'; }
          if (modAnalisar) modAnalisar.className = 'h-flow-module completed';
          if (modCondicao) modCondicao.className = 'h-flow-module completed';
          if (modSinal) modSinal.className = 'h-flow-module completed';
          if (modEntrada) modEntrada.className = 'h-flow-module completed';
          break;
        case 'error':
          if (msg) msg.textContent = message || '❌ Erro na análise/operação';
          if (dot) { dot.style.background = '#ff4d6d'; dot.style.boxShadow = '0 0 10px #ff4d6d'; }
          break;
      }
    }

    pushSms(text, kind = 'info', skipDom = false) {
      const entry = {
        id: `rfsms-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        time: new Date().toLocaleTimeString(),
        kind,
        text: String(text || '')
      };
      this.smsLogs.unshift(entry);
      if (this.smsLogs.length > 40) this.smsLogs.pop();
      if (!skipDom) this.renderSmsFeed();
      return entry;
    }

    renderSmsFeed() {
      const feed = document.getElementById('rfSmsFeed');
      if (!feed) return;
      if (!this.smsLogs.length) {
        feed.innerHTML = '<div style="color:#5a736e;text-align:center">SMS Rise &amp; Fall · Sinais, entradas instantâneas, continuações e resultados ao vivo.</div>';
        return;
      }
      feed.innerHTML = this.smsLogs.map(item => {
        const color = item.kind === 'win'
          ? '#00f5a0'
          : (item.kind === 'loss'
            ? '#ff5570'
            : (item.kind === 'virtual'
              ? '#ffd166'
              : (item.kind === 'continuation' ? '#38bdf8' : '#8ce3cc')));
        const border = item.kind === 'win'
          ? 'rgba(0,245,160,0.28)'
          : (item.kind === 'loss'
            ? 'rgba(255,85,112,0.28)'
            : (item.kind === 'virtual'
              ? 'rgba(255,209,102,0.28)'
              : (item.kind === 'continuation' ? 'rgba(56,189,248,0.45)' : 'rgba(28,55,59,0.7)')));
        return `<div style="display:flex;justify-content:space-between;gap:8px;padding:4px 7px;background:#09171a;border-left:2px solid ${border};border-radius:5px;color:${color}"><span>${esc(item.text)}</span><small style="color:#5a736e;white-space:nowrap">${esc(item.time)}</small></div>`;
      }).join('');
    }

    // ==========================================
    // WEBSOCKETS INDEPENDENTES POR GRÁFICO
    // ==========================================
    connectAllGraphs() {
      this.graphs.forEach((g, idx) => {
        if (g.enabled && (!g.ws || !g.connected)) {
          this.connectGraphWS(idx);
        } else if (!g.enabled) {
          this.disconnectGraphWS(idx);
        }
      });
      this.updateConnectionStatus();
    }

    disconnectGraphWS(idx) {
      const graph = this.graphs[idx];
      if (!graph) return;
      if (graph.reconnectTimer) {
        clearTimeout(graph.reconnectTimer);
        graph.reconnectTimer = null;
      }
      if (graph.pingTimer) {
        clearInterval(graph.pingTimer);
        graph.pingTimer = null;
      }
      if (graph.ws) {
        const oldWs = graph.ws;
        graph.ws = null;
        try {
          if (oldWs.readyState === 1) {
            oldWs.send(JSON.stringify({ forget_all: 'ticks', req_id: 8700 + idx }));
          }
          oldWs.close();
        } catch (_) {}
      }
      graph.connected = false;
    }

    connectGraphWS(idx) {
      const graph = this.graphs[idx];
      if (!graph || !graph.enabled) return;
      if (graph.ws && (graph.ws.readyState === 0 || graph.ws.readyState === 1)) return;

      this.disconnectGraphWS(idx);

      const mkt = graph.marketId;
      const wsUrl = getDerivPublicWsUrl();

      try {
        const ws = new WebSocket(wsUrl);
        graph.ws = ws;
        graph.connected = false;

        ws.onopen = () => {
          if (graph.ws !== ws || !graph.enabled) return;
          graph.connected = true;
          graph.lastTickAt = Date.now();
          this.updateConnectionStatus();
          this._scheduleCardRender(idx);
          try {
            ws.send(JSON.stringify({
              ticks_history: mkt,
              end: 'latest',
              count: 100,
              style: 'ticks',
              subscribe: 1,
              req_id: 8500 + idx
            }));
          } catch (e) {
            log('WARN', `Erro ao subscrever histórico/ticks de ${mkt}: ${e.message}`);
          }
          if (graph.pingTimer) clearInterval(graph.pingTimer);
          graph.pingTimer = setInterval(() => {
            if (graph.ws === ws && ws.readyState === 1) {
              try { ws.send(JSON.stringify({ ping: 1, req_id: 8900 + idx })); } catch (_) {}
            }
          }, 20000);
        };

        ws.onmessage = (event) => {
          if (graph.ws !== ws || !graph.enabled) return;
          graph.lastTickAt = Date.now();
          try {
            const data = JSON.parse(event.data);
            if (data.msg_type === 'pong') return;
            if (data.msg_type === 'tick' && data.tick) {
              const tick = data.tick;
              if (!tick.symbol || tick.symbol === graph.marketId) {
                if (tick.pip_size !== undefined) graph.pip = Number(tick.pip_size);
                this.onGraphTick(idx, Number(tick.quote), Number(tick.epoch));
              }
            } else if (data.msg_type === 'history' && data.history) {
              this.onGraphHistory(idx, data.history, data.pip_size);
            }
          } catch (_) {}
        };

        ws.onerror = () => {
          if (graph.ws === ws) {
            graph.connected = false;
            this.updateConnectionStatus();
            try { ws.close(); } catch (_) {}
          }
        };

        ws.onclose = () => {
          if (graph.ws === ws) {
            if (graph.pingTimer) {
              clearInterval(graph.pingTimer);
              graph.pingTimer = null;
            }
            graph.connected = false;
            graph.ws = null;
            this.updateConnectionStatus();
            this._scheduleCardRender(idx);
            if (graph.enabled) {
              if (graph.reconnectTimer) clearTimeout(graph.reconnectTimer);
              graph.reconnectTimer = setTimeout(() => {
                if (graph.enabled && !graph.ws) this.connectGraphWS(idx);
              }, 1200);
            }
          }
        };
      } catch (_) {
        graph.connected = false;
        this.updateConnectionStatus();
      }
    }

    onGraphHistory(idx, historyData, pipSize) {
      const graph = this.graphs[idx];
      if (!graph || !historyData) return;
      if (pipSize !== undefined) graph.pip = Number(pipSize);

      const prices = Array.isArray(historyData.prices) ? historyData.prices : [];
      const times = Array.isArray(historyData.times) ? historyData.times : [];
      if (!prices.length) return;

      const parsed = [];
      for (let i = 0; i < prices.length; i++) {
        const price = Number(prices[i]);
        const epoch = Number(times[i] || (Math.floor(Date.now() / 1000) - (prices.length - i)));
        if (!Number.isFinite(price)) continue;
        const prev = i > 0 ? parsed[parsed.length - 1]?.price ?? price : price;
        let move = 'flat';
        if (i > 0) {
          if (price > prev) move = 'up';
          else if (price < prev) move = 'down';
        }
        graph.tickSeq++;
        parsed.push({ price, epoch, move, seq: graph.tickSeq });
      }

      const maxW = Math.max(100, Math.min(250, this.globalWindow * 2.5));
      graph.ticks = parsed.length > maxW ? parsed.slice(parsed.length - maxW) : parsed;
      if (graph.ticks.length >= 2) {
        graph.prevPrice = graph.ticks[graph.ticks.length - 2].price;
        graph.price = graph.ticks[graph.ticks.length - 1].price;
      } else if (graph.ticks.length === 1) {
        graph.prevPrice = graph.ticks[0].price;
        graph.price = graph.ticks[0].price;
      }

      this.computeGraphStats(idx);
      this.renderCard(idx);
    }

    onGraphTick(idx, price, epoch) {
      const graph = this.graphs[idx];
      if (!graph || !Number.isFinite(price)) return;

      const lastTick = graph.ticks[graph.ticks.length - 1];
      if (lastTick && lastTick.epoch === epoch && lastTick.price === price) {
        return;
      }

      const prev = graph.price || price;
      graph.prevPrice = prev;
      graph.price = price;
      graph.tickSeq++;

      let move = 'flat';
      if (graph.ticks.length > 0) {
        if (price > prev) move = 'up';
        else if (price < prev) move = 'down';
      }

      graph.ticks.push({ price, epoch, move, seq: graph.tickSeq });
      const maxW = Math.max(100, Math.min(250, this.globalWindow * 2.5));
      if (graph.ticks.length > maxW) {
        graph.ticks = graph.ticks.slice(graph.ticks.length - maxW);
      }

      this.computeGraphStats(idx);

      // 1) Liquidações determinísticas concorrentes em modo simulado (suporta múltiplos contratos abertos simultâneos!)
      let settledAnyOnTick = false;
      if (Array.isArray(graph.pendingSimSettlements) && graph.pendingSimSettlements.length) {
        const remainingList = [];
        const settledItems = [];
        for (let i = 0; i < graph.pendingSimSettlements.length; i++) {
          const ps = graph.pendingSimSettlements[i];
          if (epoch > ps.entryEpoch || graph.tickSeq > ps.entryTickSeq) {
            ps.remaining--;
            if (ps.remaining <= 0) {
              settledAnyOnTick = true;
              settledItems.push(ps);
              continue;
            }
          }
          remainingList.push(ps);
        }
        graph.pendingSimSettlements = remainingList;
        this._syncGraphPendingOrder(idx);
        this._syncGlobalExecutingFlag();
        for (let i = 0; i < settledItems.length; i++) {
          const ps = settledItems[i];
          const win = ps.contractType === 'CALL' ? price > ps.entryPrice : price < ps.entryPrice;
          const payoutRatio = 1.95;
          const profit = win ? +(ps.stake * (payoutRatio - 1)).toFixed(2) : -ps.stake;
          this.onTradeResult({
            contractId: ps.contractId,
            historyId: ps.historyId || null,
            graphIndex: idx,
            market: graph.short,
            marketId: graph.marketId,
            contractType: ps.contractType,
            action: ps.action,
            stake: ps.stake,
            profit,
            payoutRatio,
            win,
            entryPrice: ps.entryPrice,
            exitPrice: price,
            isContinuation: Boolean(ps.isContinuation),
            continuationStep: ps.continuationStep || 0,
            continuationMax: ps.continuationMax || 0,
            cascadeId: ps.cascadeId || null,
            cascadeStep: ps.cascadeStep ?? null,
            independentTickMode: Boolean(ps.independentTickMode)
          });
        }
        if (settledAnyOnTick) this._scheduleCardRender(idx);
      }

      if (graph.pendingCooldownVirtual && (epoch > graph.pendingCooldownVirtual.entryEpoch || graph.tickSeq > graph.pendingCooldownVirtual.entryTickSeq)) {
        const pv = graph.pendingCooldownVirtual;
        pv.remaining--;
        if (pv.remaining <= 0) {
          graph.pendingCooldownVirtual = null;
          const win = pv.contractType === 'CALL' ? price > pv.entryPrice : price < pv.entryPrice;
          const profit = win ? +(pv.stake * 0.95).toFixed(2) : -pv.stake;
          this.pushSms(
            `${win ? '✅ VIRTUAL WIN' : '❌ VIRTUAL LOSS'} · ${graph.short} · ${pv.action} · ${profit >= 0 ? '+' : ''}$${profit.toFixed(2)}`,
            win ? 'win' : 'loss'
          );
          if (this._isCooldownActive()) {
            this.setFlowStage('cooldown', `⏳ COOLDOWN ${this.cooldownRemaining}s · Virtual ${graph.short}: ${win ? '✅ WIN' : '❌ LOSS'}`);
          }
        }
      }

      // 2) AVALIAÇÃO SÍNCRONA PRIORITÁRIA ANTES DE QUALQUER REDESENHO DE CANVAS (envio < 0.3s!)
      const activeStrat = this.getActiveStrategy();
      if (this.running && !(settledAnyOnTick && !activeStrat?.independentTickMode && this.isExecutingTrade)) {
        const tickKey = `${epoch}_${price}_${graph.tickSeq}`;
        if (graph.lastEvalTickKey !== tickKey) {
          graph.lastEvalTickKey = tickKey;
          this.evaluateOnIncomingGraph(idx, settledAnyOnTick);
        }
      }

      // 3) Renderização coalescida por rAF (zero bloqueio da thread principal antes do ws.send)
      this._scheduleCardRender(idx);
    }

    computeGraphStats(idx) {
      const graph = this.graphs[idx];
      if (!graph) return;
      const windowSize = Math.min(graph.ticks.length, this.globalWindow);
      const recent = graph.ticks.slice(-windowSize);

      let ups = 0, downs = 0, flats = 0;
      recent.forEach(t => {
        if (t.move === 'up') ups++;
        else if (t.move === 'down') downs++;
        else flats++;
      });

      const totalValid = ups + downs;
      const upPct = totalValid > 0 ? Math.round((ups / totalValid) * 100) : 50;
      const downPct = totalValid > 0 ? Math.round((downs / totalValid) * 100) : 50;

      let streakType = 'none';
      let streakCount = 0;
      for (let i = graph.ticks.length - 1; i >= 0; i--) {
        const m = graph.ticks[i].move;
        if (m === 'flat') continue;
        if (streakType === 'none') {
          streakType = m;
          streakCount = 1;
        } else if (m === streakType) {
          streakCount++;
        } else {
          break;
        }
      }

      graph.stats = {
        upCount: ups,
        downCount: downs,
        flatCount: flats,
        upPct,
        downPct,
        currentStreak: { type: streakType, count: streakCount }
      };
    }

    updateConnectionStatus() {
      const el = document.getElementById('rfConnectionText');
      const dot = document.getElementById('rfConnectionDot');
      const pill = document.getElementById('rfConnectionPill');
      const enabled = this.graphs.filter(g => g.enabled);
      const connected = enabled.filter(g => g.connected).length;
      if (el) {
        if (!enabled.length) el.textContent = 'TODOS DESLIGADOS';
        else if (connected === enabled.length) el.textContent = `MERCADO LIGADO (${connected}/${enabled.length} WS)`;
        else if (connected > 0) el.textContent = `CONECTANDO (${connected}/${enabled.length} WS)`;
        else el.textContent = 'RECONECTANDO...';
      }
      if (dot) {
        const active = connected > 0;
        dot.style.background = active ? '#00f5a0' : '#ff4d6d';
        dot.style.boxShadow = active ? '0 0 8px #00f5a0' : '0 0 6px #ff4d6d';
      }
      if (pill) pill.classList.toggle('offline', connected === 0);
    }

    // ==========================================
    // RENDERIZAÇÃO DE CARTÕES (MODELOS HÍBRIDA)
    // ==========================================
    renderWorkspace() {
      const grid = document.getElementById('rfCardsGrid');
      if (!grid) return;

      const activeStrat = this.getActiveStrategy();
      const stratTitle = activeStrat?.name || 'KAIZÉN TICK MOMENTUM';

      if (!this.domRendered || grid.children.length !== 10) {
        grid.innerHTML = this.graphs.map((g, idx) => `
          <div class="h-mkt-card ${g.isCompact ? 'is-compact' : ''} ${g.enabled ? '' : 'is-off'}" id="rfCard_${idx}">
            <div class="h-mkt-head">
              <div class="h-mkt-left">
                <span class="h-mkt-dot" id="rfDot_${idx}" style="background:${g.enabled ? (g.connected ? '#00f5a0' : '#ffd166') : '#ff4d6d'}"></span>
                <span class="h-mkt-title">#${idx + 1}</span>
                <select class="h-mkt-select" id="rfMktSelect_${idx}" onchange="RiseFallEngine.onMarketChange(${idx}, this.value)">
                  ${RISE_FALL_MARKETS_DEF.map(m => `<option value="${m.id}" ${m.id === g.marketId ? 'selected' : ''}>${m.short} (${m.name})</option>`).join('')}
                </select>
              </div>
              <div style="display:flex;gap:5px;align-items:center">
                <button type="button" class="h-toggle-btn ${g.enabled ? 'is-on' : 'is-off'}" id="rfToggle_${idx}" onclick="RiseFallEngine.toggleCard(${idx})">${g.enabled ? '● LIGADO' : '○ DESLIGADO'}</button>
                <button type="button" class="h-compact-btn ${g.isCompact ? 'compacted' : ''}" id="rfCompact_${idx}" onclick="RiseFallEngine.toggleCompact(${idx})">${g.isCompact ? 'EXPANDIR ↗' : '↙'}</button>
              </div>
            </div>

            <div class="h-card-meta-row">
              <span class="h-card-strat-pill" id="rfCardStrat_${idx}">${esc(stratTitle)}</span>
              <span class="h-card-status-pill" id="rfCardStatus_${idx}">${g.enabled ? 'PARADO' : 'DESLIGADO'}</span>
            </div>

            <div class="h-card-meta-row" style="margin-top:0">
              <div class="h-card-strat-pill" style="color:#38bdf8">
                Preço: <b id="rfPrice_${idx}" style="font-family:monospace;margin-left:4px">—</b>
                <span id="rfDelta_${idx}" style="font-size:9.5px;margin-left:5px;font-weight:800"></span>
              </div>
              <div class="h-card-status-pill" id="rfStreakBadge_${idx}" style="font-size:9.5px">
                Sem streak
              </div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 8px;background:#060e10;border:1px solid #132427;border-radius:6px;font-size:10px">
              <div>
                <b style="color:#00f5a0" id="rfUpStat_${idx}">RISE: 50% (0)</b>
                <span style="color:#64748b;margin:0 4px">·</span>
                <b style="color:#ff4d6d" id="rfDownStat_${idx}">FALL: 50% (0)</b>
              </div>
              <div style="color:#8ba7a0;font-size:9px" id="rfFlatStat_${idx}">
                Sem alt: 0
              </div>
            </div>

            <!-- TICK CHART CANVAS COM DIMENSÕES IDÊNTICAS À HÍBRIDA -->
            <div class="h-chart-area" id="rfChartArea_${idx}" style="padding:0;height:${g.isCompact ? '75px' : '132px'};min-height:${g.isCompact ? '75px' : '132px'}">
              <canvas id="rfCanvas_${idx}" style="width:100%;height:100%;display:block"></canvas>
            </div>

            <!-- MODELO DE RESULTADO DO CARD IDÊNTICO À HÍBRIDA -->
            <div class="h-card-result-row">
              <span id="rfCardLastRes_${idx}">Sem operações ainda</span>
              <span id="rfCardPL_${idx}" style="font-weight:800">$0.00 (0)</span>
            </div>
          </div>
        `).join('');
        this.domRendered = true;
      }

      this.graphs.forEach((_, idx) => this.renderCard(idx));
      this.syncStats();
      this.syncControlsUI();
    }

    _scheduleCardRender(idx) {
      this._scheduledCardIndices.add(idx);
      if (this._cardRafId) return;
      const run = () => {
        this._cardRafId = null;
        const indices = Array.from(this._scheduledCardIndices);
        this._scheduledCardIndices.clear();
        for (let i = 0; i < indices.length; i++) {
          this.renderCard(indices[i]);
        }
      };
      if (typeof window.requestAnimationFrame === 'function') {
        this._cardRafId = window.requestAnimationFrame(run);
      } else {
        this._cardRafId = setTimeout(run, 0);
      }
    }

    renderAllCards() {
      for (let i = 0; i < this.graphs.length; i++) {
        this.renderCard(i);
      }
    }

    renderCard(idx) {
      const g = this.graphs[idx];
      if (!g) return;

      const cardEl = document.getElementById(`rfCard_${idx}`);
      const toggleBtn = document.getElementById(`rfToggle_${idx}`);
      const compactBtn = document.getElementById(`rfCompact_${idx}`);
      const dotEl = document.getElementById(`rfDot_${idx}`);
      const mktSel = document.getElementById(`rfMktSelect_${idx}`);
      const stratPill = document.getElementById(`rfCardStrat_${idx}`);
      const statusPill = document.getElementById(`rfCardStatus_${idx}`);
      const priceEl = document.getElementById(`rfPrice_${idx}`);
      const deltaEl = document.getElementById(`rfDelta_${idx}`);
      const streakBadge = document.getElementById(`rfStreakBadge_${idx}`);
      const upEl = document.getElementById(`rfUpStat_${idx}`);
      const downEl = document.getElementById(`rfDownStat_${idx}`);
      const flatEl = document.getElementById(`rfFlatStat_${idx}`);
      const lastResEl = document.getElementById(`rfCardLastRes_${idx}`);
      const plEl = document.getElementById(`rfCardPL_${idx}`);
      const canvas = document.getElementById(`rfCanvas_${idx}`);

      if (cardEl) {
        cardEl.classList.toggle('is-compact', !!g.isCompact);
        cardEl.classList.toggle('is-off', !g.enabled);
      }
      if (toggleBtn) {
        toggleBtn.className = `h-toggle-btn ${g.enabled ? 'is-on' : 'is-off'}`;
        toggleBtn.textContent = g.enabled ? '● LIGADO' : '○ DESLIGADO';
      }
      if (compactBtn) {
        compactBtn.className = `h-compact-btn ${g.isCompact ? 'compacted' : ''}`;
        compactBtn.textContent = g.isCompact ? 'EXPANDIR ↗' : '↙';
      }
      if (dotEl) {
        dotEl.style.background = !g.enabled ? '#ff4d6d' : (g.connected ? '#00f5a0' : '#ffd166');
        dotEl.style.boxShadow = !g.enabled ? 'none' : (g.connected ? '0 0 6px #00f5a0' : '0 0 6px #ffd166');
      }
      if (mktSel && mktSel.value !== g.marketId) mktSel.value = g.marketId;

      if (stratPill) {
        const actStrat = this.getActiveStrategy();
        const actName = actStrat?.name || 'KAIZÉN TICK MOMENTUM';
        const avMini = (actStrat && window.KaizenRobotImages)
          ? window.KaizenRobotImages.avatarHtml(actStrat.id, actName, 16) + ' '
          : '';
        stratPill.innerHTML = `${avMini}<span>${esc(actName)}</span>`;
        stratPill.style.display = 'inline-flex';
        stratPill.style.alignItems = 'center';
        stratPill.style.gap = '4px';
      }

      if (statusPill) {
        let stCls = 'h-card-status-pill';
        let stTxt = 'PARADO';
        const openCount = this._getOpenCountForGraph(idx);
        const opIdx = this._getOperatingGraphIndex();
        const otherGraphOperating = opIdx >= 0 && opIdx !== idx;
        if (!g.enabled) {
          stCls += ' off'; stTxt = 'DESLIGADO';
        } else if (otherGraphOperating) {
          stCls += ' analyzing'; stTxt = 'ANALISANDO';
        } else if (this.continuation.active && this.continuation.graphIndex === idx) {
          stCls += ' operating'; stTxt = `CONTINUANDO ${this.continuation.count}/${this.continuation.maxTicks}`;
        } else if (openCount > 0 || g.pendingOrder) {
          stCls += ' operating'; stTxt = openCount > 1 ? `OPERANDO (${openCount})` : 'OPERANDO';
        } else if (g.pendingWaitSignal) {
          stCls += ' analyzing'; stTxt = `ESPERA ${g.pendingWaitSignal.remaining}t`;
        } else if (this.running && this._isCooldownActive(g) && !g.activeCascade?.active) {
          stCls += ' cooldown'; stTxt = `COOLDOWN ${this.cooldownRemaining}s`;
        } else if (this.running) {
          stCls += ' analyzing'; stTxt = g.activeCascade?.active ? `SEQUÊNCIA (${g.activeCascade.ops.length})` : 'ANALISANDO';
        }
        statusPill.className = stCls;
        statusPill.textContent = stTxt;
      }

      if (priceEl) priceEl.textContent = g.price > 0 ? Number(g.price).toFixed(g.pip) : '—';
      if (deltaEl) {
        if (!g.ticks.length) {
          deltaEl.textContent = '';
        } else {
          const diff = g.price - (g.prevPrice || g.price);
          if (diff > 0) {
            deltaEl.textContent = `▲ +${diff.toFixed(g.pip)}`;
            deltaEl.style.color = '#00f5a0';
          } else if (diff < 0) {
            deltaEl.textContent = `▼ ${diff.toFixed(g.pip)}`;
            deltaEl.style.color = '#ff4d6d';
          } else {
            deltaEl.textContent = `— 0.${'0'.repeat(Math.min(4, g.pip || 2))}`;
            deltaEl.style.color = '#94a3b8';
          }
        }
      }

      if (streakBadge) {
        const st = g.stats.currentStreak;
        if (st.type === 'up') {
          streakBadge.textContent = `▲ ${st.count} SUBIDAS`;
          streakBadge.className = 'h-card-status-pill operating';
        } else if (st.type === 'down') {
          streakBadge.textContent = `▼ ${st.count} DESCIDAS`;
          streakBadge.className = 'h-card-status-pill off';
        } else {
          streakBadge.textContent = 'Sem streak';
          streakBadge.className = 'h-card-status-pill';
        }
      }

      if (upEl) upEl.textContent = `RISE: ${g.stats.upPct}% (${g.stats.upCount})`;
      if (downEl) downEl.textContent = `FALL: ${g.stats.downPct}% (${g.stats.downCount})`;
      if (flatEl) flatEl.textContent = `Sem alt: ${g.stats.flatCount}`;

      if (lastResEl) {
        lastResEl.textContent = g.lastResultText || 'Sem operações ainda';
        lastResEl.style.color = g.lastResultWin === true ? '#00f5a0' : (g.lastResultWin === false ? '#ff5570' : '#8ba7a0');
      }
      if (plEl) {
        const p = Number(g.profit || 0);
        plEl.textContent = `${p >= 0 ? '+' : '-'}$${Math.abs(p).toFixed(2)} (${g.totalTrades || 0})`;
        plEl.style.color = p >= 0 ? '#00f5a0' : '#ff5570';
      }

      if (canvas) {
        this.drawTickChart(canvas, g.ticks, this.globalWindow);
      }
    }

    drawTickChart(canvas, ticks, windowSize) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const parent = canvas.parentElement;
      const w = (parent && parent.clientWidth) || canvas.clientWidth || 300;
      const h = (parent && parent.clientHeight) || canvas.clientHeight || 132;
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(w * dpr);
      const targetH = Math.round(h * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.clearRect(0, 0, w, h);

      ctx.fillStyle = '#020608';
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(23, 44, 48, 0.45)';
      ctx.lineWidth = 1;
      const stepX = Math.max(20, Math.floor(w / 8));
      const stepY = Math.max(16, Math.floor(h / 5));
      for (let x = 0; x < w; x += stepX) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      }
      for (let y = 0; y < h; y += stepY) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }

      const visible = ticks.slice(-windowSize);
      if (visible.length < 2) {
        ctx.fillStyle = '#475569';
        ctx.font = '10px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Aguardando ticks em tempo real...', w / 2, h / 2);
        return;
      }

      const prices = visible.map(t => t.price);
      let minP = Math.min(...prices);
      let maxP = Math.max(...prices);
      if (minP === maxP) { minP -= 1; maxP += 1; }
      const pad = (maxP - minP) * 0.12 || 1;
      minP -= pad; maxP += pad;

      const getX = (i) => (i / (visible.length - 1)) * (w - 24) + 12;
      const getY = (p) => h - 12 - ((p - minP) / (maxP - minP)) * (h - 24);

      ctx.save();
      ctx.shadowColor = 'rgba(56, 189, 248, 0.8)';
      ctx.shadowBlur = 8;
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      visible.forEach((t, i) => {
        const x = getX(i);
        const y = getY(t.price);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();

      const last = visible[visible.length - 1];
      const lx = getX(visible.length - 1);
      const ly = getY(last.price);
      const dotColor = last.move === 'up' ? '#00f5a0' : (last.move === 'down' ? '#ff4d6d' : '#38bdf8');

      ctx.save();
      ctx.shadowColor = dotColor;
      ctx.shadowBlur = 10;
      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(lx, ly, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    onMarketChange(idx, mktId) {
      const g = this.graphs[idx];
      if (!g || g.marketId === mktId) return;
      this.disconnectGraphWS(idx);
      g.marketId = mktId;
      const def = RISE_FALL_MARKETS_DEF.find(d => d.id === mktId);
      if (def) {
        g.name = def.name;
        g.short = def.short;
        g.pip = def.pip;
      }
      g.price = 0;
      g.prevPrice = 0;
      g.ticks = [];
      g.lastEvalTickKey = '';
      g.pendingWaitSignal = null;
      this._resetGraphCascade(g);
      this.computeGraphStats(idx);
      this.renderCard(idx);
      if (g.enabled) this.connectGraphWS(idx);
      this.updateConnectionStatus();
      toast(`Gráfico #${idx + 1} alterado para ${g.short} (WS independente)`);
      this.savePrefs();
    }

    toggleCard(idx) {
      const g = this.graphs[idx];
      if (!g) return;
      g.enabled = !g.enabled;
      if (g.enabled) this.connectGraphWS(idx);
      else {
        g.pendingOrder = null;
        g.pendingSimSettlements = [];
        g.pendingCooldownVirtual = null;
        g.pendingWaitSignal = null;
        this._resetGraphCascade(g);
        if (this.continuation.active && this.continuation.graphIndex === idx) {
          this.continuation = { active: false, count: 0, maxTicks: 0, graphIndex: -1, lastAction: null };
        }
        this._syncGlobalExecutingFlag();
        this.disconnectGraphWS(idx);
      }
      this.updateConnectionStatus();
      this.renderAllCards();
      this.syncControlsUI();
      this.savePrefs();
    }

    toggleCompact(idx) {
      const g = this.graphs[idx];
      if (!g) return;
      g.isCompact = !g.isCompact;
      const chartArea = document.getElementById(`rfChartArea_${idx}`);
      if (chartArea) {
        const h = g.isCompact ? '75px' : '132px';
        chartArea.style.height = h;
        chartArea.style.minHeight = h;
      }
      this.renderCard(idx);
      this.savePrefs();
    }

    setGlobalWindow(val) {
      const w = parseInt(val, 10);
      if ([5, 10, 15, 25, 50, 100].includes(w)) {
        this.globalWindow = w;
        toast(`Janela global definida para ${w} ticks`);
        this.graphs.forEach((_, idx) => this.computeGraphStats(idx));
        this.renderWorkspace();
        this.savePrefs();
      }
    }

    syncCooldownUI() {
      const sel = document.getElementById('rfCooldownEnabled');
      const inp = document.getElementById('rfCooldownSeconds');
      if (sel) sel.value = this.cooldownEnabled ? 'on' : 'off';
      if (inp) {
        if (document.activeElement !== inp) inp.value = String(this.cooldownSeconds || 5);
        inp.disabled = !this.cooldownEnabled;
        inp.style.opacity = this.cooldownEnabled ? '1' : '0.45';
      }
    }

    _getOpenCountForGraph(idx) {
      const g = this.graphs[idx];
      const simCount = Array.isArray(g?.pendingSimSettlements) ? g.pendingSimSettlements.length : 0;
      let realCount = 0;
      const acKeys = Object.keys(this.activeContracts || {});
      for (let i = 0; i < acKeys.length; i++) {
        if (this.activeContracts[acKeys[i]]?.graphIndex === idx) realCount++;
      }
      let reqCount = 0;
      const reqKeys = Object.keys(this._pendingBuyReqs || {});
      for (let i = 0; i < reqKeys.length; i++) {
        if (this._pendingBuyReqs[reqKeys[i]]?.graphIndex === idx) reqCount++;
      }
      return simCount + realCount + reqCount;
    }

    _getTotalOpenOperationsCount() {
      let total = 0;
      for (let i = 0; i < this.graphs.length; i++) {
        const g = this.graphs[i];
        if (Array.isArray(g?.pendingSimSettlements)) total += g.pendingSimSettlements.length;
      }
      total += Object.keys(this.activeContracts || {}).length;
      total += Object.keys(this._pendingBuyReqs || {}).length;
      return total;
    }

    _isAnyCascadeActive() {
      return this.graphs.some(g => Boolean(g.activeCascade?.active));
    }

    _getOperatingGraphIndex() {
      if (this.continuation.active && Number.isInteger(this.continuation.graphIndex) && this.continuation.graphIndex >= 0) {
        return this.continuation.graphIndex;
      }
      for (let i = 0; i < this.graphs.length; i++) {
        if (this.graphs[i].activeCascade?.active) return i;
      }
      for (let i = 0; i < this.graphs.length; i++) {
        if (this._getOpenCountForGraph(i) > 0 || this.graphs[i].pendingOrder) return i;
      }
      for (let i = 0; i < this.graphs.length; i++) {
        if (this.graphs[i].pendingWaitSignal) return i;
      }
      return -1;
    }

    _getOrderedCascadeGroups(strat) {
      if (!strat || !Array.isArray(strat.rules)) return new Map();
      const groups = new Map();
      strat.rules.forEach((r, rIdx) => {
        if (!r || !['RISE', 'FALL'].includes(r.action)) return;
        const key = r.type === 'streak'
          ? (r.streakType === 'down' ? 'down' : 'up')
          : 'general';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ r, rIdx });
      });
      groups.forEach((items, key) => {
        if (key === 'up' || key === 'down') {
          items.sort((a, b) => {
            const ca = Math.max(1, Number(a.r.count || 1));
            const cb = Math.max(1, Number(b.r.count || 1));
            if (ca !== cb) return ca - cb;
            return a.rIdx - b.rIdx;
          });
        }
      });
      return groups;
    }

    _getApplicableCascadeRules(strat, direction = null) {
      const groups = this._getOrderedCascadeGroups(strat);
      if (direction && groups.has(direction)) {
        return groups.get(direction);
      }
      if (!direction && groups.size === 1) {
        return Array.from(groups.values())[0];
      }
      const flat = [];
      groups.forEach(items => items.forEach(it => flat.push(it)));
      return flat;
    }

    _areAllCascadeConditionsDispatched(graph, strat) {
      const cas = graph?.activeCascade;
      if (!cas || !cas.active) return false;
      if (Array.isArray(cas.orderedRuleIndices) && cas.orderedRuleIndices.length > 0) {
        return Number(cas.nextOrderPos || 0) >= cas.orderedRuleIndices.length;
      }
      const applicable = this._getApplicableCascadeRules(strat, cas.direction);
      if (!applicable.length) return true;
      const firedSet = new Set(cas.firedIndices || []);
      return applicable.every(item => firedSet.has(item.rIdx));
    }

    _resetGraphCascade(g, preserveCompleted = false) {
      if (!g) return;
      const prevCompDir = preserveCompleted ? (g.activeCascade?.completedDirection || null) : null;
      const prevCompSeq = preserveCompleted ? (g.activeCascade?.completedTickSeq || 0) : 0;
      g.activeCascade = {
        active: false,
        id: null,
        strategyId: null,
        direction: null,
        groupKey: null,
        orderedRuleIndices: [],
        nextOrderPos: 0,
        firedIndices: [],
        ops: [],
        won: false,
        sequenceFinished: false,
        baseLossStreak: 0,
        baseDebt: 0,
        baseStake: Number(this.risk?.stake || 0.35),
        lastTickSeq: 0,
        pendingCooldownAfterReset: false,
        completedDirection: prevCompDir,
        completedTickSeq: prevCompSeq
      };
    }

    _syncGraphPendingOrder(idx) {
      const g = this.graphs[idx];
      if (!g) return;
      const openCount = this._getOpenCountForGraph(idx);
      if (openCount <= 0) {
        g.pendingOrder = null;
      } else if (!g.pendingOrder) {
        g.pendingOrder = {
          market: g.marketId,
          action: g.activeCascade?.direction === 'up' ? 'RISE' : 'FALL',
          openCount,
          openedAt: Date.now()
        };
      } else {
        g.pendingOrder.openCount = openCount;
      }
    }

    _syncGlobalExecutingFlag() {
      const strat = this.getActiveStrategy();
      if (strat?.independentTickMode) {
        this.isExecutingTrade = false;
        return;
      }
      this.isExecutingTrade = this._getTotalOpenOperationsCount() > 0;
    }

    _isCooldownActive(graph = null) {
      if (!this.cooldownEnabled) return false;
      if (this.continuation.active) return false;
      if (graph && graph.activeCascade?.active) return false;
      return Boolean(this.cooldownRemaining > 0 || (this.cooldownUntil && Date.now() < this.cooldownUntil));
    }

    _clearActiveCooldown() {
      if (this.cooldownTimer) {
        clearInterval(this.cooldownTimer);
        this.cooldownTimer = null;
      }
      this.cooldownRemaining = 0;
      this.cooldownUntil = null;
      this.graphs.forEach(g => { g.pendingCooldownVirtual = null; });
    }

    setCooldown(enabled, sec) {
      this.cooldownEnabled = !!enabled;
      if (Number.isFinite(sec) && sec >= 0) this.cooldownSeconds = Math.max(0, Math.min(600, Math.round(sec)));
      this.syncCooldownUI();
      this.savePrefs();
      if (!this.cooldownEnabled) {
        this._clearActiveCooldown();
        if (this.running) {
          const activeCount = this.graphs.filter(g => g.enabled).length;
          this.setFlowStage('analyzing', `🟡 Cooldown desativado (0s) · Analisando ${activeCount} mercados ativos...`);
          this.syncControlsUI();
          this.renderAllCards();
          this.evaluateAllGraphs();
        }
      }
      toast(`Cooldown Rise/Fall: ${this.cooldownEnabled ? `${this.cooldownSeconds}s` : 'Desativado'}`);
    }

    setMode(mode) {
      if (mode === 'real') {
        const isConnected = window.state?.auth?.status === 'connected';
        if (!isConnected) {
          toast('⚠️ Conecte primeiro a sua conta Deriv em API / Conta para operar no modo Real.');
          return;
        }
        this.mode = 'real';
      } else {
        this.mode = 'simulado';
      }
      const simBtn = document.getElementById('rfModeSimBtn');
      const realBtn = document.getElementById('rfModeRealBtn');
      if (simBtn && realBtn) {
        simBtn.className = this.mode === 'simulado' ? 'btn small primary' : 'btn small ghost';
        realBtn.className = this.mode === 'real' ? 'btn small primary' : 'btn small ghost';
      }
      toast(`Modo Rise/Fall: ${this.mode === 'real' ? '⚡ CONTA REAL DERIV' : '🎮 SIMULADO (Virtual)'}`);
      this.savePrefs();
    }

    openRiskModal() {
      const stakeEl = document.getElementById('rfRiskStake');
      const winEl = document.getElementById('rfRiskStopWin');
      const lossEl = document.getElementById('rfRiskStopLoss');
      const maxEl = document.getElementById('rfRiskMaxStake');
      const durEl = document.getElementById('rfRiskDuration');
      const mgTypeEl = document.getElementById('rfRiskMgType');
      const factorEl = document.getElementById('rfRiskFactor');
      const stagesEl = document.getElementById('rfRiskStages');
      const customEl = document.getElementById('rfRiskCustomSeq');

      if (stakeEl) stakeEl.value = this.risk.stake || 0.35;
      if (winEl) winEl.value = this.risk.stopWin || 20;
      if (lossEl) lossEl.value = this.risk.stopLoss || 50;
      if (maxEl) maxEl.value = this.risk.maxStake || 25;
      if (durEl) durEl.value = this.risk.duration || 1;
      if (factorEl) factorEl.value = this.risk.martingaleFactor || 2.1;
      if (stagesEl) stagesEl.value = this.risk.martingaleParts || 2;
      if (customEl) customEl.value = this.risk.martingaleCustom || '0.70,1.50,3.20,6.80';

      this.populateRiskCustomMgSelect();
      if (mgTypeEl) {
        if (this.risk.martingaleType === 'custom_studio' && this.risk.customMartingaleId) {
          const directOpt = Array.from(mgTypeEl.options).find(o => o.value === `cmg:${this.risk.customMartingaleId}`);
          mgTypeEl.value = directOpt ? directOpt.value : 'custom_studio';
        } else {
          mgTypeEl.value = this.risk.martingaleType || 'classic';
        }
      }

      this.onRiskMgTypeChange();
      this.hydrateCustomMartingales().then(() => {
        this.populateRiskCustomMgSelect();
        this.renderRiskCustomMgPreview();
      }).catch(() => {});
      if (typeof window.openModal === 'function') window.openModal('rfRiskModal');
    }

    populateRiskCustomMgSelect() {
      const list = this.getUnifiedCustomMartingales();
      const sel = document.getElementById('rfRiskCustomMgSelect');
      const grp = document.getElementById('rfRiskCustomOptGroup');

      if (grp) {
        grp.innerHTML = list.length
          ? list.map(m => `<option value="cmg:${esc(m.id)}" ${this.risk.martingaleType === 'custom_studio' && this.risk.customMartingaleId === m.id ? 'selected' : ''}>💎 ${esc(m.name)} (G1–G${m.levelsCount} · Ref $${Number(m.referenceStake || 0.35).toFixed(2)})</option>`).join('')
          : '<option value="" disabled>Nenhum Martingale personalizado criado ainda</option>';
      }

      if (sel) {
        if (!list.length) {
          sel.innerHTML = '<option value="">Nenhum Martingale Personalizado disponível — crie na aba Estratégias</option>';
        } else {
          const currentId = this.risk.customMartingaleId || list[0].id;
          sel.innerHTML = list.map(m => `<option value="${esc(m.id)}" ${m.id === currentId ? 'selected' : ''}>💎 ${esc(m.name)} (v${m.version || 1} · G1–G${m.levelsCount} · ${esc(m.contractFamily || 'CALL_PUT')})</option>`).join('');
        }
      }
    }

    onRiskMgTypeChange() {
      const mgTypeRaw = document.getElementById('rfRiskMgType')?.value || 'classic';
      const isDirectCmg = mgTypeRaw.startsWith('cmg:');
      const mgType = isDirectCmg ? 'custom_studio' : mgTypeRaw;
      if (isDirectCmg) {
        const id = mgTypeRaw.slice(4);
        const sel = document.getElementById('rfRiskCustomMgSelect');
        if (sel && id) sel.value = id;
      }

      const fField = document.getElementById('rfRiskFactorField');
      const sField = document.getElementById('rfRiskStagesField');
      const cField = document.getElementById('rfRiskCustomField');
      const csField = document.getElementById('rfRiskCustomStudioField');
      if (fField) fField.style.display = mgType === 'classic' ? 'block' : 'none';
      if (sField) sField.style.display = mgType === 'parcels' ? 'block' : 'none';
      if (cField) cField.style.display = mgType === 'custom' ? 'block' : 'none';
      if (csField) csField.style.display = mgType === 'custom_studio' ? 'block' : 'none';
      if (mgType === 'custom_studio') {
        this.renderRiskCustomMgPreview();
      }
    }

    renderRiskCustomMgPreview() {
      const preview = document.getElementById('rfRiskCustomMgPreview');
      if (!preview) return;
      const mgTypeRaw = document.getElementById('rfRiskMgType')?.value || 'classic';
      const mgId = mgTypeRaw.startsWith('cmg:')
        ? mgTypeRaw.slice(4)
        : (document.getElementById('rfRiskCustomMgSelect')?.value || this.risk.customMartingaleId);
      const mg = this.getCustomMartingaleById(mgId);
      if (!mg) {
        preview.innerHTML = '<span style="color:#ffd166">Nenhum Martingale Personalizado criado ainda. Clique em <b>💎 Criar / Consultar</b> para configurar G1–G15.</span>';
        return;
      }
      const baseStake = Math.max(0.35, parseFloat(document.getElementById('rfRiskStake')?.value) || this.risk.stake || 0.35);
      const adapt = this.getAdaptedCustomSteps(mg, baseStake);
      const fam = String(mg.contractFamily || 'CALL_PUT').toUpperCase();
      const isNativeRf = ['CALL_PUT', 'CALL', 'PUT', 'ALL', 'ANY'].includes(fam);
      const warnNote = !isNativeRf
        ? `<div style="color:#ffd166;margin-bottom:4px">⚠️ Criado para <b>${esc(fam)}</b> — será adaptado automaticamente para Rise &amp; Fall (CALL/PUT).</div>`
        : '';
      const stepsLine = adapt.ok
        ? adapt.adaptedSteps.map((st, idx) => `G${idx + 1}: <b>$${Number(st).toFixed(2)}</b>`).join(' · ')
        : `<span style="color:#ff6b86">${esc(adapt.error || 'Erro na adaptação')}</span>`;
      const onMaxLabel = mg.onMaxLevel === 'stop' ? 'Parar robô' : (mg.onMaxLevel === 'reset' ? 'Reiniciar p/ base' : 'Manter último degrau');
      preview.innerHTML = `${warnNote}<div><b>${esc(mg.name)}</b> (v${mg.version || 1} · ${mg.calcMethod === 'exact_steps' ? 'Stakes exatas' : `Fator ${Number(adapt.factor || 1).toFixed(2)}x`} · Ao máximo: ${onMaxLabel})</div><div style="font-family:monospace;color:#00f5a0;margin-top:4px;word-break:break-word">${stepsLine}</div>`;
    }

    saveRiskFromModal() {
      const stake = parseFloat(document.getElementById('rfRiskStake')?.value) || 0.35;
      const stopWin = parseFloat(document.getElementById('rfRiskStopWin')?.value) || 20;
      const stopLoss = parseFloat(document.getElementById('rfRiskStopLoss')?.value) || 50;
      const maxStake = parseFloat(document.getElementById('rfRiskMaxStake')?.value) || 25;
      const duration = parseInt(document.getElementById('rfRiskDuration')?.value, 10) || 1;
      const mgTypeRaw = document.getElementById('rfRiskMgType')?.value || 'classic';
      const isDirectCmg = mgTypeRaw.startsWith('cmg:');
      const martingaleType = isDirectCmg ? 'custom_studio' : mgTypeRaw;
      const customMartingaleId = isDirectCmg
        ? mgTypeRaw.slice(4)
        : (document.getElementById('rfRiskCustomMgSelect')?.value || this.risk.customMartingaleId || '');
      const selectedMg = martingaleType === 'custom_studio' ? this.getCustomMartingaleById(customMartingaleId) : null;
      const martingaleFactor = parseFloat(document.getElementById('rfRiskFactor')?.value) || 2.1;
      const martingaleParts = parseInt(document.getElementById('rfRiskStages')?.value, 10) || 2;
      const martingaleCustom = (document.getElementById('rfRiskCustomSeq')?.value || '0.70,1.50,3.20,6.80').trim();

      if (martingaleType === 'custom_studio' && !selectedMg) {
        toast('⚠️ Crie ou selecione um Martingale Personalizado primeiro.');
        return;
      }

      this.risk = {
        stake: Math.max(0.35, Math.round(stake * 100) / 100),
        stopWin: Math.max(1, stopWin),
        stopLoss: Math.max(1, stopLoss),
        maxStake: Math.max(1, maxStake),
        duration: Math.max(1, Math.min(10, duration)),
        martingaleType,
        martingaleFactor: Math.max(1.05, martingaleFactor),
        martingaleParts: Math.max(2, martingaleParts),
        martingaleCustom,
        customMartingaleId: selectedMg ? selectedMg.id : '',
        customMartingaleName: selectedMg ? selectedMg.name : ''
      };

      this.currentStake = this.risk.stake;
      this._prebuildNextOrders();
      this.savePrefs();
      this.syncRiskSummaryUI();
      if (typeof window.closeModal === 'function') window.closeModal('rfRiskModal');
      toast('✅ Gestão e Martingale Rise/Fall atualizados!');
    }

    syncRiskSummaryUI() {
      const el = document.getElementById('rfRiskSummary');
      if (!el) return;
      const customMg = this.risk.martingaleType === 'custom_studio'
        ? this.getCustomMartingaleById(this.risk.customMartingaleId)
        : null;
      const mgLabels = {
        classic: `Clássico (x${this.risk.martingaleFactor})`,
        parcels: `Parcelado (${this.risk.martingaleParts} etapas)`,
        custom: `Personalizado (${this.risk.martingaleCustom})`,
        custom_studio: customMg
          ? `💎 ${esc(customMg.name)} (G1–G${customMg.levelsCount})`
          : `💎 Personalizado (${esc(this.risk.customMartingaleName || 'Biblioteca')})`,
        none: 'Fixo (Sem Martingale)'
      };
      const mgDesc = mgLabels[this.risk.martingaleType] || this.risk.martingaleType;
      const act = this.getActiveStrategy();
      const waitHtml = act?.waitTicks > 0
        ? ` · <b style="color:#a7f3d0">⏱ Espera Opcional: ${act.waitTicks}t</b>`
        : '';
      const indepHtml = act?.independentTickMode
        ? ` · <b style="color:#c084fc">⚡ Tick-a-Tick Independente (Sem espera · Cooldown ignorado na sequência)</b>`
        : '';
      const contHtml = act?.continueOnLoss?.enabled
        ? ` · <b style="color:#38bdf8">🔁 Continuação Pós-Loss: até ${act.continueOnLoss.maxTicks} ticks (Cooldown ignorado)</b>`
        : '';
      el.innerHTML = `Stake Base: <b style="color:#00f5a0">$${Number(this.risk.stake).toFixed(2)}</b> · Duração: <b style="color:#38bdf8">${this.risk.duration} tick${this.risk.duration > 1 ? 's' : ''}</b> · Martingale: <b style="color:#ffd166">${mgDesc}</b> · Stop Win: <b>$${Number(this.risk.stopWin).toFixed(2)}</b> · Stop Loss: <b>$${Number(this.risk.stopLoss).toFixed(2)}</b>${waitHtml}${indepHtml}${contHtml}`;
    }

    syncStrategiesSelect() {
      const sel = document.getElementById('rfStrategySelect');
      if (!sel) return;
      sel.innerHTML = this.strategies.map(s => {
        const prefix = s.origin === 'ai' ? '✨ [IA] ' : '📈 ';
        const indepTag = s.independentTickMode ? ' [⚡ Ind.]' : '';
        const waitTag = s.waitTicks > 0 ? ` [⏱ ${s.waitTicks}t]` : '';
        const contTag = s.continueOnLoss?.enabled ? ` [🔁 Cont. ${s.continueOnLoss.maxTicks}t]` : '';
        return `<option value="${s.id}" ${s.id === this.activeStrategyId ? 'selected' : ''}>${prefix}${esc(s.name)}${indepTag}${waitTag}${contTag}</option>`;
      }).join('');
    }

    selectStrategy(id) {
      const s = this.strategies.find(x => x.id === id);
      if (!s) return;
      this.activeStrategyId = id;
      this.continuation = { active: false, count: 0, maxTicks: 0, graphIndex: -1, lastAction: null };
      this.graphs.forEach(g => {
        g.pendingWaitSignal = null;
        this._resetGraphCascade(g);
      });
      this.savePrefs();
      toast(`Estratégia Rise & Fall ativa: ${s.name}`);
      this.syncStrategiesSelect();
      this.syncRiskSummaryUI();
      this.syncControlsUI();
      this.renderAllCards();
    }

    applyScannerSelection({ strategyId, marketId, winRate, totalOps } = {}) {
      if (this.running) {
        return { ok: false, error: 'Pare o robô Kaizén Rise & Fall antes de preparar outra estratégia.' };
      }
      if (strategyId) {
        this.selectStrategy(strategyId);
      }
      let targetIdx = -1;
      if (marketId) {
        targetIdx = this.graphs.findIndex(g => g.marketId === marketId);
        if (targetIdx >= 0) {
          if (!this.graphs[targetIdx].enabled) {
            this.graphs[targetIdx].enabled = true;
            this.connectGraphWS(targetIdx);
            this.updateConnectionStatus();
            this.savePrefs();
          }
        } else if (this.graphs[0]) {
          this.graphs[0].enabled = true;
          this.onMarketChange(0, marketId);
          targetIdx = 0;
        }
      }
      const strat = this.getActiveStrategy();
      const mktShort = targetIdx >= 0 ? this.graphs[targetIdx].short : (marketId || 'Mercado');
      const statsInfo = Number.isFinite(Number(winRate)) ? ` (${Number(winRate).toFixed(1)}% em ${totalOps || 0} ops)` : '';
      this.pushSms(`🔍 Scanner preparou "${strat?.name || strategyId}" · ${mktShort}${statsInfo}. Inicie manualmente no ▶ START.`, 'info');
      this.syncControlsUI();
      this.renderAllCards();
      return { ok: true, graphIndex: targetIdx, strategy: strat };
    }

    syncControlsUI() {
      const act = this.getActiveStrategy();
      const stratNameEl = document.getElementById('rfStratName');
      const stratIconEl = document.getElementById('rfStratIcon');
      const stratBadgeEl = document.getElementById('rfStratBadge');
      const startBtn = document.getElementById('rfStartBtn');
      const topBadge = document.getElementById('rfTopStatusText');
      const topDot = document.getElementById('rfTopDot');
      const topBadgeWrap = document.getElementById('rfTopStatusBadge');
      const activeBadge = document.getElementById('rfActiveGraphBadge');

      const isAi = act?.origin === 'ai';
      if (stratNameEl && act) stratNameEl.textContent = act.name;
      if (stratIconEl) {
        stratIconEl.innerHTML = (act && window.KaizenRobotImages)
          ? window.KaizenRobotImages.avatarHtml(act.id, act.name, 34)
          : (isAi ? '✨' : '📈');
      }
      if (stratBadgeEl) {
        stratBadgeEl.textContent = isAi ? '✨ IA · RISE/FALL' : 'RISE & FALL';
        stratBadgeEl.style.background = isAi ? '#2e1065' : '#0284c7';
        stratBadgeEl.style.color = isAi ? '#e9d5ff' : '#fff';
        stratBadgeEl.style.borderColor = isAi ? '#7c3aed' : '#0ea5e9';
      }

      if (activeBadge) {
        const count = this.graphs.filter(g => g.enabled).length;
        activeBadge.textContent = `${count}/10 ATIVOS`;
        activeBadge.style.color = count > 0 ? '#00f5a0' : '#ff4d6d';
      }

      if (startBtn) {
        if (this.running) {
          startBtn.textContent = '⏹ STOP ROBÔ';
          startBtn.className = 'btn danger';
        } else {
          startBtn.textContent = '▶ START ROBÔ';
          startBtn.className = 'btn primary';
        }
      }

      if (topBadgeWrap) topBadgeWrap.classList.toggle('active', this.running);
      if (topBadge && topDot) {
        const activeCascades = this.graphs.filter(g => g.activeCascade?.active).length;
        const totalOpen = this._getTotalOpenOperationsCount();
        if (this.continuation.active) {
          topBadge.textContent = `CONT ${this.continuation.count}/${this.continuation.maxTicks}`;
          topDot.style.background = '#38bdf8';
          topDot.style.boxShadow = '0 0 8px #38bdf8';
        } else if (this.running && activeCascades > 0) {
          topBadge.textContent = totalOpen > 0 ? `CASCATA · ${totalOpen} ABERTA(S)` : 'CASCATA ATIVA';
          topDot.style.background = '#c084fc';
          topDot.style.boxShadow = '0 0 10px #c084fc';
        } else if (this.running && this._isCooldownActive()) {
          topBadge.textContent = `COOLDOWN ${this.cooldownRemaining}s`;
          topDot.style.background = '#ffd166';
          topDot.style.boxShadow = '0 0 8px #ffd166';
        } else if (this.running) {
          topBadge.textContent = totalOpen > 1 ? `OPERANDO (${totalOpen})` : 'OPERANDO';
          topDot.style.background = '#00f5a0';
          topDot.style.boxShadow = '0 0 8px #00f5a0';
        } else {
          topBadge.textContent = 'PARADO';
          topDot.style.background = '#ff4d6d';
          topDot.style.boxShadow = '0 0 6px #ff4d6d';
        }
      }
    }

    toggleStart() {
      if (this.running) this.stop();
      else this.start();
    }

    start() {
      if (this.running) return;
      const enabledCount = this.graphs.filter(g => g.enabled).length;
      if (!enabledCount) {
        toast('Ligue pelo menos 1 gráfico na tela Rise & Fall antes de iniciar.');
        return;
      }
      this.running = true;
      this.isExecutingTrade = false;
      this.currentLossStreak = 0;
      this.currentStake = Number(this.risk.stake || 0.35);
      this.recoveryDebt = 0;
      this._cascadesById = {};
      this.activeContracts = {};
      this._pendingBuyReqs = {};
      this.continuation = { active: false, count: 0, maxTicks: 0, graphIndex: -1, lastAction: null };
      this.graphs.forEach(g => {
        g.pendingOrder = null;
        g.pendingSimSettlements = [];
        g.pendingWaitSignal = null;
        this._resetGraphCascade(g);
      });
      this._clearActiveCooldown();
      this.syncControlsUI();
      this.setFlowStage('analyzing', `🟡 Robô analisando todos os ${enabledCount} mercados ativos em tempo real...`);
      this.pushSms(`▶ Robô iniciado (${this.getActiveStrategy()?.name || 'Rise/Fall'}) · Monitorando ${enabledCount} gráficos`, 'info');
      this.renderAllCards();
      toast('▶ Robô Rise & Fall Iniciado!');
      log('BOT', `Iniciado com estratégia ${this.activeStrategyId} em ${enabledCount} gráficos · Stake inicial $${this.currentStake.toFixed(2)}`);
      // Avaliação síncrona imediata em todos os gráficos
      this.evaluateAllGraphs();
    }

    stop(reasonMsg) {
      if (!this.running) return;
      this.running = false;
      this.isExecutingTrade = false;
      this._pendingBuyReqs = {};
      this.activeContracts = {};
      this._cascadesById = {};
      this.continuation = { active: false, count: 0, maxTicks: 0, graphIndex: -1, lastAction: null };
      this._clearActiveCooldown();
      this.graphs.forEach(g => {
        g.pendingOrder = null;
        g.pendingSimSettlements = [];
        g.pendingCooldownVirtual = null;
        g.pendingWaitSignal = null;
        this._resetGraphCascade(g);
      });
      this.syncControlsUI();
      this.renderAllCards();
      this.setFlowStage('idle', reasonMsg || '⚪ Robô Rise & Fall parado');
      this.pushSms(reasonMsg || '⏹ Robô Rise & Fall parado', 'info');
      toast(reasonMsg || '⏹ Robô Rise & Fall Parado');
      log('BOT', reasonMsg || 'Parado pelo utilizador.');
    }

    // ==========================================
    // MOTOR DE AVALIAÇÃO MULTI-GRÁFICO INSTANTÂNEO (ZERO ATRASO)
    // ==========================================
    matchStrategyPatternOnGraph(graph, strat) {
      if (!graph || !graph.enabled || graph.ticks.length < 3 || !strat) return null;
      const s = graph.stats.currentStreak;
      const allTicks = graph.ticks;

      if (strat.id === 'rf-momentum') {
        if (s.type === 'up' && s.count >= 3) {
          return { action: 'RISE', reason: `${s.count} subidas consecutivas em ${graph.short}`, score: s.count * 10 };
        }
        if (s.type === 'down' && s.count >= 3) {
          return { action: 'FALL', reason: `${s.count} descidas consecutivas em ${graph.short}`, score: s.count * 10 };
        }
        return null;
      }

      if (strat.id === 'rf-reversal') {
        if (allTicks.length >= 4) {
          const last = allTicks[allTicks.length - 1];
          const prev3 = allTicks.slice(-4, -1);
          const allDown = prev3.every(t => t.move === 'down');
          const allUp = prev3.every(t => t.move === 'up');
          if (allDown && last.move === 'up') {
            return { action: 'RISE', reason: `Reversão pós-3 descidas em ${graph.short}`, score: 40 };
          }
          if (allUp && last.move === 'down') {
            return { action: 'FALL', reason: `Reversão pós-3 subidas em ${graph.short}`, score: 40 };
          }
        }
        return null;
      }

      if (Array.isArray(strat.rules)) {
        for (const r of strat.rules) {
          if (!r || !r.action || !['RISE', 'FALL'].includes(r.action)) continue;
          if (r.type === 'streak') {
            const need = Math.max(1, Number(r.count || 3));
            if (s.type === r.streakType && s.count >= need) {
              return { action: r.action, reason: `${s.count}x ${r.streakType === 'up' ? 'subidas' : 'descidas'} em ${graph.short}`, score: s.count * 10 };
            }
          } else if (r.type === 'reversal') {
            const need = Math.max(1, Number(r.count || 3));
            if (allTicks.length >= (need + 1)) {
              const last = allTicks[allTicks.length - 1];
              const prev = allTicks.slice(-(need + 1), -1);
              if (prev.every(t => t.move === r.prevStreakType) && last.move === r.confirmMove) {
                return { action: r.action, reason: `Reversão (${need}+1) em ${graph.short}`, score: 40 };
              }
            }
          } else if (r.type === 'pct') {
            const minPct = Number(r.minPct || 60);
            if (r.target === 'up' && graph.stats.upPct >= minPct) {
              return { action: r.action, reason: `${graph.stats.upPct}% Subida em ${graph.short}`, score: graph.stats.upPct };
            }
            if (r.target === 'down' && graph.stats.downPct >= minPct) {
              return { action: r.action, reason: `${graph.stats.downPct}% Descida em ${graph.short}`, score: graph.stats.downPct };
            }
          }
        }
      }
      return null;
    }

    _endGraphCascadeToInitialAnalysis(graph, { exhausted = false, won = false, direction = null } = {}) {
      if (!graph || !graph.activeCascade) return;
      const cas = graph.activeCascade;
      const wasActive = Boolean(cas.active);
      const hadWon = Boolean(won || cas.won);
      const shouldCooldownNow = Boolean(
        wasActive &&
        cas.pendingCooldownAfterReset &&
        this.cooldownEnabled &&
        this.cooldownSeconds > 0 &&
        this._getTotalOpenOperationsCount() === 0
      );
      cas.active = false;
      cas.won = false;
      cas.sequenceFinished = false;
      cas.pendingCooldownAfterReset = false;
      cas.orderedRuleIndices = [];
      cas.nextOrderPos = 0;
      cas.groupKey = null;
      if ((exhausted || hadWon) && direction) {
        cas.completedDirection = direction;
        cas.completedTickSeq = graph.tickSeq || 0;
      } else {
        cas.completedDirection = null;
        cas.completedTickSeq = 0;
      }
      if (wasActive) {
        const endDetail = hadWon
          ? ' (WIN confirmado — sequência concluída)'
          : (exhausted ? ' (todas as condições da sequência concluídas)' : ' (sequência encerrada)');
        this.pushSms(`↩️ ${graph.short} retomou análise inicial${endDetail}.`, 'info', true);
      }
      if (shouldCooldownNow && this.running && !this._isAnyCascadeActive()) {
        this.startCooldown(this.cooldownSeconds);
      } else if (this.running && !this._isCooldownActive(graph)) {
        const activeCount = this.graphs.filter(g => g.enabled).length;
        this.setFlowStage('analyzing', `🟡 ${graph.short} retomou análise inicial · Analisando ${activeCount} mercados...`);
      }
      this.renderAllCards();
      this.syncControlsUI();
    }

    matchIndependentConditionOnGraph(graph, strat) {
      if (!graph || !graph.enabled || graph.ticks.length < 2 || !strat || !Array.isArray(strat.rules)) return null;
      const s = graph.stats.currentStreak;
      const allTicks = graph.ticks;
      const cas = graph.activeCascade || {};

      if (cas.active && cas.strategyId && cas.strategyId !== strat.id) {
        this._resetGraphCascade(graph);
      }

      const groups = this._getOrderedCascadeGroups(strat);
      if (!groups.size) return null;

      const evalRule = (r) => {
        if (r.type === 'streak') {
          const need = Math.max(1, Number(r.count || 3));
          if (s.type === r.streakType && s.count >= need) {
            return {
              action: r.action,
              dir: r.streakType,
              need,
              exact: s.count === need,
              reason: `Condição ${s.count}x ${r.streakType === 'up' ? 'subidas' : 'descidas'} em ${graph.short}`,
              score: s.count * 10
            };
          }
        } else if (r.type === 'reversal') {
          const need = Math.max(1, Number(r.count || 3));
          if (allTicks.length >= (need + 1)) {
            const last = allTicks[allTicks.length - 1];
            const prev = allTicks.slice(-(need + 1), -1);
            if (prev.every(t => t.move === r.prevStreakType) && last.move === r.confirmMove) {
              return {
                action: r.action,
                dir: r.confirmMove || 'reversal',
                need,
                exact: true,
                reason: `Condição Reversão (${need}+1) em ${graph.short}`,
                score: 40
              };
            }
          }
        } else if (r.type === 'pct') {
          const minPct = Number(r.minPct || 60);
          if (r.target === 'up' && graph.stats.upPct >= minPct) {
            return { action: r.action, dir: 'up', need: minPct, exact: true, reason: `${graph.stats.upPct}% Subida em ${graph.short}`, score: graph.stats.upPct };
          }
          if (r.target === 'down' && graph.stats.downPct >= minPct) {
            return { action: r.action, dir: 'down', need: minPct, exact: true, reason: `${graph.stats.downPct}% Descida em ${graph.short}`, score: graph.stats.downPct };
          }
        }
        return null;
      };

      // MODO A: SEQUÊNCIA ATIVA -> EXIGE WIN NÃO OCORRIDO E EXECUTA ESTRITAMENTE A -> B -> C NA ORDEM
      if (graph.activeCascade?.active) {
        const activeCas = graph.activeCascade;
        const anyOpWon = Array.isArray(activeCas.ops) && activeCas.ops.some(o => o.settled && o.win);
        if (anyOpWon) {
          activeCas.won = true;
          activeCas.sequenceFinished = true;
          activeCas.pendingCooldownAfterReset = true;
        }

        if (activeCas.won || activeCas.sequenceFinished) {
          if (this._getOpenCountForGraph(graph.index) === 0) {
            this._endGraphCascadeToInitialAnalysis(graph, {
              exhausted: this._areAllCascadeConditionsDispatched(graph, strat),
              won: Boolean(activeCas.won),
              direction: activeCas.direction
            });
          }
          return null;
        }

        const ordered = Array.isArray(activeCas.orderedRuleIndices) && activeCas.orderedRuleIndices.length
          ? activeCas.orderedRuleIndices
          : this._getApplicableCascadeRules(strat, activeCas.groupKey || activeCas.direction).map(x => x.rIdx);

        const nextPos = Number(activeCas.nextOrderPos || 0);
        if (nextPos >= ordered.length) {
          activeCas.sequenceFinished = true;
          activeCas.pendingCooldownAfterReset = true;
          if (this._getOpenCountForGraph(graph.index) === 0) {
            this._endGraphCascadeToInitialAnalysis(graph, {
              exhausted: true,
              direction: activeCas.direction
            });
          }
          return null;
        }

        // Verifica quebra de streak antes de testar a próxima condição sequencial
        const streakBroken = (activeCas.direction === 'up' || activeCas.direction === 'down') &&
          s.type !== 'none' && s.type !== 'flat' && s.type !== activeCas.direction;
        if (streakBroken) {
          activeCas.sequenceFinished = true;
          activeCas.pendingCooldownAfterReset = true;
          if (this._getOpenCountForGraph(graph.index) === 0) {
            this._endGraphCascadeToInitialAnalysis(graph, {
              exhausted: false,
              direction: activeCas.direction
            });
          }
          return null;
        }

        // Só avalia estritamente a próxima condição na sequência (never jumps ahead to C skipping B)
        const nextRuleIdx = ordered[nextPos];
        const nextRule = strat.rules[nextRuleIdx];
        if (!nextRule || !['RISE', 'FALL'].includes(nextRule.action)) return null;
        if ((graph.tickSeq || 0) <= (activeCas.lastTickSeq || 0)) return null;

        const ev = evalRule(nextRule);
        if (ev) {
          return {
            ...ev,
            ruleIdx: nextRuleIdx,
            orderPos: nextPos,
            groupKey: activeCas.groupKey || (nextRule.type === 'streak' ? nextRule.streakType : 'general'),
            orderedRuleIndices: ordered,
            cascadeDirection: ev.dir || activeCas.direction
          };
        }
        return null;
      }

      // MODO B: ANÁLISE INICIAL -> APENAS A CONDIÇÃO #1 (A) DE CADA GRUPO PODE INICIAR A SEQUÊNCIA
      if (graph.activeCascade?.completedDirection) {
        const compDir = graph.activeCascade.completedDirection;
        const compGroup = groups.get(compDir) || [];
        const minCountForDir = compGroup.length && compGroup[0].r.type === 'streak'
          ? Math.max(1, Number(compGroup[0].r.count || 3))
          : Infinity;
        if (s.type !== compDir || (Number.isFinite(minCountForDir) && s.count < minCountForDir)) {
          graph.activeCascade.completedDirection = null;
          graph.activeCascade.completedTickSeq = 0;
        }
      }

      const startCandidates = [];
      groups.forEach((items, groupKey) => {
        if (!items.length) return;
        const firstItem = items[0]; // Condição A estrita! B e C nunca iniciam a cascata.
        const r = firstItem.r;
        if (graph.activeCascade?.completedDirection) {
          if (r.type === 'streak' && r.streakType === graph.activeCascade.completedDirection) return;
          if (r.type !== 'streak' && s.type === graph.activeCascade.completedDirection) return;
        }
        const ev = evalRule(r);
        if (ev) {
          startCandidates.push({
            ...ev,
            ruleIdx: firstItem.rIdx,
            orderPos: 0,
            groupKey,
            orderedRuleIndices: items.map(x => x.rIdx),
            cascadeDirection: ev.dir,
            ruleCount: r.type === 'streak' ? ev.need : 0
          });
        }
      });

      if (!startCandidates.length) return null;
      startCandidates.sort((a, b) => {
        if (a.exact !== b.exact) return a.exact ? -1 : 1;
        return a.orderPos - b.orderPos || b.score - a.score;
      });
      return startCandidates[0];
    }

    evaluateOnIncomingGraph(idx) {
      if (!this.running || this.isEvaluating) return;
      const graph = this.graphs[idx];
      if (!graph || !graph.enabled) return;

      const strat = this.getActiveStrategy();
      if (!strat) return;
      if (!strat.independentTickMode && this.isExecutingTrade) return;

      // Operação estrita em 1 gráfico de cada vez: outros gráficos apenas analisam até este concluir todas as condições
      const opIdx = this._getOperatingGraphIndex();
      if (opIdx >= 0 && opIdx !== idx) return;

      // Respeita gráfico alvo único apenas se explicitamente configurado como 'single' no Construtor Profissional
      if (strat.targetScope === 'single' && Number.isInteger(strat.primaryGraph) && idx !== strat.primaryGraph) {
        return;
      }

      this.isEvaluating = true;
      try {
        // Caso 1: Continuação ativa pós-perda no mesmo gráfico (IGNORA COOLDOWN)
        if (this.continuation.active) {
          if (this.continuation.graphIndex === idx && this.continuation.lastAction) {
            this.executeTrade(graph, this.continuation.lastAction, strat, {
              isContinuation: true,
              continuationStep: this.continuation.count,
              continuationMax: this.continuation.maxTicks,
              reason: `Continuação pós-perda ${this.continuation.count}/${this.continuation.maxTicks}`
            });
          }
          return;
        }

        // Caso 2: Cooldown ativo (para modo independente, ignora cooldown se já estiver numa sequência ativa!)
        if (this._isCooldownActive(graph)) {
          graph.pendingWaitSignal = null;
          if (!graph.pendingCooldownVirtual && !this.graphs.some(g => g.pendingCooldownVirtual)) {
            const virtMatch = strat.independentTickMode
              ? this.matchIndependentConditionOnGraph(graph, strat)
              : this.matchStrategyPatternOnGraph(graph, strat);
            if (virtMatch) {
              const duration = Math.max(1, Math.min(10, Number(strat.contractDuration || this.risk.duration || 1)));
              const lastTick = graph.ticks[graph.ticks.length - 1];
              graph.pendingCooldownVirtual = {
                remaining: duration,
                entryPrice: graph.price,
                entryEpoch: lastTick?.epoch || 0,
                entryTickSeq: graph.tickSeq || 0,
                contractType: virtMatch.action === 'RISE' ? 'CALL' : 'PUT',
                action: virtMatch.action,
                stake: Number(this.risk.stake || 0.35)
              };
              this.pushSms(`🎯 VIRTUAL [COOLDOWN] · ${graph.short} · ${virtMatch.action} · ${virtMatch.reason}`, 'virtual');
              this.setFlowStage('cooldown', `⏳ COOLDOWN ${this.cooldownRemaining}s · 🎯 Virtual em ${graph.short} (${virtMatch.action})`);
            }
          }
          return;
        }

        // Caso 2.5: Espera opcional configurada na estratégia (0 = entrada instantânea sem passar por aqui)
        if (graph.pendingWaitSignal && (!strat.independentTickMode || !graph.activeCascade?.active)) {
          const pw = graph.pendingWaitSignal;
          if (pw.strategyId !== strat.id) {
            graph.pendingWaitSignal = null;
          } else if ((graph.tickSeq || 0) > pw.triggerTickSeq) {
            pw.remaining--;
            if (pw.remaining <= 0) {
              graph.pendingWaitSignal = null;
              this.graphs.forEach(g => { g.pendingWaitSignal = null; });
              const reasonText = `${pw.reason} (após ${pw.totalWait}t de espera)`;
              if (strat.independentTickMode) {
                const reMatch = this.matchIndependentConditionOnGraph(graph, strat) || pw.indepMatch;
                if (reMatch && ['RISE', 'FALL'].includes(reMatch.action)) {
                  this._dispatchIndependentCascadeStep(graph, strat, reMatch);
                }
              } else {
                this.setFlowStage('signal', `🟦 Entrada após espera em ${graph.short} (${pw.action}) · ${reasonText}`);
                this.pushSms(`⚡ ENTRADA PÓS-ESPERA · ${graph.short} · ${pw.action} · ${reasonText}`, 'info');
                this.executeTrade(graph, pw.action, strat, { reason: reasonText });
              }
            } else {
              this.setFlowStage('condition', `⏳ Aguardando ${pw.remaining}/${pw.totalWait} movimento(s) em ${graph.short} (${pw.action})...`);
              this.renderCard(idx);
            }
            return;
          }
        }

        // Caso 3A: ESTRATÉGIA COM CONDIÇÕES INDEPENDENTES TICK-A-TICK (ex: 5 -> Op 1, 6 -> Op 2, 7 -> Op 3)
        if (strat.independentTickMode) {
          const indepMatch = this.matchIndependentConditionOnGraph(graph, strat);
          if (indepMatch && ['RISE', 'FALL'].includes(indepMatch.action)) {
            const waitTicks = !graph.activeCascade?.active
              ? Math.max(0, Math.min(15, Math.round(Number(strat.waitTicks || 0))))
              : 0;
            if (waitTicks > 0) {
              graph.pendingWaitSignal = {
                strategyId: strat.id,
                action: indepMatch.action,
                reason: indepMatch.reason,
                indepMatch,
                remaining: waitTicks,
                totalWait: waitTicks,
                triggerTickSeq: graph.tickSeq || 0
              };
              this.setFlowStage('condition', `⏳ Padrão ${indepMatch.action} em ${graph.short} · Aguardando ${waitTicks} movimento(s) opcionais...`);
              this.pushSms(`⏳ SINAL DETETADO (${waitTicks}t espera) · ${graph.short} · ${indepMatch.action} · ${indepMatch.reason}`, 'info');
              this.renderAllCards();
              return;
            }
            this._dispatchIndependentCascadeStep(graph, strat, indepMatch);
          }
          return;
        }

        // Caso 3S: SCRIPT LIVRE EM SANDBOX ISOLADA (cálculos, funções próprias e memória privada ctx.store)
        if (strat.engine === 'free_js' && strat.scriptCode && window.KaizenStrategySandbox) {
          const customMatch = window.KaizenStrategySandbox.runRiseFallTick(strat, graph, this.graphs, {
            openOpsCount: this._getOpenCountForGraph(idx),
            currentStake: Number(this.currentStake || this.risk?.stake || 0.35),
            lossStreak: Number(this.lossStreak || 0),
            winStreak: Number(this.winStreak || 0)
          });
          if (customMatch && ['RISE', 'FALL'].includes(customMatch.action)) {
            const effDuration = customMatch.duration || strat.contractDuration || 1;
            const customReason = customMatch.reason || 'Sinal do Script Livre (Sandbox)';
            if (strat.independentTickMode || customMatch.independent) {
              this._dispatchIndependentCascadeStep(graph, strat, { ...customMatch, duration: effDuration });
            } else {
              this.graphs.forEach(g => { g.pendingWaitSignal = null; });
              this.setFlowStage('signal', `🟦 Script Livre em ${graph.short} (${customMatch.action}) · ${customReason}`);
              this.pushSms(`⚡ SCRIPT LIVRE · ${graph.short} · ${customMatch.action} · ${customReason}`, 'info');
              this.executeTrade(graph, customMatch.action, { ...strat, contractDuration: effDuration }, { reason: customReason });
            }
          }
          return;
        }

        // Caso 3B: ESTRATÉGIA CLÁSSICA — se bateu o padrão, entra NA HORA (ou agenda espera opcional)
        const match = this.matchStrategyPatternOnGraph(graph, strat);
        if (match && ['RISE', 'FALL'].includes(match.action)) {
          const waitTicks = Math.max(0, Math.min(15, Math.round(Number(strat.waitTicks || 0))));
          if (waitTicks > 0) {
            graph.pendingWaitSignal = {
              strategyId: strat.id,
              action: match.action,
              reason: match.reason,
              remaining: waitTicks,
              totalWait: waitTicks,
              triggerTickSeq: graph.tickSeq || 0
            };
            this.setFlowStage('condition', `⏳ Padrão ${match.action} em ${graph.short} · Aguardando ${waitTicks} movimento(s) opcionais...`);
            this.pushSms(`⏳ SINAL DETETADO (${waitTicks}t espera) · ${graph.short} · ${match.action} · ${match.reason}`, 'info');
            this.renderAllCards();
            return;
          }
          this.graphs.forEach(g => { g.pendingWaitSignal = null; });
          this.setFlowStage('signal', `🟦 Sinal imediato em ${graph.short} (${match.action}) · ${match.reason}`);
          this.pushSms(`⚡ SINAL IMEDIATO · ${graph.short} · ${match.action} · ${match.reason}`, 'info');
          this.executeTrade(graph, match.action, strat, { reason: match.reason });
        }
      } catch (err) {
        log('ERROR', `Erro na avaliação instantânea Rise/Fall: ${err.message}`);
      } finally {
        this.isEvaluating = false;
      }
    }

    _dispatchIndependentCascadeStep(graph, strat, match) {
      if (!graph || !strat || !match) return;
      const opIdx = this._getOperatingGraphIndex();
      if (opIdx >= 0 && opIdx !== graph.index) return;

      this.graphs.forEach(g => { g.pendingWaitSignal = null; });

      if (!graph.activeCascade || !graph.activeCascade.active) {
        const casId = `rf_cas_${++this._cascadeCounter}_${Date.now()}`;
        const ordered = Array.isArray(match.orderedRuleIndices) && match.orderedRuleIndices.length
          ? match.orderedRuleIndices.slice()
          : [match.ruleIdx];
        graph.activeCascade = {
          active: true,
          id: casId,
          strategyId: strat.id,
          direction: match.cascadeDirection || null,
          groupKey: match.groupKey || (match.cascadeDirection || 'general'),
          orderedRuleIndices: ordered,
          nextOrderPos: 1,
          firedIndices: [match.ruleIdx],
          ops: [],
          won: false,
          sequenceFinished: false,
          baseLossStreak: this.currentLossStreak || 0,
          baseDebt: this.recoveryDebt || 0,
          baseStake: Math.max(0.35, Number(this.risk.stake || 0.35)),
          lastTickSeq: graph.tickSeq || 0,
          pendingCooldownAfterReset: false,
          completedDirection: null,
          completedTickSeq: 0
        };
        this._cascadesById[casId] = graph.activeCascade;
      } else {
        if (!graph.activeCascade.firedIndices.includes(match.ruleIdx)) {
          graph.activeCascade.firedIndices.push(match.ruleIdx);
        }
        const curPos = Number.isFinite(match.orderPos) ? match.orderPos : Number(graph.activeCascade.nextOrderPos || 0);
        graph.activeCascade.nextOrderPos = curPos + 1;
        graph.activeCascade.lastTickSeq = graph.tickSeq || 0;
      }

      const cascade = graph.activeCascade;
      const stepIndex = cascade.ops.length;
      const resolved = this._resolveCascadeStake(graph, strat);
      const stake = resolved.stake;

      const opEntry = {
        stepIndex,
        ruleIdx: match.ruleIdx,
        stake,
        contractId: null,
        settled: false,
        win: null,
        dispatchedAt: Date.now()
      };
      cascade.ops.push(opEntry);

      if (this._areAllCascadeConditionsDispatched(graph, strat)) {
        cascade.sequenceFinished = true;
        cascade.pendingCooldownAfterReset = true;
      }

      const mgTag = resolved.level > 0 ? ` · MG G${resolved.level} $${stake.toFixed(2)}` : ` · $${stake.toFixed(2)}`;
      this.setFlowStage('signal', `⚡ Condição #${stepIndex + 1} em ${graph.short} (${match.action}${mgTag}) · ${match.reason}`);
      this.pushSms(`⚡ SEQUÊNCIA #${stepIndex + 1} · ${graph.short} · ${match.action}${mgTag} · ${match.reason}`, 'info');

      this.executeTrade(graph, match.action, strat, {
        reason: match.reason,
        stakeOverride: stake,
        isCascadeStep: true,
        cascadeId: cascade.id,
        cascadeStep: stepIndex,
        cascadeOpEntry: opEntry
      });
    }

    evaluateAllGraphs() {
      if (!this.running || this.isEvaluating) return;
      const strat = this.getActiveStrategy();
      if (!strat) return;
      if (!strat.independentTickMode && this.isExecutingTrade) return;
      if (this._isCooldownActive()) return;

      const opIdx = this._getOperatingGraphIndex();

      this.isEvaluating = true;
      try {
        if (strat.independentTickMode) {
          for (let i = 0; i < this.graphs.length; i++) {
            if (opIdx >= 0 && opIdx !== i) continue;
            const g = this.graphs[i];
            if (!g.enabled || g.ticks.length < 2 || g.pendingWaitSignal) continue;
            if (strat.targetScope === 'single' && Number.isInteger(strat.primaryGraph) && i !== strat.primaryGraph) continue;
            if (this._isCooldownActive(g)) continue;
            const indepMatch = this.matchIndependentConditionOnGraph(g, strat);
            if (indepMatch && ['RISE', 'FALL'].includes(indepMatch.action)) {
              const waitTicks = !g.activeCascade?.active
                ? Math.max(0, Math.min(15, Math.round(Number(strat.waitTicks || 0))))
                : 0;
              if (waitTicks > 0) {
                g.pendingWaitSignal = {
                  strategyId: strat.id,
                  action: indepMatch.action,
                  reason: indepMatch.reason,
                  indepMatch,
                  remaining: waitTicks,
                  totalWait: waitTicks,
                  triggerTickSeq: g.tickSeq || 0
                };
                this.setFlowStage('condition', `⏳ Padrão ${indepMatch.action} em ${g.short} · Aguardando ${waitTicks} movimento(s) opcionais...`);
                this.pushSms(`⏳ SINAL DETETADO (${waitTicks}t espera) · ${g.short} · ${indepMatch.action} · ${indepMatch.reason}`, 'info');
                this.renderAllCards();
                break;
              }
              this._dispatchIndependentCascadeStep(g, strat, indepMatch);
              break;
            }
          }
          return;
        }

        const candidates = [];
        for (let i = 0; i < this.graphs.length; i++) {
          if (opIdx >= 0 && opIdx !== i) continue;
          const g = this.graphs[i];
          if (!g.enabled || g.ticks.length < 3 || g.pendingWaitSignal) continue;
          if (strat.targetScope === 'single' && Number.isInteger(strat.primaryGraph) && i !== strat.primaryGraph) continue;
          const match = this.matchStrategyPatternOnGraph(g, strat);
          if (match) {
            candidates.push({ graph: g, ...match });
          }
        }
        if (!candidates.length) return;
        candidates.sort((a, b) => b.score - a.score);
        const best = candidates[0];
        const waitTicks = Math.max(0, Math.min(15, Math.round(Number(strat.waitTicks || 0))));
        if (waitTicks > 0) {
          best.graph.pendingWaitSignal = {
            strategyId: strat.id,
            action: best.action,
            reason: best.reason,
            remaining: waitTicks,
            totalWait: waitTicks,
            triggerTickSeq: best.graph.tickSeq || 0
          };
          this.setFlowStage('condition', `⏳ Padrão ${best.action} em ${best.graph.short} · Aguardando ${waitTicks} movimento(s) opcionais...`);
          this.pushSms(`⏳ SINAL DETETADO (${waitTicks}t espera) · ${best.graph.short} · ${best.action} · ${best.reason}`, 'info');
          this.renderAllCards();
          return;
        }
        this.graphs.forEach(g => { g.pendingWaitSignal = null; });
        this.setFlowStage('signal', `🟦 Sinal imediato em ${best.graph.short} (${best.action}) · ${best.reason}`);
        this.pushSms(`⚡ SINAL · ${best.graph.short} · ${best.action} · ${best.reason}`, 'info');
        this.executeTrade(best.graph, best.action, strat, { reason: best.reason });
      } catch (err) {
        log('ERROR', `Erro ao varrer gráficos Rise/Fall: ${err.message}`);
      } finally {
        this.isEvaluating = false;
      }
    }

    evaluateNow() {
      this.evaluateAllGraphs();
    }

    computeStakeForLossStreak(lossStreakLevel, payoutRatio = 1.95, seedDebt = 0) {
      const base = Math.max(0.35, Number(this.risk.stake || 0.35));
      const max = Number(this.risk.maxStake || 50);
      const level = Math.max(0, Math.floor(Number(lossStreakLevel || 0)));
      if (level <= 0) return base;

      const type = this.risk.martingaleType || 'classic';
      if (type === 'none') return base;

      let stake = base;
      if (type === 'classic') {
        const factor = Number(this.risk.martingaleFactor || 2.1);
        for (let i = 0; i < level; i++) {
          stake = Math.round(stake * factor * 100) / 100;
          if (max > 0 && stake > max) stake = Math.max(0.35, max);
        }
      } else if (type === 'parcels') {
        const parts = Math.max(2, Number(this.risk.martingaleParts || 2));
        const netRate = Math.max(0.2, (payoutRatio || 1.95) - 1);
        let debt = Math.max(0, Number(seedDebt || 0));
        for (let i = 0; i < level; i++) {
          debt += stake;
          stake = Math.round(((debt / parts) / netRate + base) * 100) / 100;
          if (max > 0 && stake > max) stake = Math.max(0.35, max);
        }
      } else if (type === 'custom') {
        const seq = String(this.risk.martingaleCustom || '0.70,1.50,3.20')
          .split(',')
          .map(x => Number(x.trim()))
          .filter(x => Number.isFinite(x) && x > 0);
        const idx = Math.min(seq.length - 1, level - 1);
        stake = seq[idx] || base;
      } else if (type === 'custom_studio') {
        const mg = this.getCustomMartingaleById(this.risk.customMartingaleId);
        if (mg) {
          const adapt = this.getAdaptedCustomSteps(mg, base);
          const steps = adapt.adaptedSteps && adapt.adaptedSteps.length ? adapt.adaptedSteps : (mg.steps || []);
          const idx = level - 1;
          if (idx >= steps.length) {
            if (mg.onMaxLevel === 'reset') stake = base;
            else stake = Number(steps[steps.length - 1] || base);
          } else {
            stake = Number(steps[idx] || base);
          }
        } else {
          stake = base;
        }
      }

      if (max > 0 && stake > max) stake = Math.max(0.35, max);
      return Math.max(0.35, Math.round(stake * 100) / 100);
    }

    _resolveCascadeStake(graph, strat) {
      const cas = graph?.activeCascade;
      if (!cas) {
        const level = this.currentLossStreak || 0;
        return { level, stake: this.computeStakeForLossStreak(level, 1.95, this.recoveryDebt) };
      }
      let effectiveBase = Number(cas.baseLossStreak || 0);
      let effectiveDebt = effectiveBase > 0 ? Number(cas.baseDebt || 0) : 0;
      let cascadePendingOrLoss = 0;
      for (const o of (cas.ops || [])) {
        if (o.settled && o.win) {
          effectiveBase = 0;
          effectiveDebt = 0;
          cascadePendingOrLoss = 0;
        } else {
          cascadePendingOrLoss++;
        }
      }
      const level = effectiveBase + cascadePendingOrLoss;
      const stake = this.computeStakeForLossStreak(level, 1.95, effectiveDebt);
      return { level, stake };
    }

    _previewNextStake(isWin, payoutRatio = 1.95) {
      const base = Math.max(0.35, Number(this.risk.stake || 0.35));
      const max = Number(this.risk.maxStake || 50);
      if (isWin) return base;

      const nextStreak = this.currentLossStreak + 1;
      const nextDebt = this.recoveryDebt + this.currentStake;
      let next = this.currentStake;
      const type = this.risk.martingaleType || 'classic';

      if (type === 'none') {
        next = base;
      } else if (type === 'classic') {
        const factor = Number(this.risk.martingaleFactor || 2.1);
        next = Math.round(this.currentStake * factor * 100) / 100;
      } else if (type === 'parcels') {
        const parts = Math.max(2, Number(this.risk.martingaleParts || 2));
        const netRate = Math.max(0.2, (payoutRatio || 1.95) - 1);
        const needed = (nextDebt / parts) / netRate + base;
        next = Math.round(needed * 100) / 100;
      } else if (type === 'custom') {
        const seq = String(this.risk.martingaleCustom || '0.70,1.50,3.20')
          .split(',')
          .map(x => Number(x.trim()))
          .filter(x => Number.isFinite(x) && x > 0);
        const idx = Math.min(seq.length - 1, nextStreak - 1);
        next = seq[idx] || base;
      } else if (type === 'custom_studio') {
        const mg = this.getCustomMartingaleById(this.risk.customMartingaleId);
        if (mg) {
          const adapt = this.getAdaptedCustomSteps(mg, base);
          const steps = adapt.adaptedSteps && adapt.adaptedSteps.length ? adapt.adaptedSteps : (mg.steps || []);
          const idx = nextStreak - 1;
          if (idx >= steps.length) {
            if (mg.onMaxLevel === 'reset') next = base;
            else next = Number(steps[steps.length - 1] || base);
          } else {
            next = Number(steps[idx] || base);
          }
        } else {
          next = base;
        }
      }

      if (max > 0 && next > max) {
        next = Math.max(0.35, max);
      }
      return Math.max(0.35, Math.round(next * 100) / 100);
    }

    _prebuildNextOrders(activeGraph = null, currentAction = null) {
      const strat = this.getActiveStrategy();
      const currency = window.state?.auth?.activeAccount?.currency || 'USD';
      const duration = Math.max(1, Math.min(10, Number(strat?.contractDuration || this.risk.duration || 1)));
      const stake = Math.max(0.35, Math.round(Number(this.currentStake || this.risk.stake || 0.35) * 100) / 100);

      this._preparedSignalOrder = {
        amount: stake,
        basis: 'stake',
        currency,
        duration,
        duration_unit: 't'
      };

      const contCfg = strat?.continueOnLoss;
      if (contCfg?.enabled && activeGraph && currentAction) {
        const nextAction = contCfg.direction === 'reverse'
          ? (currentAction === 'RISE' ? 'FALL' : 'RISE')
          : currentAction;
        const nextContractType = nextAction === 'RISE' ? 'CALL' : 'PUT';
        const nextStake = this._previewNextStake(false, 1.95);
        this._preparedContinuationOrder = {
          graphIndex: activeGraph.index,
          marketId: activeGraph.marketId,
          action: nextAction,
          contractType: nextContractType,
          stake: nextStake,
          duration,
          currency,
          parameters: {
            amount: nextStake,
            basis: 'stake',
            contract_type: nextContractType,
            currency,
            duration,
            duration_unit: 't',
            underlying_symbol: activeGraph.marketId
          }
        };
      } else {
        this._preparedContinuationOrder = null;
      }
    }

    calculateNextStake(isWin, payoutRatio = 1.95) {
      const base = Math.max(0.35, Number(this.risk.stake || 0.35));
      const max = Number(this.risk.maxStake || 50);
      this._stopReasonPending = null;

      if (isWin) {
        this.currentLossStreak = 0;
        this.recoveryDebt = 0;
        this.currentStake = base;
        return base;
      }

      this.currentLossStreak++;
      this.recoveryDebt += this.currentStake;

      const type = this.risk.martingaleType || 'classic';
      if (type === 'none') {
        this.currentStake = base;
      } else if (type === 'classic') {
        const factor = Number(this.risk.martingaleFactor || 2.1);
        this.currentStake = Math.round(this.currentStake * factor * 100) / 100;
      } else if (type === 'parcels') {
        const parts = Math.max(2, Number(this.risk.martingaleParts || 2));
        const netRate = Math.max(0.2, (payoutRatio || 1.95) - 1);
        const needed = (this.recoveryDebt / parts) / netRate + base;
        this.currentStake = Math.round(needed * 100) / 100;
      } else if (type === 'custom') {
        const seq = String(this.risk.martingaleCustom || '0.70,1.50,3.20')
          .split(',')
          .map(x => Number(x.trim()))
          .filter(x => Number.isFinite(x) && x > 0);
        const idx = Math.min(seq.length - 1, this.currentLossStreak - 1);
        this.currentStake = seq[idx] || base;
      } else if (type === 'custom_studio') {
        const mg = this.getCustomMartingaleById(this.risk.customMartingaleId);
        if (mg) {
          const adapt = this.getAdaptedCustomSteps(mg, base);
          const steps = adapt.adaptedSteps && adapt.adaptedSteps.length ? adapt.adaptedSteps : (mg.steps || []);
          const idx = this.currentLossStreak - 1;
          if (idx >= steps.length) {
            if (mg.onMaxLevel === 'reset') {
              this.currentLossStreak = 0;
              this.recoveryDebt = 0;
              this.currentStake = base;
              return base;
            } else if (mg.onMaxLevel === 'stop') {
              this.currentStake = Number(steps[steps.length - 1] || base);
              this._stopReasonPending = `🛑 Nível máximo (G${steps.length}) do Martingale "${mg.name}" atingido — paragem de segurança.`;
            } else {
              this.currentStake = Number(steps[steps.length - 1] || base);
            }
          } else {
            this.currentStake = Number(steps[idx] || base);
          }
        } else {
          this.currentStake = base;
        }
      }

      if (max > 0 && this.currentStake > max) {
        this.currentStake = Math.max(0.35, max);
      }
      this.currentStake = Math.max(0.35, Math.round(this.currentStake * 100) / 100);
      return this.currentStake;
    }

    // ==========================================
    // EXECUÇÃO ULTRA-RÁPIDA (< 0.3s · PRÉ-PREPARADA · WS PERSISTENTE)
    // ==========================================
    _createPendingHistoryEntry(graph, actionLabel, stake, meta = {}, contractId = null) {
      const isCont = Boolean(meta.isContinuation);
      const isCasc = Boolean(meta.isCascadeStep);
      const contTag = isCont
        ? `CONT ${meta.continuationStep}/${meta.continuationMax}`
        : (isCasc ? `SEQ #${Number(meta.cascadeStep || 0) + 1}` : '');
      const historyId = `rfh_${++this._histCounter}_${Date.now()}`;
      const entry = {
        id: historyId,
        contractId: contractId || null,
        time: new Date().toLocaleTimeString(),
        market: graph?.short || 'MKT',
        type: actionLabel,
        stake: Number(stake || 0.35),
        profit: null,
        win: null,
        pending: true,
        failed: false,
        errorText: '',
        contTag
      };
      this.history.unshift(entry);
      if (this.history.length > 150) this.history.pop();
      return entry;
    }

    async executeTrade(graph, action, strat, meta = {}) {
      const isIndep = Boolean(strat?.independentTickMode);
      if (!this.running || !graph) return;
      const opIdx = this._getOperatingGraphIndex();
      if (opIdx >= 0 && opIdx !== graph.index) return;
      if (!isIndep && this.isExecutingTrade) return;
      if (!isIndep) this.isExecutingTrade = true;

      const tDispatchStart = performance.now();
      const prebuilt = (meta.prebuiltOrder && meta.prebuiltOrder.marketId === graph.marketId && meta.prebuiltOrder.contractType === (action === 'RISE' ? 'CALL' : 'PUT'))
        ? meta.prebuiltOrder
        : null;

      const contractType = prebuilt ? prebuilt.contractType : (action === 'RISE' ? 'CALL' : 'PUT');
      const rawStake = meta.stakeOverride !== undefined
        ? meta.stakeOverride
        : (prebuilt ? prebuilt.stake : Number(this.currentStake || this.risk.stake || 0.35));
      const stake = Math.max(0.35, Math.round(Number(rawStake) * 100) / 100);
      const duration = prebuilt ? prebuilt.duration : Math.max(1, Math.min(10, Number(strat?.contractDuration || this.risk.duration || 1)));
      const isCont = Boolean(meta.isContinuation);
      const isCasc = Boolean(meta.isCascadeStep);
      const contLabel = isCont ? ` [CONT ${meta.continuationStep}/${meta.continuationMax}]` : (isCasc ? ` [SEQ #${Number(meta.cascadeStep || 0) + 1}]` : '');

      graph.pendingOrder = {
        market: graph.marketId,
        action,
        contractType,
        stake,
        openedAt: Date.now()
      };

      const isRealAccount = this.mode === 'real' && window.state?.auth?.status === 'connected';

      if (!isRealAccount) {
        const lastTick = graph.ticks[graph.ticks.length - 1];
        const entryEpoch = lastTick?.epoch || Math.floor(Date.now() / 1000);
        const entryPrice = graph.price;
        const contractId = `SIM_RF_${Date.now()}_${graph.index}_${Math.random().toString(36).slice(2, 6)}`;
        if (meta.cascadeOpEntry) meta.cascadeOpEntry.contractId = contractId;
        const histEntry = this._createPendingHistoryEntry(graph, action, stake, meta, contractId);

        if (!Array.isArray(graph.pendingSimSettlements)) graph.pendingSimSettlements = [];
        graph.pendingSimSettlements.push({
          contractId,
          historyId: histEntry.id,
          remaining: duration,
          entryPrice,
          entryEpoch,
          entryTickSeq: graph.tickSeq || 0,
          contractType,
          action,
          stake,
          duration,
          graphIndex: graph.index,
          isContinuation: isCont,
          continuationStep: meta.continuationStep || 0,
          continuationMax: meta.continuationMax || 0,
          cascadeId: meta.cascadeId || null,
          cascadeStep: meta.cascadeStep ?? null,
          independentTickMode: isIndep
        });
        this._syncGraphPendingOrder(graph.index);
        this._syncGlobalExecutingFlag();
        this._prebuildNextOrders(graph, action);
        this.lastDispatchLatencyMs = Math.max(0, +(performance.now() - tDispatchStart).toFixed(2));
        this.renderHistory();
        this.renderAllCards();
        this.syncControlsUI();
        this.setFlowStage(
          isCont ? 'continuation' : 'entry',
          isCont
            ? `🔁 Continuação${contLabel} em ${graph.short} · ${action} · $${stake.toFixed(2)} (Cooldown ignorado)`
            : `🟢 Executando entrada instantânea${contLabel}: ${graph.short} · ${action} · $${stake.toFixed(2)}...`
        );
        log('TRADE', `Executando${contLabel} ${action} (${contractType}) em ${graph.short} · Stake $${stake.toFixed(2)} (${duration}t) [${this.lastDispatchLatencyMs}ms]`);
        return;
      }

      // CONTA REAL / DEMO DERIV — ENVIO SINCRONO IMEDIATO NO SOCKET ANTES DE QUALQUER DOM/CANVAS
      const histEntry = this._createPendingHistoryEntry(graph, action, stake, meta, null);
      try {
        const authWs = window.state?.authWs;
        if (!authWs || authWs.readyState !== 1) {
          throw new Error('WebSocket autenticado da Deriv não está aberto.');
        }

        const currency = prebuilt?.currency || window.state?.auth?.activeAccount?.currency || 'USD';
        const buyParams = prebuilt?.parameters || {
          amount: stake,
          basis: 'stake',
          contract_type: contractType,
          currency,
          duration,
          duration_unit: 't',
          underlying_symbol: graph.marketId
        };

        const reqId = window.state.req++;
        this._pendingBuyReqs[reqId] = { graphIndex: graph.index, openedAt: Date.now() };

        const registerContract = (buyRes) => {
          delete this._pendingBuyReqs[reqId];
          const cid = buyRes.contract_id;
          if (!cid) return;
          if (meta.cascadeOpEntry) meta.cascadeOpEntry.contractId = cid;
          const buyStake = Number(buyRes.buy_price || stake);
          histEntry.contractId = cid;
          histEntry.stake = buyStake;
          if (window.state?.auth?.activeAccount) {
            if (buyRes.balance_after !== undefined) {
              window.state.auth.activeAccount.balance = Number(buyRes.balance_after);
            } else {
              window.state.auth.activeAccount.balance = Math.max(0, Number(window.state.auth.activeAccount.balance || 0) - buyStake);
            }
          }
          if (graph.pendingOrder) graph.pendingOrder.contractId = cid;
          this.activeContracts[cid] = {
            contractId: cid,
            historyId: histEntry.id,
            graphIndex: graph.index,
            market: graph.short,
            marketId: graph.marketId,
            contractType,
            action,
            stake: buyStake,
            duration,
            openedAt: Date.now(),
            isContinuation: isCont,
            continuationStep: meta.continuationStep || 0,
            continuationMax: meta.continuationMax || 0,
            cascadeId: meta.cascadeId || null,
            cascadeStep: meta.cascadeStep ?? null,
            independentTickMode: isIndep
          };
          this._syncGraphPendingOrder(graph.index);
          this._syncGlobalExecutingFlag();
          // Pré-prepara imediatamente a ordem seguinte enquanto o contrato decorre
          this._prebuildNextOrders(graph, action);
          if (Math.abs(buyStake - stake) >= 0.005) {
            queueMicrotask(() => this.renderHistory());
          }
          if (this.earlyPocBuffer[cid]) {
            const earlyPoc = this.earlyPocBuffer[cid];
            delete this.earlyPocBuffer[cid];
            this.handleOpenContract(earlyPoc);
          }
        };

        // 1) DISPARO IMEDIATO NO SOCKET (ZERO DOM/REFLOW ANTES DO ws.send!)
        const buyPromise = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (window.state?.buyWaiters) delete window.state.buyWaiters[reqId];
            delete this._pendingBuyReqs[reqId];
            reject(new Error('Tempo limite esgotado na compra direta Deriv.'));
          }, 12000);
          window.state.buyWaiters = window.state.buyWaiters || {};
          window.state.buyWaiters[reqId] = {
            resolve: (buyData) => {
              try { registerContract(buyData); } catch (_) {}
              resolve(buyData);
            },
            reject: (err) => {
              delete this._pendingBuyReqs[reqId];
              reject(err);
            },
            timer
          };
          authWs.send(JSON.stringify({
            buy: 1,
            subscribe: 1,
            price: Number(stake),
            parameters: buyParams,
            req_id: reqId
          }));
        });

        this.lastDispatchLatencyMs = Math.max(0, +(performance.now() - tDispatchStart).toFixed(2));
        this._syncGraphPendingOrder(graph.index);
        // Pré-prepara já o próximo payload enquanto aguardamos confirmação do buy
        this._prebuildNextOrders(graph, action);

        // 2) ATUALIZAÇÃO VISUAL ASSÍNCRONA APÓS O PACOTE JÁ ESTAR EM VOO
        queueMicrotask(() => {
          this.renderHistory();
          this.renderAllCards();
          this.syncControlsUI();
          this.setFlowStage(
            isCont ? 'continuation' : 'entry',
            isCont
              ? `🔁 Continuação${contLabel} em ${graph.short} · ${action} · $${stake.toFixed(2)} (${this.lastDispatchLatencyMs}ms)`
              : `🟢 Ordem enviada${contLabel} em ${this.lastDispatchLatencyMs}ms: ${graph.short} · ${action} · $${stake.toFixed(2)}`
          );
          log('TRADE', `Executando${contLabel} ${action} (${contractType}) em ${graph.short} · Stake $${stake.toFixed(2)} (${duration}t) · Despacho ${this.lastDispatchLatencyMs}ms`);
        });

        const buyRes = await buyPromise;
        const contractId = buyRes?.contract_id;
        if (contractId && this.activeContracts[contractId]) {
          this.setFlowStage('entry', `🟢 Ordem confirmada #${contractId}${contLabel} · ${graph.short} (${action} · $${stake.toFixed(2)})`);
        }
        this.syncStats();
      } catch (err) {
        histEntry.pending = false;
        histEntry.failed = true;
        histEntry.errorText = err.message || 'Falha na ordem Deriv';
        if (meta.cascadeOpEntry && meta.cascadeId && this._cascadesById[meta.cascadeId]) {
          const cas = this._cascadesById[meta.cascadeId];
          cas.ops = (cas.ops || []).filter(o => o !== meta.cascadeOpEntry);
        }
        this._syncGraphPendingOrder(graph.index);
        this._syncGlobalExecutingFlag();
        this.renderHistory();
        this.renderAllCards();
        this.syncControlsUI();
        this.setFlowStage('error', `❌ Falha na ordem Deriv: ${err.message}`);
        this.pushSms(`❌ Erro Deriv (${graph.short}): ${err.message}`, 'loss');
        log('ERROR', `Falha ao comprar ${action}: ${err.message}`);
        toast(`⚠️ Falha na execução: ${err.message}`);
      }
    }

    hasContract(contractId, poc = null) {
      if (!contractId) return false;
      if (this.activeContracts[contractId] || this.settledBalancePending[contractId]) return true;
      if (Object.keys(this._pendingBuyReqs).length > 0 && poc?.shortcode && /^(CALL|PUT)_/.test(String(poc.shortcode))) {
        return true;
      }
      return false;
    }

    handleOpenContract(poc) {
      if (!poc) return;
      const cid = poc.contract_id;

      // Trailing POC (ex: is_sold: 1 após já termos liquidado em is_expired+is_settleable) -> apenas reconcilia saldo e faz forget
      if (this.settledBalancePending[cid]) {
        const hasNewTradeInFlight = Object.keys(this.activeContracts).length > 0 || Object.keys(this._pendingBuyReqs).length > 0;
        if (!hasNewTradeInFlight && poc.balance_after !== undefined && window.state?.auth?.activeAccount) {
          window.state.auth.activeAccount.balance = Number(poc.balance_after);
          queueMicrotask(() => {
            if (typeof window.renderAccountCardUI === 'function') window.renderAccountCardUI();
            this.syncStats();
          });
        }
        if (poc.is_sold === 1 || ['won', 'lost'].includes(poc.status)) {
          delete this.settledBalancePending[cid];
          if (poc.id && window.DerivCentralExecutionGateway?.forgetSubscription) {
            setTimeout(() => window.DerivCentralExecutionGateway.forgetSubscription(poc.id), 30);
          }
        }
        return;
      }

      if (!this.activeContracts[cid]) {
        const isFinishedEarly =
          poc.is_sold === 1 ||
          ['won', 'lost'].includes(poc.status) ||
          (Number(poc.is_expired) === 1 && Number(poc.is_settleable) === 1 && poc.exit_spot !== undefined && poc.profit !== undefined);
        if (isFinishedEarly) this.earlyPocBuffer[cid] = poc;
        return;
      }

      // LIQUIDAÇÃO IMEDIATA: Assim que o tick de saída chega (is_expired===1 && is_settleable===1 && exit_spot presente),
      // a Deriv já enviou o resultado final sem esperar os +1s a +2s extras de is_sold===1!
      const isFinished =
        poc.is_sold === 1 ||
        ['won', 'lost'].includes(poc.status) ||
        (Number(poc.is_expired) === 1 && Number(poc.is_settleable) === 1 && poc.exit_spot !== undefined && poc.profit !== undefined);
      if (!isFinished) return;

      const meta = this.activeContracts[cid];
      delete this.activeContracts[cid];
      if (poc.is_sold !== 1) {
        this.settledBalancePending[cid] = Date.now();
        // Prune fallback após 20s
        const now = Date.now();
        Object.keys(this.settledBalancePending).forEach(k => {
          if (now - this.settledBalancePending[k] > 20000) delete this.settledBalancePending[k];
        });
      }

      this._syncGraphPendingOrder(meta.graphIndex);
      this._syncGlobalExecutingFlag();

      const win = poc.status === 'won' || Number(poc.profit) > 0;
      const profit = Number(poc.profit !== undefined ? poc.profit : (win ? (meta.stake * 0.89) : -meta.stake));
      const payoutRatio = meta.stake > 0 && win ? +((meta.stake + profit) / meta.stake).toFixed(4) : 1.95;

      if (window.state?.auth?.activeAccount && poc.balance_after !== undefined) {
        window.state.auth.activeAccount.balance = Number(poc.balance_after);
      }

      this.onTradeResult({
        contractId: cid,
        historyId: meta.historyId || null,
        graphIndex: meta.graphIndex,
        market: meta.market,
        marketId: meta.marketId,
        contractType: meta.contractType,
        action: meta.action,
        stake: meta.stake,
        profit,
        payoutRatio,
        win,
        isContinuation: meta.isContinuation,
        continuationStep: meta.continuationStep,
        continuationMax: meta.continuationMax,
        cascadeId: meta.cascadeId || null,
        cascadeStep: meta.cascadeStep ?? null,
        independentTickMode: Boolean(meta.independentTickMode)
      });

      if (poc.id && poc.is_sold === 1 && window.DerivCentralExecutionGateway?.forgetSubscription) {
        setTimeout(() => window.DerivCentralExecutionGateway.forgetSubscription(poc.id), 40);
      }
    }

    onTradeResult(res) {
      const strat = this.getActiveStrategy();
      const graph = this.graphs[res.graphIndex];
      const profit = +Number(res.profit || 0).toFixed(2);
      const mktLabel = res.market || graph?.short || 'MKT';
      const actionLabel = res.action || (res.contractType === 'CALL' ? 'RISE' : 'FALL');
      const isCont = Boolean(res.isContinuation);
      const isCascadeRes = Boolean(res.cascadeId);

      this.stats.ops++;
      if (res.win) {
        this.stats.wins++;
        this.stats.profit = +(this.stats.profit + profit).toFixed(2);
      } else {
        this.stats.losses++;
        this.stats.profit = +(this.stats.profit + profit).toFixed(2);
      }
      this.stats.winrate = Math.round((this.stats.wins / Math.max(1, this.stats.ops)) * 100);

      if (graph) {
        graph.totalTrades = (graph.totalTrades || 0) + 1;
        graph.profit = +((graph.profit || 0) + profit).toFixed(2);
        graph.lastResultWin = Boolean(res.win);
        graph.lastResultText = `${res.win ? '✓ WIN' : '✗ LOSS'} ${profit >= 0 ? '+' : '-'}$${Math.abs(profit).toFixed(2)}`;
        this._syncGraphPendingOrder(res.graphIndex);
      }

      const cascade = res.cascadeId ? this._cascadesById[res.cascadeId] : null;
      let skipMartingaleStep = false;
      if (cascade && Array.isArray(cascade.ops)) {
        const op = cascade.ops.find(o => o.stepIndex === res.cascadeStep) || cascade.ops.find(o => o.contractId === res.contractId);
        if (op) {
          op.settled = true;
          op.win = Boolean(res.win);
          op.profit = profit;
        }
        // WIN em qualquer condição encerra imediatamente a sequência (impede disparo das condições B/C!)
        if (res.win) {
          cascade.won = true;
          cascade.sequenceFinished = true;
          cascade.pendingCooldownAfterReset = true;
        }
        // Se alguma condição desta cascata já liquidou em WIN, preserva o reset sem incrementar streak falso
        if (!res.win && (cascade.won || cascade.ops.some(o => Number(o.stepIndex) > Number(res.cascadeStep) && o.settled && o.win))) {
          skipMartingaleStep = true;
        }
      }
      if (!skipMartingaleStep) {
        this.calculateNextStake(res.win, res.payoutRatio || 1.95);
      }

      const contTag = isCont
        ? `CONT ${res.continuationStep}/${res.continuationMax}`
        : (isCascadeRes ? `SEQ #${Number(res.cascadeStep || 0) + 1}` : '');
      let targetHist = null;
      if (res.historyId) {
        targetHist = this.history.find(h => h.id === res.historyId);
      }
      if (!targetHist && res.contractId) {
        targetHist = this.history.find(h => h.contractId === res.contractId);
      }
      if (targetHist) {
        targetHist.contractId = res.contractId || targetHist.contractId;
        targetHist.stake = Number(res.stake || targetHist.stake || 0.35);
        targetHist.profit = profit;
        targetHist.win = Boolean(res.win);
        targetHist.pending = false;
        targetHist.failed = false;
        if (contTag) targetHist.contTag = contTag;
      } else {
        this.history.unshift({
          id: `rfh_${++this._histCounter}_${Date.now()}`,
          contractId: res.contractId || null,
          time: new Date().toLocaleTimeString(),
          market: mktLabel,
          type: actionLabel,
          stake: Number(res.stake || 0.35),
          profit,
          win: Boolean(res.win),
          pending: false,
          failed: false,
          contTag
        });
        if (this.history.length > 150) this.history.pop();
      }

      this.lastResultLabel = `${res.win ? '🟢 WIN' : '🔴 LOSS'} em ${mktLabel} (${profit >= 0 ? '+' : ''}$${profit.toFixed(2)})`;
      this.lastResultUntil = Date.now() + 8000;

      // Adiciona SMS em memória sem rebuild síncrono ainda se houver continuação imediata
      this.pushSms(
        `${res.win ? '✅ WIN' : '❌ LOSS'} · ${mktLabel} · ${actionLabel}${contTag ? ` [${contTag}]` : ''} · ${profit >= 0 ? '+' : ''}$${profit.toFixed(2)}`,
        res.win ? 'win' : 'loss',
        true
      );

      let stoppedNow = false;
      let triggeredContinuation = false;

      if (this.running) {
        if (this._stopReasonPending) {
          const reason = this._stopReasonPending;
          this._stopReasonPending = null;
          this.stop(reason);
          stoppedNow = true;
        } else if (this.risk.stopWin > 0 && this.stats.profit >= this.risk.stopWin) {
          this.stop(`🎯 STOP WIN atingido (+$${this.stats.profit.toFixed(2)})!`);
          stoppedNow = true;
        } else if (this.risk.stopLoss > 0 && this.stats.profit <= -Math.abs(this.risk.stopLoss)) {
          this.stop(`🛑 STOP LOSS atingido (-$${Math.abs(this.stats.profit).toFixed(2)})!`);
          stoppedNow = true;
        }
      }

      // DISPARO PRIORITÁRIO DE CONTINUAÇÃO PÓS-LOSS (< 1ms APÓS RESULTADO, ANTES DO REBUILD DO DOM)
      const contCfg = strat?.continueOnLoss;
      if (!stoppedNow && this.running && !res.win && !isCascadeRes && contCfg?.enabled) {
        const maxTicks = Math.max(1, Math.min(50, Number(contCfg.maxTicks || 1)));
        const nextCount = (this.continuation.active && this.continuation.graphIndex === res.graphIndex)
          ? this.continuation.count + 1
          : 1;

        if (nextCount <= maxTicks) {
          const nextAction = contCfg.direction === 'reverse'
            ? (actionLabel === 'RISE' ? 'FALL' : 'RISE')
            : actionLabel;

          this.continuation = {
            active: true,
            count: nextCount,
            maxTicks,
            graphIndex: res.graphIndex,
            lastAction: nextAction
          };
          this._clearActiveCooldown();

          const contMsg = `🔁 CONTINUAÇÃO PÓS-LOSS (${nextCount}/${maxTicks}) · ${mktLabel} · ${nextAction} · Stake $${this.currentStake.toFixed(2)} (Cooldown ignorado)`;
          this.pushSms(contMsg, 'continuation', true);

          if (graph) {
            triggeredContinuation = true;
            const prebuilt = this._preparedContinuationOrder &&
              this._preparedContinuationOrder.graphIndex === graph.index &&
              this._preparedContinuationOrder.action === nextAction &&
              Math.abs(this._preparedContinuationOrder.stake - this.currentStake) < 0.005
                ? this._preparedContinuationOrder
                : null;
            this.executeTrade(graph, nextAction, strat, {
              isContinuation: true,
              continuationStep: nextCount,
              continuationMax: maxTicks,
              prebuiltOrder: prebuilt,
              reason: `Continuação pós-loss ${nextCount}/${maxTicks}`
            });
          }
        } else {
          this.continuation = { active: false, count: 0, maxTicks: 0, graphIndex: -1, lastAction: null };
          this.pushSms(`⏹ Fim da sequência de continuação (${maxTicks}/${maxTicks}) em ${mktLabel}. Retomando fluxo normal.`, 'info', true);
        }
      } else if (!stoppedNow && !isCascadeRes) {
        this.continuation = { active: false, count: 0, maxTicks: 0, graphIndex: -1, lastAction: null };
      }

      // Atualização imediata da tela após envio prioritário no socket
      const flushUI = () => {
        this.syncStats();
        this.renderHistory();
        this.renderSmsFeed();
        if (graph) this._scheduleCardRender(res.graphIndex);
        if (typeof window.renderAccountCardUI === 'function' && this.mode === 'real') {
          window.renderAccountCardUI();
        }
        if (window.TradeSoundEngine) {
          window.TradeSoundEngine.notifyResult({
            tradeId: res.contractId || `rf_${res.graphIndex}_${Date.now()}`,
            win: Boolean(res.win),
            profit,
            settled: true
          });
        }
        toast(`${res.win ? '🟢 WIN' : '🔴 LOSS'} em ${mktLabel} (${profit >= 0 ? '+' : ''}$${profit.toFixed(2)})`);
      };

      if (triggeredContinuation) {
        queueMicrotask(flushUI);
        return;
      }

      flushUI();
      if (!this.running || stoppedNow) return;

      // SEQUÊNCIA TICK-A-TICK INDEPENDENTE:
      // Mantém sequência ativa e ignora cooldown até concluir todas as condições definidas e liquidar todas as operações abertas do gráfico!
      if (graph && graph.activeCascade?.active && (!res.cascadeId || graph.activeCascade.id === res.cascadeId)) {
        const openLeft = this._getOpenCountForGraph(res.graphIndex);
        const allDispatched = this._areAllCascadeConditionsDispatched(graph, strat);
        const wonCascade = Boolean(graph.activeCascade.won || (graph.activeCascade.ops || []).some(o => o.settled && o.win));
        if (wonCascade) {
          graph.activeCascade.won = true;
          graph.activeCascade.sequenceFinished = true;
        }
        if ((wonCascade || graph.activeCascade.sequenceFinished || allDispatched) && openLeft === 0) {
          graph.activeCascade.pendingCooldownAfterReset = true;
          this._endGraphCascadeToInitialAnalysis(graph, {
            exhausted: allDispatched,
            won: wonCascade,
            direction: graph.activeCascade.direction
          });
          if (!this._isCooldownActive() && !this._isAnyCascadeActive()) {
            const activeCount = this.graphs.filter(g => g.enabled).length;
            this.setFlowStage('analyzing', `${this.lastResultLabel} · Analisando ${activeCount} mercados...`);
            this.evaluateAllGraphs();
          }
          return;
        }
        graph.activeCascade.pendingCooldownAfterReset = true;
        this.syncControlsUI();
        this.setFlowStage(
          'entry',
          wonCascade
            ? `${this.lastResultLabel} · WIN confirmado em ${graph.short} (aguardando ${openLeft} contrato(s) aberto(s))`
            : `${this.lastResultLabel} · Sequência ativa em ${graph.short} (${openLeft > 0 ? `${openLeft} aberta(s)` : 'aguardando próximo movimento da sequência'})`
        );
        return;
      }

      // Se estamos em modo independente e ainda existem operações abertas ou outra sequência ativa, aguarda fechamento antes do cooldown final
      if (strat?.independentTickMode && (this._isAnyCascadeActive() || this._getTotalOpenOperationsCount() > 0)) {
        this.syncControlsUI();
        this.setFlowStage('entry', `${this.lastResultLabel} · Aguardando contratos abertos restantes...`);
        return;
      }

      this.setFlowStage('success', `${this.lastResultLabel}`);

      if (this.cooldownEnabled && this.cooldownSeconds > 0) {
        this.startCooldown(this.cooldownSeconds);
      } else {
        this.cooldownRemaining = 0;
        this.syncControlsUI();
        this.renderAllCards();
        const activeCount = this.graphs.filter(g => g.enabled).length;
        this.setFlowStage('analyzing', `${this.lastResultLabel} · Analisando ${activeCount} mercados...`);
        this.evaluateAllGraphs();
      }
    }

    startCooldown(sec) {
      if (!this.cooldownEnabled || this.continuation.active || this._isAnyCascadeActive()) {
        this._clearActiveCooldown();
        return false;
      }
      const seconds = Math.max(1, Math.min(600, Math.round(Number(sec || this.cooldownSeconds || 5))));
      this._clearActiveCooldown();
      this.cooldownRemaining = seconds;
      this.cooldownUntil = Date.now() + (seconds * 1000);

      const updateUi = () => {
        const remaining = Math.max(0, Math.ceil((this.cooldownUntil - Date.now()) / 1000));
        this.cooldownRemaining = remaining;
        this.syncControlsUI();
        const prefix = (this.lastResultLabel && Date.now() < this.lastResultUntil) ? `${this.lastResultLabel} · ` : '';
        this.setFlowStage('cooldown', `${prefix}⏳ COOLDOWN ${remaining}s (Entradas Virtuais ativas)`);
        this.renderAllCards();
      };

      updateUi();

      this.cooldownTimer = setInterval(() => {
        const remaining = Math.max(0, Math.ceil((this.cooldownUntil - Date.now()) / 1000));
        this.cooldownRemaining = remaining;
        if (remaining <= 0) {
          this._clearActiveCooldown();
          this.syncControlsUI();
          this.renderAllCards();
          if (this.running) {
            const activeCount = this.graphs.filter(g => g.enabled).length;
            this.setFlowStage('analyzing', `🟡 Cooldown concluído · Analisando ${activeCount} mercados ativos...`);
            this.evaluateAllGraphs();
          } else {
            this.setFlowStage('idle', '⚪ Robô Rise & Fall parado');
          }
        } else {
          updateUi();
        }
      }, 250);
      return true;
    }

    syncStats() {
      const elBal = document.getElementById('rfStatBalance');
      const elProf = document.getElementById('rfStatProfit');
      const elWin = document.getElementById('rfStatWinrate');
      const elOps = document.getElementById('rfStatOps');

      const accBal = (this.mode === 'real' && window.state?.auth?.status === 'connected' && window.state?.auth?.activeAccount)
        ? Number(window.state.auth.activeAccount.balance || 0)
        : Number(this.stats.balance);
      if (elBal) elBal.textContent = `$${accBal.toFixed(2)}`;
      if (elProf) {
        elProf.textContent = `${this.stats.profit >= 0 ? '+' : ''}$${this.stats.profit.toFixed(2)}`;
        elProf.className = `h-stat-val ${this.stats.profit >= 0 ? 'profit' : 'loss'}`;
      }
      if (elWin) elWin.textContent = `${this.stats.winrate}%`;
      if (elOps) elOps.textContent = this.stats.ops;
    }

    clearHistory() {
      this.history = [];
      this.smsLogs = [];
      this.stats.ops = 0;
      this.stats.wins = 0;
      this.stats.losses = 0;
      this.stats.winrate = 0;
      this.stats.profit = 0;
      this.graphs.forEach(g => {
        g.totalTrades = 0;
        g.profit = 0;
        g.lastResultText = 'Sem operações ainda';
        g.lastResultWin = null;
      });
      this.syncStats();
      this.renderHistory();
      this.renderSmsFeed();
      this.renderAllCards();
      toast('Histórico Rise/Fall limpo.');
    }

    renderHistory() {
      const tbody = document.getElementById('rfHistoryBody');
      if (!tbody) return;
      if (!this.history.length) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#5a736e;padding:14px">Nenhuma operação no histórico.</td></tr>';
        return;
      }
      tbody.innerHTML = this.history.slice(0, 60).map(h => {
        let resHtml;
        if (h.pending) {
          resHtml = '<span class="rf-hist-pending"><span class="rf-hist-dot"></span>Aguardando...</span>';
        } else if (h.failed) {
          resHtml = `<span class="rf-hist-err" title="${esc(h.errorText || 'Falha na ordem')}">⚠ Falhou</span>`;
        } else {
          const p = Number(h.profit || 0);
          resHtml = `<span class="${h.win ? 'h-tag-win' : 'h-tag-loss'}">${p >= 0 ? '+' : '-'}$${Math.abs(p).toFixed(2)}</span>`;
        }
        return `
        <tr>
          <td>${esc(h.time)}</td>
          <td><b>${esc(h.market)}</b>${h.contTag ? ` <small style="color:#38bdf8;font-weight:800">[${esc(h.contTag)}]</small>` : ''}</td>
          <td><span style="color:${h.type === 'RISE' ? '#00f5a0' : '#ff4d6d'};font-weight:800">${esc(h.type)}</span></td>
          <td>$${Number(h.stake || 0).toFixed(2)}</td>
          <td>${resHtml}</td>
        </tr>
      `;
      }).join('');
    }

    // ==========================================
    // ABA DE ESTRATÉGIAS: KAIZÉN AI & BUILDERS
    // ==========================================
    onSimpleContinueToggle() {
      const chk = document.getElementById('rfSimpleContinueOnLoss');
      const wrap = document.getElementById('rfSimpleContinueFields');
      const inp = document.getElementById('rfSimpleContinueMaxTicks');
      const dir = document.getElementById('rfSimpleContinueDirection');
      const on = Boolean(chk?.checked);
      if (wrap) wrap.style.opacity = on ? '1' : '0.45';
      if (inp) inp.disabled = !on;
      if (dir) dir.disabled = !on;
    }

    onSimpleIndependentToggle() {
      const chk = document.getElementById('rfSimpleIndependentMode');
      const on = Boolean(chk?.checked);
      const wrap = document.getElementById('rfSimpleCascadeWrap');
      const basicWrap = document.getElementById('rfSimpleBasicRulesWrap');
      if (wrap) wrap.style.display = on ? 'block' : 'none';
      if (basicWrap) basicWrap.style.opacity = on ? '0.45' : '1';
      if (on) {
        const rowsEl = document.getElementById('rfSimpleCascadeRows');
        if (rowsEl && rowsEl.children.length === 0) {
          this.applySimpleCascadePreset567();
        }
      }
    }

    _formatRfOriginPt(origin) {
      switch (String(origin || '').toLowerCase()) {
        case 'system': return 'Sistema';
        case 'ai': return 'IA';
        case 'manual_simple': return 'Manual Simples';
        case 'manual_pro': return 'Profissional';
        default: return 'Manual';
      }
    }

    _formatRfContractFamilyPt(fam) {
      switch (String(fam || 'CALL_PUT').toUpperCase()) {
        case 'CALL_PUT': return 'Subida / Descida';
        case 'CALL': return 'Apenas Subida';
        case 'PUT': return 'Apenas Descida';
        case 'ALL':
        case 'ANY': return 'Universal';
        case 'DIGITS': return 'Dígitos';
        default: return String(fam || 'Subida / Descida');
      }
    }

    _formatRfContractTypePt(ct) {
      switch (String(ct || 'CALL').toUpperCase()) {
        case 'CALL':
        case 'RISE': return 'Subida';
        case 'PUT':
        case 'FALL': return 'Descida';
        case 'DIGITOVER': return 'Dígito Acima';
        case 'DIGITUNDER': return 'Dígito Abaixo';
        case 'DIGITDIFF': return 'Dígito Diferente';
        case 'DIGITMATCH': return 'Dígito Igual';
        case 'DIGITEVEN': return 'Dígito Par';
        case 'DIGITODD': return 'Dígito Ímpar';
        default: return String(ct || '');
      }
    }

    _buildSimpleCascadeRowHtml(streakType = 'up', count = 5, action = 'FALL') {
      const counts = Array.from({ length: 15 }, (_, idx) => {
        const n = idx + 1;
        return `<option value="${n}" ${n === Number(count) ? 'selected' : ''}>${n}º movimento / ${n} seguida${n > 1 ? 's' : ''}</option>`;
      }).join('');
      return `
        <div class="rf-cascade-row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:7px 9px;background:#08161a;border:1px solid #2c1e4a;border-radius:7px">
          <span style="font-size:11px;font-weight:800;color:#c084fc">Condição:</span>
          <select class="rf-cas-dir" style="padding:4px 8px;background:#091518;color:#e2e8f0;border:1px solid #1a3337;border-radius:6px">
            <option value="up" ${streakType === 'up' ? 'selected' : ''}>Subidas</option>
            <option value="down" ${streakType === 'down' ? 'selected' : ''}>Descidas</option>
          </select>
          <select class="rf-cas-count" style="padding:4px 8px;background:#091518;color:#00f5a0;border:1px solid #1a3337;border-radius:6px">
            ${counts}
          </select>
          <span>→ Enviar na hora:</span>
          <select class="rf-cas-action" style="padding:4px 8px;background:#091518;color:#ffd166;border:1px solid #1a3337;border-radius:6px">
            <option value="RISE" ${action === 'RISE' ? 'selected' : ''}>Subida</option>
            <option value="FALL" ${action === 'FALL' ? 'selected' : ''}>Descida</option>
          </select>
          <button type="button" class="btn small danger" onclick="RiseFallEngine.removeSimpleCascadeRow(this)" title="Remover condição">✕</button>
        </div>
      `;
    }

    addSimpleCascadeRow(streakType = 'up', count = 5, action = 'FALL') {
      const rowsEl = document.getElementById('rfSimpleCascadeRows');
      if (!rowsEl) return;
      const nextDefault = rowsEl.children.length > 0 ? Math.min(15, 5 + rowsEl.children.length) : count;
      rowsEl.insertAdjacentHTML('beforeend', this._buildSimpleCascadeRowHtml(streakType, rowsEl.children.length > 0 && count === 5 ? nextDefault : count, action));
    }

    removeSimpleCascadeRow(btn) {
      const rowsEl = document.getElementById('rfSimpleCascadeRows');
      const row = btn?.closest?.('.rf-cascade-row');
      if (rowsEl && row && rowsEl.children.length > 1) {
        row.remove();
      } else {
        toast('Mantenha pelo menos 1 condição na sequência.');
      }
    }

    applySimpleCascadePreset567() {
      const rowsEl = document.getElementById('rfSimpleCascadeRows');
      if (!rowsEl) return;
      rowsEl.innerHTML = [
        this._buildSimpleCascadeRowHtml('up', 5, 'FALL'),
        this._buildSimpleCascadeRowHtml('up', 6, 'FALL'),
        this._buildSimpleCascadeRowHtml('up', 7, 'FALL')
      ].join('');
    }

    renderStrategyStudio() {
      const container = document.getElementById('riseFallStrategyStudioContainer');
      if (!container) return;

      container.innerHTML = `
        <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap">
          <button type="button" class="btn small primary" id="rfSubTabAi" onclick="RiseFallEngine.switchStudioTab('ai')">✨ 1. KAIZÉN IA</button>
          <button type="button" class="btn small" id="rfSubTabSimple" onclick="RiseFallEngine.switchStudioTab('simple')">📐 2. Construtor Manual Simples</button>
          <button type="button" class="btn small" id="rfSubTabPro" onclick="RiseFallEngine.switchStudioTab('pro')">⚡ 3. Construtor Profissional</button>
          <button type="button" class="btn small" id="rfSubTabLibrary" onclick="RiseFallEngine.switchStudioTab('library')">📚 4. Biblioteca Subida e Descida</button>
          <button type="button" class="btn small" id="rfSubTabMartingale" onclick="RiseFallEngine.switchStudioTab('martingale')">💎 5. Martingale Personalizado</button>
        </div>

        <!-- 1. GERADOR KAIZÉN IA (INTERPRETAÇÃO LIVRE + PLANO + GERAÇÃO) -->
        <div id="rfStudioPaneAi" style="display:block">
          <div class="card" style="background:#091216;border:1px solid #1e3a4e">
            <h3 style="margin:0 0 6px;color:#c084fc;font-size:14px">✨ KAIZÉN IA — Gerador Livre Subida e Descida (Multi-AI)</h3>
            <p style="font-size:11.5px;color:#94a3b8;margin:0 0 10px">Descreva livremente qualquer estratégia em linguagem natural (sem ficar preso a modelos fixos). A IA apresenta primeiro um <b>plano técnico completo</b> para aprovar, editar ou rejeitar antes de gerar e guardar na biblioteca.</p>
            <textarea id="rfAiPrompt" style="width:100%;min-height:96px;background:#050b0d;border:1px solid #1a3337;border-radius:8px;color:#f1f5f9;padding:10px;font-size:12px" placeholder="Descreva livremente a sua ideia (ex.: sequências, reversões, percentagens, volatilidade, filtros, condições independentes movimento a movimento 5→6→7, continuação pós-perda, duração, etc.)."></textarea>
            <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
              <button type="button" class="btn primary" style="background:linear-gradient(135deg,#9333ea,#4f46e5);border:0;color:#fff;font-weight:800" onclick="RiseFallEngine.generateAiPlan()">🧠 1. Interpretar e Criar Plano</button>
              <button type="button" class="btn" onclick="RiseFallEngine.generateAiStrategy()">⚡ Geração Rápida Direta</button>
              <button type="button" class="btn" onclick="document.getElementById('rfAiPrompt').value='Depois de 4 subidas consecutivas, prever uma descida no próximo tick em qualquer dos 10 gráficos ativos.'">Exemplo: 4 Subidas → Descida</button>
              <button type="button" class="btn" onclick="document.getElementById('rfAiPrompt').value='Quero um robô movimento a movimento independente sem esperar o contrato fechar: chegou em 5 subidas manda operação 1 Descida, chegou em 6 subidas manda operação 2 Descida, chegou em 7 subidas manda operação 3 Descida, ignorando pausa até retomar análise inicial.'">Exemplo: Sequência 5→6→7</button>
              <button type="button" class="btn" onclick="document.getElementById('rfAiPrompt').value='Combinar análise de sequência de 3 descidas seguidas com percentagem de descidas acima de 60% e continuação pós-perda até 3 movimentos.'">Exemplo: Sequência + % + Continuação</button>
            </div>
            <div id="rfAiResultBox" style="margin-top:12px;display:none"></div>
          </div>
        </div>

        <!-- 2. CONSTRUTOR MANUAL SIMPLES -->
        <div id="rfStudioPaneSimple" style="display:none">
          <div class="card" style="background:#091216;border:1px solid #1b2f35">
            <h3 style="margin:0 0 6px;color:#00f5a0;font-size:14px">📐 Construtor Manual Simples (Todos os 10 Gráficos)</h3>
            <p style="font-size:11.5px;color:#94a3b8;margin:0 0 12px">A estratégia monitoriza todos os gráficos ativos simultaneamente e dispara a entrada instantânea no primeiro gráfico que bater o padrão.</p>
            <div class="row">
              <div class="field" style="flex:1.5">
                <label>Nome da Estratégia</label>
                <input id="rfSimpleName" value="Minha Estratégia Subida e Descida">
              </div>
              <div class="field">
                <label>Duração (movimentos)</label>
                <input id="rfSimpleDuration" type="number" min="1" max="10" value="1">
              </div>
            </div>

            <div id="rfSimpleBasicRulesWrap">
              <div style="margin-top:10px;padding:10px;background:#050b0d;border:1px solid #172c30;border-radius:8px">
                <div style="font-weight:800;font-size:12px;color:#8be3c9;margin-bottom:8px">Regra 1 (Condição de Subida · até 15 movimentos)</div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                  <span>SE ocorrerem</span>
                  <select id="rfSimpleUpCount" style="padding:4px 8px;background:#091518;color:#00f5a0;border:1px solid #1a3337;border-radius:6px">
                    ${Array.from({ length: 15 }, (_, idx) => {
                      const n = idx + 1;
                      return `<option value="${n}" ${n === 3 ? 'selected' : ''}>${n} subida${n > 1 ? 's' : ''} consecutiva${n > 1 ? 's' : ''}</option>`;
                    }).join('')}
                  </select>
                  <span>ENTÃO comprar:</span>
                  <select id="rfSimpleUpAction" style="padding:4px 8px;background:#091518;color:#e2e8f0;border:1px solid #1a3337;border-radius:6px">
                    <option value="RISE" selected>Subida</option>
                    <option value="FALL">Descida</option>
                    <option value="WAIT">Aguardar</option>
                  </select>
                </div>
              </div>
              <div style="margin-top:10px;padding:10px;background:#050b0d;border:1px solid #172c30;border-radius:8px">
                <div style="font-weight:800;font-size:12px;color:#ff8093;margin-bottom:8px">Regra 2 (Condição de Descida · até 15 movimentos)</div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                  <span>SE ocorrerem</span>
                  <select id="rfSimpleDownCount" style="padding:4px 8px;background:#091518;color:#ff4d6d;border:1px solid #1a3337;border-radius:6px">
                    ${Array.from({ length: 15 }, (_, idx) => {
                      const n = idx + 1;
                      return `<option value="${n}" ${n === 3 ? 'selected' : ''}>${n} descida${n > 1 ? 's' : ''} consecutiva${n > 1 ? 's' : ''}</option>`;
                    }).join('')}
                  </select>
                  <span>ENTÃO comprar:</span>
                  <select id="rfSimpleDownAction" style="padding:4px 8px;background:#091518;color:#e2e8f0;border:1px solid #1a3337;border-radius:6px">
                    <option value="FALL" selected>Descida</option>
                    <option value="RISE">Subida</option>
                    <option value="WAIT">Aguardar</option>
                  </select>
                </div>
              </div>
            </div>

            <!-- MODO INDEPENDENTE MOVIMENTO A MOVIMENTO (SEQUÊNCIA DE CONDIÇÕES SEM ESPERAR FECHAR CONTRATO) -->
            <div style="margin-top:10px;padding:12px;background:#0b0816;border:1px solid #3c2463;border-radius:8px">
              <label style="display:flex;align-items:center;gap:9px;cursor:pointer;font-weight:800;font-size:12.5px;color:#c084fc">
                <input type="checkbox" id="rfSimpleIndependentMode" onchange="RiseFallEngine.onSimpleIndependentToggle()" style="width:16px;height:16px;accent-color:#c084fc">
                <span>⚡ [Opcional] Condições Independentes Movimento a Movimento (ex.: 5 → Op. 1, 6 → Op. 2, 7 → Op. 3 · Não espera fechar)</span>
              </label>
              <p style="font-size:11px;color:#a89bc9;margin:5px 0 0 25px">Cada condição dispara de forma independente assim que o movimento chega, sem esperar o contrato anterior encerrar, aplicando Martingale antecipado se a sequência avançar e ignorando a pausa até retomar a análise inicial.</p>
              <div id="rfSimpleCascadeWrap" style="display:none;margin-top:10px;padding-left:25px">
                <div style="display:flex;gap:8px;margin-bottom:8px;flex-wrap:wrap">
                  <button type="button" class="btn small primary" onclick="RiseFallEngine.addSimpleCascadeRow('up', 5, 'FALL')">+ Adicionar Condição</button>
                  <button type="button" class="btn small" onclick="RiseFallEngine.applySimpleCascadePreset567()">⚡ Modelo 5→6→7 Subidas</button>
                </div>
                <div id="rfSimpleCascadeRows" style="display:flex;flex-direction:column;gap:6px"></div>
              </div>
            </div>

            <!-- MOVIMENTOS DE ESPERA OPCIONAIS (0 A 15 MOVIMENTOS) -->
            <div style="margin-top:10px;padding:10px;background:#050b0d;border:1px solid #172c30;border-radius:8px">
              <div style="font-weight:800;font-size:12px;color:#a7f3d0;margin-bottom:8px">⏱ Movimentos de Espera Pós-Sinal (Opcional · até 15 movimentos)</div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <span>Aguardar antes da entrada:</span>
                <select id="rfSimpleWaitTicks" style="padding:4px 8px;background:#091518;color:#38bdf8;border:1px solid #1a3337;border-radius:6px">
                  <option value="0" selected>0 movimentos (Entrada instantânea · opcional desativado)</option>
                  ${Array.from({ length: 15 }, (_, idx) => {
                    const n = idx + 1;
                    return `<option value="${n}">${n} movimento${n > 1 ? 's' : ''} de espera</option>`;
                  }).join('')}
                </select>
              </div>
              <p style="font-size:11px;color:#8aa7a0;margin:6px 0 0">Opcional: deixe em <b>0 movimentos</b> para entrar no mesmo instante em que o padrão bater, ou escolha até <b>15 movimentos</b> opcionais de espera.</p>
            </div>

            <!-- OPÇÃO OPCIONAL: CONTINUAR NO MOVIMENTO SEGUINTE EM CASO DE PERDA (IGNORA PAUSA) -->
            <div style="margin-top:10px;padding:12px;background:#061218;border:1px solid #1d465e;border-radius:8px">
              <label style="display:flex;align-items:center;gap:9px;cursor:pointer;font-weight:800;font-size:12.5px;color:#38bdf8">
                <input type="checkbox" id="rfSimpleContinueOnLoss" onchange="RiseFallEngine.onSimpleContinueToggle()" style="width:16px;height:16px;accent-color:#38bdf8">
                <span>🔁 [Opcional] Em caso de perda, continuar operando no movimento seguinte (ignora pausa de espera)</span>
              </label>
              <p style="font-size:11px;color:#8aa7a0;margin:5px 0 10px 25px">Quando ativado, após qualquer perda o robô ignora a pausa de espera e dispara imediatamente a entrada seguinte no mesmo gráfico até recuperar (vitória) ou atingir o limite de movimentos definido.</p>
              <div id="rfSimpleContinueFields" class="row" style="opacity:0.45;padding-left:25px">
                <div class="field" style="max-width:220px">
                  <label>Continuar até quantos movimentos de preço</label>
                  <input id="rfSimpleContinueMaxTicks" type="number" min="1" max="50" value="3" disabled>
                </div>
                <div class="field">
                  <label>Direção na continuação</label>
                  <select id="rfSimpleContinueDirection" disabled>
                    <option value="same" selected>Mesma direção da entrada anterior</option>
                    <option value="reverse">Inverter direção após perda</option>
                  </select>
                </div>
              </div>
            </div>

            <div style="margin-top:12px">
              <button type="button" class="btn primary" onclick="RiseFallEngine.saveSimpleStrategy()">💾 Guardar Estratégia Simples</button>
            </div>
          </div>
        </div>

        <!-- 3. CONSTRUTOR PROFISSIONAL -->
        <div id="rfStudioPanePro" style="display:none">
          <div class="card" style="background:#091216;border:1px solid #1b2f35">
            <h3 style="margin:0 0 6px;color:#38bdf8;font-size:14px">⚡ Construtor Profissional (Estatísticas e Percentagens)</h3>
            <p style="font-size:11.5px;color:#94a3b8;margin:0 0 12px">Crie regras avançadas combinando percentagens de subida/descida, sequências e varredura global ou direcionada.</p>
            <div class="row">
              <div class="field" style="flex:1.5">
                <label>Nome</label>
                <input id="rfProName" value="KAIZÉN PROPORÇÃO PROFISSIONAL">
              </div>
              <div class="field">
                <label>Gráficos Monitorizados</label>
                <select id="rfProGraphSelect">
                  <option value="all" selected>🌐 Todos os 10 gráficos ativos (Automático)</option>
                  ${RISE_FALL_MARKETS_DEF.map((m, i) => `<option value="${i}">Apenas #${i + 1} - ${m.short}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label>Duração (movimentos)</label>
                <input id="rfProDuration" type="number" min="1" max="10" value="1">
              </div>
            </div>
            <div class="row" style="margin-top:10px">
              <div class="field">
                <label>Condição de Subida</label>
                <select id="rfProRiseCond">
                  <option value="pct_60">Percentagem de Subida &gt;= 60%</option>
                  <option value="pct_65">Percentagem de Subida &gt;= 65%</option>
                  <option value="pct_70">Percentagem de Subida &gt;= 70%</option>
                  <option value="streak_4">4 Subidas consecutivas</option>
                </select>
              </div>
              <div class="field">
                <label>Condição de Descida</label>
                <select id="rfProFallCond">
                  <option value="pct_60">Percentagem de Descida &gt;= 60%</option>
                  <option value="pct_65">Percentagem de Descida &gt;= 65%</option>
                  <option value="pct_70">Percentagem de Descida &gt;= 70%</option>
                  <option value="streak_4">4 Descidas consecutivas</option>
                </select>
              </div>
            </div>
            <div style="margin-top:10px;padding:10px;background:#0b0816;border:1px solid #3c2463;border-radius:8px">
              <label style="display:flex;align-items:center;gap:9px;cursor:pointer;font-weight:800;font-size:12px;color:#c084fc">
                <input type="checkbox" id="rfProIndependentMode" style="width:15px;height:15px;accent-color:#c084fc">
                <span>⚡ Execução independente movimento a movimento (não espera contrato anterior encerrar e ignora pausa na sequência)</span>
              </label>
            </div>
            <div style="margin-top:12px">
              <button type="button" class="btn primary" onclick="RiseFallEngine.saveProStrategy()">💾 Guardar Estratégia Profissional</button>
            </div>
          </div>
        </div>

        <!-- 4. BIBLIOTECA EXCLUSIVA SUBIDA E DESCIDA -->
        <div id="rfStudioPaneLibrary" style="display:none">
          <div class="card" style="background:#091216;border:1px solid #1b2f35">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;flex-wrap:wrap">
              <h3 style="margin:0;font-size:14px;color:#f8fafc">📚 Biblioteca Exclusiva Subida e Descida <span class="tag">${this.strategies.length}</span></h3>
              <button type="button" class="btn small" style="border-color:#00f5a0;color:#00f5a0" onclick="RiseFallEngine.openScriptEditor(null)">🔓 + Nova Estratégia Script Livre</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px">
              ${this.strategies.map(s => {
                const avHtml = window.KaizenRobotImages ? window.KaizenRobotImages.avatarHtml(s.id, s.name, 42) : '';
                const imgBtn = window.KaizenRobotImages ? window.KaizenRobotImages.pickerButtonHtml(s.id, s.name, 'Imagem') : '';
                const isFreeJs = s.engine === 'free_js';
                return `
                <div style="background:#050c0e;border:1px solid ${s.id === this.activeStrategyId ? '#00f5a0' : '#162e33'};border-radius:10px;padding:11px">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                    <div style="display:flex;align-items:center;gap:9px;min-width:0">
                      ${avHtml}
                      <div style="min-width:0">
                        <b style="color:#f1f5f9;font-size:12.5px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.name)}</b>
                        <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:2px">
                          <span class="tag" style="font-size:9px">${esc(this._formatRfOriginPt(s.origin))}</span>
                          ${isFreeJs ? `<span class="tag" style="font-size:9px;background:#082f49;color:#7dd3fc;border-color:#0284c7">🔓 Script Livre</span>` : ''}
                        </div>
                      </div>
                    </div>
                  </div>
                  <p style="font-size:11px;color:#94a3b8;margin:7px 0">${esc(s.description || '')}</p>
                  ${s.independentTickMode ? `<div style="font-size:10px;color:#c084fc;font-weight:800;margin-bottom:4px">⚡ Movimento a Movimento Independente (Sem espera · Martingale antecipado · Pausa ignorada na sequência)</div>` : ''}
                  ${s.waitTicks > 0 ? `<div style="font-size:10px;color:#a7f3d0;font-weight:700;margin-bottom:4px">⏱ Espera opcional: ${s.waitTicks} movimento(s)</div>` : ''}
                  ${s.continueOnLoss?.enabled ? `<div style="font-size:10px;color:#38bdf8;font-weight:700;margin-bottom:6px">🔁 Continua pós-perda até ${s.continueOnLoss.maxTicks} movimento(s) (ignora pausa)</div>` : ''}
                  <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
                    <button type="button" class="btn small primary" onclick="RiseFallEngine.selectStrategy('${esc(s.id)}')">${s.id === this.activeStrategyId ? '✓ Ativa' : '✓ Ativar'}</button>
                    ${imgBtn}
                    ${isFreeJs ? `<button type="button" class="btn small" style="border-color:#38bdf8;color:#7dd3fc" onclick="RiseFallEngine.openScriptEditor('${esc(s.id)}')">📜 Script</button>` : ''}
                    ${s.origin !== 'system' ? `<button type="button" class="btn small danger" onclick="RiseFallEngine.deleteStrategy('${esc(s.id)}')">🗑</button>` : ''}
                  </div>
                </div>
              `;
              }).join('')}
            </div>
          </div>
        </div>

        <!-- 5. MARTINGALE PERSONALIZADO SUBIDA E DESCIDA (G1–G15) -->
        <div id="rfStudioPaneMartingale" style="display:none">
          ${this._buildRfCustomMartingalePaneHtml()}
        </div>
      `;

      this._bindRfCmgDynamicEvents();
      this.renderRfCmgConsultationPreview();
      this.switchStudioTab(this.activeStudioTab || 'ai');
      if (window.KaizenMultiAi && typeof window.KaizenMultiAi.mountVoiceButtonForPrompt === 'function') {
        window.KaizenMultiAi.mountVoiceButtonForPrompt('rfAiPrompt', 'rise_fall');
      }
    }

    switchStudioTab(tab) {
      this.activeStudioTab = tab;
      ['ai', 'simple', 'pro', 'library', 'martingale'].forEach(t => {
        const pane = document.getElementById(`rfStudioPane${t.charAt(0).toUpperCase() + t.slice(1)}`);
        const btn = document.getElementById(`rfSubTab${t.charAt(0).toUpperCase() + t.slice(1)}`);
        if (pane) pane.style.display = t === tab ? 'block' : 'none';
        if (btn) btn.className = t === tab ? 'btn small primary' : 'btn small';
      });
      if (tab === 'martingale' && !this.rfCmg.hydratedOnce) {
        this.hydrateCustomMartingales().then(() => this.refreshRfCmgPane()).catch(() => {});
      }
    }

    // =========================================================================
    // ESTÚDIO MARTINGALE PERSONALIZADO RISE & FALL (5 SECÇÕES COMPLETAS G1–G15)
    // =========================================================================
    _loadLocalCustomMartingaleStore() {
      try {
        const raw = localStorage.getItem(RF_CUSTOM_MG_LS);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.items)) this.rfCmg.items = parsed.items;
        if (Array.isArray(parsed.authorizations)) this.rfCmg.authorizations = parsed.authorizations;
        if (Array.isArray(parsed.consultations)) this.rfCmg.consultations = parsed.consultations;
      } catch (_) {}
    }

    _saveLocalCustomMartingaleStore() {
      try {
        localStorage.setItem(RF_CUSTOM_MG_LS, JSON.stringify({
          items: this.rfCmg.items || [],
          authorizations: (this.rfCmg.authorizations || []).slice(0, 120),
          consultations: (this.rfCmg.consultations || []).slice(0, 200)
        }));
      } catch (_) {}
    }

    async _apiJson(url, options = {}) {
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
        throw err;
      }
      return data;
    }

    async hydrateCustomMartingales() {
      this.rfCmg.hydratedOnce = true;
      if (window.AuthSystem?.authenticated) {
        try {
          const res = await this._apiJson('/api/custom-martingales', { method: 'GET' });
          this.rfCmg.items = Array.isArray(res.items) ? res.items : [];
          this.rfCmg.authorizations = Array.isArray(res.authorizations) ? res.authorizations : [];
          this.rfCmg.consultations = Array.isArray(res.consultations) ? res.consultations : [];
          this._saveLocalCustomMartingaleStore();
          if (window.CustomMartingaleStudio) {
            window.CustomMartingaleStudio.items = this.rfCmg.items;
            window.CustomMartingaleStudio.authorizations = this.rfCmg.authorizations;
            window.CustomMartingaleStudio.consultations = this.rfCmg.consultations;
          }
        } catch (_) {}
      } else {
        this._loadLocalCustomMartingaleStore();
      }
      const unified = this.getUnifiedCustomMartingales();
      if (!this.rfCmg.selectedMgIdForConsult && unified.length) {
        this.rfCmg.selectedMgIdForConsult = unified[0].id;
      }
      if (!this.rfCmg.selectedStratIdForConsult && this.strategies.length) {
        this.rfCmg.selectedStratIdForConsult = this.activeStrategyId || this.strategies[0].id;
      }
      this.populateRiskCustomMgSelect();
      this.syncRiskSummaryUI();
    }

    getUnifiedCustomMartingales() {
      const map = new Map();
      const addList = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(item => {
          if (!item || !item.id) return;
          const prev = map.get(item.id);
          if (!prev || Number(item.version || 1) >= Number(prev.version || 1)) {
            map.set(item.id, item);
          }
        });
      };
      addList(this.rfCmg.items);
      if (Array.isArray(window.CustomMartingaleStudio?.items)) {
        addList(window.CustomMartingaleStudio.items);
      }
      return Array.from(map.values()).sort((a, b) => {
        const aRf = ['CALL_PUT', 'CALL', 'PUT', 'ALL'].includes(String(a.contractFamily || '').toUpperCase()) ? 1 : 0;
        const bRf = ['CALL_PUT', 'CALL', 'PUT', 'ALL'].includes(String(b.contractFamily || '').toUpperCase()) ? 1 : 0;
        if (aRf !== bRf) return bRf - aRf;
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
    }

    getCustomMartingaleById(id) {
      if (!id) return null;
      return this.getUnifiedCustomMartingales().find(m => m.id === id) || null;
    }

    getAdaptedCustomSteps(mg, baseStake) {
      const V = window.DerivProposalValidator;
      const base = Math.max(0.35, Number(baseStake || this.risk.stake || 0.35));
      if (V && typeof V.computeProportionalAdaptation === 'function') {
        return V.computeProportionalAdaptation(mg, base);
      }
      const ref = Math.max(0.35, Number(mg?.referenceStake || 0.35));
      const factor = mg?.calcMethod === 'exact_steps' ? 1 : (base / ref);
      const rawSteps = Array.isArray(mg?.steps) ? mg.steps.slice(0, Number(mg?.levelsCount || mg.steps.length)) : [];
      const adaptedSteps = rawSteps.map(v => Math.max(0.35, Math.round(Number(v) * factor * 100) / 100));
      return {
        ok: adaptedSteps.length > 0,
        factor,
        referenceStake: ref,
        strategyBaseStake: base,
        levels: adaptedSteps.map((s, i) => ({
          levelIndex: i + 1,
          label: `G${i + 1}`,
          originalStake: Number(rawSteps[i]),
          rawAdaptedStake: Number(rawSteps[i]) * factor,
          adaptedStake: s,
          valid: s >= 0.35,
          precisionAdjusted: false,
          error: null
        })),
        adaptedSteps
      };
    }

    refreshRfCmgPane() {
      const pane = document.getElementById('rfStudioPaneMartingale');
      if (!pane) return;
      pane.innerHTML = this._buildRfCustomMartingalePaneHtml();
      this._bindRfCmgDynamicEvents();
      this.renderRfCmgConsultationPreview();
      this.populateRiskCustomMgSelect();
    }

    _getRfCmgEditingSeed() {
      if (this.rfCmg.editingId) {
        const found = this.getCustomMartingaleById(this.rfCmg.editingId);
        if (found) return found;
      }
      return {
        id: null,
        name: '',
        contractFamily: 'CALL_PUT',
        referenceStake: 0.35,
        levelsCount: 5,
        steps: [0.70, 1.45, 3.00, 6.20, 12.80],
        calcMethod: 'proportional',
        onMaxLevel: 'cap',
        description: '',
        version: 1
      };
    }

    _buildRfCmgStepsGridHtml(levelsCount, stepsArr = []) {
      let html = '';
      for (let i = 1; i <= levelsCount; i++) {
        const defaultVal = i === 1 ? 0.70 : Math.round((Number(stepsArr[i - 2] || 0.70) * 2.05) * 100) / 100;
        const val = Number(stepsArr[i - 1] ?? defaultVal);
        html += `
          <div style="background:#08161a;border:1px solid #17493d;border-radius:8px;padding:8px">
            <div style="font-size:10.5px;font-weight:900;color:#00f5a0;margin-bottom:4px">G${i} ($ USD)</div>
            <input id="rfCmgStepG${i}" type="number" min="0.35" step="0.01" value="${(Number.isFinite(val) && val > 0 ? val : 0.35).toFixed(2)}" style="width:100%;padding:5px;font-size:12px">
          </div>
        `;
      }
      return html;
    }

    _buildRfCustomMartingalePaneHtml() {
      const seed = this._getRfCmgEditingSeed();
      const levelsCount = Math.min(15, Math.max(1, Number(seed.levelsCount || 5)));
      const isEditing = Boolean(this.rfCmg.editingId && seed.id);
      const allMgs = this.getUnifiedCustomMartingales();
      if (!this.rfCmg.selectedMgIdForConsult && allMgs.length) {
        this.rfCmg.selectedMgIdForConsult = allMgs[0].id;
      }
      if (!this.rfCmg.selectedStratIdForConsult && this.strategies.length) {
        this.rfCmg.selectedStratIdForConsult = this.activeStrategyId || this.strategies[0].id;
      }
      const selMg = this.getCustomMartingaleById(this.rfCmg.selectedMgIdForConsult) || null;
      const selStrat = this.strategies.find(s => s.id === this.rfCmg.selectedStratIdForConsult) || this.getActiveStrategy();
      const consultDuration = Math.max(1, Math.min(10, Number(this.rfCmg.consultDuration || selStrat?.contractDuration || this.risk.duration || 1)));

      return `
        <div class="notice ok" style="margin-bottom:14px;border-left-color:#38bdf8;background:#07151a">
          <b>💎 Martingale Subida e Descida — Estúdio Personalizado (G1–G15)</b><br>
          Crie modelos de recuperação de <b>G1 a G15</b> para contratos <b>Subida / Descida</b>, adapte proporcionalmente ao seu valor inicial, consulte propostas reais (retorno e lucro futuro) na <b>API Deriv</b> e utilize diretamente na lista de Martingales do Subida e Descida.
        </div>

        <!-- SECÇÃO 1: CRIAR MARTINGALE -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b3b42;background:#091216">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <div>
              <h3 style="margin:0;color:#00f5a0;font-size:15px">${isEditing ? `✏️ 1. Editar Martingale "${esc(seed.name)}" (Atual: v${seed.version || 1} → Nova: v${Number(seed.version || 1) + 1})` : '➕ 1. Criar Martingale Subida e Descida (G1–G15)'}</h3>
              <small style="color:#8ba7a0">${isEditing ? 'Editar gera uma nova versão e invalida autorizações antigas.' : 'Todos os martingales criados aqui ficam imediatamente disponíveis na lista de Martingale de Subida e Descida.'}</small>
            </div>
            ${isEditing ? `<button type="button" class="btn small" onclick="RiseFallEngine.cancelRfCmgEdit()">✕ Cancelar Edição</button>` : ''}
          </div>

          <div class="row">
            <div class="field" style="flex:1.4">
              <label>Nome do Martingale</label>
              <input id="rfCmgName" value="${esc(seed.name)}" placeholder="Ex.: Subida e Descida Recuperação G1–G5">
            </div>
            <div class="field">
              <label>Tipo / Família de Contrato Compatível</label>
              <select id="rfCmgContractFamily">
                <option value="CALL_PUT" ${seed.contractFamily === 'CALL_PUT' ? 'selected' : ''}>Subida / Descida</option>
                <option value="CALL" ${seed.contractFamily === 'CALL' ? 'selected' : ''}>Apenas Subida</option>
                <option value="PUT" ${seed.contractFamily === 'PUT' ? 'selected' : ''}>Apenas Descida</option>
                <option value="ALL" ${seed.contractFamily === 'ALL' ? 'selected' : ''}>Universal (Qualquer Contrato)</option>
                <option value="DIGITS" ${seed.contractFamily === 'DIGITS' ? 'selected' : ''}>Dígitos (Compatibilidade Cruzada)</option>
              </select>
            </div>
            <div class="field">
              <label>Valor de Referência ($ USD)</label>
              <input id="rfCmgRefStake" type="number" min="0.35" step="0.01" value="${Number(seed.referenceStake || 0.35).toFixed(2)}">
              <small>Base para adaptação proporcional automática.</small>
            </div>
          </div>

          <div class="row" style="margin-top:10px">
            <div class="field">
              <label>Quantidade de Níveis (G1 a G15)</label>
              <select id="rfCmgLevelsCount">
                ${Array.from({ length: 15 }, (_, i) => {
                  const n = i + 1;
                  return `<option value="${n}" ${n === levelsCount ? 'selected' : ''}>${n} ${n === 1 ? 'nível (G1)' : `níveis (G1–G${n})`}</option>`;
                }).join('')}
              </select>
            </div>
            <div class="field">
              <label>Método de Adaptação à Estratégia</label>
              <select id="rfCmgCalcMethod">
                <option value="proportional" ${seed.calcMethod === 'proportional' ? 'selected' : ''}>Proporcional (Degrau × ValorInicial / ValorRef.)</option>
                <option value="exact_steps" ${seed.calcMethod === 'exact_steps' ? 'selected' : ''}>Valores Exatos (Sem Multiplicador de Escala)</option>
              </select>
            </div>
            <div class="field">
              <label>Ao Atingir o Nível Máximo (G<span id="rfCmgMaxLevelLbl">${levelsCount}</span>)</label>
              <select id="rfCmgOnMaxLevel">
                <option value="cap" ${seed.onMaxLevel === 'cap' ? 'selected' : ''}>Manter último degrau definido</option>
                <option value="reset" ${seed.onMaxLevel === 'reset' ? 'selected' : ''}>Reiniciar para valor inicial</option>
                <option value="stop" ${seed.onMaxLevel === 'stop' ? 'selected' : ''}>Parar robô por segurança</option>
              </select>
            </div>
          </div>

          <div style="margin-top:12px">
            <label style="font-size:11.5px;font-weight:800;color:#8be3c9;display:block;margin-bottom:6px">
              Degraus de Recuperação Ativos (G1 até G<span id="rfCmgActiveCountLbl">${levelsCount}</span>)
            </label>
            <div id="rfCmgStepsGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(108px,1fr));gap:8px">
              ${this._buildRfCmgStepsGridHtml(levelsCount, seed.steps)}
            </div>
          </div>

          <div class="field" style="margin-top:10px">
            <label>Descrição Opcional</label>
            <input id="rfCmgDescription" value="${esc(seed.description || '')}" placeholder="Ex.: Sequência controlada para reversões em V100 / V100 1s">
          </div>

          <div id="rfCmgFormFeedback" class="notice" style="display:none;margin-top:10px"></div>

          <div class="actions" style="margin-top:12px">
            <button type="button" id="rfCmgSaveBtn" class="btn primary" onclick="RiseFallEngine.saveRfCmgFromForm()">
              ${isEditing ? `💾 Guardar Nova Versão (v${Number(seed.version || 1) + 1})` : '💾 GUARDAR MARTINGALE SUBIDA E DESCIDA'}
            </button>
            <button type="button" class="btn" onclick="RiseFallEngine.resetRfCmgForm()">↺ Limpar Formulário</button>
          </div>
        </div>

        <!-- SECÇÃO 2: MEUS MARTINGALES PERSONALIZADOS -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b3b42;background:#091216">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h3 style="margin:0;font-size:15px">📚 2. Meus Martingales Personalizados <span class="tag">${allMgs.length}</span></h3>
            <button type="button" class="btn small" onclick="RiseFallEngine.hydrateCustomMartingales().then(()=>RiseFallEngine.refreshRfCmgPane())">↻ Atualizar Lista</button>
          </div>
          <div id="rfCmgLibraryContainer">
            ${this._buildRfCmgLibraryHtml(allMgs)}
          </div>
        </div>

        <!-- SECÇÃO 3: CONSULTAR E ADAPTAR À ESTRATÉGIA -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b4d3e;background:linear-gradient(180deg,rgba(7,24,27,0.95),rgba(7,15,18,0.98))">
          <div style="margin-bottom:10px">
            <h3 style="margin:0;color:#38bdf8;font-size:15px">🌐 3. Consultar e Adaptar à Estratégia Subida e Descida (API Deriv Real)</h3>
            <small style="color:#8ba7a0">Consulte o retorno real e o lucro líquido futuro de cada degrau (G1–G15) na API Deriv em contratos de Subida ou Descida.</small>
          </div>

          <div class="row">
            <div class="field">
              <label>Selecionar Martingale Personalizado</label>
              <select id="rfCmgConsultMgSelect" onchange="RiseFallEngine.onRfCmgConsultSelectionChange()">
                ${allMgs.length
                  ? allMgs.map(m => `<option value="${esc(m.id)}" ${m.id === (selMg?.id || '') ? 'selected' : ''}>${esc(m.name)} (v${m.version || 1} · G1–G${m.levelsCount} · ${esc(this._formatRfContractFamilyPt(m.contractFamily))})</option>`).join('')
                  : '<option value="">Nenhum Martingale personalizado guardado ainda</option>'}
              </select>
            </div>
            <div class="field">
              <label>Estratégia Subida e Descida</label>
              <select id="rfCmgConsultStratSelect" onchange="RiseFallEngine.onRfCmgConsultSelectionChange()">
                ${this.strategies.map(s => `<option value="${esc(s.id)}" ${s.id === (selStrat?.id || '') ? 'selected' : ''}>${esc(s.name)} (${s.contractDuration || 1}m)</option>`).join('')}
              </select>
            </div>
            <div class="field" style="max-width:150px">
              <label>Tipo de Contrato</label>
              <select id="rfCmgConsultDirection" onchange="RiseFallEngine.renderRfCmgConsultationPreview()">
                <option value="CALL" ${this.rfCmg.consultDirection === 'CALL' ? 'selected' : ''}>Subida</option>
                <option value="PUT" ${this.rfCmg.consultDirection === 'PUT' ? 'selected' : ''}>Descida</option>
              </select>
            </div>
            <div class="field" style="max-width:170px">
              <label>Mercado Deriv</label>
              <select id="rfCmgConsultMarket" onchange="RiseFallEngine.renderRfCmgConsultationPreview()">
                ${RISE_FALL_MARKETS_DEF.map(m => `<option value="${m.id}" ${m.id === (this.rfCmg.consultMarket || '1HZ100V') ? 'selected' : ''}>${m.short} (${m.id})</option>`).join('')}
              </select>
            </div>
            <div class="field" style="max-width:140px">
              <label>Duração (Mov.)</label>
              <input id="rfCmgConsultDuration" type="number" min="1" max="10" step="1" value="${consultDuration}" oninput="RiseFallEngine.renderRfCmgConsultationPreview()">
            </div>
            <div class="field" style="max-width:150px">
              <label>Valor Inicial ($)</label>
              <input id="rfCmgConsultBaseStake" type="number" min="0.35" step="0.01" value="${Number(this.risk.stake || 0.35).toFixed(2)}" oninput="RiseFallEngine.renderRfCmgConsultationPreview()">
            </div>
          </div>

          <div id="rfCmgAdaptationSummaryBox" style="margin-top:10px"></div>

          <div class="actions" style="margin-top:10px">
            <button type="button" id="rfCmgRunConsultBtn" class="btn primary" onclick="RiseFallEngine.runRfCmgDerivConsultation()">🌐 Consultar Deriv Real (G1–GN)</button>
            <button type="button" id="rfCmgAuthorizeBtn" class="btn" style="background:#0c3b2e;border-color:#00f5a0;color:#00f5a0;font-weight:800;display:none" onclick="RiseFallEngine.authorizeRfCmgConsultation()">✅ UTILIZAR em Subida e Descida</button>
            <button type="button" id="rfCmgRejectBtn" class="btn danger" style="display:none" onclick="RiseFallEngine.rejectRfCmgConsultation()">❌ RECUSAR</button>
          </div>

          <div id="rfCmgConsultStatusBox" class="notice" style="display:none;margin-top:10px"></div>
          <div id="rfCmgConsultTableWrap" class="tablewrap" style="margin-top:10px"></div>

          <!-- Consulta Individual de Valor -->
          <div style="margin-top:14px;padding:12px;background:#061014;border:1px solid #163036;border-radius:10px">
            <div style="font-size:12px;font-weight:800;color:#7dd3fc;margin-bottom:8px">🔍 Consulta Individual de Entrada na Deriv (Subida / Descida · Retorno e Lucro Real)</div>
            <div class="row">
              <div class="field">
                <label>Mercado</label>
                <select id="rfCmgIndMarket">
                  ${RISE_FALL_MARKETS_DEF.map(m => `<option value="${m.id}" ${m.id === '1HZ100V' ? 'selected' : ''}>${m.short} (${m.id})</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label>Tipo de Contrato</label>
                <select id="rfCmgIndContract" onchange="RiseFallEngine.onRfCmgIndContractChange()">
                  <option value="CALL" selected>Subida (Sobe)</option>
                  <option value="PUT">Descida (Desce)</option>
                  <option value="DIGITOVER">Dígito Acima</option>
                  <option value="DIGITUNDER">Dígito Abaixo</option>
                  <option value="DIGITDIFF">Dígito Diferente</option>
                  <option value="DIGITMATCH">Dígito Igual</option>
                </select>
              </div>
              <div class="field" id="rfCmgIndBarrierWrap" style="display:none">
                <label>Barreira / Dígito</label>
                <input id="rfCmgIndBarrier" type="number" min="0" max="9" step="1" value="2">
              </div>
              <div class="field">
                <label>Duração (movimentos)</label>
                <input id="rfCmgIndDuration" type="number" min="1" max="10" step="1" value="1">
              </div>
              <div class="field">
                <label>Valor de Entrada ($ USD)</label>
                <input id="rfCmgIndStake" type="number" min="0.35" step="0.01" value="1.00">
              </div>
            </div>
            <div class="actions" style="margin-top:8px">
              <button type="button" id="rfCmgIndConsultBtn" class="btn small primary" onclick="RiseFallEngine.runRfCmgIndividualConsult()">🌐 Consultar Entrada na Deriv</button>
            </div>
            <div id="rfCmgIndResultBox" class="notice" style="display:none;margin-top:8px"></div>
          </div>
        </div>

        <!-- SECÇÃO 4: ASSOCIAÇÕES E AUTORIZAÇÕES -->
        <div class="card" style="margin-bottom:14px;border:1px solid #1b3b42;background:#091216">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h3 style="margin:0;font-size:15px">🔐 4. Associações e Autorizações <span class="tag">${this.rfCmg.authorizations.length}</span></h3>
          </div>
          <div id="rfCmgAuthorizationsContainer">
            ${this._buildRfCmgAuthorizationsHtml()}
          </div>
        </div>

        <!-- SECÇÃO 5: HISTÓRICO DE CONSULTAS -->
        <div class="card" style="border:1px solid #1b3b42;background:#091216">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <h3 style="margin:0;font-size:15px">📜 5. Histórico de Consultas Deriv <span class="tag">${this.rfCmg.consultations.length}</span></h3>
            <button type="button" class="btn small" onclick="RiseFallEngine.hydrateCustomMartingales().then(()=>RiseFallEngine.refreshRfCmgPane())">↻ Atualizar Histórico</button>
          </div>
          <div id="rfCmgConsultHistoryContainer" class="tablewrap" style="max-height:360px">
            ${this._buildRfCmgConsultHistoryHtml()}
          </div>
        </div>
      `;
    }

    _bindRfCmgDynamicEvents() {
      const sel = document.getElementById('rfCmgLevelsCount');
      if (sel) {
        sel.onchange = () => {
          const nextCount = Math.min(15, Math.max(1, parseInt(sel.value, 10) || 5));
          const currentSteps = [];
          for (let i = 1; i <= 15; i++) {
            const el = document.getElementById(`rfCmgStepG${i}`);
            if (el) {
              const v = parseFloat(el.value);
              if (Number.isFinite(v) && v > 0) currentSteps[i - 1] = v;
            }
          }
          const seed = this._getRfCmgEditingSeed();
          const merged = Array.from({ length: nextCount }, (_, idx) => {
            if (Number.isFinite(currentSteps[idx])) return currentSteps[idx];
            if (Array.isArray(seed.steps) && Number.isFinite(seed.steps[idx])) return seed.steps[idx];
            const prev = idx > 0 ? Number(currentSteps[idx - 1] || 0.70) : 0.35;
            return Math.round(prev * 2 * 100) / 100;
          });
          const grid = document.getElementById('rfCmgStepsGrid');
          const lbl = document.getElementById('rfCmgActiveCountLbl');
          const maxLbl = document.getElementById('rfCmgMaxLevelLbl');
          if (lbl) lbl.textContent = String(nextCount);
          if (maxLbl) maxLbl.textContent = String(nextCount);
          if (grid) grid.innerHTML = this._buildRfCmgStepsGridHtml(nextCount, merged);
        };
      }
      this.onRfCmgIndContractChange();
    }

    onRfCmgIndContractChange() {
      const ct = String(document.getElementById('rfCmgIndContract')?.value || 'CALL').toUpperCase();
      const barWrap = document.getElementById('rfCmgIndBarrierWrap');
      const noBar = ['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'].includes(ct);
      if (barWrap) barWrap.style.display = noBar ? 'none' : '';
    }

    _setRfCmgFormFeedback(msg, cls = 'warn') {
      const box = document.getElementById('rfCmgFormFeedback');
      if (!box) return;
      if (!msg) { box.style.display = 'none'; box.textContent = ''; return; }
      box.style.display = 'block';
      box.className = `notice ${cls}`;
      box.textContent = msg;
    }

    async saveRfCmgFromForm() {
      const name = String(document.getElementById('rfCmgName')?.value || '').trim();
      const contractFamily = String(document.getElementById('rfCmgContractFamily')?.value || 'CALL_PUT');
      const referenceStakeRaw = String(document.getElementById('rfCmgRefStake')?.value || '').trim();
      const referenceStake = Number(referenceStakeRaw);
      const levelsCount = parseInt(document.getElementById('rfCmgLevelsCount')?.value || '5', 10);
      const calcMethod = String(document.getElementById('rfCmgCalcMethod')?.value || 'proportional');
      const onMaxLevel = String(document.getElementById('rfCmgOnMaxLevel')?.value || 'cap');
      const description = String(document.getElementById('rfCmgDescription')?.value || '').trim();

      if (name.length < 2) {
        this._setRfCmgFormFeedback('Informe um nome válido (mínimo 2 caracteres).', 'warn');
        return;
      }
      if (!Number.isFinite(referenceStake) || referenceStake < 0.35) {
        this._setRfCmgFormFeedback('Stake de referência inválida (mínimo Deriv: $0.35).', 'warn');
        return;
      }
      if (Math.abs(referenceStake - Math.round(referenceStake * 100) / 100) > 1e-6) {
        this._setRfCmgFormFeedback('Stake de referência deve ter no máximo 2 casas decimais.', 'warn');
        return;
      }

      const steps = [];
      for (let i = 1; i <= levelsCount; i++) {
        const rawVal = String(document.getElementById(`rfCmgStepG${i}`)?.value || '').trim();
        const num = Number(rawVal);
        if (!Number.isFinite(num) || num < 0.35) {
          this._setRfCmgFormFeedback(`Degrau G${i} inválido ($${rawVal || '0'}). Mínimo Deriv: $0.35.`, 'warn');
          return;
        }
        if (Math.abs(num - Math.round(num * 100) / 100) > 1e-6) {
          this._setRfCmgFormFeedback(`Degrau G${i} ($${rawVal}) excede 2 casas decimais.`, 'warn');
          return;
        }
        steps.push(Math.round(num * 100) / 100);
      }

      const btn = document.getElementById('rfCmgSaveBtn');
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

        if (window.AuthSystem?.authenticated) {
          if (this.rfCmg.editingId) {
            const res = await this._apiJson(`/api/custom-martingales/${encodeURIComponent(this.rfCmg.editingId)}`, {
              method: 'PUT',
              body: JSON.stringify(payload)
            });
            savedItem = res.item;
            invalidatedCount = Number(res.invalidatedAuthorizations || 0);
          } else {
            const res = await this._apiJson('/api/custom-martingales', {
              method: 'POST',
              body: JSON.stringify(payload)
            });
            savedItem = res.item;
          }
          await this.hydrateCustomMartingales();
          if (window.CustomMartingaleStudio) {
            window.CustomMartingaleStudio.hydrateFromServer().catch(() => {});
          }
        } else {
          const nowIso = new Date().toISOString();
          if (this.rfCmg.editingId) {
            const idx = this.rfCmg.items.findIndex(x => x.id === this.rfCmg.editingId);
            if (idx >= 0) {
              const prev = this.rfCmg.items[idx];
              savedItem = { ...prev, ...payload, version: Number(prev.version || 1) + 1, updatedAt: nowIso };
              this.rfCmg.items[idx] = savedItem;
              this.rfCmg.authorizations.forEach(a => {
                if (a.martingaleId === savedItem.id && a.status === 'authorized') {
                  a.status = 'invalidated';
                  a.invalidationReason = `Editado para v${savedItem.version}`;
                  invalidatedCount++;
                }
              });
            }
          }
          if (!savedItem) {
            savedItem = {
              id: `cmg-rf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              ...payload,
              version: 1,
              createdAt: nowIso,
              updatedAt: nowIso
            };
            this.rfCmg.items.unshift(savedItem);
          }
          this._saveLocalCustomMartingaleStore();
        }

        this.rfCmg.editingId = null;
        if (savedItem?.id) this.rfCmg.selectedMgIdForConsult = savedItem.id;
        this.refreshRfCmgPane();
        const msg = invalidatedCount > 0
          ? `✅ Nova versão v${savedItem.version} guardada! ${invalidatedCount} autorização(ões) anterior(es) invalidada(s).`
          : `✅ Martingale "${savedItem.name}" (v${savedItem.version || 1}) guardado e adicionado à lista Rise/Fall!`;
        this._setRfCmgFormFeedback(msg, 'ok');
        toast(msg);
      } catch (err) {
        this._setRfCmgFormFeedback(`❌ ${err.message || 'Erro ao guardar Martingale.'}`, 'warn');
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    resetRfCmgForm() {
      this.rfCmg.editingId = null;
      this.refreshRfCmgPane();
    }

    cancelRfCmgEdit() {
      this.rfCmg.editingId = null;
      this.refreshRfCmgPane();
    }

    startRfCmgEdit(id) {
      const target = this.getCustomMartingaleById(id);
      if (!target) return;
      this.rfCmg.editingId = target.id;
      this.refreshRfCmgPane();
      const pane = document.getElementById('rfStudioPaneMartingale');
      if (pane) pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async duplicateRfCmgItem(id) {
      const src = this.getCustomMartingaleById(id);
      if (!src) return;
      try {
        if (window.AuthSystem?.authenticated) {
          const res = await this._apiJson(`/api/custom-martingales/${encodeURIComponent(id)}/duplicate`, {
            method: 'POST',
            body: JSON.stringify({})
          });
          if (res.item?.id) this.rfCmg.selectedMgIdForConsult = res.item.id;
          await this.hydrateCustomMartingales();
          if (window.CustomMartingaleStudio) window.CustomMartingaleStudio.hydrateFromServer().catch(() => {});
          toast(`📑 Martingale duplicado: ${res.item.name}`);
        } else {
          const nowIso = new Date().toISOString();
          const copy = {
            ...src,
            id: `cmg-rf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: `${src.name} (Cópia)`,
            version: 1,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          this.rfCmg.items.unshift(copy);
          this.rfCmg.selectedMgIdForConsult = copy.id;
          this._saveLocalCustomMartingaleStore();
          toast(`📑 Martingale duplicado: ${copy.name}`);
        }
        this.refreshRfCmgPane();
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    }

    requestRfCmgDelete(id) {
      this.rfCmg.deleteConfirmId = id;
      const box = document.getElementById('rfCmgLibraryContainer');
      if (box) box.innerHTML = this._buildRfCmgLibraryHtml(this.getUnifiedCustomMartingales());
    }

    cancelRfCmgDelete() {
      this.rfCmg.deleteConfirmId = null;
      const box = document.getElementById('rfCmgLibraryContainer');
      if (box) box.innerHTML = this._buildRfCmgLibraryHtml(this.getUnifiedCustomMartingales());
    }

    async confirmRfCmgDelete(id) {
      try {
        if (window.AuthSystem?.authenticated) {
          await this._apiJson(`/api/custom-martingales/${encodeURIComponent(id)}`, { method: 'DELETE' });
          await this.hydrateCustomMartingales();
          if (window.CustomMartingaleStudio) window.CustomMartingaleStudio.hydrateFromServer().catch(() => {});
        } else {
          this.rfCmg.items = this.rfCmg.items.filter(x => x.id !== id);
          this._saveLocalCustomMartingaleStore();
        }
        this.rfCmg.deleteConfirmId = null;
        if (this.rfCmg.editingId === id) this.rfCmg.editingId = null;
        if (this.rfCmg.selectedMgIdForConsult === id) this.rfCmg.selectedMgIdForConsult = '';
        if (this.risk.customMartingaleId === id) {
          this.risk.martingaleType = 'classic';
          this.risk.customMartingaleId = '';
          this.risk.customMartingaleName = '';
          this.savePrefs();
        }
        this.refreshRfCmgPane();
        toast('🗑 Martingale Personalizado eliminado.');
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    }

    activateRfCmgInRisk(id) {
      const mg = this.getCustomMartingaleById(id);
      if (!mg) return;
      this.risk.martingaleType = 'custom_studio';
      this.risk.customMartingaleId = mg.id;
      this.risk.customMartingaleName = mg.name;
      this.currentStake = Math.max(0.35, Number(this.risk.stake || 0.35));
      this._prebuildNextOrders();
      this.savePrefs();
      this.populateRiskCustomMgSelect();
      this.syncRiskSummaryUI();
      const fam = String(mg.contractFamily || 'CALL_PUT').toUpperCase();
      const crossNote = ['CALL_PUT', 'CALL', 'PUT', 'ALL'].includes(fam)
        ? ''
        : ` (Criado para ${fam} — adaptado proporcionalmente para Rise & Fall)`;
      toast(`✅ "${mg.name}" ativado no Martingale Rise & Fall!${crossNote}`);
    }

    selectRfCmgForConsult(id) {
      this.rfCmg.selectedMgIdForConsult = id;
      this.rfCmg.lastConsultationReport = null;
      const sel = document.getElementById('rfCmgConsultMgSelect');
      if (sel) sel.value = id;
      this.renderRfCmgConsultationPreview();
      const box = document.getElementById('rfCmgAdaptationSummaryBox');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    _buildRfCmgLibraryHtml(allMgs = []) {
      if (!allMgs.length) {
        return '<div class="notice">Nenhum Martingale Personalizado criado ainda. Utilize a Secção 1 acima para criar o primeiro.</div>';
      }
      return `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px">
          ${allMgs.map(m => {
            const stepsPreview = (m.steps || []).slice(0, m.levelsCount).map((s, idx) => `G${idx + 1}:$${Number(s).toFixed(2)}`).join(' · ');
            const isDeleting = this.rfCmg.deleteConfirmId === m.id;
            const isActiveInRf = this.risk.martingaleType === 'custom_studio' && this.risk.customMartingaleId === m.id;
            return `
              <div style="background:#081418;border:1px solid ${isActiveInRf ? '#00f5a0' : (this.rfCmg.selectedMgIdForConsult === m.id ? '#38bdf8' : '#163036')};border-radius:10px;padding:12px">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                  <div>
                    <b style="color:#f1f5f9;font-size:13.5px">${esc(m.name)}</b>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px">
                      <span class="tag" style="background:#0e2e26;color:#00f5a0;font-size:10px">v${m.version || 1}</span>
                      <span class="tag" style="font-size:10px">G1–G${m.levelsCount}</span>
                      <span class="tag" style="font-size:10px">Ref.: $${Number(m.referenceStake || 0.35).toFixed(2)}</span>
                      <span class="tag" style="font-size:10px">${esc(this._formatRfContractFamilyPt(m.contractFamily))}</span>
                      ${isActiveInRf ? '<span class="tag ok" style="font-size:10px">⚡ ATIVO EM SUBIDA E DESCIDA</span>' : ''}
                    </div>
                  </div>
                </div>
                ${m.description ? `<div style="font-size:11px;color:#94a3b8;margin-top:6px">${esc(m.description)}</div>` : ''}
                <div style="font-size:11px;font-family:monospace;color:#8be3c9;margin-top:8px;padding:6px;background:#050d10;border-radius:6px;word-break:break-word">
                  ${esc(stepsPreview)}
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                  <button type="button" class="btn small primary" onclick="RiseFallEngine.activateRfCmgInRisk('${esc(m.id)}')">${isActiveInRf ? '✓ Ativo' : '✅ Usar'}</button>
                  <button type="button" class="btn small" onclick="RiseFallEngine.selectRfCmgForConsult('${esc(m.id)}')">📊 Consultar</button>
                  <button type="button" class="btn small" onclick="RiseFallEngine.startRfCmgEdit('${esc(m.id)}')">✏ Editar</button>
                  <button type="button" class="btn small" onclick="RiseFallEngine.duplicateRfCmgItem('${esc(m.id)}')">📑 Duplicar</button>
                  ${isDeleting
                    ? `<button type="button" class="btn small danger" onclick="RiseFallEngine.confirmRfCmgDelete('${esc(m.id)}')">✓ Confirmar</button>
                       <button type="button" class="btn small" onclick="RiseFallEngine.cancelRfCmgDelete()">Cancelar</button>`
                    : `<button type="button" class="btn small danger" onclick="RiseFallEngine.requestRfCmgDelete('${esc(m.id)}')">🗑</button>`}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    onRfCmgConsultSelectionChange() {
      const mgSel = document.getElementById('rfCmgConsultMgSelect');
      const stSel = document.getElementById('rfCmgConsultStratSelect');
      if (mgSel) this.rfCmg.selectedMgIdForConsult = mgSel.value;
      if (stSel) {
        this.rfCmg.selectedStratIdForConsult = stSel.value;
        const strat = this.strategies.find(s => s.id === this.rfCmg.selectedStratIdForConsult);
        const durEl = document.getElementById('rfCmgConsultDuration');
        if (durEl && strat?.contractDuration) {
          durEl.value = String(Math.max(1, Math.min(10, Number(strat.contractDuration))));
        }
      }
      this.rfCmg.lastConsultationReport = null;
      const authBtn = document.getElementById('rfCmgAuthorizeBtn');
      const rejBtn = document.getElementById('rfCmgRejectBtn');
      if (authBtn) authBtn.style.display = 'none';
      if (rejBtn) rejBtn.style.display = 'none';
      this.renderRfCmgConsultationPreview();
    }

    _getRfCmgConsultSpec() {
      const market = String(document.getElementById('rfCmgConsultMarket')?.value || this.rfCmg.consultMarket || '1HZ100V');
      const contractType = String(document.getElementById('rfCmgConsultDirection')?.value || this.rfCmg.consultDirection || 'CALL').toUpperCase();
      const duration = Math.max(1, Math.min(10, parseInt(document.getElementById('rfCmgConsultDuration')?.value || this.rfCmg.consultDuration || '1', 10) || 1));
      const currency = window.state?.auth?.activeAccount?.currency || 'USD';
      this.rfCmg.consultMarket = market;
      this.rfCmg.consultDirection = contractType;
      this.rfCmg.consultDuration = duration;
      return { market, contract_type: contractType, duration, duration_unit: 't', barrier: null, currency };
    }

    renderRfCmgConsultationPreview() {
      const summaryBox = document.getElementById('rfCmgAdaptationSummaryBox');
      const tableWrap = document.getElementById('rfCmgConsultTableWrap');
      if (!summaryBox || !tableWrap) return;

      const mg = this.getCustomMartingaleById(this.rfCmg.selectedMgIdForConsult);
      const strat = this.strategies.find(s => s.id === this.rfCmg.selectedStratIdForConsult) || this.getActiveStrategy();
      if (!mg || !strat) {
        summaryBox.innerHTML = '<div class="notice">Selecione um Martingale Personalizado e uma Estratégia Subida e Descida para calcular a adaptação e consultar a API Deriv.</div>';
        tableWrap.innerHTML = '';
        return;
      }

      const spec = this._getRfCmgConsultSpec();
      const stratBaseStake = Math.max(0.35, Number(document.getElementById('rfCmgConsultBaseStake')?.value || this.risk.stake || 0.35));
      const adaptation = this.getAdaptedCustomSteps(mg, stratBaseStake);
      const sig = `${spec.market}|${spec.contract_type}|${spec.duration}t|${spec.currency}|base:${stratBaseStake.toFixed(2)}`;
      const existingAuth = this.rfCmg.authorizations.find(
        a => a.status === 'authorized' && a.martingaleId === mg.id && Number(a.martingaleVersion) === Number(mg.version || 1) && a.strategyId === strat.id && a.contractSignature === sig
      );
      const fam = String(mg.contractFamily || 'CALL_PUT').toUpperCase();
      const contractPt = this._formatRfContractTypePt(spec.contract_type);
      const crossNote = !['CALL_PUT', 'CALL', 'PUT', 'ALL', 'ANY'].includes(fam)
        ? `<div class="notice warn" style="margin-top:8px">ℹ️ Este Martingale foi criado originalmente para <b>${esc(this._formatRfContractFamilyPt(fam))}</b>, mas pode ser consultado e utilizado livremente neste contrato <b>${esc(contractPt)}</b>.</div>`
        : '';

      summaryBox.innerHTML = `
        <div style="background:#051014;border:1px solid ${adaptation.ok ? '#194a3e' : '#7f1d1d'};border-radius:10px;padding:12px">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;font-size:12px">
            <div><span class="label">Valor de Ref. (Martingale)</span><br><b style="color:#e2e8f0">$${Number(mg.referenceStake || 0.35).toFixed(2)}</b></div>
            <div><span class="label">Valor Inicial (Estratégia)</span><br><b style="color:#00f5a0">$${Number(stratBaseStake).toFixed(2)}</b></div>
            <div><span class="label">Fator de Adaptação</span><br><b style="color:#38bdf8">${Number(adaptation.factor || 1).toFixed(4)}x</b> <small style="color:#8ba7a0">(${mg.calcMethod === 'exact_steps' ? 'Fixo exato' : 'Proporcional'})</small></div>
            <div><span class="label">Contrato Real</span><br><b style="color:#ffd166">${esc(contractPt)} · ${esc(spec.market)} · ${spec.duration}m</b></div>
            <div><span class="label">Estado da Autorização</span><br>${existingAuth ? `<b style="color:#00f5a0">🟢 AUTORIZADA (v${existingAuth.martingaleVersion})</b>` : '<b style="color:#ffd166">⏳ Pendente Consulta / Utilização</b>'}</div>
          </div>
          ${crossNote}
          ${!adaptation.ok ? `<div class="notice warn" style="margin-top:8px">⚠️ <b>Adaptação bloqueada:</b> ${esc(adaptation.error)}</div>` : ''}
        </div>
      `;

      if (this.rfCmg.lastConsultationReport &&
          this.rfCmg.lastConsultationReport.martingaleId === mg.id &&
          this.rfCmg.lastConsultationReport.strategyId === strat.id &&
          this.rfCmg.lastConsultationReport.contractSignature === sig) {
        tableWrap.innerHTML = this._buildRfCmgConsultResultTableHtml(this.rfCmg.lastConsultationReport);
      } else {
        let runningLossBefore = Number(stratBaseStake || 0);
        tableWrap.innerHTML = `
          <table>
            <thead>
              <tr>
                <th>Nível</th>
                <th>Valor original</th>
                <th>Valor adaptado</th>
                <th>Contrato</th>
                <th>Retorno</th>
                <th>Lucro líquido</th>
                <th>Perda acumulada (antes)</th>
                <th>Exposição total</th>
                <th>Resultado possível</th>
              </tr>
            </thead>
            <tbody>
              ${(adaptation.levels || []).map(lvl => {
                const exposure = runningLossBefore + (lvl.valid ? lvl.adaptedStake : Number(lvl.rawAdaptedStake || 0));
                const row = `
                  <tr>
                    <td><b>${esc(lvl.label)}</b></td>
                    <td style="font-family:monospace">$${Number(lvl.originalStake).toFixed(2)}</td>
                    <td style="font-family:monospace">${lvl.valid ? `<b>$${Number(lvl.adaptedStake).toFixed(2)}</b>` : `<span style="color:#ff6b86">${esc(lvl.error || 'Inválido')}</span>`}</td>
                    <td>${esc(contractPt)} (${esc(spec.market)} · ${spec.duration}m)</td>
                    <td style="color:#64748b">Aguarda consulta Deriv</td>
                    <td style="color:#64748b">—</td>
                    <td style="font-family:monospace;color:#ff9aaa">$${runningLossBefore.toFixed(2)}</td>
                    <td style="font-family:monospace;color:#ffd166">$${exposure.toFixed(2)}</td>
                    <td style="color:#64748b">—</td>
                  </tr>
                `;
                runningLossBefore = exposure;
                return row;
              }).join('')}
            </tbody>
          </table>
        `;
      }
    }

    async runRfCmgDerivConsultation() {
      if (this.rfCmg.isConsulting) return;
      const mg = this.getCustomMartingaleById(this.rfCmg.selectedMgIdForConsult);
      const strat = this.strategies.find(s => s.id === this.rfCmg.selectedStratIdForConsult) || this.getActiveStrategy();
      const statusBox = document.getElementById('rfCmgConsultStatusBox');
      const tableWrap = document.getElementById('rfCmgConsultTableWrap');
      const authBtn = document.getElementById('rfCmgAuthorizeBtn');
      const rejBtn = document.getElementById('rfCmgRejectBtn');

      if (!mg || !strat) {
        if (statusBox) { statusBox.style.display = 'block'; statusBox.className = 'notice warn'; statusBox.textContent = 'Selecione um Martingale Personalizado e uma Estratégia.'; }
        return;
      }

      const spec = this._getRfCmgConsultSpec();
      const stratBaseStake = Math.max(0.35, Number(document.getElementById('rfCmgConsultBaseStake')?.value || this.risk.stake || 0.35));
      const adaptation = this.getAdaptedCustomSteps(mg, stratBaseStake);
      if (!adaptation.ok) {
        if (statusBox) { statusBox.style.display = 'block'; statusBox.className = 'notice warn'; statusBox.textContent = `❌ ${adaptation.error}`; }
        return;
      }

      this.rfCmg.isConsulting = true;
      const runBtn = document.getElementById('rfCmgRunConsultBtn');
      if (runBtn) runBtn.disabled = true;
      if (authBtn) authBtn.style.display = 'none';
      if (rejBtn) rejBtn.style.display = 'none';
      if (statusBox) {
        statusBox.style.display = 'block';
        statusBox.className = 'notice';
        statusBox.textContent = `⏳ A consultar propostas reais Deriv API (G1–G${mg.levelsCount}) em ${spec.contract_type} (${spec.market} · ${spec.duration}t)...`;
      }

      const sessionId = `rfcmgs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const sig = `${spec.market}|${spec.contract_type}|${spec.duration}t|${spec.currency}|base:${stratBaseStake.toFixed(2)}`;
      const rows = [];
      let accLossBefore = Math.round(stratBaseStake * 100) / 100;
      let allOk = true;

      try {
        for (const lvl of adaptation.levels) {
          const exposure = Math.round((accLossBefore + lvl.adaptedStake) * 100) / 100;
          let propRes;
          try {
            propRes = await window.fetchOnlinePayout({
              market: spec.market,
              currency: spec.currency,
              contract: { type: spec.contract_type, duration: spec.duration, duration_unit: 't' }
            }, lvl.adaptedStake, null, true);
          } catch (err) {
            propRes = { success: false, status: 'unavailable', error: err.message };
          }
          if (propRes && propRes.success && propRes.id) {
            const netProfit = Math.round((Number(propRes.payout) - lvl.adaptedStake) * 100) / 100;
            const possibleResult = Math.round((netProfit - accLossBefore) * 100) / 100;
            rows.push({
              levelIndex: lvl.levelIndex,
              label: lvl.label,
              originalStake: lvl.originalStake,
              adaptedStake: lvl.adaptedStake,
              contractType: spec.contract_type,
              market: spec.market,
              duration: spec.duration,
              payout: Number(propRes.payout),
              pct: Number(propRes.pct),
              netProfit,
              accumulatedLoss: accLossBefore,
              exposure,
              possibleResult,
              proposalId: propRes.id,
              longcode: propRes.longcode || '',
              status: 'ok',
              errorMessage: null
            });
          } else {
            allOk = false;
            rows.push({
              levelIndex: lvl.levelIndex,
              label: lvl.label,
              originalStake: lvl.originalStake,
              adaptedStake: lvl.adaptedStake,
              contractType: spec.contract_type,
              market: spec.market,
              duration: spec.duration,
              payout: null,
              pct: null,
              netProfit: null,
              accumulatedLoss: accLossBefore,
              exposure,
              possibleResult: null,
              proposalId: null,
              longcode: '',
              status: 'unavailable',
              errorMessage: propRes?.error || 'CONSULTA INDISPONÍVEL'
            });
          }
          accLossBefore = exposure;
        }

        const report = {
          sessionId,
          martingaleId: mg.id,
          martingaleName: mg.name,
          martingaleVersion: mg.version || 1,
          strategyId: strat.id,
          strategyName: strat.name,
          strategyVersion: Number(strat.version || 1),
          contractSignature: sig,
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

        this.rfCmg.lastConsultationReport = report;
        if (tableWrap) tableWrap.innerHTML = this._buildRfCmgConsultResultTableHtml(report);

        const consultEntries = rows.map(r => ({
          martingaleId: mg.id,
          martingaleName: mg.name,
          martingaleVersion: mg.version || 1,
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
          rawSummary: { pct: r.pct, longcode: r.longcode },
          status: r.status,
          errorMessage: r.errorMessage,
          createdAt: new Date().toISOString()
        }));

        if (window.AuthSystem?.authenticated) {
          await this._apiJson('/api/custom-martingales/consultations', {
            method: 'POST',
            body: JSON.stringify({ sessionId, entries: consultEntries })
          }).catch(() => {});
          await this.hydrateCustomMartingales();
        } else {
          this.rfCmg.consultations = [...consultEntries, ...this.rfCmg.consultations].slice(0, 200);
          this._saveLocalCustomMartingaleStore();
        }
        const hBox = document.getElementById('rfCmgConsultHistoryContainer');
        if (hBox) hBox.innerHTML = this._buildRfCmgConsultHistoryHtml();

        if (allOk) {
          if (statusBox) {
            statusBox.style.display = 'block';
            statusBox.className = 'notice ok';
            statusBox.textContent = `🟢 Consulta real Deriv concluída para todos os ${rows.length} degraus! Exposição máxima acumulada: $${accLossBefore.toFixed(2)}. Clique em UTILIZAR para aplicar no Rise & Fall.`;
          }
          if (authBtn) authBtn.style.display = '';
          if (rejBtn) rejBtn.style.display = '';
        } else {
          if (statusBox) {
            statusBox.style.display = 'block';
            statusBox.className = 'notice warn';
            statusBox.textContent = '⚠️ Consulta indisponível ou com erro num ou mais degraus. Verifique a ligação Deriv WebSocket.';
          }
          if (authBtn) authBtn.style.display = 'none';
          if (rejBtn) rejBtn.style.display = '';
        }
      } finally {
        this.rfCmg.isConsulting = false;
        if (runBtn) runBtn.disabled = false;
      }
    }

    _buildRfCmgConsultResultTableHtml(report) {
      if (!report || !Array.isArray(report.rows)) return '';
      const lastRow = report.rows[report.rows.length - 1];
      const allPos = report.rows.every(r => r.status === 'ok' && r.possibleResult >= 0);
      const contractPt = this._formatRfContractTypePt(report.spec.contract_type);
      return `
        <div class="notice ${report.allOk ? 'ok' : 'warn'}" style="margin-bottom:8px;font-size:12px">
          <b>Resumo (${esc(contractPt)} · ${esc(report.spec.market)} · ${report.spec.duration}m):</b>
          ${report.rows.length} degraus (G1–G${report.rows.length}) ·
          Valor inicial: <b>$${report.strategyBaseStake.toFixed(2)}</b> ·
          Exposição Máxima: <b style="color:#ffd166">$${Number(lastRow?.exposure || report.totalMaxExposure).toFixed(2)}</b> ·
          Cobertura: <b style="color:${allPos ? '#00f5a0' : '#ffd166'}">${allPos ? 'Recupera 100% + lucro em todos os níveis' : 'Recuperação parcial em alguns níveis'}</b>
        </div>
        <table>
          <thead>
            <tr>
              <th>Nível</th>
              <th>Valor original</th>
              <th>Valor adaptado</th>
              <th>Contrato real</th>
              <th>Retorno (Total)</th>
              <th>Lucro líquido</th>
              <th>Perda acumulada (antes)</th>
              <th>Exposição</th>
              <th>Resultado possível</th>
              <th>Estado Deriv</th>
            </tr>
          </thead>
          <tbody>
            ${report.rows.map(r => {
              const resColor = r.possibleResult === null ? '#64748b' : (r.possibleResult >= 0 ? '#00f5a0' : '#ffd166');
              return `
                <tr>
                  <td><b style="color:#00f5a0">${esc(r.label)}</b></td>
                  <td style="font-family:monospace">$${Number(r.originalStake).toFixed(2)}</td>
                  <td style="font-family:monospace"><b>$${Number(r.adaptedStake).toFixed(2)}</b></td>
                  <td>${esc(this._formatRfContractTypePt(r.contractType))} (${esc(r.market)} · ${r.duration}m)</td>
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
    }

    async authorizeRfCmgConsultation() {
      const r = this.rfCmg.lastConsultationReport;
      if (!r || !r.allOk) {
        toast('⚠️ Realize primeiro uma consulta real 100% válida antes de utilizar.');
        return;
      }
      try {
        if (window.AuthSystem?.authenticated) {
          await this._apiJson('/api/custom-martingales/authorizations', {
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
          await this.hydrateCustomMartingales();
        } else {
          this.rfCmg.authorizations.unshift({
            id: `rf-mga-${Date.now()}`,
            martingaleId: r.martingaleId,
            martingaleVersion: r.martingaleVersion,
            strategyId: r.strategyId,
            strategyName: r.strategyName,
            contractSignature: r.contractSignature,
            strategyBaseStake: r.strategyBaseStake,
            scaleFactor: r.scaleFactor,
            adaptedSteps: r.adaptedSteps,
            status: 'authorized',
            updatedAt: new Date().toISOString()
          });
          this._saveLocalCustomMartingaleStore();
        }

        // Seleciona este Martingale Personalizado diretamente na gestão de Subida e Descida (sem iniciar bot!)
        this.risk.stake = r.strategyBaseStake;
        this.risk.duration = Math.max(1, Math.min(10, Number(r.spec.duration || 1)));
        this.risk.martingaleType = 'custom_studio';
        this.risk.customMartingaleId = r.martingaleId;
        this.risk.customMartingaleName = r.martingaleName;
        this.currentStake = this.risk.stake;
        this._prebuildNextOrders();
        this.savePrefs();
        this.syncRiskSummaryUI();
        this.refreshRfCmgPane();
        toast(`✅ "${r.martingaleName}" autorizado e aplicado no Martingale de Subida e Descida!`);
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    }

    async rejectRfCmgConsultation() {
      const r = this.rfCmg.lastConsultationReport;
      if (!r) return;
      if (this.risk.customMartingaleId === r.martingaleId && this.risk.martingaleType === 'custom_studio') {
        this.risk.martingaleType = 'classic';
        this.risk.customMartingaleId = '';
        this.risk.customMartingaleName = '';
        this.savePrefs();
        this.syncRiskSummaryUI();
      }
      this.rfCmg.lastConsultationReport = null;
      this.refreshRfCmgPane();
      toast('❌ Associação recusada.');
    }

    async revokeRfCmgAuthorization(authId) {
      try {
        if (window.AuthSystem?.authenticated) {
          await this._apiJson('/api/custom-martingales/authorizations/invalidate', {
            method: 'POST',
            body: JSON.stringify({ id: authId, reason: 'Revogada manualmente em Subida e Descida.' })
          });
          await this.hydrateCustomMartingales();
        } else {
          const target = this.rfCmg.authorizations.find(a => a.id === authId);
          if (target) {
            target.status = 'invalidated';
            target.invalidationReason = 'Revogada manualmente em Subida e Descida.';
          }
          this._saveLocalCustomMartingaleStore();
        }
        this.refreshRfCmgPane();
        toast('⛔ Autorização revogada.');
      } catch (err) {
        toast(`❌ ${err.message}`);
      }
    }

    reconsultRfCmgPair(martingaleId, strategyId) {
      this.rfCmg.selectedMgIdForConsult = martingaleId;
      this.rfCmg.selectedStratIdForConsult = strategyId;
      this.rfCmg.lastConsultationReport = null;
      this.refreshRfCmgPane();
      const box = document.getElementById('rfCmgAdaptationSummaryBox');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    async runRfCmgIndividualConsult() {
      if (this.rfCmg.isIndividualConsulting) return;
      const market = String(document.getElementById('rfCmgIndMarket')?.value || '1HZ100V');
      const contractType = String(document.getElementById('rfCmgIndContract')?.value || 'CALL').toUpperCase();
      const barrierRaw = document.getElementById('rfCmgIndBarrier')?.value;
      const duration = Math.max(1, Math.min(10, Math.round(Number(document.getElementById('rfCmgIndDuration')?.value || 1))));
      const stake = Number(document.getElementById('rfCmgIndStake')?.value || 1);
      const resBox = document.getElementById('rfCmgIndResultBox');
      if (!resBox) return;

      if (!Number.isFinite(stake) || stake < 0.35) {
        resBox.style.display = 'block';
        resBox.className = 'notice warn';
        resBox.textContent = '⚠️ Valor mínimo Deriv: $0.35.';
        return;
      }

      this.rfCmg.isIndividualConsulting = true;
      const btn = document.getElementById('rfCmgIndConsultBtn');
      if (btn) btn.disabled = true;
      resBox.style.display = 'block';
      resBox.className = 'notice';
      resBox.textContent = '⏳ A consultar proposta real isolada na API Deriv...';

      try {
        const currency = window.state?.auth?.activeAccount?.currency || 'USD';
        const res = await window.fetchOnlinePayout({
          market,
          currency,
          contract: {
            type: contractType,
            duration,
            duration_unit: 't',
            barrier: ['DIGITEVEN', 'DIGITODD', 'CALL', 'PUT'].includes(contractType) ? null : barrierRaw
          }
        }, Math.round(stake * 100) / 100, null, true);

        if (res && res.success) {
          resBox.className = 'notice ok';
          resBox.innerHTML = `
            <div><b>Contrato:</b> ${esc(this._formatRfContractTypePt(contractType))} · ${esc(market)} · ${duration}m</div>
            <div style="margin-top:4px">
              Entrada: <b>$${stake.toFixed(2)}</b> ·
              Retorno Total: <b style="color:#38bdf8">$${Number(res.payout).toFixed(2)} (${Number(res.pct).toFixed(2)}%)</b> ·
              Lucro Líquido: <b style="color:#00f5a0">+$${Number(res.netProfit).toFixed(2)}</b> ·
              Proposta: <code>${esc(res.id)}</code>
            </div>
            ${res.longcode ? `<div style="font-size:11px;color:#94a3b8;margin-top:4px">${esc(res.longcode)}</div>` : ''}
          `;
        } else {
          resBox.className = 'notice warn';
          resBox.textContent = `❌ ${res?.error || 'CONSULTA INDISPONÍVEL'}`;
        }
      } catch (err) {
        resBox.className = 'notice warn';
        resBox.textContent = `❌ ${err.message || 'CONSULTA INDISPONÍVEL'}`;
      } finally {
        this.rfCmg.isIndividualConsulting = false;
        if (btn) btn.disabled = false;
      }
    }

    _buildRfCmgAuthorizationsHtml() {
      if (!this.rfCmg.authorizations.length) {
        return '<div class="notice">Nenhuma associação registada. Realize uma consulta na Secção 3 e clique em <b>UTILIZAR</b>.</div>';
      }
      return `
        <div class="tablewrap" style="max-height:280px">
          <table>
            <thead>
              <tr>
                <th>Martingale</th>
                <th>Estratégia</th>
                <th>Assinatura</th>
                <th>Valores Adaptados</th>
                <th>Estado</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              ${this.rfCmg.authorizations.map(a => {
                const mg = this.getCustomMartingaleById(a.martingaleId);
                const mgName = mg ? mg.name : a.martingaleId;
                const badge = a.status === 'authorized'
                  ? '<span class="tag ok">🟢 AUTORIZADA</span>'
                  : '<span class="tag warn">⚠️ INVALIDADA</span>';
                return `
                  <tr>
                    <td><b>${esc(mgName)}</b> <small>v${a.martingaleVersion || 1}</small></td>
                    <td><b>${esc(a.strategyName || a.strategyId)}</b><br><small>Base: $${Number(a.strategyBaseStake || 0.35).toFixed(2)}</small></td>
                    <td style="font-family:monospace;font-size:10.5px">${esc(a.contractSignature || '—')}</td>
                    <td style="font-family:monospace;font-size:10.5px">${(a.adaptedSteps || []).map((v, i) => `G${i + 1}:$${Number(v).toFixed(2)}`).join(' · ') || '—'}</td>
                    <td>${badge}</td>
                    <td>
                      <div style="display:flex;gap:5px;flex-wrap:wrap">
                        <button type="button" class="btn small" onclick="RiseFallEngine.reconsultRfCmgPair('${esc(a.martingaleId)}','${esc(a.strategyId)}')">↻ Reconsultar</button>
                        ${a.status === 'authorized' ? `<button type="button" class="btn small danger" onclick="RiseFallEngine.revokeRfCmgAuthorization('${esc(a.id)}')">⛔ Revogar</button>` : ''}
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    _buildRfCmgConsultHistoryHtml() {
      if (!this.rfCmg.consultations.length) {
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
              <th>Orig. / Adapt.</th>
              <th>Retorno</th>
              <th>Lucro Líq.</th>
              <th>Res. Possível</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            ${this.rfCmg.consultations.slice(0, 120).map(c => `
              <tr>
                <td style="font-size:10.5px">${c.createdAt ? new Date(c.createdAt).toLocaleString('pt-PT') : '—'}</td>
                <td>${esc(c.martingaleName || c.martingaleId)} <small>v${c.martingaleVersion || 1}</small></td>
                <td>${esc(c.strategyName || c.strategyId || 'Individual')}</td>
                <td><b>${c.levelIndex === 0 ? 'Indiv.' : `G${c.levelIndex}`}</b></td>
                <td style="font-size:10.5px">${esc(this._formatRfContractTypePt(c.contract?.contract_type || '—'))} (${esc(c.contract?.market || '—')})</td>
                <td style="font-family:monospace;font-size:10.5px">$${Number(c.originalStake || 0).toFixed(2)} / <b>$${Number(c.adaptedStake || 0).toFixed(2)}</b></td>
                <td style="font-family:monospace">${c.payout !== null && c.payout !== undefined ? `$${Number(c.payout).toFixed(2)}` : '—'}</td>
                <td style="font-family:monospace;color:#00f5a0">${c.netProfit !== null && c.netProfit !== undefined ? `+$${Number(c.netProfit).toFixed(2)}` : '—'}</td>
                <td style="font-family:monospace">${c.possibleResult !== null && c.possibleResult !== undefined ? `${c.possibleResult >= 0 ? '+' : '-'}$${Math.abs(Number(c.possibleResult)).toFixed(2)}` : '—'}</td>
                <td>${c.status === 'ok' ? '<span class="tag ok">Válido</span>' : `<span class="tag err">${esc(c.status)}</span>`}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }

    parseAiStrategyFromPromptAndResponse(promptText, rawResponseText) {
      let parsed = null;
      if (rawResponseText) {
        const jsonMatch = String(rawResponseText).match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          try { parsed = JSON.parse(jsonMatch[0]); } catch (_) {}
        }
      }

      const lower = String(promptText || '').toLowerCase();
      const wantsIndependent = Boolean(
        parsed?.independentTickMode ||
        /sem\s+esperar|n[aã]o\s+espera(?:r)?(?:\s+o)?(?:\s+contrato)?|independent|tick[\s-]+a[\s-]+tick|tik[\s-]+a[\s-]+tik|movimento[\s-]+a[\s-]+movimento|cascata|rob[oô]s?\s+diferentes|manda\s+opera[cç][aã]o\s+1|esquece\s+a\s+opera[cç][aã]o|condi[cç][aã]o\s+[bc]/i.test(lower)
      );
      const wantsContinue = Boolean(
        !wantsIndependent && (
          parsed?.continueOnLoss?.enabled ||
          /continu|movimento\s+seguinte|pr[oó]ximo\s+movimento|tick\s+seguinte|pr[oó]ximo\s+tick|ap[oó]s\s+perda|em\s+caso\s+de\s+perda/i.test(lower)
        )
      );
      const maxMatch = lower.match(/(?:at[eé]|por|durante)\s*(\d+)\s*(?:movimentos?|ticks?|vezes?|entradas?|perdas?)/i);
      const maxTicksParsed = Number(parsed?.continueOnLoss?.maxTicks || (maxMatch ? Number(maxMatch[1]) : 3) || 3);
      const wantsReverse = parsed?.continueOnLoss?.direction === 'reverse' || /inverte|troca\s+dire[cç][aã]o|opost/i.test(lower);

      // Extrai sequências explícitas movimento a movimento (ex: "chegou no 5 manda 1, chegou no 6 manda 2, chegou no 7 manda 3")
      const extractedCounts = [];
      const seqRegex = /(?:cheg(?:ou|ar)\s+(?:no|na|ao|em)\s*(\d+)|(\d+)\s*[º°o]?\s*(?:movimentos?|ticks?|tiks?|subid[ao]s?|descid[ao]s?))/gi;
      let m;
      while ((m = seqRegex.exec(lower)) !== null) {
        const n = Number(m[1] || m[2]);
        if (Number.isFinite(n) && n >= 1 && n <= 15 && !extractedCounts.includes(n)) {
          extractedCounts.push(n);
        }
      }

      if (!parsed || !parsed.name || !Array.isArray(parsed.rules) || !parsed.rules.length || (wantsIndependent && extractedCounts.length >= 2 && parsed.rules.length < 2)) {
        const isDownStreak = /descidas/.test(lower) && !/subidas/.test(lower);
        const streakType = isDownStreak ? 'down' : 'up';
        const explicitFall = /\bfall\b|\bput\b|contr[aá]r|(?:manda|compra|comprar|entra|entrar|opera[cç][aã]o\s*\d*)[^\n,.]{0,20}\bdescida\b/i.test(lower);
        const explicitRise = /\brise\b|\bcall\b|(?:manda|compra|comprar|entra|entrar|opera[cç][aã]o\s*\d*)[^\n,.]{0,20}\bsubida\b/i.test(lower);
        const defaultAction = (explicitFall && !explicitRise)
          ? 'FALL'
          : (explicitRise && !explicitFall
              ? 'RISE'
              : (streakType === 'down' ? 'FALL' : (/contr[aá]r/i.test(lower) ? 'FALL' : 'RISE')));

        let rules = [];
        if (wantsIndependent && extractedCounts.length >= 2) {
          const sortedCounts = extractedCounts.slice().sort((a, b) => a - b);
          rules = sortedCounts.map((cnt, idx) => ({
            type: 'streak',
            streakType,
            count: cnt,
            action: defaultAction,
            label: `Condição #${idx + 1}: ${cnt}x ${streakType === 'up' ? 'subidas' : 'descidas'} → ${defaultAction === 'RISE' ? 'Subida' : 'Descida'}`
          }));
        } else {
          const countMatch = lower.match(/(\d+)\s*(?:subidas?|descidas?|movimentos?|ticks?|tiks?|velas?)/i);
          const cnt = countMatch ? Math.max(1, Math.min(15, Number(countMatch[1]))) : 3;
          const isReversal = /revers|ap[oó]s\s*\d+\s*descidas?\s*e\s*(?:na\s*)?(?:primeira|1)\s*subida/i.test(lower);
          rules = isReversal
            ? [
                { type: 'reversal', prevStreakType: 'down', count: cnt, confirmMove: 'up', action: 'RISE' },
                { type: 'reversal', prevStreakType: 'up', count: cnt, confirmMove: 'down', action: 'FALL' }
              ]
            : (wantsIndependent
                ? [{ type: 'streak', streakType, count: cnt, action: defaultAction }]
                : [
                    { type: 'streak', streakType: 'up', count: cnt, action: 'RISE' },
                    { type: 'streak', streakType: 'down', count: cnt, action: 'FALL' }
                  ]);
        }

        parsed = {
          name: parsed?.name || (wantsIndependent ? 'KAIZÉN IA SEQUÊNCIA MOVIMENTO A MOVIMENTO' : (wantsContinue ? 'KAIZÉN IA CONTINUAÇÃO SUBIDA E DESCIDA' : 'KAIZÉN IA SUBIDA E DESCIDA')),
          description: parsed?.description || promptText,
          targetScope: 'all',
          independentTickMode: wantsIndependent,
          rules,
          contractDuration: Math.max(1, Math.min(10, Number(parsed?.contractDuration || 1))),
          waitTicks: Math.max(0, Math.min(15, Number(parsed?.waitTicks || 0))),
          explanation: parsed?.explanation || (wantsIndependent
            ? 'Cada condição dispara de forma independente sem esperar fechar o contrato anterior, aplicando Martingale antecipado e ignorando a pausa de espera até retomar a análise inicial.'
            : (wantsContinue
                ? `Analisa todos os 10 gráficos em tempo real e continua imediatamente no movimento seguinte após perda (até ${maxTicksParsed} movimentos, ignorando pausa).`
                : 'Analisa todos os 10 gráficos em tempo real e entra imediatamente no gráfico que bater o padrão.'))
        };
      }

      return this.normalizeStrategy({
        id: `rf-ai-${Date.now()}`,
        name: parsed.name,
        type: 'rise_fall',
        origin: 'ai',
        targetScope: 'all',
        independentTickMode: wantsIndependent,
        description: parsed.description || promptText,
        rules: parsed.rules,
        contractDuration: Math.max(1, Math.min(10, Number(parsed.contractDuration || 1))),
        waitTicks: Math.max(0, Math.min(15, Number(parsed.waitTicks || 0))),
        continueOnLoss: {
          enabled: wantsContinue,
          maxTicks: Math.max(1, Math.min(50, Math.round(maxTicksParsed))),
          direction: wantsReverse ? 'reverse' : 'same'
        },
        explanation: parsed.explanation || parsed.description || '',
        createdAt: new Date().toISOString()
      });
    }

    async generateAiPlan() {
      const prompt = document.getElementById('rfAiPrompt')?.value?.trim();
      const resultBox = document.getElementById('rfAiResultBox');
      if (!prompt) { toast('Descreva livremente a estratégia que pretende criar.'); return; }
      if (!resultBox) return;

      resultBox.style.display = 'block';
      resultBox.innerHTML = '<div class="notice">🧠 O KAIZÉN Multi-AI está a interpretar a sua ideia completa e a elaborar o plano técnico...</div>';

      try {
        const res = await fetch('/api/multi-ai/rise-fall/plan', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            ...(window.AuthSystem?.getSessionHeaders?.() || {})
          },
          body: JSON.stringify({ prompt })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok || !data.plan) {
          throw new Error(data.error || `Erro HTTP ${res.status}`);
        }
        this._pendingAiPlan = data.plan;
        this.renderPendingAiPlan(data.plan);
      } catch (err) {
        resultBox.innerHTML = `<div class="notice warn">⚠️ Falha ao elaborar plano (${esc(err.message)}). Pode tentar novamente ou usar "Geração Rápida Direta".</div>`;
      }
    }

    renderPendingAiPlan(plan) {
      const resultBox = document.getElementById('rfAiResultBox');
      if (!resultBox || !plan) return;
      const listHtml = (arr) => Array.isArray(arr) && arr.length
        ? `<ul style="margin:4px 0 0 16px;padding:0;font-size:11.5px;color:#cbd5e1">${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`
        : '<span style="font-size:11px;color:#64748b">Nenhum</span>';

      resultBox.style.display = 'block';
      resultBox.innerHTML = `
        <div class="card" style="background:#06121b;border:1px solid ${plan.feasible ? '#38bdf8' : '#ffd166'};padding:14px">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
            <b style="color:#7dd3fc;font-size:13.5px">📋 PLANO TÉCNICO ANTES DA GERAÇÃO: ${esc(plan.strategyName)}</b>
            <span style="font-size:10.5px;color:#c084fc">${esc(plan.provider)} / ${esc(plan.model)} · ${plan.latencyMs}ms${plan.switchedFrom ? ' (fallback)' : ''}</span>
          </div>
          ${!plan.feasible ? `<div class="notice warn" style="margin-bottom:8px">⚠️ Atenção: parte do pedido tem limitações técnicas no motor atual. Veja as alternativas abaixo.</div>` : ''}
          <div style="display:grid;gap:6px;font-size:11.5px;color:#e2e8f0">
            <div><b>1. Interpretação da Ideia:</b> ${esc(plan.interpretation)}</div>
            <div><b>2. Objetivo:</b> ${esc(plan.objective)}</div>
            <div><b>3. Condições de Ativação:</b> ${listHtml(plan.activationConditions)}</div>
            <div><b>4. Regras de Previsão:</b> ${listHtml(plan.predictionRules)}</div>
            <div><b>5. Direção de Entrada:</b> ${esc(plan.entryDirection)}</div>
            <div><b>6. Modo de Funcionamento:</b> ${esc(plan.operatingMode)} ${plan.recommendedEngine === 'free_js' ? '<span class="tag" style="background:#082f49;color:#7dd3fc;border-color:#0284c7;font-size:9.5px">🔓 Script Livre Isolado (Sem Limites de Cálculo/Memória)</span>' : ''}</div>
            <div><b>7. Dados dos Gráficos:</b> ${esc(plan.chartDataUsage)}</div>
            ${Array.isArray(plan.customCalculations) && plan.customCalculations.length ? `<div><b>🧮 Cálculos / Memória / Funções Próprias:</b> ${listHtml(plan.customCalculations)}</div>` : ''}
            <div><b>8. Operações Simultâneas:</b> ${esc(plan.concurrentOpsManagement)}</div>
            <div><b>9. Parâmetros:</b> Duração <b>${plan.parameters?.contractDuration || 1} mov.</b> · Espera <b>${plan.parameters?.waitTicks || 0} mov.</b> · Independente: <b>${plan.parameters?.independentTickMode ? 'Sim' : 'Não'}</b> · Continuação pós-perda: <b>${plan.parameters?.continueOnLoss?.enabled ? `Sim (${plan.parameters.continueOnLoss.maxTicks}x, ${plan.parameters.continueOnLoss.direction})` : 'Não'}</b></div>
            <div><b>10. Isolamento &amp; Segurança:</b> ${listHtml(plan.technicalLimitations)}</div>
            ${Array.isArray(plan.ambiguities) && plan.ambiguities.length ? `<div style="color:#ffd166"><b>❓ Pontos para Esclarecer (Opcional):</b> ${listHtml(plan.ambiguities)}</div>` : ''}
            ${Array.isArray(plan.alternatives) && plan.alternatives.length ? `<div style="color:#00f5a0"><b>💡 Alternativas Sugeridas:</b> ${listHtml(plan.alternatives)}</div>` : ''}
          </div>
          <div style="margin-top:10px">
            <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:4px">Editar / acrescentar ajustes antes de gerar (opcional):</label>
            <textarea id="rfAiPlanNotes" style="width:100%;min-height:48px;background:#040810;border:1px solid #1e3a46;border-radius:7px;color:#f1f5f9;padding:6px;font-size:11.5px" placeholder="Ex.: mudar duração para 2 movimentos, ou focar apenas em Descida..."></textarea>
          </div>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
            <button type="button" class="btn small primary" style="background:#00f5a0;color:#03120d;border:0;font-weight:900" onclick="RiseFallEngine.approveAndGenerateAiStrategy()">✅ Aceitar Plano e Gerar Estratégia</button>
            <button type="button" class="btn small" style="border-color:#ff4d6d;color:#ff4d6d" onclick="RiseFallEngine.rejectAiPlan()">✕ Rejeitar Plano</button>
          </div>
        </div>
      `;
    }

    rejectAiPlan() {
      this._pendingAiPlan = null;
      const resultBox = document.getElementById('rfAiResultBox');
      if (resultBox) {
        resultBox.style.display = 'block';
        resultBox.innerHTML = '<div class="notice">Plano rejeitado. Edite a sua descrição acima e gere um novo plano quando quiser.</div>';
      }
    }

    async approveAndGenerateAiStrategy() {
      const plan = this._pendingAiPlan;
      const resultBox = document.getElementById('rfAiResultBox');
      if (!plan || !resultBox) return;
      const userNotes = document.getElementById('rfAiPlanNotes')?.value?.trim() || '';
      resultBox.innerHTML = '<div class="notice">⚙️ A gerar e validar a estratégia compatível com o motor Rise and Fall...</div>';
      try {
        const res = await fetch('/api/multi-ai/rise-fall/generate', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            ...(window.AuthSystem?.getSessionHeaders?.() || {})
          },
          body: JSON.stringify({ plan, userNotes, prompt: plan.originalPrompt })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok || !data.strategy) {
          throw new Error(data.error || `Erro HTTP ${res.status}`);
        }
        const candidate = this.normalizeStrategy(data.strategy);
        this._pendingAiStrategy = candidate;
        this._pendingAiPlan = null;
        this._renderGeneratedAiStrategyBox(candidate, data);
      } catch (err) {
        resultBox.innerHTML = `<div class="notice warn">Erro ao gerar estratégia: ${esc(err.message)}</div>`;
      }
    }

    _renderGeneratedAiStrategyBox(candidate, meta = {}) {
      const resultBox = document.getElementById('rfAiResultBox');
      if (!resultBox) return;
      const rulesPreview = Array.isArray(candidate.rules)
        ? candidate.rules.map((r, i) => `<li><b>#${i + 1}</b> ${esc(r.label || `${r.type} → ${r.action === 'RISE' ? 'Subida' : 'Descida'}`)}</li>`).join('')
        : '';
      resultBox.innerHTML = `
        <div class="notice ok">
          <b>✓ Estratégia Validada e Pronta: ${esc(candidate.name)}</b>
          <div style="font-size:10.5px;color:#94a3b8;margin-top:2px">
            Versão: <b>v${candidate.version || 1}</b> · Modelo: <b>${esc(candidate.modelUsed || `${meta.provider || 'kaizen'}/${meta.model || 'ai'}`)}</b> · Estado: <b style="color:#00f5a0">${candidate.validationStatus === 'validated_with_warnings' ? 'Validada com avisos' : 'Validada'}</b>
          </div>
          <div style="font-size:11.5px;margin:6px 0">${esc(candidate.explanation || candidate.description)}</div>
          ${candidate.engine === 'free_js' && candidate.scriptCode ? `
            <div style="margin:6px 0;padding:8px;background:#030a0f;border:1px solid #0284c7;border-radius:8px">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                <b style="color:#7dd3fc;font-size:11px">🔓 Script JavaScript Livre (Sandbox Isolada — não altera o sistema)</b>
                <button type="button" class="btn small" style="font-size:10px;padding:2px 8px" onclick="RiseFallEngine.testPendingAiScript()">🧪 Simular Script</button>
              </div>
              <pre style="max-height:170px;overflow:auto;font-size:10px;color:#e2e8f0;margin:0;white-space:pre-wrap;font-family:monospace">${esc(candidate.scriptCode)}</pre>
              <div id="rfPendingScriptTestOut" style="margin-top:6px;font-size:10.5px"></div>
            </div>
          ` : `<ul style="margin:4px 0 6px 16px;font-size:11px;color:#e2e8f0">${rulesPreview}</ul>`}
          <div style="font-size:11px;color:#cbd5e1;margin:4px 0">
            🌐 Varredura: <b>Todos os 10 gráficos ativos (${candidate.waitTicks > 0 ? `espera opcional ${candidate.waitTicks} mov.` : 'entrada instantânea'})</b> · Duração: <b>${candidate.contractDuration} movimento(s)</b>
            ${candidate.independentTickMode ? `<br><span style="color:#c084fc;font-weight:800">⚡ Condições Independentes Movimento a Movimento (${candidate.rules.length} condição(ões) · Sem esperar fechar contrato · Pausa ignorada até retomar análise)</span>` : ''}
            ${candidate.continueOnLoss.enabled ? `<br><span style="color:#38bdf8;font-weight:800">🔁 Continuação pós-perda ativada: até ${candidate.continueOnLoss.maxTicks} movimento(s) consecutivos (ignora pausa · ${candidate.continueOnLoss.direction === 'reverse' ? 'inverter direção' : 'mesma direção'})</span>` : ''}
          </div>
          ${Array.isArray(candidate.validationNotes) && candidate.validationNotes.length ? `<div style="font-size:10.5px;color:#ffd166;margin-top:5px">ℹ️ ${candidate.validationNotes.map(n => esc(n)).join(' · ')}</div>` : ''}
          <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
            <button type="button" class="btn small primary" onclick="RiseFallEngine.confirmSaveAiStrategy()">💾 Guardar e Ativar na Biblioteca</button>
            <button type="button" class="btn small" style="border-color:#ff4d6d;color:#ff4d6d" onclick="RiseFallEngine._pendingAiStrategy=null;document.getElementById('rfAiResultBox').style.display='none'">✕ Descartar</button>
          </div>
        </div>
      `;
    }

    testPendingAiScript() {
      const out = document.getElementById('rfPendingScriptTestOut');
      const cand = this._pendingAiStrategy;
      if (!out || !cand?.scriptCode || !window.KaizenStrategySandbox) return;
      const res = window.KaizenStrategySandbox.testScript(cand.scriptCode, 'rise_fall');
      if (res.ok) {
        out.innerHTML = `<span style="color:#00f5a0">✓ Teste em 65 ticks OK (${res.elapsedMs}ms) · <b>${res.signalsTriggered}</b> sinais gerados · Chaves na memória privada: ${esc(res.storeKeys.join(', ') || 'nenhuma')}</span>${res.sampleSignals.length ? `<div style="color:#94a3b8;margin-top:3px">${res.sampleSignals.map(s => esc(s)).join('<br>')}</div>` : ''}`;
      } else {
        out.innerHTML = `<span style="color:#ff4d6d">✕ Erro no teste: ${res.errors.map(e => esc(e)).join(' · ')}</span>`;
      }
    }

    openScriptEditor(stratId) {
      const existing = stratId ? this.strategies.find(s => s.id === stratId) : null;
      const defaultCode = `const strategy = {\n  name: "Quant Momentum Livre",\n  onInit(ctx) {\n    ctx.store.sinais = 0;\n    ctx.store.historicoZ = [];\n  },\n  onTick(ctx) {\n    if (ctx.prices.length < 20) return null;\n    const emaFast = ctx.helpers.ema(ctx.prices, 5);\n    const emaSlow = ctx.helpers.ema(ctx.prices, 15);\n    const rsi = ctx.helpers.rsi(ctx.prices, 14);\n    const z = ctx.helpers.zScore(ctx.price, ctx.prices.slice(-20));\n    ctx.store.historicoZ.push(ctx.helpers.round(z, 2));\n    if (ctx.store.historicoZ.length > 30) ctx.store.historicoZ.shift();\n\n    // Exemplo livre: podes criar qualquer função, cálculo e memória!\n    if (emaFast > emaSlow && rsi < 45 && z < -0.5) {\n      ctx.store.sinais++;\n      return { action: "RISE", reason: \`EMA+RSI(\${ctx.helpers.round(rsi,1)}) Z=\${ctx.helpers.round(z,2)} (#\${ctx.store.sinais})\` };\n    }\n    if (emaFast < emaSlow && rsi > 55 && z > 0.5) {\n      ctx.store.sinais++;\n      return { action: "FALL", reason: \`EMA+RSI(\${ctx.helpers.round(rsi,1)}) Z=\${ctx.helpers.round(z,2)} (#\${ctx.store.sinais})\` };\n    }\n    return null;\n  }\n};`;

      let modal = document.getElementById('rfFreeScriptModal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'rfFreeScriptModal';
        modal.style.cssText = 'position:fixed;inset:0;background:rgba(2,6,12,.85);backdrop-filter:blur(5px);z-index:9997;display:flex;align-items:center;justify-content:center;padding:12px';
        document.body.appendChild(modal);
      }
      this._editingFreeScriptId = existing?.id || null;
      modal.innerHTML = `
        <div style="width:min(820px,100%);max-height:92vh;overflow:auto;background:#071018;border:1px solid #0284c7;border-radius:14px;padding:16px">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <b style="color:#7dd3fc;font-size:14.5px">🔓 Editor de Estratégia Script Livre (Sandbox Isolada)</b>
            <button type="button" class="close" onclick="document.getElementById('rfFreeScriptModal')?.remove()">×</button>
          </div>
          <div class="notice" style="font-size:11px;margin-bottom:10px">
            Liberdade total para cálculos, funções próprias, indicadores, memória privada (<code>ctx.store</code> / <code>ctx.globalStore</code>) e leitura dos 10 gráficos (<code>ctx.allCharts</code>). Isolamento garantido: o código nunca pode alterar nada fora desta estratégia.
          </div>
          <div style="display:grid;grid-template-columns:1fr 140px;gap:8px;margin-bottom:8px">
            <input id="rfFreeScriptName" class="kri-input" placeholder="Nome da estratégia" value="${esc(existing?.name || 'Estratégia Livre Quant')}">
            <input id="rfFreeScriptDur" class="kri-input" type="number" min="1" max="10" value="${existing?.contractDuration || 1}" title="Duração em ticks">
          </div>
          <textarea id="rfFreeScriptCode" style="width:100%;min-height:290px;background:#03080d;border:1px solid #1d3c4e;border-radius:8px;color:#e2e8f0;padding:10px;font-family:monospace;font-size:11.5px;line-height:1.45">${esc(existing?.scriptCode || defaultCode)}</textarea>
          <div id="rfFreeScriptResult" style="margin:8px 0;font-size:11px"></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn small" style="border-color:#38bdf8;color:#7dd3fc" onclick="RiseFallEngine.testScriptEditor()">🧪 Testar em 65 Ticks</button>
            <button type="button" class="btn small primary" onclick="RiseFallEngine.saveScriptEditor()">💾 Guardar e Ativar</button>
            <button type="button" class="btn small" onclick="document.getElementById('rfFreeScriptModal')?.remove()">Cancelar</button>
          </div>
        </div>
      `;
    }

    testScriptEditor() {
      const code = document.getElementById('rfFreeScriptCode')?.value || '';
      const out = document.getElementById('rfFreeScriptResult');
      if (!out || !window.KaizenStrategySandbox) return;
      const res = window.KaizenStrategySandbox.testScript(code, 'rise_fall');
      if (res.ok) {
        out.innerHTML = `<div class="notice ok">✓ Script válido! ${res.elapsedMs}ms · <b>${res.signalsTriggered}</b> sinais detetados em 65 ticks · Memória privada: <b>${esc(res.storeKeys.join(', ') || 'nenhuma chave')}</b>${res.sampleSignals.length ? `<div style="margin-top:4px;font-size:10.5px">${res.sampleSignals.map(s => esc(s)).join('<br>')}</div>` : ''}</div>`;
      } else {
        out.innerHTML = `<div class="notice warn">✕ ${res.errors.map(e => esc(e)).join('<br>')}</div>`;
      }
    }

    saveScriptEditor() {
      const code = document.getElementById('rfFreeScriptCode')?.value?.trim() || '';
      const name = document.getElementById('rfFreeScriptName')?.value?.trim() || 'Estratégia Livre Quant';
      const dur = Math.max(1, Math.min(10, Math.round(Number(document.getElementById('rfFreeScriptDur')?.value || 1))));
      if (!window.KaizenStrategySandbox) return;
      const testRes = window.KaizenStrategySandbox.testScript(code, 'rise_fall');
      if (!testRes.ok) {
        const out = document.getElementById('rfFreeScriptResult');
        if (out) out.innerHTML = `<div class="notice warn">Corrija antes de guardar:<br>${testRes.errors.map(e => esc(e)).join('<br>')}</div>`;
        return;
      }
      const existingIdx = this._editingFreeScriptId ? this.strategies.findIndex(s => s.id === this._editingFreeScriptId) : -1;
      const strat = this.normalizeStrategy({
        ...(existingIdx >= 0 ? this.strategies[existingIdx] : {}),
        id: existingIdx >= 0 ? this.strategies[existingIdx].id : `rf-js-${Date.now()}`,
        name,
        type: 'rise_fall',
        engine: 'free_js',
        scriptCode: code,
        origin: existingIdx >= 0 ? this.strategies[existingIdx].origin : 'manual_pro',
        targetScope: 'all',
        description: 'Estratégia com script JavaScript livre isolado (sandbox privada).',
        rules: [{ type: 'streak', streakType: 'up', count: 3, action: 'RISE', label: 'Controlado por Script Livre JS' }],
        contractDuration: dur,
        waitTicks: 0,
        createdAt: existingIdx >= 0 ? this.strategies[existingIdx].createdAt : new Date().toISOString()
      });
      if (existingIdx >= 0) this.strategies[existingIdx] = strat;
      else this.strategies.push(strat);
      this.activeStrategyId = strat.id;
      this.saveStrategies();
      this.syncStrategiesSelect();
      this.syncControlsUI();
      this.renderStrategyStudio();
      this.switchStudioTab('library');
      document.getElementById('rfFreeScriptModal')?.remove();
      toast(`✅ Estratégia Script Livre "${strat.name}" guardada e ativada!`);
    }

    async generateAiStrategy() {
      const prompt = document.getElementById('rfAiPrompt')?.value?.trim();
      const resultBox = document.getElementById('rfAiResultBox');
      if (!prompt) { toast('Escreva o que pretende que o robô faça.'); return; }
      if (!resultBox) return;

      resultBox.style.display = 'block';
      resultBox.innerHTML = '<div class="notice">⚡ O modelo Kaizén IA está a estruturar a estratégia Subida e Descida...</div>';

      try {
        const schemaQuestion = [
          `Crie uma estratégia Subida e Descida formal (CALL/PUT em ticks, executando em TODOS os 10 gráficos ativos) para o pedido:`,
          `"${prompt}"`,
          `Retorne APENAS um JSON estrito com esta estrutura exata (campos de texto em português):`,
          `{`,
          `  "name": string,`,
          `  "description": string,`,
          `  "targetScope": "all",`,
          `  "independentTickMode": boolean,`,
          `  "rules": [`,
          `    { "type": "streak"|"reversal"|"pct", "streakType": "up"|"down", "prevStreakType": "up"|"down", "confirmMove": "up"|"down", "target": "up"|"down", "count": number, "minPct": number, "action": "RISE"|"FALL" }`,
          `  ],`,
          `  "contractDuration": number,`,
          `  "waitTicks": number,`,
          `  "continueOnLoss": { "enabled": boolean, "maxTicks": number, "direction": "same"|"reverse" },`,
          `  "explanation": string`,
          `}`
        ].join('\n');

        let rawText = '';
        let usedModel = '';
        const res = await fetch('/api/ai/ask', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            ...(window.AuthSystem?.getSessionHeaders?.() || {})
          },
          body: JSON.stringify({
            question: schemaQuestion,
            stream: false
          })
        });

        if (res.ok) {
          const data = await res.json();
          rawText = data.answer || data.text || '';
          usedModel = data.model || '';
        }

        const candidate = this.parseAiStrategyFromPromptAndResponse(prompt, rawText);
        candidate.modelUsed = usedModel || 'kaizen-multi-ai';
        candidate.version = 1;
        candidate.validationStatus = 'validated';
        this._pendingAiStrategy = candidate;
        this._renderGeneratedAiStrategyBox(candidate, { model: candidate.modelUsed });
      } catch (err) {
        resultBox.innerHTML = `<div class="notice warn">Erro ao gerar: ${esc(err.message)}</div>`;
      }
    }

    confirmSaveAiStrategy() {
      if (!this._pendingAiStrategy) return;
      this.strategies.push(this._pendingAiStrategy);
      this.activeStrategyId = this._pendingAiStrategy.id;
      this.saveStrategies();
      this.syncStrategiesSelect();
      this.syncRiskSummaryUI();
      this.syncControlsUI();
      this.renderStrategyStudio();
      this.switchStudioTab('library');
      toast(`✅ Estratégia "${this._pendingAiStrategy.name}" guardada e selecionada!`);
      this._pendingAiStrategy = null;
    }

    saveSimpleStrategy() {
      const name = document.getElementById('rfSimpleName')?.value?.trim() || 'Estratégia Simples';
      const dur = Math.max(1, Math.min(10, parseInt(document.getElementById('rfSimpleDuration')?.value, 10) || 1));
      const indepMode = Boolean(document.getElementById('rfSimpleIndependentMode')?.checked);
      const waitTicks = Math.max(0, Math.min(15, parseInt(document.getElementById('rfSimpleWaitTicks')?.value, 10) || 0));

      const contEnabled = !indepMode && Boolean(document.getElementById('rfSimpleContinueOnLoss')?.checked);
      const contMaxTicks = Math.max(1, Math.min(50, parseInt(document.getElementById('rfSimpleContinueMaxTicks')?.value, 10) || 3));
      const contDir = document.getElementById('rfSimpleContinueDirection')?.value === 'reverse' ? 'reverse' : 'same';

      let rules = [];
      let desc = '';

      if (indepMode) {
        const rows = Array.from(document.querySelectorAll('#rfSimpleCascadeRows .rf-cascade-row'));
        rules = rows.map((row, idx) => {
          const streakType = row.querySelector('.rf-cas-dir')?.value === 'down' ? 'down' : 'up';
          const count = Math.max(1, Math.min(15, parseInt(row.querySelector('.rf-cas-count')?.value, 10) || 5));
          const action = row.querySelector('.rf-cas-action')?.value === 'RISE' ? 'RISE' : 'FALL';
          const actionPt = action === 'RISE' ? 'Subida' : 'Descida';
          return {
            type: 'streak',
            streakType,
            count,
            action,
            label: `Condição #${idx + 1}: ${count}x ${streakType === 'up' ? 'subidas' : 'descidas'} → ${actionPt}`
          };
        });
        if (!rules.length) {
          toast('⚠️ Adicione pelo menos 1 condição na sequência independente.');
          return;
        }
        rules.sort((a, b) => a.count - b.count);
        const condSummary = rules.map((r, i) => `#${i + 1}: ${r.count}${r.streakType === 'up' ? '↑' : '↓'}→${r.action === 'RISE' ? 'Subida' : 'Descida'}`).join(' · ');
        const waitText = waitTicks > 0 ? ` Espera inicial opcional: ${waitTicks} mov.` : '';
        desc = `Sequência Independente (sem espera · pausa ignorada na sequência): ${condSummary}.${waitText}`;
      } else {
        const upC = Math.max(1, Math.min(15, parseInt(document.getElementById('rfSimpleUpCount')?.value, 10) || 3));
        const upAct = document.getElementById('rfSimpleUpAction')?.value || 'RISE';
        const downC = Math.max(1, Math.min(15, parseInt(document.getElementById('rfSimpleDownCount')?.value, 10) || 3));
        const downAct = document.getElementById('rfSimpleDownAction')?.value || 'FALL';
        if (upAct !== 'WAIT') rules.push({ type: 'streak', streakType: 'up', count: upC, action: upAct });
        if (downAct !== 'WAIT') rules.push({ type: 'streak', streakType: 'down', count: downC, action: downAct });
        const upPt = upAct === 'WAIT' ? 'Aguardar' : (upAct === 'RISE' ? 'Subida' : 'Descida');
        const downPt = downAct === 'WAIT' ? 'Aguardar' : (downAct === 'RISE' ? 'Subida' : 'Descida');
        const waitText = waitTicks > 0 ? ` Espera opcional: ${waitTicks} movimento(s).` : '';
        const contText = contEnabled
          ? ` Continua no movimento seguinte após perda até ${contMaxTicks} movimentos (ignora pausa).`
          : '';
        desc = `Todos os gráficos: ${upC} subidas → ${upPt}; ${downC} descidas → ${downPt}.${waitText}${contText}`;
      }

      const strat = this.normalizeStrategy({
        id: `rf-simple-${Date.now()}`,
        name,
        type: 'rise_fall',
        origin: 'manual_simple',
        targetScope: 'all',
        independentTickMode: indepMode,
        description: desc,
        rules,
        contractDuration: dur,
        waitTicks,
        continueOnLoss: {
          enabled: contEnabled,
          maxTicks: contMaxTicks,
          direction: contDir
        },
        createdAt: new Date().toISOString()
      });

      this.strategies.push(strat);
      this.activeStrategyId = strat.id;
      this.saveStrategies();
      this.syncStrategiesSelect();
      this.syncRiskSummaryUI();
      this.syncControlsUI();
      this.renderStrategyStudio();
      this.switchStudioTab('library');
      toast(`✅ Estratégia "${name}" guardada e ativada!`);
    }

    saveProStrategy() {
      const name = document.getElementById('rfProName')?.value?.trim() || 'Estratégia Profissional';
      const dur = Math.max(1, Math.min(10, parseInt(document.getElementById('rfProDuration')?.value, 10) || 1));
      const graphRaw = document.getElementById('rfProGraphSelect')?.value || 'all';
      const isAll = graphRaw === 'all';
      const graphIdx = isAll ? null : (parseInt(graphRaw, 10) || 0);
      const rCond = document.getElementById('rfProRiseCond')?.value || 'pct_60';
      const fCond = document.getElementById('rfProFallCond')?.value || 'pct_60';
      const indepMode = Boolean(document.getElementById('rfProIndependentMode')?.checked);

      const rules = [];
      if (rCond === 'streak_4') rules.push({ type: 'streak', streakType: 'up', count: 4, action: 'RISE' });
      else rules.push({ type: 'pct', target: 'up', minPct: parseInt(rCond.replace('pct_', ''), 10) || 60, action: 'RISE' });

      if (fCond === 'streak_4') rules.push({ type: 'streak', streakType: 'down', count: 4, action: 'FALL' });
      else rules.push({ type: 'pct', target: 'down', minPct: parseInt(fCond.replace('pct_', ''), 10) || 60, action: 'FALL' });

      const condPtMap = {
        pct_60: '60% ou mais',
        pct_65: '65% ou mais',
        pct_70: '70% ou mais',
        streak_4: '4 seguidas'
      };
      const rPt = condPtMap[rCond] || rCond;
      const fPt = condPtMap[fCond] || fCond;
      const scopeDesc = isAll ? 'Todos os 10 gráficos' : `Gráfico #${graphIdx + 1}`;
      const strat = this.normalizeStrategy({
        id: `rf-pro-${Date.now()}`,
        name,
        type: 'rise_fall',
        origin: 'manual_pro',
        targetScope: isAll ? 'all' : 'single',
        primaryGraph: isAll ? undefined : graphIdx,
        independentTickMode: indepMode,
        description: `Profissional (${scopeDesc}${indepMode ? ' · Independente movimento a movimento' : ''}): Subida (${rPt}), Descida (${fPt}).`,
        rules,
        contractDuration: dur,
        continueOnLoss: { enabled: false, maxTicks: 3, direction: 'same' },
        createdAt: new Date().toISOString()
      });

      this.strategies.push(strat);
      this.activeStrategyId = strat.id;
      this.saveStrategies();
      this.syncStrategiesSelect();
      this.syncRiskSummaryUI();
      this.syncControlsUI();
      this.renderStrategyStudio();
      this.switchStudioTab('library');
      toast(`✅ Estratégia Profissional "${name}" guardada com sucesso!`);
    }

    deleteStrategy(id) {
      this.strategies = this.strategies.filter(s => s.id !== id);
      if (this.activeStrategyId === id) {
        this.activeStrategyId = this.strategies[0]?.id || 'rf-momentum';
      }
      this.saveStrategies();
      this.syncStrategiesSelect();
      this.syncRiskSummaryUI();
      this.syncControlsUI();
      this.renderStrategyStudio();
      this.switchStudioTab('library');
      toast('🗑 Estratégia eliminada');
    }
  }

  window.RiseFallEngine = new RiseFallEngineClass();
})(window);
