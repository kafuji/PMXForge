import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, CommandError, EffectsError, effectsPath, effectsToRaw, markMaterials, noteMaterials, rawToEffects, readEffects, readPmx, recallMaterials, writeEffects, writePmx } from "../src/index.ts";
import type { Command, PmxModel } from "../src/index.ts";
import { encodeSjis } from "../src/sjis.ts";
import { makeModel } from "./fixture.ts";

/** 材質は 0 肌、1 髪、2 服 */
const lines = [
  "[Info]", "Version = 3", "", "[Effect]", "Obj = fx\\全体.fx", "Obj[0] = fx\\肌.fx", "Obj[1] = none", "Obj[1].show = false", "Obj[2]=C:\\表示\\服.fx ", "; メモ", "", "[Effect@影]", "Owner = x", "Obj = none", "Obj[0] = a.fx", "Obj[2].show = false", "Obj[9] = z.fx",
];
const sjis = (text: string) => effectsToRaw(Uint8Array.from(encodeSjis(text)!));
const shown = (raw: string | null) => raw === null ? null : new TextDecoder("shift_jis").decode(rawToEffects(raw)).split("\r\n");
const source = sjis(lines.join("\r\n"));
const load = (raw = source) => readEffects(markMaterials(makeModel()), raw);
const save = (before: PmxModel, commands: readonly Command[], raw: string | null = source) => shown(writeEffects(raw, before, applyCommands(before, commands)));
const set = (index: number, path: string, value: unknown): Command => ({ op: "update", target: "materials", where: { indices: [index] }, changes: [{ path, value }] });
const effects = (m: PmxModel) => m.materials.map((x) => [x.effect, x.effectShow]);

test("エフェクトの割り当て: 読み、変えていなければ1バイトも変えない", () => {
  const model = load();
  assert.equal(effectsPath("D:\\a\\髪.v1.PMX"), "D:\\a\\髪.v1.emd");
  assert.deepEqual([model.info.effect, model.info.effectShow], ["fx\\全体.fx", ""]);
  assert.deepEqual(effects(model), [["fx\\肌.fx", ""], ["none", "false"], ["C:\\表示\\服.fx", ""]]);
  assert.equal(writeEffects(source, model, model), source);
  const broken = source.replace("Version = 3", "Version = 3\r\n\xff\x80\xfe");
  const odd = load(broken);
  assert.equal(writeEffects(broken, odd, applyCommands(odd, [set(0, "effect", "b.fx")])), broken.replace(sjis("fx\\肌.fx"), "b.fx"), "読めないバイトも残す");
  assert.throws(() => load("[\0E\0"), EffectsError);
});

test("エフェクトの割り当て: 並べ替え、削除、結合で、どの節の番号もずれない", () => {
  const model = load(), at = (k: number) => lines.slice(0, k);
  assert.deepEqual(save(model, [{ op: "move", target: "materials", where: { names: ["服"] }, to: 0 }]), [
    ...at(5), "Obj[0]=C:\\表示\\服.fx ", "Obj[1] = fx\\肌.fx", "Obj[2] = none", "Obj[2].show = false", "; メモ", "", "[Effect@影]", "Owner = x", "Obj = none", "Obj[0].show = false", "Obj[1] = a.fx", "Obj[9] = z.fx",
  ]);
  assert.deepEqual(save(model, [{ op: "remove", target: "materials", where: { names: ["肌"] } }]), [
    ...at(5), "Obj[0] = none", "Obj[0].show = false", "Obj[1]=C:\\表示\\服.fx ", "; メモ", "", "[Effect@影]", "Owner = x", "Obj = none", "Obj[1].show = false", "Obj[9] = z.fx",
  ]);
  const merged = save(model, [{ op: "mergeMaterials", where: { names: ["肌", "髪"] } }])!;
  assert.deepEqual(merged.filter((x) => x.startsWith("Obj[")), ["Obj[0] = fx\\肌.fx", "Obj[1]=C:\\表示\\服.fx ", "Obj[0] = a.fx", "Obj[1].show = false", "Obj[9] = z.fx"]);
});

test("エフェクトの割り当て: 指定、変更、解除", () => {
  const model = load(), out = save(model, [set(0, "effect", ""), set(1, "effect", "fx\\髪.fx"), set(1, "effectShow", "true"), set(2, "effectShow", "false"), { op: "updateInfo", changes: [{ path: "effect", value: "none" }] }])!;
  assert.deepEqual(out.slice(4, 9), ["Obj = none", "Obj[1] = fx\\髪.fx", "Obj[1].show = true", "Obj[2]=C:\\表示\\服.fx ", "Obj[2].show = false"]);
  assert.deepEqual(out.slice(11), lines.slice(11), "ほかの節は変えない");

  const plain = markMaterials(makeModel());
  assert.equal(save(plain, [], null), null);
  assert.deepEqual(save(plain, [set(2, "effect", "b.fx"), set(0, "effect", "a.fx")], null), ["[Info]", "Version = 3", "", "[Effect]", "Obj[0] = a.fx", "Obj[2] = b.fx", ""]);
  assert.deepEqual(shown(writeEffects("[Info]\nVersion = 3", plain, applyCommands(plain, [set(1, "effect", "a.fx")])))![0].split("\n"), ["[Info]", "Version = 3", "[Effect]", "Obj[1] = a.fx", ""]);
  for (const bad of ["😀.fx", "a\nb.fx"]) assert.throws(() => save(plain, [set(0, "effect", bad)], null), CommandError);
  assert.deepEqual(save(model, [set(1, "effectShow", "")]), lines.filter((x) => x !== "Obj[1].show = false"));
  const utf8 = effectsToRaw(new TextEncoder().encode("[Effect]\r\nObj[0] = 肌.fx\r\n")), read = readEffects(plain, utf8);
  assert.equal(read.materials[0].effect, "肌.fx");
  assert.equal(new TextDecoder().decode(rawToEffects(writeEffects(utf8, read, applyCommands(read, [set(1, "effect", "髪.fx")]))!)), "[Effect]\r\nObj[0] = 肌.fx\r\nObj[1] = 髪.fx\r\n");
});

test("エフェクトの割り当て: 並べ替えと変更を一緒にしても、消した後に戻しても、控えからでも同じ", () => {
  const model = load(), edited = applyCommands(model, [{ op: "move", target: "materials", where: { indices: [0] }, to: 2 }, set(2, "effect", "新.fx")]);
  const raw = writeEffects(source, model, edited)!;
  assert.deepEqual(effects(load(raw)), effects(edited));
  assert.deepEqual(effects(recallMaterials(model, readPmx(writePmx(edited)), noteMaterials(model, edited))), effects(edited));
  const { effects: _, ...old } = JSON.parse(noteMaterials(model, model));
  assert.deepEqual(effects(recallMaterials(model, readPmx(writePmx(model)), JSON.stringify(old))), effects(model), "0.7.0 の控えなら、ファイルにあるものを使う");
});
