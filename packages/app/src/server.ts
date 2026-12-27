/** ローカルサーバーとの通信。コマンドかアプリから開いたときだけ使える。 */
import type { TextureSource } from "@pmxforge/render";
import { decodeImage } from "@pmxforge/render";
import { effectsPath, effectsToRaw, metaPath } from "@pmxforge/core";
import { chooseInPage } from "./choice.ts";

function readToken(): string | null {
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get("token");
  if (token) sessionStorage.setItem("token", token);
  return token ?? sessionStorage.getItem("token");
}
const token = readToken();
export const serverAvailable = token !== null;
export function initialPath(): string | null {
  const path = new URLSearchParams(location.hash.slice(1)).get("open");
  history.replaceState(null, "", location.pathname);
  return path;
}

/** デスクトップアプリで動いているときだけ使える機能。中身は packages/desktop/src/preload.ts */
export interface Desktop {
  chooseFile(kind: "model" | "motion" | "pose" | "image" | "csv" | "effect", near: string | null): Promise<string | null>;
  chooseSavePath(kind: "model" | "csv" | "pose", near: string): Promise<string | null>;
  pathOf(file: File): string;
  onOpen(run: (path: string) => void): void;
  /** 保存してから閉じるよう求められたとき */
  onSaveAndClose(run: () => void): void;
  /** 閉じる前に呼ばれる。書きかけの欄を確定する */
  onBeforeClose(run: () => void): void;
  /** 押されたボタンの番号。画面を閉じるように消したときは cancel の番号 */
  choose(message: string, buttons: readonly string[], cancel: number): Promise<number>;
  setDirty(dirty: boolean): void;
  close(): void;
  setTheme(theme: "dark" | "light"): void;
  /** scale: 画面全体の拡大率。bar: 上の帯の高さ（拡大する前のpx） */
  setScale(scale: number, bar: number): void;
  createShortcut(): Promise<void>;
  openPluginFolder(): Promise<void>;
  openSkillFolder(): Promise<void>;
  /** 自動更新。onChange は、登録した直後にも今の状態を渡す */
  updates: { onChange(run: (state: UpdateState) => void): void; check(): void; install(): void };
}
/**
 * off: 自動では更新しない（message に理由。version があれば、新しい版が出ている）。ready: 取り込み済みで、再起動か終了で入る。
 * manual: 利用者が確認を頼んだ結果。そうでなければ、checking と latest は知らせなくてよい。zip: インストールせず、zipを展開して使っている
 */
export type UpdateState = {
  kind: "off" | "idle" | "checking" | "latest" | "downloading" | "ready" | "error";
  version?: string; percent?: number; notes?: string; message?: string; manual?: boolean; zip?: boolean;
};
export const desktop: Desktop | null = (globalThis as { desktopBridge?: Desktop }).desktopBridge ?? null;
/** 選んでもらう。押されたボタンの番号。閉じたときは cancel の番号 */
export const choose = (message: string, buttons: readonly string[], cancel = buttons.length - 1): Promise<number> =>
  desktop?.choose(message, buttons, cancel) ?? chooseInPage(message, buttons, cancel);
export const ask = async (message: string, yes: string): Promise<boolean> => await choose(message, [yes, "キャンセル"]) === 0;

export class ApiError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

export async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`/api/${path}`, { ...init, headers: { ...init.headers, "x-editor-token": token ?? "" } })
    .catch(() => { throw new ApiError("エディタのサーバーに接続できません。起動し直してください", "offline"); });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string; code?: string };
    throw new ApiError(body.error ?? `通信に失敗しました（${res.status}）`, body.code ?? "http");
  }
  return res;
}

export interface FileEntry { name: string; path: string; kind: "dir" | "file"; size: number; mtime: number }
export interface Listing { dir: string; parent: string | null; entries: FileEntry[]; roots: { name: string; path: string }[] }
export const listDir = async (dir: string | null): Promise<Listing> =>
  (await api(`list${dir ? `?dir=${encodeURIComponent(dir)}` : ""}`)).json();
