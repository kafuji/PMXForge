/**
 * プラグインの形と、その動かし方。標準の道具（builtin/）も、利用者が加えるプラグインも、同じ形で書く。
 * 書く人向けの説明は docs/plugins.md。ここの形を変えるときは、前からあるプラグインを動かなくしない。
 */
import { applyCommands, fail } from "./commands.ts";
import type { Command } from "./commands.ts";
import { markMaterials } from "./meta.ts";
import { sidePairs } from "./mirror.ts";
import type { MirrorTarget } from "./mirror.ts";
import { origin } from "./model.ts";
import type { PmxModel } from "./model.ts";
import { pairRows } from "./pairs.ts";
import type { Pair } from "./pairs.ts";
import { queryItems } from "./query.ts";
import type { QueryOptions } from "./query.ts";
import { collectionLabels, collections, getCollection } from "./schema.ts";
import type { Collection } from "./schema.ts";
import type { Claim } from "./script.ts";
import { validateModel } from "./validate.ts";
import type { Issue } from "./validate.ts";

/** プラグインが api に書く番号。前のプラグインが動かなくなる変更をしたときだけ上げる */
export const pluginApi = 1;

interface ParamBase {
  readonly label: string;
  readonly help?: string;
  /** 前に使った値を、次に開いたときの初めの値にしない。使うたびに変わる移動量など */
  readonly once?: boolean;
}
interface Option { readonly value: string; readonly label: string }
/** 道具の設定の項目。設定の画面はここから作る */
export type Param =
  | ParamBase & { readonly kind: "number"; readonly default: number; readonly min?: number; readonly max?: number; readonly step?: number; readonly integer?: boolean }
  | ParamBase & { readonly kind: "boolean"; readonly default: boolean }
  | ParamBase & { readonly kind: "text"; readonly default: string }
  /** 1つ選ぶ */
  | ParamBase & { readonly kind: "choice"; readonly options: readonly Option[]; readonly default: string }
  /** いくつでも選ぶ */
  | ParamBase & { readonly kind: "choices"; readonly options: readonly Option[]; readonly default: readonly string[] }
  /** 要素を1つ選ぶ。値は番号で、選ばなければ -1。from が "reference" なら、お手本モデルから選ぶ */
  | ParamBase & { readonly kind: "item"; readonly target: Collection; readonly from?: "reference" }
  /** 要素をいくつでも選ぶ。値は番号の配列で、初めは空 */
  | ParamBase & { readonly kind: "items"; readonly target: Collection; readonly from?: "reference" }
  /**
   * 対応表。選んでいる要素のそれぞれに、お手本のどれをあてるか。値は { index, from } の配列で、書かなかった要素は、名前などから決める。
   * by が "sway" なら、剛体を1つずつでなく、髪の束やスカートのようなまとまりで組にする。unless は、選ばれていれば表を使わない item の設定の名前。
   */
  | ParamBase & { readonly kind: "pairs"; readonly target: Collection; readonly by?: "sway"; readonly unless?: string };
export type ParamValue = number | boolean | string | readonly string[] | readonly number[] | readonly Pair[];
export type ParamValues = Readonly<Record<string, ParamValue>>;

/** 道具の説明。画面とAIに渡すので、処理（run）を含まない */
export interface ToolInfo {
  readonly id: string;
  readonly label: string;
  readonly help?: string;
  /** 何を選んで使う道具か。省くと、選択に関係なく使える */
  readonly target?: Exclude<Collection, "textures">;
  /** 選ぶ数の下限。target があるときの初めの値は1 */
  readonly min?: number;
  /** お手本モデルを使う道具か。開いていなければ動かさない */
  readonly reference?: boolean;
  readonly params?: Readonly<Record<string, Param>>;
}
export interface Tool extends ToolInfo { readonly run: (context: ToolContext) => void | Promise<void> }
export interface PluginInfo {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly author?: string;
  readonly description?: string;
  readonly tools: readonly ToolInfo[];
}
export interface Plugin extends PluginInfo { readonly api: number; readonly tools: readonly Tool[] }

