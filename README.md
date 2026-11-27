# K7-84 — Acoustic Cassette Data Modem

A browser-based 1980s Kansas City Standard (FSK) cassette tape data deck, rebuilt with modern forward error correction, deflate compression, and AES-256-GCM encryption.

Zero build tools, zero backend, zero runtime dependencies.

## Features

- **Phase-Continuous FSK Modem**: Modulates bytes into 1200 Hz (`0`) and 2400 Hz (`1`) audio at 300, 600, or 1200 baud with UART byte framing so the receiver re-syncs clock edges on every byte.
- **Hamming(8,4) SECDED + Block Interleaving**: Repairs single-bit errors per nibble and detects double-bit errors; 8-byte bit interleaving spreads short tape dropouts across separate codewords.
- **WebCrypto & Compression**: Optional `deflate-raw` compression and PBKDF2-SHA256 + AES-256-GCM encryption before modulation.
- **Tape Wear Simulator**: Inject realistic tape hiss, oxide dropouts, and wow/flutter speed drift to test signal recovery in real time.
- **Live CRT Scope & Cassette Deck**: 60fps phosphor oscilloscope (`P31` green / `P3` amber), Goertzel tone meters, damped VU needle, and counter-linked spinning reels.
- **Three Ways to Transfer**: Internal loopback test, `.wav` export/import, or live acoustic speaker-to-microphone capture.

## Running Locally

Serve the repository over HTTP so ES modules and WebCrypto work cleanly:

```sh
python -m http.server 8080
```

Then open:

- App: `http://localhost:8080/`
- Property & unit tests: `http://localhost:8080/tests/run.html`

## Project Layout

```text
.kiro/                  Kiro steering docs, hooks, and feature specs
src/
  fec.js                CRC-16-CCITT, Hamming(8,4) SECDED, bit interleaving
  packet.js             Packet framing, deflate-raw, PBKDF2 + AES-256-GCM
  wav.js                16-bit PCM RIFF/WAVE writer and chunk parser
  fsk.js                FSK synthesizer, tape wear model, Goertzel demodulator
  crt.js                Canvas CRT scope, tone meters, cassette reel mechanics
  app.js                Deck controls, WebAudio playback, microphone capture
tests/
  pbt.js                Seeded property-based test runner with shrinking
  codec.test.js         Exhaustive, unit, and property-based codec tests
  run.html              Browser test runner
```

## License

MIT — see [LICENSE](LICENSE).
