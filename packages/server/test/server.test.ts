import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { WebSocket } from "ws";
import { writePmx } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { serve } from "../src/launch.ts";
import { startServer } from "../src/index.ts";
import type { RunningServer } from "../src/index.ts";

let server: RunningServer, dir: string;
before(async () => {
  server = await startServer();
  dir = await mkdtemp(join(tmpdir(), "pmxforge-"));
  process.env.PMXFORGE_HOME = join(dir, ".home");
});
const pmx = (name: string) => Buffer.from(writePmx({ ...makeModel(), info: { ...makeModel().info, name } }));
const one = pmx("1つ目"), two = pmx("2つ目");
after(() => server.close());

function call(method: string, path: string, headers: Record<string, string> = {}, body?: string | Buffer) {
  return new Promise<{ status: number; headers: Record<string, any>; body: Buffer; json: any }>((ok, ng) => {
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers: { "x-editor-token": server.token, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c)).on("end", () => {
        const all = Buffer.concat(chunks);
        let json; try { json = JSON.parse(all.toString()); } catch { /* 画像など */ }
        ok({ status: res.statusCode!, headers: res.headers, body: all, json });
      });
    });
    req.on("error", ng).end(body);
  });
}
const q = (path: string) => `/api/file?path=${encodeURIComponent(path)}`;
const openSocket = (options: { token?: string; origin?: string } = {}) => new Promise<WebSocket>((ok, ng) => {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["editor", options.token ?? server.token], { origin: options.origin });
  ws.once("open", () => ok(ws)).once("error", ng);
});

test("トークン・Host・Originの確認", async () => {
  assert.equal((await call("GET", "/api/status")).status, 200);
  assert.equal((await call("GET", "/api/status", { "x-editor-token": "x" })).status, 401);
  assert.equal((await call("GET", "/api/status", { host: `evil.example:${server.port}` })).status, 403);
  assert.equal((await call("GET", "/api/status", { origin: "http://evil.example" })).status, 403);
  assert.equal((await call("GET", "/api/status", { origin: `http://localhost:${server.port}` })).status, 200);
  await assert.rejects(openSocket({ token: "x".repeat(43) }), /401/);
  await assert.rejects(openSocket({ origin: "http://evil.example" }), /403/);
  assert.equal((await call("GET", "/..%2f..%2fpackage.json")).status, 404);
});

test("保存: .bak、衝突、内容と拡張子の制限", async () => {
  const path = join(dir, "a.pmx");
  const first = await call("PUT", q(path), { "x-expected-mtime": "0" }, one);
  assert.equal(first.status, 200);
  assert.equal(first.json.backup, null);
  const got = await call("GET", q(path));
  assert.deepEqual(got.body, one);
  assert.equal(got.headers["x-mtime"], String(first.json.mtime));

  await new Promise((r) => setTimeout(r, 20));
  const second = await call("PUT", q(path), { "x-expected-mtime": got.headers["x-mtime"] }, two);
  assert.equal(second.status, 200);
  assert.deepEqual(await readFile(`${path}.bak`), one);
  assert.equal((await call("PUT", `${q(path)}&backup=0`, {}, two)).json.backup, null);
  assert.deepEqual(await readFile(`${path}.bak`), one, "backup=0 では、前の控えに触れない");
  const last = await call("GET", q(path));

  const conflict = await call("PUT", q(path), { "x-expected-mtime": String(first.json.mtime) }, Buffer.alloc(5e6, "PMX "));
  assert.equal(conflict.status, 409);
  assert.equal(String(conflict.json.mtime), last.headers["x-mtime"]);
  for (const body of ["", "PMX ", two.subarray(0, -9)]) assert.equal((await call("PUT", q(path), {}, body)).status, 400);
  assert.deepEqual(await readFile(path), two);

  for (const name of ["a.exe", "a.png", "a.pmx.exe", "x.json", "x.rvr.json"]) assert.equal((await call("PUT", q(join(dir, name)), {}, "PMX ")).status, 403);
  await writeFile(join(dir, "secret.key"), "x");
  assert.equal((await call("GET", q(join(dir, "secret.key")))).status, 403);
  assert.equal((await call("GET", q("a.pmx"))).status, 400);
  assert.equal((await call("GET", q(join(dir, "none.pmx")))).status, 404);
  await symlink(join(dir, "secret.key"), join(dir, "link.pmx"));
  assert.equal((await call("GET", q(join(dir, "link.pmx")))).status, 403);
  for (const unc of ["\\\\evil\\share\\a.pmx", "//evil/share/a.pmx", "\\\\?\\C:\\a.pmx", "\\/.\\C:\\a.pmx"]) {
    for (const method of ["GET", "PUT"]) assert.equal((await call(method, q(unc), {}, method === "PUT" ? one : undefined)).json.code, "network-path");
    assert.equal((await call("GET", `/api/list?dir=${encodeURIComponent(unc)}`)).json.code, "network-path");
  }
  await rm(join(dir, "link.pmx"));
  assert.deepEqual((await readdir(dir)).sort(), ["a.pmx", "a.pmx.bak", "secret.key"]);
});

