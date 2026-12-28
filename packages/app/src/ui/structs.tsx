/** 入れ子になった項目（付与、IK、モーフの中身、表示枠の中身）の編集。1つだけ選んでいるときに使う。 */
import { anglesToQuaternion, itemName, quaternionToTidyAngles } from "@pmxforge/core";
import type { PmxBone, PmxBoneOffset, PmxDisplayFrame, PmxMaterialOffset, PmxModel, PmxMorph, PmxMorphWeight, Vec3, Vec4 } from "@pmxforge/core";
import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { keysOf } from "../commands.ts";
import { keyName } from "../keys.ts";
import { moveRows } from "../rows.ts";
import { neutralOffset, withOperation } from "../tools.ts";
import { IconButton, RefAdder, RefPicker, Select, useRows, VirtualList } from "./controls.tsx";
import { Icon } from "./icons.tsx";
import { NumberInput, resolve } from "./number.tsx";
import { Section } from "./section.tsx";

export type Commit = (path: string, value: unknown, live?: boolean) => void;
interface Common { model: PmxModel; commit: Commit; end: () => void }

export function Num(p: { value: number; label: string; onChange: (v: number, live: boolean) => void; end: () => void; step?: number; angle?: boolean; integer?: boolean; min?: number; prefix?: string }) {
  const { value, onChange, end, ...rest } = p;
  return <NumberInput {...rest} value={value} onEnd={end} onChange={(c, live) => onChange(rest.integer ? Math.round(resolve(value, c)) : resolve(value, c, rest.angle), live)} />;
}
export function Vec(p: { value: readonly number[]; label: string; onChange: (v: number[], live: boolean) => void; end: () => void; step?: number; angle?: boolean; names?: string }) {
  return (
    <span className="vector">
      {p.value.map((v, i) => <Num key={i} value={v} prefix={(p.names ?? "XYZW")[i]} label={`${p.label} ${(p.names ?? "XYZW")[i]}`} step={p.step} angle={p.angle} end={p.end} onChange={(x, live) => p.onChange(p.value.map((o, k) => (k === i ? x : o)), live)} />)}
    </span>
  );
}
/**
 * 四元数を、XYZの角度で見せて編集する。同じ向きを表す角度はいくつもあるので、打った角度を覚えておき、
 * 1つの軸を変えたときや、Xが90度の近くのときに、ほかの軸の数字が動かないようにする。
 */
export function Turn(p: { value: Vec4; label: string; onChange: (v: Vec4, live: boolean) => void; end: () => void }) {
  const typed = useRef<Vec3 | null>(null);
  if (typed.current === null || !isSame(anglesToQuaternion(typed.current), p.value)) typed.current = quaternionToTidyAngles(p.value);
  return <Vec label={p.label} angle value={typed.current} end={p.end} onChange={(v, live) => { typed.current = v as unknown as Vec3; p.onChange(anglesToQuaternion(typed.current), live); }} />;
}
/** ファイル上は単精度なので、その誤差は無視する */
const isSame = (a: Vec4, b: Vec4) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

function Line(p: { label: string; children: ReactNode }) {
  return <div className="field"><span className="label">{p.label}</span><div className="value">{p.children}</div></div>;
}
const replaceAt = <T,>(list: readonly T[], i: number, value: T) => list.map((x, k) => (k === i ? value : x));
const without = <T,>(list: readonly T[], i: number) => list.filter((_, k) => k !== i);

