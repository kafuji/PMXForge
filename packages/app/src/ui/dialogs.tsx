import { useEffect, useRef, useState } from "react";
import { attempt, getState, openPath, recentFiles, save, setDialog, toast, useEditor } from "../editor.ts";
import { openReference } from "../reference.ts";
import { listDir } from "../server.ts";
import { store, stored } from "../settings.ts";
import type { Listing } from "../server.ts";
import { fileLabels, folderOf } from "../text.ts";
import { IconButton, useFocusReturn } from "./controls.tsx";
import { Icon } from "./icons.tsx";

export function FileDialog() {
  const mode = useEditor((s) => s.dialog);
  return mode && <FileDialogBody key={mode} mode={mode} />;
}

function FileDialogBody({ mode }: { mode: "open" | "saveAs" | "openMotion" | "openPose" | "openReference" }) {
  const box = useRef<HTMLDialogElement>(null);
  useFocusReturn(box);
  const source = getState().source;
  const beside = source?.path ?? source?.converted?.from;
  const memory = `dir-${mode === "openMotion" ? "motion" : mode === "openPose" ? "pose" : mode === "openReference" ? "reference" : "model"}`;
  const [dir, setDir] = useState<string | null>(() => (mode === "saveAs" && beside ? folderOf(beside) : stored<string | null>(memory, null) ?? (source?.path ? folderOf(source.path) : null)));
  const [listing, setListing] = useState<Listing | null>(null);
  const [query, setQuery] = useState(""), [name, setName] = useState(source?.name ?? "model.pmx"), [address, setAddress] = useState("");
  const typed = useRef(false);
  const pattern = mode === "openMotion" ? /\.vmd$/i : mode === "openPose" ? /\.vpd$/i : mode === "open" ? /\.(pmx|vrm|xps|mesh|mesh\.ascii)$/i : /\.pmx$/i;
  useEffect(() => { box.current?.showModal(); }, []);
  useEffect(() => {
    let live = true;
    listDir(dir).then((l) => { if (live) { setListing(l); setAddress((a) => (typed.current ? a : l.dir)); setQuery(""); } }, (e: Error) => {
      if (!live) return;
      if (dir === null) toast(e.message, "error"); else setDir(null);
    });
    return () => { live = false; };
  }, [dir]);
  const choose = (path: string) => {
    if (dir) store(memory, dir);
    attempt(() => (mode === "openReference" ? openReference(path) : openPath(path)));
    if (mode !== "openMotion") setDialog(null);
  };
  const q = query.normalize("NFKC").toLowerCase();
  const entries = (listing?.entries ?? []).filter((e) => (e.kind === "dir" || pattern.test(e.name)) && e.name.normalize("NFKC").toLowerCase().includes(q));
  const title = { open: "モデルを開く", saveAs: "名前を付けて保存", openMotion: "モーションを開く", openPose: "ポーズを開く", openReference: "お手本モデルを開く" }[mode];
  const recent = mode === "open" || mode === "openReference" ? recentFiles() : [], labels = fileLabels(recent);
  return (
    <dialog ref={box} className="file-dialog" onClose={() => setDialog(null)} onKeyDown={(e) => e.stopPropagation()}>
      <header><h2>{title}</h2><IconButton icon="close" label="閉じる" onClick={() => setDialog(null)} /></header>
      <div className="address">
        <IconButton icon="up" label="上のフォルダーへ" disabled={!listing || listing.dir === ""} onClick={() => setDir(listing!.parent)} />
        <input aria-label="フォルダー" placeholder="フォルダーかファイルのパス" value={address} onChange={(e) => { typed.current = true; setAddress(e.target.value); }} onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          // 閉じてフォーカスが戻った先のボタンまで、同じ Enter で押さない
          e.preventDefault();
          typed.current = false;
          const path = address.trim().replace(/^"|"$/g, "");
          if (pattern.test(path) && mode !== "saveAs") choose(path); else setDir(path || null);
        }} />
        <input className="filter" aria-label="絞り込み" placeholder="絞り込み" autoFocus={mode !== "saveAs"} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="files">
        <nav>
          {listing?.roots.map((r) => <button key={r.path} type="button" onClick={() => setDir(r.path)}><Icon name="folder" size={14} /><span>{r.name}</span></button>)}
          {recent.length > 0 && <h3>最近使ったモデル</h3>}
          {recent.map((p, i) => <button key={p} type="button" title={p} onClick={() => choose(p)}><Icon name="file" size={14} /><span>{labels[i]}</span></button>)}
        </nav>
        <ul>
          {entries.map((e) => (
            <li key={e.path}><button type="button" onClick={() => { if (e.kind === "dir") setDir(e.path); else if (mode === "saveAs") setName(e.name); else choose(e.path); }}>
              <Icon name={e.kind === "dir" ? "folder" : "file"} size={15} /><span>{e.name}</span>{e.kind === "file" && <small>{(e.size / 1048576).toFixed(1)} MB</small>}
            </button></li>
          ))}
          {listing && entries.length === 0 && <li className="note pad">{mode === "openMotion" ? "VMD" : mode === "openPose" ? "VPD" : mode === "open" ? "モデルの" : "PMX"}ファイルはありません</li>}
        </ul>
      </div>
      {mode === "saveAs" && <footer>
        <span className="note">{source?.converted ? "テクスチャも、同じフォルダーに保存します。" : "別のフォルダーに保存すると、テクスチャもコピーするかを尋ねます。"}</span>
        <input aria-label="ファイル名" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
        <button type="button" className="primary" disabled={!listing?.dir || name.trim() === ""} onClick={() => attempt(async () => {
          const file = /\.pmx$/i.test(name) ? name : `${name}.pmx`;
          await save(`${listing!.dir.replace(/[\\/]$/, "")}${listing!.dir.includes("\\") ? "\\" : "/"}${file}`);
        })}>保存</button>
      </footer>}
    </dialog>
  );
}
