import { BoneFlag, collectionLabels, getCollection, itemName, surfaceChoices } from "@pmxforge/core";
import type { PmxBone, PmxMaterial, PmxModel, PmxMorph, PmxRigidBody } from "@pmxforge/core";
import { boneKinds, themes } from "@pmxforge/render";
import type { BoneKind } from "@pmxforge/render";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  attempt, canHide, getState, insert, mirroredItems, moveItems, resetMorphs, setHidden, setMorphOpen, setMorphWeight, setSelection, setTab, stage, useEditor, visibleOf,
} from "../editor.ts";
import type { EditTarget } from "../editor.ts";
import { command, duplicateSelected, removeSelected, runCommand, withKey } from "../commands.ts";
import { editTargets } from "../layout.ts";
import { chosenOf } from "../selection.ts";
import { AreaHeader, Tabs } from "./areas.tsx";
import { fold, groupStyles, IconButton, modeStyles, Popover, SearchBox, toHex, useRows, VirtualList } from "./controls.tsx";
import { newItem } from "../tools.ts";
import { showNumber } from "./number.tsx";
import { Icon } from "./icons.tsx";
import { MenuList } from "./menus.tsx";
import type { MenuItem, Point } from "./menus.tsx";
import { Weight } from "./number.tsx";
import { morphTypeName } from "./structs.tsx";

/** 一覧のパネル。上のタブで対象を切り替える。 */
export function ListArea({ id, target }: { id: string; target: EditTarget }) {
  const model = useEditor((s) => s.model), selection = useEditor((s) => s.selection);
  const tabs = <Tabs label="編集する対象" items={editTargets} now={target} chosen={(tab) => chosenOf(selection, tab).length} onPick={(tab) => setTab(tab, id)} />;
  // 対象ごとに作り直し、検索の文字と、範囲選択の始まりを引き継がない
  if (model) return <ListPanel key={target} model={model} target={target} tabs={tabs} />;
  return <><AreaHeader>{tabs}</AreaHeader><div className="area-body"><p className="note pad">モデルを開くと、ここに一覧が出ます。</p></div></>;
}

