/** 動いているサーバーの接続情報と、そこへの依頼。 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { cliName } from "@pmxforge/core";
import { UserError } from "./errors.ts";
import { renameWithRetry } from "./files.ts";
import { timeoutFor } from "./relay.ts";
import type { EditorMethod } from "./relay.ts";

export interface Session { readonly port: number; readonly token: string; readonly pid: number }
export interface Status { readonly ok: true; readonly version: string; readonly pid: number; readonly editorConnected: boolean }

/** 環境変数の設定。env("HOME") は PMXFORGE_HOME */
export const env = (name: string): string | undefined => process.env[`${cliName.toUpperCase()}_${name}`];
/** 設定と接続情報を置くフォルダー */
export const home = () => env("HOME") || join(homedir(), `.${cliName}`);
/** home() の name に JSON を書く。書いている途中で落ちても、前の内容が残る。 */
export async function writeHome(name: string, value: unknown): Promise<void> {
  await mkdir(home(), { recursive: true, mode: 0o700 });
  const path = join(home(), name), temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 1), { mode: 0o600 });
  await renameWithRetry(temp, path);
}
export const writeSession = (session: Session): Promise<void> => writeHome("session.json", session);

/** 最後に使った接続情報。サーバーが動いているとは限らない。 */
export async function readSession(): Promise<Session | null> {
  try {
    const s = JSON.parse(await readFile(join(home(), "session.json"), "utf8")) as Session;
    return Number.isInteger(s.port) && s.port > 0 && s.port < 65536 && typeof s.token === "string" && s.token.length >= 32 && Number.isInteger(s.pid) ? s : null;
  } catch { return null; }
}

export async function findRunning(): Promise<{ session: Session; status: Status } | null> {
  const session = await readSession();
  if (!session) return null;
  try { process.kill(session.pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EPERM") return null; }
  try {
    const status = await requestJson(session, "GET", "/api/status", undefined, { timeoutMs: 3000 }) as Status;
    return status.ok && status.pid === session.pid ? { session, status } : null;
  } catch { return null; }
}

// 標準の fetch は応答を5分までしか待てないので、長く待つ依頼のために http を直接使う。
export function requestJson(
  session: Session, method: "GET" | "POST", path: string, body: unknown, options: { timeoutMs: number; signal?: AbortSignal },
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = request({
      host: "127.0.0.1", port: session.port, method, path, signal: options.signal,
      headers: { "x-editor-token": session.token, ...(data ? { "content-type": "application/json", "content-length": data.length } : {}) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => {
        let json: { error?: string; code?: string };
        try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { reject(new UserError(502, "bad-response", "サーバーの応答が不正です")); return; }
        if (res.statusCode === 200) resolve(json);
        else reject(new UserError(res.statusCode ?? 500, json.code ?? "internal", json.error ?? "サーバーでエラーが起きました"));
      });
    });
    req.setTimeout(options.timeoutMs, () => req.destroy(new UserError(504, "timeout", "サーバーから応答がありません")));
    req.on("error", (e) => reject(e instanceof UserError ? e : new UserError(503, "no-server", `サーバーにつながりません: ${e.message}`)));
    req.end(data);
  });
}

export async function callSession(session: Session, method: EditorMethod, params: unknown, signal?: AbortSignal): Promise<any> {
  const timeoutMs = timeoutFor(method, params) + 5000;
  return ((await requestJson(session, "POST", "/api/agent", { method, params }, { timeoutMs, signal })) as { result: unknown }).result;
}

/** 動いているサーバーを探して、画面に依頼する。 */
export async function callEditor(method: EditorMethod, params: unknown = {}, signal?: AbortSignal): Promise<any> {
  const running = await findRunning();
  if (!running) throw new UserError(503, "no-server", `エディタが起動していません。${cliName} open（MCPでは open_model）で開いてください`);
  return callSession(running.session, method, params, signal);
}
