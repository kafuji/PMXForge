/** デスクトップアプリ。編集画面を自分の窓で開き、画面が使うサーバーも同じプロセスで動かす。 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, app, dialog, ipcMain, nativeTheme, screen, session, shell } from "electron";
import type { Rectangle } from "electron";
import { appId, appName as name, repository } from "@pmxforge/core";
import { clearRecovery, editorUrl, home, pluginFolder, serveApp, skillFolder } from "@pmxforge/server";
import type { RunningServer } from "@pmxforge/server";
import { startUpdater } from "./updater.ts";

const here = dirname(fileURLToPath(import.meta.url));
const bars = { dark: { color: "#181818", symbolColor: "#c8c8c8" }, light: { color: "#b4b4b4", symbolColor: "#262626" } };
type Theme = keyof typeof bars;

app.setName(name);
app.setAppUserModelId(appId);
app.setPath("userData", join(home(), "desktop"));
Menu.setApplicationMenu(null);

/** エクスプローラーから渡されたファイル */
const given = process.argv.slice(1).find((a) => /\.(pmx|vmd|vpd|vrm|xps|mesh|mesh\.ascii)$/i.test(a));
const file = given ? resolve(given) : null;

const statePath = () => join(app.getPath("userData"), "window.json");
interface WindowState { bounds?: Rectangle; maximized?: boolean; theme?: Theme; scale?: number; bar?: number }
function readState(): WindowState {
  try { return JSON.parse(readFileSync(statePath(), "utf8")) as WindowState; } catch { return {}; }
}
/** 前回の場所。外したモニターにあった場合は使わない。 */
function placed(bounds: Rectangle | undefined): Partial<Rectangle> {
  if (!bounds) return { width: 1440, height: 900 };
  const { workArea: a } = screen.getDisplayMatching(bounds);
  const visible = bounds.x < a.x + a.width - 100 && bounds.x + bounds.width > a.x + 100 && bounds.y >= a.y - 10 && bounds.y < a.y + a.height - 60;
  return visible ? bounds : { width: bounds.width, height: bounds.height };
}

const within = (value: unknown, min: number, max: number, fallback: number) => (typeof value === "number" && value >= min && value <= max ? value : fallback);

let win: BrowserWindow | null = null;
let waiting: string | null = null, ready = false;
function openInWindow(path: string | null): void {
  if (path) { if (ready) win?.webContents.send("open", path); else waiting = path; }
  if (win?.isMinimized()) win.restore();
  win?.focus();
}

