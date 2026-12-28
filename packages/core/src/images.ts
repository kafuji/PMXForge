/** お手本のテクスチャを、モデルのフォルダーに置くときの名前を決める。ファイルには触れない。 */

export type ReadImage = (path: string) => Promise<Uint8Array | null>;
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
/** 2つめからは、名前の後ろに番号を付ける */
export const numbered = (name: string, n: number): string => (n < 2 ? name : name.replace(/(\.[^.\\/]*)?$/, (ext) => `_${n}${ext}`));

export interface Borrowed {
  /** 新しく置く画像。鍵は、PMXに書くパス */
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly missing: readonly string[];
  readonly place: (path: string) => Promise<string>;
}
/**
 * place は、お手本と同じ配置のパスを返す。同じ名前の別の画像がモデルにあれば番号を付け、同じ画像ならそれを使う。
 * reference はお手本の、model は置く先の画像を読む。なければ null を返す。
 */
export function borrowImages(reference: ReadImage, model: ReadImage): Borrowed {
  const files = new Map<string, Uint8Array>(), missing: string[] = [], key = (p: string) => p.replaceAll("\\", "/").toLowerCase();
  return {
    files, missing,
    async place(path) {
      const bytes = await reference(path);
      if (!bytes) { missing.push(path); return path; }
      // モデルのフォルダーの外を指すパスは、そのままでは置けない
      const inside = /^([a-z]:|[\\/])|(^|[\\/])\.\.([\\/]|$)/i.test(path) ? `tex\\${path.split(/[\\/]/).at(-1)}` : path;
      for (let n = 1; ; n++) {
        const to = numbered(inside, n), there = [...files].find(([p]) => key(p) === key(to))?.[1] ?? await model(to);
        if (there && !same(there, bytes)) continue;
        if (!there) files.set(to, bytes);
        return to;
      }
    },
  };
}
