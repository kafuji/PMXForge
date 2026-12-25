import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, CommandError, markMaterials, MetaError, noteMaterials, readMeta, readPmx, recallMaterials, replaceWith, surfaceChoices, writePmx, writeMeta } from "../src/index.ts";
import type { Command, PmxModel } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

/** 材質は 0 肌、1 髪、2 服 */
const source = {
  format: "revivr-model-meta", version: 3, future: { a: [1, 2] },
  materials: [
    { name: "肌", surface: "skin", pbr: { smoothness: 0.55 } },
    { index: 1, emission: { color: [1, 0.3, 0.8], intensity: 3 } },
    { name: "服", surface: "cloth/new-kind" },
    { name: "ない材質", blend: "additive" },
  ],
  lights: [{ id: "key", type: "spot", node: "頭" }],
  morphs: [{ name: "夜", elements: [{ target: "material:肌", param: "visible" }, { target: "material:#1", param: "visible" }, { target: "material:*", param: "diffuse" }, { target: "light:key", param: "beam" }] }],
};
const text = JSON.stringify(source, null, 1).replaceAll("\n", "\r\n");
const setSurface = (names: string[], value: string): Command => ({ op: "update", target: "materials", where: { names }, changes: [{ path: "surface", value }] });
const load = (from = text) => readMeta(markMaterials(makeModel()), from);
/** 1回の編集として当てて、メタ情報を書き直す */
function save(before: PmxModel, commands: readonly Command[], from: string | null = text): any {
  const out = writeMeta(from, before, applyCommands(before, commands));
  return out === null ? null : JSON.parse(out);
}
const rename = (index: number, name: string): Command => ({ op: "update", target: "materials", where: { indices: [index] }, changes: [{ path: "name", value: name }] });

