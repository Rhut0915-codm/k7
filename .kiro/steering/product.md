---
inclusion: always
---

# k7 Product Context

`k7` revives 1980s Kansas City Standard (KCS) audio cassette data storage as an offline-first browser acoustic modem and signal workbench.

## Core Goals
- Encode plain text or small files into standard 16-bit PCM `.wav` audio using phase-continuous FSK tones (1200 Hz / 2400 Hz).
- Support optional zlib compression (`deflate-raw`) and WebCrypto AES-256-GCM encryption before modulation.
- Recover data reliably over `.wav` upload, internal loopback, or live microphone capture using Goertzel tone detection, clock alignment, and Hamming(8,4) forward error correction with interleaving.
- Render honest real-time telemetry (oscilloscope trace, mark/space energy bars, VU meter, reel motion, and bit-error repair counts).

## Non-Goals
- No backend server, external APIs, or cloud storage.
- No third-party runtime dependencies or build toolchains required to run or host.
