export function createRng(seed = 20261126) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export const gen = {
  int(min, max) {
    return {
      sample(rng) {
        return min + Math.floor(rng() * (max - min + 1));
      },
      shrink(val) {
        if (val === min) return [];
        const mid = min + Math.trunc((val - min) / 2);
        return mid === val ? [min] : [min, mid];
      },
    };
  },

  float(min, max) {
    return {
      sample(rng) {
        return min + rng() * (max - min);
      },
      shrink() {
        return [];
      },
    };
  },

  bytes(minLen, maxLen) {
    return {
      sample(rng) {
        const len = minLen + Math.floor(rng() * (maxLen - minLen + 1));
        const arr = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          arr[i] = Math.floor(rng() * 256);
        }
        return arr;
      },
      shrink(arr) {
        if (arr.length <= minLen) return [];
        const mid = Math.max(minLen, Math.floor(arr.length / 2));
        return [arr.slice(0, mid), arr.slice(arr.length - mid)];
      },
    };
  },

  utf8(minLen, maxLen) {
    const alphabet =
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,!?-_:;/@#\n{}[]()+=*~';
    return {
      sample(rng) {
        const len = minLen + Math.floor(rng() * (maxLen - minLen + 1));
        let out = '';
        for (let i = 0; i < len; i++) {
          out += alphabet[Math.floor(rng() * alphabet.length)];
        }
        return out;
      },
      shrink(str) {
        if (str.length <= minLen) return [];
        const mid = Math.max(minLen, Math.floor(str.length / 2));
        return [str.slice(0, mid)];
      },
    };
  },

  oneOf(items) {
    return {
      sample(rng) {
        return items[Math.floor(rng() * items.length)];
      },
      shrink() {
        return [];
      },
    };
  },
};

export function assert(cond, msg = 'Assertion failed') {
  if (!cond) throw new Error(msg);
}

export function assertBytesEqual(a, b, label = 'byte arrays') {
  if (a.length !== b.length) {
    throw new Error(`${label} length mismatch: expected ${a.length}, got ${b.length}`);
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      throw new Error(`${label} differ at index ${i}: expected 0x${a[i].toString(16)}, got 0x${b[i].toString(16)}`);
    }
  }
}

export async function forAll(name, generators, propFn, { runs = 100, seed = 42 } = {}) {
  const rng = createRng(seed);

  for (let r = 0; r < runs; r++) {
    const args = generators.map((g) => g.sample(rng));
    try {
      await propFn(...args, r);
    } catch (err) {
      let shrunk = args;
      for (let i = 0; i < generators.length; i++) {
        for (const candidate of generators[i].shrink(shrunk[i])) {
          const next = shrunk.slice();
          next[i] = candidate;
          try {
            await propFn(...next, r);
          } catch {
            shrunk = next;
          }
        }
      }
      return {
        name,
        ok: false,
        runs: r + 1,
        seed,
        counterexample: shrunk.map((v) =>
          v instanceof Uint8Array ? `Uint8Array(${v.length})` : JSON.stringify(v)
        ),
        error: err?.message || String(err),
      };
    }
  }

  return { name, ok: true, runs, seed };
}