test("メタ情報: 保存とその控え", async () => {
  const home = join(dir, "meta"), path = join(home, "a.pmx.rvr.json"), slot = "/api/recovery/note";
  await mkdir(home);
  assert.equal((await call("GET", q(path))).json.code, "not-found");
  assert.equal((await call("PUT", q(path), {}, "{")).status, 400);
  assert.equal((await call("PUT", q(path), { "x-expected-mtime": "0" }, "\uFEFF{}")).status, 200);
  assert.equal((await call("PUT", q(path), {}, '{"a":1}')).json.backup, `${path}.bak`);
  assert.equal((await call("GET", slot)).status, 404);
  assert.equal((await call("POST", slot, {}, JSON.stringify({ text: '{"b":2}' }))).status, 200);
  assert.equal((await call("GET", slot)).body.toString(), '{"b":2}');
  await call("POST", slot, {}, '{"text":""}');
  assert.equal((await call("GET", slot)).status, 404);
  await rm(home, { recursive: true });
});

test("CSVとVPDの保存と、落ちて残った一時ファイルの片付け", async () => {
  const home = join(dir, "csv"), path = join(home, "a.csv"), body = "\uFEFF\r\n;PmxBone,ボーン名\r\n";
  await mkdir(home);
  for (const name of [".a.csv.0123abcd.tmp", ".a.csv.bak.0123abcd.tmp", ".b.csv.0123abcd.tmp", ".a.csv.mine.tmp", ".a.csv.89abcdef.tmp"]) {
    await writeFile(join(home, name), "");
    if (!name.includes("89ab")) await utimes(join(home, name), 1, 1);
  }
  assert.equal((await call("PUT", q(path), {}, "a,b,c")).status, 400);
  assert.equal((await call("PUT", q(path), {}, body)).status, 200);
  assert.equal((await call("GET", q(path))).body.toString(), body);
  assert.deepEqual((await readdir(home)).sort(), [".a.csv.89abcdef.tmp", ".a.csv.mine.tmp", ".b.csv.0123abcd.tmp", "a.csv"]);
  const pose = join(home, "a.vpd");
  assert.equal((await call("PUT", q(pose), {}, "{}")).status, 400);
  assert.equal((await call("PUT", q(pose), {}, "Vocaloid Pose Data file\r\n")).status, 200);
});

test("編集の控え: 書く、読む、書きかけ、消す", async () => {
  const slot = "/api/recovery", get = async () => (await call("GET", slot)).json, path = join(dir, "元.pmx");
  assert.equal(await get(), null);
  assert.equal((await call("PUT", `${slot}?path=${encodeURIComponent(path)}`, {}, "PMX ")).status, 400);
  const saved = await call("PUT", `${slot}?path=${encodeURIComponent(path)}`, {}, one);
  assert.deepEqual(await get(), saved.json);
  assert.deepEqual([saved.json.path, saved.json.name], [path, "元.pmx"]);
  assert.deepEqual((await call("GET", `${slot}/file`)).body, one);
  await writeFile(join(process.env.PMXFORGE_HOME!, "recovery.pmx"), two);
  assert.equal(await get(), null);
  await call("PUT", `${slot}?path=${encodeURIComponent(path)}`, {}, two);
  await call("DELETE", slot);
  assert.equal(await get(), null);
  assert.equal((await call("GET", `${slot}/file`)).status, 404);
});

