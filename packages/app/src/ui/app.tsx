import { collectionLabels, collections } from "@pmxforge/core";
import { useEffect, useState } from "react";
import { command, commandForKey, keysOf, runCommand, toolCommand, withKey } from "../commands.ts";
import {
  attempt, closeToast, getHistory, getState, openDropped, openDroppedPath, openPath, recentFiles, redo, save, setPointing, stage, toast, undo, useEditor, setBlenderOpen,
} from "../editor.ts";
import { readCsv } from "../csv.ts";
import { installPlugin, usableTools } from "../plugins.ts";
import { collectDropped, desktop } from "../server.ts";
import { isTypingKey, keyName, showKey } from "../keys.ts";
import { installSkill } from "../skills.ts";
import { fileLabels } from "../text.ts";
import { isImage } from "../textures.ts";
import { About } from "./about.tsx";
import { Areas } from "./areas.tsx";
import { BlenderDialog, describeBlender } from "./blender.tsx";
import { IconButton } from "./controls.tsx";
import { CsvDialog } from "./csv.tsx";
import { FileDialog } from "./dialogs.tsx";
import { draggingImages } from "./image-drop.tsx";
import { ReferenceWindow } from "./reference.tsx";
import { LightWindow } from "./light.tsx";
import { SheetWindow } from "./sheet.tsx";
import { MenuBar } from "./menus.tsx";
import { MorphWindow } from "./morph.tsx";
import { PoseWindow } from "./pose.tsx";
import type { MenuItem } from "./menus.tsx";
import { PieMenu } from "./pie.tsx";
import { Preferences } from "./preferences.tsx";
import { CommandSearch } from "./search.tsx";
import { openDroppedReference, openReferenceAt } from "../reference.ts";
import { SkillDialog, SkillDraftDialog } from "./skills.tsx";
import { ToolWindow } from "./tool.tsx";

export function App() {
  const theme = useEditor((s) => s.theme);
  // 割り当てが変わったら、ボタンやメニューに出るキーも描き直す
  useEditor((s) => s.keymap);
  useEditor((s) => s.plugins);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useShortcuts();
  // image: 画像を、落とせる欄か3Dビューに落とそうとしている。open: ほかのファイルを開こうとしている
  const [dropping, setDropping] = useState<"open" | "image" | null>(null);
  return (
    <div className={`app ${dropping === "image" ? "dropping-image" : ""}`} onDragOver={(e) => {
      e.preventDefault();
      if (e.dataTransfer.types.includes("Files")) setDropping(getState().model && (draggingImages(e.dataTransfer) || (e.target as Element).closest(".image-drop")) ? "image" : "open");
    }} onDragLeave={(e) => { if (!e.relatedTarget) setDropping(null); }} onDropCapture={() => setDropping(null)} onDrop={(e) => {
      e.preventDefault();
      const items = e.dataTransfer.items, [file] = e.dataTransfer.files;
      if (file && /\.csv$/i.test(file.name)) { attempt(async () => readCsv(new Uint8Array(await file.arrayBuffer()))); return; }
      if (file && /\.js$/i.test(file.name)) { attempt(async () => installPlugin(file.name, await file.text())); return; }
      if (file && /\.md$/i.test(file.name) && e.dataTransfer.files.length === 1) { attempt(async () => installSkill(await file.text())); return; }
      if (file && getState().model && isImage(file.name)) { toast("画像は、3Dビューのモデルか、材質の「テクスチャ」の欄に落としてください", "error"); return; }
      if ((e.target as Element).closest(".reference-view")) {
        if (desktop && file) { const path = desktop.pathOf(file); attempt(() => openReferenceAt(path)); } else attempt(async () => openDroppedReference(await collectDropped(items)));
        return;
      }
      if (desktop && file) { const path = desktop.pathOf(file); attempt(() => openDroppedPath(path)); return; }
      attempt(async () => openDropped(await collectDropped(items)));
    }}>
      <TopBar />
      <Areas />
      <StatusBar />
      <FileDialog />
      <CsvDialog />
      <BlenderDialog />
      <PieMenu />
      <CommandSearch />
      <Preferences />
      <ToolWindow />
      <SkillDialog />
      <SkillDraftDialog />
      <LightWindow />
      <PoseWindow />
      <MorphWindow />
      <ReferenceWindow />
      <SheetWindow />
      <About />
      <Toast />
      {dropping === "open" && <div className="drop-overlay"><p>ここに落として開く<small>PMX、VRM、XPS、VMD、VPD、モデルのフォルダー、CSV、プラグイン、スキル</small>{getState().model && <small>画像は、3Dビューのモデルか、テクスチャの欄へ</small>}</p></div>}
    </div>
  );
}

