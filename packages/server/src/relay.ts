/** AIの依頼を、開いている画面へ中継する。画面は最後につながった1つだけを使う。 */
import type { WebSocket } from "ws";
import { cliName } from "@pmxforge/core";
import { UserError } from "./errors.ts";

export const editorMethods = [
  "getState", "open", "save", "query", "propose", "waitProposal", "undo", "validate", "select",
  "screenshot", "physicsTest", "poseTest", "inspectMesh", "uvMap", "bakePose", "makeMorph", "waitForRequest", "replyRequest", "attachments", "runScript", "texture", "listTools", "runTool", "openReference", "compare", "bridge", "draftSkill",
] as const;
export type EditorMethod = (typeof editorMethods)[number];

export const maxWaitMs = 10 * 60_000;
const waitMethods: readonly string[] = ["waitProposal", "waitForRequest"];
const slowMethods: readonly string[] = ["open", "save", "physicsTest", "poseTest", "inspectMesh", "propose", "bakePose", "makeMorph", "runScript", "runTool", "bridge"];

export function timeoutFor(method: string, params: unknown): number {
  if (waitMethods.includes(method)) {
    const wait = Number((params as { timeoutMs?: unknown } | null)?.timeoutMs);
    return Math.min(Number.isFinite(wait) && wait > 0 ? wait : 0, maxWaitMs) + 10_000;
  }
  return slowMethods.includes(method) ? 120_000 : 30_000;
}

export interface Relay {
  attach(socket: WebSocket): void;
  readonly connected: boolean;
  call(method: string, params: unknown, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<unknown>;
  close(): void;
}

interface Pending { readonly resolve: (v: unknown) => void; readonly reject: (e: Error) => void }

export function createRelay(onChange: () => void = () => {}): Relay {
  let active: WebSocket | null = null;
  let nextId = 1;
  const pending = new Map<number, Pending>();
  const failAll = (message: string) => {
    for (const p of [...pending.values()]) p.reject(new UserError(503, "no-editor", message));
  };

  const receive = (text: string) => {
    let message: { id?: unknown; result?: unknown; error?: unknown };
    try { message = JSON.parse(text); } catch { return; }
    const p = typeof message?.id === "number" ? pending.get(message.id) : undefined;
    if (!p) return;
    if (message.error !== undefined && message.error !== null) {
      const { error } = message;
      const detail = typeof error === "string" ? error : (error as { message?: unknown }).message;
      p.reject(new UserError(422, "editor", String(detail ?? "画面でエラーが起きました")));
    } else p.resolve(message.result ?? null);
  };

  return {
    get connected() { return active !== null; },
    attach(socket) {
      const old = active;
      active = socket;
      if (old) {
        failAll("編集画面が別のタブに切り替わりました。もう一度実行してください");
        old.send(JSON.stringify({ event: "replaced", data: {} }));
        old.close(4001, "replaced");
      }
      socket.on("message", (data) => { if (socket === active) receive(String(data)); });
      socket.on("error", () => {});
      socket.on("close", () => {
        if (socket !== active) return;
        active = null;
        failAll("編集画面が閉じられました");
        onChange();
      });
      onChange();
    },
    call(method, params, { signal, timeoutMs = timeoutFor(method, params) } = {}) {
      const socket = active;
      if (!(editorMethods as readonly string[]).includes(method)) {
        return Promise.reject(new UserError(400, "bad-method", `不明な method です: ${method}`));
      }
      if (!socket) return Promise.reject(new UserError(503, "no-editor", `編集画面が開かれていません。${cliName} open（MCPでは open_model）で開いてください`));
      return new Promise((resolve, reject) => {
        const id = nextId++;
        const finish = <A>(f: (v: A) => void) => (value: A) => {
          pending.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          f(value);
        };
        // 待つ人がいなくなったことを画面へ知らせ、利用者の依頼が宛先なしで消えるのを防ぐ。
        const cancel = () => { if (socket === active) socket.send(JSON.stringify({ event: "cancel", data: { id } })); };
        const fail = finish(reject);
        const abort = () => { cancel(); fail(new UserError(499, "cancelled", "依頼が取り消されました")); };
        const timer = setTimeout(() => {
          cancel();
          fail(new UserError(504, "timeout", `編集画面から応答がありません（${method}、${Math.round(timeoutMs / 1000)}秒）。タブが裏に隠れて止まっている場合は、手前に出してください`));
        }, timeoutMs);
        pending.set(id, { resolve: finish(resolve), reject: fail });
        if (signal?.aborted) { abort(); return; }
        signal?.addEventListener("abort", abort);
        socket.send(JSON.stringify({ id, method, params: params ?? {} }));
      });
    },
    close() {
      failAll("サーバーを終了しました");
      active?.close(1001, "shutdown");
    },
  };
}
