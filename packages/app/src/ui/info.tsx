/** 情報のエリア。モデルについて見るものを出す。開いても、編集する対象と選択は変わらない。 */
import { bySeverity, collectionLabels, collections, countOf, getCollection, infoFields, isAtLeast, isEdit, itemName, severities, severityLabels } from "@pmxforge/core";
import type { Collection, PmxModel, Severity } from "@pmxforge/core";
import { shakeKinds, shakes } from "@pmxforge/runtime";
import type { ShakeKind } from "@pmxforge/runtime";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { keysOf, withKey } from "../commands.ts";
import {
  attempt, chooseTexture, draftFix, edit, getHistory, insert, issuesOf, moveItems, redo, reloadTextures, reveal, selectTextures, setCheckLevel, setSelection, setShakeKind, setWatching, showPage, stage, testPhysics, undo, useEditor,
} from "../editor.ts";
import type { InfoPage } from "../editor.ts";
import { keyName } from "../keys.ts";
import { infoPages } from "../layout.ts";
import { desktop } from "../server.ts";
import { AreaHeader, Tabs } from "./areas.tsx";
import { ChoiceSelect, EffectInput, fold, IconButton, SearchBox, TextInput, useRows, VirtualList } from "./controls.tsx";
import { Section } from "./section.tsx";

export function InfoArea({ id, page }: { id: string; page: InfoPage }) {
  const model = useEditor((s) => s.model), tabs = <Tabs label="情報" items={infoPages} now={page} onPick={(next) => showPage(next, id)} />;
  if (model && page === "textures") return <TexturesPage model={model} tabs={tabs} />;
  return (
    <>
      <AreaHeader>{tabs}</AreaHeader>
      <div className="area-body">{!model ? <p className="note pad">モデルを開くと、ここに出ます。</p> : page === "check" ? <CheckPage model={model} /> : page === "history" ? <HistoryPage /> : <ModelPage model={model} />}</div>
    </>
  );
}

// ---- テクスチャ ----

function TexturesPage({ model, tabs }: { model: PmxModel; tabs: ReactNode }) {
  const chosen = useEditor((s) => s.textures), missing = useEditor((s) => s.missing), watching = useEditor((s) => s.watching), canWatch = useEditor((s) => s.source?.watch != null);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const { textures } = model, selected = useMemo(() => new Set(chosen), [chosen]);
  const shown = useMemo(() => textures.flatMap((path, i) => (fold(path).includes(fold(query)) ? [i] : [])), [textures, query]);
  const rows = useMemo(() => shown.flatMap((i, k) => (selected.has(i) ? [k] : [])), [shown, selected]);
  const list = useRows(shown, selected, { select: selectTextures, move: (to) => attempt(() => moveItems("textures", chosen, to)) });
  const remove = () => attempt(() => { edit([{ op: "remove", target: "textures", where: { indices: chosen } }], `テクスチャ${chosen.length}個を削除`); selectTextures([]); });
  return (
    <>
      <AreaHeader>{tabs}</AreaHeader>
      <div className="area-body"><div ref={box} className="list-panel">
        <SearchBox label="テクスチャ" value={query} onChange={setQuery} />
        <VirtualList label="テクスチャ" count={shown.length} reveal={rows} {...list} onKeyDown={(e) => {
          // ここで押した削除キーで、編集中の材質や剛体を消さない
          if (keysOf("edit.delete").includes(keyName(e.nativeEvent))) { e.preventDefault(); e.stopPropagation(); if (chosen.length > 0) remove(); } else list.onKeyDown(e);
        }} row={(k) => {
          const i = shown[k], path = textures[i];
          return (
            <div key={i} role="option" aria-selected={selected.has(i)} className={`row ${k % 2 ? "odd" : ""} ${selected.has(i) ? "selected" : ""}`}>
              <span className="index">{i}</span><span className="name" title={path}>{path}</span>{missing.includes(path) && <span className="warning" title="ファイルが見つかりません">見つかりません</span>}
            </div>
          );
        }} />
        <div className="list-tools">
          <IconButton icon="plus" label="追加" onClick={() => {
            // 仮の名前で加え、下の「パス」にすぐ書けるようにする
            attempt(() => insert("textures", ["tex/new.png"], undefined, "テクスチャを追加"));
            requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>('input[aria-label="パス"]')?.select());
          }} />
          <IconButton icon="reset" label="すべて読み直す" onClick={() => attempt(reloadTextures)} />
          <label className="switch" title={canWatch ? "オンの間は、画像のファイルが書き換わるとすぐに反映します" : "ブラウザに直接落としたファイルは、更新を監視できません"}>
            <input type="checkbox" role="switch" checked={watching && canWatch} disabled={!canWatch} onChange={(e) => setWatching(e.target.checked)} />更新を監視
          </label>
          <span className="spacer" />
          <IconButton icon="trash" label={withKey("edit.delete")} disabled={chosen.length === 0} onClick={remove} />
        </div>
        <footer>{chosen.length > 0 ? `${chosen.length} / ${textures.length}個を選択` : `${textures.length}個`}</footer>
        {chosen.length > 0 && <TextureDetail model={model} index={chosen[0]} />}
      </div></div>
    </>
  );
}

