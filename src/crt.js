import { goertzelPower } from './fsk.js';

export function createCrtDisplay({
  canvas,
  barF0,
  barF1,
  vuNeedle,
  reelLeft,
  reelRight,
  packLeft,
  packRight,
  counterEl,
  shellEl,
}) {
  const ctx = canvas.getContext('2d');
  let rafId = 0;
  let idlePhase = 0;
  let angleLeft = 0;
  let angleRight = 0;
  let vuSmooth = 0;
  let f0Smooth = 0;
  let f1Smooth = 0;

  let getFrameData = () => ({
    active: false,
    engaged: false,
    progress: 0,
    samples: null,
    sampleRate: 48000,
    counterText: '0000',
    direction: 1,
  });

  function setSource(fn) {
    getFrameData = fn;
  }

  function themeColor() {
    const amber = document.body.dataset.phosphor === 'p3';
    return {
      bg: amber ? 'rgba(20, 13, 4, 0.34)' : 'rgba(7, 17, 10, 0.34)',
      grid: amber ? 'rgba(255, 179, 71, 0.11)' : 'rgba(88, 242, 136, 0.11)',
      trace: amber ? '#ffb347' : '#58f288',
      glow: amber ? 'rgba(255, 179, 71, 0.5)' : 'rgba(88, 242, 136, 0.5)',
    };
  }

  function drawGrid(w, h, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 8; i++) {
      const x = (w / 8) * i + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let j = 1; j < 6; j++) {
      const y = (h / 6) * j + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  }

  function render() {
    const state = getFrameData();
    const w = canvas.width;
    const h = canvas.height;
    const midY = h / 2;
    const pal = themeColor();

    // Phosphor persistence trail instead of hard clear.
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    drawGrid(w, h, pal.grid);

    const buf = state.samples;
    let rms = 0;
    let p0 = 0;
    let p1 = 0;

    ctx.save();
    ctx.strokeStyle = pal.trace;
    ctx.shadowColor = pal.glow;
    ctx.shadowBlur = 7;
    ctx.lineWidth = 2;
    ctx.beginPath();

    if (buf && buf.length >= 256) {
      const len = Math.min(buf.length, 1024);
      let sumSq = 0;
      for (let x = 0; x < w; x++) {
        const idx = Math.floor((x / w) * len);
        const v = buf[idx];
        sumSq += v * v;
        const y = midY - v * (h * 0.41);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      rms = Math.sqrt(sumSq / w);

      const gLen = Math.min(buf.length, Math.round(state.sampleRate / 60));
      const e0 = goertzelPower(buf, 0, gLen, 1200, state.sampleRate);
      const e1 = goertzelPower(buf, 0, gLen, 2400, state.sampleRate);
      const scale = gLen * gLen * 0.14;
      p0 = Math.min(1, e0 / (scale + 1e-6));
      p1 = Math.min(1, e1 / (scale + 1e-6));
    } else {
      idlePhase += 0.05;
      for (let x = 0; x < w; x += 2) {
        const y = midY + Math.sin(x * 0.03 + idlePhase) * 2.5;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }

    ctx.stroke();
    ctx.restore();

    f0Smooth = f0Smooth * 0.65 + p0 * 0.35;
    f1Smooth = f1Smooth * 0.65 + p1 * 0.35;
    barF0.style.width = `${Math.round(f0Smooth * 100)}%`;
    barF1.style.width = `${Math.round(f1Smooth * 100)}%`;

    const vuTarget = Math.min(1, rms * 2.1);
    vuSmooth = vuSmooth * 0.78 + vuTarget * 0.22;
    const deg = -44 + vuSmooth * 86;
    vuNeedle.style.transform = `translateX(-50%) rotate(${deg.toFixed(1)}deg)`;

    // Cassette mechanics: left spool empties as right spool fills.
    const prog = Math.max(0, Math.min(1, state.progress || 0));
    const leftScale = 1 - prog * 0.36;
    const rightScale = 0.64 + prog * 0.36;
    packLeft.style.transform = `scale(${leftScale.toFixed(3)})`;
    packRight.style.transform = `scale(${rightScale.toFixed(3)})`;

    if (state.active) {
      const dir = state.direction || 1;
      angleLeft = (angleLeft + dir * (2.6 / leftScale)) % 360;
      angleRight = (angleRight + dir * (2.6 / rightScale)) % 360;
      reelLeft.style.transform = `rotate(${angleLeft.toFixed(1)}deg)`;
      reelRight.style.transform = `rotate(${angleRight.toFixed(1)}deg)`;
    }

    shellEl.classList.toggle('engaged', Boolean(state.engaged));
    if (counterEl.textContent !== state.counterText) {
      counterEl.textContent = state.counterText;
    }

    rafId = requestAnimationFrame(render);
  }

  function start() {
    if (!rafId) {
      ctx.fillStyle = themeColor().bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      rafId = requestAnimationFrame(render);
    }
  }

  function stop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  return { setSource, start, stop };
}