export function BoneExtras({ model, item: b, commit, end }: Common & { item: PmxBone }) {
  const ik = b.ik, setIk = (v: Partial<NonNullable<PmxBone["ik"]>>, live = false) => commit("ik", { ...ik!, ...v }, live);
  return (
    <>
      <Section title="つながり">
        <Line label="表示先">
          {b.tailBone !== null
            ? <RefPicker model={model} to="bones" label="表示先ボーン" value={b.tailBone} onChange={(v) => commit("tailBone", v)} />
            : <Vec label="表示先" value={b.tailOffset!} end={end} onChange={(v, live) => commit("tailOffset", v, live)} />}
        </Line>
        {b.inherit && <>
          <Line label="付与親"><RefPicker model={model} to="bones" label="付与親" value={b.inherit.parent} onChange={(parent) => commit("inherit", { ...b.inherit, parent })} /></Line>
          <Line label="付与率"><Num label="付与率" value={b.inherit.ratio} end={end} onChange={(ratio, live) => commit("inherit", { ...b.inherit, ratio }, live)} /></Line>
        </>}
        {b.fixedAxis && <Line label="制限軸"><Vec label="制限軸" value={b.fixedAxis} end={end} onChange={(v, live) => commit("fixedAxis", v, live)} /></Line>}
        {b.localAxis && <>
          <Line label="ローカルX"><Vec label="ローカルX" value={b.localAxis.x} end={end} onChange={(x, live) => commit("localAxis", { ...b.localAxis, x }, live)} /></Line>
          <Line label="ローカルZ"><Vec label="ローカルZ" value={b.localAxis.z} end={end} onChange={(z, live) => commit("localAxis", { ...b.localAxis, z }, live)} /></Line>
        </>}
        {b.externalParentKey !== null && <Line label="外部親キー"><Num label="外部親キー" integer step={1} value={b.externalParentKey} end={end} onChange={(v, live) => commit("externalParentKey", v, live)} /></Line>}
      </Section>
      {ik && <Section title="IK">
        <Line label="ターゲット"><RefPicker model={model} to="bones" label="IKターゲット" value={ik.target} onChange={(target) => setIk({ target })} /></Line>
        <Line label="ループ回数"><Num label="ループ回数" integer step={1} min={0} value={ik.loopCount} end={end} onChange={(loopCount, live) => setIk({ loopCount }, live)} /></Line>
        <Line label="単位角"><Num label="単位角" angle value={ik.limitAngle} end={end} onChange={(limitAngle, live) => setIk({ limitAngle }, live)} /></Line>
        <ul className="cards">
          {ik.links.map((l, i) => {
            const setLink = (v: Partial<typeof l>, live = false) => setIk({ links: replaceAt(ik.links, i, { ...l, ...v }) }, live);
            return (
              <li key={i}>
                <div className="card-head"><RefPicker model={model} to="bones" label={`リンク${i + 1}`} value={l.bone} none={null} onChange={(bone) => setLink({ bone })} />
                  <button type="button" className={`chip ${l.limit ? "active" : ""}`} aria-pressed={!!l.limit} onClick={() => setLink({ limit: l.limit ? null : { min: [-Math.PI, 0, 0], max: [-0.00872665, 0, 0] } })}>角度制限</button>
                  <IconButton icon="trash" label="リンクを外す" onClick={() => setIk({ links: without(ik.links, i) })} /></div>
                {l.limit && <>
                  <Vec label="下限" angle value={l.limit.min} end={end} onChange={(v, live) => setLink({ limit: { ...l.limit!, min: v as unknown as Vec3 } }, live)} />
                  <Vec label="上限" angle value={l.limit.max} end={end} onChange={(v, live) => setLink({ limit: { ...l.limit!, max: v as unknown as Vec3 } }, live)} />
                </>}
              </li>
            );
          })}
        </ul>
        <RefAdder model={model} to="bones" label="リンクを追加" used={ik.links.map((l) => l.bone)} start={model.bones[ik.links.at(-1)?.bone ?? ik.target]?.parent}
          onAdd={(bones) => setIk({ links: [...ik.links, ...bones.map((bone) => ({ bone, limit: null }))] })} />
      </Section>}
    </>
  );
}

const morphTypes = ["グループ", "頂点", "ボーン", "UV", "追加UV1", "追加UV2", "追加UV3", "追加UV4", "材質", "フリップ", "インパルス"];
export const morphTypeName = (type: number) => morphTypes[type];

const materialParts = [
  ["diffuse", "拡散色"], ["specular", "反射色"], ["ambient", "環境色"], ["edgeColor", "輪郭色"],
  ["textureTint", "テクスチャ"], ["sphereTint", "スフィア"], ["toonTint", "トゥーン"],
] as const;

