import { encodeFec, decodeFec, encodeNibbleHamming84, decodeNibbleHamming84 } from './fec.js';

export const FSK_PROFILES = {
  '300': { id: '300', label: '300 baud (KCS)', baud: 300, f0: 1200, f1: 2400 },
  '600': { id: '600', label: '600 baud (Fast KCS)', baud: 600, f0: 1200, f1: 2400 },
  '1200': { id: '1200', label: '1200 baud (Turbo)', baud: 1200, f0: 1200, f1: 2400 },
};

const MAGIC_0 = 0x4b; // 'K'
const MAGIC_1 = 0x37; // '7'
const MAX_PACKET_BYTES = 65535;

export function encodeHeaderBytes(byteLength, useFec) {
  const raw = [
    (byteLength >> 8) & 0xff,
    byteLength & 0xff,
    useFec ? 1 : 0,
  ];
  const out = new Uint8Array(6);
  for (let i = 0; i < 3; i++) {
    out[i * 2] = encodeNibbleHamming84(raw[i] & 0x0f);
    out[i * 2 + 1] = encodeNibbleHamming84((raw[i] >> 4) & 0x0f);
  }
  return out;
}

export function decodeHeaderBytes(sixBytes) {
  const raw = [0, 0, 0];
  let corrected = 0;
  let uncorrectable = 0;
  for (let i = 0; i < 3; i++) {
    const lo = decodeNibbleHamming84(sixBytes[i * 2]);
    const hi = decodeNibbleHamming84(sixBytes[i * 2 + 1]);
    corrected += lo.corrected + hi.corrected;
    if (lo.uncorrectable) uncorrectable++;
    if (hi.uncorrectable) uncorrectable++;
    raw[i] = lo.nibble | (hi.nibble << 4);
  }
  const byteLength = (raw[0] << 8) | raw[1];
  const useFec = (raw[2] & 1) === 1;
  return { byteLength, useFec, corrected, uncorrectable };
}

function pushUartByte(bits, byte) {
  bits.push(0); // start bit
  for (let i = 0; i < 8; i++) {
    bits.push((byte >> i) & 1); // LSB first
  }
  bits.push(1); // stop bit
}

export function modulateFsk(packetBytes, {
  sampleRate = 48000,
  profileId = '300',
  useFec = true,
  leadInSec = 0.35,
  tailSec = 0.15,
  amplitude = 0.78,
} = {}) {
  const profile = FSK_PROFILES[profileId] || FSK_PROFILES['300'];
  const headerBytes = encodeHeaderBytes(packetBytes.length, useFec);
  const bodyBytes = useFec ? encodeFec(packetBytes) : packetBytes;

  const bits = [];
  // 0x55 alternates 0/1 every bit in UART 8N1 so receiver locks onto bit timing.
  for (let i = 0; i < 4; i++) pushUartByte(bits, 0x55);
  pushUartByte(bits, MAGIC_0);
  pushUartByte(bits, MAGIC_1);
  for (let i = 0; i < headerBytes.length; i++) pushUartByte(bits, headerBytes[i]);
  for (let i = 0; i < bodyBytes.length; i++) pushUartByte(bits, bodyBytes[i]);

  const leadSamples = Math.round(leadInSec * sampleRate);
  const tailSamples = Math.round(tailSec * sampleRate);
  const samplesPerBit = sampleRate / profile.baud;
  const dataSamples = Math.round(bits.length * samplesPerBit);
  const totalSamples = leadSamples + dataSamples + tailSamples;
  const out = new Float32Array(totalSamples);

  // Continuous phase accumulator prevents clicks at frequency shifts.
  let phase = 0;
  const dLead = (2 * Math.PI * profile.f1) / sampleRate;
  const d0 = (2 * Math.PI * profile.f0) / sampleRate;
  const d1 = (2 * Math.PI * profile.f1) / sampleRate;

  for (let i = 0; i < leadSamples; i++) {
    const env = i < 400 ? i / 400 : 1;
    out[i] = Math.sin(phase) * amplitude * env;
    phase = (phase + dLead) % (2 * Math.PI);
  }

  for (let b = 0; b < bits.length; b++) {
    const start = leadSamples + Math.round(b * samplesPerBit);
    const end = leadSamples + Math.round((b + 1) * samplesPerBit);
    const delta = bits[b] ? d1 : d0;
    for (let i = start; i < end && i < leadSamples + dataSamples; i++) {
      out[i] = Math.sin(phase) * amplitude;
      phase = (phase + delta) % (2 * Math.PI);
    }
  }

  for (let i = 0; i < tailSamples; i++) {
    const idx = leadSamples + dataSamples + i;
    const env = tailSamples - i < 400 ? (tailSamples - i) / 400 : 1;
    out[idx] = Math.sin(phase) * amplitude * env;
    phase = (phase + dLead) % (2 * Math.PI);
  }

  return {
    samples: out,
    sampleRate,
    profile,
    durationSec: totalSamples / sampleRate,
    wireBytes: 2 + headerBytes.length + bodyBytes.length,
    totalBits: bits.length,
  };
}

