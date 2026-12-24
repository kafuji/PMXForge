import * as THREE from "three";
import { sphereContrast } from "./surface.ts";
import type { TextureSource } from "./types.ts";

interface Entry { readonly path: string; readonly clamp: boolean; texture: THREE.Texture | null; request: number; contrast: number | null }

const maxParallel = 6;
const keyOf = (path: string, clamp: boolean) => (clamp ? "c:" : "r:") + path;

/** 使われているテクスチャだけを読み込んで持つ。届くたびに onArrive を呼ぶ。 */
export class TextureStore {
  private source: TextureSource | null = null;
  private readonly entries = new Map<string, Entry>();
  private queue: Entry[] = [];
  private running = 0;
  private waiters: (() => void)[] = [];
  private requests = 0;
  private readonly anisotropy: number;
  private readonly onArrive: () => void;

  constructor(anisotropy: number, onArrive: () => void) {
    this.anisotropy = anisotropy;
    this.onArrive = onArrive;
  }

  setSource(source: TextureSource | null): void {
    this.clear();
    this.source = source;
  }

  /** 使うものの一覧を渡す。足りないものを読み、使わなくなったものを捨てる。 */
  use(wanted: readonly { path: string; clamp: boolean }[]): void {
    const keys = new Set<string>();
    for (const { path, clamp } of wanted) {
      const key = keyOf(path, clamp);
      keys.add(key);
      if (this.entries.has(key)) continue;
      const entry: Entry = { path, clamp, texture: null, request: 0, contrast: null };
      this.entries.set(key, entry);
      this.enqueue(entry);
    }
    for (const [key, entry] of this.entries) if (!keys.has(key)) this.drop(key, entry);
    this.pump();
  }

  get(path: string, clamp: boolean): THREE.Texture | null {
    return this.entries.get(keyOf(path, clamp))?.texture ?? null;
  }

  /** 画像をスフィアと見たときの明暗差。まだ読めていなければ null */
  contrast(path: string): number | null {
    return this.entries.get(keyOf(path, false))?.contrast ?? null;
  }

  reload(paths?: readonly string[]): void {
    const wanted = paths && new Set(paths.map(normalize));
    for (const entry of this.entries.values()) if (!wanted || wanted.has(normalize(entry.path))) this.enqueue(entry);
    this.pump();
  }

  /** コンテキストが失われたとき、GPU側の実体を持たないテクスチャを手放す */
  forget(): void {
    for (const entry of this.entries.values()) entry.texture = null;
  }

  /** 読み込み中のものがなくなるまで待つ */
  idle(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  clear(): void {
    for (const [key, entry] of this.entries) this.drop(key, entry);
    this.queue = [];
    this.settle();
  }

  private drop(key: string, entry: Entry): void {
    this.entries.delete(key);
    entry.texture?.dispose();
    entry.texture = null;
    entry.request = -1;
  }

  private enqueue(entry: Entry): void {
    entry.request = ++this.requests;
    if (!this.queue.includes(entry)) this.queue.push(entry);
  }

  private pump(): void {
    while (this.running < maxParallel && this.queue.length) {
      const entry = this.queue.shift()!;
      if (entry.request < 0 || !this.source) continue;
      this.running++;
      void this.load(entry, this.source, entry.request);
    }
    this.settle();
  }

  private async load(entry: Entry, source: TextureSource, request: number): Promise<void> {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await source.load(entry.path);
    } catch (error) {
      console.warn(`テクスチャを読み込めません: ${entry.path}`, error);
    }
    this.running--;
    if (entry.request === request) {
      entry.texture?.dispose();
      entry.texture = bitmap && bitmap.width ? this.create(bitmap, entry.clamp) : null;
      // 画像はGPUへ送ると手放すので、使うかどうかによらず、ここで測っておく
      entry.contrast = entry.texture && !entry.clamp ? sphereContrast(bitmap!) : null;
      this.onArrive();
    }
    this.pump();
  }

  private create(bitmap: ImageBitmap, clamp: boolean): THREE.Texture {
    const texture = new THREE.Texture(bitmap);
    texture.flipY = false;
    texture.colorSpace = THREE.NoColorSpace;
    texture.wrapS = texture.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = clamp ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = !clamp;
    texture.anisotropy = clamp ? 1 : this.anisotropy;
    // GPUへ送った後は画像を手放す。コンテキストが失われたら reload で読み直す
    texture.onUpdate = () => { (texture.source as { data: unknown }).data = null; };
    texture.needsUpdate = true;
    return texture;
  }

  private settle(): void {
    if (this.running || this.queue.length) return;
    for (const resolve of this.waiters.splice(0)) resolve();
  }
}

const normalize = (path: string) => path.replaceAll("\\", "/").toLowerCase();

/** 共有トゥーン toon01〜10 の近似。上が明るい側、下が影側。[影の色, 境目の位置, 境目の幅] */
const toonRamps: readonly (readonly [number, number, number])[] = [
  [0xcdcdcd, 0.5, 0.04], [0xf5e1e1, 0.5, 0.04], [0x9a9a9a, 0.5, 0.04], [0xf8efeb, 0.5, 0.04], [0xffe3d6, 0.5, 0.35],
  [0xffed8c, 0.55, 0.4], [0xffffff, 0.5, 0.1], [0xffffff, 0.5, 0.1], [0xffffff, 0.5, 0.1], [0xffffff, 0.5, 0.1],
];

export function createSharedToons(): THREE.Texture[] {
  return toonRamps.map(([shade, middle, width]) => {
    const size = 64;
    const data = new Uint8Array(size * 4);
    for (let y = 0; y < size; y++) {
      const t = Math.min(1, Math.max(0, ((y + 0.5) / size - middle) / width + 0.5));
      for (let c = 0; c < 3; c++) data[y * 4 + c] = Math.round(255 + ((shade >> 16 - c * 8 & 255) - 255) * t);
      data[y * 4 + 3] = 255;
    }
    const texture = new THREE.DataTexture(data, 1, size);
    texture.magFilter = texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  });
}