test("設定: 項目ごとの変更と、大きさの制限", async () => {
  const post = (body: string) => call("POST", "/api/settings", {}, body);
  await Promise.all([post('{"a":1,"__proto__":{"x":1}}'), post('{"b":[2]}'), post('{"a":null,"c":"3"}')]);
  assert.equal((await call("GET", "/api/settings")).body.toString(), '{"b":[2],"c":"3"}');
  const big = "x".repeat(1_000_000);
  for (const key of ["d", "e", "f", "g"]) assert.equal((await post(JSON.stringify({ [key]: big }))).status, 200);
  assert.equal((await post(JSON.stringify({ h: big }))).status, 413);
});

test("送信が途中で切れたら元のファイルを残す", async () => {
  const path = join(dir, "cut.pmx");
  await writeFile(path, one);
  await new Promise<void>((ok) => {
    const req = request({ host: "127.0.0.1", port: server.port, method: "PUT", path: q(path), headers: { "x-editor-token": server.token, "content-length": "1000" } });
    req.on("error", () => ok());
    req.write("PMX broken");
    setTimeout(() => req.destroy(new Error("cut")), 50);
  });
  // サーバーが切断に気づいて一時ファイルを消すまでの時間は、環境で変わる
  const left = async () => (await readdir(dir)).filter((n) => n.endsWith(".tmp"));
  for (let i = 0; i < 50 && (i === 0 || (await left()).length > 0); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await left(), []);
  assert.deepEqual(await readFile(path), one);
});

test("テクスチャの検索と一覧", async () => {
  await mkdir(join(dir, "Tex", "ガ".normalize("NFD")), { recursive: true });
  await writeFile(join(dir, "Tex", "ガ".normalize("NFD"), "Body.PNG"), "img");
  const tex = (path: string) => call("GET", `/api/texture?model=${encodeURIComponent(join(dir, "a.pmx"))}&path=${encodeURIComponent(path)}`);
  const hit = await tex("tex\\ガ\\body.png");
  assert.equal(hit.body.toString(), "img");
  assert.equal(hit.headers["content-type"], "image/png");
  assert.equal((await tex("tex/none.png")).status, 404);
  assert.equal((await tex("C:\\tex\\body.png")).status, 404);
  assert.equal((await tex("secret.key")).status, 403);

  const list = (await call("GET", `/api/list?dir=${encodeURIComponent(dir)}`)).json;
  assert.equal(list.dir, dir);
  assert.deepEqual(list.entries.map((e: any) => [e.name, e.kind]), [["csv", "dir"], ["Tex", "dir"], ["a.pmx", "file"], ["cut.pmx", "file"]]);
  assert.equal(list.entries[2].size, (await stat(join(dir, "a.pmx"))).size);
  const top = (await call("GET", "/api/list")).json;
  assert.equal(top.dir, "");
  assert.ok(top.entries.length >= 1);
});

test("テクスチャを、別のフォルダーへ保存したモデルに付ける", async () => {
  const from = join(dir, "from"), to = join(dir, "to"), outside = join(dir, "outside");
  for (const folder of [join(from, "TEX"), join(from, "link"), to, outside]) await mkdir(folder, { recursive: true });
  for (const name of ["TEX/a.png", "TEX/b.bmp", "link/c.png", "../outside/d.png", "readme.txt"]) await writeFile(join(from, name), "new");
  await mkdir(join(to, "tex"));
  await writeFile(join(to, "tex", "b.bmp"), "old");
  await symlink(outside, join(to, "link"));
  const textures = ["tex\\a.png", "tex\\a.png", "tex/b.bmp", "none.png", "C:\\x.png", "..\\outside\\d.png", "link/c.png", "readme.txt"];
  const copy = (body: object) => call("POST", "/api/copy-textures", {}, JSON.stringify(body));
  assert.deepEqual((await copy({ from: join(from, "m.pmx"), to: join(to, "m.pmx"), textures })).json,
    { copied: 1, existing: 1, missing: ["none.png", "C:\\x.png"], failed: ["..\\outside\\d.png", "link/c.png", "readme.txt"] });
  assert.deepEqual([(await readdir(join(to, "tex"))).sort(), await readFile(join(to, "tex", "b.bmp"), "utf8"), await readdir(outside)], [["a.png", "b.bmp"], "old", ["d.png"]]);
  assert.equal((await copy({ from: join(from, "m.pmx"), to: join(dir, "none", "m.pmx"), textures })).status, 404);
  const put = async (path: string) => (await call("PUT", `/api/texture?model=${encodeURIComponent(join(to, "m.pmx"))}&path=${encodeURIComponent(path)}`, {}, "made")).status;
  assert.equal(await put("made\\x.png"), 200);
  assert.equal(await readFile(join(to, "made", "x.png"), "utf8"), "made");
  for (const path of ["tex/b.bmp", "..\\outside\\x.png", "link/x.png", "x.exe"]) assert.notEqual(await put(path), 200, path);
  assert.deepEqual([await readFile(join(to, "tex", "b.bmp"), "utf8"), await readdir(outside)], ["old", ["d.png"]]);
});

