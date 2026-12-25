/** プラグインの追加、オンとオフ、削除。環境設定の中に出す。 */
import { repository } from "@pmxforge/core";
import { useRef } from "react";
import { attempt, toast, useEditor } from "../editor.ts";
import { installPlugin, loadPlugins, pluginFolder, setPluginOn, uninstallPlugin } from "../plugins.ts";
import { desktop, serverAvailable } from "../server.ts";
import { IconButton, Toggle } from "./controls.tsx";

export function PluginPane() {
  const plugins = useEditor((s) => s.plugins), file = useRef<HTMLInputElement>(null);
  return (
    <div className="pane">
      <p className="note">使える道具は、「プラグイン」メニューと、操作の検索から開けます。加えたプラグインは、通信もファイルの読み書きもできない囲いの中で動き、変えられるのは開いているモデルだけです。</p>
      <ul className="plugin-list">{plugins.map((p) => (
        <li key={p.file ?? ""}>
          <div className="head">
            <strong>{p.info?.name ?? p.file}</strong>{p.info?.version && <span className="note">{p.info.version}</span>}<span className="spacer" />
            {p.file !== null && <><Toggle label={p.on ? "オン" : "オフ"} value={p.on} onChange={(on) => attempt(() => setPluginOn(p.file!, on))} /><IconButton icon="trash" label="削除" onClick={() => attempt(() => uninstallPlugin(p))} /></>}
          </div>
          {p.info?.description && <p>{p.info.description}</p>}
          {p.info && <p className="note">{p.info.tools.map((t) => t.label).join("、")}</p>}
          {(p.info?.author || (p.file && p.info)) && <p className="note">{[p.info?.author && `作者: ${p.info.author}`, p.file].filter(Boolean).join("　")}</p>}
          {p.error && <p className="bad">{p.error}</p>}
        </li>
      ))}</ul>
      {serverAvailable ? <>
        <input ref={file} type="file" accept=".js" hidden onChange={(e) => {
          const [chosen] = e.target.files ?? [];
          e.target.value = "";
          if (chosen) attempt(async () => installPlugin(chosen.name, await chosen.text()));
        }} />
        <div className="actions start">
          <button type="button" onClick={() => file.current!.click()}>ファイルから加える…</button>
          {desktop && <button type="button" onClick={() => attempt(() => desktop!.openPluginFolder())}>フォルダーを開く</button>}
          <button type="button" onClick={() => attempt(async () => { await loadPlugins(); toast("プラグインを読み直しました"); })}>読み直す</button>
          <button type="button" onClick={() => { window.open(`${repository}/blob/main/docs/plugins.md`, "_blank", "noopener"); }}>作り方</button>
        </div>
        {pluginFolder && <p className="note">置き場所: {pluginFolder}</p>}
      </> : <p className="note">プラグインを加えるには、アプリかコマンドから開いてください。</p>}
    </div>
  );
}
