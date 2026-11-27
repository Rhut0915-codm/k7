import { packPayload, unpackPayload } from './packet.js';
import { encodeWav, decodeWav } from './wav.js';
import { modulateFsk, demodulateFsk, applyTapeWear, FSK_PROFILES } from './fsk.js';
import { createCrtDisplay } from './crt.js';

const PRESETS = {
  boot: {
    title: 'BOOT MANIFEST 1984',
    pass: '',
    text: '10 PRINT "K7-84 READY"\n20 REM KANSAS CITY STANDARD + HAMMING(8,4)\n30 RUN',
  },
  secret: {
    title: 'ENCRYPTED DEAD DROP',
    pass: 'nightshift84',
    text: 'Meet at Pier 7, Locker 402. Passcode: 7741-ALPHA. (Encrypted with AES-256-GCM before audio synthesis)',
  },
  json: {
    title: 'TELEMETRY CONFIG',
    pass: '',
    text: JSON.stringify({ node: 'relay-04', baud: 300, fec: 'hamming84', crc: 'ccitt-16', intervalSec: 60 }, null, 2),
  },
};

const els = {
  phosphorBtn: document.getElementById('phosphorBtn'),
  ledRec: document.getElementById('ledRec'),
  ledRun: document.getElementById('ledRun'),
  ledLock: document.getElementById('ledLock'),
  cassetteShell: document.querySelector('.cassette-shell'),
  cassetteTitleDisplay: document.getElementById('cassetteTitleDisplay'),
  tapeMetaBadge: document.getElementById('tapeMetaBadge'),
  tapeCounter: document.getElementById('tapeCounter'),
  crtStatusText: document.getElementById('crtStatusText'),

  btnSynth: document.getElementById('btnSynth'),
  btnPlay: document.getElementById('btnPlay'),
  btnLoopback: document.getElementById('btnLoopback'),
  btnMic: document.getElementById('btnMic'),
  btnStop: document.getElementById('btnStop'),
  btnRew: document.getElementById('btnRew'),

  tapeTitleInput: document.getElementById('tapeTitleInput'),
  presetSelect: document.getElementById('presetSelect'),
  txModeTabs: document.querySelectorAll('[data-tx-mode]'),
  txTextPanel: document.getElementById('txTextPanel'),
  txFilePanel: document.getElementById('txFilePanel'),
  txTextInput: document.getElementById('txTextInput'),
  txFileDrop: document.getElementById('txFileDrop'),
  txFileInput: document.getElementById('txFileInput'),
  txFileLabel: document.getElementById('txFileLabel'),
  baudSelect: document.getElementById('baudSelect'),
  txPassInput: document.getElementById('txPassInput'),
  fecToggle: document.getElementById('fecToggle'),
  zipToggle: document.getElementById('zipToggle'),

  wearHiss: document.getElementById('wearHiss'),
  wearDropouts: document.getElementById('wearDropouts'),
  wearDrift: document.getElementById('wearDrift'),
  valHiss: document.getElementById('valHiss'),
  valDrop: document.getElementById('valDrop'),
  valDrift: document.getElementById('valDrift'),

  txEstimate: document.getElementById('txEstimate'),
  btnExportWav: document.getElementById('btnExportWav'),
  btnBuild: document.getElementById('btnBuild'),

  wavDrop: document.getElementById('wavDrop'),
  wavFileInput: document.getElementById('wavFileInput'),
  btnMicAction: document.getElementById('btnMicAction'),
  btnMicDecode: document.getElementById('btnMicDecode'),
  rxBaudSelect: document.getElementById('rxBaudSelect'),
  rxPassInput: document.getElementById('rxPassInput'),
  btnUnlock: document.getElementById('btnUnlock'),
  rxBadge: document.getElementById('rxBadge'),
  rxTelemetry: document.getElementById('rxTelemetry'),
  rxTextOut: document.getElementById('rxTextOut'),
  rxFileOut: document.getElementById('rxFileOut'),
  diagLog: document.getElementById('diagLog'),
};

