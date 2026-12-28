import { collectionLabels, getCollection, isMirrorTarget, itemFields, itemName, mirrorName, readPath, sidePairs } from "@pmxforge/core";
import type { Change, Field, PmxBone, PmxDisplayFrame, PmxModel, PmxMorph } from "@pmxforge/core";
import { useState } from "react";
import type { ReactNode } from "react";
import { attempt, edit, editSelection, endEdit, reveal, setSelection, setShadingModel, setTab, useEditor } from "../editor.ts";
import type { EditTarget, Selection } from "../editor.ts";
import { partsOf } from "../selection.ts";
import { copyItems, pasteFields } from "../csv.ts";
import { assignImage, browseImage } from "../textures.ts";
import type { TextureSlot } from "../textures.ts";
import { gradientCommands, renamed } from "../tools.ts";
import type { Renaming } from "../tools.ts";
import { command, runCommand, withKey } from "../commands.ts";
import { ChoiceSelect, ColorInput, EffectInput, groupStyles, IconButton, modeStyles, Popover, RefPicker, Select, TextInput, Toggle } from "./controls.tsx";
import { Icon } from "./icons.tsx";
import { NumberInput, parseNumber, showNumber } from "./number.tsx";
import type { NumberAction } from "./number.tsx";
import { useImageDrop } from "./image-drop.tsx";
import { Section } from "./section.tsx";
import { BoneExtras, FrameItems, MorphOffsets, morphTypeName } from "./structs.tsx";

function common<T>(items: readonly T[], read: (item: T) => unknown): any {
  const first = read(items[0]);
  return items.every((x) => Object.is(read(x), first)) ? first : null;
}

const axes = ["X", "Y", "Z", "W"], channels = ["R", "G", "B", "A"];

/** 選んだ要素の項目を、まとめて編集する。 */
export function Inspector({ model }: { model: PmxModel }) {
  const selection = useEditor((s) => s.selection);
  if (!selection || selection.indices.length === 0) {
    return <aside className="inspector empty"><p>一覧か画面で選ぶと、ここで編集できます。</p><p className="note">Ctrl・Shiftで複数を選ぶと、まとめて変更できます。数値欄はドラッグで複数を選んで、まとめて入力できます。<kbd>*1.2</kbd> <kbd>+=0.1</kbd> のような式も使えます。</p></aside>;
  }
  return <ItemInspector model={model} selection={selection} />;
}

function ItemInspector({ model, selection }: { model: PmxModel; selection: Selection }) {
  const { target, indices } = selection;
  const items = indices.map((i) => getCollection(model, target)[i]) as unknown as Record<string, unknown>[];
  const fields = itemFields[target];
  const groups = new Map<string, [string, Field][]>();
  for (const entry of Object.entries(fields)) {
    if (entry[1].kind === "struct" || idle(entry[0], items)) continue;
    const name = entry[1].group ?? "その他";
    groups.set(name, [...(groups.get(name) ?? []), entry]);
  }
  const change = (c: Change, label: string, live: boolean) => attempt(() => editSelection([c], label, live ? `${target}.${c.path}` : undefined));
  const single = items.length === 1 ? items[0] : null;
  const commit = (path: string, value: unknown, live = false) => change({ path, value }, itemFields[target][path].label, live);
  const title = single ? itemName(target, single as never) || "（名前なし）" : `${items.length}個を選択中`;

  return (
    <aside className="inspector">
      <header><span className="kind">{collectionLabels[target]}{single && ` ${indices[0]}`}</span><h2 title={title}>{title}</h2></header>
      <Together selection={selection} />
      <MirrorNote model={model} selection={selection} />
      <Actions target={target} />
      {[...groups].map(([name, entries]) => (
        <Section key={name} title={name} tools={name === "質感" || name === "発光・合成" || name === "MMDエフェクト" ? undefined : <span className="group-tools">
              <IconButton icon="copy" label={`「${name}」の値をコピー`} disabled={!single} onClick={() => attempt(() => copyItems(target, indices, { name: false, fields: copied(entries) }))} />
              <IconButton icon="paste" label={`コピーした「${name}」の値を、選んでいるすべてに貼り付け`} onClick={() => attempt(() => pasteFields(target, copied(entries), name))} />
            </span>}>
          {target === "materials" && name === "テクスチャ"
            ? entries.map(([key, field]) => key === "texture" || key === "sphereTexture" || key === "toon" ? <TextureField key={key} {...{ model, indices, items, field, change }} slot={key} /> : <FieldRow key={key} {...{ model, target, indices, items, path: key, field, change }} />)
            : entries.map(([key, field]) => <FieldRow key={key} {...{ model, target, indices, items, path: key, field, change }} />)}
          {(name === "質感" ? items.some((x) => x.surface) : name === "発光・合成" && items.some((x) => x.emission || x.blend)) && <ShadingNote />}
        </Section>
      ))}
      {single && target === "bones" && <BoneExtras model={model} item={single as unknown as PmxBone} commit={commit} end={endEdit} />}
      {single && target === "morphs" && <MorphOffsets model={model} item={single as unknown as PmxMorph} index={indices[0]} commit={commit} end={endEdit} />}
      {single && target === "displayFrames" && <FrameItems key={indices[0]} model={model} item={single as unknown as PmxDisplayFrame} commit={commit} end={endEdit} />}
      {!single && (target === "bones" || target === "morphs" || target === "displayFrames") && <p className="note pad">IKやモーフの中身は、1つだけ選ぶと編集できます。</p>}
      {single && target === "morphs" && <p className="note pad">種類: {morphTypeName(single.type as number)}</p>}
    </aside>
  );
}