export interface ToolNote { readonly text: string; readonly level: "info" | "warning" }
export interface ToolSelection { readonly target: Collection; readonly indices: readonly number[] }
export interface Writable { [key: string]: any }

export interface ToolContext {
  /** 書き換えてよい写し。形は PmxModel と同じ */
  readonly model: PmxModel & Writable;
  /** お手本モデル。変えても、何にも反映されない。reference を true にした道具だけに渡し、ほかでは null */
  readonly reference: PmxModel | null;
  /** 選んでいる要素の番号。target のない道具では空 */
  readonly selection: readonly number[];
  readonly params: Writable;
  /** 編集コマンドを写しに当てる。要素を足す・消す・並べ替えるときは、参照の番号も付け替わるこちらを使う */
  readonly apply: (commands: Command | readonly Command[]) => void;
  readonly query: (options: QueryOptions) => ReturnType<typeof queryItems>;
  readonly validate: () => Issue[];
  /** 何をしたか、何をしなかったかを、適用する前の画面に出す */
  readonly note: (text: string, level?: ToolNote["level"]) => void;
  /** 適用した後に選ぶもの。番号は、処理が終わった時点のもの */
  readonly select: (target: Collection, indices: readonly number[]) => void;
  /** 画像のファイルやポーズの計算に触れる口。標準の道具だけに渡す */
  readonly host: ToolHost;
}
/** core はファイルにも画像にも触れず、ポーズも計算しないので、道具を動かす側が用意する */
export interface ToolHost {
  /** お手本のテクスチャを、モデルで使うときのパスを決める。写すのは、適用した後。ファイルがなければ、同じパスを返す */
  readonly place: (path: string) => Promise<string>;
  /** 画像の、UV（2つずつ）の所の色（0〜1のRGBを3つずつ）。読めなければ null */
  readonly colors: (from: "model" | "reference", path: string, uvs: readonly number[]) => Promise<readonly number[] | null>;
  /** part の腕、指、足の向きと骨の長さを、to に合わせた形にする */
  readonly match: (part: PmxModel, to: PmxModel) => PmxModel;
}
const noHost: ToolHost = { place: async (path) => path, colors: async () => null, match: (part) => part };

// ---- 形の確認 ----

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const limits = { short: 100, long: 2000, tools: 50, params: 50, options: 200 };

function text(value: unknown, where: string, max = limits.short): string {
  if (typeof value !== "string" || value.trim() === "") return fail(`${where} に文字列を書いてください`);
  return value.length <= max ? value : fail(`${where} が長すぎます（${max}文字まで）`);
}
const optional = (value: unknown, where: string, max = limits.long) => (value === undefined ? undefined : text(value, where, max));
const without = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
function list(value: unknown, where: string, max: number): readonly unknown[] {
  if (!Array.isArray(value)) return fail(`${where} は配列にしてください`);
  return value.length <= max ? value : fail(`${where} が多すぎます（${max}個まで）`);
}
const once = (ids: readonly string[], where: string) => { ids.forEach((id, i) => { if (ids.indexOf(id) !== i) fail(`${where} の「${id}」が重なっています`); }); };
function identifier(value: unknown, where: string): string {
  return typeof value === "string" && idPattern.test(value) ? value : fail(`${where} は、半角の英小文字、数字、- で書いてください（64文字まで）`);
}

