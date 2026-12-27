/** モデル・テクスチャ・モーションだけを扱うファイル操作。 */
import { randomBytes } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { readPmx } from "@pmxforge/core";
import { UserError, toUserError } from "./errors.ts";

export const imageTypes: Readonly<Record<string, string>> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".bmp": "image/bmp", ".gif": "image/gif", ".webp": "image/webp",
  ".tga": "image/x-tga", ".dds": "image/vnd-ms.dds", ".sph": "image/bmp", ".spa": "image/bmp",
};
const readable = new Set([".pmx", ".pmd", ".vrm", ".xps", ".mesh", ".ascii", ".vmd", ".vpd", ".emd", ".csv", ".txt", ".json", ...Object.keys(imageTypes)]);

const ext = (path: string) => extname(path).toLowerCase();
const allowed = (path: string) => readable.has(ext(path));

/** 依頼に書かれたパスを確かめる。 */
function absolute(path: string | null): string {
  if (!path) throw new UserError(400, "bad-path", "path を指定してください");
  // \\サーバー\… は、開こうとしただけで Windows のサインイン情報が相手に送られる。\\?\ や \\.\ は、名前の確認をすり抜ける。
  if (/^[\\/]{2}/.test(path)) throw new UserError(403, "network-path", `ネットワーク上の場所は直接扱えません。エクスプローラーでドライブ文字を割り当てて、そこから開いてください: ${path}`);
  if (path.includes("\0") || !isAbsolute(path)) throw new UserError(400, "bad-path", `絶対パスで指定してください: ${path}`);
  return resolve(path);
}

/** リンク先まで含めた本当の名前。割り当てたドライブは \\サーバー\… になるので、場所の確認には使わない。 */
const realName = (path: string) => realpath(path).catch(() => path);

export async function checkReadable(path: string | null): Promise<string> {
  const full = absolute(path);
  if (!allowed(full) || !allowed(await realName(full))) throw new UserError(403, "extension", `この種類のファイルは扱えません: ${basename(full)}`);
  return full;
}

export const checkWritable = (path: string | null): string => checkWritableName(absolute(path));
function checkWritableName(full: string): string {
  // NTFSの代替ストリーム（a.exe:x.pmx）は、拡張子の制限をすり抜けるため拒否する。
  if (!/\.(pmx|csv|pmx\.rvr\.json|emd|vpd)$/i.test(full) || basename(full).includes(":")) {
    throw new UserError(403, "extension", `保存できるのは .pmx、.pmx.rvr.json、.emd、.csv、.vpd だけです: ${basename(full)}`);
  }
  return full;
}

async function mtimeOf(path: string): Promise<number | null> {
  try {
    const s = await stat(path);
    if (!s.isFile()) throw new UserError(400, "bad-path", `ファイルではありません: ${path}`);
    return s.mtimeMs;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Windowsでは、同期ソフトやウイルス対策が一瞬つかんでいて置き換えに失敗することがある。 */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); } catch (e) {
      if (attempt >= 8 || !["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
    }
  }
}

export interface SaveOptions {
  /** 読み込んだときの更新時刻。0 は「まだ存在しないはず」。省略すると確認しない */
  readonly expectedMtime?: number;
  /** 上書きする前の内容を <名前>.bak に残す。省略すると残す */
  readonly backup?: boolean;
}
export interface SaveResult { readonly path: string; readonly mtime: number; readonly size: number; readonly backup: string | null }

