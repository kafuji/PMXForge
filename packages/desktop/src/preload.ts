/** 編集画面に渡す、デスクトップアプリだけの機能。ここにないものは画面から使えない。 */
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { Desktop, UpdateState } from "../../app/src/server.ts";

const bridge: Desktop = {
  chooseFile: (kind, near) => ipcRenderer.invoke("choose-file", kind, near),
  chooseSavePath: (kind, near) => ipcRenderer.invoke("choose-save-path", kind, near),
  choose: (message, buttons, cancel) => ipcRenderer.invoke("choose", message, buttons, cancel),
  pathOf: (file) => webUtils.getPathForFile(file),
  onOpen: (run) => { ipcRenderer.on("open", (_, path: string) => run(path)); void ipcRenderer.invoke("ready"); },
  onSaveAndClose: (run) => { ipcRenderer.on("save-and-close", () => run()); },
  onBeforeClose: (run) => { ipcRenderer.on("before-close", () => { run(); void ipcRenderer.invoke("ready-to-close"); }); },
  setDirty: (dirty) => { void ipcRenderer.invoke("set-dirty", dirty); },
  setTheme: (theme) => { void ipcRenderer.invoke("set-theme", theme); },
  setScale: (scale, bar) => { void ipcRenderer.invoke("set-scale", scale, bar); },
  close: () => { void ipcRenderer.invoke("close"); },
  createShortcut: () => ipcRenderer.invoke("create-shortcut"),
  openPluginFolder: () => ipcRenderer.invoke("open-plugin-folder"),
  openSkillFolder: () => ipcRenderer.invoke("open-skill-folder"),
  updates: {
    onChange: (run) => { ipcRenderer.on("updates", (_, state: UpdateState) => run(state)); void ipcRenderer.invoke("updates-watch"); },
    check: () => { void ipcRenderer.invoke("updates-check"); },
    install: () => { void ipcRenderer.invoke("updates-install"); },
  },
};
contextBridge.exposeInMainWorld("desktopBridge", bridge);
