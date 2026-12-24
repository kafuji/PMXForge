/** AIのスクリプトを囲い（sandbox.ts）の中で動かす。モデルは写しを渡すので、結果を受け取るまで何も変わらない。 */
import type { PmxModel } from "@pmxforge/core";
import type { SandboxInput, SandboxOutput } from "./sandbox.ts";

export interface ScriptRun {
  /** 書き換えられた写し。形はまだ確かめていない */
  readonly draft: unknown;
  /** 写しの材質ごとの、渡したモデルでの番号。新しいものは -1 */
  readonly materials: readonly number[];
  readonly result: string | null;
  readonly logs: string;
}

export function runScript(input: SandboxInput, loadTexture: (path: string) => Promise<ImageBitmap | null>, timeoutMs: number, signal: AbortSignal): Promise<ScriptRun> {
  const worker = new Worker(new URL("./sandbox.ts", import.meta.url), { type: "module" });
  const allowed = new Set((input.model as PmxModel).textures);
  let finish = () => {};
  return new Promise<ScriptRun>((resolve, reject) => {
    const abort = () => reject(new Error("中止しました"));
    const timer = setTimeout(() => reject(new Error(`スクリプトが${timeoutMs / 1000}秒で終わらないため、止めました`)), timeoutMs);
    signal.addEventListener("abort", abort);
    finish = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); };
    worker.onerror = (e) => reject(new Error(`スクリプトを動かせません: ${e.message ?? "読み込めませんでした"}`));
    worker.onmessageerror = () => reject(new Error("スクリプトの結果を受け取れません"));
    worker.onmessage = async ({ data }: MessageEvent<SandboxOutput>) => {
      if (data.type === "texture") {
        // 読めるのは、モデルが使っているテクスチャだけ
        const image = allowed.has(data.path) ? await loadTexture(data.path).catch(() => null) : null;
        worker.postMessage({ id: data.id, image }, image ? [image] : []);
      } else if (data.type === "done") resolve({ draft: data.model, materials: data.materials, result: data.result, logs: data.logs });
      else reject(new Error(`${data.message}${data.logs ? `\n出力:\n${data.logs}` : ""}`));
    };
    if (signal.aborted) abort();
    else worker.postMessage(input);
  }).finally(() => { finish(); worker.terminate(); });
}