export async function readFile(path: string): Promise<{ bytes: Uint8Array; mtime: string }> {
  const res = await api(`file?path=${encodeURIComponent(path)}`);
  return { bytes: new Uint8Array(await res.arrayBuffer()), mtime: res.headers.get("x-mtime") ?? "" };
}
/** expected: 読んだときの更新時刻。"0" は新規作成のみ、null は無条件に上書き。backup: 上書きする前のファイルを .bak に残すか */
export async function writeFile(path: string, bytes: Uint8Array<ArrayBuffer>, expected: string | null, backup = true): Promise<string> {
  const res = await api(`file?path=${encodeURIComponent(path)}${backup ? "" : "&backup=0"}`, {
    method: "PUT", body: bytes, headers: expected === null ? {} : { "x-expected-mtime": expected },
  });
  return String((await res.json() as { mtime: number | string }).mtime);
}
/** テクスチャを、モデルと同じ配置で別のフォルダーに写す。すでにあるファイルは書き換えない */
export const copyTextures = async (from: string, to: string, textures: readonly string[]): Promise<{ copied: number; existing: number; missing: string[]; failed: string[] }> =>
  (await api("copy-textures", { method: "POST", body: JSON.stringify({ from, to, textures }) })).json();

const missingAsNull = (e: unknown): null => { if (e instanceof ApiError && e.code === "not-found") return null; throw e; };
const textOrNull = (res: Promise<Response>): Promise<string | null> => res.then((r) => r.arrayBuffer()).then((b) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(b)).catch(missingAsNull);

/** モデルの隣のメタ情報ファイル。text は、ファイルがなければ null */
export interface MetaFile { readonly text: string | null; readonly mtime: string }
export async function readMetaFile(modelPath: string): Promise<MetaFile> {
  const file = await readFile(metaPath(modelPath)).catch(missingAsNull);
  return file ? { text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(file.bytes), mtime: file.mtime } : { text: null, mtime: "0" };
}

/** モデルの隣の、MMDエフェクトの割り当てファイル。text は core の effectsToRaw の形 */
export async function readEffectsFile(modelPath: string): Promise<MetaFile> {
  const file = await readFile(effectsPath(modelPath)).catch(missingAsNull);
  return file ? { text: effectsToRaw(file.bytes), mtime: file.mtime } : { text: null, mtime: "0" };
}

/** 保存していない編集の控え。落ちた後に、続きから始めるためのもの */
export const recovery = {
  find: async (): Promise<{ path: string; name: string; savedAt: number } | null> => (await api("recovery")).json(),
  read: async (): Promise<Uint8Array> => new Uint8Array(await (await api("recovery/file")).arrayBuffer()),
  readNote: () => textOrNull(api("recovery/note")),
  /** note: PMXに入らない編集（core の noteMaterials）。先に書き、PMXの控えがあれば必ず対になるようにする */
  write: async (path: string, bytes: Uint8Array<ArrayBuffer>, note: string) => {
    await api("recovery/note", { method: "POST", body: JSON.stringify({ text: note }) });
    await api(`recovery?path=${encodeURIComponent(path)}`, { method: "PUT", body: bytes });
  },
  clear: () => api("recovery", { method: "DELETE" }),
};

/** 利用者が加えたプラグインのファイル。error は、読めなかったときの理由 */
export interface PluginFile { readonly file: string; readonly code: string; readonly error?: string }
export const pluginFiles = {
  list: async (): Promise<{ folder: string; plugins: PluginFile[] }> => (await api("plugins")).json(),
  add: (name: string, code: string, overwrite: boolean) => api("plugins", { method: "POST", body: JSON.stringify({ name, code, overwrite }) }),
  remove: (name: string) => api(`plugins?name=${encodeURIComponent(name)}`, { method: "DELETE" }),
};

