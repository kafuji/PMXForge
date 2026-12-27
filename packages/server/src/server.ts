import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { cliName, version } from "@pmxforge/core";
import { agentInfo, listAgents } from "./agents.ts";
import { answerAssistant, closeAssistant, runAssistant } from "./assistant.ts";
import { UserError, toUserError } from "./errors.ts";
import { checkReadable, copyTextures, imageTypes, listDirectory, resolveTexture, saveFile, writeTexture } from "./files.ts";
import { clearRecovery, readRecovery, recoveryFile, recoveryNoteFile, writeRecovery, writeRecoveryNote } from "./recovery.ts";
import { createRelay } from "./relay.ts";
import type { Relay } from "./relay.ts";
import { mcpCommand } from "./self.ts";
import { env } from "./session.ts";
import { addPlugin, listPlugins, maxPlugin, removePlugin } from "./plugins.ts";
import { changeSettings, readSettings } from "./settings.ts";
import { addSkill, draftText, listSkills, maxSkill, removeSkill } from "./skills.ts";
import type { SkillDraft } from "./skills.ts";
import { watchTextures } from "./watch.ts";

/** 続けて2つ起動しても片方だけが動くように、決まった番号から試す。使えなければ空いている番号にする。 */
export const defaultPort = 47931;

export interface ServerOptions {
  readonly port?: number;
  readonly token?: string;
  readonly appDir?: string;
  /** 画面も依頼もない状態がこの時間続いたら onIdle を呼ぶ */
  readonly idleMs?: number;
  readonly onIdle?: () => void;
  readonly onStop?: () => void;
}
export interface RunningServer {
  readonly port: number;
  readonly token: string;
  readonly relay: Relay;
  close(): Promise<void>;
}

/** 画面のURL。トークンはサーバーへ送信されない # の後ろに置く。 */
export function editorUrl(port: number, token: string, file?: string): string {
  return `http://127.0.0.1:${port}/#token=${token}${file ? `&open=${encodeURIComponent(file)}` : ""}`;
}

function findAppDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // ビルドしたものからは隣の app、ソースからは リポジトリの dist/app
  const candidates = [join(here, "app"), join(here, "../../../dist/app")];
  return candidates.find((d) => existsSync(join(d, "index.html"))) ?? candidates[candidates.length - 1];
}

/** AIのスクリプトとプラグインを動かすワーカー（app/src/sandbox.ts）だけに付ける。コードは動かせるが、通信も、ほかのファイルの読み込みもできない。 */
const sandboxPolicy = "default-src 'none'; script-src 'unsafe-eval'";
const isSandbox = (name: string): boolean => /^\/assets\/sandbox-[\w-]+\.js$/.test(name);

const staticTypes: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".woff2": "font/woff2", ".map": "application/json", ".txt": "text/plain; charset=utf-8", ...imageTypes,
};

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": body.length, "cache-control": "no-store" });
  res.end(body);
}

