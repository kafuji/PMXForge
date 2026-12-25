/** AIのスクリプトとプラグインを、囲い（sandbox.ts）の中で動かす。モデルは写しを渡すので、結果を受け取るまで何も変わらない。 */
import type { Claim, PluginInfo, PmxModel } from "@pmxforge/core";
import type { PluginInput, SandboxInput, SandboxOutput, ScriptInput } from "./sandbox.ts";

type Done = Extract<SandboxOutput, { type: "done" }>;
export interface ScriptRun {
  /** 書き換えられた写し。形はまだ確かめていない */
  readonly draft: unknown;
  /** 写しの材質が、渡したモデルのどれだったか */
  readonly materials: readonly Claim[];
  readonly result: string | null;
  readonly logs: string;
}
type LoadTexture = (path: string) => Promise<ImageBitmap | null>;

export async function runScript(input: ScriptInput, loadTexture: LoadTexture, timeoutMs: number, signal: AbortSignal): Promise<ScriptRun> {
  const { model, materials, result, logs } = await start(input, timeoutMs, signal, new Set((input.model as PmxModel).textures), loadTexture) as Done;
  return { draft: model, materials, result, logs };
}
/** プラグインの説明を読む。形はまだ確かめていない */
export const describePlugin = async (plugin: string, signal: AbortSignal): Promise<PluginInfo> => (await start({ plugin }, 5000, signal) as Extract<SandboxOutput, { type: "described" }>).info;
/** プラグインの道具を動かす。結果の形はまだ確かめていない */
export const runPluginTool = async (plugin: string, use: NonNullable<PluginInput["use"]>, timeoutMs: number, signal: AbortSignal): Promise<Done> => await start({ plugin, use }, timeoutMs, signal) as Done;

function start(input: SandboxInput, timeoutMs: number, signal: AbortSignal, textures: ReadonlySet<string> = new Set(), loadTexture: LoadTexture = async () => null): Promise<SandboxOutput> {
  const worker = new Worker(new URL("./sandbox.ts", import.meta.url), { type: "module" }), what = "plugin" in input ? "プラグイン" : "スクリプト";
  let finish = () => {};
  return new Promise<SandboxOutput>((resolve, reject) => {
    const abort = () => reject(new Error("中止しました"));
    const timer = setTimeout(() => reject(new Error(`${what}が${timeoutMs / 1000}秒で終わらないため、止めました`)), timeoutMs);
    signal.addEventListener("abort", abort);
    finish = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); };
    worker.onerror = (e) => reject(new Error(`${what}を動かせません: ${e.message ?? "読み込めませんでした"}`));
    worker.onmessageerror = () => reject(new Error(`${what}の結果を受け取れません`));
    worker.onmessage = async ({ data }: MessageEvent<SandboxOutput>) => {
      if (data.type === "texture") {
        // 読めるのは、モデルが使っているテクスチャだけ
        const image = textures.has(data.path) ? await loadTexture(data.path).catch(() => null) : null;
        worker.postMessage({ id: data.id, image }, image ? [image] : []);
      } else if (data.type === "failed") reject(new Error(`${data.message}${data.logs ? `\n出力:\n${data.logs}` : ""}`));
      else resolve(data);
    };
    if (signal.aborted) abort();
    else worker.postMessage(input);
  }).finally(() => { finish(); worker.terminate(); });
}