/** serving は、窓を作れるようになる前から始めておいたサーバー */
async function start(serving: Promise<RunningServer>): Promise<void> {
  let origin: string | null = null;
  const state = readState();
  let theme: Theme = state.theme === "light" ? "light" : "dark", dirty = false, edited = false;
  // 画面全体の拡大率と、上の帯の高さ。最初の表示から前回の大きさにする
  let scale = within(state.scale, 0.5, 3, 1), bar = within(state.bar, 20, 60, 32);
  const overlay = () => ({ ...bars[theme], height: Math.round(bar * scale) });
  nativeTheme.themeSource = theme;
  // 使っていないのに、辞書を外から取りに行くのを止める
  session.defaultSession.setSpellCheckerEnabled(false);
  session.defaultSession.setSpellCheckerLanguages([]);
  win = new BrowserWindow({
    ...placed(state.bounds), minWidth: 820, minHeight: 520, show: false, title: name, backgroundColor: bars[theme].color,
    titleBarStyle: "hidden", titleBarOverlay: overlay(),
    ...(process.platform === "linux" ? { icon: join(here, "app/icon.png") } : {}),
    webPreferences: {
      preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, zoomFactor: scale,
      // ほかの窓に隠れていても、AIの作業と物理テストを止めない
      backgroundThrottling: false,
      // 画面のコードの下ごしらえを、2回目の起動から使い回す（既定では、短い間に何度か開くまで残さない）
      v8CacheOptions: "bypassHeatCheck",
    },
  });
  const w = win, page = w.webContents;
  // 前回最大化していたら、初めからその大きさで中身を用意するために、先に出す
  if (state.maximized) w.maximize();
  // 先に窓だけを出すと、中身の用意が0.1秒ほど遅れる。中身を待つが、PCの起動直後などで長くかかるときは、窓だけを先に出す
  const show = () => { clearTimeout(late); w.off("ready-to-show", show); if (!w.isDestroyed()) w.show(); }, late = setTimeout(show, 700);
  w.once("ready-to-show", show);

  // 画面はこのサーバーのページだけを表示し、ほかへは移動しない
  page.setWindowOpenHandler(({ url }) => {
    // 使い方や問題の報告は、いつものブラウザで開く
    if (`${url}/`.startsWith(`${repository}/`) || url.startsWith(`${repository}#`)) void shell.openExternal(url);
    return { action: "deny" };
  });
  page.on("will-navigate", (e) => e.preventDefault());
  page.session.setPermissionRequestHandler((_, permission, done) => done(permission === "clipboard-sanitized-write" || permission === "clipboard-read"));
  page.on("context-menu", (_, { isEditable, selectionText }) => {
    if (!isEditable && !selectionText) return;
    Menu.buildFromTemplate([
      ...(isEditable ? [{ role: "cut", label: "切り取り" } as const] : []), { role: "copy", label: "コピー" },
      ...(isEditable ? [{ role: "paste", label: "貼り付け" } as const] : []),
    ]).popup({ window: w });
  });

  const handle = (channel: string, run: (...args: any[]) => unknown) => ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== page || !origin || !event.senderFrame?.url.startsWith(`${origin}/`)) throw new Error("この画面からは使えません");
    return run(...args);
  });
  handle("ready", () => { ready = true; if (waiting) page.send("open", waiting); waiting = null; });
  const kinds = { model: ["モデル", "pmx", "vrm", "xps", "mesh", "ascii"], motion: ["モーション", "vmd"], pose: ["ポーズ", "vpd"], csv: ["CSV", "csv"], effect: ["エフェクト", "fx", "fxsub"], image: ["画像", "png", "jpg", "jpeg", "bmp", "tga", "dds", "gif", "webp", "sph", "spa"] };
  const filters = (kind: keyof typeof kinds) => { const [name, ...extensions] = kinds[kind]; return [{ name, extensions }]; };
  handle("choose-file", async (kind: keyof typeof kinds, near: string | null) => {
    const r = await dialog.showOpenDialog(w, { title: `${kinds[kind][0]}を開く`, defaultPath: near ?? undefined, filters: filters(kind), properties: ["openFile"] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle("choose-save-path", async (kind: keyof typeof kinds, near: string) => {
    const r = await dialog.showSaveDialog(w, { title: kind === "csv" ? "CSVに書き出す" : kind === "pose" ? "ポーズを保存" : "名前を付けて保存", defaultPath: near, filters: kind === "model" ? [{ name: "モデル", extensions: ["pmx"] }] : filters(kind) });
    return r.canceled ? null : r.filePath;
  });
  const ask = async (message: string, buttons: string[], cancelId = buttons.length - 1) =>
    (await dialog.showMessageBox(w, { type: "question", title: name, message, buttons, defaultId: 0, cancelId, noLink: true })).response;
  handle("choose", ask);
  handle("set-dirty", (value: boolean) => { dirty = value; edited ||= value; });
  handle("set-theme", (value: Theme) => {
    theme = value === "light" ? "light" : "dark";
    nativeTheme.themeSource = theme;
    w.setTitleBarOverlay(overlay());
    w.setBackgroundColor(bars[theme].color);
  });
  handle("set-scale", (nextScale: number, nextBar: number) => {
    scale = within(nextScale, 0.5, 3, 1);
    bar = within(nextBar, 20, 60, 32);
    page.setZoomFactor(scale);
    w.setTitleBarOverlay(overlay());
  });
  handle("close", () => w.close());
  handle("create-shortcut", () => {
    const ok = process.platform === "win32" && shell.writeShortcutLink(join(app.getPath("desktop"), `${name}.lnk`), { target: process.execPath, cwd: dirname(process.execPath) });
    if (!ok) throw new Error("ショートカットを作れませんでした");
  });
  for (const [channel, folder] of [["open-plugin-folder", pluginFolder], ["open-skill-folder", skillFolder]] as const) handle(channel, async () => {
    mkdirSync(folder(), { recursive: true });
    const problem = await shell.openPath(folder());
    if (problem) throw new Error(`フォルダーを開けませんでした: ${problem}`);
  });

  const cancelRestart = startUpdater(w, handle);

  // 画面の beforeunload は、利用者が一度も触っていないと働かない（AIだけが編集した場合など）。
  // 閉じるかどうかはここで決め、画面には止めさせない。
  page.on("will-prevent-unload", (e) => e.preventDefault());
  let committed = () => {}, asking = false, closing = false;
  handle("ready-to-close", () => committed());
  const mayClose = async (): Promise<boolean> => {
    // 書きかけの欄を確定してもらう。画面が固まっていても、閉じられるようにする
    await new Promise<void>((done) => { committed = done; setTimeout(done, 1000); page.send("before-close"); });
    if (dirty) {
      const answer = await ask("保存していない編集があります。", ["保存して閉じる", "保存せずに閉じる", "キャンセル"]);
      if (answer === 0) page.send("save-and-close");
      if (answer === 2) cancelRestart();
      if (answer !== 1) return false;
    }
    if (edited) await clearRecovery();
    return true;
  };
  w.on("close", (e) => {
    if (!closing) {
      e.preventDefault();
      if (asking) return;
      asking = true;
      void mayClose().then((ok) => { closing = ok; if (ok) w.close(); }).finally(() => { asking = false; });
      return;
    }
    const next: WindowState = { bounds: w.getNormalBounds(), maximized: w.isMaximized(), theme, scale, bar };
    try { writeFileSync(statePath(), JSON.stringify(next)); } catch { /* 次回は標準の大きさで開く */ }
  });
  page.on("render-process-gone", (_, { reason }) => {
    if (reason === "clean-exit") return;
    const again = dialog.showMessageBoxSync(w, { type: "error", title: name, message: `編集画面が停止しました（${reason}）。`, detail: "開き直すと、保存していない編集を復元できることがあります。", buttons: ["開き直す", "終了"], noLink: true });
    if (again === 0) app.relaunch();
    app.exit(1);
  });
  w.on("closed", () => { win = null; app.quit(); });
  const server = await serving;
  if (w.isDestroyed()) return;
  origin = `http://127.0.0.1:${server.port}`;
  await w.loadURL(editorUrl(server.port, server.token, file ?? undefined));
}

// 2つ目を起動したときは、最初の窓でファイルを開く
if (!app.requestSingleInstanceLock({ file })) app.quit();
else {
  app.on("second-instance", (_, _argv, _cwd, data) => openInWindow((data as { file: string | null }).file));
  // 裏のサーバーを止める依頼（stop コマンド）が来たら、確認済みなのでそのまま終える
  const serving = serveApp(() => app.exit());
  // 窓を作れるようになる前の失敗も、start の中で受け取る
  serving.catch(() => {});
  app.whenReady().then(() => start(serving)).catch((e: Error) => {
    dialog.showErrorBox(name, `起動できませんでした。\n${e.message}`);
    app.exit(1);
  });
}
