/**
 * AIのスクリプトと、利用者が加えたプラグインを動かす囲い。画面とは別のワーカーで、モデルの写しだけを渡して動かす。
 * サーバーがこのファイルにだけ付けるCSP（server.ts の sandboxPolicy）が、通信と、ほかのコードの読み込みを止める。
 * ここから出せるのは画面への返事だけで、受け取った側（script.ts と plugins.ts）が形を確かめる。
 */
import * as pmx from "@pmxforge/core";
import type { Claim, ParamValues, Plugin, PluginInfo, PmxModel, ToolNote, ToolSelection } from "@pmxforge/core";

export interface ScriptInput { readonly code: string; readonly model: PmxModel; readonly reference: PmxModel | null; readonly selection: unknown; readonly marks: unknown }
/** use がなければ、プラグインの説明だけを返す */
export interface PluginInput { readonly plugin: string; readonly use?: { readonly tool: string; readonly model: PmxModel; readonly reference: PmxModel | null; readonly selection: readonly number[]; readonly params: ParamValues } }
export type SandboxInput = ScriptInput | PluginInput;
export type SandboxOutput =
  | { readonly type: "texture"; readonly id: number; readonly path: string }
  | { readonly type: "described"; readonly info: PluginInfo }
  | {
      readonly type: "done"; readonly model: unknown; readonly materials: readonly Claim[]; readonly result: string | null; readonly logs: string;
      /** プラグインの道具だけ */
      readonly notes?: readonly ToolNote[]; readonly select?: ToolSelection | null;
    }
  | { readonly type: "failed"; readonly message: string; readonly logs: string };

const maxResult = 60_000, maxLogs = 20_000;
const send = (message: SandboxOutput) => postMessage(message);

let logs = "";
const show = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  return JSON.stringify(pmx.jsonSafe(value)) ?? String(value);
};
const log = (...values: unknown[]) => { if (logs.length < maxLogs) logs = `${logs}${values.map(show).join(" ")}\n`.slice(0, maxLogs); };
const cut = (text: string) => (text.length <= maxResult ? text : `${text.slice(0, maxResult)}…（全部で${text.length}文字。必要な所だけを返してください）`);

/** 画面から届くのを待っているテクスチャ */
const waiting = new Map<number, (image: ImageBitmap | null) => void>();
async function pixels(path: string): Promise<{ width: number; height: number; data: Uint8ClampedArray } | null> {
  const id = waiting.size + 1;
  const image = await new Promise<ImageBitmap | null>((done) => { waiting.set(id, done); send({ type: "texture", id, path }); });
  if (!image) return null;
  const { width, height } = image, context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

/** スクリプトの何行目の誤りか */
function lineOf(error: Error): string {
  const line = Number(/<anonymous>:(\d+):\d+\)?$/m.exec(error.stack ?? "")?.[1]) - headLines;
  return line > 0 ? `（${line}行目）` : "";
}
const Script = (async () => {}).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
// new Function は、引数の並びと本文の前に2行を足す。その次に "use strict" の1行を置く
const headLines = 3;

// sidePairs は配列ごとに答えを覚えるので、書き換えた後も合うように写しで調べる
const helpers = { ...pmx, sidePairs: pmx.freshSidePairs };
const consoleTools = { log, info: log, warn: log, error: log, debug: log };
/** コードを、tools の名前だけが使える関数として動かす */
const evaluate = (code: string, tools: Record<string, unknown>): Promise<unknown> => new Script(...Object.keys(tools), `"use strict";\n${code}\n`)(...Object.values(tools));

async function run(input: SandboxInput): Promise<void> {
  // CSPが効いていなければ（開発用のサーバーなど）、囲いにならないので動かさない
  if (await fetch(location.origin).then(() => true, () => false)) throw new Error("スクリプトを安全に動かす準備ができていません。アプリをビルドしたもので開いてください");
  if ("plugin" in input) await runPlugin(input); else await runScript(input);
}
async function runScript({ code, model, reference, selection, marks }: ScriptInput): Promise<void> {
  const draft = pmx.openDraft(model), textures = () => draft.model.textures as string[];
  const result = await evaluate(code, {
    model: draft.model, reference, selection, marks, pmx: helpers, apply: draft.apply, query: draft.query, validate: draft.validate,
    texture: (which: number | string) => pixels(typeof which === "number" ? textures()[which] : which), console: consoleTools,
  });
  send({ type: "done", model: draft.model, materials: draft.claims(), result: result === undefined ? null : cut(show(result)), logs });
}
async function runPlugin({ plugin: code, use }: PluginInput): Promise<void> {
  const defined: Plugin[] = [];
  await evaluate(code, { definePlugin: (given: unknown) => { defined.push(pmx.readPlugin(given)); }, pmx: helpers, console: consoleTools });
  if (defined.length !== 1) throw new Error(defined.length === 0 ? "definePlugin が呼ばれていません" : "definePlugin は、1つのファイルで1回だけ呼んでください");
  if (!use) { send({ type: "described", info: pmx.pluginInfo(defined[0]) }); return; }
  const tool = defined[0].tools.find((t) => t.id === use.tool);
  if (!tool) throw new Error(`道具「${use.tool}」がありません`);
  const { draft, materials, notes, select } = await pmx.runTool(tool, use.model, use.selection, use.params, use.reference);
  send({ type: "done", model: draft, materials, result: null, logs, notes, select });
}

addEventListener("message", ({ data }: MessageEvent<SandboxInput | { id: number; image: ImageBitmap | null }>) => {
  if ("id" in data) { waiting.get(data.id)?.(data.image); return; }
  run(data).catch((e: unknown) => send({ type: "failed", message: e instanceof Error ? `${e instanceof pmx.CommandError ? "" : `${e.name}: `}${e.message}${lineOf(e)}` : show(e), logs }));
});