function ListPanel({ model, target, tabs }: { model: PmxModel; target: EditTarget; tabs: ReactNode }) {
  const selection = useEditor((s) => s.selection), hidden = useEditor((s) => (canHide(target) ? s.hidden[target] : null)), mirror = useEditor((s) => s.mirror);
  const weights = useEditor((s) => s.morphWeights);
  const [query, setQuery] = useState(""), [menu, setMenu] = useState<Point | null>(null);
  const items = getCollection(model, target);
  const selected = useMemo(() => new Set(selection?.target === target ? selection.indices : []), [selection, target]);
  const mirrored = useMemo(() => new Set(selection?.target === target ? mirroredItems({ ...getState(), model, selection, mirror }) : []), [model, selection, target, mirror]);
  const kinds = useMemo(() => (target === "bones" ? boneKinds(model) : null), [target, model.bones, model.rigidBodies]);
  const unseen = hidden ? [...selected].filter((i) => hidden.has(i)).length : 0;
  const shown = useMemo(() => {
    const q = fold(query);
    return items.flatMap((x, i) => (q === "" || fold(itemName(target, x)).includes(q) || fold((x as { nameEn: string }).nameEn).includes(q) ? [i] : []));
  }, [items, target, query]);
  const reveal = useMemo(() => shown.flatMap((i, k) => (selected.has(i) ? [k] : [])), [shown, selected]);
  // 加えたものや、3Dビューで選んだものが、検索で隠れたままにならないようにする
  useEffect(() => { if (selected.size > 0 && reveal.length === 0) setQuery(""); }, [selected]);
  const ordered = useMemo(() => [...selected].sort((a, b) => a - b), [selected]);
  const list = useRows(shown, selected, { select: (indices, extend) => setSelection(target, indices, extend && selection?.target === target ? selection.also : undefined), all: () => visibleOf(target, shown), move: (to) => attempt(() => moveItems(target, ordered, to)) });

  return (
    <>
      <AreaHeader>{tabs}</AreaHeader>
      <div className="area-body"><div className="list-panel" onContextMenu={(e) => {
        const from = e.target as HTMLElement, row = from.closest<HTMLElement>("[data-item]"), item = Number(row?.dataset.item);
        if (from.closest("input") || !from.closest(".virtual")) return;
        e.preventDefault();
        if (row && !selected.has(item)) setSelection(target, [item]);
        setMenu({ x: e.clientX, y: e.clientY });
      }}>
      <SearchBox label={collectionLabels[target]} value={query} onChange={setQuery} />
      <VirtualList label={collectionLabels[target]} count={shown.length} reveal={reveal} {...list} row={(k) => {
        const i = shown[k], item = items[i], name = itemName(target, item);
        return (
          <div key={i} data-item={i} role="option" aria-selected={selected.has(i)} className={`row ${k % 2 ? "odd" : ""} ${selected.has(i) ? "selected" : ""} ${mirrored.has(i) ? "mirrored" : ""} ${hidden?.has(i) ? "hidden-item" : ""}`}
            onDoubleClick={() => stage.viewport.frameSelection()}>
            <span className="index">{i}</span>
            {kinds ? <BoneMark kind={kinds[i]} bone={item as PmxBone} /> : <Mark target={target} item={item} />}
            <span className="name" title={name}>{name || "（名前なし）"}</span>
            {target === "materials" && <><LightTag {...item as PmxMaterial} /><SurfaceTag {...item as PmxMaterial} /><EffectTag {...item as PmxMaterial} /></>}
            {canHide(target) && hidden && <button type="button" className="eye" title={hidden.has(i) ? "表示する" : "隠す（Altで、これだけ表示）"} aria-label="表示の切り替え" onClick={(e) => {
              e.stopPropagation();
              if (e.altKey) { setHidden(target, hidden.size === items.length - 1 && !hidden.has(i) ? [] : [...items.keys()].filter((x) => x !== i)); return; }
              const next = new Set(hidden), group = selected.has(i) ? selected : [i];
              for (const x of group) if (hidden.has(i)) next.delete(x); else next.add(x);
              setHidden(target, next);
            }}><Icon name={hidden.has(i) ? "eyeOff" : "eye"} size={13} /></button>}
            {target === "morphs" && <Weight label={`${name}の強さ`} value={weights[name] ?? 0} onChange={(w) => setMorphWeight(i, name, w)} />}
          </div>
        );
      }} />
      <ListTools model={model} target={target} selected={ordered} />
      <footer>{selected.size > 0 ? `${selected.size} / ${items.length}個を選択${mirrored.size > 0 ? `（反対側 ${mirrored.size}個）` : ""}${unseen > 0 ? `（うち${unseen}個は隠れています）` : ""}` : `${items.length}個`}{canHide(target) && hidden && hidden.size > 0 && <button type="button" className="link" onClick={() => setHidden(target, [])}>隠した{hidden.size}個を表示</button>}
        {target === "morphs" && Object.values(weights).some((w) => w > 0) && <><button type="button" className="link" title="今の表情を、1つのモーフにする" onClick={() => setMorphOpen(true)}>モーフにする…</button><button type="button" className="link" onClick={resetMorphs}>0に戻す</button></>}</footer>
      </div></div>
      {menu && <Popover anchor={menu} onClose={() => setMenu(null)}><MenuList items={rowMenu(target)} onDone={() => setMenu(null)} /></Popover>}
    </>
  );
}

const special: Partial<Record<EditTarget, readonly string[]>> = {
  materials: ["run.standard/move-parts", "run.standard/mirror-parts", "run.standard/duplicate-parts", "run.standard/split-material", "edit.merge", "run.standard/merge-same", "run.standard/remove-parts"], bones: ["edit.addPhysics", "run.standard/add-bones", "edit.mirror", "select.related", "select.bodies"],
  rigidBodies: ["edit.connect", "edit.mirror", "select.related", "select.linked", "select.joints", "select.bones"], joints: ["edit.mirror", "select.related", "select.bodies"],
  morphs: ["run.standard/split-morphs"], displayFrames: ["run.standard/tidy-frames"],
};
/** 一覧の行の右クリックで出すメニュー */
const rowMenu = (target: EditTarget): readonly MenuItem[] => [
  "edit.copy", "edit.copyFields", "edit.paste", "edit.pasteNew", null,
  ...(target === "materials" ? [] : [{ label: "複製", icon: "copy", disabled: !getState().selection?.indices.length, run: () => attempt(duplicateSelected) } as const]), "edit.rename", "edit.delete", null,
  ...(special[target] ? [...special[target], null] : []), ...(canHide(target) ? ["hide.selected", "hide.others", "hide.none", null] : []), "ai.ask",
];

const boneKindNames: Record<BoneKind, string> = { plain: "普通のボーン", ik: "IKボーン", physics: "物理で動くボーン", inherit: "付与ボーン" };
/** 3Dビューのボーンと同じ形と色。「表示」がオフのものは、3Dビューと同じく薄くする */
function BoneMark({ kind, bone }: { kind: BoneKind; bone: PmxBone }) {
  const theme = useEditor((s) => s.theme), shown = (bone.flags & BoneFlag.Visible) !== 0;
  return <span className={`dot bone ${shown ? "" : "faint"}`} style={{ color: toHex(themes[theme].bone[kind]) }} title={`${boneKindNames[kind]}${shown ? "" : "（表示オフ）"}`} />;
}

