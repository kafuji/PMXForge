import { useEffect, useMemo, useRef, useState } from "react";
import { allCommands, keysOf, runCommand } from "../commands.ts";
import { setSearchOpen, useEditor } from "../editor.ts";
import { showKey } from "../keys.ts";
import { fold, useFocusReturn } from "./controls.tsx";
import { Icon } from "./icons.tsx";

/** 名前には出てこないが、探すときに打ちそうな言葉 */
const otherWords: Readonly<Record<string, string>> = {
  "file.open": "読み込み ロード インポート 変換 PMX VRM XPS", "file.save": "上書き セーブ", "file.saveAs": "別名 エクスポート 書き出し セーブ",
  "edit.undo": "取り消し アンドゥ", "edit.redo": "リドゥ", "edit.delete": "消す 除去", "edit.duplicate": "コピー", "edit.rename": "リネーム 名前変更",
  "edit.mirror": "ミラー コピー 左右 反転 対称", "edit.addPhysics": "物理 髪 スカート 自動", "edit.merge": "統合 マージ まとめる",
  "transform.translate": "動かす 位置", "transform.rotate": "回す 向き", "transform.scale": "大きさ スケール 拡縮 サイズ",
  "tool.mirror": "対称 反転", "tool.space": "座標 軸", "hide.selected": "非表示 消す", "hide.others": "孤立 分離 ソロ", "hide.none": "再表示 全部",
  "view.projection": "パース 正投影 並行投影 遠近", "view.selected": "寄る ズーム フォーカス", "view.all": "ズーム リセット カメラ", "view.clip": "クリッピング ニア ファー 奥行き", "view.background": "バックグラウンド 色 輪郭線 3Dビュー",
  "shading.mmd": "通常 レンダー シェーダー 表示 元に戻す", "shading.revivr": "レンダー シェーダー 表示 材質タイプ 質感 肌 スキン 発光 エミッション 合成 加算", "shading.texture": "画像 アンリット 陰影なし 表示", "shading.solid": "グレー 灰色 粘土 クレイ MatCap 陰影 表示", "shading.normals": "ノーマル MatCap 向き 表示",
  "shading.zebra": "ゼブラ 反射 MatCap 法線 滑らか 凹凸 表示", "shading.facing": "裏返り 反転 両面 フェイス オリエンテーション 法線 表示", "shading.xray": "X線 半透明 内部 中身 表示", "shading.wireframe": "ワイヤーフレーム 辺 メッシュ 内部 中身 表示", "shading.swap": "切り替え 戻す 表示",
  "show.shadows": "地面影 セルフ影 シャドウ 床 表示", "light.open": "ライト ライティング 照明 照光 明るさ 暗い 夕方 逆光 点光源 スタジオ 影", "light.spin": "ライト 照明 回転 ターンテーブル", "light.compare": "ライト 照明 比較 一覧 画像", "light.reset": "ライト 照明 初期値 リセット",
  "show.wireframe": "ワイヤーフレーム 辺 メッシュ", "show.grid": "グリッド 地面", "physics.play": "プレイ 一時停止", "physics.toggle": "シミュレーション 再生 揺れ", "physics.reset": "リセット",
  "physics.settings": "重力 反復 精度 設定", "physics.test": "シミュレーション 検査 暴れ", "motion.open": "ダンス アニメーション 読み込み", "motion.toggle": "ポーズ アニメーション",
  "tab.materials": "マテリアル 色", "tab.bones": "骨", "tab.rigidBodies": "物理 リジッドボディ 当たり判定 コライダー", "tab.joints": "物理 拘束 ばね", "tab.morphs": "表情 シェイプキー", "tab.displayFrames": "グループ 枠",
  "tab.textures": "画像", "tab.check": "エラー 警告 チェック 点検", "tab.history": "ヒストリー", "texture.reload": "画像 更新 リロード", "texture.watch": "画像 自動 リロード",
  "edit.copy": "PMX Editor CSV クリップボード", "edit.copyFields": "PMX Editor CSV 一部", "edit.paste": "ペースト PMX Editor CSV", "edit.pasteNew": "ペースト PMX Editor CSV 複製", "file.importCsv": "インポート PMX Editor", "file.exportCsv": "エクスポート PMX Editor",
  "run.standard/check-bones": "プラグイン チェッカー 修復 名前 親 検査", "run.standard/add-bones": "プラグイン 上半身2 腕捩 手捩 グルーブ 腰 足D 足先EX 肩P 調整用",
  "run.standard/move-parts": "移動 回転 拡大縮小 位置 大きさ 材質 髪 服 アクセサリー", "run.standard/mirror-parts": "ミラー 左右 反転 対称 材質 複製", "run.standard/duplicate-parts": "コピー 裏地 厚み 重ねる 部品", "run.standard/split-material": "分割 分離 左右 島 ばらす",
  "run.standard/merge-same": "統合 結合 マージ 軽量化 材質数", "run.standard/remove-parts": "消す 除去 不要 整理 クリーンアップ ボーン 剛体",
  "run.standard/split-morphs": "プラグイン まばたき ウィンク 分割 表情", "run.standard/swap-head": "首 すげ替え 差し替え 移植 改造 顔", "run.standard/take-parts": "移植 髪 服 衣装 着せ替え 改造 アクセサリー", "run.standard/tidy-frames": "プラグイン 登録 整理 並べ替え", "app.plugins": "追加 アドオン 拡張", "app.skills": "手順書 SKILL.md 追加 変換後の後始末 揺れの診断と修正 頭や服の移植 配布前の点検",
  "app.blender": "ブリッジ アドオン メッシュ 連携 接続 blender",
  "app.about": "バージョン ライセンス 情報", "app.update": "アップデート 新しい版", "app.report": "バグ 不具合 要望", "app.readme": "ヘルプ マニュアル 説明",
  "app.preferences": "設定 オプション", "app.keymap": "ショートカット キーボード", "app.theme": "ダーク ライト テーマ 配色", "app.scaleUp": "文字 拡大", "app.scaleDown": "文字 縮小", "panel.reset": "ウィンドウ 配置 元に戻す",
};