/** AIへの手順書。項目の意味は server/src/skills.ts */
export interface Skill { readonly name: string; readonly standard: boolean; readonly title: string; readonly description: string; readonly body: string; readonly error?: string }
/** 保存する前のスキル。AIが書き、利用者が直す */
export type SkillDraft = Pick<Skill, "name" | "title" | "description" | "body">;
export const skillFiles = {
  list: async (): Promise<{ folder: string; skills: Skill[] }> => (await api("skills")).json(),
  add: async (text: string, overwrite: boolean): Promise<{ name: string }> => (await api("skills", { method: "POST", body: JSON.stringify({ text, overwrite }) })).json(),
  save: (draft: SkillDraft, overwrite: boolean) => api("skills", { method: "POST", body: JSON.stringify({ draft, overwrite }) }),
  remove: (name: string) => api(`skills?name=${encodeURIComponent(name)}`, { method: "DELETE" }),
};

/** 「AI」の欄から動かせるエージェント。項目の意味は server/src/agents.ts */
export interface AgentInfo {
  readonly id: string; readonly label: string; readonly sendsTo: string; readonly found: boolean;
  readonly setup?: { readonly url: string; readonly commands: readonly string[] };
}
export interface ServerInfo { readonly mcpCommand: string; readonly agents: readonly AgentInfo[] }
export const getStatus = async (): Promise<ServerInfo> => (await api("status")).json();

export type AssistantEvent =
  | { type: "session"; id: string } | { type: "text"; text: string } | { type: "tool"; name: string }
  | { type: "ask"; id: string; title: string; detail: string }
  | { type: "done"; ok: boolean; error?: string };
export async function runAssistant(body: unknown, signal: AbortSignal, onEvent: (e: AssistantEvent) => void): Promise<void> {
  await readLines(await api("assistant", { method: "POST", body: JSON.stringify(body), signal }), (line) => onEvent(line as AssistantEvent));
}
export const answerAssistant = (id: string, allow: boolean) => api("assistant/answer", { method: "POST", body: JSON.stringify({ id, allow }) });
/** 1行1件のJSONを、届くたびに渡す。 */
async function readLines(res: Response, onLine: (line: unknown) => void): Promise<void> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + value).split("\n");
    rest = lines.pop()!;
    for (const line of lines) if (line) onLine(JSON.parse(line));
  }
}

// ---- モデルの出どころ ----