const imageFile = /\.(png|jpe?g|bmp|dib|tga|gif|dds|webp|spa|sph)$/i;
function TextureDetail({ model, index }: { model: PmxModel; index: number }) {
  const path = model.textures[index], source = useEditor((s) => s.source), revision = useEditor((s) => s.textureRevision);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<string | null>("読み込み中");
  useEffect(() => {
    let live = true;
    void source?.load(path).then((image) => {
      if (!live) return;
      if (!image) { setSize(null); return; }
      const c = canvas.current!;
      c.width = image.width;
      c.height = image.height;
      c.getContext("2d")!.drawImage(image, 0, 0);
      setSize(`${image.width} × ${image.height}`);
    });
    return () => { live = false; };
  }, [path, source, revision]);
  const users = model.materials.flatMap((m, i) => (m.texture === index || m.sphereTexture === index || (!m.sharedToon && m.toon === index) ? [i] : []));
  return (
    <div className="texture-detail" onDrop={(e) => {
      const [file] = e.dataTransfer.files;
      if (!desktop || !file || !imageFile.test(file.name)) return;
      e.preventDefault();
      e.stopPropagation();
      const dropped = desktop.pathOf(file);
      attempt(() => chooseTexture(index, dropped));
    }}>
      <div className="line"><TextInput label="パス" value={path} onCommit={(p) => attempt(() => edit([{ op: "renameTexture", index, path: p }], "テクスチャのパス"))} />
        {desktop && source?.base && <button type="button" title="モデルのフォルダーの中から画像を選びます。ここに画像を落としても替えられます" onClick={() => attempt(() => chooseTexture(index))}>参照…</button>}</div>
      <div className="texture-preview"><canvas ref={canvas} hidden={size === null || size === "読み込み中"} />{size === null && <p className="warning">ファイルが見つからないか、読めない形式です</p>}</div>
      <div className="line"><span className="note">{size}</span><span className="spacer" />
        <IconButton icon="materials" label="使っている材質を選ぶ" text={`使っている材質（${users.length}）`} disabled={users.length === 0} onClick={() => setSelection("materials", users)} /></div>
    </div>
  );
}

// ---- モデル情報 ----

const names = ["name", "nameEn", "comment", "commentEn"] as const;