function readParam(given: unknown, where: string): Param {
  if (!isObject(given)) return fail(`${where} の形が不正です`);
  const base = { label: text(given.label, `${where}.label`), help: optional(given.help, `${where}.help`), once: given.once === true || undefined };
  const { kind } = given;
  let param: Param;
  switch (kind) {
    case "number": {
      const { min, max, step, integer } = given;
      for (const [key, v] of Object.entries({ min, max, step })) if (v !== undefined && !Number.isFinite(v)) fail(`${where}.${key} は数値にしてください`);
      param = { ...base, kind, default: given.default as number, min: min as number, max: max as number, step: step as number, integer: integer === true || undefined };
      break;
    }
    case "boolean": case "text": param = { ...base, kind, default: given.default as never }; break;
    case "choice": case "choices": {
      const options = list(given.options, `${where}.options`, limits.options).map((o, i): Option => {
        const x = isObject(o) ? o : fail(`${where}.options[${i}] は { value, label } にしてください`);
        return { value: text(x.value, `${where}.options[${i}].value`), label: text(x.label, `${where}.options[${i}].label`) };
      });
      if (options.length === 0) fail(`${where}.options が空です`);
      once(options.map((o) => o.value), `${where}.options`);
      param = { ...base, kind, options, default: given.default as never };
      break;
    }
    case "item": case "items": param = { ...base, kind, target: collections.includes(given.target as Collection) ? given.target as Collection : fail(`${where}.target は ${collections.join(", ")} のどれかです`), from: given.from === undefined || given.from === "reference" ? given.from : fail(`${where}.from に書けるのは "reference" だけです`) }; break;
    case "pairs": {
      const { target, by, unless } = given;
      if (by !== undefined && (by !== "sway" || target !== "rigidBodies")) fail(`${where}.by に書けるのは、target が rigidBodies のときの "sway" だけです`);
      param = { ...base, kind, target: collections.includes(target as Collection) ? target as Collection : fail(`${where}.target は ${collections.join(", ")} のどれかです`), by: by as "sway" | undefined, unless: optional(unless, `${where}.unless`, limits.short) };
      break;
    }
    default: return fail(`${where}.kind は number, boolean, text, choice, choices, item, items, pairs のどれかです`);
  }
  if (param.kind !== "item" && param.kind !== "items" && param.kind !== "pairs") checkParam(param, param.default, `${where}.default`);
  return without(param);
}

function readTool(given: unknown, where: string): Tool {
  if (!isObject(given)) return fail(`${where} の形が不正です`);
  const { target, min, run, params = {} } = given;
  if (typeof run !== "function") fail(`${where}.run に、処理を関数で書いてください`);
  if (target !== undefined && (target === "textures" || !collections.includes(target as Collection))) fail(`${where}.target は ${collections.filter((c) => c !== "textures").join(", ")} のどれかです`);
  if (min !== undefined && (!Number.isInteger(min) || (min as number) < 0)) fail(`${where}.min は0以上の整数にしてください`);
  if (!isObject(params) || Object.keys(params).length > limits.params) return fail(`${where}.params は、${limits.params}個までの項目をオブジェクトで書いてください`);
  for (const [key, p] of Object.entries(params)) if (isObject(p) && p.kind === "pairs" && (given.reference !== true || target !== p.target)) fail(`${where}.params.${key} の対応表には、道具の reference を true にし、target を同じにしてください`);
  return without<Tool>({
    id: identifier(given.id, `${where}.id`), label: text(given.label, `${where}.label`), help: optional(given.help, `${where}.help`),
    target: target as ToolInfo["target"], min: min as number | undefined, reference: given.reference === true || undefined,
    params: Object.fromEntries(Object.entries(params).map(([key, p]) => [/^\w{1,64}$/.test(key) && key !== "__proto__" ? key : fail(`${where}.params の名前「${key}」は使えません`), readParam(p, `${where}.params.${key}`)])),
    run: run as Tool["run"],
  });
}

/** 書かれたプラグインの形を確かめる。使えない書き方なら CommandError */
export function readPlugin(given: unknown): Plugin {
  if (!isObject(given)) return fail("definePlugin には、プラグインの内容をオブジェクトで渡してください");
  const { api } = given;
  if (!Number.isInteger(api) || (api as number) < 1) fail(`api に番号を書いてください（今は ${pluginApi}）`);
  if ((api as number) > pluginApi) fail("このプラグインには、もっと新しい版のアプリが必要です");
  const tools = list(given.tools, "tools", limits.tools).map((t, i) => readTool(t, `tools[${i}]`));
  if (tools.length === 0) fail("tools が空です");
  once(tools.map((t) => t.id), "tools の id");
  return without<Plugin>({
    api: api as number, id: identifier(given.id, "id"), name: text(given.name, "name"), version: optional(given.version, "version", limits.short),
    author: optional(given.author, "author", limits.short), description: optional(given.description, "description"), tools,
  });
}
/** 処理を除いた説明。JSONで渡せる */
export const pluginInfo = ({ api: _, tools, ...plugin }: Plugin): PluginInfo => ({ ...plugin, tools: tools.map(({ run: _run, ...tool }) => tool) });
/** 囲いの外で、受け取った説明の形を確かめ直す */
export const readPluginInfo = (given: unknown): PluginInfo =>
  pluginInfo(readPlugin(isObject(given) && Array.isArray(given.tools) ? { ...given, api: pluginApi, tools: given.tools.map((t) => (isObject(t) ? { ...t, run: () => {} } : t)) } : given));

