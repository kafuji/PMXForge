/**
 * 自動更新。GitHub Releases に新しい版があれば裏で取り込み、「再起動して更新」を押したときか、アプリを終えるときに入れる。
 *
 * 守られること: 取り込み元は package.json の repository だけ（組み立てるときに resources/app-update.yml に書かれる）。
 *   通信は HTTPS で、インストーラーが latest.yml の sha512 と違えば入れない。古い版には戻さない。
 * 守られないこと: まだ署名がないので、GitHub のリリースそのものを書き換えられると、偽の版が入る。
 *   electron-builder.config.mjs の win に署名の設定を足すと、その版からは、発行者が同じ更新だけを受け付けるようになる。
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, shell } from "electron";
import type { BrowserWindow } from "electron";
import type { AppUpdater, UpdateInfo } from "electron-updater";
import { appName, repository } from "@pmxforge/core";
import type { UpdateState } from "../../app/src/server.ts";
import { plainNotes } from "./notes.ts";

const firstCheckMs = 10_000, checkEveryMs = 4 * 60 * 60_000;

function explain(e: Error & { code?: string }): string {
  if (e.message.includes("net::")) return "ネットワークにつながりませんでした";
  if (/404|NO_PUBLISHED|NOT_FOUND/.test(e.code ?? "")) return "配布されている版が見つかりませんでした";
  return `更新できませんでした（${e.code ?? e.message.split("\n")[0]}）`;
}

/** 返す関数は、「再起動して更新」を押した後、保存の確認で閉じるのをやめたときに呼ぶ。 */
export function startUpdater(w: BrowserWindow, handle: (channel: string, run: () => unknown) => void): () => void {
  const active = app.isPackaged && process.platform === "win32";
  // インストーラーで入れたときだけ、隣にアンインストーラーがある
  const zip = active && !existsSync(join(dirname(process.execPath), `Uninstall ${appName}.exe`));
  const rest: UpdateState = zip ? { kind: "off", message: "zip版は自動では更新されません" }
    : active ? { kind: "idle" } : { kind: "off", message: "インストールしたWindows版だけが自動で更新されます" };
  let state = rest, manual = false, restart = false;
  const set = (next: UpdateState) => { state = { ...next, manual, zip }; if (!w.isDestroyed()) w.webContents.send("updates", state); };

  const check = (byUser: boolean) => {
    const settled = !active || ["checking", "downloading", "ready"].includes(state.kind);
    if (settled && !byUser) return;
    manual = byUser;
    if (settled) return set(state);
    // 失敗は、下の error で受け取る
    updater().then((u) => u.checkForUpdates()).then((r) => r?.downloadPromise).catch(() => {});
  };
  handle("updates-watch", () => set(state));
  handle("updates-check", () => check(true));
  handle("updates-install", () => {
    if (zip) return shell.openExternal(`${repository}/releases/latest`);
    if (state.kind !== "ready") return;
    restart = true;
    w.close();
  });
  if (!active) return () => {};

  // 読み込みに時間がかかるので、起動を遅らせないよう、最初に確認するときに読む
  let loading: Promise<AppUpdater> | null = null;
  const updater = () => loading ??= import("electron-updater").then((m) => prepare(m.autoUpdater));
  const about = ({ version, releaseNotes }: UpdateInfo) => ({ version, notes: plainNotes(String(releaseNotes ?? "")) });
  const prepare = (autoUpdater: AppUpdater): AppUpdater => {
    autoUpdater.allowPrerelease = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.autoDownload = autoUpdater.autoInstallOnAppQuit = !zip;
    autoUpdater.on("checking-for-update", () => set({ kind: "checking" }));
    autoUpdater.on("update-not-available", () => set({ kind: "latest" }));
    autoUpdater.on("update-available", (info) => set(zip ? { ...rest, ...about(info) } : { kind: "downloading", percent: 0, ...about(info) }));
    autoUpdater.on("download-progress", ({ percent }) => set({ ...state, percent: Math.round(percent) }));
    autoUpdater.on("update-downloaded", (info) => set({ kind: "ready", ...about(info) }));
    autoUpdater.on("error", (e) => set(manual ? { kind: "error", message: explain(e) } : rest));
    app.on("will-quit", () => { if (restart) autoUpdater.quitAndInstall(true, true); });
    return autoUpdater;
  };
  setTimeout(check, firstCheckMs, false);
  setInterval(check, checkEveryMs, false);
  return () => { restart = false; };
}