function ModelPage({ model }: { model: PmxModel }) {
  const rows: [string, number][] = [["頂点", model.vertices.count], ["面", model.indices.length / 3], ...collections.map((c): [string, number] => [collectionLabels[c], model[c].length])];
  const put = (path: "effect" | "effectShow") => (value: unknown) => attempt(() => edit([{ op: "updateInfo", changes: [{ path, value }] }], infoFields[path].label));
  return (
    <div className="list-panel scroll">
      <Section title="名前とコメント">
        {names.map((path) => [path, infoFields[path]] as const).map(([path, field]) => (
          <div key={path} className="field wide"><span className="label">{field.label}</span><div className="value">
            <TextInput label={field.label} multiline={field.kind === "text" && field.multiline} value={model.info[path]}
              onCommit={(value) => attempt(() => edit([{ op: "updateInfo", changes: [{ path, value }] }], field.label))} />
          </div></div>
        ))}
      </Section>
      <Section title="MMDエフェクト">
        <div className="field wide" title={infoFields.effect.help}><span className="label">{infoFields.effect.label}</span><div className="value"><EffectInput model={model} label={infoFields.effect.label} value={model.info.effect} placeholder="指定なし" onCommit={put("effect")} /></div></div>
        <div className="field" title={infoFields.effectShow.help}><span className="label">{infoFields.effectShow.label}</span><div className="value"><ChoiceSelect label={infoFields.effectShow.label} value={model.info.effectShow} choices={infoFields.effectShow.kind === "choice" ? infoFields.effectShow.choices : []} onChange={put("effectShow")} /></div></div>
        <p className="note">材質ごとの指定は、材質の「MMDエフェクト」で変えます。</p>
      </Section>
      <Section title="内訳">
        <dl className="counts">{rows.map(([l, n]) => <div key={l}><dt>{l}</dt><dd>{n.toLocaleString()}</dd></div>)}</dl>
        <p className="note">PMX {model.header.version.toFixed(1)}、{model.header.encoding === 0 ? "UTF-16" : "UTF-8"}、追加UV {model.header.additionalUvCount}</p>
      </Section>
    </div>
  );
}

// ---- 検証と履歴 ----

/** about: 何についての問題か。AIが取り違えないように番号も書く */
interface Found { readonly severity: Severity; readonly title: string; readonly about: string; readonly message: string; readonly go?: () => void }
const levels: readonly (readonly [Severity, string, string])[] = [
  ["info", "すべて", "お知らせ、警告、エラーをすべて表示"], ["warning", "警告以上", "警告とエラーを表示"], ["error", "エラーのみ", "エラーだけを表示"],
];

function CheckPage({ model }: { model: PmxModel }) {
  const report = useEditor((s) => s.report), missing = useEditor((s) => s.missing), level = useEditor((s) => s.checkLevel), shakeKind = useEditor((s) => s.shakeKind);
  const [testing, setTesting] = useState(false);
  const jump = (target: Collection, index: number) => () => { if (index < 0) return; reveal(target, [index]); if (target !== "textures") stage.viewport.frameSelection(); };
  const structure = useMemo(() => issuesOf(model).toSorted(bySeverity).map(({ severity, target, index, message }): Found => {
    if (target === "geometry") return { severity, message, title: "形状", about: "形状" };
    const title = `${collectionLabels[target]} ${index}「${itemName(target, getCollection(model, target)[index])}」`;
    return { severity, message, title, about: title, go: jump(target, index) };
  }), [model]);
  const physics = (report?.problems ?? []).map(({ severity, target, index, name, message }): Found => ({ severity, message, title: `${collectionLabels[target]}「${name}」`, about: `物理テスト: ${collectionLabels[target]} ${index < 0 ? "" : index}「${name}」`, go: jump(target, index) }));
  const lost = missing.map((path): Found => {
    const index = model.textures.indexOf(path);
    return { severity: "warning", title: path, about: `テクスチャ ${index}「${path}」`, message: "ファイルが見つかりません", go: jump("textures", index) };
  });
  const count = (found: readonly Found[], from: Severity = level) => found.filter((x) => isAtLeast(x.severity, from)).length;
  return (
    <div className="list-panel scroll">
      <div className="levels"><span className="segments" role="group" aria-label="表示する重大度">{levels.map(([key, label, help]) => (
        <button key={key} type="button" className={level === key ? "active" : ""} aria-pressed={level === key} title={help} onClick={() => setCheckLevel(key)}>{label}<small>{count([...physics, ...structure, ...lost], key)}</small></button>
      ))}</span></div>
      <Section title="物理テスト" count={report ? count(physics) : undefined}>
        <p className="note">体を動かしたときの揺れを計算し、暴れ・伸び・剛体のめり込みを探します。見た目だけの突き抜けは分からないので、「揺らす」で確かめてください。</p>
        <div className="field"><span className="label">揺らし方</span><div className="value"><select aria-label="揺らし方" value={shakeKind} title={shakes[shakeKind].help} onChange={(e) => setShakeKind(e.target.value as ShakeKind)}>{shakeKinds.map((kind) => <option key={kind} value={kind}>{shakes[kind].label}</option>)}</select></div></div>
        <button type="button" className="primary" disabled={testing || model.rigidBodies.length === 0} onClick={() => {
          setTesting(true);
          setTimeout(() => attempt(() => testPhysics().finally(() => setTesting(false))), 30);
        }}>{testing ? "計算しています" : "テストする"}</button>
        {report && <>
          <p className={!report.stable ? "bad" : report.settleSeconds !== null ? "good" : "warning"}>{!report.stable ? "発散しました" : report.settleSeconds === null ? "揺れが収まりません" : `安定。${report.settleSeconds}秒で収まりました`}</p>
          <Issues found={physics} level={level} omitted={report.omittedProblems} />
        </>}
      </Section>
      <Section title="構造の検証" count={count(structure)}><Issues found={structure} level={level} /></Section>
      {lost.length > 0 && <Section title="見つからないテクスチャ" count={count(lost)}><Issues found={lost} level={level} /></Section>}
      <Section title="整理">
        <button type="button" onClick={() => attempt(() => edit([{ op: "cleanup", remove: ["vertices", "textures"] }], "未使用の頂点とテクスチャを削除"))}>未使用の頂点とテクスチャを削除</button></Section>
    </div>
  );
}

