import { crc16 } from './fec.js';

export const PACKET_VERSION = 0x01;
export const FLAG_COMPRESSED = 1 << 0;
export const FLAG_ENCRYPTED = 1 << 1;
export const FLAG_FILE = 1 << 2;

const te = new TextEncoder();
const td = new TextDecoder();

async function compressDeflate(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function decompressDeflate(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is not supported in this browser.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function deriveAesKey(passphrase, salt) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    te.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptPayload(plainBytes, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plainBytes
  );
  const cipher = new Uint8Array(cipherBuf);
  const out = new Uint8Array(28 + cipher.length);
  out.set(salt, 0);
  out.set(iv, 16);
  out.set(cipher, 28);
  return out;
}

async function decryptPayload(box, passphrase) {
  if (box.length < 29) {
    throw new Error('Encrypted payload is truncated.');
  }
  const salt = box.subarray(0, 16);
  const iv = box.subarray(16, 28);
  const cipher = box.subarray(28);
  const key = await deriveAesKey(passphrase, salt);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    cipher
  );
  return new Uint8Array(plainBuf);
}

export async function packPayload({
  kind = 'text',
  text = '',
  fileBytes = null,
  fileName = 'payload.bin',
  mimeType = 'application/octet-stream',
  passphrase = '',
  compress = true,
}) {
  let flags = 0;
  let inner;

  if (kind === 'file') {
    flags |= FLAG_FILE;
    const rawName = te.encode(fileName).subarray(0, 255);
    const rawMime = te.encode(mimeType).subarray(0, 255);
    const body = fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes || 0);
    inner = new Uint8Array(2 + rawName.length + rawMime.length + body.length);
    inner[0] = rawName.length;
    inner.set(rawName, 1);
    inner[1 + rawName.length] = rawMime.length;
    inner.set(rawMime, 2 + rawName.length);
    inner.set(body, 2 + rawName.length + rawMime.length);
  } else {
    inner = te.encode(text);
  }

  const rawBytes = inner.length;
  let working = inner;

  if (compress && inner.length >= 24) {
    try {
      const zipped = await compressDeflate(inner);
      if (zipped && zipped.length < inner.length) {
        working = zipped;
        flags |= FLAG_COMPRESSED;
      }
    } catch {
      // Skip compression if runtime lacks CompressionStream.
    }
  }

  const compressedBytes = working.length;

  if (passphrase && passphrase.length > 0) {
    working = await encryptPayload(working, passphrase);
    flags |= FLAG_ENCRYPTED;
  }

  const frame = new Uint8Array(6 + working.length + 2);
  frame[0] = PACKET_VERSION;
  frame[1] = flags;
  frame[2] = (working.length >>> 24) & 0xff;
  frame[3] = (working.length >>> 16) & 0xff;
  frame[4] = (working.length >>> 8) & 0xff;
  frame[5] = working.length & 0xff;
  frame.set(working, 6);

  const sum = crc16(frame, 0, 6 + working.length);
  frame[6 + working.length] = (sum >> 8) & 0xff;
  frame[7 + working.length] = sum & 0xff;

  return {
    frame,
    meta: {
      rawBytes,
      compressedBytes,
      packetBytes: frame.length,
      compressed: Boolean(flags & FLAG_COMPRESSED),
      encrypted: Boolean(flags & FLAG_ENCRYPTED),
      kind,
    },
  };
}

export async function unpackPayload(frame, passphrase = '') {
  if (!(frame instanceof Uint8Array) || frame.length < 8) {
    return { ok: false, error: 'Frame too short to be valid.' };
  }

  const version = frame[0];
  if (version !== PACKET_VERSION) {
    return { ok: false, error: `Unsupported packet version: 0x${version.toString(16)}.` };
  }

  const flags = frame[1];
  const bodyLen =
    ((frame[2] << 24) >>> 0) +
    (frame[3] << 16) +
    (frame[4] << 8) +
    frame[5];

  if (6 + bodyLen + 2 !== frame.length) {
    return {
      ok: false,
      error: `Length mismatch (header says ${bodyLen} B, got ${frame.length - 8} B).`,
    };
  }

  const expectedCrc = (frame[6 + bodyLen] << 8) | frame[7 + bodyLen];
  const actualCrc = crc16(frame, 0, 6 + bodyLen);
  if (expectedCrc !== actualCrc) {
    return {
      ok: false,
      crcMismatch: true,
      error: `CRC-16 mismatch (expected 0x${expectedCrc.toString(16).padStart(4, '0')}, got 0x${actualCrc.toString(16).padStart(4, '0')}).`,
    };
  }

  let working = frame.subarray(6, 6 + bodyLen);
  const encrypted = Boolean(flags & FLAG_ENCRYPTED);
  const compressed = Boolean(flags & FLAG_COMPRESSED);
  const isFile = Boolean(flags & FLAG_FILE);

  if (encrypted) {
    if (!passphrase) {
      return {
        ok: false,
        needsPassphrase: true,
        encrypted: true,
        error: 'Payload is AES-256 encrypted. Enter passphrase to unlock.',
      };
    }
    try {
      working = await decryptPayload(working, passphrase);
    } catch {
      return {
        ok: false,
        badPassphrase: true,
        encrypted: true,
        error: 'Decryption failed: wrong passphrase or damaged ciphertext.',
      };
    }
  }

  if (compressed) {
    try {
      working = await decompressDeflate(working);
    } catch {
      return { ok: false, error: 'Deflate decompression failed.' };
    }
  }

  if (isFile) {
    if (working.length < 2) {
      return { ok: false, error: 'Corrupt file header inside payload.' };
    }
    const nameLen = working[0];
    if (1 + nameLen + 1 > working.length) {
      return { ok: false, error: 'Corrupt filename length in file payload.' };
    }
    const fileName = td.decode(working.subarray(1, 1 + nameLen)) || 'decoded.bin';
    const mimeLen = working[1 + nameLen];
    const dataStart = 2 + nameLen + mimeLen;
    if (dataStart > working.length) {
      return { ok: false, error: 'Corrupt MIME length in file payload.' };
    }
    const mimeType = td.decode(working.subarray(2 + nameLen, dataStart)) || 'application/octet-stream';
    const fileBytes = working.slice(dataStart);
    return {
      ok: true,
      kind: 'file',
      fileName,
      mimeType,
      fileBytes,
      encrypted,
      compressed,
      packetBytes: frame.length,
      rawBytes: fileBytes.length,
    };
  }

  const text = td.decode(working);
  return {
    ok: true,
    kind: 'text',
    text,
    encrypted,
    compressed,
    packetBytes: frame.length,
    rawBytes: working.length,
  };
}
