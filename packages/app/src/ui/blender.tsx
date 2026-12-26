/** 「Blenderとつなぐ」。アドオンの入れ方と、今のつながり。 */
import { useEffect, useRef } from "react";
import type { BridgeStatus } from "../bridge.ts";
import { attempt, saveAddon, setBlenderOpen, useEditor } from "../editor.ts";
import { IconButton, useFocusReturn } from "./controls.tsx";

export const describeBlender = (status: BridgeStatus): string => [`${status.objects.length}個のメッシュとつながっています`, ...status.objects.filter((x) => x.problem).map((x, i) => `${i + 1}. ${x.name}: ${x.problem}`)].join("\n");

export function BlenderDialog() {
  return useEditor((s) => s.blenderOpen) && <Body />;
}

function Body() {
  const box = useRef<HTMLDialogElement>(null), status = useEditor((s) => s.blender);
  useFocusReturn(box);
  useEffect(() => { box.current!.showModal(); }, []);
  const troubled = status?.objects.filter((x) => x.problem) ?? [];
  const close = () => setBlenderOpen(false);
  return (
    <dialog ref={box} className="csv-dialog" aria-labelledby="blender-title" onClose={close} onKeyDown={(e) => e.stopPropagation()}>
      <header><h2 id="blender-title">Blenderとつなぐ</h2><IconButton icon="close" label="閉じる" onClick={close} /></header>
      <div className="body">
        <p>Blenderでメッシュを編集すると、開いているモデルにすぐ反映します。受け取るのは、頂点、面、UV、ウェイト、シェイプキーの、つないだ後に変わった分だけです。材質、ボーン、剛体、ジョイントの設定は、そのまま残ります。</p>
        <h3>今のつながり</h3>
        <div role="status">
          <p>{status ? `${status.objects.length}個のメッシュとつながっています` : "つながっていません"}</p>
          {troubled.length > 0 && <ol>{troubled.map((x) => <li key={x.name}>{x.name}: {x.problem}</li>)}</ol>}
        </div>
        <h3>はじめに（1回だけ）</h3>
        <ol>
          <li>「アドオンを保存」を押して、zip ファイルを保存します。</li>
          <li>Blender（4.2 以降）で「編集」→「プリファレンス」→「アドオン」を開き、右上の「∨」→「ディスクからインストール」で、その zip を選びます。</li>
        </ol>
        <h3>つなぐ</h3>
        <ol>
          <li>PMX Forge と Blender で、同じモデルを開きます。Blender では mmd_tools で取り込みます。</li>
          <li>Blender で、編集するメッシュを選びます。アーマチュアを選ぶと、その下のメッシュ全部をつなぎます。</li>
          <li>3Dビューのサイドバー（N キー）の「MMD」タブで、「PMX Forge とつなぐ」を押します。</li>
        </ol>
      </div>
      <footer><button type="button" className="primary" onClick={() => attempt(saveAddon)}>アドオンを保存…</button></footer>
    </dialog>
  );
}
