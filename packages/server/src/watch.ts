/** テクスチャと、モデルのファイルの更新を見張る。 */
import { watch } from "node:fs";
import { open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { metaPath } from "@pmxforge/core";
import { resolveTexture } from "./files.ts";

/** 変化に気づいてから調べるまでの間（ms）。同じ値が2回続いたら、書き終わったとみなす */
const settleMs = 80;
/** 変化の通知が届かないドライブ（ネットワークや同期ソフト）のために、時々自分でも調べる */
const pollMs = 2000;

const gone = "";
/** 見張りの中だけで使う、モデルとメタ情報ファイルの名前。PMXに書けるパスとは重ならない */
const own: ReadonlyMap<string, (model: string) => string> = new Map([["\0model", (model) => model], ["\0meta", metaPath]]);
/** 場所・更新時刻・大きさを1つにまとめたもの。なければ gone、ほかのアプリがつかんでいて読めなければ null */
async function stampOf(model: string, path: string, readable: boolean): Promise<string | null> {
  let full: string;
  try { full = own.get(path)?.(model) ?? await resolveTexture(model, path); } catch { return gone; }
  try {
    const { mtimeMs, size } = await stat(full);
    if (readable) await (await open(full, "r")).close();
    return `${full}|${mtimeMs}|${size}`;
  } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? gone : null; }
}

/** 書き終わったものから onChange で知らせる。self なら、モデルとメタ情報ファイルも見張り、変わったら model が true になる。signal で止める。戻り値は、見張りが始まると解決する */
export async function watchTextures(model: string, textures: readonly string[], self: boolean, onChange: (textures: string[], model: boolean) => void, signal: AbortSignal): Promise<void> {
  const paths = self ? [...textures, ...own.keys()] : textures;
  const known = new Map<string, string | null>(), settling = new Map<string, string>();
  await Promise.all(paths.map(async (path) => known.set(path, await stampOf(model, path, false))));
  if (signal.aborted) return;

  let timer: NodeJS.Timeout | null = null, scanning = false;
  const later = () => { if (!signal.aborted) timer ??= setTimeout(() => { timer = null; void scan(); }, settleMs); };
  const scan = async (): Promise<void> => {
    if (scanning) { later(); return; }
    scanning = true;
    const changed: string[] = [];
    let again = false;
    await Promise.all([...known].map(async ([path, before]) => {
      const now = await stampOf(model, path, settling.has(path));
      if (now === before) { settling.delete(path); return; }
      if (now === null || settling.get(path) !== now) { settling.set(path, now ?? "busy"); again = true; return; }
      settling.delete(path);
      known.set(path, now);
      changed.push(path);
    }));
    scanning = false;
    if (signal.aborted) return;
    if (changed.length > 0) { const files = changed.filter((path) => !own.has(path)); onChange(files, files.length < changed.length); }
    if (again) later();
  };

  // 保存のしかた（上書き、別名で書いて置き換え）によらず気づけるように、ファイルではなくフォルダーを見る
  const folders = new Set(textures.map((path) => dirname(known.get(path)?.split("|")[0] || join(dirname(model), path.replaceAll("\\", "/")))));
  if (self) folders.add(dirname(model));
  const watchers = [...folders].flatMap((folder) => {
    try {
      const watcher = watch(folder, { persistent: false }, later);
      return [watcher.on("error", () => watcher.close())];
    } catch { return []; }
  });
  const poll = setInterval(() => void scan(), pollMs);
  signal.addEventListener("abort", () => {
    clearInterval(poll);
    if (timer) clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  });
}