// ---- 設定の値 ----

function checkParam(param: Param, value: unknown, where: string): ParamValue {
  switch (param.kind) {
    case "number": {
      const { min = -Infinity, max = Infinity } = param;
      if (typeof value !== "number" || !Number.isFinite(value) || (param.integer && !Number.isInteger(value))) return fail(`${where} は${param.integer ? "整数" : "数値"}にしてください`);
      return value >= min && value <= max ? value : fail(`${where} は${min === -Infinity ? "" : `${min}以上`}${max === Infinity ? "" : `${max}以下`}にしてください: ${value}`);
    }
    case "boolean": return typeof value === "boolean" ? value : fail(`${where} は true か false にしてください`);
    case "text": return typeof value === "string" ? value : fail(`${where} は文字列にしてください`);
    case "choice": return param.options.some((o) => o.value === value) ? value as string : fail(`${where} は ${param.options.map((o) => o.value).join(", ")} のどれかです`);
    case "choices": return Array.isArray(value) && value.every((v) => param.options.some((o) => o.value === v)) ? value as string[] : fail(`${where} は ${param.options.map((o) => o.value).join(", ")} を並べた配列にしてください`);
    case "item": return Number.isInteger(value) && (value as number) >= -1 ? value as number : fail(`${where} は番号にしてください`);
    case "items": return Array.isArray(value) && value.every((v) => Number.isInteger(v) && v >= 0) ? [...new Set(value as number[])] : fail(`${where} は番号を並べた配列にしてください`);
    case "pairs": return Array.isArray(value) && value.every((v) => isObject(v) && Number.isInteger(v.index) && (v.index as number) >= 0 && Number.isInteger(v.from) && (v.from as number) >= -1)
      ? value.map(({ index, from }: Pair) => ({ index, from })) : fail(`${where} は { index: 番号, from: お手本の番号（写さないなら -1） } を並べた配列にしてください`);
  }
}
export const defaultParams = (tool: ToolInfo): ParamValues => Object.fromEntries(Object.entries(tool.params ?? {}).map(([key, p]) => [key, p.kind === "item" ? -1 : p.kind === "items" || p.kind === "pairs" ? [] : p.default]));

/** 省いた項目を初めの値で埋め、値の種類と範囲を確かめる */
export function fillParams(tool: ToolInfo, given: Readonly<Record<string, unknown>> = {}): ParamValues {
  const params = tool.params ?? {};
  for (const key of Object.keys(given)) if (!Object.hasOwn(params, key)) fail(`設定「${key}」はありません（使える設定: ${Object.keys(params).join(", ") || "なし"}）`);
  return { ...defaultParams(tool), ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined).map(([key, v]) => [key, checkParam(params[key], v, `設定「${params[key].label}」（${key}）`)])) };
}

/** 選び方が足りないときの説明。使えるなら null */
export function missingSelection(tool: ToolInfo, selection: ToolSelection | null): string | null {
  const { target, min = 1 } = tool, count = selection && selection.target === target ? selection.indices.length : 0;
  if (!target || count >= min) return null;
  return min === 1 ? `${collectionLabels[target]}を選んでください` : `${collectionLabels[target]}を${min}つ以上選んでください`;
}

// ---- 動かす ----

/** 写すと消える材質の目印は、付け直す */
const copy = (item: { [origin]?: object }) => (item?.[origin] ? { ...structuredClone(item), [origin]: item[origin] } : structuredClone(item));