export interface Converted {
  /** 元のファイルの場所。ブラウザに直接落とされたファイルでは null */
  readonly from: string | null;
  /** 保存するときに一緒に書く画像 */
  readonly images: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
  /** 保存した後は、保存先のファイルから読む */
  readonly settle: (saved: ModelSource) => void;
}
export interface ModelSource extends TextureSource {
  readonly name: string;
  /** サーバー経由で開いたファイルの場所。ブラウザに直接落とされたファイルでは null */
  readonly path: string | null;
  mtime: string | null;
  /** 開いてから .bak を残したか。続けて保存しても、.bak は開いたときの内容のままにする */
  backedUp?: boolean;
  /** テクスチャを探す、モデルの場所。テクスチャを写さずに別の場所へ保存したら、path と違う */
  readonly base: { path: string } | null;
  readonly missing: Set<string>;
  /** テクスチャのファイルの中身。なければ null */
  readonly read: (texture: string) => Promise<Uint8Array | null>;
  /** モデルの隣に、テクスチャのファイルを加える。同じ名前のファイルは書き換えない。ファイルがまだない開き方なら、画面の中だけに持つ */
  readonly add: (texture: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>;
  /** 隣のメタ情報ファイルを、今の中身で読む */
  readonly meta: () => Promise<MetaFile>;
  /** 隣の、MMDエフェクトの割り当てファイルを、今の中身で読む */
  readonly effects: () => Promise<MetaFile>;
  /** 開いてから .bak を残した、隣のファイル（メタ情報、割り当て）の場所 */
  readonly besideBackedUp?: Set<string>;
  /** VRMやXPSを変換して開いたもの。保存するまで path はない */
  readonly converted?: Converted;
  /** テクスチャのファイルを見張り、書き換わるたびに知らせる。止めるか、つながりが切れるまで続く。見張れない開き方なら null */
  /** self: モデルとメタ情報ファイルも見張る。変わったら onChange の model が true になる */
  readonly watch: ((textures: readonly string[], onChange: (paths: string[], model: boolean) => void, signal: AbortSignal, self?: boolean) => Promise<void>) | null;
}

export function fileSource(path: string, mtime: string | null): ModelSource {
  const missing = new Set<string>(), base = { path };
  return {
    path, mtime, missing, base, read: (texture) => imageAt(base.path, texture), add: (texture, bytes) => putImage(base.path, texture, bytes), meta: () => readMetaFile(path), effects: () => readEffectsFile(path), besideBackedUp: new Set(), name: path.split(/[\\/]/).at(-1)!,
    async load(texture) {
      try {
        const res = await api(`texture?model=${encodeURIComponent(base.path)}&path=${encodeURIComponent(texture)}`);
        const image = await decodeImage(await res.arrayBuffer(), texture);
        if (image) missing.delete(texture); else missing.add(texture);
        return image;
      } catch { missing.add(texture); return null; }
    },
    async watch(textures, onChange, signal, self = false) {
      const res = await api("watch", { method: "POST", body: JSON.stringify({ model: base.path, textures, self }), signal });
      await readLines(res, (line) => { const { changed, model } = line as { changed: string[]; model: boolean }; onChange(changed, model); });
    },
  };
}

/** 変換したモデル。取り出した画像はメモリーから、ほかは元のファイル（original）の隣から読む。 */
export function convertedSource(name: string, original: ModelSource, files: readonly { readonly path: string; readonly bytes: Uint8Array }[]): ModelSource {
  const missing = new Set<string>(), images = new Map(files.map((f) => [f.path, new Uint8Array(f.bytes)]));
  let saved: ModelSource | null = null;
  return {
    name, path: null, mtime: null, base: null, missing, watch: null,
    async meta() { return { text: null, mtime: "0" }; },
    async effects() { return { text: null, mtime: "0" }; },
    converted: { from: original.path, images, settle: (to) => { saved = to; } },
    async read(texture) { return (saved ? null : images.get(texture)) ?? (saved ?? original).read(texture); },
    async add(texture, bytes) { if (saved) await saved.add(texture, bytes); else images.set(texture, bytes); },
    async load(texture) {
      const own = saved ? undefined : images.get(texture), image = await (own ? decodeImage(own.slice().buffer, texture).catch(() => null) : (saved ?? original).load(texture));
      if (image) missing.delete(texture); else missing.add(texture);
      return image;
    },
  };
}
/** モデルの隣にある、その名前の画像。なければ null */
export const imageAt = async (target: string, path: string): Promise<Uint8Array | null> => {
  const res = await api(`texture?model=${encodeURIComponent(target)}&path=${encodeURIComponent(path)}`).catch(missingAsNull);
  return res && new Uint8Array(await res.arrayBuffer());
};
const putImage = async (target: string, path: string, body: Uint8Array<ArrayBuffer>): Promise<void> => {
  await api(`texture?model=${encodeURIComponent(target)}&path=${encodeURIComponent(path)}`, { method: "PUT", body });
};
export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
/** 保存先に、同じ名前で中身の違う画像があれば、その名前。上書きもせず、違う画像のまま使いもしないため、先に確かめる */
export async function clashingImages(target: string, images: Converted["images"]): Promise<string[]> {
  const found = await Promise.all([...images].map(async ([path, bytes]) => {
    const there = await imageAt(target, path);
    return !there || sameBytes(there, bytes) ? [] : [path];
  }));
  return found.flat();
}
/** 画像を書き、書いた数を返す。clashingImages で確かめた後に呼ぶので、すでにあるものは同じ画像 */
export async function writeImages(target: string, images: Converted["images"]): Promise<number> {
  let written = 0;
  for (const [path, body] of images) {
    if (await imageAt(target, path)) continue;
    await putImage(target, path, body);
    written++;
  }
  return written;
}

/** 同じファイルを指すパスかを比べるための形 */
export const normal = (p: string) => p.replaceAll("\\", "/").replace(/^\.\//, "").normalize("NFC").toLowerCase();

/** フォルダーごとドロップされたファイル群。 */
export function droppedSource(modelPath: string, files: ReadonlyMap<string, File>): ModelSource {
  const missing = new Set<string>();
  const base = modelPath.includes("/") ? modelPath.slice(0, modelPath.lastIndexOf("/") + 1) : "";
  const byPath = new Map([...files].map(([p, f]) => [normal(p), f]));
  return {
    path: null, mtime: null, base: null, missing, watch: null,
    async meta() { return { text: await byPath.get(normal(metaPath(modelPath)))?.text() ?? null, mtime: "0" }; },
    async effects() { const file = byPath.get(normal(effectsPath(modelPath))); return { text: file ? effectsToRaw(new Uint8Array(await file.arrayBuffer())) : null, mtime: "0" }; },
    name: modelPath.split("/").at(-1)!,
    async read(texture) { const file = byPath.get(normal(base + texture)); return file ? new Uint8Array(await file.arrayBuffer()) : null; },
    async add(texture, bytes) { byPath.set(normal(base + texture), new File([bytes], texture)); },
    async load(texture) {
      const file = byPath.get(normal(base + texture.replaceAll("\\", "/")));
      const image = file ? await decodeImage(await file.arrayBuffer(), texture) : null;
      if (image) missing.delete(texture); else missing.add(texture);
      return image;
    },
  };
}
/** ブラウザだけで開くときの、フォルダー選び */
export const chooseFolder = (): Promise<Map<string, File>> => new Promise((done) => {
  const input = document.createElement("input");
  input.type = "file";
  input.webkitdirectory = true;
  input.onchange = () => done(new Map([...input.files ?? []].map((f) => [f.webkitRelativePath || f.name, f])));
  input.click();
});
/** ブラウザだけで開くときの、画像選び。やめたら null */
export const chooseImageFile = (accept: string): Promise<File | null> => new Promise((done) => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.onchange = () => done(input.files?.[0] ?? null);
  input.oncancel = () => done(null);
  input.click();
});
export async function collectDropped(items: DataTransferItemList): Promise<Map<string, File>> {
  const out = new Map<string, File>();
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      out.set(prefix + entry.name, await new Promise<File>((ok, ng) => (entry as FileSystemFileEntry).file(ok, ng)));
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((ok, ng) => reader.readEntries(ok, ng));
      if (batch.length === 0) return;
      for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
    }
  };
  const entries = [...items].map((i) => i.webkitGetAsEntry()).filter((e) => e !== null);
  for (const e of entries) await walk(e, "");
  return out;
}

