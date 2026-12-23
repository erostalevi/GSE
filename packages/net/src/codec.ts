/** Compact binary form of JSON-like values, used for realtime snapshots. */
const Tag = { Null: 0, False: 1, True: 2, Int: 3, Float: 4, String: 5, Array: 6, Object: 7 } as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_DEPTH = 64;

export function encode(value: unknown): Uint8Array {
  const out: number[] = [];
  const float = new DataView(new ArrayBuffer(8));
  const length = (n: number) => {
    while (n > 127) {
      out.push((n % 128) | 128);
      n = Math.floor(n / 128);
    }
    out.push(n);
  };
  const text = (s: string) => {
    const bytes = encoder.encode(s);
    length(bytes.length);
    for (const byte of bytes) out.push(byte);
  };
  const write = (v: unknown, depth: number) => {
    if (depth > MAX_DEPTH) throw new Error("state is nested too deeply");
    if (v === false) out.push(Tag.False);
    else if (v === true) out.push(Tag.True);
    else if (typeof v === "number" && Number.isFinite(v)) {
      if (Number.isInteger(v) && Math.abs(v) < 2 ** 48) {
        out.push(Tag.Int);
        length(v >= 0 ? v * 2 : -v * 2 - 1);
      } else {
        out.push(Tag.Float);
        float.setFloat64(0, v);
        for (let i = 0; i < 8; i++) out.push(float.getUint8(i));
      }
    } else if (typeof v === "string") {
      out.push(Tag.String);
      text(v);
    } else if (Array.isArray(v)) {
      out.push(Tag.Array);
      length(v.length);
      for (const item of v) write(item, depth + 1);
    } else if (typeof v === "object" && v !== null) {
      const entries = Object.entries(v).filter(([, item]) => item !== undefined);
      out.push(Tag.Object);
      length(entries.length);
      for (const [key, item] of entries) {
        text(key);
        write(item, depth + 1);
      }
    } else {
      out.push(Tag.Null);
    }
  };
  write(value, 0);
  return Uint8Array.from(out);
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
