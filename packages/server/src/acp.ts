/**
 * Agent Client Protocol（https://agentclientprotocol.com）で、エージェントと話す。
 * 1行1件の JSON-RPC を標準入出力でやり取りする。会話を続けられるよう、最後に使った1つは動かしたままにする。
 */
import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { cliName, version } from "@pmxforge/core";
import { killTree, launchAgent, panelMcp, panelTools } from "./agents.ts";
import type { Agent } from "./agents.ts";
import type { AgentRun, RunResult } from "./assistant.ts";

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) { super(message); this.code = code; }
}
const authRequired = -32000;
type Handler = (params: any) => unknown;

interface Connection {
  readonly agent: Agent;
  readonly child: ChildProcess;
  readonly closed: Promise<string>;
  alive: boolean;
  canLoad: boolean;
  sessionId: string | null;
  onUpdate: Handler;
  onPermission: Handler;
  request(method: string, params: unknown): Promise<any>;
  notify(method: string, params: unknown): void;
}

function open(agent: Agent, cwd: string): Connection {
  const child = launchAgent(agent.command!, agent.args, cwd, agent.env);
  const waiting = new Map<number, { ok: (v: unknown) => void; ng: (e: Error) => void }>();
  let serial = 0, stderr = "";
  const write = (message: object) => { child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); };
  const stop = () => killTree(child);
  process.once("exit", stop);
  child.stderr!.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });

  const closed = new Promise<string>((done) => {
    const end = (reason: string) => {
      c.alive = false;
      process.off("exit", stop);
      for (const { ng } of waiting.values()) ng(new Error(reason));
      waiting.clear();
      done(reason);
    };
    child.once("error", (e) => end(e.message));
    child.once("close", (code) => end(stderr.trim() || `${agent.label} が終了しました（${code}）`));
  });
  const c: Connection = {
    agent, child, closed, alive: true, canLoad: false, sessionId: null, onUpdate: () => {}, onPermission: () => null,
    request: (method, params) => new Promise((ok, ng) => {
      if (!c.alive) { ng(new Error(`${agent.label} は動いていません`)); return; }
      waiting.set(++serial, { ok, ng });
      write({ id: serial, method, params });
    }),
    notify: (method, params) => write({ method, params }),
  };
  createInterface({ input: child.stdout! }).on("line", async (line) => {
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    if (typeof m?.method !== "string") {
      const call = waiting.get(m?.id);
      waiting.delete(m?.id);
      if (m?.error) call?.ng(new RpcError(m.error.code, [m.error.message, typeof m.error.data === "string" ? m.error.data : m.error.data?.details ?? m.error.data?.message].filter(Boolean).join(": ")));
      else call?.ok(m?.result);
      return;
    }
    if (m.method === "session/update") c.onUpdate(m.params);
    if (m.id === undefined) return;
    // ファイルとターミナルは渡していないので、答えるのは許可の確認だけ
    if (m.method === "session/request_permission") write({ id: m.id, result: { outcome: await c.onPermission(m.params) ?? { outcome: "cancelled" } } });
    else write({ id: m.id, error: { code: -32601, message: "Method not found" } });
  });
  return c;
}

let live: Connection | null = null;
/** 動かしたままのエージェントを止める。 */
export function closeAcp(): void {
  if (live) killTree(live.child);
  live = null;
}

const escaped = cliName.replace(/\W/g, "\\$&");
const toolForms = [new RegExp(`^mcp__${escaped}__(\\w+)$`), new RegExp(`^(?:mcp[_: ]+)?${escaped}(?:__|[-_./: ]+)(\\w+)$`, "i"), new RegExp(`^(\\w+) \\(${escaped}(?: MCP Server)?\\)$`, "i")];
/** 編集画面の道具の呼び出しなら、その名前。書き方はエージェントごとに違う。確かに言えないものは null */
export function editorTool(call: { name?: unknown; title?: unknown; kind?: unknown }): string | null {
  if (call.kind === "execute") return null;
  for (const text of [call.name, call.title]) {
    if (typeof text !== "string") continue;
    for (const form of toolForms) { const name = form.exec(text.trim())?.[1]; if (name && panelTools.has(name)) return name; }
  }
  return null;
}