const state = {
  txMode: 'text',
  selectedFile: null,
  tape: null, // { samples, cleanSamples, sampleRate, meta, durationSec, wireBytes }
  progress: 0,
  playback: null, // { ctx, src, startedAt, duration, offsetSamples }
  mic: null, // { ctx, stream, source, analyser, proc, chunks, sampleRate, timeBuf }
  lastDemod: null,
  rewinding: false,
};

const crt = createCrtDisplay({
  canvas: document.getElementById('crtCanvas'),
  barF0: document.getElementById('barF0'),
  barF1: document.getElementById('barF1'),
  vuNeedle: document.getElementById('vuNeedle'),
  reelLeft: document.getElementById('reelLeft'),
  reelRight: document.getElementById('reelRight'),
  packLeft: document.getElementById('packLeft'),
  packRight: document.getElementById('packRight'),
  counterEl: els.tapeCounter,
  shellEl: els.cassetteShell,
});

crt.setSource(() => {
  if (state.mic) {
    state.mic.analyser.getFloatTimeDomainData(state.mic.timeBuf);
    const secs = state.mic.totalSamples / state.mic.sampleRate;
    return {
      active: true,
      engaged: true,
      progress: (secs % 15) / 15,
      samples: state.mic.timeBuf,
      sampleRate: state.mic.sampleRate,
      counterText: formatCounter(Math.round(secs * 10)),
      direction: 1,
    };
  }

  if (state.playback && state.tape) {
    const elapsed = state.playback.ctx.currentTime - state.playback.startedAt;
    const prog = Math.min(1, elapsed / state.tape.durationSec);
    state.progress = prog;
    const idx = Math.min(
      Math.max(0, state.tape.samples.length - 1024),
      Math.floor(elapsed * state.tape.sampleRate)
    );
    const slice = state.tape.samples.subarray(idx, idx + 1024);
    const bytePos = Math.round(prog * state.tape.wireBytes);
    return {
      active: true,
      engaged: true,
      progress: prog,
      samples: slice,
      sampleRate: state.tape.sampleRate,
      counterText: formatCounter(bytePos),
      direction: 1,
    };
  }

  if (state.rewinding) {
    return {
      active: true,
      engaged: false,
      progress: state.progress,
      samples: null,
      sampleRate: 48000,
      counterText: formatCounter(Math.round(state.progress * (state.tape?.wireBytes || 0))),
      direction: -2.4,
    };
  }

  if (state.tape) {
    const previewIdx = Math.min(
      Math.max(0, state.tape.samples.length - 1024),
      Math.floor(state.progress * (state.tape.samples.length - 1024))
    );
    return {
      active: false,
      engaged: false,
      progress: state.progress,
      samples: state.tape.samples.subarray(previewIdx, previewIdx + 1024),
      sampleRate: state.tape.sampleRate,
      counterText: formatCounter(Math.round(state.progress * state.tape.wireBytes)),
      direction: 1,
    };
  }

  return {
    active: false,
    engaged: false,
    progress: 0,
    samples: null,
    sampleRate: 48000,
    counterText: '0000',
    direction: 1,
  };
});

crt.start();

function formatCounter(n) {
  return String(Math.max(0, Math.min(9999, Math.floor(n)))).padStart(4, '0');
}

function logDiag(msg) {
  const ts = new Date().toTimeString().slice(0, 8);
  const line = document.createElement('div');
  line.textContent = `[${ts}] ${msg}`;
  els.diagLog.prepend(line);
}

function setLed(el, on) {
  el.dataset.on = on ? 'true' : 'false';
}

function updateEstimate() {
  const rawLen =
    state.txMode === 'file'
      ? state.selectedFile?.bytes.length || 0
      : new TextEncoder().encode(els.txTextInput.value).length;
  const fecMult = els.fecToggle.checked ? 2 : 1;
  const encOverhead = els.txPassInput.value.length > 0 ? 44 : 0;
  const wireBytes = 8 + (rawLen + 8 + encOverhead) * fecMult;
  const baud = FSK_PROFILES[els.baudSelect.value]?.baud || 300;
  const estSec = 0.5 + (wireBytes * 10) / baud;
  els.txEstimate.textContent = `Est. ${rawLen} B -> ~${estSec.toFixed(1)}s @ ${baud} baud`;
  els.cassetteTitleDisplay.textContent = els.tapeTitleInput.value.trim() || 'UNTITLED DATA REEL';
}