/** メタ情報での重ね方と発光 */
function LightTag({ blend, emission, emissionColor, emissionIntensity }: PmxMaterial) {
  return <>{blend !== "" && <span className="tag" title={blend === "additive" ? "加算の材質" : `不明な合成（${blend}）`}>{blend === "additive" ? "加算" : "合成"}</span>}
    {emission && <span className={`tag ${emissionIntensity === 0 ? "off" : ""}`} title={`発光（強さ ${showNumber(emissionIntensity)}）`} style={{ boxShadow: `inset 0 -2px ${toHex(emissionColor)}` }}>発光</span>}</>;
}

function SurfaceTag({ surface, surfaceStrength }: PmxMaterial) {
  if (surface === "") return null;
  const label = surfaceChoices.find((x) => x.value === surface)?.label ?? surface;
  return <span className={`tag ${surfaceStrength === 0 ? "off" : ""}`} title={`材質タイプ: ${label}（強さ ${showNumber(surfaceStrength)}${surfaceStrength === 0 ? "、効かせない" : ""}）`}><span>{label}</span></span>;
}

function EffectTag({ effect, effectShow }: PmxMaterial) {
  if (effect === "" && effectShow === "") return null;
  return <span className={`tag ${effect === "none" || effectShow === "false" ? "off" : ""}`} title={`MMDエフェクト: ${effect === "" ? "モデル全体に従う" : effect === "none" ? "掛けない" : effect}${effectShow === "false" ? "（表示しない）" : ""}`}>FX</span>;
}

function Mark({ target, item }: { target: EditTarget; item: unknown }) {
  if (target === "materials") return <span className="dot" style={{ background: toHex((item as PmxMaterial).diffuse) }} />;
  if (target === "rigidBodies") {
    const { group, mode } = item as PmxRigidBody;
    return <><span className="group-chip" style={groupStyles[group & 15]} title={`グループ ${group + 1}`}>{group + 1}</span>
      <span className="tag mode" style={modeStyles[mode]} title={["ボーン追従", "物理演算", "物理演算＋位置合わせ"][mode]}>{["骨", "物", "合"][mode] ?? "?"}</span></>;
  }
  if (target === "morphs") return <span className="tag" title={morphTypeName((item as PmxMorph).type)}>{["群", "頂", "骨", "UV", "U1", "U2", "U3", "U4", "材", "反", "衝"][(item as PmxMorph).type]}</span>;
  return null;
}

function ListTools({ model, target, selected }: { model: PmxModel; target: EditTarget; selected: number[] }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const label = collectionLabels[target], none = selected.length === 0;
  const add = (item: object) => attempt(() => insert(target, [item], none ? undefined : selected.at(-1)! + 1, `${label}を追加`));
  const move = (to: number) => attempt(() => moveItems(target, selected, to));
  const count = getCollection(model, target).length;
  const addMenu: [string, object][] | null = target === "morphs"
    ? [["グループモーフ", 0], ["材質モーフ", 8], ["ボーンモーフ", 2]].map(([l, type]) => [l as string, { name: `新規${l}`, type }]) : null;
  return (
    <div className="list-tools">
      {target !== "materials" && <IconButton icon="plus" label="追加" onClick={(e) => (addMenu ? setMenu(menu ? null : e.currentTarget as HTMLElement) : add(newItem(model, target as "bones", selected.at(-1))))} />}
      <IconButton icon="copy" label="複製" disabled={none} onClick={() => attempt(duplicateSelected)} />
      <IconButton icon="up" label="上へ" disabled={none || selected[0] === 0} onClick={() => move(selected[0] - 1)} />
      <IconButton icon="down" label="下へ" disabled={none || selected.at(-1) === count - 1} onClick={() => move(Math.min(selected[0] + 1, count - selected.length))} />
      {target === "materials" && <IconButton icon="merge" label={withKey("edit.merge")} disabled={selected.length < 2} onClick={() => runCommand(command("edit.merge"))} />}
      <span className="spacer" />
      <IconButton icon="trash" label={withKey("edit.delete")} disabled={none} onClick={() => attempt(removeSelected)} />
      {menu && addMenu && <Popover anchor={menu} onClose={() => setMenu(null)} width={170}><div className="menu">{addMenu.map(([l, item]) => <button key={l} type="button" onClick={() => { add(item); setMenu(null); }}>{l}</button>)}
        <hr /><button type="button" onClick={() => { setMenu(null); runCommand(command("morph.make")); }}>ポーズと表情から作る…</button></div></Popover>}
    </div>
  );
}
