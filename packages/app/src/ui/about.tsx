/** 「このアプリについて」。版、更新、ライセンス。 */
import { appName, repository, version } from "@pmxforge/core";
import { useEffect, useRef, useState } from "react";
import { describeUpdate, setAbout, useEditor } from "../editor.ts";
import { desktop } from "../server.ts";
import { IconButton, useFocusReturn } from "./controls.tsx";

export function About() {
  return useEditor((s) => s.about) && <AboutBody />;
}

function AboutBody() {
  const box = useRef<HTMLDialogElement>(null);
  useFocusReturn(box);
  const [notices, setNotices] = useState<string | null>(null);
  useEffect(() => { box.current?.showModal(); }, []);
  const load = () => {
    if (notices !== null) return;
    void fetch("/THIRD_PARTY_NOTICES.txt").then((r) => (r.ok ? r.text() : Promise.reject())).then(setNotices, () => setNotices("一覧を読み込めませんでした"));
  };
  return (
    <dialog ref={box} className="about" aria-label="このアプリについて" onClose={() => setAbout(false)} onKeyDown={(e) => e.stopPropagation()}>
      <header><img src="/icon.svg" alt="" width={44} height={44} /><div><h2>{appName}</h2><p className="note">バージョン {version}</p></div><span className="spacer" />
        <IconButton icon="close" label="閉じる" onClick={() => setAbout(false)} /></header>
      <p>MMDモデル（PMX）のセットアップツールです。MITライセンスで公開しています。</p>
      <p><a href={`${repository}/`} target="_blank" rel="noreferrer">ソースコード</a>　<a href={`${repository}/releases`} target="_blank" rel="noreferrer">更新の履歴</a></p>
      {desktop && <Updates />}
      <details onToggle={load}><summary>使っているソフトウェアとライセンス</summary><pre>{notices ?? "読み込み中"}</pre></details>
    </dialog>
  );
}

function Updates() {
  const update = useEditor((s) => s.update), { check, install } = desktop!.updates;
  if (!update) return null;
  const { kind, percent, notes, version: next } = update;
  return (
    <section>
      <div className="line"><span role="status">{describeUpdate(update)}{kind === "downloading" && percent ? `（${percent}%）` : ""}</span><span className="spacer" />
        {kind === "ready" ? <button type="button" className="primary" onClick={install}>再起動して更新</button>
          : kind === "off" && next ? <button type="button" className="primary" onClick={install}>ダウンロードのページを開く</button>
            : kind !== "downloading" && (kind !== "off" || update.zip) && <button type="button" disabled={kind === "checking"} onClick={check}>{kind === "checking" ? "確認しています" : "更新を確認"}</button>}</div>
      {notes && <pre>{notes}</pre>}
    </section>
  );
}