/** level 以上の重さの問題。隠したものがあれば、その数を添える。omitted は、多すぎて初めから含まれていない数 */
function Issues({ found, level, omitted = 0 }: { found: readonly Found[]; level: Severity; omitted?: number }) {
  const shown = found.filter((x) => isAtLeast(x.severity, level)), most = 300, cut = Math.max(0, shown.length - most) + omitted;
  const canAsk = useEditor((s) => s.connection !== "none"), few = 50;
  const ask = (items: readonly Found[]) => draftFix([...items.slice(0, few).map((x) => `${x.about}: ${x.message}`), ...(items.length > few ? [`ほかに、同じような問題が${items.length - few}件`] : [])]);
  const unseen = severities.filter((s) => !isAtLeast(s, level) && countOf(found, s) > 0).reverse().map((s) => `${severityLabels[s]} ${countOf(found, s)}件`);
  return (
    <>
      {shown.length === 0 && <p className="good">{level === "info" || unseen.length === 0 ? "問題はありません" : level === "warning" ? "エラーと警告はありません" : "エラーはありません"}</p>}
      {canAsk && shown.length > 1 && <button type="button" className="fix-all" title="下の問題をまとめて、AIへの依頼の欄に書きます。送る前に直せます" onClick={() => ask(shown)}>まとめてAIで修正</button>}
      <ul className="issues">{shown.slice(0, most).map((x, i) => (
        <li key={i} className={x.severity} onClick={x.go}>{canAsk && <button type="button" className="fix" title="この問題を直す依頼を、AIへの依頼の欄に書きます。送る前に直せます" onClick={(e) => { e.stopPropagation(); ask([x]); }}>AIで修正</button>}<strong><span className="level">{severityLabels[x.severity]}</span>{x.title}</strong>{x.message}</li>
      ))}</ul>
      {cut > 0 && <p className="note">多いため、残りの{cut}件は省いています</p>}
      {unseen.length > 0 && <p className="note">ほかに{unseen.join("、")}</p>}
    </>
  );
}

function HistoryPage() {
  useEditor((s) => s.steps);
  const { past, future } = getHistory();
  const go = (steps: number, run: () => void) => { for (let i = 0; i < steps; i++) run(); };
  return (
    <div className="list-panel scroll"><ul className="history">
      <li className={past.length === 0 ? "current" : ""} onClick={() => go(past.length, undo)}>開いたとき</li>
      {past.map((h, i) => <li key={`p${i}`} className={`${i === past.length - 1 ? "current" : ""} ${isEdit(h) ? "" : "view-only"}`} onClick={() => go(past.length - 1 - i, undo)}>{h.author === "ai" && <span className="tag ai">AI</span>}{h.label}</li>)}
      {[...future].reverse().map((h, i) => <li key={`f${i}`} className={`future ${isEdit(h) ? "" : "view-only"}`} onClick={() => go(i + 1, redo)}>{h.author === "ai" && <span className="tag ai">AI</span>}{h.label}</li>)}
    </ul></div>
  );
}