/** MMD の表示では、指定しても見た目が変わらないことを知らせる */
function ShadingNote() {
  const mmd = useEditor((s) => s.shadingModel === "mmd");
  return mmd && <div className="shading-note"><p className="note">MMD の表示では見えません。</p><button type="button" onClick={() => setShadingModel("revivr")}>RevivR の表示にする</button></div>;
}

/** 元になる指定がなく、変えても意味のない項目か */
const idle = (path: string, items: readonly Record<string, unknown>[]) =>
  (path === "surfaceStrength" ? items.every((x) => x.surface === "") : (path === "emissionColor" || path === "emissionIntensity") && items.every((x) => x.emission === false));

/** まとまりごとのコピーで写す項目。名前は、要素を見分けるものなので写さない */
const copied = (entries: readonly [string, Field][]) => entries.map(([path]) => path).filter((path) => path !== "name" && path !== "nameEn");

interface RowProps {
  model: PmxModel;
  target: EditTarget;
  indices: readonly number[];
  items: readonly Record<string, unknown>[];
  path: string;
  field: Field;
  change: (c: Change, label: string, live: boolean) => void;
}

function FieldRow({ model, target, indices, items, path, field, change }: RowProps) {
  const fields = itemFields[target];
  const read = (p: string) => common(items, (x) => readPath(x, fields, p));
  const put = (p: string, label = field.label) => (c: NumberAction, live: boolean) => change({ path: p, ...c }, label, live);
  let body: ReactNode, wide = false;
  switch (field.kind) {
    case "text":
      wide = field.multiline ?? false;
      if (indices.length > 1 && (path === "name" || path === "nameEn")) { body = <RenameMany {...{ target, indices, items, path, field }} />; break; }
      if (path === "effect") { wide = true; body = <EffectInput model={model} label={field.label} value={read(path)} placeholder={model.info.effect === "" ? "指定なし" : `モデル全体に従う（${model.info.effect}）`} onCommit={(value) => change({ path, value }, field.label, false)} />; break; }
      body = <TextInput label={field.label} multiline={field.multiline} value={read(path)} onCommit={(value) => change({ path, value }, field.label, false)} />;
      break;
    case "float":
      body = <NumberInput label={field.label} value={read(path)} step={field.step} min={field.min} max={field.max} onChange={put(path)} onEnd={endEdit} />;
      break;
    case "int":
      if (path === "collisionMask") { wide = true; body = <MaskInput value={read(path)} indices={indices} items={items} change={change} />; break; }
      if (path === "group") {
        wide = true;
        body = <span className="mask">{groupStyles.map((style, i) => (
          <button key={i} type="button" style={style} title={`グループ ${i + 1}にする`} className={read(path) === i ? "active" : items.some((x) => x.group === i) ? "mixed" : ""} aria-pressed={read(path) === i}
            onClick={() => change({ path, value: i }, field.label, false)}>{i + 1}</button>
        ))}</span>;
        break;
      }
      body = <NumberInput label={field.label} integer step={1} value={read(path)} min={field.min} max={field.max} onChange={put(path)} onEnd={endEdit} />;
      break;
    case "vec":
      body = <span className="vector">{axes.slice(0, field.size).map((axis, i) => (
        <NumberInput key={axis} prefix={axis} label={`${field.label} ${axis}`} value={read(`${path}.${i}`)} step={field.step} min={field.min} max={field.max} angle={field.angle} onChange={put(`${path}.${i}`, `${field.label} ${axis}`)} onEnd={endEdit} />
      ))}</span>;
      break;
    case "color": {
      const rgb = [0, 1, 2].map((i) => read(`${path}.${i}`) as number | null);
      body = <span className="color">
        <ColorInput label={`${field.label}を選ぶ`} value={rgb.every((v) => v !== null) ? rgb as number[] : null} onEnd={endEdit} onChange={(c, live) => {
          // アルファは要素ごとに違ってよいので、RGBだけを変える。
          attempt(() => editSelection(c.map((value, i) => ({ path: `${path}.${i}`, value })), field.label, live ? `${target}.${path}` : undefined));
        }} />
        {channels.slice(0, field.size).map((ch, i) => <NumberInput key={ch} prefix={ch} label={`${field.label} ${ch}`} value={read(`${path}.${i}`)} step={0.01} onChange={put(`${path}.${i}`, `${field.label} ${ch}`)} onEnd={endEdit} />)}
      </span>;
      break;
    }
    case "bool":
      body = <Toggle label={read(path) ? "オン" : read(path) === null ? "混在" : "オフ"} value={read(path)} onChange={(value) => change({ path, value }, field.label, false)} />;
      break;
    case "enum":
      body = <Select label={field.label} value={read(path)} options={field.options} onChange={(value) => change({ path, value }, field.label, false)} />;
      if (target === "rigidBodies" && path === "mode") body = <span className="mode-field" style={modeStyles[read(path) as number]}>{body}</span>;
      break;
    case "choice":
      body = <ChoiceSelect label={field.label} value={read(path)} choices={field.choices} onChange={(value) => change({ path, value }, field.label, false)} />;
      break;
    case "flags":
      wide = true;
      // 2.1だけの項目は、2.0のモデルでは出さない。
      body = <span className="chips">{Object.entries(field.bits).filter(([, [, label]]) => model.header.version > 2 || !label.includes("2.1")).map(([key, [, label]]) => (
        <Toggle key={key} label={label} value={read(`${path}.${key}`)} onChange={(value) => change({ path: `${path}.${key}`, value }, label, false)} />
      ))}</span>;
      break;
    case "ref":
      body = <RefPicker model={model} to={field.to} label={field.label} value={read(path)} onChange={(value) => change({ path, value }, field.label, false)}
        onJump={(i) => reveal(field.to, [i])} />;
      break;
    default: return null;
  }
  const numeric = field.kind === "float" || field.kind === "vec";
  return (
    <div className={`field ${wide ? "wide" : ""} kind-${field.kind}`} title={field.help}>
      {field.kind !== "flags" && <span className="label">{field.label}{numeric && indices.length >= 3 && <GradientButton {...{ target, indices, items, path, field }} />}</span>}
      <div className="value">{body}</div>
    </div>
  );
}

