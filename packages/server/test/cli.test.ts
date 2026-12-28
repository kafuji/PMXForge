import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WebSocket } from "ws";
import { diffModels, applyCommands, readPmx, writePmx } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "pmxforge-cli-"));
const env = { ...process.env, PMXFORGE_HOME: join(dir, "home") } as Record<string, string>;
const file = join(dir, "m.pmx");
await writeFile(file, writePmx(makeModel()));

function run(args: string[], input = ""): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [main, ...args], { env });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => ok({ code, out, err }));
    child.stdin.end(input);
  });
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const commands = JSON.stringify([{ op: "update", target: "materials", where: { names: ["髪"] }, changes: [{ path: "edgeSize", value: 1.5 }] }]);

test("CLI: 読み取りと適用", async () => {
  assert.match((await run(["inspect", file])).out, /材質 3/);
  assert.equal(JSON.parse((await run(["list", file, "bones", "--match", "頭", "--json"])).out).items[0].parentName, "上半身");
  assert.ok(JSON.parse((await run(["mesh", file, "--json"])).out).problems);
  const out = join(dir, "out.pmx");
  const dry = await run(["apply", file, "--commands", "-", "--dry-run", "-o", out], commands);
  assert.match(dry.out, /材質「髪」: 輪郭の太さ 1 → 1.5/);
  assert.equal((await run(["apply", file, "--commands", "-", "-o", out], commands)).code, 0);
  assert.equal(readPmx(await readFile(out)).materials[1].edgeSize, 1.5);
  const again = await run(["apply", file, "--commands", "-", "-o", out], commands);
  assert.equal(again.code, 1);
  assert.match(again.err, /--force/);
  const original = await readFile(file);
  assert.equal((await run(["apply", file, "--commands", "-", "-o", file], commands)).code, 0);
  assert.deepEqual(await readFile(`${file}.bak`), original);
  assert.match((await run(["diff", `${file}.bak`, file])).out, /輪郭の太さ/);
  assert.equal(JSON.parse((await run(["physics", file, "--seconds", "0.5", "--json"])).out).bodies.length, 2);
  const tooled = await run(["tool", "tidy-frames", file, "-o", join(dir, "tool.pmx")]);
  assert.equal(tooled.code, 0, tooled.err);
  assert.match((await run(["tool", "other/tool", file, "--dry-run"])).err, /標準の道具だけ/);
  assert.equal((await run(["apply", file])).code, 2);
  assert.equal((await run(["inspect", join(dir, "none.pmx")])).code, 1);
});

test("CLI: 隣のメタ情報も読み、一緒に保存する", async () => {
  const from = join(dir, "meta.pmx"), to = join(dir, "meta2.pmx"), light = { id: "a", type: "point" };
  await writeFile(from, writePmx(makeModel()));
  await writeFile(from.replace(/pmx$/, "emd"), "[Effect]\r\nObj[1] = fx\\hair.fx\r\n");
  await writeFile(`${from}.rvr.json`, JSON.stringify({ materials: [{ index: 1, surface: "hair" }], lights: [light] }));
  assert.equal(JSON.parse((await run(["list", from, "materials", "--fields", "surface", "--json"])).out).items[1].surface, "hair");
  const edit = JSON.stringify([{ op: "move", target: "materials", where: { names: ["髪"] }, to: 0 }, { op: "update", target: "materials", where: { names: ["肌"] }, changes: [{ path: "surface", value: "skin" }] }]);
  const r = await run(["apply", from, "--commands", "-", "-o", to], edit);
  assert.match(r.out, /材質タイプ 指定なし → 肌/);
  assert.deepEqual(JSON.parse(await readFile(`${to}.rvr.json`, "utf8")), { materials: [{ index: 0, surface: "hair" }, { name: "肌", surface: "skin" }], lights: [light] });
  assert.equal(await readFile(to.replace(/pmx$/, "emd"), "utf8"), "[Effect]\r\nObj[0] = fx\\hair.fx\r\n");
});

test("MCP: ツール一覧と、画面を通した編集の提案", async () => {
  const opened = await run(["open", file, "--no-browser", "--port", "0", "--json"]);
  assert.equal(opened.code, 0, opened.err);
  const url = new URL(JSON.parse(opened.out).url);
  const hash = new URLSearchParams(url.hash.slice(1));
  assert.equal(hash.get("open"), file);

  const page = new WebSocket(`ws://${url.host}/ws`, ["editor", hash.get("token")!], { origin: url.origin });
  await new Promise((ok) => page.once("open", ok));
  const model = makeModel();
  page.on("message", (data) => {
    const { id, method, params } = JSON.parse(String(data));
    const result = method === "propose" ? { status: "pending", proposalId: 7, diff: diffModels(model, applyCommands(model, params.commands)) }
      : method === "waitProposal" ? { status: "applied", comment: "いいね" }
        : method === "screenshot" ? { mimeType: "image/png", base64: "AAAA" }
          : method === "attachments" ? { images: [{ mimeType: "image/png", base64: "BBBB" }] } : { dirty: true };
    page.send(JSON.stringify({ id, result }));
  });

  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [main, "mcp"], env }));
  try {
    assert.match(client.getInstructions() ?? "", /propose_edit/);
    assert.equal((await client.listTools()).tools.length, 29);
    const r = await client.callTool({ name: "propose_edit", arguments: { commands: JSON.parse(commands), label: "輪郭", waitSeconds: 1 } });
    assert.deepEqual(JSON.parse((r.content as any)[0].text), { status: "applied", proposalId: 7, diff: ["材質「髪」: 輪郭の太さ 1 → 1.5"], comment: "いいね" });
    const read = async (name: string, args = {}) => ((await client.callTool({ name, arguments: args })).content as any)[0].text as string;
    assert.deepEqual(JSON.parse(await read("list_skills")).map((x: any) => x.name), ["after-conversion", "check-poses", "check-surface", "fix-physics", "release-check", "reshape", "transplant"]);
    assert.match(await read("read_skill", { name: "release-check" }), /^# 配布前の点検/);
    assert.match(await read("read_skill", { name: "none" }), /ありません/);
    const draft = { name: "my-work", title: "私の仕事", description: "説明", body: "手順" };
    assert.match(await read("draft_skill", draft), /下書きを画面に出しました/);
    assert.match(await read("draft_skill", { ...draft, name: "release-check" }), /標準のスキル/);
    const shot = await client.callTool({ name: "screenshot", arguments: {} });
    assert.equal((shot.content as any)[0].type, "image");
    assert.deepEqual((await client.callTool({ name: "view_attachments", arguments: {} })).content, [{ type: "image", mimeType: "image/png", data: "BBBB" }]);
  } finally {
    await client.close();
    const refused = await run(["stop"]);
    assert.equal(refused.code, 1);
    assert.equal((await run(["stop", "--force"])).code, 0);
    page.terminate();
    const { pid } = JSON.parse(await readFile(join(dir, "home", "session.json"), "utf8"));
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(alive(pid), false, "停止後にプロセスが残っています");
  }
});