const running = new Map<string, Promise<unknown>>();
/** 同じ key の処理を、頼まれた順に1つずつ行う。 */
export async function inOrder<T>(key: string, run: () => Promise<T>): Promise<T> {
  const current = (running.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
  running.set(key, current);
  try { return await current; } finally { if (running.get(key) === current) running.delete(key); }
}

/** 一時ファイルへ書き切ってから置き換える。途中で失敗しても元のファイルは壊れない。 */
export async function saveFile(path: string, body: Readable | Uint8Array, options: SaveOptions = {}): Promise<SaveResult> {
  const requested = checkWritable(path);
  // リンクはリンク先を置き換える。リンク先にも同じ制限をかける。
  const isLink = await lstat(requested).then((s) => s.isSymbolicLink(), () => false);
  const target = isLink ? checkWritableName(await realName(requested)) : requested;
  try { return await inOrder(target, () => save(target, body, options)); } catch (e) { throw toUserError(e, target); }
}

const tempName = (target: string) => join(dirname(target), `.${basename(target)}.${randomBytes(4).toString("hex")}.tmp`);

/** saveFile の中身。パスを確かめず、順番も待たない。 */
export async function save(target: string, body: Readable | Uint8Array, { expectedMtime, backup = true }: SaveOptions): Promise<SaveResult> {
  const checkConflict = async (): Promise<number | null> => {
    const mtime = await mtimeOf(target);
    if (expectedMtime !== undefined && mtime !== null && Math.abs(mtime - expectedMtime) > 0.01) {
      throw new UserError(409, "conflict", expectedMtime === 0 ? "同じ名前のファイルがすでにあります" : "ほかのアプリがこのファイルを変更しています", { mtime });
    }
    return mtime;
  };
  await checkConflict();
  const temp = tempName(target), spare = `${target}.bak`, spareTemp = tempName(spare);
  try {
    if (body instanceof Uint8Array) {
      const file = await open(temp, "wx");
      try { await file.writeFile(body); await file.sync(); } finally { await file.close(); }
    } else {
      await pipeline(body, createWriteStream(temp, { flags: "wx", flush: true }));
    }
    await checkContent(temp, target);
    const saved = (await checkConflict()) !== null && backup ? spare : null;
    if (saved) {
      await copyFile(target, spareTemp, constants.COPYFILE_EXCL);
      await renameWithRetry(spareTemp, saved);
    }
    await renameWithRetry(temp, target);
    const s = await stat(target);
    await sweep(target).catch(() => {});
    return { path: target, mtime: s.mtimeMs, size: s.size, backup: saved };
  } catch (e) {
    for (const path of [temp, spareTemp]) await rm(path, { force: true }).catch(() => {});
    throw e;
  }
}

/** 途中で落ちて残った、同じファイルの一時ファイルを消す。ほかのプロセスが書いている最中のものを避けて、1日たったものだけ。 */
async function sweep(target: string): Promise<void> {
  const folder = dirname(target), head = `.${basename(target)}.`;
  for (const name of await readdir(folder)) {
    if (!name.startsWith(head) || !/^(bak\.)?[0-9a-f]{8}\.tmp$/.test(name.slice(head.length))) continue;
    const path = join(folder, name), s = await lstat(path);
    if (s.isFile() && Date.now() - s.mtimeMs > 86_400_000) await rm(path);
  }
}

/** 空や別形式のデータで、モデルを上書きしない。PMXは最後まで読み直す（数十MBでも0.5秒かからない）。 */
async function checkContent(temp: string, target: string): Promise<void> {
  const bytes = await readFile(temp), type = ext(target);
  const refuse = (what: string, why = "") => { throw new UserError(400, "bad-content", `${what}の内容ではないため保存しませんでした${why}`); };
  if (type === ".pmx") try { readPmx(bytes); } catch (e) { refuse("PMX", `（${(e as Error).message}）`); }
  else if (type === ".csv") { if (!/^\s*;?Pmx/.test(bytes.toString("utf8", 0, 1024))) refuse("PMX Editor の CSV"); }
  else if (type === ".vpd") { if (!bytes.toString("latin1", 0, 64).startsWith("Vocaloid Pose Data file")) refuse("ポーズ（VPD）"); }
  else if (type === ".emd") { if (!/^\s*\[effect\]/im.test(bytes.toString("latin1"))) refuse("MMDエフェクトの割り当て"); }
  else try { JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, "")); } catch { refuse("JSON"); }
}

// ---- テクスチャ ----

const partsOf = (path: string) => path.split(/[\\/]+/).filter((p) => p !== "" && p !== ".");
const fold = (name: string) => name.normalize("NFC").toLowerCase();

/** PMXに書かれたパスを、大文字小文字・区切り文字・濁点の合成の違いを吸収して実在のファイルにする。 */
export async function resolveTexture(model: string | null, path: string | null): Promise<string> {
  const base = absolute(model);
  const parts = partsOf(path ?? "");
  const notFound = () => new UserError(404, "not-found", `テクスチャが見つかりません: ${path}`);
  if (parts.length === 0) throw notFound();
  const checkImage = (name: string) => { if (!(ext(name) in imageTypes)) throw new UserError(403, "extension", `画像ではありません: ${path}`); };
  checkImage(parts[parts.length - 1]);
  // ドライブ名や制御文字を含むものは、モデルの作者の環境の絶対パスなので探さない。
  if (parts.some((p) => /[:\0]/.test(p))) throw notFound();
  let current = dirname(base);
  for (const part of parts) {
    if (part === "..") { current = dirname(current); continue; }
    const exact = join(current, part);
    if (await stat(exact).then(() => true, () => false)) { current = exact; continue; }
    const names = await readdir(current).catch(() => [] as string[]);
    const hit = names.find((n) => fold(n) === fold(part));
    if (hit === undefined) throw notFound();
    current = join(current, hit);
  }
  checkImage(await realName(current));
  return current;
}