function MaskInput({ value, indices, items, change }: Pick<RowProps, "indices" | "items" | "change"> & { value: number | null }) {
  const toggleBit = (bit: number, on: boolean) => edit(indices.map((index, k) => {
    const mask = items[k].collisionMask as number;
    return {
      op: "update", target: "rigidBodies", where: { indices: [index] },
      changes: [{ path: "collisionMask", value: on ? mask | (1 << bit) : mask & ~(1 << bit) }],
    };
  }), "衝突するグループ");
  return (
    <span className="mask">
      {Array.from({ length: 16 }, (_, i) => {
        const on = common(items, (x) => ((x.collisionMask as number) & (1 << i)) !== 0) as boolean | null;
        return <button key={i} type="button" style={groupStyles[i]} title={`グループ ${i + 1}と${on ? "衝突する" : "衝突しない"}`} className={on ? "active" : on === null ? "mixed" : ""} aria-pressed={on ?? "mixed"} onClick={() => {
          if (value !== null) { change({ path: "collisionMask", value: on ? value & ~(1 << i) : value | (1 << i) }, "衝突するグループ", false); return; }
          // 値が揃っていないときは、押したビットだけを要素ごとに変える。
          attempt(() => toggleBit(i, !on));
        }}>{i + 1}</button>;
      })}
    </span>
  );
}