/** すべての操作を名前で探して実行する（F3）。ショートカットの一覧も兼ねる。 */
export function CommandSearch() {
  return useEditor((s) => s.searchOpen) && <Body />;
}

function Body() {
  const box = useRef<HTMLDialogElement>(null), list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState(""), [at, setAt] = useState(0);
  useFocusReturn(box);
  useEffect(() => { box.current?.showModal(); }, []);
  const found = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    return allCommands().filter((c) => (query === "" ? !c.hidden : true) && words.every((w) => fold(`${c.label} ${otherWords[c.id] ?? ""} ${keysOf(c.id).map(showKey).join(" ")}`).includes(w)));
  }, [query]);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  const run = (i: number) => {
    const c = found[i];
    if (!c || c.enabled?.() === false) return;
    setSearchOpen(false);
    // 入力欄が消えて、キー操作が画面に戻ってから実行する
    setTimeout(() => runCommand(c));
  };
  return (
    <dialog ref={box} className="search-dialog" onClose={() => setSearchOpen(false)} onPointerDown={(e) => { if (e.target === box.current) setSearchOpen(false); }} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.nativeEvent.isComposing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, Math.min(found.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))); }
      if (e.key === "Enter") { e.preventDefault(); run(at); }
    }}>
      <div className="search"><Icon name="search" size={15} /><input autoFocus placeholder="操作を検索" aria-label="操作を検索" value={query} onChange={(e) => { setQuery(e.target.value); setAt(0); }} /></div>
      <ul ref={list} role="listbox" aria-label="操作">
        {found.map((c, i) => (
          <li key={c.id} role="option" aria-selected={i === at} aria-disabled={c.enabled?.() === false} className={i === at ? "current" : ""} onPointerMove={() => setAt(i)} onClick={() => run(i)}>
            {c.icon ? <Icon name={c.icon} size={14} /> : <span className="no-icon" />}<span className="name">{c.label}</span>{keysOf(c.id).slice(0, 2).map((k) => <kbd key={k}>{showKey(k)}</kbd>)}
          </li>
        ))}
        {found.length === 0 && <li className="note">当てはまる操作はありません</li>}
      </ul>
    </dialog>
  );
}