function Toast() {
  const t = useEditor((s) => s.toast);
  return <div className="toast-area" aria-live="polite">{t && <div key={t.id} className={`toast ${t.kind}`}><span>{t.text}</span>
    {t.action && <button type="button" onClick={() => { closeToast(); t.action!.run(); }}>{t.action.label}</button>}</div>}</div>;
}

const menus: readonly (readonly [string, () => readonly MenuItem[]])[] = [
  ["ファイル", () => {
    const recent = desktop ? recentFiles().slice(0, 8) : [], labels = fileLabels(recent);
    return ["file.open", "file.save", "file.saveAs", null, "file.importCsv", "file.exportCsv", null, "reference.open", "reference.close", null, "motion.open", "motion.clear", "pose.open", "pose.save", null, "app.blender", null, "texture.reload", "texture.watch", ...(getState().update?.zip ? [null, "app.shortcut"] : []),
      ...(recent.length > 0 ? [null, ...recent.map((path, i): MenuItem => ({ label: labels[i], icon: "file", run: () => attempt(() => openPath(path)) }))] : [])];
  }],
  ["編集", () => ["edit.undo", "edit.redo", "tab.history", null, "edit.copy", "edit.copyFields", "edit.paste", "edit.pasteNew", null, "edit.rename", "edit.duplicate", "edit.delete", null, "search", null, "app.keymap", "app.preferences"]],
  ["プラグイン", () => {
    const tools = usableTools(), own = tools.filter((t) => t.entry.file !== null), ids = (list: typeof tools): MenuItem[] => list.map(toolCommand);
    // お手本を使う標準の道具は、お手本の画面から開く
    const standard = tools.filter((t) => t.entry.file === null && !t.info.reference), parts = standard.filter((t) => t.info.target === "materials");
    return [...ids(standard.filter((t) => !parts.includes(t))), null, ...ids(parts), ...(own.length > 0 ? [null, ...ids(own)] : []), null, "app.plugins"];
  }],
  ["ウィンドウ", () => ["panel.list", "panel.inspector", "panel.info", "panel.ai", null, "area.maximize", "panel.reset", null, "app.theme"]],
  ["ヘルプ", () => ["app.readme", "app.keymap", null, ...(desktop ? ["app.update"] : []), "app.report", null, "app.about"]],
];

function TopBar() {
  const source = useEditor((s) => s.source), dirty = useEditor((s) => s.dirty), update = useEditor((s) => s.update);
  useEditor((s) => s.steps);
  const { past, future } = getHistory();
  return (
    <header className="topbar">
      <MenuBar menus={menus} />
      <h1 title={source?.path ?? ""}>{source ? <>{source.name}{dirty && <span className="dirty" title="保存していない編集があります">●</span>}</> : ""}</h1>
      {update?.kind === "ready" && <button type="button" className="primary" title={`新しい版（${update.version}）の準備ができました`} onClick={desktop!.updates.install}>再起動して更新</button>}
      <IconButton icon="save" label={withKey("file.save")} disabled={!source} onClick={() => attempt(async () => { await save(); })} />
      <IconButton icon="undo" label={past.length > 0 ? `元に戻す: ${past.at(-1)!.label}` : "元に戻す"} disabled={past.length === 0} onClick={undo} />
      <IconButton icon="redo" label={future.length > 0 ? `やり直す: ${future.at(-1)!.label}` : "やり直す"} disabled={future.length === 0} onClick={redo} />
      <IconButton icon="search" label={withKey("search")} onClick={() => runCommand(command("search"))} />
    </header>
  );
}