function getWearOptions() {
  return {
    hiss: Number(els.wearHiss.value) / 100,
    dropouts: Number(els.wearDropouts.value) / 100,
    drift: Number(els.wearDrift.value) / 1000,
  };
}

function refreshTapeWithWear() {
  if (!state.tape) return;
  const wear = getWearOptions();
  const hasWear = wear.hiss > 0 || wear.dropouts > 0 || wear.drift > 0;
  state.tape.samples = hasWear
    ? applyTapeWear(state.tape.cleanSamples, state.tape.sampleRate, { ...wear, seed: 8484 })
    : state.tape.cleanSamples;
}

async function buildTape() {
  stopTransport();

  if (state.txMode === 'file' && !state.selectedFile) {
    logDiag('Select a file first or switch to TEXT mode.');
    return;
  }

  setLed(els.ledRec, true);
  els.crtStatusText.textContent = 'SYNTHESIZING FSK SIGNAL...';

  try {
    const packed = await packPayload({
      kind: state.txMode,
      text: els.txTextInput.value,
      fileBytes: state.selectedFile?.bytes || null,
      fileName: state.selectedFile?.name || 'payload.bin',
      mimeType: state.selectedFile?.type || 'application/octet-stream',
      passphrase: els.txPassInput.value,
      compress: els.zipToggle.checked,
    });

    const profileId = els.baudSelect.value;
    const useFec = els.fecToggle.checked;
    const mod = modulateFsk(packed.frame, {
      sampleRate: 48000,
      profileId,
      useFec,
    });

    state.tape = {
      cleanSamples: mod.samples,
      samples: mod.samples,
      sampleRate: mod.sampleRate,
      durationSec: mod.durationSec,
      wireBytes: mod.wireBytes,
      meta: packed.meta,
      profileId,
      useFec,
    };
    refreshTapeWithWear();
    state.progress = 0;

    els.btnPlay.disabled = false;
    els.btnLoopback.disabled = false;
    els.btnExportWav.disabled = false;

    const flagsLabel = [
      packed.meta.compressed ? 'ZIP' : null,
      packed.meta.encrypted ? 'AES' : null,
      useFec ? 'FEC' : 'RAW',
    ]
      .filter(Boolean)
      .join('+');

    els.tapeMetaBadge.textContent = `${mod.wireBytes} B · ${mod.durationSec.toFixed(1)}S`;
    els.crtStatusText.textContent = `READY · ${mod.profile.baud} BAUD · ${flagsLabel}`;
    logDiag(
      `Synthesized ${packed.meta.rawBytes} B -> ${mod.wireBytes} wire B (${mod.durationSec.toFixed(2)}s @ ${mod.profile.baud} baud, ${flagsLabel}).`
    );
  } catch (err) {
    logDiag(`Encode failed: ${err.message}`);
    els.crtStatusText.textContent = 'ENCODE ERROR';
  } finally {
    setTimeout(() => setLed(els.ledRec, false), 220);
  }
}

function playTape() {
  if (!state.tape) return;
  stopTransport();

  const ctx = new AudioContext({ sampleRate: state.tape.sampleRate });
  const buf = ctx.createBuffer(1, state.tape.samples.length, state.tape.sampleRate);
  buf.copyToChannel(state.tape.samples, 0);

  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);

  state.progress = 0;
  state.playback = {
    ctx,
    src,
    startedAt: ctx.currentTime,
  };

  setLed(els.ledRun, true);
  els.btnPlay.classList.add('active');
  els.crtStatusText.textContent = `PLAYING · ${FSK_PROFILES[state.tape.profileId].baud} BAUD`;

  src.onended = () => {
    if (state.playback?.src === src) {
      state.progress = 1;
      stopPlaybackOnly();
      els.crtStatusText.textContent = 'END OF TAPE';
    }
  };
  src.start();
}

