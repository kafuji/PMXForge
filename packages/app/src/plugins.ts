/** プラグインの読み込みと、道具の実行。標準の道具は画面の中で、利用者が加えたものは囲い（sandbox.ts）の中で動かす。 */
import { applyCommands, borrowImages, builtinPlugin, checkSelection, cloneModel, collectionLabels, defaultParams, diffModels, fillParams, getCollection, missingSelection, needsReference, newProblems, pairTables, readPluginInfo, replaceWith, runTool, select, summarizeDiff } from "@pmxforge/core";
import type { Command, ParamValues, PmxModel, Selector, ToolHost, ToolInfo, ToolNote, ToolSelection } from "@pmxforge/core";
import { matchBody } from "@pmxforge/runtime";
import { decode, hold } from "./borrowed.ts";
import { getState, needModel, openTool, propose, setPlugins, stage, toast, toolSelection } from "./editor.ts";
import type { OpenTool, PluginEntry } from "./editor.ts";
import { describePlugin, runPluginTool } from "./script.ts";
import { ApiError, ask, pluginFiles, serverAvailable } from "./server.ts";
import { allText, store, stored } from "./settings.ts";

const standard = builtinPlugin.id;
const offFiles = () => stored<string[]>("plugins-off", [], allText);
const standardEntry = (): PluginEntry => getState().plugins.find((p) => p.file === null)!;

/** 読んだフォルダー。管理の画面に出す */
export let pluginFolder = "";

/** フォルダーのプラグインを読み直す。読めないものも、理由を付けて一覧に残す。 */
export async function loadPlugins(): Promise<void> {
  if (!serverAvailable) return;
  const { folder, plugins } = await pluginFiles.list(), off = new Set(offFiles()), taken = new Set([standard]);
  pluginFolder = folder;
  const read = await Promise.all(plugins.map(async ({ file, code, error }): Promise<PluginEntry> => {
    const entry = { file, code, on: !off.has(file) };
    if (error) return { ...entry, info: null, error };
    // 切ってあるものは、名前を調べるためにも動かさない
    if (!entry.on) return { ...entry, info: null, error: null };
    try { return { ...entry, info: readPluginInfo(await describePlugin(code, new AbortController().signal)), error: null }; } catch (e) { return { ...entry, info: null, error: (e as Error).message }; }
  }));
  setPlugins([standardEntry(), ...read.map((p) => {
    if (!p.info) return p;
    if (taken.has(p.info.id)) return { ...p, info: null, error: `id「${p.info.id}」が、ほかのプラグインと重なっています` };
    taken.add(p.info.id);
    return p;
  })]);
  const { tool } = getState();
  if (tool && !findTool(tool)) openTool(null);
}
export async function setPluginOn(file: string, on: boolean): Promise<void> {
  store("plugins-off", on ? offFiles().filter((x) => x !== file) : [...offFiles(), file]);
  await loadPlugins();
}
/** ファイルをプラグインのフォルダーに加える。使えない書き方なら、加えずに理由を伝える。 */
export async function installPlugin(name: string, code: string): Promise<void> {
  if (!serverAvailable) throw new Error("プラグインは、アプリかコマンドから開いた画面で使えます");
  const info = readPluginInfo(await describePlugin(code, new AbortController().signal).catch((e: Error) => { throw new Error(`「${name}」は、プラグインとして読めません: ${e.message}`); }));
  try { await pluginFiles.add(name, code, false); } catch (e) {
    if (!(e instanceof ApiError && e.code === "conflict")) throw e;
    if (!await ask(`プラグイン「${name}」はすでにあります。新しいものに置き換えますか？`, "置き換える")) return;
    await pluginFiles.add(name, code, true);
  }
  await setPluginOn(name, true);
  const entry = getState().plugins.find((p) => p.file === name);
  if (entry?.error) throw new Error(`「${name}」を加えましたが、使えません: ${entry.error}`);
  toast(`プラグイン「${info.name}」を加えました。道具${info.tools.length}個が「プラグイン」メニューに入ります`);
}
export async function uninstallPlugin(entry: PluginEntry): Promise<void> {
  if (!await ask(`プラグイン「${entry.info?.name ?? entry.file}」を削除しますか？\nファイルも消えます。`, "削除")) return;
  await pluginFiles.remove(entry.file!);
  await setPluginOn(entry.file!, true);
}

