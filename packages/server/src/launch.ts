/** サーバーの起動と、ブラウザで画面を開く処理。 */
import { spawn } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { UserError } from "./errors.ts";
import { defaultPort, editorUrl, startServer } from "./server.ts";
import { appExe, cli, windowsTool } from "./self.ts";
import type { RunningServer, ServerOptions } from "./server.ts";
import { callSession, findRunning, readSession, requestJson, home, writeSession } from "./session.ts";
import type { Session } from "./session.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * サーバーをこのプロセスで動かす。前回の番号とトークンを引き継ぐので、
 * 開いたままの画面はサーバーを再起動してもつながり直せる。すでに動いていれば null。
 */
export async function serve(port: number | undefined, onExit: () => void): Promise<RunningServer | null> {
  if (await findRunning()) return null;
  const options = { idleMs: 30 * 60_000, onIdle: onExit, onStop: onExit };
  const server = await startAt(port, options);
  if (server) return server;
  if (port !== undefined) throw new UserError(1, "port", `ポート ${port} は使えません（ほかのアプリが使っているか、Windowsが予約しています）`);
  // 同時に起動した別のサーバーが先に取った場合は、そちらを使う。
  await sleep(500);
  return await findRunning() ? null : startAt(0, options);
}

/** デスクトップアプリ用。画面とサーバーの版を揃えるため、動いているサーバーは使わず、必ず自分で動かす。 */
export async function serveApp(onStop: () => void): Promise<RunningServer> {
  // 前回の番号を使えたら、そこで動いているサーバーはない
  const first = await startAt(undefined, { onStop });
  if (first) return first;
  const running = await findRunning();
  if (running && !running.status.editorConnected) {
    await requestJson(running.session, "POST", "/api/stop", {}, { timeoutMs: 5000 }).catch(() => {});
    for (let i = 0; i < 30 && await findRunning(); i++) await sleep(100);
  }
  return (await startAt(undefined, { onStop }) ?? await startAt(0, { onStop }))!;
}

/** ポートが使用中か、使えない番号（Windowsが予約している範囲など）なら null */
async function startAt(port: number | undefined, options: ServerOptions): Promise<RunningServer | null> {
  const last = await readSession();
  let server: RunningServer;
  try {
    server = await startServer({ ...options, token: port === 0 ? undefined : last?.token, port: port ?? last?.port ?? defaultPort });
  } catch (e) {
    if (!["EADDRINUSE", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    return null;
  }
  await writeSession({ port: server.port, token: server.token, pid: process.pid });
  return server;
}

/** 呼び出し元が終わっても残るサーバーを用意する。 */
export async function ensureServer(port?: number): Promise<{ session: Session; editorConnected: boolean }> {
  const running = await findRunning();
  if (running) return { session: running.session, editorConnected: running.status.editorConnected };
  await mkdir(home(), { recursive: true, mode: 0o700 });
  const logPath = join(home(), "server.log");
  const log = await open(logPath, "w", 0o600);
  let exited = false;
  try {
    const child = spawn(cli.command, [...cli.args, "serve", ...(port === undefined ? [] : ["--port", String(port)])], {
      env: { ...process.env, ...cli.env }, detached: true, windowsHide: true, stdio: ["ignore", log.fd, log.fd],
    });
    child.on("error", () => { exited = true; });
    child.on("exit", () => { exited = true; });
    child.unref();
  } finally { await log.close(); }
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    const found = await findRunning();
    if (found) return { session: found.session, editorConnected: found.status.editorConnected };
    if (exited && i > 10) break;
  }
  throw new UserError(500, "start", `サーバーを起動できませんでした。記録: ${logPath}`);
}

export function openBrowser(url: string): Promise<boolean> {
  const [command, args] = process.platform === "win32"
    // cmd の start は & を区切りと解釈するため、PowerShellに符号化して渡す。
    ? [windowsTool("WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand",
      Buffer.from(`Start-Process '${url.replaceAll("'", "''")}'`, "utf16le").toString("base64")]] as const
    : process.platform === "darwin" ? ["open", [url]] as const : ["xdg-open", [url]] as const;
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "ignore", detached: process.platform !== "win32", windowsHide: true });
    const finish = (ok: boolean) => { clearTimeout(timer); child.unref(); resolve(ok); };
    // xdg-open はブラウザが閉じるまで戻らないことがある。
    const timer = setTimeout(() => finish(true), 5000);
    child.on("error", () => finish(false));
    child.on("exit", (code) => finish(code === 0));
  });
}

export interface OpenResult {
  readonly session: Session;
  readonly url: string;
  /** reused: 開いている画面を使った。launched: 画面を開いた。manual: 利用者がURLを開く必要がある */
  readonly how: "reused" | "launched" | "manual";
  readonly state: any;
}

/** デスクトップアプリの窓を開き、サーバーが動き出すまで待つ。 */
async function launchApp(exe: string, file: string | undefined): Promise<Session> {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const child = spawn(exe, file ? [file] : [], { env, detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  for (let i = 0; i < 150; i++) {
    await sleep(100);
    const found = await findRunning();
    if (found?.status.editorConnected) return found.session;
  }
  throw new UserError(500, "start", "アプリを起動できませんでした");
}

export async function openEditor(file: string | undefined, options: { port?: number; browser?: boolean } = {}): Promise<OpenResult> {
  if (appExe && options.browser !== false && !(await findRunning())?.status.editorConnected) {
    const session = await launchApp(appExe, file);
    return { session, url: editorUrl(session.port, session.token, file), how: "launched", state: null };
  }
  const { session, editorConnected } = await ensureServer(options.port);
  const url = editorUrl(session.port, session.token, file);
  if (editorConnected) {
    const state = await callSession(session, file ? "open" : "getState", file ? { path: file } : {});
    return { session, url, how: "reused", state };
  }
  const launched = options.browser !== false && await openBrowser(url);
  return { session, url, how: launched ? "launched" : "manual", state: null };
}

/** ブラウザを開いた後、画面がつながってモデルを読み終わるまで待つ。 */
export async function waitForEditor(session: Session, file: string | undefined, timeoutMs: number): Promise<any> {
  const end = Date.now() + timeoutMs;
  let state: any = null;
  while (Date.now() < end) {
    const running = await findRunning();
    if (running?.status.editorConnected) {
      state = await callSession(session, "getState", {}).catch(() => null);
      if (state && (!file || samePath(state.path ?? state.convertedFrom, file))) return state;
    }
    await sleep(300);
  }
  throw new UserError(504, "timeout", state
    ? `画面は開きましたが、${file} を読み込めていません。画面の表示を確認してください`
    : "編集画面がつながりません。利用者に画面を開いてもらってください");
}

function samePath(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const f = (s: string) => (process.platform === "win32" ? s.replaceAll("/", "\\").toLowerCase() : s);
  return f(a) === f(b);
}