function stopPlaybackOnly() {
  if (state.playback) {
    try {
      state.playback.src.onended = null;
      state.playback.src.stop();
      state.playback.ctx.close();
    } catch {
      // Ignore already stopped context.
    }
    state.playback = null;
  }
  setLed(els.ledRun, false);
  els.btnPlay.classList.remove('active');
}

function stopMicCapture(silent = false) {
  if (!state.mic) return;
  try {
    state.mic.proc.disconnect();
    state.mic.source.disconnect();
    state.mic.stream.getTracks().forEach((t) => t.stop());
    state.mic.ctx.close();
  } catch {
    // Ignore close errors.
  }
  const captured = mergeFloatChunks(state.mic.chunks, state.mic.totalSamples);
  const sampleRate = state.mic.sampleRate;
  state.mic = null;
  setLed(els.ledRun, false);
  els.btnMic.classList.remove('active');
  els.btnMicAction.textContent = 'START MIC CAPTURE';
  if (!silent) {
    els.crtStatusText.textContent = `CAPTURED ${(captured.length / sampleRate).toFixed(1)}S`;
  }
  return { samples: captured, sampleRate };
}

function stopTransport() {
  stopPlaybackOnly();
  if (state.mic) {
    const cap = stopMicCapture();
    state.lastMicBuffer = cap;
    els.btnMicDecode.disabled = !(cap && cap.samples.length > 0);
  }
  state.rewinding = false;
  setLed(els.ledRun, false);
}