export interface CopyResult { copied: number; existing: number; readonly missing: string[]; readonly failed: string[] }

/** 別のフォルダーへ保存したモデルに、テクスチャを同じ配置で付ける。すでにあるファイルは書き換えない。 */
export async function copyTextures(from: string | null, to: string | null, textures: readonly string[]): Promise<CopyResult> {
  const folder = dirname(checkWritable(to)), result: CopyResult = { copied: 0, existing: 0, missing: [], failed: [] };
  absolute(from);
  await readdir(folder).catch((e) => { throw toUserError(e, folder); });
  for (const texture of new Set(textures)) {
    try {
      await copyFile(await resolveTexture(from, texture), await placeFor(folder, texture), constants.COPYFILE_EXCL);
      result.copied++;
    } catch (e) {
      const { code } = e as { code?: string };
      if (code === "EEXIST") result.existing++; else (code === "not-found" ? result.missing : result.failed).push(texture);
    }
  }
  return result;
}

/** 変換で取り出した画像を、モデルに書かれた配置で書く。すでにあるファイルは書き換えない。 */
export async function writeTexture(model: string | null, texture: string, body: Uint8Array): Promise<void> {
  const folder = dirname(checkWritable(model));
  if (!(ext(texture) in imageTypes)) throw new UserError(403, "extension", `画像ではありません: ${texture}`);
  try { await writeFile(await placeFor(folder, texture), body, { flag: "wx" }); } catch (e) { throw toUserError(e, texture); }
}

/** 写す先。モデルに書かれた綴りのまま、途中のフォルダーを作る。モデルのフォルダーの外に出るものと、リンクを通るものは断る。 */
async function placeFor(folder: string, texture: string): Promise<string> {
  const parts = partsOf(texture), refuse = () => new UserError(403, "outside", `コピーできない場所です: ${texture}`);
  if (parts.some((p) => /[. ]$|[<>:"|?*\x00-\x1f]/.test(p))) throw refuse();
  let at = folder;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    await mkdir(at).catch((e) => { if (e.code !== "EEXIST") throw e; });
    if (!(await lstat(at)).isDirectory()) throw refuse();
  }
  return join(at, parts[parts.length - 1]);
}

// ---- フォルダー ----

export interface ListEntry { readonly name: string; readonly path: string; readonly kind: "dir" | "file"; readonly size: number; readonly mtime: number }
export interface Listing {
  /** 最上位（ドライブとホームの一覧）では空文字 */
  readonly dir: string;
  readonly parent: string | null;
  readonly entries: readonly ListEntry[];
  readonly roots: readonly { readonly name: string; readonly path: string }[];
}

async function listRoots(): Promise<{ name: string; path: string }[]> {
  const roots = [{ name: "ホーム", path: homedir() }];
  if (process.platform !== "win32") return [...roots, { name: "/", path: "/" }];
  const drives = await Promise.all([..."CDEFGHIJKLMNOPQRSTUVWXYZ"].map(async (c) => {
    const path = `${c}:\\`;
    // 応答しないネットワークドライブで画面を止めない。
    const ok = await Promise.race([stat(path).then(() => true, () => false), new Promise<boolean>((r) => setTimeout(r, 1500, false).unref())]);
    return ok ? [{ name: `${c}:`, path }] : [];
  }));
  return [...roots, ...drives.flat()];
}

export async function listDirectory(dir: string | null): Promise<Listing> {
  const roots = await listRoots();
  if (!dir) return { dir: "", parent: null, entries: roots.map((r) => ({ ...r, kind: "dir", size: 0, mtime: 0 })), roots };
  const full = absolute(dir);
  try {
    const found = await readdir(full, { withFileTypes: true });
    const entries = await Promise.all(found.map(async (e): Promise<ListEntry | null> => {
      if (e.name.startsWith(".") || e.name.startsWith("$")) return null;
      if (e.isFile() && !allowed(e.name)) return null;
      const path = join(full, e.name);
      const s = await stat(path).catch(() => null);
      if (!s || (!s.isDirectory() && !(s.isFile() && allowed(e.name)))) return null;
      return { name: e.name, path, kind: s.isDirectory() ? "dir" : "file", size: s.isDirectory() ? 0 : s.size, mtime: s.mtimeMs };
    }));
    const order = new Intl.Collator("ja", { numeric: true });
    const parent = dirname(full);
    return {
      dir: full, parent: parent === full ? null : parent, roots,
      entries: entries.filter((e) => e !== null).sort((a, b) => (a.kind === b.kind ? order.compare(a.name, b.name) : a.kind === "dir" ? -1 : 1)),
    };
  } catch (e) { throw toUserError(e, full); }
}
