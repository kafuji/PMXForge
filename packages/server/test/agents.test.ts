import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { editorTool } from "../src/acp.ts";
import { listAgents, panelTools } from "../src/agents.ts";
import { startServer } from "../src/index.ts";
import type { RunningServer } from "../src/index.ts";
import { createMcpServer } from "../src/mcp.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

let server: RunningServer, dir: string;
/** ACPのエージェントのふり。届いた文を log に書き、文に書かれたとおりに振る舞う */
const fake = (log: string) => `
  import { createInterface } from "node:readline"; import { appendFileSync } from "node:fs";
  const w = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n"), log = (x) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(x) + "\\n");
  let pending, serial = 100; const asks = new Map();
  const update = (update) => w({ method: "session/update", params: { sessionId: "s1", update } });
  const say = (text, messageId) => update({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
  const ask = (toolCall) => new Promise((ok) => { asks.set(++serial, ok); w({ id: serial, method: "session/request_permission", params: { sessionId: "s1", toolCall, options: [{ optionId: "a", kind: "allow_once" }, { optionId: "z", kind: "allow_always" }, { optionId: "r", kind: "reject_once" }] } }); });
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const m = JSON.parse(line); log(m);
    if (m.method === "initialize") w({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    if (m.method === "session/new") process.env.NEED_LOGIN ? w({ id: m.id, error: { code: -32000, message: "auth" } }) : w({ id: m.id, result: { sessionId: "s1" } });
    if (m.method === "session/cancel") w({ id: pending, result: { stopReason: "cancelled" } });
    if (!m.method) asks.get(m.id)?.(m.result.outcome.optionId);
    if (m.method !== "session/prompt") return;
    const text = m.params.prompt[0].text; pending = m.id;
    if (text.includes("待て")) return;
    say("こん", "1"); say("にちは", "1");
    update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "pmxforge-get_state", kind: "read" });
    const own = await ask({ toolCallId: "t1", title: "get_state" });
    update({ sessionUpdate: "tool_call", toolCallId: "t2", title: "get_state", kind: "execute", rawInput: { command: "del x" } });
    const shell = await ask({ toolCallId: "t2", title: "get_state" });
    say("道具 " + own + " シェル " + shell, "2");
    w({ id: m.id, result: { stopReason: "end_turn" } });
  });`;
const homeBefore = process.env.PMXFORGE_HOME;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "pmxforge-agents-"));
  process.env.PMXFORGE_HOME = dir;
  await writeFile(join(dir, "fake.mjs"), fake(join(dir, "log")));
  await writeFile(join(dir, "agents.json"), JSON.stringify([
    { name: "試験", command: process.execPath, args: [join(dir, "fake.mjs")] },
    { name: "未サインイン", command: process.execPath, args: [join(dir, "fake.mjs")], env: { NEED_LOGIN: 1 } },
    { name: "相対", command: "x.exe" }, { command: process.execPath }, null,
  ]));
  server = await startServer();
});
after(async () => { await server.close(); if (homeBefore === undefined) delete process.env.PMXFORGE_HOME; else process.env.PMXFORGE_HOME = homeBefore; });

const post = (path: string, body: unknown, signal?: AbortSignal) =>
  fetch(`http://127.0.0.1:${server.port}/api/${path}`, { method: "POST", headers: { "x-editor-token": server.token }, body: JSON.stringify(body), signal });
async function run(body: object, answer = false): Promise<any[]> {
  const res = await post("assistant", body), events: any[] = [];
  let rest = "";
  for await (const chunk of res.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      const e = JSON.parse(line);
      events.push(e);
      if (e.type === "ask") assert.equal((await post("assistant/answer", { id: e.id, allow: answer })).status, 200);
    }
  }
  return events;
}
const sent = async () => (await readFile(join(dir, "log"), "utf8")).trim().split("\n").map((x) => JSON.parse(x));

test("エージェントの一覧: 主な3つはいつも出し、書き方の誤ったものは出さない", async () => {
  const list = await listAgents({ PATH: "" });
  assert.deepEqual(list.map((x) => x.id), ["claude", "codex", "antigravity", "custom:試験", "custom:未サインイン"]);
  assert.ok(list.slice(0, 3).every((x) => x.setup && x.setup.commands.length > 0));
});

test("ACP: 会話、編集画面の道具の自動許可、それ以外は人間に聞く", async () => {
  const agent = "custom:試験", first = await run({ agent, text: "やあ" });
  assert.deepEqual(first.map((e) => e.type), ["session", "text", "tool", "tool", "ask", "text", "done"]);
  assert.equal(first[1].text, "こんにちは");
  assert.equal(first[2].name, "get_state");
  assert.match(first[4].detail, /del x/);
  assert.equal(first[5].text, "道具 a シェル r");
  assert.equal((await run({ agent, text: "続き", sessionId: "s1" }, true)).at(-2).text, "道具 a シェル a");

  const log = await sent(), prompts = log.filter((m) => m.method === "session/prompt").map((m) => m.params.prompt[0].text);
  assert.equal(log.filter((m) => m.method === "session/new").length, 1, "会話が続く間は、同じエージェントを使う");
  assert.match(prompts[0], /編集画面のツール/);
  assert.equal(prompts[1], "続き");
  assert.ok(log.find((m) => m.method === "session/new").params.mcpServers[0].args.includes("--panel"));
  assert.equal((await post("assistant/answer", { id: "x", allow: true })).status, 404);
});

test("ACP: 中止すると、エージェントに伝える", async () => {
  const abort = new AbortController(), res = await post("assistant", { agent: "custom:試験", text: "待て", sessionId: "s1" }, abort.signal);
  await res.body!.getReader().read();
  for (let i = 0; i < 100 && !(await sent()).some((m) => m.params?.prompt?.[0].text === "待て"); i++) await new Promise((r) => setTimeout(r, 20));
  abort.abort();
  for (let i = 0; i < 100 && !(await sent()).some((m) => m.method === "session/cancel"); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok((await sent()).some((m) => m.method === "session/cancel"));
});

test("ACP: サインインしていなければ、しかたを案内する。知らないエージェントは断る", async () => {
  const done = (await run({ agent: "custom:未サインイン", text: "やあ" })).at(-1);
  assert.equal(done.ok, false);
  assert.match(done.error, /サインイン/);
  assert.equal((await post("assistant", { agent: "none", text: "a" })).status, 400);
});

test("編集画面の道具の見分け方", () => {
  for (const title of ["mcp__pmxforge__run_script", "pmxforge-run_script", "pmxforge/run_script", "run_script (pmxforge MCP Server)"]) assert.equal(editorTool({ title }), "run_script");
  for (const title of ["run_script", "pmxforge run_script; del x", "mcp__other__run_script", "pmxforge-save_model", "echo pmxforge-run_script"]) assert.equal(editorTool({ title }), null);
  assert.equal(editorTool({ title: "pmxforge-run_script", kind: "execute" }), null);
});

test("「AI」の欄から使わせる道具の一覧が、MCPサーバーと合っている", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair(), mcp = createMcpServer({ panel: true }), client = new Client({ name: "t", version: "1" });
  await Promise.all([mcp.connect(a), client.connect(b)]);
  assert.deepEqual((await client.listTools()).tools.map((x) => x.name).sort(), [...panelTools].sort());
  assert.doesNotMatch(client.getInstructions() ?? "", /open_model|save_model|reply_to_user/);
  await client.close();
});