function rewindTape() {
  stopTransport();
  if (!state.tape || state.progress <= 0) {
    state.progress = 0;
    return;
  }
  state.rewinding = true;
  els.crtStatusText.textContent = 'REWINDING...';
  const step = () => {
    if (!state.rewinding) return;
    state.progress = Math.max(0, state.progress - 0.08);
    if (state.progress <= 0) {
      state.rewinding = false;
      els.crtStatusText.textContent = 'AT START OF TAPE';
      return;
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

async function runLoopbackDecode() {
  if (!state.tape) return;
  stopTransport();
  refreshTapeWithWear();
  logDiag('Running internal loopback demodulation...');
  await decodeSignalBuffer(state.tape.samples, state.tape.sampleRate, state.tape.profileId);
}

async function decodeSignalBuffer(samples, sampleRate, profileId = els.rxBaudSelect.value) {
  setLed(els.ledLock, false);
  els.rxBadge.className = 'status-pill';
  els.rxBadge.textContent = 'SCANNING';

  const demod = demodulateFsk(samples, sampleRate, profileId);
  if (!demod.ok) {
    els.rxBadge.className = 'status-pill err';
    els.rxBadge.textContent = 'NO LOCK';
    els.rxTelemetry.textContent = demod.error;
    els.crtStatusText.textContent = 'DEMOD FAILED';
    logDiag(`RX error: ${demod.error}`);
    return;
  }

  state.lastDemod = demod;
  setLed(els.ledLock, true);
  await unpackAndRender(demod);
}

async function unpackAndRender(demod) {
  const pass = els.rxPassInput.value || els.txPassInput.value;
  const pkt = await unpackPayload(demod.packetBytes, pass);

  const fecNote = demod.useFec
    ? `FEC fixed ${demod.correctedBits}b${demod.uncorrectableNibbles ? ` (${demod.uncorrectableNibbles} uncorrectable)` : ''}`
    : 'No FEC';

  if (!pkt.ok) {
    els.rxBadge.className = 'status-pill err';
    els.rxBadge.textContent = pkt.needsPassphrase || pkt.badPassphrase ? 'LOCKED' : 'CRC FAIL';
    els.rxTelemetry.textContent = `${demod.profile.baud} baud · ${fecNote}`;
    els.rxTextOut.textContent = pkt.error;
    els.rxFileOut.classList.add('hidden');
    els.btnUnlock.disabled = !(pkt.needsPassphrase || pkt.badPassphrase);
    if (pkt.needsPassphrase) els.rxPassInput.focus();
    logDiag(`RX ${pkt.error}`);
    return;
  }

  els.btnUnlock.disabled = true;
  els.rxBadge.className = 'status-pill ok';
  els.rxBadge.textContent = 'CRC OK';
  els.rxTelemetry.textContent = `${demod.profile.baud} baud · ${pkt.rawBytes} B · ${fecNote}${pkt.compressed ? ' · deflated' : ''}${pkt.encrypted ? ' · AES-256' : ''}`;
  els.crtStatusText.textContent = `LOCKED · ${demod.profile.baud} BAUD · CRC OK`;

  if (pkt.kind === 'file') {
    els.rxTextOut.textContent = `[FILE] ${pkt.fileName} (${pkt.fileBytes.length} bytes, ${pkt.mimeType})`;
    renderDecodedFile(pkt);
  } else {
    els.rxFileOut.classList.add('hidden');
    els.rxFileOut.innerHTML = '';
    els.rxTextOut.textContent = pkt.text;
  }

  logDiag(`Decoded ${pkt.rawBytes} B (${demod.profile.baud} baud, ${fecNote}).`);
}

function renderDecodedFile(pkt) {
  const blob = new Blob([pkt.fileBytes], { type: pkt.mimeType });
  const url = URL.createObjectURL(blob);
  els.rxFileOut.innerHTML = '';

  if (pkt.mimeType.startsWith('image/')) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = pkt.fileName;
    els.rxFileOut.appendChild(img);
  }

  const info = document.createElement('span');
  info.textContent = `${pkt.fileName} (${pkt.fileBytes.length} B)`;

  const dl = document.createElement('a');
  dl.href = url;
  dl.download = pkt.fileName;
  dl.className = 'btn-secondary';
  dl.style.textDecoration = 'none';
  dl.textContent = 'SAVE FILE';

  els.rxFileOut.append(info, dl);
  els.rxFileOut.classList.remove('hidden');
}

async function toggleMicCapture() {
  if (state.mic) {
    const cap = stopMicCapture();
    state.lastMicBuffer = cap;
    els.btnMicDecode.disabled = !(cap && cap.samples.length > 0);
    if (cap && cap.samples.length > 0) {
      await decodeSignalBuffer(cap.samples, cap.sampleRate);
    }
    return;
  }

  stopTransport();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;

    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const micState = {
      ctx,
      stream,
      source,
      analyser,
      proc,
      chunks: [],
      totalSamples: 0,
      sampleRate: ctx.sampleRate,
      timeBuf: new Float32Array(1024),
    };

    proc.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      micState.chunks.push(new Float32Array(ch));
      micState.totalSamples += ch.length;
    };

    source.connect(analyser);
    analyser.connect(proc);
    proc.connect(ctx.destination);

    state.mic = micState;
    setLed(els.ledRun, true);
    els.btnMic.classList.add('active');
    els.btnMicAction.textContent = 'STOP & DECODE MIC';
    els.btnMicDecode.disabled = false;
    els.crtStatusText.textContent = `LISTENING (${ctx.sampleRate} HZ)`;
    logDiag(`Microphone open @ ${ctx.sampleRate} Hz. Play tape audio now.`);
  } catch (err) {
    logDiag(`Microphone unavailable: ${err.message}`);
  }
}

function mergeFloatChunks(chunks, total) {
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

async function handleWavFile(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  const parsed = decodeWav(buf);
  if (!parsed.ok) {
    logDiag(`WAV load failed: ${parsed.error}`);
    return;
  }
  logDiag(`Loaded ${file.name} (${parsed.sampleRate} Hz, ${(parsed.samples.length / parsed.sampleRate).toFixed(1)}s).`);
  await decodeSignalBuffer(parsed.samples, parsed.sampleRate);
}

function wireDropzone(zone, onFile) {
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('drag');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('drag');
    if (e.dataTransfer?.files?.[0]) onFile(e.dataTransfer.files[0]);
  });
}