/** 使える道具。並びは、メニューに出る順 */
export const usableTools = (): (OpenTool & { readonly entry: PluginEntry; readonly info: ToolInfo })[] =>
  getState().plugins.flatMap((entry) => (entry.on && entry.info ? entry.info.tools.map((info) => ({ entry, info, plugin: entry.info!.id, tool: info.id })) : []));
export const findTool = ({ plugin, tool }: OpenTool) => usableTools().find((t) => t.plugin === plugin && t.tool === tool);
type Usable = NonNullable<ReturnType<typeof findTool>>;

/** 前に使った設定。モデルごとに違う番号と、書き方の変わった項目は、初めの値にする */
export function rememberedParams(t: Usable): ParamValues {
  const all = stored<Record<string, Record<string, unknown>>>("tool-params", {}), given = all[`${t.plugin}/${t.tool}`] ?? {}, params = { ...defaultParams(t.info) };
  for (const key of Object.keys(params)) if (!t.info.params![key].once && !["item", "items", "pairs"].includes(t.info.params![key].kind) && Object.hasOwn(given, key)) try { params[key] = fillParams(t.info, { [key]: given[key] })[key]; } catch { /* 初めの値を使う */ }
  return params;
}
export const rememberParams = (t: Usable, params: ParamValues) => store("tool-params", { ...stored<Record<string, unknown>>("tool-params", {}), [`${t.plugin}/${t.tool}`]: params });

