export function crc16(bytes, start = 0, end = bytes.length) {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function popcount8(x) {
  let n = x & 0xff;
  n = n - ((n >> 1) & 0x55);
  n = (n & 0x33) + ((n >> 2) & 0x33);
  return (((n + (n >> 4)) & 0x0f) * 0x01) & 0xff;
}

// Hamming(8,4) SECDED layout per byte:
// bit 0: overall even parity across bits 1..7
// bits 1,2,4: parity bits p1, p2, p4
// bits 3,5,6,7: data nibble bits d0..d3
export function encodeNibbleHamming84(nibble) {
  const d0 = nibble & 1;
  const d1 = (nibble >> 1) & 1;
  const d2 = (nibble >> 2) & 1;
  const d3 = (nibble >> 3) & 1;

  const p1 = d0 ^ d1 ^ d3;
  const p2 = d0 ^ d2 ^ d3;
  const p4 = d1 ^ d2 ^ d3;

  let code =
    (p1 << 1) |
    (p2 << 2) |
    (d0 << 3) |
    (p4 << 4) |
    (d1 << 5) |
    (d2 << 6) |
    (d3 << 7);

  if (popcount8(code) & 1) {
    code |= 1;
  }
  return code;
}

export function decodeNibbleHamming84(code) {
  const c = code & 0xff;
  const bit = (k) => (c >> k) & 1;

  const s1 = bit(1) ^ bit(3) ^ bit(5) ^ bit(7);
  const s2 = bit(2) ^ bit(3) ^ bit(6) ^ bit(7);
  const s4 = bit(4) ^ bit(5) ^ bit(6) ^ bit(7);
  const syndrome = s1 | (s2 << 1) | (s4 << 2);
  const oddTotal = (popcount8(c) & 1) === 1;

  let fixed = c;
  let corrected = 0;
  let uncorrectable = false;

  if (syndrome === 0) {
    if (oddTotal) {
      // Single-bit flip in overall parity bit 0; nibble bits are intact.
      fixed ^= 1;
      corrected = 1;
    }
  } else if (oddTotal) {
    fixed ^= 1 << syndrome;
    corrected = 1;
  } else {
    uncorrectable = true;
  }

  const nibble =
    ((fixed >> 3) & 1) |
    (((fixed >> 5) & 1) << 1) |
    (((fixed >> 6) & 1) << 2) |
    (((fixed >> 7) & 1) << 3);

  return { nibble, corrected, uncorrectable };
}

// Bit-interleave across up to 8-byte blocks so short burst dropouts hit
// at most 1 bit per codeword and stay repairable by Hamming(8,4).
export function interleaveBytes(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let offset = 0; offset < bytes.length; offset += 8) {
    const width = Math.min(8, bytes.length - offset);
    let writePos = 0;
    for (let bitPos = 0; bitPos < 8; bitPos++) {
      for (let row = 0; row < width; row++) {
        const bit = (bytes[offset + row] >> bitPos) & 1;
        if (bit) {
          out[offset + (writePos >> 3)] |= 1 << (writePos & 7);
        }
        writePos++;
      }
    }
  }
  return out;
}

export function deinterleaveBytes(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let offset = 0; offset < bytes.length; offset += 8) {
    const width = Math.min(8, bytes.length - offset);
    let readPos = 0;
    for (let bitPos = 0; bitPos < 8; bitPos++) {
      for (let row = 0; row < width; row++) {
        const bit = (bytes[offset + (readPos >> 3)] >> (readPos & 7)) & 1;
        if (bit) {
          out[offset + row] |= 1 << bitPos;
        }
        readPos++;
      }
    }
  }
  return out;
}

export function encodeFec(bytes) {
  const expanded = new Uint8Array(bytes.length * 2);
  for (let i = 0; i < bytes.length; i++) {
    expanded[i * 2] = encodeNibbleHamming84(bytes[i] & 0x0f);
    expanded[i * 2 + 1] = encodeNibbleHamming84((bytes[i] >> 4) & 0x0f);
  }
  return interleaveBytes(expanded);
}

export function decodeFec(bytes) {
  const deinterleaved = deinterleaveBytes(bytes);
  const outLen = Math.floor(deinterleaved.length / 2);
  const data = new Uint8Array(outLen);
  let correctedBits = 0;
  let uncorrectableNibbles = 0;

  for (let i = 0; i < outLen; i++) {
    const lo = decodeNibbleHamming84(deinterleaved[i * 2]);
    const hi = decodeNibbleHamming84(deinterleaved[i * 2 + 1]);
    correctedBits += lo.corrected + hi.corrected;
    if (lo.uncorrectable) uncorrectableNibbles++;
    if (hi.uncorrectable) uncorrectableNibbles++;
    data[i] = lo.nibble | (hi.nibble << 4);
  }

  return { data, correctedBits, uncorrectableNibbles };
}