export function MorphOffsets({ model, item, index, commit, end }: Common & { item: PmxMorph; index: number }) {
  if (item.type === 0 || item.type === 9) {
    const list = item.offsets as readonly PmxMorphWeight[];
    return (
      <Section title="含まれるモーフ">
        <ul className="cards">{list.map((o, i) => (
          <li key={i} className="card-line">
            <RefPicker model={model} to="morphs" label="モーフ" value={o.morph} none={null} onChange={(morph) => commit("offsets", replaceAt(list, i, { ...o, morph }))} />
            <Num label="影響度" value={o.weight} end={end} onChange={(weight, live) => commit("offsets", replaceAt(list, i, { ...o, weight }), live)} />
            <IconButton icon="trash" label="外す" onClick={() => commit("offsets", without(list, i))} />
          </li>
        ))}</ul>
        <RefAdder model={model} to="morphs" label="モーフを追加" used={list.map((o) => o.morph)} except={(i) => i === index || model.morphs[i].type === 0 || model.morphs[i].type === 9}
          onAdd={(morphs) => commit("offsets", [...list, ...morphs.map((morph) => ({ morph, weight: 1 }))])} />
      </Section>
    );
  }
  if (item.type === 2) {
    const list = item.offsets as readonly PmxBoneOffset[];
    return (
      <Section title="動かすボーン">
        <ul className="cards">{list.map((o, i) => (
          <li key={i}>
            <div className="card-head"><RefPicker model={model} to="bones" label="ボーン" value={o.bone} none={null} onChange={(bone) => commit("offsets", replaceAt(list, i, { ...o, bone }))} />
              <IconButton icon="trash" label="外す" onClick={() => commit("offsets", without(list, i))} /></div>
            <Line label="移動"><Vec label="移動" value={o.translation} end={end} onChange={(v, live) => commit("offsets", replaceAt(list, i, { ...o, translation: v as unknown as Vec3 }), live)} /></Line>
            <Line label="回転"><Turn label="回転" value={o.rotation} end={end} onChange={(rotation, live) => commit("offsets", replaceAt(list, i, { ...o, rotation }), live)} /></Line>
          </li>
        ))}</ul>
        <RefAdder model={model} to="bones" label="ボーンを追加" used={list.map((o) => o.bone)}
          onAdd={(bones) => commit("offsets", [...list, ...bones.map((bone) => ({ bone, translation: [0, 0, 0], rotation: [0, 0, 0, 1] }))])} />
      </Section>
    );
  }
  if (item.type === 8) {
    const list = item.offsets as readonly PmxMaterialOffset[];
    return (
      <Section title="変える材質">
        <ul className="cards">{list.map((o, i) => {
          const put = (v: Partial<PmxMaterialOffset>, live = false) => commit("offsets", replaceAt(list, i, { ...o, ...v }), live);
          return (
            <li key={i}>
              <div className="card-head"><RefPicker model={model} to="materials" label="材質" none="すべての材質" value={o.material} onChange={(material) => put({ material })} />
                <Select label="計算" value={o.operation} options={[[0, "乗算"], [1, "加算"]]} onChange={(operation) => put(withOperation(o, operation))} />
                <IconButton icon="trash" label="外す" onClick={() => commit("offsets", without(list, i))} /></div>
              <p className="note">{o.operation === 0 ? "材質の値に掛けます。1の欄は変わりません。" : "材質の値に足します。0の欄は変わりません。"}</p>
              {materialParts.map(([key, label]) => (
                <Line key={key} label={label}><Vec label={label} names="RGBA" value={o[key]} end={end} onChange={(v, live) => put({ [key]: v }, live)} /></Line>
              ))}
              <Line label="反射強度"><Num label="反射強度" value={o.specularPower} end={end} onChange={(specularPower, live) => put({ specularPower }, live)} /></Line>
              <Line label="輪郭の太さ"><Num label="輪郭の太さ" value={o.edgeSize} end={end} onChange={(edgeSize, live) => put({ edgeSize }, live)} /></Line>
            </li>
          );
        })}</ul>
        <RefAdder model={model} to="materials" label="材質を追加" none="すべての材質" used={list.map((o) => o.material)}
          onAdd={(materials) => commit("offsets", [...list, ...materials.map((material) => ({ material, ...neutralOffset(1) }))])} />
      </Section>
    );
  }
  const count = item.type === 10 ? item.offsets.length : (item.offsets as { indices: Int32Array }).indices.length;
  return <Section title="内容"><p className="note">{item.type === 10 ? `剛体${count}個へのインパルス` : `頂点${count.toLocaleString()}個を動かします。形はBlenderなどで編集してください。`}</p></Section>;
}

export function FrameItems({ model, item, commit }: Common & { item: PmxDisplayFrame }) {
  const { items } = item, [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const shown = useMemo(() => [...items.keys()], [items]), selected = useMemo(() => new Set([...chosen].filter((i) => i < items.length)), [chosen, items]);
  const list = useRows(shown, selected, {
    select: (indices) => setChosen(new Set(indices)),
    move: (to) => { commit("items", moveRows(items, selected, to)); setChosen(new Set([...selected].map((_, i) => to + i))); },
  });
  const remove = (indices: ReadonlySet<number>) => { commit("items", items.filter((_, i) => !indices.has(i))); setChosen(new Set()); };
  return (
    <Section title="内容" count={items.length}>
      {items.length > 0 && <VirtualList label="表示枠の内容" count={items.length} height={Math.min(items.length, 16)} {...list} onKeyDown={(e) => {
        // ここで押した削除キーで、表示枠そのものを消さない
        if (keysOf("edit.delete").includes(keyName(e.nativeEvent))) { e.preventDefault(); e.stopPropagation(); if (selected.size > 0) remove(selected); } else list.onKeyDown(e);
      }} row={(i) => {
        const x = items[i], to = x.kind === "bone" ? "bones" as const : "morphs" as const;
        return (
          <div key={i} role="option" aria-selected={selected.has(i)} className={`row ${i % 2 ? "odd" : ""} ${selected.has(i) ? "selected" : ""}`}>
            <span className="index">{i}</span><span className="tag">{x.kind === "bone" ? "骨" : "モ"}</span>
            <span className="name">{x.index < model[to].length ? itemName(to, model[to][x.index]) : `不明（${x.index}）`}</span>
            <button type="button" className="eye" title="外す" aria-label="外す" onClick={() => remove(selected.has(i) ? selected : new Set([i]))}><Icon name="trash" size={13} /></button>
          </div>
        );
      }} />}
      <div className="add-row">
        {(["bone", "morph"] as const).map((kind) => (
          <RefAdder key={kind} model={model} to={kind === "bone" ? "bones" : "morphs"} label={kind === "bone" ? "ボーンを追加" : "モーフを追加"} used={items.flatMap((x) => (x.kind === kind ? [x.index] : []))}
            onAdd={(indices) => commit("items", [...items, ...indices.map((index) => ({ kind, index }))])} />
        ))}
      </div>
    </Section>
  );
}