export async function runAcp(agent: Agent, { prompt, sessionId, cwd, send, ask, signal }: AgentRun): Promise<RunResult> {
  if (live && (!live.alive || live.agent.id !== agent.id || live.agent.command !== agent.command)) closeAcp();
  const mcp = panelMcp(), mcpServers = [{ name: cliName, command: mcp.command, args: mcp.args, env: Object.entries(mcp.env).map(([name, value]) => ({ name, value })) }];
  const c = live ??= open(agent, cwd);
  const forget = () => { if (live === c) live = null; killTree(c.child); };
  /** 頼んでもすぐ止まらなければ、エージェントごと止める */
  let timer: NodeJS.Timeout | undefined;
  const abort = () => {
    if (!c.sessionId) { forget(); return; }
    c.notify("session/cancel", { sessionId: c.sessionId });
    timer = setTimeout(forget, 5000);
  };
  signal.addEventListener("abort", abort);

  let text = "", message: unknown;
  const flush = () => { if (text.trim()) send({ type: "text", text: text.trim() }); text = ""; };
  const calls = new Map<string, any>();
  /** 呼び出しごとに、初めに名乗った編集画面の道具。許可を求めるときは、サーバー名を省いて来ることがある */
  const named = new Map<string, string>();
  const know = (call: any) => { const all = { ...calls.get(call.toolCallId), ...Object.fromEntries(Object.entries(call).filter(([, v]) => v !== null && v !== undefined)) }; calls.set(call.toolCallId, all); return all; };
  const ours = (call: any) => editorTool(call) ?? (call.kind !== "execute" && named.has(call.toolCallId) && call.title === named.get(call.toolCallId) ? call.title as string : null);
  try {
    if (c.sessionId === null) {
      const { protocolVersion, agentCapabilities } = await c.request("initialize", {
        protocolVersion: 1, clientInfo: { name: cliName, version }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      if (protocolVersion !== 1) throw new Error(`${agent.label} の版に対応していません（ACP ${protocolVersion}）`);
      c.canLoad = agentCapabilities?.loadSession === true;
    }
    let fresh = false;
    if (sessionId === undefined || c.sessionId !== sessionId) {
      c.sessionId = null;
      // 前の会話の続き。読み直すあいだに流れてくる、過去のやり取りは見せない
      if (sessionId !== undefined && c.canLoad) await c.request("session/load", { sessionId, cwd, mcpServers }).then(() => { c.sessionId = sessionId; }, () => {});
      if (c.sessionId === null) {
        c.sessionId = String((await c.request("session/new", { cwd, mcpServers })).sessionId);
        fresh = true;
      }
    }
    if (signal.aborted) return { ok: true };
    send({ type: "session", id: c.sessionId });

    c.onUpdate = ({ sessionId: from, update: u }) => {
      if (from !== c.sessionId) return;
      if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
        if (u.messageId !== message) flush();
        message = u.messageId;
        text += u.content.text;
      }
      if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
        const call = know(u);
        if (u.sessionUpdate === "tool_call") {
          const name = editorTool(call);
          if (name) named.set(u.toolCallId, name);
          flush();
          send({ type: "tool", name: name ?? "" });
        }
      }
    };
    c.onPermission = async ({ toolCall, options }) => {
      const call = know(toolCall), pick = (kind: string) => options.find((o: any) => o.kind === kind)?.optionId;
      const once = pick("allow_once"), always = pick("allow_always");
      const choose = (optionId: unknown) => (optionId === undefined || signal.aborted ? null : { outcome: "selected", optionId });
      // 「ずっと許可」は相手の設定に残ることがあるので、1回ずつ許す
      if (ours(call)) return choose(once ?? always);
      flush();
      // 編集画面の外に触れることは、1回ずつ人間が決める
      const allowed = once !== undefined && await ask({ title: String(call.title ?? call.name ?? "不明な操作"), detail: call.rawInput === undefined ? "" : JSON.stringify(call.rawInput, null, 1).slice(0, 4000) });
      return choose(allowed ? once : pick("reject_once"));
    };
    const { stopReason } = await c.request("session/prompt", { sessionId: c.sessionId, prompt: [{ type: "text", text: prompt(fresh) }] });
    flush();
    if (stopReason === "refusal") return { ok: false, error: `${agent.label} がこの依頼を断りました` };
    if (stopReason === "max_tokens" || stopReason === "max_turn_requests") return { ok: false, error: "長くなりすぎたため、途中で止まりました。続きを頼むか、依頼を分けてください" };
    return { ok: true };
  } catch (e) {
    flush();
    if (c.sessionId === null) forget();
    return { ok: false, error: (e as Error).message, signIn: e instanceof RpcError && e.code === authRequired };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    c.onUpdate = () => {};
    c.onPermission = () => null;
  }
}