export function applyTapeWear(samples, sampleRate, {
  hiss = 0,
  dropouts = 0,
  drift = 0,
  seed = 1337,
} = {}) {
  let s = seed >>> 0;
  const rand = () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };

  let working = new Float32Array(samples);

  // Subtle tape speed offset + 1.3 Hz wow/flutter via linear resampling.
  if (Math.abs(drift) > 0.0001) {
    const resampled = new Float32Array(working.length);
    let srcPos = 0;
    for (let i = 0; i < working.length; i++) {
      const t = i / sampleRate;
      const wow = Math.sin(2 * Math.PI * 1.3 * t) * drift * 0.45;
      const step = 1 + drift * 0.65 + wow;
      const lo = Math.floor(srcPos);
      const frac = srcPos - lo;
      if (lo + 1 < working.length) {
        resampled[i] = working[lo] * (1 - frac) + working[lo + 1] * frac;
      } else if (lo < working.length) {
        resampled[i] = working[lo];
      }
      srcPos += step;
    }
    working = resampled;
  }

  // Oxide dropouts attenuate 2-8 ms bursts.
  if (dropouts > 0.001) {
    const minDrop = Math.round(sampleRate * 0.0015);
    const maxDrop = Math.round(sampleRate * 0.006);
    const events = Math.round(dropouts * (working.length / sampleRate) * 4.5);
    for (let e = 0; e < events; e++) {
      const start = Math.floor(rand() * working.length);
      const len = minDrop + Math.floor(rand() * (maxDrop - minDrop));
      const depth = 0.04 + rand() * 0.14;
      for (let i = start; i < start + len && i < working.length; i++) {
        working[i] *= depth;
      }
    }
  }

  // Tape hiss using summed uniforms (lightweight approx-Gaussian).
  if (hiss > 0.001) {
    const amp = hiss * 0.34;
    for (let i = 0; i < working.length; i++) {
      const n = (rand() + rand() + rand() - 1.5) * 1.15;
      let v = working[i] + n * amp;
      if (v > 1) v = 1;
      else if (v < -1) v = -1;
      working[i] = v;
    }
  }

  return working;
}

export function goertzelPower(samples, start, len, freq, sampleRate) {
  if (start < 0 || start + len > samples.length || len <= 0) return 0;
  const omega = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  for (let i = 0; i < len; i++) {
    const q0 = coeff * q1 - q2 + samples[start + i];
    q2 = q1;
    q1 = q0;
  }
  const power = q1 * q1 + q2 * q2 - coeff * q1 * q2;
  return power > 0 ? power : 0;
}

function sampleSoftBit(samples, start, winLen, profile, sampleRate) {
  const e0 = goertzelPower(samples, start, winLen, profile.f0, sampleRate);
  const e1 = goertzelPower(samples, start, winLen, profile.f1, sampleRate);
  const total = e0 + e1;
  if (total < 1e-7) return { bit: 1, conf: 0, energy: 0 };
  const conf = (e1 - e0) / total;
  return { bit: e1 >= e0 ? 1 : 0, conf, energy: total };
}

function readUartByteAt(samples, startSample, spb, winLen, profile, sampleRate) {
  let value = 0;
  let score = 0;
  const sBit = sampleSoftBit(samples, Math.round(startSample), winLen, profile, sampleRate);
  score += -sBit.conf; // start bit wants 0 -> negative conf

  for (let b = 0; b < 8; b++) {
    const pos = Math.round(startSample + (b + 1) * spb);
    const res = sampleSoftBit(samples, pos, winLen, profile, sampleRate);
    if (res.bit) value |= 1 << b;
    score += Math.abs(res.conf);
  }

  const stopBit = sampleSoftBit(samples, Math.round(startSample + 9 * spb), winLen, profile, sampleRate);
  score += stopBit.conf; // stop bit wants 1 -> positive conf

  return {
    value,
    startBit: sBit.bit,
    stopBit: stopBit.bit,
    score,
    energy: sBit.energy,
  };
}

// Re-align on the 1->0 falling edge between previous stop bit and current start bit.
function trackByteEdge(samples, nominalStart, spb, winLen, profile, sampleRate) {
  const searchRadius = Math.max(2, Math.round(spb * 0.28));
  const step = Math.max(1, Math.floor(spb / 10));
  let bestPos = nominalStart;
  let bestScore = -Infinity;

  for (let delta = -searchRadius; delta <= searchRadius; delta += step) {
    const pos = Math.round(nominalStart + delta);
    if (pos - winLen < 0 || pos + winLen >= samples.length) continue;
    // Non-overlapping windows across the stop(1) -> start(0) boundary.
    const prev = sampleSoftBit(samples, pos - winLen, winLen, profile, sampleRate);
    const curr = sampleSoftBit(samples, pos, winLen, profile, sampleRate);
    const edgeScore = prev.conf - curr.conf - Math.abs(delta) / (searchRadius * 6);
    if (edgeScore > bestScore && prev.conf > 0.05 && curr.conf < -0.05) {
      bestScore = edgeScore;
      bestPos = pos;
    }
  }
  return bestPos;
}

