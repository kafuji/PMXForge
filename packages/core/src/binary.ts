import type { Vec3, Vec4 } from "./model.ts";

export class PmxFormatError extends Error {
  override name = "PmxFormatError";
}

export class BinaryReader {
  offset = 0;
  readonly bytes: Uint8Array;
  private readonly view: DataView;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private take(size: number): number {
    const at = this.offset;
    if (size < 0 || at + size > this.bytes.length) {
      throw new PmxFormatError(`ファイルが途中で終わっています（位置 ${at}、必要 ${size} バイト）`);
    }
    this.offset = at + size;
    return at;
  }

  u8(): number { return this.view.getUint8(this.take(1)); }
  u16(): number { return this.view.getUint16(this.take(2), true); }
  i32(): number { return this.view.getInt32(this.take(4), true); }
  f32(): number { return this.view.getFloat32(this.take(4), true); }
  vec3(): Vec3 { return [this.f32(), this.f32(), this.f32()]; }
  vec4(): Vec4 { return [this.f32(), this.f32(), this.f32(), this.f32()]; }
  raw(size: number): Uint8Array { const at = this.take(size); return this.bytes.slice(at, at + size); }

  floats(target: Float32Array, start: number, count: number): void {
    const at = this.take(count * 4);
    for (let i = 0; i < count; i++) target[start + i] = this.view.getFloat32(at + i * 4, true);
  }

  /** 要素数。1要素の最小バイト数から見て残りに収まらない値は、壊れたファイルとして弾く。 */
  count(minBytes: number): number {
    const n = this.i32();
    if (n < 0 || n * minBytes > this.bytes.length - this.offset) {
      throw new PmxFormatError(`要素数 ${n} が不正です（位置 ${this.offset - 4}）`);
    }
    return n;
  }

  index(size: number): number {
    const at = this.take(size);
    return size === 1 ? this.view.getInt8(at) : size === 2 ? this.view.getInt16(at, true) : this.view.getInt32(at, true);
  }

  /** 頂点番号は1・2バイトのとき符号なし。 */
  vertexIndex(size: number): number {
    const at = this.take(size);
    return size === 1 ? this.view.getUint8(at) : size === 2 ? this.view.getUint16(at, true) : this.view.getInt32(at, true);
  }
}

export class BinaryWriter {
  private bytes: Uint8Array<ArrayBuffer>;
  private view: DataView;
  private length = 0;

  constructor(capacity: number) {
    this.bytes = new Uint8Array(Math.max(capacity, 1024));
    this.view = new DataView(this.bytes.buffer);
  }

  private grow(size: number): number {
    const at = this.length;
    this.length = at + size;
    if (this.length > this.bytes.length) {
      const next = new Uint8Array(Math.max(this.bytes.length * 2, this.length));
      next.set(this.bytes);
      this.bytes = next;
      this.view = new DataView(next.buffer);
    }
    return at;
  }

  u8(v: number): void { const at = this.grow(1); this.view.setUint8(at, v); }
  u16(v: number): void { const at = this.grow(2); this.view.setUint16(at, v, true); }
  i32(v: number): void { const at = this.grow(4); this.view.setInt32(at, v, true); }
  f32(v: number): void { const at = this.grow(4); this.view.setFloat32(at, v, true); }
  vec(v: readonly number[]): void { for (const x of v) this.f32(x); }
  raw(v: Uint8Array): void { const at = this.grow(v.length); this.bytes.set(v, at); }

  floats(source: Float32Array, start: number, count: number): void {
    const at = this.grow(count * 4);
    for (let i = 0; i < count; i++) this.view.setFloat32(at + i * 4, source[start + i], true);
  }

  index(size: number, v: number): void {
    const at = this.grow(size);
    if (size === 1) this.view.setInt8(at, v);
    else if (size === 2) this.view.setInt16(at, v, true);
    else this.view.setInt32(at, v, true);
  }

  finish(): Uint8Array<ArrayBuffer> { return this.bytes.slice(0, this.length); }
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const utf8Encoder = new TextEncoder();

export function readText(r: BinaryReader, encoding: 0 | 1): string {
  const size = r.count(1);
  const raw = r.raw(size);
  if (encoding === 1) {
    try {
      return utf8Decoder.decode(raw);
    } catch {
      throw new PmxFormatError(`UTF-8として読めない文字列があります（位置 ${r.offset - size}）`);
    }
  }
  if (size % 2 !== 0) throw new PmxFormatError(`UTF-16文字列の長さが奇数です（位置 ${r.offset - size}）`);
  // TextDecoderは対になっていないサロゲートを置き換えてしまうので、符号単位のまま文字列にする。
  let text = "";
  for (let i = 0; i < size; i += 2) text += String.fromCharCode(raw[i] | (raw[i + 1] << 8));
  return text;
}

export function writeText(w: BinaryWriter, encoding: 0 | 1, text: string): void {
  if (encoding === 1) {
    const raw = utf8Encoder.encode(text);
    w.i32(raw.length);
    w.raw(raw);
    return;
  }
  w.i32(text.length * 2);
  for (let i = 0; i < text.length; i++) w.u16(text.charCodeAt(i));
}