function StatusBar() {
  const blender = useEditor((s) => s.blender);
  const model = useEditor((s) => s.model), transform = useEditor((s) => s.transform !== null), pointing = useEditor((s) => s.pointing), maximized = useEditor((s) => s.maximized !== null);
  const hints: [string, string][] = transform ? [["左クリック", "確定"], ["右クリック", "取り消し"], ["X Y Z", "軸を固定"], ["数字", "量を指定"]]
    : pointing ? [["左", "AIに伝える所を塗る"], ["Shift+左", "消す"], ["ホイール", "ブラシの大きさ"], ["右クリック", "終わる"], ["右ドラッグ", "回転"], ["Ctrl+ホイール", "拡大"]]
    : [["左", "選択"], ["中", "パン"], ["右", "回転"], ["ホイール", "拡大"], ...(maximized ? keysOf("area.maximize").slice(0, 1).map((k): [string, string] => [showKey(k), "元の大きさに戻す"]) : [])];
  return (
    <footer className="status">
      {hints.map(([key, text]) => <span key={key}><b>{key}</b>{text}</span>)}
      <span className="spacer" />
      {blender && <button type="button" className="blender" title={describeBlender(blender)} onClick={() => setBlenderOpen(true)}>{blender.objects.some((x) => x.problem) ? "Blender（確認が必要）" : "Blenderと接続中"}</button>}
      {model && <><span>頂点 {model.vertices.count.toLocaleString()}</span><span>面 {(model.indices.length / 3).toLocaleString()}</span>
        {collections.filter((c) => c !== "displayFrames" && c !== "textures").map((c) => <span key={c}>{collectionLabels[c]} {model[c].length.toLocaleString()}</span>)}</>}
    </footer>
  );
}

const whileTyping = ["file.open", "file.save", "file.saveAs", "search", "app.preferences", "panel.next", "panel.previous"];

function useShortcuts(): void {
  useEffect(() => {
    const cursor = { x: innerWidth / 2, y: innerHeight / 2 };
    const track = (e: PointerEvent) => { cursor.x = e.clientX; cursor.y = e.clientY; };
    // :focus-visible は、マウスで押したボタンにもキーを押した後で付くため、どちらで移ったかを自分で覚える
    let lastKey = false, focusedByKey = false;
    const abort = new AbortController(), watch = { capture: true, signal: abort.signal };
    addEventListener("pointerdown", () => { lastKey = false; }, watch);
    addEventListener("keydown", () => { lastKey = true; }, watch);
    addEventListener("focusin", () => { focusedByKey = lastKey; }, watch);
    const down = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector("dialog:modal") || getState().pie) return;
      const { model } = getState(), viewport = stage.viewport;
      if (viewport.transforming || e.key === "Escape") {
        if (viewport.key(e)) { e.preventDefault(); e.stopPropagation(); return; }
        if (viewport.transforming) {
          // 変形の途中で受け付ける操作は、変形の種類の切り替えだけ
          const other = commandForKey(keyName(e));
          e.preventDefault();
          if (other?.id.startsWith("transform.")) runCommand(other);
          return;
        }
      }
      if (e.key === "Escape" && getState().pointing) { e.preventDefault(); setPointing(false); return; }
      const el = e.target as HTMLElement, key = keyName(e);
      const typing = el.matches("input:not([type=range]):not([type=color]), textarea, select"), c = commandForKey(key);
      // 文字を入力しているあいだは、保存など、文字にならないものだけを受け付ける
      if (typing && !(c && whileTyping.includes(c.id) && !isTypingKey(key))) return;
      // キーで移ってきた部品を使っているときは、次の部品への移動と、ボタンの操作を優先する
      if (focusedByKey && (key === "tab" ? el !== document.body : (key === " " || key === "enter") && el.closest("button, a, [role=option]"))) return;
      if (!c || (!model && !["file.open", "search"].includes(c.id) && !c.id.startsWith("app."))) return;
      // 画面の文章を選んでいるときは、その文章をコピーする
      if (c.id === "edit.copy" && getSelection()?.toString()) return;
      e.preventDefault();
      if (e.repeat && !c.repeat) return;
      runCommand(c, { ...cursor, code: e.code });
    };
    const leave = (e: BeforeUnloadEvent) => { if (getState().dirty) e.preventDefault(); };
    addEventListener("pointermove", track, true);
    addEventListener("keydown", down);
    addEventListener("beforeunload", leave);
    return () => { abort.abort(); removeEventListener("pointermove", track, true); removeEventListener("keydown", down); removeEventListener("beforeunload", leave); };
  }, []);
}
