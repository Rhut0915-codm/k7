import {
  crc16,
  encodeNibbleHamming84,
  decodeNibbleHamming84,
  interleaveBytes,
  deinterleaveBytes,
  encodeFec,
  decodeFec,
} from '../src/fec.js';
import { packPayload, unpackPayload } from '../src/packet.js';
import { encodeWav, decodeWav } from '../src/wav.js';
import { modulateFsk, demodulateFsk, applyTapeWear } from '../src/fsk.js';
import { forAll, gen, assert, assertBytesEqual } from './pbt.js';

export async function runAllTests() {
  const results = [];

  results.push(await testHammingSingleAndDoubleErrors());
  results.push(await forAll(
    'PBT: interleave/deinterleave is an exact involution',
    [gen.bytes(0, 260)],
    (bytes) => {
      const round = deinterleaveBytes(interleaveBytes(bytes));
      assertBytesEqual(bytes, round, 'interleave round-trip');
    },
    { runs: 150, seed: 101 }
  ));

  results.push(await forAll(
    'PBT: FEC repairs up to 8-bit contiguous wire burst per interleaved block',
    [gen.bytes(4, 140), gen.int(0, 56)],
    (bytes, burstStart) => {
      const encoded = encodeFec(bytes);
      const damaged = encoded.slice();
      for (let off = 0; off < damaged.length; off += 8) {
        const width = Math.min(8, damaged.length - off);
        const startBit = burstStart % (width * 8);
        // Corrupt `width` consecutive bits on the wire; deinterleaving scatters
        // them so each Hamming(8,4) codeword suffers at most one bit flip.
        for (let b = 0; b < width; b++) {
          const bitIdx = (startBit + b) % (width * 8);
          damaged[off + (bitIdx >> 3)] ^= 1 << (bitIdx & 7);
        }
      }
      const res = decodeFec(damaged);
      assertBytesEqual(bytes, res.data, 'FEC burst recovery');
      assert(res.uncorrectableNibbles === 0, 'expected zero uncorrectable nibbles');
    },
    { runs: 120, seed: 202 }
  ));

  results.push(await forAll(
    'PBT: CRC-16 detects every single-bit corruption',
    [gen.bytes(1, 300), gen.int(0, 7)],
    (bytes, bit) => {
      const sum = crc16(bytes);
      const idx = bit % bytes.length;
      const corrupted = bytes.slice();
      corrupted[idx] ^= 1 << bit;
      assert(crc16(corrupted) !== sum, 'CRC collision on single-bit flip');
    },
    { runs: 200, seed: 303 }
  ));

  results.push(await forAll(
    'PBT: packet pack/unpack round-trips UTF-8 text (plain + compressed)',
    [gen.utf8(0, 450)],
    async (text) => {
      const { frame } = await packPayload({ kind: 'text', text, compress: true });
      const res = await unpackPayload(frame);
      assert(res.ok, res.error);
      assert(res.kind === 'text', 'expected text kind');
      assert(res.text === text, `text mismatch: ${res.text} !== ${text}`);
    },
    { runs: 60, seed: 404 }
  ));

  results.push(await forAll(
    'PBT: packet pack/unpack round-trips encrypted binary files & rejects wrong keys',
    [gen.bytes(0, 220), gen.utf8(1, 24), gen.utf8(4, 16)],
    async (fileBytes, rawName, passphrase) => {
      const fileName = rawName.replace(/\//g, '_') || 'tape.bin';
      const { frame } = await packPayload({
        kind: 'file',
        fileBytes,
        fileName,
        mimeType: 'application/octet-stream',
        passphrase,
        compress: true,
      });

      const locked = await unpackPayload(frame, '');
      assert(!locked.ok && locked.needsPassphrase, 'should require passphrase');

      const wrong = await unpackPayload(frame, passphrase + '_wrong');
      assert(!wrong.ok && wrong.badPassphrase, 'should reject wrong passphrase');

      const res = await unpackPayload(frame, passphrase);
      assert(res.ok, res.error);
      assert(res.kind === 'file', 'expected file kind');
      assert(res.fileName === fileName, 'filename mismatch');
      assertBytesEqual(fileBytes, res.fileBytes, 'file payload');
    },
    { runs: 15, seed: 505 }
  ));

  results.push(await forAll(
    'PBT: WAV 16-bit PCM encode/decode preserves samples within 1-LSB',
    [gen.int(800, 3200), gen.oneOf([44100, 48000]), gen.float(0.1, 0.95)],
    (len, sampleRate, scale) => {
      const sig = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        sig[i] = Math.sin((2 * Math.PI * 1200 * i) / sampleRate) * scale;
      }
      const wav = encodeWav(sig, sampleRate);
      const parsed = decodeWav(wav);
      assert(parsed.ok, parsed.error);
      assert(parsed.sampleRate === sampleRate, 'sample rate mismatch');
      assert(parsed.samples.length === len, 'sample count mismatch');
      for (let i = 0; i < len; i++) {
        const diff = Math.abs(parsed.samples[i] - sig[i]);
        assert(diff <= 1 / 32767 + 1e-6, `quantization error ${diff} at ${i}`);
      }
    },
    { runs: 40, seed: 606 }
  ));

  results.push(await testWavExtraChunks());

  results.push(await forAll(
    'PBT: FSK modulate/demodulate survives arbitrary silence, gain, and baud modes',
    [gen.bytes(8, 96), gen.oneOf(['300', '600', '1200']), gen.int(0, 8000), gen.float(0.06, 1.0)],
    (payload, profileId, padSamples, gain) => {
      const sampleRate = 48000;
      const mod = modulateFsk(payload, {
        sampleRate,
        profileId,
        useFec: true,
        amplitude: gain,
      });

      const padded = new Float32Array(padSamples + mod.samples.length + 1200);
      padded.set(mod.samples, padSamples);

      const demod = demodulateFsk(padded, sampleRate, 'auto');
      assert(demod.ok, demod.error);
      assertBytesEqual(payload, demod.packetBytes, `FSK ${profileId} round-trip`);
    },
    { runs: 30, seed: 707 }
  ));

  results.push(await forAll(
    'PBT: FSK + Hamming FEC recovers clean frames under hiss, dropouts, and wow drift',
    [gen.bytes(10, 64), gen.int(1, 9999)],
    (payload, seed) => {
      const sampleRate = 48000;
      const mod = modulateFsk(payload, {
        sampleRate,
        profileId: '300',
        useFec: true,
        amplitude: 0.78,
      });
      const worn = applyTapeWear(mod.samples, sampleRate, {
        hiss: 0.22,
        dropouts: 0.3,
        drift: 0.012,
        seed,
      });

      const demod = demodulateFsk(worn, sampleRate, '300');
      assert(demod.ok, demod.error);
      assertBytesEqual(payload, demod.packetBytes, 'noisy tape round-trip');
    },
    { runs: 25, seed: 808 }
  ));

  return results;
}

