/**
 * ============================================================================
 * FOREX AI TRADE — Controlador Neural Modular v2 (KAIZÉN DERIV PRO BOT)
 * - Stream público Deriv isolado (nunca sofre forget_all de outros módulos)
 * - Troca de par blindada (loadSeq anti-race / anti-crash)
 * - 4 ALAs visuais:
 *     ALA 1: Alavanca flutuante Suporte ↔ Resistência com agulha de preço live
 *     ALA 2: Pressão estimada (gauge circular + 5/10/20/30 + aberto vs fechados)
 *     ALA 3: Micro-candles sequenciais reais por tick do candle atual + contadores
 *     ALA 4: Duas sombras crescendo ao vivo + mini-candle real proporcional
 * - Aba Terminal AI com Resultados & Histórico embutidos
 * - Aba dedicada Raio-X com ECG real e diagnósticos
 * - AI Signal Studio idêntico ao Strategy Studio + gerador livre com IA
 * - Card FOREX AI SIGNAL premium animado com sugestão completa de entrada/TP/SL
 * - Parâmetros compactos com Stake ($) sem alterar estratégias/robôs/IA
 * ============================================================================
 */
(function (root) {
  'use strict';

  function esc(s) {
    if (typeof root.escapeHtml === 'function') return root.escapeHtml(String(s ?? ''));
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function notify(msg) {
    if (typeof root.toast === 'function') root.toast(msg);
    else console.log('[FOREX]', msg);
  }

  function fmtPrice(v, digits = 5) {
    return Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : '—';
  }

  function fmtMoney(v) {
    const n = Number(v) || 0;
    const sign = n > 0 ? '+' : n < 0 ? '-' : '';
    return `${sign}$${Math.abs(n).toFixed(2)}`;
  }

  function fmtTimeShort(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('pt-PT', { hour12: false });
  }

  async function apiFetch(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const token = root.AuthSystem?.getSessionToken?.() || null;
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(`/api/forex${path}`, {
      ...opts,
      headers,
      credentials: 'include'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  const st = {
    initialized: false,
    domRendered: false,
    activeTab: 'terminal',
    chartExpanded: false,
    collapsed: { alas: false },
    provider: null,
    sim: null,
    chart: null,

    pairs: [],
    activeSymbol: 'frxEURUSD',
    activePairName: 'EUR/USD',
    pipDigits: 5,
    timeframe: '1m',
    contractsInfo: null,
    pressureWindow: 20,
    loadingPair: false,
    loadSeq: 0,
    loadError: null,

    candles: [],
    recentTicks: [],
    candleTicks: [], // ticks sequenciais SOMENTE do candle atual em formação
    currentCandleBucketEpoch: 0,
    latestQuote: null,
    prevWickSnap: null,

    // Análise live
    technical: null,
    sr: null,
    pressure: null,
    micro: null,
    wicks: null,
    activeAiId: null, // null = Técnico puro; 'none' = Desativado; fxai_* = IA
    aiSignal: null,
    aiAnalyzing: false,
    activeStrategyId: null,
    twoHalfPred: null,

    // Dados persistentes (SQLite via /api/forex)
    strategies: [],
    aiProfiles: [],
    robots: [],
    trades: [],
    signals: [],
    stats: null,

    // Parâmetros manuais (Stake/SL/TP/Volume — NUNCA alteram estratégias/robôs/IA!)
    stakeUsd: 10,
    volume: 1,
    slPips: 12,
    tpPips: 24,
    aiStrategyPreview: null,
    aiStrategyBusy: false,
    aiProfilePreview: null,
    aiProfileBusy: false,

    // Modo de execução (SIMULADOR por omissão; REAL exige confirmação explícita + conta Deriv ligada)
    executionMode: 'SIMULADOR',
    realDuration: 1,
    realDurationUnit: 'd',
    pendingRealConfirm: null,
    realBusy: false,

    // Voz (ditado STT & leitura TTS)
    voiceRecordingTarget: null,
    voiceRecognition: null,
    voiceMediaRecorder: null,
    voiceMediaChunks: [],
    voiceSpeaking: false,
    voiceAudio: null,

    // Loops / ECG
    ecgTimer: null,
    ecgPhase: 0,
    renderScheduled: false,
    dataBooted: false,
    bootingMarket: false,
    lastCandleEvalEpoch: 0,
    robotRuntime: {}
  };

  function injectStyles() {
    if (document.getElementById('forexAiTradeStyles')) return;
    const style = document.createElement('style');
    style.id = 'forexAiTradeStyles';
    style.textContent = `
      .fx-wrap {
        --fx-bg: #04070f;
        --fx-surface: rgba(10, 16, 32, 0.82);
        --fx-surface-2: rgba(14, 22, 42, 0.88);
        --fx-border: rgba(99, 179, 237, 0.2);
        --fx-cyan: #22d3ee;
        --fx-violet: #8b5cf6;
        --fx-green: #00f5a0;
        --fx-red: #ff4d6d;
        --fx-amber: #fbbf24;
        display:flex; flex-direction:column; gap:14px; color:#e9f2ff;
        background:
          radial-gradient(circle at 12% 0%, rgba(139,92,246,.14), transparent 38%),
          radial-gradient(circle at 88% 4%, rgba(34,211,238,.12), transparent 40%),
          var(--fx-bg);
        border:1px solid rgba(139,92,246,.18);
        border-radius:18px;
        padding:14px;
        box-shadow:0 18px 50px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.06);
      }
      .fx-topbar {
        display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px;
        background:linear-gradient(120deg, rgba(14,22,44,.95), rgba(8,14,28,.95));
        border:1px solid rgba(34,211,238,.28); border-radius:14px; padding:12px 15px;
        position:relative; overflow:hidden;
      }
      .fx-topbar::before {
        content:''; position:absolute; top:0; left:0; right:0; height:2px;
        background:linear-gradient(90deg, #8b5cf6, #22d3ee, #00f5a0);
      }
      .fx-brand { display:flex; align-items:center; gap:9px; font-weight:900; font-size:13px; letter-spacing:.08em; }
      .fx-brand-orb {
        width:12px; height:12px; border-radius:50%;
        background:conic-gradient(from 0deg, #00f5a0, #22d3ee, #8b5cf6, #00f5a0);
        box-shadow:0 0 12px #22d3ee; animation:fxSpin 4s linear infinite;
      }
      .fx-badges { display:flex; flex-wrap:wrap; gap:7px; align-items:center; }
      .fx-badge {
        font-size:10px; font-weight:800; letter-spacing:.06em; padding:4px 9px; border-radius:999px;
        text-transform:uppercase; border:1px solid rgba(255,255,255,.14); background:rgba(255,255,255,.04);
      }
      .fx-badge.real { color:#22d3ee; border-color:rgba(34,211,238,.45); background:rgba(34,211,238,.1); }
      .fx-badge.violet { color:#c4b5fd; border-color:rgba(139,92,246,.5); background:rgba(139,92,246,.14); }
      .fx-badge.sim { color:#fbbf24; border-color:rgba(251,191,36,.45); background:rgba(251,191,36,.12); }
      .fx-badge.ok { color:#00f5a0; border-color:rgba(0,245,160,.45); background:rgba(0,245,160,.12); }
      .fx-badge.err { color:#ff4d6d; border-color:rgba(255,77,109,.45); background:rgba(255,77,109,.12); }
      .fx-controls { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
      .fx-select, .fx-input, .fx-textarea {
        background:rgba(6,11,24,.95); border:1px solid rgba(99,179,237,.26);
        color:#e9f2ff; border-radius:10px; padding:7px 10px; font-size:12px; outline:none; transition:.15s;
      }
      .fx-select:focus, .fx-input:focus, .fx-textarea:focus {
        border-color:#22d3ee; box-shadow:0 0 0 2px rgba(34,211,238,.2);
      }
      .fx-tabs { display:flex; flex-wrap:wrap; gap:7px; }
      .fx-tab {
        background:rgba(12,19,38,.85); color:#9bb2d4; border:1px solid rgba(139,92,246,.22);
        border-radius:11px; padding:8px 13px; font-size:12px; font-weight:700; cursor:pointer; transition:.18s;
      }
      .fx-tab:hover { color:#fff; border-color:rgba(34,211,238,.55); transform:translateY(-1px); }
      .fx-tab.active {
        color:#030e17; font-weight:900; border-color:transparent;
        background:linear-gradient(95deg, #00f5a0, #22d3ee 55%, #8b5cf6);
        box-shadow:0 0 18px rgba(34,211,238,.32);
      }
      .fx-panel {
        background:linear-gradient(180deg, rgba(11,18,36,.92), rgba(7,12,24,.95));
        border:1px solid rgba(99,179,237,.18); border-radius:15px; padding:14px; position:relative;
        backdrop-filter:blur(8px);
      }
      .fx-panel h3 {
        margin:0 0 10px; font-size:12px; letter-spacing:.06em; text-transform:uppercase; color:#cde5ff;
        display:flex; align-items:center; justify-content:space-between; gap:8px;
      }
      .fx-main-grid { display:grid; grid-template-columns:1fr 355px; gap:14px; align-items:start; }
      .fx-main-grid.expanded { grid-template-columns:1fr; }
      @media (max-width:1120px) { .fx-main-grid { grid-template-columns:1fr; } }
      .fx-chart-box {
        position:relative; height:365px; border-radius:13px; overflow:hidden;
        border:1px solid rgba(34,211,238,.25); background:#050a15;
      }
      .fx-main-grid.expanded .fx-chart-box { height:500px; }
      .fx-chart-box canvas { width:100%; height:100%; display:block; cursor:crosshair; }
      .fx-chart-overlay {
        position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
        background:rgba(4,7,15,.68); backdrop-filter:blur(2px); font-size:12px; font-weight:700; color:#22d3ee;
        pointer-events:none;
      }
      .fx-tf-row { display:flex; flex-wrap:wrap; gap:4px; align-items:center; justify-content:space-between; margin-bottom:8px; }
      .fx-tf-btn {
        padding:4px 9px; border-radius:8px; border:1px solid rgba(99,179,237,.22); background:rgba(8,16,32,.9);
        color:#9cb4d6; font-size:11px; font-weight:700; cursor:pointer; transition:.15s;
      }
      .fx-tf-btn:hover { border-color:#22d3ee; color:#fff; }
      .fx-tf-btn.active { background:linear-gradient(90deg,#22d3ee,#8b5cf6); color:#fff; border-color:transparent; }

      /* 4 ALAS REDESENHADAS */
      .fx-alas-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
      @media (max-width:780px) { .fx-alas-grid { grid-template-columns:1fr; } }
      .fx-ala {
        background:linear-gradient(155deg, rgba(10,18,36,.95), rgba(6,11,22,.96));
        border:1px solid rgba(139,92,246,.22); border-radius:14px; padding:12px 13px;
        position:relative; overflow:hidden;
      }
      .fx-ala-title {
        font-size:10.5px; font-weight:800; color:#22d3ee; letter-spacing:.06em; text-transform:uppercase;
        margin-bottom:9px; display:flex; justify-content:space-between; align-items:center; gap:6px;
      }
      .fx-kv { display:flex; justify-content:space-between; font-size:11.5px; padding:3px 0; border-bottom:1px dashed rgba(255,255,255,.06); }
      .fx-kv:last-child { border-bottom:none; }
      .fx-k { color:#88a2c4; } .fx-v { font-weight:700; font-family:ui-monospace,monospace; }
      .fx-green { color:#00f5a0 !important; } .fx-red { color:#ff4d6d !important; }
      .fx-amber { color:#fbbf24 !important; } .fx-cyan { color:#22d3ee !important; }

      /* ALA 1: ALAVANCA FLUTUANTE SUPORTE ↔ RESISTÊNCIA */
      .fx-lever-wrap { padding:8px 2px 4px; }
      .fx-lever-ends { display:flex; justify-content:space-between; align-items:flex-end; gap:8px; margin-bottom:10px; }
      .fx-lever-end { display:flex; flex-direction:column; gap:2px; }
      .fx-lever-end.right { text-align:right; align-items:flex-end; }
      .fx-lever-end small { font-size:9px; font-weight:800; letter-spacing:.06em; opacity:.85; }
      .fx-lever-end b { font-size:12.5px; font-family:ui-monospace,monospace; }
      .fx-lever-track {
        position:relative; height:16px; border-radius:999px;
        background:linear-gradient(90deg, rgba(0,245,160,.28), rgba(251,191,36,.16) 50%, rgba(255,77,109,.28));
        border:1px solid rgba(255,255,255,.16);
        box-shadow:inset 0 2px 6px rgba(0,0,0,.55);
      }
      .fx-lever-fulcrum {
        position:absolute; top:50%; left:50%; width:2px; height:22px; transform:translate(-50%,-50%);
        background:rgba(255,255,255,.28); border-radius:2px;
      }
      .fx-lever-needle {
        position:absolute; top:50%; transform:translate(-50%,-50%);
        width:18px; height:18px; border-radius:50%;
        background:#22d3ee; border:2.5px solid #fff;
        box-shadow:0 0 16px #22d3ee, 0 0 4px #fff;
        transition:left .22s ease-out, background .2s ease;
      }
      .fx-lever-needle-price {
        position:absolute; top:-22px; left:50%; transform:translateX(-50%);
        font-size:10px; font-weight:800; font-family:ui-monospace,monospace; color:#fff;
        background:rgba(6,12,26,.92); border:1px solid rgba(34,211,238,.5); border-radius:5px;
        padding:1px 5px; white-space:nowrap;
      }
      .fx-lever-meta { display:flex; justify-content:space-between; font-size:10px; color:#8ba4c7; margin-top:7px; font-family:ui-monospace,monospace; }

      /* ALA 3: MICRO-CANDLES SEQUENCIAIS REAIS */
      .fx-micro-layout { display:grid; grid-template-columns:1fr 94px; gap:10px; align-items:center; }
      .fx-micro-strip {
        height:74px; display:flex; align-items:flex-end; gap:2px; padding:6px;
        background:rgba(3,7,18,.88); border:1px solid rgba(34,211,238,.18); border-radius:10px;
        overflow-x:auto; overflow-y:hidden;
      }
      .fx-mc-item {
        width:6px; min-width:6px; height:100%; display:flex; align-items:center; justify-content:center;
        position:relative;
      }
      .fx-mc-body {
        width:100%; border-radius:2px; transition:height .15s;
      }
      .fx-mc-body.up { background:#00f5a0; box-shadow:0 0 6px rgba(0,245,160,.65); }
      .fx-mc-body.down { background:#ff4d6d; box-shadow:0 0 6px rgba(255,77,109,.65); }
      .fx-mc-body.flat { background:#64748b; opacity:.7; }
      .fx-micro-side { display:flex; flex-direction:column; gap:5px; }
      .fx-mc-counter {
        padding:5px 7px; border-radius:8px; text-align:center; font-family:ui-monospace,monospace;
        border:1px solid rgba(255,255,255,.09); background:rgba(255,255,255,.03);
      }
      .fx-mc-counter.up { border-color:rgba(0,245,160,.45); color:#00f5a0; background:rgba(0,245,160,.08); }
      .fx-mc-counter.down { border-color:rgba(255,77,109,.45); color:#ff4d6d; background:rgba(255,77,109,.08); }
      .fx-mc-counter b { font-size:15px; display:block; line-height:1.1; }
      .fx-mc-counter span { font-size:8.5px; font-weight:800; letter-spacing:.05em; opacity:.9; }

      /* ALA 4: DUAS SOMBRAS CRESCENDO AO VIVO */
      .fx-wicks-stage {
        display:grid; grid-template-columns:1fr 74px 1fr; gap:10px; align-items:end;
        height:96px; padding:8px; background:rgba(3,7,18,.88);
        border:1px solid rgba(139,92,246,.2); border-radius:10px;
      }
      .fx-wick-col { display:flex; flex-direction:column; align-items:center; justify-content:flex-end; height:100%; gap:4px; }
      .fx-wick-track {
        width:22px; flex:1; border-radius:999px; background:rgba(255,255,255,.05);
        display:flex; align-items:flex-end; overflow:hidden; border:1px solid rgba(255,255,255,.08);
      }
      .fx-wick-fill { width:100%; border-radius:999px; transition:height .18s ease-out; }
      .fx-wick-fill.upper { background:linear-gradient(180deg, #ff4d6d, #fb7185); box-shadow:0 0 12px rgba(255,77,109,.7); }
      .fx-wick-fill.lower { background:linear-gradient(180deg, #00f5a0, #10b981); box-shadow:0 0 12px rgba(0,245,160,.7); }
      .fx-wick-val { font-size:11px; font-weight:800; font-family:ui-monospace,monospace; }
      .fx-wick-lbl { font-size:9px; color:#8ba4c7; font-weight:800; letter-spacing:.04em; text-transform:uppercase; }
      .fx-mini-candle-box {
        height:100%; display:flex; flex-direction:column; align-items:center; justify-content:center;
        position:relative; border-left:1px dashed rgba(255,255,255,.08); border-right:1px dashed rgba(255,255,255,.08);
      }
      .fx-mcandle-wick { width:3px; border-radius:2px; background:#cbd5e1; position:relative; display:flex; align-items:center; justify-content:center; }
      .fx-mcandle-body { width:18px; min-height:3px; border-radius:3px; position:absolute; left:50%; transform:translateX(-50%); }

      /* PREMIUM FOREX AI SIGNAL CARD */
      .fx-sig-card {
        background:
          radial-gradient(circle at 50% -10%, rgba(139,92,246,.32), transparent 58%),
          radial-gradient(circle at 50% 100%, rgba(34,211,238,.16), transparent 55%),
          linear-gradient(180deg, rgba(9,15,32,.97), rgba(5,10,22,.99));
        border:1px solid rgba(139,92,246,.45); border-radius:16px; padding:15px; text-align:center;
        box-shadow:0 0 36px rgba(139,92,246,.16), 0 0 14px rgba(34,211,238,.12);
        overflow:hidden; position:relative;
      }
      .fx-sig-scan {
        position:absolute; inset:0; pointer-events:none;
        background:linear-gradient(180deg, transparent, rgba(34,211,238,.09), transparent);
        height:40%; animation:fxScan 3.4s linear infinite;
      }
      @keyframes fxScan { 0% { transform:translateY(-110%); } 100% { transform:translateY(260%); } }
      .fx-sig-core-wrap { position:relative; width:128px; height:128px; margin:8px auto 10px; display:flex; align-items:center; justify-content:center; }
      .fx-orbit {
        position:absolute; inset:0; border-radius:50%;
        border:1.5px solid rgba(34,211,238,.45);
        box-shadow:inset 0 0 12px rgba(34,211,238,.18);
        animation:fxSpin 6.5s linear infinite;
      }
      .fx-orbit::before {
        content:''; position:absolute; top:-3px; left:50%; width:7px; height:7px; border-radius:50%;
        background:#22d3ee; box-shadow:0 0 10px #22d3ee;
      }
      .fx-orbit.o2 {
        inset:10px; border-color:rgba(139,92,246,.6); border-style:dashed;
        animation-duration:4.5s; animation-direction:reverse;
      }
      .fx-orbit.o2::before { background:#8b5cf6; box-shadow:0 0 10px #8b5cf6; }
      .fx-orbit.o3 {
        inset:20px; border-color:rgba(0,245,160,.4);
        animation-duration:3.2s;
      }
      .fx-core {
        width:76px; height:76px; border-radius:50%; display:flex; flex-direction:column; align-items:center; justify-content:center;
        font-weight:900; font-size:13px; letter-spacing:.05em; background:radial-gradient(circle, rgba(16,28,54,.98), rgba(5,10,22,.98));
        border:2px solid #22d3ee; box-shadow:0 0 26px rgba(34,211,238,.5); animation:fxPulse 2s ease-in-out infinite;
        position:relative; z-index:2;
      }
      .fx-core.buy { border-color:#00f5a0; color:#00f5a0; box-shadow:0 0 32px rgba(0,245,160,.62); }
      .fx-core.sell { border-color:#ff4d6d; color:#ff4d6d; box-shadow:0 0 32px rgba(255,77,109,.62); }
      .fx-core.neutro { border-color:#fbbf24; color:#fbbf24; box-shadow:0 0 22px rgba(251,191,36,.38); }
      @keyframes fxSpin { to { transform:rotate(360deg); } }
      @keyframes fxPulse { 0%,100% { transform:scale(1); } 50% { transform:scale(1.07); } }

      .fx-plan-box {
        margin-top:9px; text-align:left; padding:9px 10px; border-radius:11px;
        background:rgba(4,9,22,.82); border:1px solid rgba(34,211,238,.25);
        font-size:11px;
      }
      .fx-plan-title { font-size:9.5px; font-weight:800; letter-spacing:.06em; color:#22d3ee; text-transform:uppercase; margin-bottom:5px; }
      .fx-halves { display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:8px; }
      .fx-half { background:rgba(255,255,255,.04); border:1px solid rgba(255,255,255,.1); border-radius:9px; padding:6px; font-size:11px; }
      .fx-half.active { border-color:#22d3ee; box-shadow:0 0 12px rgba(34,211,238,.26); }

      /* RAIO-X ECG */
      .fx-raiox { background:rgba(5,11,22,.96); border:1px solid rgba(0,245,160,.28); border-radius:14px; padding:14px; }
      .fx-ecg { width:100%; height:92px; display:block; border-radius:10px; background:#02060f; margin-bottom:12px; border:1px solid rgba(0,245,160,.16); }
      .fx-health-dots { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:9px; }
      @media (max-width:680px) { .fx-health-dots { grid-template-columns:repeat(2,minmax(0,1fr)); } }
      .fx-hdot { display:flex; align-items:center; gap:8px; font-size:11.5px; padding:9px 10px; border-radius:10px; background:rgba(255,255,255,.03); border:1px solid rgba(255,255,255,.08); }
      .fx-dot-led { width:10px; height:10px; border-radius:50%; flex-shrink:0; }
      .fx-dot-led.green { background:#00f5a0; box-shadow:0 0 9px #00f5a0; }
      .fx-dot-led.orange { background:#fbbf24; box-shadow:0 0 9px #fbbf24; }
      .fx-dot-led.red { background:#ff4d6d; box-shadow:0 0 9px #ff4d6d; }

      /* BUTTONS & GRIDS */
      .fx-btn { border:none; border-radius:10px; padding:9px 13px; font-size:12px; font-weight:800; cursor:pointer; transition:.15s; }
      .fx-btn:disabled { opacity:.48; cursor:not-allowed; }
      .fx-btn-buy { background:linear-gradient(90deg,#00c980,#00f5a0); color:#021d13; flex:1; box-shadow:0 4px 16px rgba(0,245,160,.25); }
      .fx-btn-sell { background:linear-gradient(90deg,#d93055,#ff4d6d); color:#fff; flex:1; box-shadow:0 4px 16px rgba(255,77,109,.25); }
      .fx-btn-exit { background:linear-gradient(90deg,#f59e0b,#fbbf24); color:#1e1000; width:100%; font-size:13.5px; padding:12px; }
      .fx-btn-cyan { background:rgba(34,211,238,.16); color:#22d3ee; border:1px solid rgba(34,211,238,.45); }
      .fx-btn-violet { background:rgba(139,92,246,.2); color:#ddd6fe; border:1px solid rgba(139,92,246,.5); }
      .fx-btn-ghost { background:rgba(255,255,255,.06); color:#d2e4ff; border:1px solid rgba(255,255,255,.12); }
      .fx-btn-danger { background:rgba(255,77,109,.15); color:#ff6b86; border:1px solid rgba(255,77,109,.38); }
      .fx-stake-chips { display:flex; gap:5px; flex-wrap:wrap; margin-top:2px; }
      .fx-chip {
        padding:3px 8px; border-radius:7px; border:1px solid rgba(139,92,246,.32); background:rgba(139,92,246,.1);
        color:#ddd6fe; font-size:10px; font-weight:800; cursor:pointer;
      }
      .fx-chip:hover, .fx-chip.active { background:#8b5cf6; color:#fff; border-color:transparent; }
      .fx-grid2 { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:11px; }
      .fx-grid3 { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:9px; }
      .fx-grid4 { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; }
      @media (max-width:760px) { .fx-grid2,.fx-grid3,.fx-grid4 { grid-template-columns:1fr; } }
      .fx-stat { background:rgba(7,14,29,.92); border:1px solid rgba(139,92,246,.24); border-radius:12px; padding:11px; }
      .fx-stat .lbl { font-size:9.5px; color:#8ca5c9; text-transform:uppercase; letter-spacing:.05em; }
      .fx-stat .val { font-size:18px; font-weight:900; font-family:ui-monospace,monospace; margin-top:4px; }
      .fx-table-wrap { overflow-x:auto; }
      .fx-table { width:100%; border-collapse:collapse; font-size:11.5px; }
      .fx-table th { text-align:left; font-size:9.5px; color:#88a2c4; text-transform:uppercase; padding:8px 6px; border-bottom:1px solid rgba(255,255,255,.1); }
      .fx-table td { padding:7px 6px; border-bottom:1px solid rgba(255,255,255,.06); font-family:ui-monospace,monospace; white-space:nowrap; }
      .fx-field { display:flex; flex-direction:column; gap:4px; font-size:11px; color:#9fb4d1; }
      .fx-muted { color:#8199ba; font-size:11px; }
      .fx-item-card { background:rgba(7,14,30,.92); border:1px solid rgba(99,179,237,.22); border-radius:12px; padding:12px; display:flex; flex-direction:column; gap:7px; }
      .fx-mode-switch {
        display:inline-flex; padding:2px; border-radius:10px;
        background:rgba(4,9,20,.95); border:1px solid rgba(99,179,237,.28); gap:2px;
      }
      .fx-mode-btn {
        border:none; border-radius:8px; padding:5px 10px; font-size:10.5px; font-weight:900;
        letter-spacing:.05em; cursor:pointer; background:transparent; color:#8ba4c7; transition:.15s;
      }
      .fx-mode-btn.sim.active { background:linear-gradient(90deg,#f59e0b,#fbbf24); color:#1a1000; box-shadow:0 0 12px rgba(251,191,36,.32); }
      .fx-mode-btn.real.active { background:linear-gradient(90deg,#0891b2,#00f5a0); color:#021818; box-shadow:0 0 14px rgba(0,245,160,.36); }
      .fx-real-confirm {
        margin-top:8px; padding:11px; border-radius:12px;
        border:1px solid rgba(251,191,36,.65);
        background:linear-gradient(180deg, rgba(251,191,36,.12), rgba(255,77,109,.08));
        display:flex; flex-direction:column; gap:6px;
      }
      .fx-voice-bar { display:inline-flex; gap:5px; align-items:center; flex-wrap:wrap; }
      .fx-voice-btn {
        border:1px solid rgba(139,92,246,.42); background:rgba(139,92,246,.14); color:#ddd6fe;
        border-radius:8px; padding:4px 8px; font-size:10.5px; font-weight:800; cursor:pointer; transition:.15s;
        display:inline-flex; align-items:center; gap:4px;
      }
      .fx-voice-btn:hover { background:rgba(139,92,246,.28); color:#fff; }
      .fx-voice-btn.recording {
        border-color:#ff4d6d; background:rgba(255,77,109,.22); color:#ffd6de;
        animation:fxPulse 1.1s ease-in-out infinite;
      }
      .fx-voice-btn.speaking {
        border-color:#00f5a0; background:rgba(0,245,160,.18); color:#00f5a0;
      }
      .fx-history-bottom { margin-top:2px; width:100%; }
      @keyframes fxPulse { 0%,100% { opacity:1; } 50% { opacity:.55; } }
    `;
    document.head.appendChild(style);
  }

  function getActiveAccountLabel() {
    const acc = root.state?.auth?.activeAccount;
    if (!acc) return 'Feed Público Deriv';
    const type = acc.is_virtual === 1 ? 'DEMO' : 'REAL';
    return `${acc.account_id || acc.loginid || ''} (${type} · ${acc.currency || 'USD'})`;
  }

  function getOpenTrades() {
    return st.trades.filter((t) => t.status === 'ABERTA');
  }

  function getOpenTradeForActiveSymbol() {
    return st.trades.find((t) => t.status === 'ABERTA' && t.symbol === st.activeSymbol && !t.robotId) || null;
  }

  // Stake <-> Volume helper (apenas UI/entrada manual; NUNCA altera estratégia/robô/IA!)
  function computeVolumeFromStake(stake, slPips) {
    const s = Math.max(0.1, Number(stake) || 1);
    const sl = Math.max(1, Number(slPips) || 10);
    // No SIMULADOR: 1.0 volume = $0.10 por pip. Se arriscar `stake` em `sl` pips:
    const v = s / (sl * 0.1);
    return Number(Math.max(0.1, Math.min(100, v)).toFixed(2));
  }

  function recomputeAnalysis() {
    const ind = root.ForexIndicators;
    if (!ind || !st.candles.length) return;
    const closed = st.candles.length > 1 ? st.candles.slice(0, -1) : st.candles;
    const open = st.candles[st.candles.length - 1];
    const currentPrice = st.latestQuote?.price ?? open.close;

    st.sr = ind.analyzeSupportResistance(closed, currentPrice, st.pipDigits);
    st.pressure = ind.analyzeMarketPressure(closed, open, st.pressureWindow);
    st.micro = ind.analyzeMicroCandles(st.recentTicks, st.sr, open, st.pipDigits);
    st.wicks = ind.analyzeCurrentWicks(open, st.prevWickSnap, st.pipDigits);
    st.prevWickSnap = { candleEpoch: open.epoch, upperWick: st.wicks.upperWick, lowerWick: st.wicks.lowerWick };

    st.technical = ind.computeTechnicalSignal({
      closedCandles: closed,
      openCandle: open,
      recentTicks: st.recentTicks,
      pressureWindow: st.pressureWindow,
      pipDigits: st.pipDigits
    });
    const tfMeta = root.ForexDataEngine.getTfMeta(st.timeframe);
    if (st.technical) st.technical.timeframeSec = tfMeta.sec;

    const activeSig = getDisplayedSignal();
    const curEp = st.latestQuote?.epoch || open.epoch;
    st.twoHalfPred = ind.buildTwoHalfPrediction(tfMeta.sec, open.epoch, curEp, activeSig.direction, activeSig.confidence);
  }

  function getDisplayedSignal() {
    if (st.activeAiId === 'none') {
      return {
        direction: 'NEUTRO',
        confidence: 0,
        sourceType: 'DESATIVADO',
        sourceName: 'Sinal desativado',
        reason: 'Selecione Técnico ou uma IA de Sinais abaixo.',
        timestamp: null
      };
    }
    if (st.activeAiId && st.aiSignal && st.aiSignal.sourceId === st.activeAiId) {
      return st.aiSignal;
    }
    if (st.activeStrategyId) {
      const strat = st.strategies.find((s) => s.id === st.activeStrategyId);
      if (strat && st.technical) {
        const ev = root.ForexIndicators.evaluateStrategySignal(strat, {
          technical: st.technical,
          closedCandles: st.candles.slice(0, -1)
        });
        if (ev) {
          return {
            direction: ev.direction,
            confidence: ev.confidence,
            sourceType: 'ESTRATÉGIA',
            sourceName: strat.name,
            reason: ev.reason,
            suggestedSlPips: strat.config?.defaultSlPips || st.slPips,
            suggestedTpPips: strat.config?.defaultTpPips || st.tpPips,
            exitCondition: 'Sair no alvo TP, proteção SL ou quebra de estrutura.',
            timestamp: new Date().toISOString()
          };
        }
      }
    }
    if (st.technical) {
      return {
        direction: st.technical.direction,
        confidence: st.technical.confidence,
        sourceType: 'TÉCNICO',
        sourceName: 'Motor Técnico Kaizén',
        reason: st.technical.reason,
        suggestedSlPips: st.slPips,
        suggestedTpPips: st.tpPips,
        exitCondition: 'Invalidar se o preço cruzar a zona S/R oposta ou atingir SL.',
        timestamp: new Date().toISOString()
      };
    }
    return { direction: 'NEUTRO', confidence: 0, sourceType: 'TÉCNICO', sourceName: 'A inicializar', reason: 'Aguardando ticks reais.', timestamp: null };
  }

  function buildEntryPlan(sig) {
    const q = st.latestQuote;
    const curPrice = q?.price ?? st.candles[st.candles.length - 1]?.close ?? 0;
    const pip = root.ForexIndicators ? root.ForexIndicators.pipValueFromDecimals(st.pipDigits) : 0.0001;
    const slPips = Number(sig.suggestedSlPips || st.slPips || 12);
    const tpPips = Number(sig.suggestedTpPips || st.tpPips || 24);
    const valPerPip = Number(st.volume || 1) * 0.1;

    if (!curPrice || (sig.direction !== 'BUY' && sig.direction !== 'SELL')) {
      return {
        action: 'AGUARDAR (NEUTRO)',
        entryPrice: null,
        tpPrice: null,
        slPrice: null,
        slPips,
        tpPips,
        targetUsd: 0,
        riskUsd: 0,
        rr: slPips > 0 ? (tpPips / slPips).toFixed(2) : '—',
        exitCondition: sig.exitCondition || 'Sem confluência clara — aguardar próximo candle.'
      };
    }

    const isBuy = sig.direction === 'BUY';
    const entry = isBuy ? (q?.ask ?? curPrice) : (q?.bid ?? curPrice);
    const tpPrice = isBuy ? entry + tpPips * pip : entry - tpPips * pip;
    const slPrice = isBuy ? entry - slPips * pip : entry + slPips * pip;

    return {
      action: isBuy ? 'ENTRAR COMPRA (BUY)' : 'ENTRAR VENDA (SELL)',
      entryPrice: entry,
      tpPrice,
      slPrice,
      slPips,
      tpPips,
      targetUsd: Number((tpPips * valPerPip).toFixed(2)),
      riskUsd: Number((slPips * valPerPip).toFixed(2)),
      rr: slPips > 0 ? (tpPips / slPips).toFixed(2) : '—',
      exitCondition: sig.exitCondition || (isBuy ? 'Fechar no TP, SL ou se perder suporte.' : 'Fechar no TP, SL ou se romper resistência.')
    };
  }

  function recomputeLocalStats() {
    const closed = st.trades.filter((t) => t.status !== 'ABERTA');
    const open = st.trades.filter((t) => t.status === 'ABERTA');
    let wins = 0, losses = 0, neutral = 0, gp = 0, gl = 0, eq = 0, peak = 0, dd = 0, ws = 0, ls = 0, mws = 0, mls = 0;
    const byPair = {}, byTf = {}, byStrat = {}, byAi = {}, byRob = {};
    const add = (m, k, t) => {
      const key = k || '—';
      if (!m[key]) m[key] = { key, total: 0, wins: 0, losses: 0, pnl: 0 };
      m[key].total += 1; m[key].pnl += Number(t.pnl) || 0;
      if (t.outcome === 'WIN') m[key].wins += 1; else if (t.outcome === 'LOSS') m[key].losses += 1;
    };
    const sorted = [...closed].sort((a, b) => (a.closedAt || a.openedAt).localeCompare(b.closedAt || b.openedAt));
    for (const t of sorted) {
      const p = Number(t.pnl) || 0;
      eq += p; if (eq > peak) peak = eq; dd = Math.max(dd, peak - eq);
      if (t.outcome === 'WIN') { wins++; gp += Math.max(0, p); ws++; ls = 0; mws = Math.max(mws, ws); }
      else if (t.outcome === 'LOSS') { losses++; gl += Math.abs(Math.min(0, p)); ls++; ws = 0; mls = Math.max(mls, ls); }
      else { neutral++; ws = 0; ls = 0; }
      add(byPair, t.pairName || t.symbol, t);
      add(byTf, t.timeframe, t);
      add(byStrat, t.strategyId || 'Manual', t);
      add(byAi, t.aiId || 'Sem IA', t);
      add(byRob, t.robotId || 'Manual', t);
    }
    const fin = (m) => Object.values(m).map((b) => ({
      ...b,
      pnl: Number(b.pnl.toFixed(2)),
      winRate: b.wins + b.losses ? Number(((b.wins / (b.wins + b.losses)) * 100).toFixed(1)) : 0
    }));
    st.stats = {
      totalTrades: closed.length, openTrades: open.length, wins, losses, neutral,
      winRate: wins + losses ? Number(((wins / (wins + losses)) * 100).toFixed(1)) : 0,
      grossProfit: Number(gp.toFixed(2)), grossLoss: Number(gl.toFixed(2)),
      netPnl: Number((gp - gl).toFixed(2)), maxDrawdown: Number(dd.toFixed(2)),
      maxWinStreak: mws, maxLossStreak: mls,
      byPair: fin(byPair), byTimeframe: fin(byTf), byStrategy: fin(byStrat), byAi: fin(byAi), byRobot: fin(byRob)
    };
  }

  async function hydrateFromServer() {
    try {
      const data = await apiFetch('/bootstrap');
      if (data.ok) {
        st.trades = Array.isArray(data.trades) ? data.trades : [];
        st.strategies = Array.isArray(data.strategies) ? data.strategies : [];
        st.aiProfiles = Array.isArray(data.aiProfiles) ? data.aiProfiles : [];
        st.robots = Array.isArray(data.robots) ? data.robots : [];
        st.signals = Array.isArray(data.signals) ? data.signals : [];
        st.stats = data.stats || null;
        st.trades.forEach((t) => { if (t.signalId) st.sim.registerUsedSignal(t.signalId); });
        st.robots.forEach((r) => {
          if (!st.robotRuntime[r.id]) {
            st.robotRuntime[r.id] = { status: r.status || 'PARADO', lastNote: 'Pronto', opsCount: 0 };
          }
        });
        recomputeLocalStats();
        scheduleRender();
      }
    } catch (e) {
      console.warn('[Forex] bootstrap pendente:', e.message);
    }
  }

  async function bootMarketFeed() {
    if (st.bootingMarket) return;
    st.bootingMarket = true;
    st.loadError = null;
    try {
      await st.provider.ensureConnected();
      const pairs = await st.provider.discoverForexSymbols();
      st.pairs = pairs;
      if (pairs.length && !pairs.some((p) => p.symbol === st.activeSymbol)) {
        const preferred = pairs.find((p) => p.symbol === 'frxEURUSD' && p.isOpen)
          || pairs.find((p) => p.isOpen)
          || pairs[0];
        st.activeSymbol = preferred.symbol;
        st.activePairName = preferred.pairName;
        st.pipDigits = preferred.pipDigits;
      } else {
        const found = pairs.find((p) => p.symbol === st.activeSymbol);
        if (found) { st.activePairName = found.pairName; st.pipDigits = found.pipDigits; }
      }
      await loadActivePairData();
      st.dataBooted = true;
      st.provider.ping().catch(() => {});
    } catch (e) {
      st.loadError = e.message;
      notify(`⚠️ Forex feed: ${e.message}`);
    } finally {
      st.bootingMarket = false;
      scheduleRender();
    }
  }

  // Troca de par/timeframe 100% blindada contra race conditions e crashes
  async function loadActivePairData() {
    const mySeq = ++st.loadSeq;
    st.loadingPair = true;
    st.loadError = null;
    st.recentTicks = [];
    st.candleTicks = [];
    st.currentCandleBucketEpoch = 0;
    st.latestQuote = null;
    st.prevWickSnap = null;
    scheduleRender();

    try {
      const symbol = st.activeSymbol;
      const tf = st.timeframe;
      const hist = await st.provider.fetchCandles(symbol, tf, 180);
      if (mySeq !== st.loadSeq) return; // ignorar resposta antiga

      st.candles = Array.isArray(hist.candles) ? hist.candles : [];
      if (hist.pipDigits) st.pipDigits = hist.pipDigits;
      if (st.candles.length) {
        st.currentCandleBucketEpoch = st.candles[st.candles.length - 1].epoch;
      }
      recomputeAnalysis();

      if (st.chart) {
        st.chart.setData({ candles: st.candles, pipDigits: st.pipDigits, pairName: st.activePairName, timeframe: st.timeframe, sr: st.sr });
        st.chart.resetView();
      }

      // Usa switchSymbolTicks no stream Forex isolado (sem interferir em outros ecrãs!)
      if (typeof st.provider.switchSymbolTicks === 'function') {
        await st.provider.switchSymbolTicks(symbol);
      } else {
        await st.provider.subscribeTicks(symbol);
      }
      if (mySeq !== st.loadSeq) return;

      st.provider.inspectContractsFor(symbol).then((info) => {
        if (mySeq === st.loadSeq) {
          st.contractsInfo = info;
          updateDynamicLiveDom();
        }
      }).catch(() => {});
    } catch (err) {
      if (mySeq === st.loadSeq) {
        st.loadError = err?.message || 'Erro ao carregar dados do par.';
        notify(`⚠️ Troca de par: ${st.loadError}`);
      }
    } finally {
      if (mySeq === st.loadSeq) {
        st.loadingPair = false;
        scheduleRender();
      }
    }
  }

  function handleLiveTick(tick) {
    if (!tick || tick.symbol !== st.activeSymbol) return;
    const prevPrice = st.latestQuote?.price ?? tick.price;
    st.latestQuote = tick;
    if (tick.pipDigits) st.pipDigits = tick.pipDigits;
    st.recentTicks.push(tick);
    if (st.recentTicks.length > 60) st.recentTicks.shift();

    // Atualizar micro-candles SEQUENCIAIS do candle ATUAL (reseta quando muda o candle!)
    const tfMeta = root.ForexDataEngine.getTfMeta(st.timeframe);
    const bucketEpoch = Math.floor(tick.epoch / tfMeta.sec) * tfMeta.sec;
    if (bucketEpoch !== st.currentCandleBucketEpoch) {
      st.currentCandleBucketEpoch = bucketEpoch;
      st.candleTicks = []; // retoma do tick 1 quando o candle fecha!
    }
    const delta = tick.price - prevPrice;
    const dir = delta > 1e-10 ? 'up' : delta < -1e-10 ? 'down' : 'flat';
    st.candleTicks.push({
      epoch: tick.epoch,
      open: prevPrice,
      close: tick.price,
      delta,
      dir
    });
    if (st.candleTicks.length > 120) st.candleTicks.shift();

    const upd = st.provider.updateCandleWithTick(st.candles, tick, st.timeframe);
    st.candles = upd.candles;

    // Verificar SL/TP automático nas operações simuladas abertas
    const openOps = st.trades.filter((t) => t.status === 'ABERTA' && t.symbol === tick.symbol);
    for (const op of openOps) {
      const hit = st.sim.checkAutoClose(op, tick, st.pipDigits);
      if (hit) {
        closeTradeObject(op, tick, hit.reason);
      } else {
        const live = st.sim.computeSimulatedPnl(op, tick, st.pipDigits);
        op._floatingPnl = live.pnl;
        op._floatingPips = live.pips;
      }
    }

    recomputeAnalysis();
    if (st.chart) {
      st.chart.setData({
        candles: st.candles,
        pipDigits: st.pipDigits,
        pairName: st.activePairName,
        timeframe: st.timeframe,
        sr: st.sr,
        bid: tick.bid,
        ask: tick.ask
      });
    }

    if (upd.closedJustNow && upd.closedJustNow.epoch !== st.lastCandleEvalEpoch) {
      st.lastCandleEvalEpoch = upd.closedJustNow.epoch;
      runRobotsOnCandleClose(upd.closedJustNow);
    }

    updateDynamicLiveDom();
  }

  // ── VOZ: DITADO (STT) & LEITURA EM VOZ ALTA (TTS) ─────────────────────────
  function stopVoiceDictation(silent = false) {
    if (st.voiceRecognition) {
      try { st.voiceRecognition.onresult = null; st.voiceRecognition.onerror = null; st.voiceRecognition.onend = null; st.voiceRecognition.stop(); } catch {}
      st.voiceRecognition = null;
    }
    if (st.voiceMediaRecorder && st.voiceMediaRecorder.state !== 'inactive') {
      try { st.voiceMediaRecorder.stop(); } catch {}
    }
    st.voiceMediaRecorder = null;
    st.voiceRecordingTarget = null;
    if (!silent) updateVoiceButtonsDom();
  }

  function appendTextToInput(targetId, snippet) {
    const el = document.getElementById(targetId);
    const txt = String(snippet || '').trim();
    if (!el || !txt) return;
    const prev = String(el.value || '').trim();
    el.value = prev ? `${prev} ${txt}` : txt;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
  }

  function updateVoiceButtonsDom() {
    document.querySelectorAll('[data-fx-dictate]').forEach((btn) => {
      const active = st.voiceRecordingTarget === btn.dataset.fxDictate;
      btn.classList.toggle('recording', active);
      btn.textContent = active ? '⏹ Parar ditado' : '🎙️ Ditar';
    });
    document.querySelectorAll('[data-fx-speak-id], [data-fx-speak-text], #fxSpeakSigBtn').forEach((btn) => {
      btn.classList.toggle('speaking', st.voiceSpeaking);
      if (btn.id === 'fxSpeakSigBtn') {
        btn.textContent = st.voiceSpeaking ? '⏹' : '🔊';
      } else {
        btn.textContent = st.voiceSpeaking ? '⏹ Parar voz' : '🔊 Ler';
      }
    });
  }

  async function toggleVoiceDictation(targetId) {
    if (!targetId) return;
    if (st.voiceRecordingTarget === targetId) {
      stopVoiceDictation();
      notify('🎙️ Ditado parado.');
      return;
    }
    stopVoiceDictation(true);

    const SpeechRec = root.SpeechRecognition || root.webkitSpeechRecognition;
    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.lang = 'pt-PT';
        rec.continuous = true;
        rec.interimResults = false;
        rec.onresult = (evt) => {
          let chunk = '';
          for (let i = evt.resultIndex; i < evt.results.length; i++) {
            if (evt.results[i].isFinal) chunk += evt.results[i][0].transcript + ' ';
          }
          if (chunk.trim()) appendTextToInput(targetId, chunk);
        };
        rec.onerror = (evt) => {
          notify(`⚠️ Microfone/ditado: ${evt.error || 'indisponível'}.`);
          stopVoiceDictation();
        };
        rec.onend = () => {
          if (st.voiceRecordingTarget === targetId) {
            st.voiceRecordingTarget = null;
            st.voiceRecognition = null;
            updateVoiceButtonsDom();
          }
        };
        st.voiceRecognition = rec;
        st.voiceRecordingTarget = targetId;
        updateVoiceButtonsDom();
        rec.start();
        notify('🎙️ A ouvir em português... clique em "Parar ditado" ao terminar.');
        return;
      } catch (e) {
        console.warn('[ForexVoice] SpeechRecognition falhou, a tentar fallback STT:', e);
      }
    }

    // Fallback via MediaRecorder -> /api/multi-ai/voice/stt existente
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      notify('⚠️ Ditado por voz não suportado neste navegador.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      st.voiceMediaChunks = [];
      st.voiceMediaRecorder = mr;
      st.voiceRecordingTarget = targetId;
      updateVoiceButtonsDom();
      mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) st.voiceMediaChunks.push(e.data); };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(st.voiceMediaChunks, { type: mr.mimeType || 'audio/webm' });
        st.voiceMediaChunks = [];
        if (blob.size < 400) return;
        notify('⏳ A transcrever áudio...');
        try {
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
            reader.onerror = () => reject(new Error('Falha ao ler áudio'));
            reader.readAsDataURL(blob);
          });
          const headers = { 'Content-Type': 'application/json' };
          const token = root.AuthSystem?.getSessionToken?.() || null;
          if (token) headers['Authorization'] = `Bearer ${token}`;
          const res = await fetch('/api/multi-ai/voice/stt', {
            method: 'POST', headers, credentials: 'include',
            body: JSON.stringify({ audioBase64: base64, mimeType: blob.type || 'audio/webm', language: 'pt-PT' })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          const transcript = data.text || data.transcript || '';
          if (transcript) {
            appendTextToInput(targetId, transcript);
            notify('✅ Áudio transcrito com sucesso!');
          } else {
            notify('⚠️ Nenhuma fala reconhecida no áudio.');
          }
        } catch (err) {
          notify(`⚠️ Transcrição falhou: ${err.message}`);
        }
      };
      mr.start();
      notify('🎙️ A gravar áudio... clique em "Parar ditado" para transcrever.');
    } catch (err) {
      stopVoiceDictation();
      notify(`⚠️ Permissão de microfone negada: ${err.message}`);
    }
  }

  function stopSpeaking() {
    if (st.voiceAudio) {
      try { st.voiceAudio.pause(); st.voiceAudio.src = ''; } catch {}
      st.voiceAudio = null;
    }
    if (root.speechSynthesis) {
      try { root.speechSynthesis.cancel(); } catch {}
    }
    st.voiceSpeaking = false;
    updateVoiceButtonsDom();
  }

  async function speakText(rawText) {
    const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (!clean) {
      notify('⚠️ Não há texto para ler neste campo.');
      return;
    }
    if (st.voiceSpeaking) {
      stopSpeaking();
      return;
    }
    st.voiceSpeaking = true;
    updateVoiceButtonsDom();

    // 1) Tentar TTS neural do Kaizén Multi-AI (/api/multi-ai/voice/tts)
    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = root.AuthSystem?.getSessionToken?.() || null;
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch('/api/multi-ai/voice/tts', {
        method: 'POST', headers, credentials: 'include',
        body: JSON.stringify({ text: clean.slice(0, 1000), voice: 'Kore', language: 'pt-BR', speed: 1.0 })
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data && data.audioBase64) {
          const audio = new Audio(`data:${data.mimeType || 'audio/mp3'};base64,${data.audioBase64}`);
          st.voiceAudio = audio;
          audio.onended = () => stopSpeaking();
          audio.onerror = () => stopSpeaking();
          await audio.play();
          return;
        }
      }
    } catch {}

    // 2) Fallback imediato e fiável: Web SpeechSynthesis do navegador
    if (root.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
      try {
        const utt = new SpeechSynthesisUtterance(clean.slice(0, 1200));
        utt.lang = 'pt-PT';
        utt.rate = 1.0;
        const voices = root.speechSynthesis.getVoices?.() || [];
        const ptVoice = voices.find((v) => /^pt/i.test(v.lang));
        if (ptVoice) utt.voice = ptVoice;
        utt.onend = () => stopSpeaking();
        utt.onerror = () => stopSpeaking();
        root.speechSynthesis.cancel();
        root.speechSynthesis.speak(utt);
        return;
      } catch {}
    }

    stopSpeaking();
    notify('⚠️ Leitura por voz indisponível neste dispositivo.');
  }

  // ── OPERAÇÕES MANUAIS (SIMULADOR + REAL DERIV COM CONFIRMAÇÃO) ────────────
  function setExecutionMode(mode) {
    const next = mode === 'REAL' ? 'REAL' : 'SIMULADOR';
    st.pendingRealConfirm = null;
    if (next === 'REAL') {
      const pre = root.ForexDataEngine?.DerivExecutionProvider?.preflight?.();
      if (!pre || !pre.ok) {
        st.executionMode = 'SIMULADOR';
        notify(`⚠️ ${pre?.error || 'Ligue primeiro a conta Deriv em API / Conta.'}`);
        render();
        return;
      }
      st.executionMode = 'REAL';
      notify(`⚡ Modo REAL DERIV ativado (${pre.accountId} · ${pre.accountType}). Toda ordem exige confirmação explícita.`);
    } else {
      st.executionMode = 'SIMULADOR';
      notify('🛡️ Modo SIMULADOR ativado.');
    }
    render();
  }

  async function openManualTrade(direction) {
    if (st.executionMode === 'REAL') {
      const pre = root.ForexDataEngine?.DerivExecutionProvider?.preflight?.();
      if (!pre || !pre.ok) {
        notify(`⚠️ ${pre?.error || 'Conta Deriv indisponível para operação REAL.'}`);
        return;
      }
      const curPrice = st.latestQuote?.price ?? st.candles[st.candles.length - 1]?.close ?? null;
      st.pendingRealConfirm = {
        direction,
        symbol: st.activeSymbol,
        pairName: st.activePairName,
        stake: Math.max(0.35, Number(st.stakeUsd) || 1),
        duration: Math.max(1, Math.round(Number(st.realDuration) || 1)),
        durationUnit: st.realDurationUnit || 'd',
        currency: pre.currency || 'USD',
        accountId: pre.accountId,
        accountType: pre.accountType,
        balance: pre.balance,
        entryPrice: curPrice
      };
      render();
      return;
    }

    const health = st.provider.getHealth();
    const res = st.sim.openTrade({
      symbol: st.activeSymbol,
      pairName: st.activePairName,
      direction,
      volume: st.volume,
      slPips: st.slPips,
      tpPips: st.tpPips,
      timeframe: st.timeframe,
      sourceType: 'MANUAL',
      sourceName: 'Manual Terminal',
      strategyId: st.activeStrategyId || null,
      aiId: st.activeAiId && st.activeAiId !== 'none' ? st.activeAiId : null,
      quoteObj: st.latestQuote,
      pipDigits: st.pipDigits,
      openTrades: getOpenTrades(),
      isStale: health.stale,
      wsConnected: health.wsConnected
    });
    if (!res.ok) { notify(`⚠️ ${res.error}`); return; }

    st.trades.unshift(res.trade);
    recomputeLocalStats();
    scheduleRender();
    try {
      const saved = await apiFetch('/trades', { method: 'POST', body: JSON.stringify(res.trade) });
      if (saved.ok && saved.trade) {
        const idx = st.trades.findIndex((t) => t.id === res.trade.id);
        if (idx >= 0) st.trades[idx] = saved.trade;
      }
      notify(`✅ [SIMULADOR] ${direction} aberta em ${st.activePairName} @ ${fmtPrice(res.trade.entryPrice, st.pipDigits)}`);
    } catch (e) {
      notify(`⚠️ Trade local aberto (persistência pendente: ${e.message})`);
    }
  }

  async function confirmPendingRealTrade() {
    const p = st.pendingRealConfirm;
    if (!p || st.realBusy) return;
    st.realBusy = true;
    render();
    try {
      const exec = root.ForexDataEngine?.DerivExecutionProvider;
      if (!exec) throw new Error('DerivExecutionProvider indisponível.');
      const res = await exec.openTrade({
        symbol: p.symbol,
        direction: p.direction,
        stake: p.stake,
        duration: p.duration,
        durationUnit: p.durationUnit,
        currency: p.currency,
        confirmed: true
      });
      const nowIso = new Date().toISOString();
      const entry = Number(p.entryPrice || st.latestQuote?.price || st.candles[st.candles.length - 1]?.close || 1);
      const localTrade = {
        id: `fxtr_real_${res.contractId}`,
        executionMode: 'REAL',
        contractId: res.contractId,
        confirmedReal: true,
        symbol: p.symbol,
        pairName: p.pairName,
        direction: p.direction,
        sourceType: 'MANUAL',
        sourceName: `REAL Deriv #${res.contractId}`,
        strategyId: st.activeStrategyId || null,
        aiId: st.activeAiId && st.activeAiId !== 'none' ? st.activeAiId : null,
        timeframe: st.timeframe,
        volume: res.buyPrice,
        entryPrice: entry,
        exitPrice: null,
        bidAtEntry: st.latestQuote?.bid ?? null,
        askAtEntry: st.latestQuote?.ask ?? null,
        priceSource: 'DERIV_CONTRACT',
        slPrice: null,
        tpPrice: null,
        pnl: 0,
        outcome: 'OPEN',
        status: 'ABERTA',
        openedAt: nowIso,
        closedAt: null,
        durationSec: 0,
        notes: `${p.duration}${p.durationUnit} · ${res.longcode || `Payout est. $${res.payout.toFixed(2)}`}`
      };
      st.trades.unshift(localTrade);
      st.pendingRealConfirm = null;
      recomputeLocalStats();
      try {
        const saved = await apiFetch('/trades', { method: 'POST', body: JSON.stringify(localTrade) });
        if (saved.ok && saved.trade) {
          const idx = st.trades.findIndex((t) => t.id === localTrade.id);
          if (idx >= 0) st.trades[idx] = { ...saved.trade, contractId: res.contractId };
        }
      } catch (e) {
        console.warn('[Forex REAL] falha ao persistir no histórico:', e.message);
      }
      notify(`🚀 [REAL DERIV] ${p.direction} aberta! Contrato #${res.contractId} ($${res.buyPrice.toFixed(2)})`);
    } catch (e) {
      notify(`❌ Ordem REAL falhou: ${e.message}`);
    } finally {
      st.realBusy = false;
      render();
    }
  }

  async function closeTradeObject(trade, quoteObj, reason = 'MANUAL') {
    if (!trade || trade.status !== 'ABERTA') return;
    const isReal = String(trade.executionMode || '').toUpperCase() === 'REAL';
    let realSellPrice = null;
    if (isReal && (trade.contractId || String(trade.id || '').startsWith('fxtr_real_'))) {
      const cid = trade.contractId || String(trade.id).replace(/^fxtr_real_/, '');
      try {
        const sellRes = await root.ForexDataEngine.DerivExecutionProvider.closeTrade(cid);
        if (sellRes && Number.isFinite(Number(sellRes.sold_for))) {
          realSellPrice = Number(sellRes.sold_for);
        }
      } catch (e) {
        notify(`❌ Erro ao fechar contrato REAL #${cid}: ${e.message}`);
        return;
      }
    }

    const closed = st.sim.closeTrade(trade, quoteObj || st.latestQuote, st.pipDigits, reason);
    if (isReal && realSellPrice !== null) {
      closed.pnl = Number((realSellPrice - Number(trade.volume || 0)).toFixed(2));
      closed.outcome = closed.pnl > 0 ? 'WIN' : closed.pnl < 0 ? 'LOSS' : 'NEUTRO';
      closed.notes = `Venda antecipada REAL Deriv ($${realSellPrice.toFixed(2)})`;
    }
    const idx = st.trades.findIndex((t) => t.id === trade.id);
    if (idx >= 0) st.trades[idx] = closed;
    recomputeLocalStats();
    scheduleRender();
    try {
      await apiFetch(`/trades/${encodeURIComponent(closed.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          exitPrice: closed.exitPrice,
          pnl: closed.pnl,
          outcome: closed.outcome,
          status: closed.status,
          durationSec: closed.durationSec,
          closedAt: closed.closedAt,
          notes: closed.notes
        })
      });
    } catch (e) {
      console.warn('[Forex] falha PATCH trade:', e.message);
    }
    notify(`${closed.outcome === 'WIN' ? '🟢 WIN' : closed.outcome === 'LOSS' ? '🔴 LOSS' : '⚪ NEUTRO'} [${isReal ? 'REAL' : 'SIMULADOR'}] ${closed.pairName}: ${fmtMoney(closed.pnl)} (${reason})`);
  }

  async function runRobotsOnCandleClose(closedCandle) {
    const health = st.provider.getHealth();
    for (const rob of st.robots) {
      const rt = st.robotRuntime[rob.id] || (st.robotRuntime[rob.id] = { status: rob.status, lastNote: '', opsCount: 0 });
      if (rob.status !== 'A ANALISAR' && rob.status !== 'AGUARDANDO SINAL') continue;
      if (health.stale || !health.wsConnected) {
        rt.status = 'ERRO'; rt.lastNote = 'Feed desconectado/stale — pausado por proteção.'; continue;
      }
      if (Array.isArray(rob.pairs) && rob.pairs.length && !rob.pairs.includes(st.activeSymbol)) {
        rt.status = 'AGUARDANDO SINAL'; rt.lastNote = `Par ativo (${st.activePairName}) fora da lista do robô.`; continue;
      }
      if (st.trades.some((t) => t.status === 'ABERTA' && t.robotId === rob.id)) {
        rt.status = 'OPERAÇÃO ABERTA'; continue;
      }
      if (rt.opsCount >= Number(rob.maxOps || 10)) {
        rob.status = 'PAUSADO'; rt.status = 'PAUSADO'; rt.lastNote = `Limite de ${rob.maxOps} ops atingido.`; continue;
      }
      const strat = st.strategies.find((s) => s.id === rob.strategyId);
      const ev = strat
        ? root.ForexIndicators.evaluateStrategySignal(strat, { technical: st.technical, closedCandles: st.candles.slice(0, -1) })
        : st.technical;
      if (!ev || (ev.direction !== 'BUY' && ev.direction !== 'SELL')) {
        rt.status = 'AGUARDANDO SINAL'; rt.lastNote = ev?.reason || 'Sem confluência.'; continue;
      }
      const signalId = `rob_${rob.id}_${st.activeSymbol}_${closedCandle.epoch}`;
      rt.status = 'SINAL IDENTIFICADO';
      const opened = st.sim.openTrade({
        symbol: st.activeSymbol,
        pairName: st.activePairName,
        direction: ev.direction,
        volume: Number(rob.volume) || 1,
        slPips: Number(rob.slValue) || 0,
        tpPips: Number(rob.tpValue) || 0,
        timeframe: rob.timeframe || st.timeframe,
        sourceType: 'ROBÔ',
        sourceId: rob.id,
        sourceName: rob.name,
        strategyId: rob.strategyId || null,
        aiId: rob.aiId || null,
        robotId: rob.id,
        signalId,
        quoteObj: st.latestQuote,
        pipDigits: st.pipDigits,
        openTrades: getOpenTrades(),
        isStale: health.stale,
        wsConnected: health.wsConnected
      });
      if (opened.ok) {
        rt.opsCount += 1; rt.status = 'OPERAÇÃO ABERTA';
        rt.lastNote = `${ev.direction} @ ${fmtPrice(opened.trade.entryPrice, st.pipDigits)}`;
        st.trades.unshift(opened.trade);
        recomputeLocalStats();
        apiFetch('/trades', { method: 'POST', body: JSON.stringify(opened.trade) }).catch(() => {});
        notify(`🤖 Robô "${rob.name}" abriu ${ev.direction} (SIMULADOR) em ${st.activePairName}`);
      } else {
        rt.lastNote = opened.error;
      }
    }
    scheduleRender();
  }

  async function runActiveAiAnalysis() {
    if (!st.activeAiId || st.activeAiId === 'none') {
      notify('Selecione uma IA de Sinais no card FOREX AI SIGNAL primeiro.');
      return;
    }
    if (!st.technical) {
      notify('Aguarde candles reais para gerar o resumo técnico.');
      return;
    }
    st.aiAnalyzing = true;
    scheduleRender();
    try {
      const summary = root.ForexIndicators.buildCompactContextSummary({
        symbol: st.activeSymbol,
        pairName: st.activePairName,
        timeframe: st.timeframe,
        price: st.latestQuote?.price ?? st.candles[st.candles.length - 1]?.close,
        bid: st.latestQuote?.bid ?? null,
        ask: st.latestQuote?.ask ?? null,
        spread: st.latestQuote?.spread ?? null,
        pipDigits: st.pipDigits,
        technical: st.technical,
        openCandle: st.candles[st.candles.length - 1]
      });
      const res = await apiFetch(`/ai-profiles/${encodeURIComponent(st.activeAiId)}/analyze`, {
        method: 'POST',
        body: JSON.stringify({ contextSummary: summary })
      });
      if (res.ok && res.signal) {
        st.aiSignal = res.signal;
        st.signals.unshift(res.signal);
        recomputeAnalysis();
        notify(`🧠 Sinal IA (${res.signal.sourceName}): ${res.signal.direction} (${res.signal.confidence}%)`);
      }
    } catch (e) {
      notify(`⚠️ Erro IA Forex: ${e.message}`);
    } finally {
      st.aiAnalyzing = false;
      scheduleRender();
    }
  }

  function drawEcg() {
    const canvas = document.getElementById('fxEcgCanvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (canvas.width !== Math.round(rect.width) || canvas.height !== Math.round(rect.height)) {
      canvas.width = Math.round(rect.width);
      canvas.height = Math.round(rect.height);
    }
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#02060f';
    ctx.fillRect(0, 0, W, H);

    const h = st.provider.getHealth();
    const healthy = h.wsConnected && !h.stale;
    const degraded = h.wsConnected && h.stale;
    const color = healthy ? '#00f5a0' : degraded ? '#fbbf24' : '#ff4d6d';

    st.ecgPhase += healthy ? 3.2 : degraded ? 1.1 : 0;
    const mid = H / 2;
    ctx.strokeStyle = 'rgba(34,211,238,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(W, mid); ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.shadowColor = color;
    ctx.shadowBlur = healthy ? 10 : 3;
    ctx.beginPath();
    for (let x = 0; x < W; x++) {
      let y = mid;
      if (healthy) {
        const p = (x + st.ecgPhase) % 120;
        if (p > 42 && p < 48) y = mid - 7;
        else if (p >= 48 && p < 52) y = mid + 14;
        else if (p >= 52 && p < 57) y = mid - 30;
        else if (p >= 57 && p < 62) y = mid + 18;
        else if (p >= 66 && p < 76) y = mid - 8;
      } else if (degraded) {
        const p = (x + st.ecgPhase) % 150;
        if (p > 52 && p < 60) y = mid - 10 + Math.sin(x * 0.4) * 4;
      }
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  // ── HELPERS VISUAIS DAS 4 ALAs ────────────────────────────────────────────
  function buildLeverMetrics() {
    const curPrice = st.latestQuote?.price ?? st.candles[st.candles.length - 1]?.close ?? 0;
    const sup = st.sr?.nearestSupport || null;
    const res = st.sr?.nearestResistance || null;
    let pct = 50;
    let needleColor = '#22d3ee';
    if (sup && res && res.price > sup.price && curPrice > 0) {
      pct = Math.max(2, Math.min(98, ((curPrice - sup.price) / (res.price - sup.price)) * 100));
      needleColor = pct <= 22 ? '#00f5a0' : pct >= 78 ? '#ff4d6d' : '#fbbf24';
    } else if (sup && !res) {
      pct = 25; needleColor = '#00f5a0';
    } else if (res && !sup) {
      pct = 75; needleColor = '#ff4d6d';
    }
    return { curPrice, sup, res, pct, needleColor };
  }

  function buildMicroStripHtml() {
    const list = st.candleTicks.slice(-36);
    if (!list.length) {
      return `<div class="fx-muted" style="margin:auto;">A aguardar ticks reais do candle atual…</div>`;
    }
    const maxAbs = Math.max(...list.map((t) => Math.abs(t.delta)), Math.pow(10, -st.pipDigits) * 0.5);
    return list.map((t, i) => {
      const hPct = Math.max(14, Math.min(100, Math.round((Math.abs(t.delta) / maxAbs) * 100)));
      return `<div class="fx-mc-item" title="Tick #${i + 1}: ${fmtPrice(t.close, st.pipDigits)}">
        <div class="fx-mc-body ${t.dir}" style="height:${hPct}%"></div>
      </div>`;
    }).join('');
  }

  function getCandleTickCounts() {
    let up = 0, down = 0;
    for (const t of st.candleTicks) {
      if (t.dir === 'up') up++;
      else if (t.dir === 'down') down++;
    }
    return { up, down, total: st.candleTicks.length };
  }

  function buildWicksStageHtml() {
    const wk = st.wicks || { hasCandle: false, upperWickPips: 0, lowerWickPips: 0, bodyPips: 0, rangePips: 0, open: 0, price: 0, upperTrend: 'FLAT', lowerTrend: 'FLAT' };
    const maxRef = Math.max(1, wk.upperWickPips || 0, wk.lowerWickPips || 0, wk.bodyPips || 0);
    const upPct = Math.max(wk.upperWickPips > 0 ? 8 : 0, Math.min(100, Math.round(((wk.upperWickPips || 0) / maxRef) * 100)));
    const loPct = Math.max(wk.lowerWickPips > 0 ? 8 : 0, Math.min(100, Math.round(((wk.lowerWickPips || 0) / maxRef) * 100)));

    const totalRange = Math.max(wk.rangePips || 0, 0.01);
    const isUp = (wk.price || 0) >= (wk.open || 0);
    const wickH = Math.max(24, Math.min(76, 72));
    const upperRatio = Math.min(0.75, (wk.upperWickPips || 0) / totalRange);
    const bodyRatio = Math.max(0.08, Math.min(0.85, (wk.bodyPips || 0) / totalRange));
    const bodyTopPx = Math.round(upperRatio * wickH);
    const bodyHeightPx = Math.max(4, Math.round(bodyRatio * wickH));

    return `
      <div class="fx-wick-col">
        <div class="fx-wick-val fx-red" id="fxAla4Upper">${(wk.upperWickPips || 0).toFixed(2)}p ${wk.upperTrend === 'UP' ? '↑' : wk.upperTrend === 'DOWN' ? '↓' : ''}</div>
        <div class="fx-wick-track"><div id="fxAla4UpperBar" class="fx-wick-fill upper" style="height:${upPct}%"></div></div>
        <div class="fx-wick-lbl">Superior</div>
      </div>
      <div class="fx-mini-candle-box" title="Proporção real do candle atual">
        <div class="fx-mcandle-wick" style="height:${wickH}px;">
          <div id="fxAla4MiniBody" class="fx-mcandle-body" style="top:${Math.min(wickH - 6, bodyTopPx)}px;height:${bodyHeightPx}px;background:${isUp ? '#00f5a0' : '#ff4d6d'};box-shadow:0 0 8px ${isUp ? 'rgba(0,245,160,.65)' : 'rgba(255,77,109,.65)'};"></div>
        </div>
      </div>
      <div class="fx-wick-col">
        <div class="fx-wick-val fx-green" id="fxAla4Lower">${(wk.lowerWickPips || 0).toFixed(2)}p ${wk.lowerTrend === 'UP' ? '↑' : wk.lowerTrend === 'DOWN' ? '↓' : ''}</div>
        <div class="fx-wick-track"><div id="fxAla4LowerBar" class="fx-wick-fill lower" style="height:${loPct}%"></div></div>
        <div class="fx-wick-lbl">Inferior</div>
      </div>
    `;
  }

  function updateDynamicLiveDom() {
    if (st.activeTab === 'raiox') { drawEcg(); return; }
    if (st.activeTab !== 'terminal') return;
    const setText = (id, val, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = val;
      if (cls !== undefined) el.className = cls;
    };
    const q = st.latestQuote;
    if (q) {
      setText('fxLivePrice', fmtPrice(q.price, st.pipDigits));
      const pipV = root.ForexIndicators.pipValueFromDecimals(st.pipDigits);
      setText('fxLiveBidAsk', q.bid !== null && q.ask !== null
        ? `Bid ${fmtPrice(q.bid, st.pipDigits)} · Ask ${fmtPrice(q.ask, st.pipDigits)} · Spread ${((q.ask - q.bid) / pipV).toFixed(1)}p`
        : 'Bid/Ask indisponível neste tick (quote real)');
    }
    if (st.contractsInfo) {
      setText('fxContractsInfo', `${st.contractsInfo.count} (${(st.contractsInfo.categories || []).join(', ') || 'callput'})`);
    }
    const openManual = getOpenTradeForActiveSymbol();
    if (openManual) {
      const livePnl = openManual._floatingPnl || 0;
      setText('fxOpenPnlVal', `${fmtMoney(livePnl)} (${(openManual._floatingPips || 0).toFixed(1)} pips)`,
        `fx-v ${livePnl > 0 ? 'fx-green' : livePnl < 0 ? 'fx-red' : ''}`);
    }

    // ALA 1: Alavanca flutuante
    const lv = buildLeverMetrics();
    const needle = document.getElementById('fxLeverNeedle');
    if (needle) {
      needle.style.left = `${lv.pct.toFixed(1)}%`;
      needle.style.background = lv.needleColor;
      needle.style.boxShadow = `0 0 16px ${lv.needleColor}, 0 0 4px #fff`;
    }
    setText('fxLeverCurPrice', fmtPrice(lv.curPrice, st.pipDigits));
    setText('fxLeverSupPrice', lv.sup ? fmtPrice(lv.sup.price, st.pipDigits) : '—');
    setText('fxLeverResPrice', lv.res ? fmtPrice(lv.res.price, st.pipDigits) : '—');
    setText('fxAla1Prox', st.sr?.proximity || '—');
    setText('fxLeverMeta', lv.sup && lv.res
      ? `Dist Sup: ${lv.sup.distancePips}p (${lv.sup.touches}x)  |  Dist Res: ${lv.res.distancePips}p (${lv.res.touches}x)`
      : 'A mapear zonas de suporte e resistência reais...');

    // ALA 2: Pressão
    if (st.pressure) {
      setText('fxAla2Buy', `${st.pressure.buyPct}%`);
      setText('fxAla2Sell', `${st.pressure.sellPct}%`);
      setText('fxAla2Dom', `${st.pressure.dominant} (${st.pressure.intensity})`);
      setText('fxAla2Open', st.pressure.provisionalOpen ? `Candle aberto: ${st.pressure.provisionalOpen.buyPct}% C / ${st.pressure.provisionalOpen.sellPct}% V` : '—');
      const arc = document.getElementById('fxAla2Arc');
      if (arc) arc.setAttribute('stroke-dashoffset', String(100 - Math.max(0, Math.min(100, st.pressure.buyPct))));
      const arcTxt = document.getElementById('fxAla2ArcTxt');
      if (arcTxt) arcTxt.textContent = `${Math.round(st.pressure.buyPct)}%`;
    }

    // ALA 3: Micro-candles sequenciais em fila + contadores
    const strip = document.getElementById('fxMicroStrip');
    if (strip) {
      strip.innerHTML = buildMicroStripHtml();
      strip.scrollLeft = strip.scrollWidth;
    }
    const cnt = getCandleTickCounts();
    setText('fxMcUpCount', String(cnt.up));
    setText('fxMcDownCount', String(cnt.down));
    if (st.micro) {
      setText('fxAla3Forecast', `${st.micro.forecast} (${st.micro.confidence}%)`,
        `fx-v ${st.micro.forecast === 'SUBIR' ? 'fx-green' : st.micro.forecast === 'DESCER' ? 'fx-red' : 'fx-amber'}`);
    }

    // ALA 4: Duas sombras crescendo ao vivo
    const wkBox = document.getElementById('fxWicksStage');
    if (wkBox) wkBox.innerHTML = buildWicksStageHtml();
  }

  function scheduleRender() {
    if (st.renderScheduled) return;
    st.renderScheduled = true;
    requestAnimationFrame(() => {
      st.renderScheduled = false;
      render();
    });
  }

  // ── RENDER PRINCIPAL ──────────────────────────────────────────────────────
  function render() {
    const rootEl = document.getElementById('screen-forex');
    if (!rootEl) return;

    const h = st.provider.getHealth();
    const pairOpts = st.pairs.length
      ? st.pairs.map((p) => `<option value="${esc(p.symbol)}" ${p.symbol === st.activeSymbol ? 'selected' : ''}>${esc(p.pairName)} ${p.isOpen ? '🟢' : '🔴'} (${p.submarket === 'major_pairs' ? 'Major' : 'Minor'})</option>`).join('')
      : `<option value="${esc(st.activeSymbol)}">${esc(st.activePairName)} (a descobrir...)</option>`;

    rootEl.innerHTML = `
      <div class="fx-wrap">
        <div class="fx-topbar">
          <div class="fx-badges">
            <span class="fx-brand"><span class="fx-brand-orb"></span>FOREX AI TRADE</span>
            <div class="fx-mode-switch" title="Alternar entre Simulador e Execução REAL Deriv">
              <button type="button" class="fx-mode-btn sim ${st.executionMode !== 'REAL' ? 'active' : ''}" id="fxModeSimBtn">SIMULADOR</button>
              <button type="button" class="fx-mode-btn real ${st.executionMode === 'REAL' ? 'active' : ''}" id="fxModeRealBtn">REAL DERIV</button>
            </div>
            <span class="fx-badge ${h.wsConnected && !h.stale ? 'ok' : h.wsConnected ? 'sim' : 'err'}">${h.wsConnected && !h.stale ? '● LIVE' : h.wsConnected ? '● STALE' : '● OFFLINE'}</span>
            <span class="fx-muted">${esc(getActiveAccountLabel())}</span>
          </div>
          <div class="fx-controls">
            <select id="fxPairSelect" class="fx-select" title="Trocar par Forex">${pairOpts}</select>
            <button type="button" class="fx-btn fx-btn-ghost" id="fxRefreshPairsBtn">↻ Pares (${st.pairs.length})</button>
          </div>
        </div>

        <div class="fx-tabs">
          <button type="button" class="fx-tab ${st.activeTab === 'terminal' ? 'active' : ''}" data-fxtab="terminal">⚡ Terminal AI</button>
          <button type="button" class="fx-tab ${st.activeTab === 'raiox' ? 'active' : ''}" data-fxtab="raiox">🩺 Raio-X</button>
          <button type="button" class="fx-tab ${st.activeTab === 'ai-studio' ? 'active' : ''}" data-fxtab="ai-studio">🧠 AI Signal Studio (${st.aiProfiles.length})</button>
          <button type="button" class="fx-tab ${st.activeTab === 'strategy-studio' ? 'active' : ''}" data-fxtab="strategy-studio">🧩 Strategy Studio (${st.strategies.length})</button>
          <button type="button" class="fx-tab ${st.activeTab === 'robots' ? 'active' : ''}" data-fxtab="robots">🤖 Robôs (${st.robots.length})</button>
          <button type="button" class="fx-tab ${st.activeTab === 'stats' ? 'active' : ''}" data-fxtab="stats">📊 Estatísticas</button>
        </div>

        <div id="fxTabContent">
          ${st.activeTab === 'terminal' ? renderTerminalHtml(h) : ''}
          ${st.activeTab === 'raiox' ? renderRaioXHtml(h) : ''}
          ${st.activeTab === 'ai-studio' ? renderAiStudioHtml() : ''}
          ${st.activeTab === 'strategy-studio' ? renderStrategyStudioHtml() : ''}
          ${st.activeTab === 'robots' ? renderRobotsHtml() : ''}
          ${st.activeTab === 'stats' ? renderStatsHtml() : ''}
        </div>
      </div>
    `;

    bindEvents();
    if (st.activeTab === 'terminal') {
      const cv = document.getElementById('fxMainCanvas');
      if (cv && root.ForexChart) {
        if (st.chart) st.chart.destroy();
        st.chart = root.ForexChart.createForexChart(cv, { defaultVisible: 15 });
        st.chart.setData({ candles: st.candles, pipDigits: st.pipDigits, pairName: st.activePairName, timeframe: st.timeframe, sr: st.sr });
      }
      const strip = document.getElementById('fxMicroStrip');
      if (strip) strip.scrollLeft = strip.scrollWidth;
    } else if (st.activeTab === 'raiox') {
      drawEcg();
    }
    st.domRendered = true;
  }

  function renderResultsTableBlock(limit = 20) {
    const s = st.stats || { totalTrades: 0, openTrades: 0, wins: 0, losses: 0, winRate: 0, netPnl: 0, maxDrawdown: 0 };
    const rows = st.trades.slice(0, limit).map((t) => {
      const isReal = String(t.executionMode || '').toUpperCase() === 'REAL';
      return `
      <tr>
        <td>${esc(fmtTimeShort(t.openedAt))}</td>
        <td><span class="fx-badge ${isReal ? 'real' : 'sim'}">${isReal ? 'REAL' : 'SIM'}</span></td>
        <td>${esc(t.pairName || t.symbol)}</td>
        <td class="${t.direction === 'BUY' ? 'fx-green' : 'fx-red'}"><b>${esc(t.direction)}</b></td>
        <td>${esc(t.sourceName || t.sourceType)}</td>
        <td>${t.volume}</td>
        <td>${fmtPrice(t.entryPrice, st.pipDigits)}</td>
        <td>${t.exitPrice !== null ? fmtPrice(t.exitPrice, st.pipDigits) : '—'}</td>
        <td class="${(t.status === 'ABERTA' ? (t._floatingPnl || 0) : t.pnl) > 0 ? 'fx-green' : (t.status === 'ABERTA' ? (t._floatingPnl || 0) : t.pnl) < 0 ? 'fx-red' : ''}">${fmtMoney(t.status === 'ABERTA' ? (t._floatingPnl || 0) : t.pnl)}</td>
        <td><span class="fx-badge ${t.outcome === 'WIN' ? 'ok' : t.outcome === 'LOSS' ? 'err' : 'sim'}">${esc(t.status)}</span></td>
        <td>${t.status === 'ABERTA' ? `<button type="button" class="fx-tf-btn" data-fx-close-tr="${esc(t.id)}">Fechar</button>` : `${t.durationSec || 0}s`}</td>
      </tr>
    `;
    }).join('') || `<tr><td colspan="11" style="text-align:center;color:#7f98b8;padding:16px;">Sem operações registadas ainda.</td></tr>`;

    return `
      <div class="fx-grid4" style="margin-bottom:10px;">
        <div class="fx-stat"><div class="lbl">Fechadas / Abertas</div><div class="val">${s.totalTrades} / ${s.openTrades}</div></div>
        <div class="fx-stat"><div class="lbl">Win Rate</div><div class="val fx-cyan">${s.winRate}% <small style="font-size:11px;">(${s.wins}W/${s.losses}L)</small></div></div>
        <div class="fx-stat"><div class="lbl">Resultado Líquido</div><div class="val ${s.netPnl >= 0 ? 'fx-green' : 'fx-red'}">${fmtMoney(s.netPnl)}</div></div>
        <div class="fx-stat"><div class="lbl">Max Drawdown</div><div class="val fx-amber">$${Number(s.maxDrawdown || 0).toFixed(2)}</div></div>
      </div>
      <div class="fx-table-wrap">
        <table class="fx-table">
          <thead><tr><th>Hora</th><th>Modo</th><th>Par</th><th>Dir</th><th>Origem</th><th>Vol/$</th><th>Entrada</th><th>Saída</th><th>PnL</th><th>Estado</th><th>Ação</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderTerminalHtml(h) {
    const tfs = root.ForexDataEngine.TIMEFRAMES.map((t) =>
      `<button type="button" class="fx-tf-btn ${t.id === st.timeframe ? 'active' : ''}" data-fxtf="${t.id}" title="${t.tickAggregated ? 'Agregado de ticks reais' : 'Candles oficiais Deriv'}">${t.label}</button>`
    ).join('');
    const sig = getDisplayedSignal();
    const sigCls = sig.direction === 'BUY' ? 'buy' : sig.direction === 'SELL' ? 'sell' : 'neutro';
    const plan = buildEntryPlan(sig);
    const openManual = getOpenTradeForActiveSymbol();
    const pr = st.pressure || { buyPct: 50, sellPct: 50, dominant: '—', intensity: '—', samplesClosed: 0 };
    const mc = st.micro || { forecast: 'NEUTRO', confidence: 0 };
    const th = st.twoHalfPred;
    const lv = buildLeverMetrics();
    const cnt = getCandleTickCounts();

    const dashOffset = 100 - Math.max(0, Math.min(100, pr.buyPct));
    const stratOpts = `<option value="">Nenhuma (apenas manual/técnico)</option>` +
      st.strategies.map((s) => `<option value="${esc(s.id)}" ${s.id === st.activeStrategyId ? 'selected' : ''}>${esc(s.name)} (${esc(s.mode)})</option>`).join('');
    const aiOpts = `<option value="" ${!st.activeAiId ? 'selected' : ''}>Motor Técnico Kaizén</option>
      <option value="none" ${st.activeAiId === 'none' ? 'selected' : ''}>Desativado</option>` +
      st.aiProfiles.map((a) => `<option value="${esc(a.id)}" ${a.id === st.activeAiId ? 'selected' : ''}>IA: ${esc(a.name)}</option>`).join('');

    const curPrice = st.latestQuote?.price ?? st.candles[st.candles.length - 1]?.close;
    const pipV = root.ForexIndicators ? root.ForexIndicators.pipValueFromDecimals(st.pipDigits) : 0.0001;
    const bidAskTxt = st.latestQuote && st.latestQuote.bid !== null && st.latestQuote.ask !== null
      ? `Bid ${fmtPrice(st.latestQuote.bid, st.pipDigits)} · Ask ${fmtPrice(st.latestQuote.ask, st.pipDigits)} · Spread ${((st.latestQuote.ask - st.latestQuote.bid) / pipV).toFixed(1)}p`
      : 'Aguardando Bid/Ask real da Deriv';
    const valPerPip = Number(st.volume || 1) * 0.1;
    const estTpUsd = (Number(st.tpPips || 0) * valPerPip).toFixed(2);
    const estSlUsd = (Number(st.slPips || 0) * valPerPip).toFixed(2);

    return `
      <div class="fx-main-grid ${st.chartExpanded ? 'expanded' : ''}">
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="fx-panel">
            <div class="fx-tf-row">
              <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">${tfs}</div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="fx-tf-btn" id="fxToggleSrBtn">S/R</button>
                <button type="button" class="fx-tf-btn" id="fxToggleEmaBtn">EMA</button>
                <button type="button" class="fx-tf-btn" id="fxZoomInBtn">+</button>
                <button type="button" class="fx-tf-btn" id="fxZoomOutBtn">−</button>
                <button type="button" class="fx-tf-btn" id="fxResetZoomBtn">Reset</button>
                <button type="button" class="fx-tf-btn" id="fxExpandChartBtn">${st.chartExpanded ? '⤡ Reduzir' : '⤢ Expandir'}</button>
              </div>
            </div>
            <div class="fx-chart-box">
              <canvas id="fxMainCanvas"></canvas>
              ${st.loadingPair ? `<div class="fx-chart-overlay">A sincronizar ${esc(st.activePairName)} (${esc(st.timeframe)}) com a Deriv…</div>` : ''}
              ${!st.loadingPair && st.loadError ? `<div class="fx-chart-overlay" style="color:#ff4d6d;">${esc(st.loadError)}</div>` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:8px;font-size:11px;color:#8aa4c7;">
              <span>Live: <b id="fxLivePrice" class="fx-cyan">${fmtPrice(curPrice, st.pipDigits)}</b> · <span id="fxLiveBidAsk">${esc(bidAskTxt)}</span></span>
              <span>Contratos: <b id="fxContractsInfo">${st.contractsInfo ? `${st.contractsInfo.count} (${esc((st.contractsInfo.categories || []).join(', ') || 'callput')})` : 'a consultar...'}</b></span>
            </div>
          </div>

          <div class="fx-panel">
            <h3>
              <span>4 ALAs de Análise Neural em Tempo Real</span>
              <button type="button" class="fx-tf-btn" id="fxToggleAlasBtn">${st.collapsed.alas ? 'Mostrar' : 'Ocultar'}</button>
            </h3>
            ${st.collapsed.alas ? '' : `
            <div class="fx-alas-grid">
              <!-- ALA 1: ALAVANCA FLUTUANTE SUPORTE ↔ RESISTÊNCIA -->
              <div class="fx-ala">
                <div class="fx-ala-title"><span>ALA 1 · Alavanca Suporte ↔ Resistência</span><span id="fxAla1Prox" class="fx-amber">${esc(st.sr?.proximity || '—')}</span></div>
                <div class="fx-lever-wrap">
                  <div class="fx-lever-ends">
                    <div class="fx-lever-end"><small class="fx-green">SUPORTE</small><b class="fx-green" id="fxLeverSupPrice">${lv.sup ? fmtPrice(lv.sup.price, st.pipDigits) : '—'}</b></div>
                    <div class="fx-lever-end right"><small class="fx-red">RESISTÊNCIA</small><b class="fx-red" id="fxLeverResPrice">${lv.res ? fmtPrice(lv.res.price, st.pipDigits) : '—'}</b></div>
                  </div>
                  <div class="fx-lever-track">
                    <div class="fx-lever-fulcrum"></div>
                    <div id="fxLeverNeedle" class="fx-lever-needle" style="left:${lv.pct.toFixed(1)}%;background:${lv.needleColor};box-shadow:0 0 16px ${lv.needleColor},0 0 4px #fff;">
                      <span id="fxLeverCurPrice" class="fx-lever-needle-price">${fmtPrice(lv.curPrice, st.pipDigits)}</span>
                    </div>
                  </div>
                  <div class="fx-lever-meta" id="fxLeverMeta">${lv.sup && lv.res ? `Dist Sup: ${lv.sup.distancePips}p (${lv.sup.touches}x)  |  Dist Res: ${lv.res.distancePips}p (${lv.res.touches}x)` : 'A mapear zonas S/R reais...'}</div>
                </div>
              </div>

              <!-- ALA 2: PRESSÃO DO MERCADO (mantida + visual moderno) -->
              <div class="fx-ala">
                <div class="fx-ala-title">
                  <span>ALA 2 · Pressão Estimada</span>
                  <select id="fxPressureWin" class="fx-select" style="padding:2px 6px;font-size:10px;">
                    ${[5, 10, 20, 30].map((w) => `<option value="${w}" ${w === st.pressureWindow ? 'selected' : ''}>${w} candles</option>`).join('')}
                  </select>
                </div>
                <div style="display:flex;align-items:center;gap:12px;">
                  <svg width="68" height="68" viewBox="0 0 36 36" style="flex-shrink:0;">
                    <circle cx="18" cy="18" r="15.9" fill="none" stroke="#ff4d6d" stroke-width="3.6" opacity="0.72"></circle>
                    <circle id="fxAla2Arc" cx="18" cy="18" r="15.9" fill="none" stroke="#00f5a0" stroke-width="3.6" stroke-dasharray="100" stroke-dashoffset="${dashOffset}" transform="rotate(-90 18 18)"></circle>
                    <text id="fxAla2ArcTxt" x="18" y="21" text-anchor="middle" fill="#e9f2ff" font-size="8" font-weight="800">${Math.round(pr.buyPct)}%</text>
                  </svg>
                  <div style="flex:1;">
                    <div class="fx-kv"><span class="fx-k">Compradora</span><span class="fx-v fx-green" id="fxAla2Buy">${pr.buyPct}%</span></div>
                    <div class="fx-kv"><span class="fx-k">Vendedora</span><span class="fx-v fx-red" id="fxAla2Sell">${pr.sellPct}%</span></div>
                    <div class="fx-kv"><span class="fx-k">Dominante</span><span class="fx-v" id="fxAla2Dom">${esc(pr.dominant)} (${esc(pr.intensity)})</span></div>
                  </div>
                </div>
                <div class="fx-muted" id="fxAla2Open" style="margin-top:4px;">${pr.provisionalOpen ? `Candle aberto: ${pr.provisionalOpen.buyPct}% C / ${pr.provisionalOpen.sellPct}% V` : 'Estimada por ação de preço'}</div>
              </div>

              <!-- ALA 3: MICRO-CANDLES SEQUENCIAIS EM FILA (reais por tick do candle atual!) -->
              <div class="fx-ala">
                <div class="fx-ala-title">
                  <span>ALA 3 · Micro-Candles (${esc(st.timeframe)})</span>
                  <span id="fxAla3Forecast" class="fx-v ${mc.forecast === 'SUBIR' ? 'fx-green' : mc.forecast === 'DESCER' ? 'fx-red' : 'fx-amber'}">${esc(mc.forecast)} (${mc.confidence}%)</span>
                </div>
                <div class="fx-micro-layout">
                  <div id="fxMicroStrip" class="fx-micro-strip">${buildMicroStripHtml()}</div>
                  <div class="fx-micro-side">
                    <div class="fx-mc-counter up"><b id="fxMcUpCount">${cnt.up}</b><span>VERDES (C)</span></div>
                    <div class="fx-mc-counter down"><b id="fxMcDownCount">${cnt.down}</b><span>VERMELHOS (V)</span></div>
                  </div>
                </div>
              </div>

              <!-- ALA 4: DUAS SOMBRAS CRESCENDO AO VIVO (sem descrição textual longa!) -->
              <div class="fx-ala">
                <div class="fx-ala-title">
                  <span>ALA 4 · Sombras em Formação</span>
                  <span class="fx-badge violet">TEMPO REAL</span>
                </div>
                <div id="fxWicksStage" class="fx-wicks-stage">${buildWicksStageHtml()}</div>
              </div>
            </div>
            `}
          </div>

        </div>

        <!-- COLUNA LATERAL DIREITA -->
        <div style="display:flex;flex-direction:column;gap:12px;">
          <!-- CARD PREMIUM FOREX AI SIGNAL COM SUGESTÃO COMPLETA DE ENTRADA -->
          <div class="fx-sig-card">
            <div class="fx-sig-scan"></div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;position:relative;z-index:2;">
              <span style="font-size:11px;font-weight:900;letter-spacing:.08em;color:#22d3ee;">FOREX AI SIGNAL</span>
              <div style="display:flex;gap:5px;align-items:center;">
                <button type="button" class="fx-voice-btn ${st.voiceSpeaking ? 'speaking' : ''}" id="fxSpeakSigBtn" title="Ler sinal e plano em voz alta">${st.voiceSpeaking ? '⏹' : '🔊'}</button>
                <span class="fx-badge ${sig.sourceType === 'IA' ? 'violet' : sig.sourceType === 'ESTRATÉGIA' ? 'ok' : 'real'}">${esc(sig.sourceType)}</span>
              </div>
            </div>
            <div class="fx-sig-core-wrap">
              <div class="fx-orbit"></div>
              <div class="fx-orbit o2"></div>
              <div class="fx-orbit o3"></div>
              <div class="fx-core ${sigCls}">
                <span>${esc(sig.direction)}</span>
                <small style="font-size:10px;opacity:.9;">${sig.confidence}%</small>
              </div>
            </div>
            <div style="font-size:11.5px;color:#d6e8ff;font-weight:800;position:relative;z-index:2;">${esc(st.activePairName)} · ${esc(st.timeframe)} · ${esc(sig.sourceName)}</div>
            <div class="fx-muted" style="margin:4px 0 6px;position:relative;z-index:2;">${esc(sig.reason)}</div>

            <!-- SUGESTÃO DE ENTRADA COMPLETA -->
            <div class="fx-plan-box" style="position:relative;z-index:2;">
              <div class="fx-plan-title">Sugestão de Entrada &amp; Plano</div>
              <div class="fx-kv"><span class="fx-k">Ação</span><span class="fx-v ${sig.direction === 'BUY' ? 'fx-green' : sig.direction === 'SELL' ? 'fx-red' : 'fx-amber'}">${esc(plan.action)}</span></div>
              <div class="fx-kv"><span class="fx-k">Entrada Sug.</span><span class="fx-v">${plan.entryPrice ? fmtPrice(plan.entryPrice, st.pipDigits) : '—'}</span></div>
              <div class="fx-kv"><span class="fx-k">Alvo Lucro (TP)</span><span class="fx-v fx-green">${plan.tpPrice ? `${fmtPrice(plan.tpPrice, st.pipDigits)} (+${plan.tpPips}p · +$${plan.targetUsd})` : '—'}</span></div>
              <div class="fx-kv"><span class="fx-k">Sair / Stop (SL)</span><span class="fx-v fx-red">${plan.slPrice ? `${fmtPrice(plan.slPrice, st.pipDigits)} (-${plan.slPips}p · -$${plan.riskUsd})` : '—'}</span></div>
              <div class="fx-kv"><span class="fx-k">Risco : Retorno</span><span class="fx-v fx-cyan">1 : ${esc(plan.rr)}</span></div>
              <div class="fx-muted" style="margin-top:4px;font-size:10px;">Saída: ${esc(plan.exitCondition)}</div>
            </div>

            ${th ? `
            <div class="fx-halves" style="position:relative;z-index:2;">
              <div class="fx-half ${th.activeHalf === 1 ? 'active' : ''}">
                <div style="color:#88a2c4;font-size:9.5px;">1ª Metade (${esc(th.firstHalfLabel)})</div>
                <b class="${th.firstHalfBias === 'BUY' ? 'fx-green' : th.firstHalfBias === 'SELL' ? 'fx-red' : 'fx-amber'}">${esc(th.firstHalfBias)}</b>
              </div>
              <div class="fx-half ${th.activeHalf === 2 ? 'active' : ''}">
                <div style="color:#88a2c4;font-size:9.5px;">2ª Metade (${esc(th.secondHalfLabel)})</div>
                <b class="${th.secondHalfBias === 'BUY' ? 'fx-green' : th.secondHalfBias === 'SELL' ? 'fx-red' : 'fx-amber'}">${esc(th.secondHalfBias)}</b>
              </div>
            </div>
            <div class="fx-muted" style="margin-top:4px;position:relative;z-index:2;">${esc(th.status)} · ${th.remainingSec}s restantes</div>` : ''}

            <div style="display:flex;gap:6px;margin-top:10px;align-items:center;position:relative;z-index:2;">
              <select id="fxSignalSourceSel" class="fx-select" style="flex:1;font-size:11px;">${aiOpts}</select>
              <button type="button" class="fx-btn fx-btn-violet" id="fxRunAiSigBtn" ${!st.activeAiId || st.activeAiId === 'none' || st.aiAnalyzing ? 'disabled' : ''}>${st.aiAnalyzing ? '⏳' : '✨ Gerar'}</button>
            </div>
          </div>

          <!-- CARD COMPACTO DE PARÂMETROS + STAKE ($) (não altera estratégia/robô/IA!) -->
          <div class="fx-panel">
            <h3><span>Parâmetros de Entrada</span><span class="fx-badge ${st.executionMode === 'REAL' ? 'real' : 'sim'}">${st.executionMode === 'REAL' ? 'REAL' : 'SIM'}</span></h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <label class="fx-field">Estratégia Forex (referência visual)
                <select id="fxActiveStratSel" class="fx-select">${stratOpts}</select>
              </label>
              <label class="fx-field">Stake ($) — risco alvo manual
                <input id="fxStakeInput" class="fx-input" type="number" min="0.5" step="0.5" value="${st.stakeUsd}">
                <div class="fx-stake-chips">
                  ${[1, 5, 10, 25, 50].map((v) => `<button type="button" class="fx-chip ${Number(st.stakeUsd) === v ? 'active' : ''}" data-fx-stake="${v}">$${v}</button>`).join('')}
                </div>
              </label>
              ${st.executionMode === 'REAL' ? `
              <label class="fx-field">Duração Contrato Forex (Opções Deriv · mín. 1 dia)
                <select id="fxRealDurationSel" class="fx-select">
                  ${[1, 2, 5, 7].map((d) => `<option value="${d}" ${Number(st.realDuration) === d ? 'selected' : ''}>${d} dia(s) (${d}d)</option>`).join('')}
                </select>
              </label>` : ''}
              <div class="fx-grid3">
                <label class="fx-field">SL (pips)<input id="fxSlInput" class="fx-input" type="number" min="1" step="1" value="${st.slPips}"></label>
                <label class="fx-field">TP (pips)<input id="fxTpInput" class="fx-input" type="number" min="1" step="1" value="${st.tpPips}"></label>
                <label class="fx-field">Volume<input id="fxVolInput" class="fx-input" type="number" min="0.1" step="0.1" value="${st.volume}"></label>
              </div>
              <div class="fx-muted" id="fxParamEst">Estimativa: <span class="fx-green">+$${estTpUsd}</span> / <span class="fx-red">-$${estSlUsd}</span> · $${valPerPip.toFixed(2)}/pip · não altera estratégia nem robôs.</div>
            </div>
          </div>

          <!-- OPERAÇÃO MANUAL -->
          <div class="fx-panel">
            <h3><span>Execução Manual (${esc(st.activePairName)})</span><span class="fx-badge ${st.executionMode === 'REAL' ? 'real' : 'sim'}">${st.executionMode === 'REAL' ? 'REAL DERIV' : 'SIMULADOR'}</span></h3>
            ${openManual ? `
              <div class="fx-kv"><span class="fx-k">Posição (${esc(openManual.executionMode || 'SIMULADOR')})</span><span class="fx-v ${openManual.direction === 'BUY' ? 'fx-green' : 'fx-red'}">${esc(openManual.direction)} · ${openManual.executionMode === 'REAL' ? '$' : 'Vol '}${openManual.volume}</span></div>
              <div class="fx-kv"><span class="fx-k">Entrada (${esc(openManual.priceSource)})</span><span class="fx-v">${fmtPrice(openManual.entryPrice, st.pipDigits)}</span></div>
              <div class="fx-kv"><span class="fx-k">SL / TP</span><span class="fx-v">${openManual.slPrice ?? '—'} / ${openManual.tpPrice ?? '—'}</span></div>
              <div class="fx-kv"><span class="fx-k">P/L Flutuante</span><span class="fx-v" id="fxOpenPnlVal">${fmtMoney(openManual._floatingPnl || 0)}</span></div>
              <button type="button" class="fx-btn fx-btn-exit" id="fxExitTradeBtn" style="margin-top:10px;">${openManual.executionMode === 'REAL' ? 'VENDER / FECHAR CONTRATO REAL' : 'SAIR DA OPERAÇÃO'}</button>
            ` : st.pendingRealConfirm ? `
              <div class="fx-real-confirm">
                <b class="fx-amber" style="font-size:11.5px;">⚠️ Confirmar Ordem REAL Deriv</b>
                <div class="fx-kv"><span class="fx-k">Conta</span><span class="fx-v">${esc(st.pendingRealConfirm.accountId)} (${esc(st.pendingRealConfirm.accountType)})</span></div>
                <div class="fx-kv"><span class="fx-k">Saldo</span><span class="fx-v fx-cyan">${Number(st.pendingRealConfirm.balance || 0).toFixed(2)} ${esc(st.pendingRealConfirm.currency)}</span></div>
                <div class="fx-kv"><span class="fx-k">Par / Tipo</span><span class="fx-v ${st.pendingRealConfirm.direction === 'BUY' ? 'fx-green' : 'fx-red'}">${esc(st.pendingRealConfirm.pairName)} · ${st.pendingRealConfirm.direction === 'BUY' ? 'CALL (COMPRA)' : 'PUT (VENDA)'}</span></div>
                <div class="fx-kv"><span class="fx-k">Stake / Duração</span><span class="fx-v">$${st.pendingRealConfirm.stake.toFixed(2)} · ${st.pendingRealConfirm.duration}${esc(st.pendingRealConfirm.durationUnit)}</span></div>
                <div style="display:flex;gap:6px;margin-top:4px;">
                  <button type="button" class="fx-btn fx-btn-buy" id="fxConfirmRealBtn" ${st.realBusy ? 'disabled' : ''}>${st.realBusy ? '⏳ A enviar...' : '✅ Confirmar Ordem'}</button>
                  <button type="button" class="fx-btn fx-btn-ghost" id="fxCancelRealBtn" ${st.realBusy ? 'disabled' : ''}>Cancelar</button>
                </div>
              </div>
            ` : `
              <div style="display:flex;gap:8px;margin-top:4px;">
                <button type="button" class="fx-btn fx-btn-buy" id="fxBuyBtn">▲ COMPRA${st.executionMode === 'REAL' ? ' (CALL)' : ''}</button>
                <button type="button" class="fx-btn fx-btn-sell" id="fxSellBtn">▼ VENDA${st.executionMode === 'REAL' ? ' (PUT)' : ''}</button>
              </div>
              <div class="fx-muted" style="margin-top:8px;">${st.executionMode === 'REAL' ? 'Envia ordem REAL CALL/PUT via gateway Deriv com confirmação prévia obrigatória.' : 'BUY entra Ask / fecha Bid · SELL entra Bid / fecha Ask. Alterne para REAL DERIV no topo para operar ao vivo.'}</div>
            `}
          </div>
        </div>
      </div>

      <!-- RESULTADOS & HISTÓRICO NO FIM DA PÁGINA (LARGURA TOTAL) -->
      <div class="fx-panel fx-history-bottom">
        <h3>
          <span>Resultados &amp; Histórico em Tempo Real (${st.executionMode === 'REAL' ? 'SIM + REAL' : 'SIMULADOR'})</span>
          <button type="button" class="fx-tf-btn" data-fxtab="stats">Ver Estatísticas Completas →</button>
        </h3>
        ${renderResultsTableBlock(15)}
      </div>
    `;
  }

  // ── NOVA ABA DEDICADA: RAIO-X TÉCNICO ─────────────────────────────────────
  function renderRaioXHtml(h) {
    const feedLed = h.wsConnected && !h.stale ? 'green' : h.wsConnected ? 'orange' : 'red';
    const latLed = h.latencyMs === null ? 'orange' : h.latencyMs < 600 ? 'green' : h.latencyMs < 1500 ? 'orange' : 'red';
    const candleLed = st.candles.length >= 22 ? 'green' : st.candles.length > 0 ? 'orange' : 'red';
    return `
      <div class="fx-raiox">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;color:#00f5a0;font-size:13px;">🩺 RAIO-X Técnico do Motor Forex (Saúde Real em Tempo Real)</h3>
          <div style="display:flex;gap:8px;align-items:center;">
            <span class="fx-muted">Stream: <b>${esc(h.wsSource)}</b> · ${h.tickRatePerSec} ticks/s</span>
            <button type="button" class="fx-btn fx-btn-cyan" id="fxRaioxReconnectBtn">↻ Testar / Reconectar Feed</button>
          </div>
        </div>
        <canvas id="fxEcgCanvas" class="fx-ecg"></canvas>
        <div class="fx-health-dots">
          <div class="fx-hdot"><span class="fx-dot-led ${feedLed}"></span>Feed Deriv: <b>${h.stale ? 'STALE' : 'OK'}</b></div>
          <div class="fx-hdot"><span class="fx-dot-led ${h.wsConnected ? 'green' : 'red'}"></span>WS: <b>${esc(h.wsState)}</b></div>
          <div class="fx-hdot"><span class="fx-dot-led ${latLed}"></span>Latência: <b>${h.latencyMs !== null ? h.latencyMs + 'ms' : '—'}</b></div>
          <div class="fx-hdot"><span class="fx-dot-led ${h.stale ? 'orange' : 'green'}"></span>Tick Rate: <b>${h.tickRatePerSec}/s</b></div>
          <div class="fx-hdot"><span class="fx-dot-led ${candleLed}"></span>Candles: <b>${st.candles.length}</b></div>
          <div class="fx-hdot"><span class="fx-dot-led ${st.technical ? 'green' : 'orange'}"></span>4 ALAs: <b>${st.technical ? 'ATIVAS' : 'AGUARDA'}</b></div>
          <div class="fx-hdot"><span class="fx-dot-led ${st.activeStrategyId ? 'green' : 'orange'}"></span>Estratégia: <b>${st.activeStrategyId ? 'ATIVA' : 'Manual'}</b></div>
          <div class="fx-hdot"><span class="fx-dot-led ${st.aiAnalyzing ? 'orange' : 'green'}"></span>Sinal IA: <b>${st.aiAnalyzing ? 'A PROCESSAR' : 'PRONTO'}</b></div>
        </div>
        <div class="fx-grid3" style="margin-top:12px;">
          <div class="fx-stat"><div class="lbl">Símbolo Subscrito</div><div class="val fx-cyan" style="font-size:15px;">${esc((h.subscribedSymbols || []).join(', ') || 'Nenhum')}</div></div>
          <div class="fx-stat"><div class="lbl">Idade do Último Tick</div><div class="val" style="font-size:15px;">${h.tickAgeMs !== null ? (h.tickAgeMs / 1000).toFixed(1) + 's' : '—'}</div></div>
          <div class="fx-stat"><div class="lbl">Erros de Rede</div><div class="val ${h.errorCount ? 'fx-amber' : 'fx-green'}" style="font-size:15px;">${h.errorCount}</div></div>
        </div>
        ${h.lastError ? `<div class="fx-muted" style="margin-top:10px;color:#ff6b86;">Último aviso: ${esc(h.lastError)}</div>` : ''}
      </div>
    `;
  }

  // ── AI SIGNAL STUDIO (IDÊNTICO AO STRATEGY STUDIO + IA LIVRE!) ────────────
  function renderAiStudioHtml() {
    const cards = st.aiProfiles.map((a) => `
      <div class="fx-item-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <b>${esc(a.name)}</b>
          <span class="fx-badge violet">${esc(a.specialty)}</span>
        </div>
        <div class="fx-muted">${esc(a.description || a.objective || 'Agente gerador de sinais.')}</div>
        <div class="fx-muted">Indicadores: ${esc((a.indicators || []).join(', ') || 'Livres')} · Modelo: <b>${esc(a.provider || 'Router')}/${esc(a.model || 'auto')}</b></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="fx-btn fx-btn-cyan" data-fx-use-ai="${esc(a.id)}">${st.activeAiId === a.id ? '✓ Ativa no Terminal' : 'Ativar no Terminal'}</button>
          <button type="button" class="fx-btn fx-btn-danger" data-fx-del-ai="${esc(a.id)}">Apagar</button>
        </div>
      </div>
    `).join('') || `<div class="fx-muted">Nenhuma IA de Sinais criada ainda. Use o criador manual ou o gerador livre por IA.</div>`;

    const preview = st.aiProfilePreview ? `
      <div class="fx-item-card" style="border-color:#00f5a0;margin-top:10px;">
        <b class="fx-green">Pré-visualização IA de Sinais: ${esc(st.aiProfilePreview.name)}</b>
        <div class="fx-muted">${esc(st.aiProfilePreview.description || '')}</div>
        <div class="fx-muted">Objetivo: ${esc(st.aiProfilePreview.objective || '')}</div>
        <div class="fx-muted">Indicadores: ${esc((st.aiProfilePreview.indicators || []).join(', '))}</div>
        <div class="fx-muted">Regras: ${esc(st.aiProfilePreview.rulesText || '')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="fx-btn fx-btn-buy" id="fxApproveAiProfBtn">✅ Aprovar e Guardar IA de Sinais</button>
          <button type="button" class="fx-voice-btn ${st.voiceSpeaking ? 'speaking' : ''}" data-fx-speak-id="aiProfPreview">${st.voiceSpeaking ? '⏹ Parar voz' : '🔊 Ler'}</button>
          <button type="button" class="fx-btn fx-btn-ghost" id="fxDiscardAiProfBtn">Descartar</button>
        </div>
      </div>
    ` : '';

    return `
      <div class="fx-grid2">
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="fx-panel">
            <h3><span>Criar IA de Sinais (Simples / Profissional)</span><span class="fx-badge violet">SÓ SINAIS</span></h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div class="fx-grid2">
                <label class="fx-field">Nome da IA<input id="fxAiName" class="fx-input" placeholder="Ex.: Neural Scalper EUR/USD"></label>
                <label class="fx-field">Especialidade
                  <select id="fxAiSpec" class="fx-select">
                    <option value="hybrid">Híbrida / Livre</option>
                    <option value="trend">Tendência</option>
                    <option value="reversal">Reversão</option>
                    <option value="sr">Suporte &amp; Resistência</option>
                    <option value="momentum">Momentum / Ticks</option>
                    <option value="candles">Candles / Sombras</option>
                  </select>
                </label>
              </div>
              <div class="fx-grid3">
                <label class="fx-field">Candles Consec.<input id="fxAiStreak" class="fx-input" type="number" min="0" value="0"></label>
                <label class="fx-field">Ação<select id="fxAiStreakAct" class="fx-select"><option value="continuation">Continuação</option><option value="reversal">Reversão</option></select></label>
                <label class="fx-field">Pressão mín. (%)<input id="fxAiPress" class="fx-input" type="number" min="50" max="95" value="55"></label>
              </div>
              <div class="fx-grid3">
                <label class="fx-field">RSI Sobrevenda<input id="fxAiRsiOs" class="fx-input" type="number" min="5" max="49" value="30"></label>
                <label class="fx-field">RSI Sobrecompra<input id="fxAiRsiOb" class="fx-input" type="number" min="51" max="95" value="70"></label>
                <label class="fx-field">Fornecedor (opc.)
                  <select id="fxAiProv" class="fx-select">
                    <option value="">Router Auto</option><option value="groq">Groq</option>
                    <option value="openrouter">OpenRouter</option><option value="gemini">Gemini</option><option value="huggingface">Hugging Face</option>
                  </select>
                </label>
              </div>
              <label class="fx-field">
                <span style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                  <span>Regras Livres &amp; Cálculos (sem limite de análise)</span>
                  <span class="fx-voice-bar">
                    <button type="button" class="fx-voice-btn ${st.voiceRecordingTarget === 'fxAiRules' ? 'recording' : ''}" data-fx-dictate="fxAiRules">${st.voiceRecordingTarget === 'fxAiRules' ? '⏹ Parar ditado' : '🎙️ Ditar'}</button>
                    <button type="button" class="fx-voice-btn ${st.voiceSpeaking ? 'speaking' : ''}" data-fx-speak-id="fxAiRules">${st.voiceSpeaking ? '⏹ Parar voz' : '🔊 Ler'}</button>
                  </span>
                </span>
                <textarea id="fxAiRules" class="fx-textarea" rows="3" placeholder="Descreva ou dite por voz qualquer lógica, combinação de indicadores, análise de sombras/ticks ou condição de NEUTRO..."></textarea>
              </label>
              <button type="button" class="fx-btn fx-btn-buy" id="fxSaveAiBtn">Guardar IA de Sinais</button>
            </div>
          </div>

          <div class="fx-panel">
            <h3>
              <span>Gerador Livre com IA (KAIZÉN MULTI-AI)</span>
              <span class="fx-voice-bar">
                <button type="button" class="fx-voice-btn ${st.voiceRecordingTarget === 'fxAiProfPrompt' ? 'recording' : ''}" data-fx-dictate="fxAiProfPrompt">${st.voiceRecordingTarget === 'fxAiProfPrompt' ? '⏹ Parar ditado' : '🎙️ Ditar'}</button>
                <button type="button" class="fx-voice-btn ${st.voiceSpeaking ? 'speaking' : ''}" data-fx-speak-id="fxAiProfPrompt">${st.voiceSpeaking ? '⏹ Parar voz' : '🔊 Ler'}</button>
                <span class="fx-badge violet">SEM LIMITE</span>
              </span>
            </h3>
            <textarea id="fxAiProfPrompt" class="fx-textarea" rows="3" style="width:100%;" placeholder="Escreva ou dite por voz: descreva exatamente como quer que esta IA analise o mercado para gerar sinais BUY/SELL/NEUTRO e sugestões de entrada/saída..."></textarea>
            <button type="button" class="fx-btn fx-btn-violet" id="fxGenAiProfBtn" style="margin-top:8px;" ${st.aiProfileBusy ? 'disabled' : ''}>${st.aiProfileBusy ? '⏳ A criar...' : '✨ Gerar IA de Sinais para Aprovação'}</button>
            ${preview}
          </div>
        </div>

        <div class="fx-panel">
          <h3><span>Biblioteca de IAs de Sinais (${st.aiProfiles.length})</span></h3>
          <div style="display:flex;flex-direction:column;gap:8px;max-height:560px;overflow-y:auto;">${cards}</div>
        </div>
      </div>
    `;
  }

  // ── STRATEGY STUDIO (LIVRE SEM LIMITE + VOZ + PRÉ-VISUALIZAÇÃO) ───────────
  function renderStrategyStudioHtml() {
    const list = st.strategies.map((s) => `
      <div class="fx-item-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <b>${esc(s.name)}</b>
          <span class="fx-badge ${s.mode === 'ai' ? 'violet' : s.mode === 'pro' ? 'ok' : 'real'}">${esc(s.mode)}</span>
        </div>
        <div class="fx-muted">${esc(s.description || '')}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="fx-btn fx-btn-cyan" data-fx-use-strat="${esc(s.id)}">${st.activeStrategyId === s.id ? '✓ Ativa' : 'Usar no Terminal'}</button>
          <button type="button" class="fx-voice-btn" data-fx-speak-strat="${esc(s.id)}">🔊 Ler</button>
          <button type="button" class="fx-btn fx-btn-danger" data-fx-del-strat="${esc(s.id)}">Apagar</button>
        </div>
      </div>
    `).join('') || `<div class="fx-muted">Nenhuma estratégia Forex criada ainda.</div>`;

    const preview = st.aiStrategyPreview ? `
      <div class="fx-item-card" style="border-color:#00f5a0;margin-top:10px;">
        <b class="fx-green">Pré-visualização: ${esc(st.aiStrategyPreview.name)}</b>
        <div class="fx-muted">${esc(st.aiStrategyPreview.summary || '')}</div>
        <div class="fx-muted">Compra: ${esc((st.aiStrategyPreview.entryRules?.buy || []).join(' · '))}</div>
        <div class="fx-muted">Venda: ${esc((st.aiStrategyPreview.entryRules?.sell || []).join(' · '))}</div>
        <div class="fx-muted">Saídas: ${esc((st.aiStrategyPreview.exitRules || []).join(' · '))}</div>
        <div class="fx-muted">Cálculos livres: ${esc(st.aiStrategyPreview.customAnalysisSpec || '')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="fx-btn fx-btn-buy" id="fxApproveAiStratBtn">✅ Aprovar e Guardar Estratégia</button>
          <button type="button" class="fx-voice-btn ${st.voiceSpeaking ? 'speaking' : ''}" data-fx-speak-id="aiStratPreview">${st.voiceSpeaking ? '⏹ Parar voz' : '🔊 Ler'}</button>
          <button type="button" class="fx-btn fx-btn-ghost" id="fxDiscardAiStratBtn">Descartar</button>
        </div>
      </div>
    ` : '';

    return `
      <div class="fx-grid2">
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="fx-panel">
            <h3><span>Criar Estratégia Manual (Simples / Pro)</span></h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div class="fx-grid2">
                <label class="fx-field">Nome<input id="fxStName" class="fx-input" placeholder="Ex.: Pullback EMA9/21 + S/R"></label>
                <label class="fx-field">Modo
                  <select id="fxStMode" class="fx-select"><option value="simple">Modo Simples</option><option value="pro">Modo Profissional</option></select>
                </label>
              </div>
              <div class="fx-grid3">
                <label class="fx-field">Candles Consec.<input id="fxStStreak" class="fx-input" type="number" min="0" value="0"></label>
                <label class="fx-field">Ação<select id="fxStStreakAct" class="fx-select"><option value="continuation">Continuação</option><option value="reversal">Reversão</option></select></label>
                <label class="fx-field">Pressão mín. (%)<input id="fxStPress" class="fx-input" type="number" min="50" max="95" value="58"></label>
              </div>
              <div class="fx-grid3">
                <label class="fx-field">RSI Sobrevenda<input id="fxStRsiOs" class="fx-input" type="number" min="5" max="49" value="30"></label>
                <label class="fx-field">RSI Sobrecompra<input id="fxStRsiOb" class="fx-input" type="number" min="51" max="95" value="70"></label>
                <label class="fx-field">Confluência mín.<input id="fxStConf" class="fx-input" type="number" min="1" max="3" value="2"></label>
              </div>
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;">
                <input id="fxStReqSr" type="checkbox"> Exigir proximidade de Suporte/Resistência (máx. 6 pips)
              </label>
              <label class="fx-field">
                <span style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                  <span>Regras Livres Adicionais (sem limite de análise)</span>
                  <span class="fx-voice-bar">
                    <button type="button" class="fx-voice-btn ${st.voiceRecordingTarget === 'fxStCustomRules' ? 'recording' : ''}" data-fx-dictate="fxStCustomRules">${st.voiceRecordingTarget === 'fxStCustomRules' ? '⏹ Parar ditado' : '🎙️ Ditar'}</button>
                    <button type="button" class="fx-voice-btn ${st.voiceSpeaking ? 'speaking' : ''}" data-fx-speak-id="fxStCustomRules">${st.voiceSpeaking ? '⏹ Parar voz' : '🔊 Ler'}</button>
                  </span>
                </span>
                <textarea id="fxStCustomRules" class="fx-textarea" rows="2" placeholder="Escreva ou dite por voz qualquer cálculo ou filtro exclusivo desta estratégia..."></textarea>
              </label>
              <button type="button" class="fx-btn fx-btn-buy" id="fxSaveStratBtn">Guardar Estratégia Forex</button>
            </div>
          </div>

          <div class="fx-panel">
            <h3>
              <span>Gerador Livre com IA (KAIZÉN MULTI-AI)</span>
              <span class="fx-voice-bar">
                <button type="button" class="fx-voice-btn ${st.voiceRecordingTarget === 'fxAiStratPrompt' ? 'recording' : ''}" data-fx-dictate="fxAiStratPrompt">${st.voiceRecordingTarget === 'fxAiStratPrompt' ? '⏹ Parar ditado' : '🎙️ Ditar'}</button>
                <button type="button" class="fx-voice-btn ${st.voiceSpeaking ? 'speaking' : ''}" data-fx-speak-id="fxAiStratPrompt">${st.voiceSpeaking ? '⏹ Parar voz' : '🔊 Ler'}</button>
                <span class="fx-badge violet">SEM LIMITE</span>
              </span>
            </h3>
            <textarea id="fxAiStratPrompt" class="fx-textarea" rows="3" style="width:100%;" placeholder="Escreva ou dite por voz: descreva livremente qualquer estratégia, indicador, cálculo ou condição — fica isolado na estratégia sem alterar o motor."></textarea>
            <button type="button" class="fx-btn fx-btn-violet" id="fxGenAiStratBtn" style="margin-top:8px;" ${st.aiStrategyBusy ? 'disabled' : ''}>${st.aiStrategyBusy ? '⏳ A gerar...' : '✨ Gerar Estratégia para Aprovação'}</button>
            ${preview}
          </div>
        </div>

        <div class="fx-panel">
          <h3><span>Biblioteca Exclusiva Forex (${st.strategies.length})</span></h3>
          <div style="display:flex;flex-direction:column;gap:8px;max-height:560px;overflow-y:auto;">${list}</div>
        </div>
      </div>
    `;
  }

  function renderRobotsHtml() {
    const stratOpts = st.strategies.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    const list = st.robots.map((r) => {
      const rt = st.robotRuntime[r.id] || { status: r.status || 'PARADO', lastNote: '', opsCount: 0 };
      const stCls = rt.status === 'OPERAÇÃO ABERTA' || rt.status === 'A ANALISAR' ? 'ok' : rt.status === 'ERRO' ? 'err' : 'sim';
      return `
        <div class="fx-item-card">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <b>🤖 ${esc(r.name)}</b>
            <span class="fx-badge ${stCls}">${esc(rt.status)}</span>
          </div>
          <div class="fx-muted">TF: ${esc(r.timeframe)} · Vol: ${r.volume} · SL: ${r.slValue}p · TP: ${r.tpValue}p · MáxOps: ${r.maxOps} · Perda Máx: $${r.maxLoss}</div>
          <div class="fx-muted">Ops sessão: ${rt.opsCount || 0} · ${esc(rt.lastNote || 'Aguardando comando')}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="fx-btn fx-btn-buy" data-fx-rob-start="${esc(r.id)}">Iniciar</button>
            <button type="button" class="fx-btn fx-btn-ghost" data-fx-rob-pause="${esc(r.id)}">Pausar</button>
            <button type="button" class="fx-btn fx-btn-danger" data-fx-rob-stop="${esc(r.id)}">Parar</button>
            <button type="button" class="fx-btn fx-btn-danger" data-fx-rob-del="${esc(r.id)}">Apagar</button>
          </div>
        </div>
      `;
    }).join('') || `<div class="fx-muted">Nenhum robô Forex criado ainda.</div>`;

    return `
      <div class="fx-grid2">
        <div class="fx-panel">
          <h3><span>Novo Robô Forex</span><span class="fx-badge sim">SIMULADOR</span></h3>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <label class="fx-field">Nome do Robô<input id="fxRobName" class="fx-input" placeholder="Ex.: Guardião EUR/USD 1m"></label>
            <label class="fx-field">Estratégia Associada
              <select id="fxRobStrat" class="fx-select"><option value="">Sinal Técnico Padrão</option>${stratOpts}</select>
            </label>
            <div class="fx-grid3">
              <label class="fx-field">Volume<input id="fxRobVol" class="fx-input" type="number" step="0.1" value="1"></label>
              <label class="fx-field">SL (pips)<input id="fxRobSl" class="fx-input" type="number" value="10"></label>
              <label class="fx-field">TP (pips)<input id="fxRobTp" class="fx-input" type="number" value="20"></label>
            </div>
            <div class="fx-grid3">
              <label class="fx-field">Máx Ops<input id="fxRobMaxOps" class="fx-input" type="number" value="10"></label>
              <label class="fx-field">Perda Máx ($)<input id="fxRobMaxLoss" class="fx-input" type="number" value="25"></label>
              <label class="fx-field">Exposição Máx<input id="fxRobMaxExp" class="fx-input" type="number" value="10"></label>
            </div>
            <button type="button" class="fx-btn fx-btn-buy" id="fxSaveRobBtn">Criar Robô Forex</button>
          </div>
        </div>
        <div class="fx-panel">
          <h3><span>Robôs Configurados (${st.robots.length})</span></h3>
          <div style="display:flex;flex-direction:column;gap:8px;">${list}</div>
        </div>
      </div>
    `;
  }

  function renderStatsHtml() {
    const s = st.stats || { totalTrades: 0, openTrades: 0, wins: 0, losses: 0, winRate: 0, grossProfit: 0, grossLoss: 0, netPnl: 0, maxDrawdown: 0, maxWinStreak: 0, maxLossStreak: 0, byPair: [], byTimeframe: [] };
    const mkRows = (arr) => (arr || []).map((b) => `<tr><td>${esc(b.key)}</td><td>${b.total}</td><td>${b.wins}/${b.losses}</td><td>${b.winRate}%</td><td class="${b.pnl >= 0 ? 'fx-green' : 'fx-red'}">${fmtMoney(b.pnl)}</td></tr>`).join('') || `<tr><td colspan="5" class="fx-muted">—</td></tr>`;
    return `
      <div class="fx-grid4" style="margin-bottom:12px;">
        <div class="fx-stat"><div class="lbl">Lucro Bruto</div><div class="val fx-green">$${Number(s.grossProfit || 0).toFixed(2)}</div></div>
        <div class="fx-stat"><div class="lbl">Perda Bruta</div><div class="val fx-red">$${Number(s.grossLoss || 0).toFixed(2)}</div></div>
        <div class="fx-stat"><div class="lbl">Sequência Máx (W/L)</div><div class="val fx-cyan">${s.maxWinStreak} / ${s.maxLossStreak}</div></div>
        <div class="fx-stat"><div class="lbl">Drawdown Máx</div><div class="val fx-amber">$${Number(s.maxDrawdown || 0).toFixed(2)}</div></div>
      </div>
      <div class="fx-grid2" style="margin-bottom:12px;">
        <div class="fx-panel"><h3><span>Por Par</span></h3><div class="fx-table-wrap"><table class="fx-table"><thead><tr><th>Par</th><th>Total</th><th>W/L</th><th>WR</th><th>PnL</th></tr></thead><tbody>${mkRows(s.byPair)}</tbody></table></div></div>
        <div class="fx-panel"><h3><span>Por Timeframe</span></h3><div class="fx-table-wrap"><table class="fx-table"><thead><tr><th>TF</th><th>Total</th><th>W/L</th><th>WR</th><th>PnL</th></tr></thead><tbody>${mkRows(s.byTimeframe)}</tbody></table></div></div>
      </div>
      <div class="fx-panel"><h3><span>Arquivo Completo (${st.trades.length})</span></h3>${renderResultsTableBlock(120)}</div>
    `;
  }

  // ── EVENT BINDING ─────────────────────────────────────────────────────────
  function bindEvents() {
    document.querySelectorAll('[data-fxtab]').forEach((btn) => {
      btn.onclick = () => { st.activeTab = btn.dataset.fxtab; render(); };
    });
    const pairSel = document.getElementById('fxPairSelect');
    if (pairSel) {
      pairSel.onchange = () => {
        const p = st.pairs.find((x) => x.symbol === pairSel.value);
        st.activeSymbol = pairSel.value;
        st.activePairName = p?.pairName || pairSel.value;
        st.pipDigits = p?.pipDigits || st.pipDigits || 5;
        st.aiSignal = null;
        loadActivePairData();
      };
    }
    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    bind('fxRefreshPairsBtn', () => bootMarketFeed());
    bind('fxRaioxReconnectBtn', async () => {
      notify('A reconectar stream Forex Deriv...');
      await bootMarketFeed();
      render();
    });

    document.querySelectorAll('[data-fxtf]').forEach((btn) => {
      btn.onclick = () => { st.timeframe = btn.dataset.fxtf; loadActivePairData(); };
    });
    bind('fxToggleSrBtn', () => st.chart?.toggleSr());
    bind('fxToggleEmaBtn', () => st.chart?.toggleEma());
    bind('fxZoomInBtn', () => st.chart?.zoomIn());
    bind('fxZoomOutBtn', () => st.chart?.zoomOut());
    bind('fxResetZoomBtn', () => st.chart?.resetView());
    bind('fxExpandChartBtn', () => { st.chartExpanded = !st.chartExpanded; render(); });
    bind('fxToggleAlasBtn', () => { st.collapsed.alas = !st.collapsed.alas; render(); });

    const pWin = document.getElementById('fxPressureWin');
    if (pWin) pWin.onchange = () => { st.pressureWindow = Number(pWin.value) || 20; recomputeAnalysis(); render(); };

    const sigSrc = document.getElementById('fxSignalSourceSel');
    if (sigSrc) sigSrc.onchange = () => { st.activeAiId = sigSrc.value || null; render(); };
    bind('fxRunAiSigBtn', runActiveAiAnalysis);

    const stratSel = document.getElementById('fxActiveStratSel');
    if (stratSel) stratSel.onchange = () => { st.activeStrategyId = stratSel.value || null; recomputeAnalysis(); render(); };

    const applyStake = (val) => {
      st.stakeUsd = Math.max(0.5, Number(val) || 1);
      st.volume = computeVolumeFromStake(st.stakeUsd, st.slPips);
      render();
    };
    const stakeIn = document.getElementById('fxStakeInput');
    if (stakeIn) stakeIn.onchange = () => applyStake(stakeIn.value);
    document.querySelectorAll('[data-fx-stake]').forEach((c) => {
      c.onclick = () => applyStake(c.dataset.fxStake);
    });
    const slIn = document.getElementById('fxSlInput');
    if (slIn) slIn.onchange = () => { st.slPips = Math.max(1, Number(slIn.value) || 1); st.volume = computeVolumeFromStake(st.stakeUsd, st.slPips); render(); };
    const tpIn = document.getElementById('fxTpInput');
    if (tpIn) tpIn.onchange = () => { st.tpPips = Math.max(1, Number(tpIn.value) || 1); render(); };
    const volIn = document.getElementById('fxVolInput');
    if (volIn) volIn.onchange = () => {
      st.volume = Math.max(0.1, Number(volIn.value) || 1);
      st.stakeUsd = Number((st.volume * 0.1 * Math.max(1, st.slPips)).toFixed(2));
      render();
    };

    bind('fxModeSimBtn', () => setExecutionMode('SIMULADOR'));
    bind('fxModeRealBtn', () => setExecutionMode('REAL'));

    const realDurSel = document.getElementById('fxRealDurationSel');
    if (realDurSel) realDurSel.onchange = () => { st.realDuration = Math.max(1, Number(realDurSel.value) || 1); };

    bind('fxBuyBtn', () => openManualTrade('BUY'));
    bind('fxSellBtn', () => openManualTrade('SELL'));
    bind('fxConfirmRealBtn', confirmPendingRealTrade);
    bind('fxCancelRealBtn', () => { st.pendingRealConfirm = null; render(); });
    bind('fxExitTradeBtn', () => {
      const op = getOpenTradeForActiveSymbol();
      if (op) closeTradeObject(op, st.latestQuote, 'MANUAL');
    });

    // Voz: ditado (STT) e leitura (TTS)
    bind('fxSpeakSigBtn', () => {
      const sig = getDisplayedSignal();
      const plan = buildEntryPlan(sig);
      const txt = `Sinal Forex AI para ${st.activePairName} no timeframe ${st.timeframe}: direção ${sig.direction} com confiança de ${sig.confidence} por cento. ${sig.reason || ''}. Ação sugerida: ${plan.action}. Alvo de lucro: ${plan.tpPips} pips. Stop loss: ${plan.slPips} pips. ${plan.exitCondition || ''}`;
      speakText(txt);
    });
    document.querySelectorAll('[data-fx-dictate]').forEach((b) => {
      b.onclick = () => toggleVoiceDictation(b.dataset.fxDictate);
    });
    document.querySelectorAll('[data-fx-speak-id]').forEach((b) => {
      b.onclick = () => {
        const key = b.dataset.fxSpeakId;
        if (key === 'aiProfPreview' && st.aiProfilePreview) {
          const p = st.aiProfilePreview;
          speakText(`IA de Sinais ${p.name}. ${p.description || ''}. Objetivo: ${p.objective || ''}. Regras: ${p.rulesText || ''}`);
        } else if (key === 'aiStratPreview' && st.aiStrategyPreview) {
          const p = st.aiStrategyPreview;
          speakText(`Estratégia ${p.name}. ${p.summary || ''}. Compra: ${(p.entryRules?.buy || []).join(', ')}. Venda: ${(p.entryRules?.sell || []).join(', ')}. Saídas: ${(p.exitRules || []).join(', ')}.`);
        } else {
          const el = document.getElementById(key);
          speakText(el ? el.value : '');
        }
      };
    });
    document.querySelectorAll('[data-fx-speak-strat]').forEach((b) => {
      b.onclick = () => {
        const s = st.strategies.find((x) => x.id === b.dataset.fxSpeakStrat);
        if (s) speakText(`Estratégia ${s.name}, modo ${s.mode}. ${s.description || ''}`);
      };
    });

    // AI Signal Studio
    bind('fxSaveAiBtn', async () => {
      const name = document.getElementById('fxAiName')?.value?.trim();
      if (!name) return notify('Indique o nome da IA de Sinais.');
      try {
        const res = await apiFetch('/ai-profiles', {
          method: 'POST',
          body: JSON.stringify({
            name,
            specialty: document.getElementById('fxAiSpec')?.value || 'hybrid',
            provider: document.getElementById('fxAiProv')?.value || null,
            objective: 'Gerar sinais BUY/SELL/NEUTRO e plano de entrada baseado em dados reais',
            rulesText: document.getElementById('fxAiRules')?.value?.trim() || '',
            params: {
              consecutiveCandles: Number(document.getElementById('fxAiStreak')?.value) || 0,
              streakAction: document.getElementById('fxAiStreakAct')?.value || 'continuation',
              minPressurePct: Number(document.getElementById('fxAiPress')?.value) || 55,
              rsiOversold: Number(document.getElementById('fxAiRsiOs')?.value) || 30,
              rsiOverbought: Number(document.getElementById('fxAiRsiOb')?.value) || 70
            },
            indicators: ['EMA', 'RSI', 'MACD', 'SR', 'PRESSAO', 'SOMBRAS', 'TICKS']
          })
        });
        if (res.ok && res.aiProfile) {
          st.aiProfiles.unshift(res.aiProfile);
          notify('✅ IA de Sinais guardada com sucesso!');
          render();
        }
      } catch (e) { notify(`⚠️ ${e.message}`); }
    });
    bind('fxGenAiProfBtn', async () => {
      const prompt = document.getElementById('fxAiProfPrompt')?.value?.trim();
      if (!prompt) return notify('Descreva livremente a IA de Sinais desejada.');
      st.aiProfileBusy = true; render();
      try {
        const res = await apiFetch('/ai-profiles/ai-plan', {
          method: 'POST',
          body: JSON.stringify({ prompt, symbol: st.activeSymbol, timeframe: st.timeframe })
        });
        if (res.ok && res.preview) {
          st.aiProfilePreview = res.preview;
          notify('✨ Pré-visualização pronta! Clique em Aprovar para guardar.');
        }
      } catch (e) { notify(`⚠️ ${e.message}`); }
      finally { st.aiProfileBusy = false; render(); }
    });
    bind('fxApproveAiProfBtn', async () => {
      const p = st.aiProfilePreview;
      if (!p) return;
      try {
        const res = await apiFetch('/ai-profiles', {
          method: 'POST',
          body: JSON.stringify({
            name: p.name,
            specialty: p.specialty || 'custom',
            description: p.description || '',
            objective: p.objective || '',
            indicators: Array.isArray(p.indicators) ? p.indicators : [],
            pairs: Array.isArray(p.pairs) ? p.pairs : [],
            timeframes: Array.isArray(p.timeframes) ? p.timeframes : [],
            rulesText: p.rulesText || '',
            params: p.params || {}
          })
        });
        if (res.ok && res.aiProfile) {
          st.aiProfiles.unshift(res.aiProfile);
          st.aiProfilePreview = null;
          notify('✅ IA de Sinais aprovada e guardada!');
          render();
        }
      } catch (e) { notify(`⚠️ ${e.message}`); }
    });
    bind('fxDiscardAiProfBtn', () => { st.aiProfilePreview = null; render(); });
    document.querySelectorAll('[data-fx-use-ai]').forEach((b) => {
      b.onclick = () => { st.activeAiId = b.dataset.fxUseAi; st.activeTab = 'terminal'; render(); };
    });
    document.querySelectorAll('[data-fx-del-ai]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.fxDelAi;
        try {
          await apiFetch(`/ai-profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
          st.aiProfiles = st.aiProfiles.filter((a) => a.id !== id);
          if (st.activeAiId === id) st.activeAiId = null;
          render();
        } catch (e) { notify(`⚠️ ${e.message}`); }
      };
    });

    // Strategy Studio
    bind('fxSaveStratBtn', async () => {
      const name = document.getElementById('fxStName')?.value?.trim();
      if (!name) return notify('Indique o nome da estratégia.');
      try {
        const res = await apiFetch('/strategies', {
          method: 'POST',
          body: JSON.stringify({
            name,
            mode: document.getElementById('fxStMode')?.value || 'simple',
            description: document.getElementById('fxStCustomRules')?.value?.trim() || 'Estratégia Forex personalizada',
            config: {
              consecutiveCandles: Number(document.getElementById('fxStStreak')?.value) || 0,
              streakAction: document.getElementById('fxStStreakAct')?.value || 'continuation',
              minPressurePct: Number(document.getElementById('fxStPress')?.value) || 55,
              rsiPeriod: 14,
              rsiOversold: Number(document.getElementById('fxStRsiOs')?.value) || 30,
              rsiOverbought: Number(document.getElementById('fxStRsiOb')?.value) || 70,
              minConfluence: Number(document.getElementById('fxStConf')?.value) || 2,
              requireSrProximity: Boolean(document.getElementById('fxStReqSr')?.checked),
              srMaxDistancePips: 6,
              emaFast: 9,
              emaSlow: 21,
              customRulesText: document.getElementById('fxStCustomRules')?.value?.trim() || ''
            }
          })
        });
        if (res.ok && res.strategy) {
          st.strategies.unshift(res.strategy);
          notify('✅ Estratégia Forex guardada!');
          render();
        }
      } catch (e) { notify(`⚠️ ${e.message}`); }
    });
    bind('fxGenAiStratBtn', async () => {
      const prompt = document.getElementById('fxAiStratPrompt')?.value?.trim();
      if (!prompt) return notify('Descreva livremente a estratégia desejada.');
      st.aiStrategyBusy = true; render();
      try {
        const res = await apiFetch('/strategies/ai-plan', {
          method: 'POST',
          body: JSON.stringify({ prompt, symbol: st.activeSymbol, timeframe: st.timeframe })
        });
        if (res.ok && res.preview) {
          st.aiStrategyPreview = res.preview;
          notify('✨ Pré-visualização pronta! Clique em Aprovar para guardar.');
        }
      } catch (e) { notify(`⚠️ ${e.message}`); }
      finally { st.aiStrategyBusy = false; render(); }
    });
    bind('fxApproveAiStratBtn', async () => {
      const p = st.aiStrategyPreview;
      if (!p) return;
      try {
        const res = await apiFetch('/strategies', {
          method: 'POST',
          body: JSON.stringify({ name: p.name, mode: 'ai', description: p.summary || '', config: { ...(p.config || {}), customAnalysisSpec: p.customAnalysisSpec || '' } })
        });
        if (res.ok && res.strategy) {
          st.strategies.unshift(res.strategy);
          st.aiStrategyPreview = null;
          notify('✅ Estratégia aprovada e guardada na biblioteca Forex!');
          render();
        }
      } catch (e) { notify(`⚠️ ${e.message}`); }
    });
    bind('fxDiscardAiStratBtn', () => { st.aiStrategyPreview = null; render(); });
    document.querySelectorAll('[data-fx-use-strat]').forEach((b) => {
      b.onclick = () => { st.activeStrategyId = b.dataset.fxUseStrat; st.activeTab = 'terminal'; recomputeAnalysis(); render(); };
    });
    document.querySelectorAll('[data-fx-del-strat]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.fxDelStrat;
        try {
          await apiFetch(`/strategies/${encodeURIComponent(id)}`, { method: 'DELETE' });
          st.strategies = st.strategies.filter((s) => s.id !== id);
          if (st.activeStrategyId === id) st.activeStrategyId = null;
          render();
        } catch (e) { notify(`⚠️ ${e.message}`); }
      };
    });

    // Robôs
    bind('fxSaveRobBtn', async () => {
      const name = document.getElementById('fxRobName')?.value?.trim();
      if (!name) return notify('Indique o nome do robô.');
      try {
        const res = await apiFetch('/robots', {
          method: 'POST',
          body: JSON.stringify({
            name,
            strategyId: document.getElementById('fxRobStrat')?.value || null,
            pairs: [st.activeSymbol],
            timeframe: st.timeframe,
            volume: Number(document.getElementById('fxRobVol')?.value) || 1,
            slValue: Number(document.getElementById('fxRobSl')?.value) || 10,
            tpValue: Number(document.getElementById('fxRobTp')?.value) || 20,
            maxOps: Number(document.getElementById('fxRobMaxOps')?.value) || 10,
            maxLoss: Number(document.getElementById('fxRobMaxLoss')?.value) || 25,
            maxExposure: Number(document.getElementById('fxRobMaxExp')?.value) || 10,
            status: 'PARADO'
          })
        });
        if (res.ok && res.robot) {
          st.robots.unshift(res.robot);
          st.robotRuntime[res.robot.id] = { status: 'PARADO', lastNote: 'Pronto', opsCount: 0 };
          notify('🤖 Robô Forex criado!');
          render();
        }
      } catch (e) { notify(`⚠️ ${e.message}`); }
    });
    const setRobStatus = (id, nextStatus) => {
      const r = st.robots.find((x) => x.id === id);
      if (!r) return;
      r.status = nextStatus;
      if (!st.robotRuntime[id]) st.robotRuntime[id] = { opsCount: 0 };
      st.robotRuntime[id].status = nextStatus;
      st.robotRuntime[id].lastNote = nextStatus === 'A ANALISAR' ? 'Monitorando candles reais' : nextStatus;
      apiFetch(`/robots/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ status: nextStatus }) }).catch(() => {});
      render();
    };
    document.querySelectorAll('[data-fx-rob-start]').forEach((b) => { b.onclick = () => setRobStatus(b.dataset.fxRobStart, 'A ANALISAR'); });
    document.querySelectorAll('[data-fx-rob-pause]').forEach((b) => { b.onclick = () => setRobStatus(b.dataset.fxRobPause, 'PAUSADO'); });
    document.querySelectorAll('[data-fx-rob-stop]').forEach((b) => { b.onclick = () => setRobStatus(b.dataset.fxRobStop, 'PARADO'); });
    document.querySelectorAll('[data-fx-rob-del]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.fxRobDel;
        try {
          await apiFetch(`/robots/${encodeURIComponent(id)}`, { method: 'DELETE' });
          st.robots = st.robots.filter((r) => r.id !== id);
          delete st.robotRuntime[id];
          render();
        } catch (e) { notify(`⚠️ ${e.message}`); }
      };
    });

    document.querySelectorAll('[data-fx-close-tr]').forEach((b) => {
      b.onclick = () => {
        const tr = st.trades.find((t) => t.id === b.dataset.fxCloseTr);
        if (tr) closeTradeObject(tr, st.latestQuote, 'MANUAL');
      };
    });
  }

  const api = {
    init() {
      if (st.initialized) return;
      if (!root.ForexDataEngine || !root.ForexIndicators) {
        console.warn('[ForexAiTrade] dependências não carregadas.');
        return;
      }
      injectStyles();
      st.provider = root.ForexDataEngine.createMarketDataProvider();
      st.sim = root.ForexDataEngine.createSimulationProvider();
      st.provider.on('tick', handleLiveTick);
      st.initialized = true;
      hydrateFromServer();
    },

    onScreenActivated() {
      if (!st.initialized) api.init();
      render();
      if (!st.dataBooted) bootMarketFeed();
      hydrateFromServer();
      if (!st.ecgTimer) {
        st.ecgTimer = setInterval(() => {
          const scr = document.getElementById('screen-forex');
          if (scr && scr.classList.contains('active') && st.activeTab === 'raiox') {
            drawEcg();
          }
        }, 65);
      }
      if (st.chart) setTimeout(() => st.chart?.resize(), 60);
    },

    getDockStatus() {
      const activeBots = st.robots.filter((r) => r.status === 'A ANALISAR' || r.status === 'AGUARDANDO SINAL').length;
      const openOps = getOpenTrades().length;
      const running = activeBots > 0;
      return {
        supported: true,
        state: running ? 'RUNNING' : 'STOPPED',
        label: running ? `${activeBots} robô(s) ativos` : openOps > 0 ? `${openOps} op. aberta(s)` : st.executionMode === 'REAL' ? 'Forex AI (REAL)' : 'Forex AI (Simulador)'
      };
    },

    async toggleFloatingStartStop() {
      if (!st.initialized) api.init();
      const runningBots = st.robots.filter((r) => r.status === 'A ANALISAR' || r.status === 'AGUARDANDO SINAL');
      if (runningBots.length > 0) {
        for (const r of runningBots) {
          r.status = 'PARADO';
          if (!st.robotRuntime[r.id]) st.robotRuntime[r.id] = { opsCount: 0 };
          st.robotRuntime[r.id].status = 'PARADO';
          st.robotRuntime[r.id].lastNote = 'Parado pelo botão flutuante';
          apiFetch(`/robots/${encodeURIComponent(r.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'PARADO' }) }).catch(() => {});
        }
        notify(`⏹ ${runningBots.length} robô(s) Forex parado(s).`);
        render();
        return { ok: true, state: 'STOPPED' };
      }

      // Se não existir nenhum robô Forex configurado ainda, cria um robô seguro (SIMULADOR) automaticamente
      if (st.robots.length === 0) {
        const autoRobot = {
          id: `fxrob_auto_${Date.now()}`,
          name: `Robô Forex Auto (${st.activePairName})`,
          strategyId: st.activeStrategyId || null,
          pairs: [st.activeSymbol],
          timeframe: st.timeframe,
          volume: Number(st.volume) || 1,
          slValue: Number(st.slPips) || 10,
          tpValue: Number(st.tpPips) || 20,
          maxOps: 10,
          maxLoss: 25,
          maxExposure: 10,
          status: 'A ANALISAR'
        };
        try {
          const saved = await apiFetch('/robots', { method: 'POST', body: JSON.stringify(autoRobot) });
          const rob = (saved.ok && saved.robot) ? saved.robot : autoRobot;
          rob.status = 'A ANALISAR';
          st.robots.unshift(rob);
          st.robotRuntime[rob.id] = { status: 'A ANALISAR', lastNote: 'Iniciado pelo botão flutuante', opsCount: 0 };
        } catch {
          st.robots.unshift(autoRobot);
          st.robotRuntime[autoRobot.id] = { status: 'A ANALISAR', lastNote: 'Iniciado localmente pelo botão flutuante', opsCount: 0 };
        }
        if (!st.dataBooted) bootMarketFeed();
        notify(`🚀 Robô Forex iniciado em ${st.activePairName} (SIMULADOR).`);
        render();
        return { ok: true, state: 'RUNNING' };
      }

      const target = st.robots[0];
      target.status = 'A ANALISAR';
      if (!st.robotRuntime[target.id]) st.robotRuntime[target.id] = { opsCount: 0 };
      st.robotRuntime[target.id].status = 'A ANALISAR';
      st.robotRuntime[target.id].lastNote = 'Iniciado pelo botão flutuante';
      apiFetch(`/robots/${encodeURIComponent(target.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'A ANALISAR' }) }).catch(() => {});
      if (!st.dataBooted) bootMarketFeed();
      notify(`🚀 Robô "${target.name}" iniciado pelo botão flutuante!`);
      render();
      return { ok: true, state: 'RUNNING' };
    },

    getState: () => st
  };

  root.ForexAiTrade = api;
})(typeof window !== 'undefined' ? window : globalThis);
