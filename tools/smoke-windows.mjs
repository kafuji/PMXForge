/**
 * Windowsで、インストール → 起動 → 自動更新 → アンインストールが本当に動くかを確かめる。CIだけで使う。
 * 更新の取り込み元がこのPCを指すインストーラーを、確認用に組み立てる。配布するものには、取り込み元を変える手段はない。
 */
import assert from "node:assert/strict";
import { execFileSync, execSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { build } from "electron-builder";
import config from "../electron-builder.config.mjs";

if (!process.env.CI || process.platform !== "win32") throw new Error("CIのWindowsだけで使います（入っているアプリを消すため）");
const info = JSON.parse(readFileSync("package.json", "utf8"));
const { name, productName, appId, version } = info, next = version.replace(/\d+$/, (n) => String(+n + 1));
const feed = "http://127.0.0.1:8123", debug = "http://127.0.0.1:9222";
const local = process.env.LOCALAPPDATA, dir = join(local, "Programs", name), exe = join(dir, `${productName}.exe`), home = join(homedir(), `.${name}`);
const out = (v) => join("dist", "smoke", v), setup = (v) => join(out(v), `${name}-setup-${v}.exe`);

async function make(v) {
  writeFileSync("package.json", JSON.stringify({ ...info, version: v }, null, 2));
  execFileSync(process.execPath, ["tools/build.mjs"], { stdio: "inherit" });
  await build({ win: ["nsis"], publish: "never", config: { ...config, compression: "store", directories: { ...config.directories, output: out(v) }, publish: { provider: "generic", url: feed } } });
}
async function until(what, test, seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    const found = await Promise.resolve().then(test).catch(() => null);
    if (found) { console.log(`確認: ${what}`); return found; }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} を確認できませんでした`);
}
/** 動いているアプリの版。画面がサーバーにつながるまでは null */
async function running() {
  const { port, token } = JSON.parse(readFileSync(join(home, "session.json"), "utf8"));
  const status = await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { "x-editor-token": token } })).json();
  return status.editorConnected ? status.version : null;
}
/** 画面の中で動かし、終わるのを待つ */
async function inPage(expression) {
  const [page] = await (await fetch(`${debug}/json`)).json();
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true } }));
  await new Promise((done) => { ws.onmessage = ws.onclose = done; });
  ws.close();
}

try { for (const v of [version, next]) await make(v); } finally { writeFileSync("package.json", `${JSON.stringify(info, null, 2)}\n`); }

execFileSync(setup(version), ["/S"]);
assert.match(execSync(`"${join(dir, `${name}.cmd`)}" --help`, { encoding: "utf8" }), new RegExp(name));
const opener = execSync("reg query HKCU\\Software\\Classes\\.pmx /s", { encoding: "utf8" });
assert.match(opener, new RegExp(`${appId}\\.pmx\\s+REG_NONE`));
assert.doesNotMatch(opener, /REG_SZ/, "ダブルクリックで開くアプリは変えない");

spawn(exe, ["--remote-debugging-port=9222"], { detached: true, stdio: "ignore" }).unref();
await until(`${version} が起動した`, async () => await running() === version);
const server = createServer((req, res) => {
  const file = join(out(next), decodeURIComponent(new URL(req.url, feed).pathname));
  if (existsSync(file)) res.end(readFileSync(file)); else res.writeHead(404).end();
}).listen(8123, "127.0.0.1");
await inPage("desktopBridge.updates.check(), new Promise((done) => desktopBridge.updates.onChange((s) => s.kind === 'ready' && done()))");
await inPage("desktopBridge.updates.install()");
await until(`${next} に更新され、開き直した`, async () => await running() === next);
server.close();
server.closeAllConnections();

execFileSync(join(dir, `Uninstall ${productName}.exe`), ["/S"]);
await until("アンインストールした", () => !existsSync(exe) && !existsSync(join(local, `${name}-updater`)));
assert(existsSync(join(home, "desktop", "window.json")), "設定は残す");