test("メタ情報: 変えていなければ1文字も変えず、知らない項目と値も残す", () => {
  const model = load();
  assert.deepEqual(model.materials.map((x) => x.surface), ["skin", "", "cloth/new-kind"]);
  assert.equal(writeMeta(text, model, model), text);
  const next = applyCommands(model, [setSurface(["髪"], "hair/matte")]), out = writeMeta(text, model, next)!;
  assert.deepEqual(JSON.parse(out), { ...source, materials: source.materials.map((x) => (x.index === 1 ? { ...x, surface: "hair/matte" } : x)) });
  assert.match(out, /^\{\r\n "format"/);
  assert.match(out, /\r\n {5}1,\r\n {5}0\.3,/, "字下げ、改行、配列の書き方を引き継ぐ");
});

test("メタ情報: 材質タイプの指定、変更、解除", () => {
  const model = load();
  const changed = save(model, [setSurface(["肌"], ""), setSurface(["服"], "")]);
  assert.deepEqual(changed.materials, [{ name: "肌", pbr: { smoothness: 0.55 } }, source.materials[1], source.materials[3]]);
  assert.throws(() => applyCommands(model, [setSurface(["肌"], "skn")]), CommandError);
  assert.equal(applyCommands(model, [setSurface(["服"], "cloth/new-kind")]).materials[2].surface, "cloth/new-kind");

  const plain = markMaterials(makeModel());
  assert.equal(save(plain, [], null), null);
  assert.deepEqual(save(plain, [setSurface(["肌"], "skin/lips")], null), { format: "revivr-model-meta", version: 2, materials: [{ name: "肌", surface: "skin/lips" }] });
  const twins = applyCommands(plain, [{ op: "update", target: "materials", where: { all: true }, changes: [{ path: "name", value: "同名" }] }]);
  const second = applyCommands(twins, [{ op: "update", target: "materials", where: { indices: [1] }, changes: [{ path: "surface", value: "hair" }] }]);
  const out = writeMeta(null, twins, second)!;
  assert.deepEqual(JSON.parse(out).materials, [{ index: 1, surface: "hair" }], "名前で区別できなければ番号で書く");
  assert.deepEqual(readMeta(twins, out).materials.map((x) => x.surface), ["", "hair", ""]);
});

test("メタ情報: 材質タイプの強さ", () => {
  const strength = (names: string[], value: number): Command => ({ op: "update", target: "materials", where: { names }, changes: [{ path: "surfaceStrength", value }] });
  const from = JSON.stringify({ materials: [{ name: "肌", surface: "skin", surfaceStrength: 0.7 }, { name: "髪", surface: "hair", surfaceStrength: 1 }, { name: "服", surface: "cloth", surfaceStrength: "強" }] });
  const model = load(from), materials = JSON.parse(from).materials;
  assert.deepEqual(model.materials.map((x) => x.surfaceStrength), [Math.fround(0.7), 1, 1]);
  assert.equal(writeMeta(from, model, model), from);
  assert.deepEqual(save(model, [strength(["肌"], 0), strength(["服"], 1.3)], from).materials, [{ ...materials[0], surfaceStrength: 0 }, materials[1], { ...materials[2], surfaceStrength: 1.3 }], "0も書く");
  assert.equal(load(JSON.stringify(save(model, [strength(["肌"], 0)], from))).materials[0].surfaceStrength, 0);
  assert.deepEqual(save(model, [strength(["肌"], 1)], from).materials[0], { name: "肌", surface: "skin" });
  assert.deepEqual(save(model, [setSurface(["肌"], "")], from).materials, materials.slice(1), "タイプを外したら、強さも残さない");
  assert.equal(save(load("{}"), [strength(["肌"], 0.5)], null), null);
  for (const bad of [-0.1, 2.1]) assert.throws(() => applyCommands(model, [strength(["肌"], bad)]), CommandError);
  const edited = applyCommands(model, [strength(["肌"], 0)]);
  assert.equal(recallMaterials(model, readPmx(writePmx(edited)), noteMaterials(model, edited)).materials[0].surfaceStrength, 0);
});

test("メタ情報: 合成と発光", () => {
  const set = (name: string, ...changes: [string, unknown][]): Command => ({ op: "update", target: "materials", where: { names: [name] }, changes: changes.map(([path, value]) => ({ path, value })) }) as Command;
  const materials = [
    { name: "肌", emission: { color: [1, 0.29000000000000004, 0.87, 0.5], intensity: 30, future: 1 } }, { name: "髪", blend: "additive", emission: { intensity: 0 } }, { name: "服", blend: "multiply", emission: { color: [1, 1], intensity: 2 } },
  ];
  const from = JSON.stringify({ materials }), model = load(from), [skin, hair, wear] = model.materials;
  assert.deepEqual([skin.emission, skin.emissionColor, skin.emissionIntensity], [true, [1, 0.29, 0.87].map(Math.fround), 30]);
  assert.deepEqual([hair.blend, hair.emission, hair.emissionColor, hair.emissionIntensity], ["additive", true, [1, 1, 1], 0], "省いた色は白");
  assert.deepEqual([wear.blend, wear.emission], ["multiply", false], "使えない値は、指定なしと同じに扱って残す");
  assert.equal(writeMeta(from, model, model), from);

  assert.deepEqual(save(model, [set("肌", ["emissionIntensity", 2.5])], from).materials, [{ ...materials[0], emission: { ...materials[0].emission, intensity: 2.5 } }, ...materials.slice(1)], "変えていない色は、書き方も変えない");
  assert.deepEqual(save(model, [set("肌", ["emissionColor", [0.2, 0.4, 1]])], from).materials[0].emission.color, [0.2, 0.4, 1, 0.5]);
  assert.deepEqual(save(model, [set("肌", ["emission", false]), set("髪", ["blend", ""])], from).materials, [{ name: "髪", emission: { intensity: 0 } }, materials[2]]);
  const plain = load("{}"), lit = [set("服", ["emission", true], ["emissionIntensity", 3], ["blend", "additive"])];
  assert.deepEqual(save(plain, lit, null).materials, [{ name: "服", blend: "additive", emission: { color: [1, 1, 1], intensity: 3 } }]);
  assert.equal(save(plain, [set("服", ["emissionIntensity", 3])], null), null, "発光を指定していなければ、書かない");
  assert.throws(() => applyCommands(model, [set("肌", ["emissionIntensity", -1])]), CommandError);
  assert.throws(() => applyCommands(model, [set("肌", ["blend", "add"])]), CommandError);

  const edited = applyCommands(plain, lit), opened = readPmx(writePmx(edited)), note = noteMaterials(plain, edited), pick = (m: PmxModel) => m.materials.map((x) => [x.blend, x.emission, x.emissionIntensity]);
  assert.deepEqual(pick(recallMaterials(plain, opened, note)), pick(edited));
  const { blends: _, emissions: __, ...old } = JSON.parse(note);
  assert.deepEqual(pick(recallMaterials(model, readPmx(writePmx(model)), JSON.stringify(old))), pick(model), "0.5.0 の控えなら、ファイルにあるものを使う");
});

test("メタ情報: 改名、並べ替え、削除で、別の材質を指さない", () => {
  const model = load();
  const moved = save(model, [
    { op: "update", target: "materials", where: { names: ["肌"] }, changes: [{ path: "name", value: "顔" }] },
    { op: "move", target: "materials", where: { names: ["髪"] }, to: 0 },
  ]);
  assert.deepEqual(moved.materials, [{ ...source.materials[0], name: "顔" }, { ...source.materials[1], index: 0 }, ...source.materials.slice(2)]);
  assert.deepEqual(moved.morphs[0].elements.map((x: any) => x.target), ["material:顔", "material:#0", "material:*", "light:key"]);

  const removed = save(model, [{ op: "remove", target: "materials", where: { names: ["髪", "服"] } }]);
  assert.deepEqual(removed.materials, [source.materials[0], source.materials[3]]);
  assert.deepEqual(removed.morphs[0].elements.map((x: any) => x.target), ["material:肌", "material:*", "light:key"]);

  const swapped = save(model, [rename(0, "髪"), rename(1, "肌"), { op: "move", target: "materials", where: { indices: [0] }, to: 2 }]);
  assert.deepEqual(swapped.materials.slice(0, 2), [{ ...source.materials[0], name: "髪" }, { ...source.materials[1], index: 0 }], "名前の交換と並べ替えを、1回の編集でしても追える");
  const merged = save(model, [rename(1, "服"), { op: "mergeMaterials", where: { indices: [1, 2] } }]);
  assert.deepEqual(merged.materials, [source.materials[0], source.materials[1], source.materials[3]], "同じ名前を結合しても、先頭の情報が残る");
  assert.deepEqual(save(model, [rename(0, "*")]).morphs[0].elements[0].target, "material:#0");
  assert.equal(writeMeta('{"materials":[{"index":1.5,"name":"q"}]}', model, applyCommands(model, [rename(0, "顔")])), '{"materials":[{"index":1.5,"name":"q"}]}');
});

test("メタ情報: スクリプトと、編集の控えを通しても、材質を見失わない", () => {
  const model = load(), draft = structuredClone(model) as any;
  [draft.materials[0].name, draft.materials[1].name] = ["髪", "肌"];
  const next = applyCommands(model, [replaceWith(model, draft, [0, 1, 2])!]);
  assert.deepEqual(JSON.parse(writeMeta(text, model, next)!).materials.slice(0, 2), [{ ...source.materials[0], name: "髪" }, source.materials[1]]);

  // 写しを前に入れても、1つだけ写して改名しても、情報は元の材質に残る。一覧にない材質タイプも写せる
  const copied = structuredClone(model) as any, [skin, hair, cloth] = copied.materials;
  copied.materials = [{ ...skin, name: "肌影", indexCount: 0 }, skin, { ...hair, name: "前髪" }, { ...cloth, name: "服影", indexCount: 0 }, cloth];
  assert.deepEqual(JSON.parse(writeMeta(text, model, applyCommands(model, [replaceWith(model, copied, [0, 0, 1, 2, 2])!]))!).materials, [
    source.materials[0], { ...source.materials[1], index: 2 }, ...source.materials.slice(2), { name: "肌影", surface: "skin" }, { name: "服影", surface: "cloth/new-kind" },
  ]);
  const single = structuredClone(model) as any;
  single.materials[0].name = "顔";
  assert.deepEqual(JSON.parse(writeMeta(text, model, applyCommands(model, [replaceWith(model, single, [null, 1, 2])!]))!).materials[0], { ...source.materials[0], name: "顔" });

  const edited = applyCommands(next, [{ op: "move", target: "materials", where: { indices: [0] }, to: 2 }, setSurface(["髪"], "skin/lips")]);
  const restored = recallMaterials(model, readPmx(writePmx(edited)), noteMaterials(model, edited));
  assert.equal(writeMeta(text, model, restored), writeMeta(text, model, edited));
  assert.deepEqual(recallMaterials(model, readPmx(writePmx(model)), null).materials.map((x) => x.surface), model.materials.map((x) => x.surface), "前の版の控え");
});

test("メタ情報: 開いている間に、ほかのアプリが書き足したものを残す", () => {
  const model = load(), edited = { ...source, materials: [...source.materials, { name: "髪", surface: "hair" }], motion: { file: "idle.vmd" } };
  const next = applyCommands(model, [setSurface(["肌"], "skin/lips")]);
  const out = JSON.parse(writeMeta(JSON.stringify(edited), model, next)!);
  assert.deepEqual(out, { ...edited, materials: [{ ...source.materials[0], surface: "skin/lips" }, ...edited.materials.slice(1)] });
});

test("メタ情報: 壊れたファイルと、選択肢", () => {
  for (const bad of ["", "[]", "{", '{"materials":{}}']) assert.throws(() => readMeta(makeModel(), bad), MetaError);
  assert.deepEqual(readMeta(makeModel(), '\uFEFF{"materials":[null,3,{"name":"肌","surface":5}]}').materials.map((x) => x.surface), ["", "", ""]);
  assert.equal(surfaceChoices.length, 26);
});
