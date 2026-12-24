/**
 * FOREX AI TRADE — Gráfico Candlestick Profissional em Canvas HTML5
 * - Candles verdes/vermelhos reais com sombras OHLC
 * - Inicia exibindo ~15 candles (1m) mantendo todo o histórico interno para análise
 * - Linha de preço atual, zonas S/R, EMA9/EMA21 opcionais, crosshair + OHLC tooltip
 * - Zoom (roda do rato / botões) e pan horizontal (drag)
 */
(function (root) {
  'use strict';

  function createForexChart(canvasEl, options = {}) {
    if (!canvasEl) return null;
    const ctx = canvasEl.getContext('2d');

    const st = {
      candles: [],
      pipDigits: 5,
      pairName: 'EUR/USD',
      timeframe: '1m',
      sr: null,
      showSr: true,
      showEma: true,
      visibleCount: options.defaultVisible || 15,
      panOffset: 0, // quantos candles atrás do último
      hoverIdx: -1,
      hoverY: -1,
      dragging: false,
      dragStartX: 0,
      dragStartOffset: 0,
      rafPending: false,
      lastBid: null,
      lastAsk: null
    };

    function formatPrice(p) {
      if (!Number.isFinite(Number(p))) return '—';
      return Number(p).toFixed(st.pipDigits);
    }

    function formatEpoch(ep, tf) {
      const d = new Date(Number(ep) * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      if (tf === '1d') return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
      if (tf === '4h' || tf === '1h') return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:00`;
      if (tf === '10s' || tf === '30s') return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function scheduleDraw() {
      if (st.rafPending) return;
      st.rafPending = true;
      requestAnimationFrame(() => {
        st.rafPending = false;
        draw();
      });
    }

    function resize() {
      const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      const rect = canvasEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      canvasEl.width = Math.round(rect.width * dpr);
      canvasEl.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scheduleDraw();
    }

    function draw() {
      const rect = canvasEl.getBoundingClientRect();
      const W = rect.width;
      const H = rect.height;
      if (!W || !H) return;

      // Fundo dark Kaizén
      ctx.fillStyle = '#060c18';
      ctx.fillRect(0, 0, W, H);

      const padLeft = 10;
      const padRight = 76;
      const padTop = 30;
      const padBottom = 26;
      const plotW = Math.max(40, W - padLeft - padRight);
      const plotH = Math.max(40, H - padTop - padBottom);

      if (!st.candles.length) {
        ctx.fillStyle = '#6e87a8';
        ctx.font = '600 13px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('A carregar candles reais da Deriv…', W / 2, H / 2);
        return;
      }

      const total = st.candles.length;
      const vCount = Math.max(8, Math.min(140, Math.round(st.visibleCount)));
      const maxOffset = Math.max(0, total - vCount);
      st.panOffset = Math.max(0, Math.min(maxOffset, st.panOffset));

      const endIdx = total - st.panOffset;
      const startIdx = Math.max(0, endIdx - vCount);
      const slice = st.candles.slice(startIdx, endIdx);

      // Min/Max de preço visível (inclui pequenas margens e S/R próximos)
      let minP = Infinity;
      let maxP = -Infinity;
      for (const c of slice) {
        if (c.low < minP) minP = c.low;
        if (c.high > maxP) maxP = c.high;
      }
      if (minP === Infinity || maxP === -Infinity) return;
      const span = Math.max(maxP - minP, Math.pow(10, -st.pipDigits) * 4);
      minP -= span * 0.14;
      maxP += span * 0.14;
      const pSpan = maxP - minP;

      const yOf = (p) => padTop + (1 - (p - minP) / pSpan) * plotH;
      const stepX = plotW / Math.max(1, slice.length);
      const bodyW = Math.max(3, Math.min(24, stepX * 0.62));
      const xOf = (i) => padLeft + (i + 0.5) * stepX;

      // Grade horizontal + eixo de preço
      ctx.strokeStyle = 'rgba(83, 183, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.font = '500 10px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'left';
      const gridLines = 5;
      for (let g = 0; g <= gridLines; g++) {
        const py = padTop + (g / gridLines) * plotH;
        const pVal = maxP - (g / gridLines) * pSpan;
        ctx.beginPath();
        ctx.moveTo(padLeft, py);
        ctx.lineTo(W - padRight, py);
        ctx.stroke();
        ctx.fillStyle = '#6f87a8';
        ctx.fillText(formatPrice(pVal), W - padRight + 6, py + 3);
      }

      // Zonas S/R reais (ALA 1)
      if (st.showSr && st.sr) {
        const drawZone = (z, color, tag) => {
          if (z.price < minP || z.price > maxP) return;
          const y = yOf(z.price);
          ctx.save();
          ctx.fillStyle = color === '#00f5a0' ? 'rgba(0,245,160,0.08)' : 'rgba(255,85,112,0.08)';
          ctx.fillRect(padLeft, y - 4, plotW, 8);
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.65;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(padLeft, y);
          ctx.lineTo(W - padRight, y);
          ctx.stroke();
          ctx.globalAlpha = 0.9;
          ctx.fillStyle = color;
          ctx.font = '700 9px ui-monospace, monospace';
          ctx.fillText(`${tag} (${z.touches}x)`, padLeft + 6, y - 6);
          ctx.restore();
        };
        (st.sr.supports || []).slice(0, 2).forEach((z) => drawZone(z, '#00f5a0', 'SUP'));
        (st.sr.resistances || []).slice(0, 2).forEach((z) => drawZone(z, '#ff5570', 'RES'));
      }

      // EMAs 9 e 21 opcionais
      if (st.showEma && window.ForexIndicators && st.candles.length >= 22) {
        const closes = st.candles.map((c) => c.close);
        const ema9 = window.ForexIndicators.ema(closes, 9);
        const ema21 = window.ForexIndicators.ema(closes, 21);
        const drawLine = (arr, color) => {
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          let started = false;
          for (let i = 0; i < slice.length; i++) {
            const v = arr[startIdx + i];
            if (v === null || v === undefined) continue;
            const x = xOf(i);
            const y = yOf(v);
            if (!started) { ctx.moveTo(x, y); started = true; }
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
          ctx.restore();
        };
        drawLine(ema9, '#22d3ee');
        drawLine(ema21, '#f59e0b');
      }

      // Candles OHLC
      for (let i = 0; i < slice.length; i++) {
        const c = slice[i];
        const cx = xOf(i);
        const isUp = c.close >= c.open;
        const color = isUp ? '#00f5a0' : '#ff5570';
        const yHigh = yOf(c.high);
        const yLow = yOf(c.low);
        const yOpen = yOf(c.open);
        const yClose = yOf(c.close);

        // Sombra / pavio real
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(cx, yHigh);
        ctx.lineTo(cx, yLow);
        ctx.stroke();

        // Corpo
        const top = Math.min(yOpen, yClose);
        const h = Math.max(2, Math.abs(yClose - yOpen));
        ctx.fillStyle = color;
        ctx.fillRect(cx - bodyW / 2, top, bodyW, h);

        // Destaque sutil no candle atual em formação
        if (startIdx + i === total - 1 && !c.finalized) {
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.lineWidth = 1;
          ctx.strokeRect(cx - bodyW / 2 - 1, top - 1, bodyW + 2, h + 2);
        }
      }

      // Linha de preço atual
      const last = st.candles[total - 1];
      const curY = yOf(last.close);
      if (curY >= padTop - 10 && curY <= H - padBottom + 10) {
        const isUp = last.close >= last.open;
        const priceCol = isUp ? '#00f5a0' : '#ff5570';
        ctx.save();
        ctx.strokeStyle = priceCol;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(padLeft, curY);
        ctx.lineTo(W - padRight, curY);
        ctx.stroke();
        ctx.restore();

        // Etiqueta de preço atual no eixo direito
        ctx.fillStyle = priceCol;
        ctx.fillRect(W - padRight + 2, curY - 9, padRight - 6, 18);
        ctx.fillStyle = '#031218';
        ctx.font = '800 10px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(formatPrice(last.close), W - padRight + 2 + (padRight - 6) / 2, curY + 3.5);
      }

      // Eixo horizontal (tempo)
      ctx.fillStyle = '#6f87a8';
      ctx.font = '500 10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      const labelEvery = Math.max(1, Math.ceil(slice.length / 6));
      for (let i = 0; i < slice.length; i += labelEvery) {
        ctx.fillText(formatEpoch(slice[i].epoch, st.timeframe), xOf(i), H - 8);
      }

      // Crosshair + OHLC do candle focado ou atual
      const activeIdx = st.hoverIdx >= 0 && st.hoverIdx < slice.length ? st.hoverIdx : slice.length - 1;
      const focused = slice[activeIdx];
      if (st.hoverIdx >= 0 && st.hoverIdx < slice.length) {
        const hx = xOf(st.hoverIdx);
        ctx.save();
        ctx.strokeStyle = 'rgba(83,183,255,0.45)';
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, padTop);
        ctx.lineTo(hx, H - padBottom);
        if (st.hoverY >= padTop && st.hoverY <= H - padBottom) {
          ctx.moveTo(padLeft, st.hoverY);
          ctx.lineTo(W - padRight, st.hoverY);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Barra OHLC superior
      ctx.fillStyle = 'rgba(6, 12, 24, 0.85)';
      ctx.fillRect(0, 0, W, 26);
      ctx.font = '700 11px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#e6f0ff';
      const hdr = `${st.pairName} · ${st.timeframe}   O:${formatPrice(focused.open)}  H:${formatPrice(focused.high)}  L:${formatPrice(focused.low)}  C:${formatPrice(focused.close)}`;
      ctx.fillText(hdr, 12, 17);
      if (st.showEma) {
        ctx.textAlign = 'right';
        ctx.fillStyle = '#22d3ee';
        ctx.fillText('EMA9', W - 126, 17);
        ctx.fillStyle = '#f59e0b';
        ctx.fillText('EMA21', W - 82, 17);
      }
      ctx.textAlign = 'right';
      ctx.fillStyle = '#6f87a8';
      ctx.fillText(`${slice.length}/${total}`, W - 10, 17);
    }

    // Interações (hover crosshair, zoom, pan)
    canvasEl.addEventListener('mousemove', (e) => {
      const rect = canvasEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (st.dragging) {
        const dx = x - st.dragStartX;
        const plotW = Math.max(40, rect.width - 86);
        const stepX = plotW / Math.max(1, st.visibleCount);
        st.panOffset = st.dragStartOffset + Math.round(dx / stepX);
        scheduleDraw();
        return;
      }
      const plotW = Math.max(40, rect.width - 86);
      const vCount = Math.min(st.candles.length, Math.round(st.visibleCount));
      const idx = Math.floor(((x - 10) / plotW) * vCount);
      st.hoverIdx = idx >= 0 && idx < vCount ? idx : -1;
      st.hoverY = y;
      scheduleDraw();
    });

    canvasEl.addEventListener('mouseleave', () => {
      st.hoverIdx = -1;
      st.dragging = false;
      scheduleDraw();
    });

    canvasEl.addEventListener('mousedown', (e) => {
      const rect = canvasEl.getBoundingClientRect();
      st.dragging = true;
      st.dragStartX = e.clientX - rect.left;
      st.dragStartOffset = st.panOffset;
    });

    const onWinMouseUp = () => { st.dragging = false; };
    window.addEventListener('mouseup', onWinMouseUp);

    canvasEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? 3 : -3;
      st.visibleCount = Math.max(8, Math.min(120, st.visibleCount + delta));
      scheduleDraw();
    }, { passive: false });

    canvasEl.addEventListener('dblclick', () => {
      st.visibleCount = options.defaultVisible || 15;
      st.panOffset = 0;
      scheduleDraw();
    });

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
    if (ro) ro.observe(canvasEl);
    resize();

    return {
      setData({ candles, pipDigits, pairName, timeframe, sr, bid, ask }) {
        if (Array.isArray(candles)) {
          st.candles = candles.filter((c) => c && Number.isFinite(Number(c.open)) && Number.isFinite(Number(c.high)) && Number.isFinite(Number(c.low)) && Number.isFinite(Number(c.close)));
        }
        if (Number.isFinite(Number(pipDigits)) && Number(pipDigits) >= 0) st.pipDigits = Number(pipDigits);
        if (pairName) st.pairName = String(pairName);
        if (timeframe) st.timeframe = String(timeframe);
        if (sr !== undefined) st.sr = sr;
        if (bid !== undefined) st.lastBid = bid;
        if (ask !== undefined) st.lastAsk = ask;
        scheduleDraw();
      },
      toggleSr() { st.showSr = !st.showSr; scheduleDraw(); return st.showSr; },
      toggleEma() { st.showEma = !st.showEma; scheduleDraw(); return st.showEma; },
      zoomIn() { st.visibleCount = Math.max(8, st.visibleCount - 5); scheduleDraw(); },
      zoomOut() { st.visibleCount = Math.min(120, st.visibleCount + 5); scheduleDraw(); },
      resetView() { st.visibleCount = options.defaultVisible || 15; st.panOffset = 0; scheduleDraw(); },
      resize,
      destroy() {
        window.removeEventListener('mouseup', onWinMouseUp);
        if (ro) ro.disconnect();
      }
    };
  }

  root.ForexChart = { createForexChart };
})(typeof window !== 'undefined' ? window : globalThis);