async function sendFile(res: ServerResponse, path: string, type: string, cache: string): Promise<void> {
  const s = await stat(path).catch((e) => { throw toUserError(e, path); });
  if (!s.isFile()) throw new UserError(400, "bad-path", `ファイルではありません: ${path}`);
  const stream = createReadStream(path);
  // 読めないファイルは、応答を始める前にエラーにする。
  await new Promise<void>((ok, ng) => { stream.once("open", () => ok()); stream.once("error", (e) => ng(toUserError(e, path))); });
  res.writeHead(200, { "content-type": type, "content-length": s.size, "cache-control": cache, "x-mtime": String(s.mtimeMs) });
  await pipeline(stream, res);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new UserError(413, "too-large", "依頼が大きすぎます");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  try {
    const value = JSON.parse(body.toString("utf8")) as unknown;
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch { /* 下でまとめて知らせる */ }
  throw new UserError(400, "bad-request", "JSONを読めません");
}

function texts(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || !value.every((t) => typeof t === "string")) throw new UserError(400, "bad-request", `${name} を文字列の配列で指定してください`);
  return value;
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const token = options.token ?? randomBytes(32).toString("base64url");
  const appDir = resolve(options.appDir ?? findAppDir());
  const devOrigin = env("DEV_ORIGIN");
  let port = 0, busy = 0, closing = false;
  let idleTimer: NodeJS.Timeout | undefined;

  const touch = () => {
    clearTimeout(idleTimer);
    if (options.idleMs !== undefined && !closing && busy === 0 && !relay.connected) {
      idleTimer = setTimeout(() => options.onIdle?.(), options.idleMs);
    }
  };
  const relay = createRelay(() => touch());
  /** Blenderから届いた形。画面が受け取りに来るまで、番号を付けて置いておく */
  const bridged = new Map<string, Buffer>();

  const sameToken = (given: string | null | undefined) => {
    if (typeof given !== "string") return false;
    const a = Buffer.from(given), b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  /** 他のサイトからの依頼と、DNSの書き換えを使った侵入を防ぐ。 */
  const checkOrigin = (req: IncomingMessage) => {
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const { host, origin } = req.headers;
    if (!host || !hosts.includes(host.toLowerCase())) throw new UserError(403, "host", "この宛先からは使えません");
    if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`) && (!devOrigin || origin !== devOrigin)) {
      throw new UserError(403, "origin", "このサイトからは使えません");
    }
  };

  const api = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (!sameToken(req.headers["x-editor-token"] as string | undefined)) throw new UserError(401, "token", `トークンが正しくありません。${cliName} open で開き直してください`);
    const q = url.searchParams;
    switch (`${req.method} ${url.pathname}`) {
      case "GET /api/status":
        return sendJson(res, 200, { ok: true, version, pid: process.pid, editorConnected: relay.connected, mcpCommand, agents: (await listAgents()).map(agentInfo) });
      case "GET /api/file": {
        const path = await checkReadable(q.get("path"));
        return sendFile(res, path, imageTypes[extname(path).toLowerCase()] ?? "application/octet-stream", "no-store");
      }
      case "PUT /api/file": {
        const header = req.headers["x-expected-mtime"];
        const expectedMtime = header === undefined || header === "" ? undefined : Number(header);
        if (Number.isNaN(expectedMtime)) throw new UserError(400, "bad-request", "x-expected-mtime が数値ではありません");
        return sendJson(res, 200, await saveFile(q.get("path") ?? "", req, { expectedMtime, backup: q.get("backup") !== "0" }));
      }
      case "GET /api/texture": {
        const path = await resolveTexture(q.get("model"), q.get("path"));
        return sendFile(res, path, imageTypes[extname(path).toLowerCase()], "no-store");
      }
      case "PUT /api/texture": await writeTexture(q.get("model"), q.get("path") ?? "", await readBody(req, 256 << 20)); return sendJson(res, 200, { ok: true });
      case "POST /api/watch": {
        const { model, textures, self } = await readJson(req, 4 << 20), abort = new AbortController();
        res.on("close", () => abort.abort());
        await watchTextures(await checkReadable(String(model ?? "")), texts(textures, "textures"), self === true, (changed, own) => res.write(`${JSON.stringify({ changed, model: own })}\n`), abort.signal);
        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
        res.flushHeaders();
        return;
      }
      case "POST /api/copy-textures": {
        const { from, to, textures } = await readJson(req, 4 << 20);
        return sendJson(res, 200, await copyTextures(String(from ?? ""), String(to ?? ""), texts(textures, "textures")));
      }
      case "GET /api/recovery": return sendJson(res, 200, await readRecovery());
      case "GET /api/recovery/file":
        if (!await readRecovery()) throw new UserError(404, "not-found", "復元できる編集はありません");
        return sendFile(res, recoveryFile(), "application/octet-stream", "no-store");
      case "GET /api/recovery/note":
        if (!existsSync(recoveryNoteFile())) throw new UserError(404, "not-found", "PMXに入らない編集の控えはありません");
        return sendFile(res, recoveryNoteFile(), "application/json", "no-store");
      case "POST /api/recovery/note": await writeRecoveryNote(String((await readJson(req, 16 << 20)).text ?? "")); return sendJson(res, 200, { ok: true });
      case "PUT /api/recovery": return sendJson(res, 200, await writeRecovery(q.get("path"), req));
      case "DELETE /api/recovery": await clearRecovery(); return sendJson(res, 200, { ok: true });
      case "GET /api/settings": return sendJson(res, 200, await readSettings());
      case "POST /api/settings": await changeSettings(await readJson(req, 1 << 20)); return sendJson(res, 200, { ok: true });
      case "DELETE /api/settings": await changeSettings(null); return sendJson(res, 200, { ok: true });
      case "GET /api/plugins": return sendJson(res, 200, await listPlugins());
      case "POST /api/plugins": {
        // JSONにすると、改行や日本語のぶん長くなる
        const { name, code, overwrite } = await readJson(req, maxPlugin * 6 + 4096);
        await addPlugin(name, code, overwrite === true);
        return sendJson(res, 200, { ok: true });
      }
      case "DELETE /api/plugins": await removePlugin(q.get("name")); return sendJson(res, 200, { ok: true });
      case "GET /api/skills": return sendJson(res, 200, await listSkills());
      case "POST /api/skills": {
        const { text, draft, overwrite }: { text?: unknown; draft?: SkillDraft; overwrite?: unknown } = await readJson(req, maxSkill * 6 + 4096);
        return sendJson(res, 200, await addSkill(draft ? draftText(draft) : text, overwrite === true));
      }
      case "DELETE /api/skills": await removeSkill(q.get("name")); return sendJson(res, 200, { ok: true });
      case "GET /api/list": return sendJson(res, 200, await listDirectory(q.get("dir")));
      case "POST /api/assistant": return runAssistant(res, await readJson(req, 1 << 20));
      case "POST /api/assistant/answer": answerAssistant(await readJson(req, 1 << 16)); return sendJson(res, 200, { ok: true });
      case "POST /api/bridge": {
        const id = randomBytes(8).toString("hex");
        bridged.set(id, await readBody(req, 512 << 20));
        try { return sendJson(res, 200, await relay.call("bridge", { id }) as object); } finally { bridged.delete(id); }
      }
      case "GET /api/bridge": {
        const bytes = bridged.get(q.get("id") ?? "");
        if (!bytes) throw new UserError(404, "not-found", "Blenderから届いた形がありません");
        res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
        res.end(bytes);
        return;
      }
      case "POST /api/agent": {
        const body: { method?: unknown; params?: unknown } = await readJson(req, 64 << 20);
        const abort = new AbortController();
        res.on("close", () => abort.abort());
        return sendJson(res, 200, { result: await relay.call(String(body?.method), body?.params, { signal: abort.signal }) });
      }
      case "POST /api/stop":
        sendJson(res, 200, { ok: true });
        res.once("close", () => options.onStop?.());
        return;
      default: throw new UserError(404, "not-found", `APIがありません: ${req.method} ${url.pathname}`);
    }
  };

  const page = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (req.method !== "GET" && req.method !== "HEAD") throw new UserError(405, "method", "使えない操作です");
    let name: string;
    try { name = decodeURIComponent(url.pathname); } catch { throw new UserError(400, "bad-path", "URLが不正です"); }
    const path = resolve(appDir, `.${name === "/" ? "/index.html" : name}`);
    if (name.includes("\0") || !path.startsWith(appDir + sep)) throw new UserError(404, "not-found", "ページがありません");
    if (name === "/" && !existsSync(path)) {
      res.writeHead(503, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><meta charset=utf-8><title>画面がありません</title><p>編集画面がまだビルドされていません。リポジトリで <code>npm run build</code> を実行してから、開き直してください。");
      return;
    }
    res.setHeader("content-security-policy", isSandbox(name) ? sandboxPolicy : [
      "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:",
      "font-src 'self' data:", "media-src 'self' blob:", "worker-src 'self' blob:",
      `connect-src 'self' blob: data: ws://127.0.0.1:${port} ws://localhost:${port}`,
      "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join("; "));
    await sendFile(res, path, staticTypes[extname(path).toLowerCase()] ?? "application/octet-stream",
      name.startsWith("/assets/") ? "max-age=31536000, immutable" : "no-cache");
  };

  const server = createServer((req, res) => {
    busy++;
    touch();
    res.once("close", () => { busy--; touch(); });
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    (async () => {
      checkOrigin(req);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      await (url.pathname.startsWith("/api/") ? api(req, res, url) : page(req, res, url));
    })().catch(async (e: unknown) => {
      const error = toUserError(e);
      if (res.headersSent) { res.destroy(); return; }
      // 送信の途中で応答するとブラウザが理由を読めないため、残りを読み捨ててから返す。
      if (!req.complete && !req.destroyed) await new Promise<void>((ok) => { req.once("close", ok); req.once("end", ok); req.resume(); });
      sendJson(res, error.status, { error: error.message, code: error.code, ...error.extra });
    });
  });
  // 大きなモデルの保存と長い待ちを途中で切らない。接続元は自分のPCだけ。
  server.requestTimeout = 0;

  const sockets = new WebSocketServer({
    noServer: true, maxPayload: 256 << 20,
    handleProtocols: (protocols) => (protocols.has("editor") ? "editor" : false),
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    try {
      checkOrigin(req);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/ws") throw new UserError(404, "not-found", "接続先がありません");
      const offered = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim());
      if (!offered.some(sameToken)) throw new UserError(401, "token", "トークンが正しくありません");
    } catch (e) {
      const { status, code } = toUserError(e);
      socket.end(`HTTP/1.1 ${status} ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => relay.attach(ws));
  });

  await new Promise<void>((ok, ng) => {
    server.once("error", ng);
    server.listen(options.port ?? 0, "127.0.0.1", () => { server.off("error", ng); ok(); });
  });
  port = (server.address() as { port: number }).port;
  touch();

  return {
    port, token, relay,
    async close() {
      closing = true;
      clearTimeout(idleTimer);
      relay.close();
      closeAssistant();
      await new Promise<void>((ok) => {
        server.close(() => ok());
        for (const ws of sockets.clients) ws.terminate();
        server.closeAllConnections();
      });
    },
  };
}