test("ファイルの見張り: 上書き、置き換え、削除、後からの追加、モデル", async () => {
  const home = join(dir, "watch"), model = join(home, "a.pmx");
  await mkdir(join(home, "tex"), { recursive: true });
  for (const name of ["a.png", "b.png", "same.png"]) await writeFile(join(home, "tex", name), "1");
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${server.port}/api/watch`, {
    method: "POST", signal: abort.signal, headers: { "x-editor-token": server.token }, body: JSON.stringify({ model, self: true, textures: ["tex\\A.png", "tex/b.png", "tex/same.png", "tex/new.png"] }),
  });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const line = async () => JSON.parse((await reader.read()).value!), next = async () => (await line()).changed;
  await writeFile(join(home, "tex", "a.png"), "22");
  assert.deepEqual(await next(), ["tex\\A.png"]);
  await writeFile(join(home, "tex", "b.tmp"), "333");
  await rename(join(home, "tex", "b.tmp"), join(home, "tex", "b.png"));
  assert.deepEqual(await next(), ["tex/b.png"]);
  await rm(join(home, "tex", "b.png"));
  assert.deepEqual(await next(), ["tex/b.png"]);
  await writeFile(join(home, "tex", "new.png"), "4");
  assert.deepEqual(await next(), ["tex/new.png"]);
  await writeFile(model, "changed");
  assert.deepEqual(await line(), { changed: [], model: true });
  abort.abort();
});

test("画面への中継: 往復、エラー、取り消し、画面の交代", async () => {
  const agent = (method: string, params: unknown = {}) => call("POST", "/api/agent", {}, JSON.stringify({ method, params }));
  assert.deepEqual((({ status, json }) => [status, json.code])(await agent("getState")), [503, "no-editor"]);

  const page = await openSocket();
  assert.equal(page.protocol, "editor");
  const events: any[] = [];
  page.on("message", (data) => {
    const m = JSON.parse(String(data));
    if (m.event) events.push(m);
    else if (m.method === "getState") page.send(JSON.stringify({ id: m.id, result: { name: "髪", params: m.params } }));
    else if (m.method === "undo") page.send(JSON.stringify({ id: m.id, error: "直前の編集はAIのものではありません" }));
  });
  assert.deepEqual((await agent("getState", { a: 1 })).json, { result: { name: "髪", params: { a: 1 } } });
  const failed = await agent("undo");
  assert.deepEqual([failed.status, failed.json.error], [422, "直前の編集はAIのものではありません"]);
  assert.equal((await agent("constructor")).status, 400);

  await assert.rejects(server.relay.call("waitForRequest", {}, { timeoutMs: 30 }), /応答がありません/);
  await call("GET", "/api/status");
  assert.equal(events[0].event, "cancel");

  const waiting = agent("waitForRequest", { timeoutMs: 5000 });
  await new Promise((r) => setTimeout(r, 50));
  const closed = new Promise<number>((ok) => page.once("close", ok));
  const next = await openSocket();
  assert.equal(await closed, 4001);
  assert.equal(events.at(-1).event, "replaced");
  assert.equal((await waiting).status, 503);
  assert.equal(server.relay.connected, true);
  next.close();
});

test("Blenderの形: 番号を付けて画面に渡し、済んだら消す", async () => {
  assert.equal((await call("POST", "/api/bridge", {}, "形")).json.code, "no-editor");
  const ws = await openSocket(), bytes = Buffer.from([1, 2, 3, 0, 255]);
  let id = "";
  ws.on("message", async (data) => {
    const m = JSON.parse(String(data));
    id = m.params.id;
    const got = await call("GET", `/api/bridge?id=${id}`);
    ws.send(JSON.stringify({ id: m.id, result: { state: got.body.equals(bytes) ? "ok" : "違う" } }));
  });
  assert.deepEqual((await call("POST", "/api/bridge", {}, bytes)).json, { state: "ok" });
  assert.equal((await call("GET", `/api/bridge?id=${id}`)).status, 404);
  assert.equal((await call("POST", "/api/bridge", { "x-editor-token": "x" }, bytes)).status, 401);
  ws.close();
});

test("使えないポートでは、指定がなければ空いている番号で始める", async () => {
  const busy = createServer((_, res) => { res.writeHead(404).end(); }).listen(0, "127.0.0.1");
  await new Promise((ok) => busy.once("listening", ok));
  const { port } = busy.address() as { port: number };
  await assert.rejects(serve(port, () => {}), /使えません/);
  await mkdir(process.env.PMXFORGE_HOME!, { recursive: true });
  await writeFile(join(process.env.PMXFORGE_HOME!, "session.json"), JSON.stringify({ port, token: "x".repeat(43), pid: process.pid }));
  const other = await serve(undefined, () => {});
  assert.ok(other && other.port !== port);
  await other.close();
  busy.close();
});

test("アプリが終わると、動いているAIも子プロセスごと止まる", async () => {
  const windows = process.platform === "win32", claude = join(dir, windows ? "claude.cmd" : "claude"), work = join(dir, "claude-work.mjs"), log = join(dir, "claude.log");
  await writeFile(work, `
    import { renameSync, writeFileSync } from "node:fs";
    const log = ${JSON.stringify(log)};
    writeFileSync(log + ".part", [process.pid, ...process.argv.slice(2)].join(" "));
    renameSync(log + ".part", log);
    setTimeout(() => {}, 60_000);
  `);
  await writeFile(claude, windows ? `@"${process.execPath}" "${work}" %*\r\n` : `#!/bin/sh\n"${process.execPath}" "${work}" "$@" &\nwait\n`, { mode: 0o755 });
  const app = spawn(process.execPath, ["--input-type=module", "-e", `
    import { existsSync } from "node:fs";
    import { startServer } from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
    const s = await startServer();
    fetch("http://127.0.0.1:" + s.port + "/api/assistant", { method: "POST", headers: { "x-editor-token": s.token }, body: '{"text":"a"}' }).catch(() => {});
    setInterval(() => { if (existsSync(${JSON.stringify(log)})) process.exit(); }, 20);
  `, "x"], { env: { ...process.env, PMXFORGE_CLAUDE: claude }, stdio: ["ignore", "ignore", "inherit"] });
  await new Promise((ok) => app.once("exit", ok));
  const [pid, ...args] = (await readFile(log, "utf8")).split(" ");
  assert.match(args.join(" "), /--tools .*--allowedTools mcp__pmxforge/);
  const alive = () => { try { return process.kill(Number(pid), 0); } catch { return false; } };
  for (let i = 0; i < 60 && alive(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(), false);
});

test("スクリプトのワーカーだけに、通信を止めるCSPを付ける", async () => {
  const appDir = join(dir, "page"), files = ["index.html", "assets/main-a1.js", "assets/sandbox-Ab_1-2.js"];
  await mkdir(join(appDir, "assets"), { recursive: true });
  for (const file of files) await writeFile(join(appDir, file), "");
  const page = await startServer({ appDir });
  try {
    const [html, main, sandbox] = await Promise.all(files.map(async (file) =>
      (await fetch(`http://127.0.0.1:${page.port}/${file}`)).headers.get("content-security-policy") ?? ""));
    for (const policy of [html, main]) assert.match(policy, /script-src 'self' 'wasm-unsafe-eval';/);
    assert.equal(sandbox, "default-src 'none'; script-src 'unsafe-eval'");
  } finally { await page.close(); }
});

test("プラグイン: 加える、重なり、名前の検査、削除", async () => {
  const add = async (name: string, code: string, overwrite = false) => (await call("POST", "/api/plugins", { "content-type": "application/json" }, JSON.stringify({ name, code, overwrite }))).status;
  const list = async () => (await call("GET", "/api/plugins")).json.plugins;
  assert.deepEqual([await add("a.js", "1"), await add("a.js", "2"), await add("a.js", "3", true)], [200, 409, 200]);
  assert.deepEqual(await list(), [{ file: "a.js", code: "3" }]);
  for (const name of ["../a.js", "..\\a.js", "a.js:b.js", "a.exe", ".js"]) assert.equal(await add(name, "1"), 400, name);
  assert.equal((await call("DELETE", "/api/plugins?name=a.js")).status, 200);
  assert.deepEqual(await list(), []);
});