async function loadTxFile(file) {
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  state.selectedFile = {
    name: file.name,
    type: file.type || 'application/octet-stream',
    bytes,
  };
  els.txFileLabel.textContent = `${file.name} (${bytes.length} B)`;
  updateEstimate();
}

// Event bindings
els.phosphorBtn.addEventListener('click', () => {
  const next = document.body.dataset.phosphor === 'p3' ? 'p31' : 'p3';
  document.body.dataset.phosphor = next;
  els.phosphorBtn.textContent = next === 'p3' ? 'CRT: P3 AMBER' : 'CRT: P31 GREEN';
});

els.txModeTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.txMode = btn.dataset.txMode;
    els.txModeTabs.forEach((b) => b.classList.toggle('active', b === btn));
    els.txTextPanel.classList.toggle('hidden', state.txMode !== 'text');
    els.txFilePanel.classList.toggle('hidden', state.txMode !== 'file');
    updateEstimate();
  });
});

els.presetSelect.addEventListener('change', () => {
  const p = PRESETS[els.presetSelect.value];
  if (!p) return;
  els.txModeTabs[0].click();
  els.tapeTitleInput.value = p.title;
  els.txPassInput.value = p.pass;
  els.txTextInput.value = p.text;
  updateEstimate();
});

[els.tapeTitleInput, els.txTextInput, els.txPassInput, els.baudSelect, els.fecToggle].forEach((el) => {
  el.addEventListener('input', updateEstimate);
  el.addEventListener('change', updateEstimate);
});

[els.wearHiss, els.wearDropouts, els.wearDrift].forEach((el) => {
  el.addEventListener('input', () => {
    els.valHiss.textContent = `${els.wearHiss.value}%`;
    els.valDrop.textContent = `${els.wearDropouts.value}%`;
    els.valDrift.textContent = `${(Number(els.wearDrift.value) / 10).toFixed(1)}%`;
    refreshTapeWithWear();
  });
});

els.txFileInput.addEventListener('change', () => loadTxFile(els.txFileInput.files?.[0]));
wireDropzone(els.txFileDrop, loadTxFile);

els.wavFileInput.addEventListener('change', () => handleWavFile(els.wavFileInput.files?.[0]));
wireDropzone(els.wavDrop, handleWavFile);

els.btnBuild.addEventListener('click', buildTape);
els.btnSynth.addEventListener('click', buildTape);
els.btnPlay.addEventListener('click', playTape);
els.btnLoopback.addEventListener('click', runLoopbackDecode);
els.btnStop.addEventListener('click', stopTransport);
els.btnRew.addEventListener('click', rewindTape);
els.btnMic.addEventListener('click', toggleMicCapture);
els.btnMicAction.addEventListener('click', toggleMicCapture);

els.btnMicDecode.addEventListener('click', async () => {
  const cap = state.mic ? stopMicCapture() : state.lastMicBuffer;
  if (cap && cap.samples.length > 0) {
    state.lastMicBuffer = cap;
    await decodeSignalBuffer(cap.samples, cap.sampleRate);
  }
});

els.btnExportWav.addEventListener('click', () => {
  if (!state.tape) return;
  refreshTapeWithWear();
  const wavBytes = encodeWav(state.tape.samples, state.tape.sampleRate);
  const blob = new Blob([wavBytes], { type: 'audio/wav' });
  const a = document.createElement('a');
  const slug = (els.tapeTitleInput.value.trim() || 'k7-tape')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  a.href = URL.createObjectURL(blob);
  a.download = `${slug || 'k7-tape'}.wav`;
  a.click();
  logDiag(`Exported ${a.download} (${wavBytes.length} B).`);
});

els.btnUnlock.addEventListener('click', async () => {
  if (state.lastDemod) {
    await unpackAndRender(state.lastDemod);
  }
});

updateEstimate();
await buildTape();
