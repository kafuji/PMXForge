/** お手本から取り込む画像。適用するまでは手元の写しで見せ、モデルが使い始めたら、モデルの隣に書く。試しただけでは、ファイルを作らない。 */
import type { PmxModel } from "@pmxforge/core";
import { decodeImage } from "@pmxforge/render";
import type { TextureSource } from "@pmxforge/render";
import { normal, sameBytes } from "./server.ts";
import type { ModelSource } from "./server.ts";

const held = new Map<string, { readonly path: string; readonly bytes: Uint8Array }>();
let writing: Promise<unknown> = Promise.resolve();

export const decode = (bytes: Uint8Array, path: string): Promise<ImageBitmap | null> => decodeImage(new Uint8Array(bytes).buffer, path).catch(() => null);

/** 試す画像を預かる。前に試した別の画像と名前が同じなら、読み直すように、そのパスを返す */
export function hold(files: ReadonlyMap<string, Uint8Array>): string[] {
  return [...files].flatMap(([path, bytes]) => {
    const old = held.get(normal(path));
    held.set(normal(path), { path, bytes });
    return old && !sameBytes(old.bytes, bytes) ? [path] : [];
  });
}
export const forgetHeld = (): void => held.clear();

/** 預かっている画像も読めるようにする */
export const withHeld = (source: ModelSource): TextureSource => ({
  async load(path) {
    const image = held.get(normal(path));
    return image ? decode(image.bytes, path) : source.load(path);
  },
});

/** モデルが使い始めた画像を、モデルの隣に書く。書けなかったものの理由を返す */
export async function writeHeld(model: PmxModel, source: ModelSource): Promise<string[]> {
  const wanted = model.textures.flatMap((t) => held.get(normal(t)) ?? []), errors: string[] = [];
  if (wanted.length === 0) return errors;
  const run = writing.then(async () => {
    for (const { path, bytes } of wanted) {
      if (held.get(normal(path))?.bytes !== bytes) continue;
      try {
        await source.add(path, new Uint8Array(bytes));
        held.delete(normal(path));
      } catch (e) { errors.push(`${path}: ${(e as Error).message}`); }
    }
  });
  writing = run;
  await run;
  return errors;
}
/** 書き終わるのを待つ */
export const heldWritten = (): Promise<unknown> => writing;