/** テクスチャ、スフィア、トゥーンの欄。一覧から選ぶほか、画像のファイルを選ぶか、欄に落として替えられる */
function TextureField({ model, indices, items, slot, field, change }: Pick<RowProps, "model" | "indices" | "items" | "field" | "change"> & { slot: TextureSlot }) {
  const value = common(items, (x) => x[slot]) as number | null, shared = slot === "toon" ? common(items, (x) => x.sharedToon) as boolean | null : false;
  const { over, drop } = useImageDrop(([image]) => assignImage(indices, slot, image));
  const put = (v: number) => change({ path: slot, value: v }, field.label, false);
  return (
    <div {...drop} className={`field image-drop ${over ? "over" : ""}`} title="画像のファイルをここに落としても替えられます"><span className="label">{field.label}</span><div className="value">
      {shared === null ? <span className="note">共有の指定が混在しています</span> : shared
        ? <select aria-label="共有トゥーン" value={value ?? ""} onChange={(e) => put(Number(e.target.value))}>
            {value === null && <option value="">混在</option>}{Array.from({ length: 10 }, (_, i) => <option key={i} value={i}>toon{String(i + 1).padStart(2, "0")}</option>)}
          </select>
        : <RefPicker model={model} to="textures" label={field.label} value={value} onChange={put} onJump={(i) => reveal("textures", [i])} />}
      <button type="button" className="browse" aria-label={`${field.label}の画像のファイルを選ぶ`} title="画像のファイルを選びます。モデルのフォルダーの外の画像は、中にコピーして使います" onClick={() => attempt(() => browseImage(indices, slot))}>参照…</button>
    </div></div>
  );
}

/** 選んだ順に、根元から先端へ値を少しずつ変える。 */
function GradientButton({ target, indices, items, path, field }: Omit<RowProps, "model" | "change">) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [axis, setAxis] = useState(0), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const angle = field.kind === "vec" && field.angle;
  const full = field.kind === "vec" ? `${path}.${axis}` : path;
  const read = (item: Record<string, unknown>, p: string) => readPath(item, itemFields[target], p) as number;
  const load = (p: string) => { setFrom(showNumber(read(items[0], p), angle)); setTo(showNumber(read(items.at(-1)!, p), angle)); };
  const apply = () => attempt(() => {
    const a = parseNumber(from, angle), b = parseNumber(to, angle);
    if (a?.action !== "set" || b?.action !== "set") throw new Error("最初と最後の値を数値で入力してください");
    edit(gradientCommands(target, indices, full, a.value, b.value), `${field.label}を段階的に変更`);
    setAnchor(null);
  });
  return (
    <>
      <IconButton icon="gradient" className="tiny" label="段階的に変える" onClick={(e) => { load(full); setAnchor(anchor ? null : e.currentTarget as HTMLElement); }} />
      {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={250}>
        <div className="gradient">
          <strong>{field.label}を段階的に変える</strong>
          {field.kind === "vec" && <Select label="軸" value={axis} options={axes.slice(0, field.size).map((a, i) => [i, a] as const)} onChange={(i) => { setAxis(i); load(`${path}.${i}`); }} />}
          <label><span title={itemName(target, items[0] as never)}>最初: {itemName(target, items[0] as never)}</span><input value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label><span title={itemName(target, items.at(-1) as never)}>最後: {itemName(target, items.at(-1) as never)}</span><input value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} /></label>
          <button type="button" className="primary" onClick={apply}>{indices.length}個に適用</button>
        </div>
      </Popover>}
    </>
  );
}

