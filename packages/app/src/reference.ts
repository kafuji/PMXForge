/** お手本モデル。隣に並べて見比べ、値を写すもとにする。読むだけで、編集も保存もしない。 */
import { collections, comparePose, getCollection, readMeta } from "@pmxforge/core";
import type { PmxModel, PoseDifference } from "@pmxforge/core";
import type { ScreenshotOptions, Viewport } from "@pmxforge/render";
import { attempt, getState, needModel, needReference, parse, reloadReferenceTextures, setReference, toast, updateReference } from "./editor.ts";
import type { Reference } from "./editor.ts";
import { desktop, droppedSource, fileSource, listDir, readFile } from "./server.ts";
import type { ModelSource } from "./server.ts";
import { store } from "./settings.ts";
import { fileName } from "./text.ts";

/** 最後に頼まれた読み込みの番号。先に頼まれたものが後から届いたら捨てる */
let opening = 0;
async function load(name: string, source: ModelSource, read: () => Promise<Uint8Array>): Promise<void> {
  const id = ++opening, model = await modelOf(name, source, await read());
  if (id === opening) setReference({ model, source });
}
async function modelOf(name: string, source: ModelSource, bytes: Uint8Array): Promise<PmxModel> {
  const plain = parse(name, bytes);
  // メタ情報が読めなくても、お手本としては使える
  try { const { text } = await source.meta(); if (text !== null) return readMeta(plain, text); } catch (e) { toast(`お手本モデルのメタ情報ファイルを読めません。${(e as Error).message}`, "error"); }
  return plain;
}

let watching: AbortController | null = null;
/** お手本のPMX、メタ情報、テクスチャのファイルを見張り、変わったら読み直す。場所の分からないもの（ブラウザに落とされたもの）は見張れない */
export function watchReference(reference: Reference | null): void {
  watching?.abort();
  watching = null;
  const path = reference?.source.path;
  if (!reference?.source.watch || !path) return;
  const { source } = reference, now = watching = new AbortController();
  let { model } = reference, latest = 0;
  const reload = async (quiet: boolean) => {
    const id = ++latest;
    // 消してから書き直す保存もあるので、読めないあいだは前のまま待つ
    const file = await readFile(path).catch(() => null), next = file && await modelOf(source.name, source, file.bytes);
    // 読んでいる間に、もう一度変わったか、別のお手本になった
    if (!next || id !== latest || now.signal.aborted) return;
    const moved = next.textures.join("\n") !== model.textures.join("\n");
    model = next;
    if (moved) watchReference({ model, source });
    await updateReference({ model, source });
    if (!quiet) toast("お手本モデルの更新を反映しました");
  };
  const start = () => void source.watch!(model.textures, (paths, changed) => {
    if (changed) { attempt(() => reload(false)); return; }
    void reloadReferenceTextures(paths);
    toast(`お手本モデルのテクスチャの更新を反映しました: ${paths.length === 1 ? fileName(paths[0]) : `${paths.length}個`}`);
  }, now.signal, true).catch(() => {}).then(() => {
    // サーバーとのつながりが切れたら、間を置いてやり直す。その間の変化も拾う
    if (watching === now) setTimeout(() => { if (watching === now) { start(); attempt(() => reload(true)); } }, 3000);
  });
  start();
}

export async function openReference(path: string): Promise<void> {
  if (!/\.pmx$/i.test(path)) throw new Error("お手本にできるのは、PMXファイルだけです");
  await load(fileName(path), fileSource(path, null), async () => (await readFile(path)).bytes);
  store("reference-path", path);
}
export async function openDroppedReference(files: ReadonlyMap<string, File>): Promise<void> {
  const [path] = [...files.keys()].filter((n) => /\.pmx$/i.test(n)).sort((a, b) => a.length - b.length);
  if (!path) throw new Error("PMXのファイルが見つかりません");
  await load(path, droppedSource(path, files), async () => new Uint8Array(await files.get(path)!.arrayBuffer()));
}
/** デスクトップアプリで、お手本の画面に落とされたファイルかフォルダー */
export async function openReferenceAt(path: string): Promise<void> {
  if (/\.\w+$/.test(path)) return openReference(path);
  const models = (await listDir(path)).entries.filter((e) => e.kind === "file" && /\.pmx$/i.test(e.name));
  const chosen = models.length === 1 ? models[0].path : await desktop!.chooseFile("model", path);
  if (chosen) await openReference(chosen);
}

let last: { model: PmxModel; reference: PmxModel; result: PoseDifference } | null = null;
/** お手本との差。どちらも変わっていなければ、前の答えを返す */
export function poseDifference(model: PmxModel, reference: PmxModel): PoseDifference {
  if (last?.model !== model || last.reference !== reference) last = { model, reference, result: comparePose(model, reference) };
  return last.result;
}

// ---- AIから使う ----

export function referenceContext(): unknown {
  const { reference } = getState();
  return reference && {
    path: reference.source.path, name: reference.model.info.name, note: "読むだけで、変えられない",
    counts: Object.fromEntries(collections.map((c) => [c, getCollection(reference.model, c).length])),
  };
}
const round = (v: number, digits: number) => Number(v.toFixed(digits));
export function remoteCompare(): unknown {
  const { angles, lengths } = poseDifference(needModel(), needReference().model);
  const angle = (a: (typeof angles)[number]["model"]) => a && { down: round(a.down, 1), front: round(a.front, 1) };
  return {
    angles: angles.map((x) => ({ name: x.name, model: angle(x.model), reference: angle(x.reference), between: x.between === null ? null : round(x.between, 1) })),
    lengths: lengths.map((x) => ({ name: x.name, model: x.model === null ? null : round(x.model, 3), reference: x.reference === null ? null : round(x.reference, 3), ratio: x.ratio === null ? null : round(x.ratio, 3) })),
    unit: "角度は度（down は水平からの下がり、front は前への傾き、between は向きの差）、長さはPMXの単位、ratio はお手本を1とした長さ",
  };
}

/** 左にモデル、右にお手本を並べた1枚 */
export async function shootWithReference(model: Viewport, reference: Viewport, options: ScreenshotOptions & { width: number; height: number }): Promise<Blob> {
  const width = Math.floor(options.width / 2), { height } = options;
  const images = await Promise.all((await Promise.all([model, reference].map((v) => v.screenshot({ ...options, width, paired: true })))).map((blob) => createImageBitmap(blob)));
  const canvas = new OffscreenCanvas(width * 2, height), context = canvas.getContext("2d")!;
  images.forEach((image, i) => { context.drawImage(image, i * width, 0); image.close(); });
  return canvas.convertToBlob({ type: "image/png" });
}
