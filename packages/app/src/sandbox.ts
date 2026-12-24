/**
 * AIのスクリプトを動かす囲い。画面とは別のワーカーで、モデルの写しだけを渡して動かす。
 * サーバーがこのファイルにだけ付けるCSP（server.ts の sandboxPolicy）が、通信と、ほかのコードの読み込みを止める。
 * ここから出せるのは画面への返事だけで、受け取った側（script.ts の sealModel）が形を確かめる。
 */
import * as pmx from "@pmxforge/core";
import type { Command, PmxModel, QueryOptions } from "@pmxforge/core";

export interface SandboxInput { readonly code: string; readonly model: PmxModel; readonly selection: unknown; readonly marks: unknown }
export type SandboxOutput =
  | { readonly type: "texture"; readonly id: number; readonly path: string }
  | { readonly type: "done"; readonly model: unknown; /** 材質ごとの、初めのモデルでの番号。新しいものは -1 */ readonly materials: readonly number[]; readonly result: string | null; readonly logs: string }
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

/** 写すと消える材質の目印（core の origin）は、付け直す */
const copy = (item: { [pmx.origin]?: object }) => (item?.[pmx.origin] ? { ...structuredClone(item), [pmx.origin]: item[pmx.origin] } : structuredClone(item));
/** コマンドの結果を、書き換えてよい写しにして model に戻す。新しい要素どうしで中の配列を共有しないよう、1つずつ写す。 */
function thaw(model: Record<string, unknown>, next: PmxModel): void {
  for (const [key, value] of Object.entries(next)) {
    if (value === model[key]) continue;
    const known = Array.isArray(model[key]) ? new Set<unknown>(model[key]) : null;
    model[key] = Array.isArray(value) ? value.map((item) => (known?.has(item) ? item : copy(item))) : value;
  }
}

/** スクリプトの何行目の誤りか */
function lineOf(error: Error): string {
  const line = Number(/<anonymous>:(\d+):\d+\)?$/m.exec(error.stack ?? "")?.[1]) - headLines;
  return line > 0 ? `（${line}行目）` : "";
}
const Script = (async () => {}).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
// new Function は、引数の並びと本文の前に2行を足す。その次に "use strict" の1行を置く
const headLines = 3;

async function run({ code, model, selection, marks }: SandboxInput): Promise<void> {
  // CSPが効いていなければ（開発用のサーバーなど）、囲いにならないので動かさない
  if (await fetch(location.origin).then(() => true, () => false)) throw new Error("スクリプトを安全に動かす準備ができていません。アプリをビルドしたもので開いてください");
  const before = pmx.markMaterials(model), first = before.materials.map((x) => x[pmx.origin]);
  const draft = { ...before } as unknown as Record<string, unknown>;
  const tools = {
    model: draft, selection, marks,
    // sidePairs は配列ごとに答えを覚えるので、書き換えた後も合うように写しで調べる
    pmx: { ...pmx, sidePairs: (m: PmxModel, target: pmx.MirrorTarget) => pmx.sidePairs({ ...m, [target]: [...m[target]] }, target) },
    apply: (commands: Command | Command[]) => thaw(draft, pmx.applyCommands(draft as unknown as PmxModel, Array.isArray(commands) ? commands : [commands])),
    query: (options: QueryOptions) => pmx.queryItems(draft as unknown as PmxModel, options),
    validate: () => pmx.validateModel(draft as unknown as PmxModel),
    texture: (which: number | string) => pixels(typeof which === "number" ? (draft.textures as string[])[which] : which),
    console: { log, info: log, warn: log, error: log, debug: log },
  };
  const script = new Script(...Object.keys(tools), `"use strict";\n${code}\n`);
  const result = await script(...Object.values(tools));
  const materials = Array.isArray(draft.materials) ? draft.materials.map((x) => first.indexOf(x?.[pmx.origin] ?? {})) : [];
  send({ type: "done", model: draft, materials, result: result === undefined ? null : cut(show(result)), logs });
}

addEventListener("message", ({ data }: MessageEvent<SandboxInput | { id: number; image: ImageBitmap | null }>) => {
  if ("id" in data) { waiting.get(data.id)?.(data.image); return; }
  run(data).catch((e: unknown) => send({ type: "failed", message: e instanceof Error ? `${e.name}: ${e.message}${lineOf(e)}` : show(e), logs }));
});