export interface Draft {
  readonly model: Record<string, unknown>;
  readonly apply: ToolContext["apply"];
  readonly query: ToolContext["query"];
  readonly validate: ToolContext["validate"];
  /** 写しの材質が、元のモデルのどれだったか */
  readonly claims: () => Claim[];
}
/** 書き換えてよいモデルを用意する。model は、ほかで使っていない写しを渡す。 */
export function openDraft(model: PmxModel): Draft {
  const before = markMaterials(model), first = before.materials.map((x) => x[origin]);
  const draft = { ...before } as unknown as Record<string, unknown>, now = () => draft as unknown as PmxModel;
  return {
    model: draft,
    apply(commands) {
      const next = applyCommands(now(), Array.isArray(commands) ? commands : [commands as Command]);
      for (const [key, value] of Object.entries(next)) {
        if (value === draft[key]) continue;
        // 新しい要素どうしで中の配列を共有しないよう、1つずつ写す
        const known = Array.isArray(draft[key]) ? new Set<unknown>(draft[key]) : null;
        draft[key] = Array.isArray(value) ? value.map((item) => (known?.has(item) ? item : copy(item))) : value;
      }
    },
    query: (options) => queryItems(now(), options),
    validate: () => validateModel(now()),
    claims: () => (Array.isArray(draft.materials) ? draft.materials.map((x): Claim => (x?.[origin] ? first.indexOf(x[origin]) : null)) : []),
  };
}
/** 書き換えてよい写しを作る */
export const cloneModel = (model: PmxModel): PmxModel => structuredClone(model);

/** sidePairs は配列ごとに答えを覚える。書き換えた後も合うように、写しで調べる */
export const freshSidePairs = (m: PmxModel, target: MirrorTarget): Int32Array => sidePairs({ ...m, [target]: [...m[target]] }, target);

export interface ToolRun {
  /** 書き換えられた写し。形はまだ確かめていない */
  readonly draft: unknown;
  readonly materials: readonly Claim[];
  readonly notes: readonly ToolNote[];
  readonly select: ToolSelection | null;
}
const maxNotes = 500;

export const needsReference = "お手本モデルを開いてください";

/** 道具を、モデルの写しに対して動かす。 */
export async function runTool(tool: Tool, copied: PmxModel, selection: readonly number[], given: Readonly<Record<string, unknown>>, reference: PmxModel | null = null, host: ToolHost = noHost): Promise<ToolRun> {
  const params = fillParams(tool, given), missing = missingSelection(tool, tool.target ? { target: tool.target, indices: selection } : null);
  if (missing) fail(missing);
  if (tool.reference && !reference) fail(needsReference);
  if (tool.target) for (const i of selection) if (!Number.isInteger(i) || !(i in getCollection(copied, tool.target))) fail(`${collectionLabels[tool.target]} ${i} はありません`);
  // 対応表は、書かなかった行も埋めて渡す
  const filled = Object.fromEntries(Object.entries(tool.params ?? {}).flatMap(([key, p]) => (p.kind === "pairs" ? [[key, pairRows(p, copied, reference!, selection, params[key] as readonly Pair[])]] : [])));
  const draft = openDraft(copied), notes: ToolNote[] = [];
  let select: ToolSelection | null = null;
  await tool.run({
    model: draft.model as unknown as ToolContext["model"], reference: tool.reference ? reference : null, selection: tool.target ? [...selection] : [], params: { ...params, ...filled },
    apply: draft.apply, query: draft.query, validate: draft.validate,
    note: (value, level = "info") => { if (notes.length < maxNotes) notes.push({ text: String(value).slice(0, limits.long), level: level === "warning" ? "warning" : "info" }); },
    select: (target, indices) => { select = { target, indices: [...indices] }; }, host,
  });
  return { draft: draft.model, materials: draft.claims(), notes, select };
}

/** 囲いの外で、道具が選ぶように言ったものを確かめる。なくなった番号は除く */
export function checkSelection(model: PmxModel, given: unknown): ToolSelection | null {
  if (!isObject(given) || !collections.includes(given.target as Collection) || !Array.isArray(given.indices)) return null;
  const target = given.target as Collection, n = getCollection(model, target).length;
  return { target, indices: given.indices.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < n) };
}