function tryProfileDemodulate(samples, sampleRate, profile) {
  const spb = sampleRate / profile.baud;
  const winLen = Math.max(8, Math.round(spb));
  const coarseStep = Math.max(2, Math.round(spb / 8));

  // Scan for the 2-byte "K7" sync header by catching start bits with strong FSK energy.
  const limit = samples.length - Math.round(spb * 80);
  if (limit <= 0) {
    return { ok: false, error: 'Audio clip too short to contain a frame.' };
  }

  const minEnergy = winLen * winLen * 1e-6;
  let lockPos = -1;
  for (let idx = 0; idx < limit; idx += coarseStep) {
    const s0 = sampleSoftBit(samples, idx, winLen, profile, sampleRate);
    if (s0.energy < minEnergy || s0.bit !== 0 || s0.conf > -0.15) continue;

    const b0 = readUartByteAt(samples, idx, spb, winLen, profile, sampleRate);
    if (b0.startBit !== 0 || b0.stopBit !== 1 || b0.value !== MAGIC_0) continue;

    const b1Start = trackByteEdge(samples, idx + 10 * spb, spb, winLen, profile, sampleRate);
    const b1 = readUartByteAt(samples, b1Start, spb, winLen, profile, sampleRate);
    if (b1.startBit === 0 && b1.stopBit === 1 && b1.value === MAGIC_1) {
      // Fine-tune exact sample offset over both sync bytes.
      let bestOffset = idx;
      let bestScore = -Infinity;
      const refine = Math.max(2, Math.round(spb * 0.35));
      for (let off = -refine; off <= refine; off++) {
        const p = idx + off;
        if (p < 0 || p + 20 * spb >= samples.length) continue;
        const t0 = readUartByteAt(samples, p, spb, winLen, profile, sampleRate);
        const t1 = readUartByteAt(samples, p + 10 * spb, spb, winLen, profile, sampleRate);
        if (t0.value === MAGIC_0 && t1.value === MAGIC_1 && t0.score + t1.score > bestScore) {
          bestScore = t0.score + t1.score;
          bestOffset = p;
        }
      }
      lockPos = bestOffset;
      break;
    }
  }

  if (lockPos < 0) {
    return { ok: false, error: `No K7 sync frame found at ${profile.baud} baud.` };
  }

  let cursor = lockPos + 20 * spb;
  const readNextBytes = (count) => {
    const out = new Uint8Array(count);
    let signalSum = 0;
    for (let i = 0; i < count; i++) {
      if (Math.round(cursor + 10 * spb) > samples.length) {
        return { ok: false, error: `Audio truncated at byte ${i} of ${count}.` };
      }
      const aligned = trackByteEdge(samples, cursor, spb, winLen, profile, sampleRate);
      const res = readUartByteAt(samples, aligned, spb, winLen, profile, sampleRate);
      out[i] = res.value;
      signalSum += res.energy;
      cursor = aligned + 10 * spb;
    }
    return { ok: true, bytes: out, avgEnergy: signalSum / Math.max(1, count) };
  };

  const hdrRead = readNextBytes(6);
  if (!hdrRead.ok) return hdrRead;

  const hdr = decodeHeaderBytes(hdrRead.bytes);
  if (hdr.uncorrectable > 0 || hdr.byteLength < 8 || hdr.byteLength > MAX_PACKET_BYTES) {
    return {
      ok: false,
      error: `Corrupt frame header (length=${hdr.byteLength}, header errors=${hdr.uncorrectable}).`,
    };
  }

  const wireLen = hdr.useFec ? hdr.byteLength * 2 : hdr.byteLength;
  const bodyRead = readNextBytes(wireLen);
  if (!bodyRead.ok) return bodyRead;

  let packetBytes;
  let correctedBits = hdr.corrected;
  let uncorrectableNibbles = hdr.uncorrectable;

  if (hdr.useFec) {
    const fecRes = decodeFec(bodyRead.bytes);
    packetBytes = fecRes.data;
    correctedBits += fecRes.correctedBits;
    uncorrectableNibbles += fecRes.uncorrectableNibbles;
  } else {
    packetBytes = bodyRead.bytes;
  }

  return {
    ok: true,
    packetBytes,
    profile,
    useFec: hdr.useFec,
    correctedBits,
    uncorrectableNibbles,
    avgEnergy: bodyRead.avgEnergy,
  };
}

export function demodulateFsk(samples, sampleRate = 48000, profileId = 'auto') {
  if (!(samples instanceof Float32Array) || samples.length === 0) {
    return { ok: false, error: 'Empty audio buffer.' };
  }

  if (profileId !== 'auto' && FSK_PROFILES[profileId]) {
    return tryProfileDemodulate(samples, sampleRate, FSK_PROFILES[profileId]);
  }

  const order = ['300', '600', '1200'];
  let lastError = 'No K7 sync frame detected.';
  for (const id of order) {
    const res = tryProfileDemodulate(samples, sampleRate, FSK_PROFILES[id]);
    if (res.ok) return res;
    lastError = res.error;
  }
  return { ok: false, error: lastError };
}
