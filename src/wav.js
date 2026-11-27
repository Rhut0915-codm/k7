export function encodeWav(samples, sampleRate = 48000) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM integer
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    let s = samples[i];
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    const pcm = Math.max(-32768, Math.min(32767, Math.round(s * 32768)));
    view.setInt16(offset, pcm, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function decodeWav(arrayBuffer) {
  const buf = arrayBuffer instanceof Uint8Array ? arrayBuffer.buffer.slice(
    arrayBuffer.byteOffset,
    arrayBuffer.byteOffset + arrayBuffer.byteLength
  ) : arrayBuffer;

  if (buf.byteLength < 44) {
    return { ok: false, error: 'File too small to be a WAV recording.' };
  }

  const view = new DataView(buf);
  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    return { ok: false, error: 'Missing RIFF/WAVE header.' };
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= buf.byteLength) {
    const id = readAscii(view, pos, 4);
    const size = view.getUint32(pos + 4, true);
    const bodyStart = pos + 8;

    if (id === 'fmt ' && bodyStart + 16 <= buf.byteLength) {
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (id === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(size, buf.byteLength - bodyStart);
      break;
    }

    // RIFF chunks are padded to an even byte boundary.
    pos = bodyStart + size + (size & 1);
  }

  if (dataOffset < 0 || channels < 1 || sampleRate < 8000) {
    return { ok: false, error: 'Invalid or missing fmt/data WAV chunks.' };
  }

  if (audioFormat !== 1 && audioFormat !== 3) {
    return { ok: false, error: `Unsupported WAV format code ${audioFormat}.` };
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameBytes = bytesPerSample * channels;
  if (!Number.isInteger(bytesPerSample) || frameBytes <= 0) {
    return { ok: false, error: `Unsupported bit depth: ${bitsPerSample}.` };
  }

  const frameCount = Math.floor(dataSize / frameBytes);
  const samples = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch++) {
      const ptr = dataOffset + i * frameBytes + ch * bytesPerSample;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sum += view.getFloat32(ptr, true);
      } else if (bitsPerSample === 16) {
        sum += view.getInt16(ptr, true) / 32768;
      } else if (bitsPerSample === 8) {
        sum += (view.getUint8(ptr) - 128) / 128;
      } else if (bitsPerSample === 24) {
        const b0 = view.getUint8(ptr);
        const b1 = view.getUint8(ptr + 1);
        const b2 = view.getUint8(ptr + 2);
        let val = b0 | (b1 << 8) | (b2 << 16);
        if (val & 0x800000) val |= ~0xffffff;
        sum += val / 8388608;
      } else {
        return { ok: false, error: `Unsupported PCM bit depth: ${bitsPerSample}.` };
      }
    }
    samples[i] = sum / channels;
  }

  return { ok: true, sampleRate, samples, channels, bitsPerSample };
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

function readAscii(view, offset, len) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}