async function testHammingSingleAndDoubleErrors() {
  try {
    for (let nibble = 0; nibble < 16; nibble++) {
      const code = encodeNibbleHamming84(nibble);
      const clean = decodeNibbleHamming84(code);
      assert(clean.nibble === nibble && clean.corrected === 0 && !clean.uncorrectable);

      for (let b = 0; b < 8; b++) {
        const single = decodeNibbleHamming84(code ^ (1 << b));
        assert(
          single.nibble === nibble && single.corrected === 1 && !single.uncorrectable,
          `Failed 1-bit recovery nibble=${nibble} bit=${b}`
        );

        for (let b2 = b + 1; b2 < 8; b2++) {
          const dbl = decodeNibbleHamming84(code ^ (1 << b) ^ (1 << b2));
          assert(
            dbl.uncorrectable === true,
            `Failed 2-bit detection nibble=${nibble} bits=${b},${b2}`
          );
        }
      }
    }
    return { name: 'Exhaustive: Hamming(8,4) corrects all 1-bit flips & flags all 2-bit flips', ok: true, runs: 16 };
  } catch (err) {
    return { name: 'Exhaustive: Hamming(8,4)', ok: false, error: err.message };
  }
}

async function testWavExtraChunks() {
  try {
    const clean = encodeWav(new Float32Array([0, 0.5, -0.5, 0.25]), 48000);
    // Insert an odd-length LIST chunk between fmt and data to verify RIFF padding logic.
    const listPayload = new Uint8Array([1, 2, 3, 4, 5]);
    const listChunk = new Uint8Array(8 + 6); // 5 bytes + 1 pad byte
    listChunk.set([0x4c, 0x49, 0x53, 0x54], 0);
    new DataView(listChunk.buffer).setUint32(4, listPayload.length, true);
    listChunk.set(listPayload, 8);

    const combined = new Uint8Array(clean.length + listChunk.length);
    combined.set(clean.subarray(0, 36), 0);
    combined.set(listChunk, 36);
    combined.set(clean.subarray(36), 36 + listChunk.length);
    new DataView(combined.buffer).setUint32(4, combined.length - 8, true);

    const res = decodeWav(combined);
    assert(res.ok, res.error);
    assert(res.samples.length === 4, `expected 4 samples, got ${res.samples.length}`);
    return { name: 'Unit: WAV parser skips odd-sized metadata chunks cleanly', ok: true, runs: 1 };
  } catch (err) {
    return { name: 'Unit: WAV parser extra chunks', ok: false, error: err.message };
  }
}