// ---- 画面への依頼を受けるWebSocket ----

export type RemoteHandler = (method: string, params: any, signal: AbortSignal) => Promise<unknown>;
export function connect(handler: RemoteHandler, onState: (state: "connected" | "offline" | "replaced") => void): void {
  let retry = 500;
  const open = () => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`, ["editor", token ?? ""]);
    const pending = new Map<number, AbortController>();
    let replaced = false;
    ws.onopen = () => { retry = 500; onState("connected"); };
    ws.onmessage = async (e) => {
      const m = JSON.parse(e.data as string) as { id?: number; method?: string; params?: unknown; event?: string; data?: { id: number } };
      if (m.event === "replaced") replaced = true;
      if (m.event === "cancel") pending.get(m.data!.id)?.abort();
      if (m.id === undefined || !m.method) return;
      const abort = new AbortController();
      pending.set(m.id, abort);
      let reply: object;
      try { reply = { id: m.id, result: (await handler(m.method, m.params ?? {}, abort.signal)) ?? {} }; } catch (error) { reply = { id: m.id, error: (error as Error).message }; }
      pending.delete(m.id);
      if (!abort.signal.aborted && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
    };
    ws.onclose = () => {
      for (const a of pending.values()) a.abort();
      onState(replaced ? "replaced" : "offline");
      if (!replaced) setTimeout(open, retry = Math.min(retry * 2, 10000));
    };
  };
  open();
}
