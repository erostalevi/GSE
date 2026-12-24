/** Compact binary form of JSON-like values, used for realtime snapshots. */
const Tag = { Null: 0, False: 1, True: 2, Int: 3, Float: 4, String: 5, Array: 6, Object: 7 } as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_DEPTH = 64;

// Reused between calls; encode() is synchronous and returns a copy.
let buffer = new Uint8Array(4096);
let view = new DataView(buffer.buffer);
let used = 0;

function reserve(bytes: number): void {
  if (used + bytes <= buffer.length) return;
  const next = new Uint8Array(Math.max(buffer.length * 2, used + bytes));
  next.set(buffer.subarray(0, used));
  buffer = next;
  view = new DataView(buffer.buffer);
}

function byte(value: number): void {
  reserve(1);
  buffer[used++] = value;
}

function varint(n: number): void {
  while (n > 127) {
    byte((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  byte(n);
}

function text(value: string): void {
  // Short plain keys, the common case, avoid the encoder.
  if (value.length < 64) {
    reserve(value.length + 1);
    let i = 0;
    while (i < value.length && value.charCodeAt(i) < 128) i++;
    if (i === value.length) {
      buffer[used++] = i;
      for (let k = 0; k < i; k++) buffer[used++] = value.charCodeAt(k);
      return;
    }
  }
  const bytes = encoder.encode(value);
  varint(bytes.length);
  reserve(bytes.length);
  buffer.set(bytes, used);
  used += bytes.length;
}

function write(v: unknown, depth: number): void {
  if (depth > MAX_DEPTH) throw new Error("state is nested too deeply");
  if (v === false) byte(Tag.False);
  else if (v === true) byte(Tag.True);
  else if (typeof v === "number" && Number.isFinite(v)) {
    if (Number.isInteger(v) && Math.abs(v) < 2 ** 48) {
      byte(Tag.Int);
      varint(v >= 0 ? v * 2 : -v * 2 - 1);
    } else {
      byte(Tag.Float);
      reserve(8);
      view.setFloat64(used, v);
      used += 8;
    }
  } else if (typeof v === "string") {
    byte(Tag.String);
    text(v);
  } else if (Array.isArray(v)) {
    byte(Tag.Array);
    varint(v.length);
    for (const item of v) write(item, depth + 1);
  } else if (typeof v === "object" && v !== null) {
    const keys = Object.keys(v).filter((key) => (v as Record<string, unknown>)[key] !== undefined);
    byte(Tag.Object);
    varint(keys.length);
    for (const key of keys) {
      text(key);
      write((v as Record<string, unknown>)[key], depth + 1);
    }
  } else {
    byte(Tag.Null);
  }
}

export function encode(value: unknown): Uint8Array {
  used = 0;
  write(value, 0);
  return buffer.slice(0, used);
}

export function decode(bytes: Uint8Array): unknown {
  let at = 0;
  const byte = () => {
    if (at >= bytes.length) throw new Error("truncated message");
    return bytes[at++];
  };
  const length = () => {
    let n = 0;
    for (let scale = 1; scale <= 2 ** 49; scale *= 128) {
      const b = byte();
      n += (b & 127) * scale;
      if (b < 128) return n;
    }
    throw new Error("number too large");
  };
  const take = (n: number) => {
    if (n > bytes.length - at) throw new Error("truncated message");
    return bytes.subarray(at, (at += n));
  };
  const text = () => decoder.decode(take(length()));
  const read = (depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new Error("message nested too deeply");
    switch (byte()) {
      case Tag.Null: return null;
      case Tag.False: return false;
      case Tag.True: return true;
      case Tag.Int: {
        const n = length();
        return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
      }
      case Tag.Float: {
        const part = take(8);
        return new DataView(part.buffer, part.byteOffset, 8).getFloat64(0);
      }
      case Tag.String: return text();
      case Tag.Array: {
        const list: unknown[] = [];
        for (let i = length(); i > 0; i--) list.push(read(depth + 1));
        return list;
      }
      case Tag.Object: {
        const entries: [string, unknown][] = [];
        for (let i = length(); i > 0; i--) entries.push([text(), read(depth + 1)]);
        // fromEntries defines own properties, so "__proto__" stays harmless data.
        return Object.fromEntries(entries);
      }
      default: throw new Error("unknown value type");
    }
  };
  return read(0);
}