/** 複数の名前をまとめて変える。同じ名前がいくつもできないよう、置き換え、付け足し、連番で変える。 */
function RenameMany({ target, indices, items, path, field }: Omit<RowProps, "model" | "change">) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null), [rule, setRule] = useState<Renaming>(noChange);
  const now = items.map((x) => x[path] as string), next = renamed(now, rule), changed = next.flatMap((name, k) => (name === now[k] ? [] : [k]));
  const input = (key: keyof Renaming, label: string, disabled = false) => (
    <label><span>{label}</span><input autoFocus={key === "find"} value={rule[key]} disabled={disabled} onChange={(e) => setRule({ ...rule, [key]: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) apply(); }} /></label>
  );
  const apply = () => attempt(() => {
    if (changed.length === 0) return;
    edit(changed.map((k) => ({ op: "update", target, where: { indices: [indices[k]] }, changes: [{ path, value: next[k] }] })), `${collectionLabels[target]}${changed.length}個の${field.label}を変更`);
    setAnchor(null);
  });
  return (
    <>
      <button type="button" className="rename" aria-label={field.label} title="置き換え、付け足し、連番で、まとめて変えます" onClick={(e) => { setRule(noChange); setAnchor(anchor ? null : e.currentTarget); }}>{common(items, (x) => x[path]) ?? "混在"}<small>まとめて変える…</small></button>
      {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={300}>
        <div className="gradient rename-many">
          <strong>{indices.length}個の{field.label}をまとめて変える</strong>
          {input("find", "この文字を", rule.name !== "")}{input("replace", "この文字に", rule.name !== "")}{input("before", "前に付ける")}{input("after", "後ろに付ける")}{input("name", "新しい名前")}
          <p className="note">「#」は連番になります（髪# は 髪1、髪## は 髪01）。「新しい名前」を書くと、今の名前は使いません。</p>
          <ul>{now.slice(0, 4).map((name, k) => <li key={k}><span>{name || "（空）"}</span><Icon name="right" size={11} /><b>{next[k] || "（空）"}</b></li>)}</ul>
          <button type="button" className="primary" disabled={changed.length === 0} onClick={apply}>{changed.length}個を変える</button>
        </div>
      </Popover>}
    </>
  );
}
const noChange: Renaming = { name: "", find: "", replace: "", before: "", after: "" };

/** 一緒に選んでいるほかの種類。押すと、その種類を一覧とプロパティに出す */
function Together({ selection }: { selection: Selection }) {
  const [, ...others] = partsOf(selection);
  if (others.length === 0) return null;
  return <div className="mirror-note"><span>一緒に選択中: {others.map(([target, { length }], i) => <span key={target}>{i > 0 && "、"}<button type="button" className="link" title={`選択はそのままで、${collectionLabels[target]}の値を出す`} onClick={() => setTab(target)}>{collectionLabels[target]}{length}個</button></span>)}</span></div>;
}

/** ミラー編集のときに、一緒に変わる相手を知らせる */
function MirrorNote({ model, selection: { target, indices } }: { model: PmxModel; selection: Selection }) {
  const mirror = useEditor((s) => s.mirror);
  if (!mirror || !isMirrorTarget(target)) return null;
  const items = model[target], pairs = sidePairs(model, target), others = [...new Set(indices.map((i) => pairs[i]).filter((i) => i >= 0))];
  const alone = indices.filter((i) => pairs[i] < 0 && mirrorName(items[i].name) !== null);
  return (
    <div className="mirror-note"><Icon name="mirror" size={13} />
      {others.length > 0 ? <span>反対側 <button type="button" className="link" title="反対側を選ぶ" onClick={() => setSelection(target, others)}>{others.length === 1 ? items[others[0]].name : `${others.length}個`}</button> も同時に変わります</span>
        : alone.length === 0 && <span>名前に左右がないため、反対側はありません</span>}
      {alone.length > 0 && <span className="warning">{alone.length === 1 ? `「${mirrorName(items[alone[0]].name)}」がありません` : `${alone.length}個は、反対側がありません`}</span>}
    </div>
  );
}

/** 項目欄の上に出す、選んだものに合わせた操作 */
const actions: Partial<Record<EditTarget, readonly [string, string][]>> = {
  materials: [["run.standard/move-parts", "動かす"], ["run.standard/mirror-parts", "反対側へコピー"], ["run.standard/split-material", "分ける"], ["run.standard/remove-parts", "削除して掃除"]],
  rigidBodies: [["select.related", "関連も選ぶ"], ["select.linked", "つながりを選択"], ["select.joints", "ジョイントへ"], ["edit.connect", "ジョイントでつなぐ"], ["edit.mirror", "反対側へ写す"]],
  joints: [["select.related", "関連も選ぶ"], ["select.bodies", "剛体へ"], ["edit.mirror", "反対側へ写す"]],
  bones: [["select.related", "関連も選ぶ"], ["select.bodies", "剛体へ"], ["edit.addPhysics", "揺れものにする"], ["edit.mirror", "反対側へ写す"]],
  morphs: [["run.standard/split-morphs", "左右に分ける"]],
};
function Actions({ target }: { target: EditTarget }) {
  const list = actions[target];
  return list ? <div className="actions">{list.map(([id, text]) => <IconButton key={id} icon={command(id).icon!} label={withKey(id)} text={text} disabled={command(id).enabled?.() === false} onClick={() => runCommand(command(id))} />)}</div> : null;
}