export interface ToolResult {
  /** モデルをまとめて変えるコマンド。変わらなければ null */
  readonly command: Command | null;
  readonly model: PmxModel;
  readonly notes: readonly ToolNote[];
  readonly select: ToolSelection | null;
  readonly diff: readonly string[];
  /** 使ったことで増える問題 */
  readonly problems: readonly string[];
}
/** 道具を使うのに足りないもの。使えるなら null */
export const missingFor = (info: ToolInfo, selection: ToolSelection | null): string | null => (info.reference && !getState().reference ? needsReference : missingSelection(info, selection));
/** 道具が、お手本の画像を写したり、色や体つきを調べたりする口 */
function toolHost(): ToolHost & { readonly done: () => Promise<void> } {
  const { source, reference } = getState(), theirs = reference!.source, borrowed = borrowImages((path) => theirs.read(path), (path) => source!.read(path));
  const pictures = new Map<string, Promise<ImageData | null>>();
  const picture = (from: "model" | "reference", path: string) => {
    const key = `${from}:${path}`;
    if (!pictures.has(key)) pictures.set(key, (async () => {
      // 道具が番号を付けた名前では、お手本の側に見つからない
      const own = borrowed.files.get(path), image = own ? await decode(own, path) : await (from === "model" ? source! : theirs).load(path);
      if (!image) return null;
      const { width, height } = image, context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      image.close();
      return context.getImageData(0, 0, width, height);
    })().catch(() => null));
    return pictures.get(key)!;
  };
  return {
    place: borrowed.place,
    async colors(from, path, uvs) {
      const image = await picture(from, path);
      if (!image) return null;
      const { width, height, data } = image, wrap = (t: number, size: number) => Math.min(size - 1, Math.floor((t - Math.floor(t)) * size)), out: number[] = [];
      for (let i = 0; i + 1 < uvs.length; i += 2) { const at = (wrap(uvs[i + 1], height) * width + wrap(uvs[i], width)) * 4; out.push(data[at] / 255, data[at + 1] / 255, data[at + 2] / 255); }
      return out;
    },
    match: matchBody,
    async done() { const again = hold(borrowed.files); if (again.length > 0) await stage.viewport.reloadTextures(again); },
  };
}
/** 道具をモデルの写しに使い、結果を確かめる。モデルは変えない。 */
export async function tryTool(t: Usable, model: PmxModel, selection: ToolSelection | null, given: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<ToolResult> {
  const reference = t.info.reference ? getState().reference?.model ?? null : null;
  const missing = missingFor(t.info, selection), params = fillParams(t.info, given);
  if (missing) throw new Error(missing);
  const indices = t.info.target && selection?.target === t.info.target ? selection.indices : [];
  const host = reference && t.entry.file === null ? toolHost() : undefined;
  let run: { draft: unknown; materials: Parameters<typeof replaceWith>[2]; notes: readonly ToolNote[]; select: unknown };
  if (t.entry.file === null) run = await runTool(builtinPlugin.tools.find((x) => x.id === t.tool)!, cloneModel(model), indices, params, reference, host);
  else {
    const done = await runPluginTool(t.entry.code, { tool: t.tool, model, reference, selection: indices, params }, 60_000, signal);
    const notes = Array.isArray(done.notes) ? done.notes.map((n): ToolNote => ({ text: String(n?.text), level: n?.level === "warning" ? "warning" : "info" })) : [];
    run = { draft: done.model, materials: done.materials, notes: done.logs ? [...notes, { text: done.logs.trimEnd(), level: "info" }] : notes, select: done.select };
  }
  signal.throwIfAborted();
  await host?.done();
  const command = replaceWith(model, run.draft, run.materials), after = command ? applyCommands(model, [command]) : model;
  return {
    command, model: after, notes: run.notes, select: checkSelection(after, run.select), diff: command ? summarizeDiff(diffModels(model, after), 200) : [],
    problems: command ? newProblems(model, after).filter((x) => x.severity !== "info").slice(0, 20).map((x) => {
      const name = x.target === "geometry" || x.target === "textures" ? "" : `${collectionLabels[x.target]}「${getCollection(after, x.target)[x.index]?.name ?? x.index}」: `;
      return `${name}${x.message}`;
    }) : [],
  };
}

// ---- AIから使う ----

export const toolList = () => usableTools().map(({ plugin, entry, info }) => ({ ...info, id: `${plugin}/${info.id}`, plugin: entry.info!.name }));

export async function remoteTool(p: { tool: string; params?: Record<string, unknown>; where?: Selector; reason?: string; dryRun?: boolean }, signal: AbortSignal): Promise<unknown> {
  const model = needModel(), { source } = getState(), name = String(p.tool);
  const t = usableTools().find((x) => `${x.plugin}/${x.tool}` === name) ?? usableTools().find((x) => x.tool === name);
  if (!t) throw new Error(`道具「${name}」はありません。list_tools で調べてください`);
  const chosen = p.where && t.info.target ? { target: t.info.target, indices: select(model, t.info.target, p.where) } : toolSelection();
  // 推定した対応を、AIが確かめて直せるように返す
  const tables = pairTables(t.info, model, getState().reference?.model ?? null, chosen?.target === t.info.target ? chosen!.indices : [], fillParams(t.info, p.params));
  const pairs = Object.fromEntries(tables.map(({ key, rows }) => [key, rows.filter((r) => r.how !== "same")]));
  const { command, notes, diff, problems } = await tryTool(t, model, chosen, p.params ?? {}, signal);
  const about = { notes: notes.map((n) => (n.level === "warning" ? `注意: ${n.text}` : n.text)), ...(problems.length > 0 ? { newWarnings: problems } : {}) };
  if (!command) return { ...about, ...pairs, status: "unchanged" };
  if (p.dryRun) return { ...about, ...pairs, status: "dryRun", diff };
  if (getState().source !== source) throw new Error("その間に別のモデルが開かれました");
  return { ...about, ...pairs, ...propose({ commands: [command], label: t.info.label, reason: [p.reason, ...notes.map((n) => n.text)].filter(Boolean).join("\n"), whole: true }) };
}
