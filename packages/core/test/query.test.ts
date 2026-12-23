import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, collections, describeSchema, diffModels, queryItems, summarizeDiff } from "../src/index.ts";
import type { Command, PmxModel } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

const model = makeModel({ version: 2.1 });
const lines = (commands: Command[]) => summarizeDiff(diffModels(model, applyCommands(model, commands)));

test("一覧の取得: 既定の項目、参照先の名前、件数", () => {
  const r = queryItems(model, { target: "joints", limit: 1, offset: 1 });
  assert.deepEqual([r.total, r.matched, r.offset, r.items.length], [2, 2, 1, 1]);
  assert.equal(r.items[0].bodyBName, "髪2");
  assert.deepEqual(queryItems(model, { target: "materials", where: { match: "^髪$" }, fields: ["edgeSize", "flags.edge", "toon", "texture"] }).items,
    [{ index: 1, edgeSize: 1, "flags.edge": true, toon: 1, toonName: "tex\\toon.bmp", texture: 0, textureName: "tex\\body.png" }]);
  assert.deepEqual(queryItems(model, { target: "textures" }).items[0], { index: 0, path: "tex\\body.png", usedBy: [0, 1] });
  assert.throws(() => queryItems(model, { target: "bones", fields: ["naem"] }), /naem/);
  assert.throws(() => queryItems(model, { target: "xx" as never }), /不明な対象/);
});

test("頂点モーフの中身は明示したときだけ返す", () => {
  const where = { indices: [0] };
  assert.deepEqual(queryItems(model, { target: "morphs", where, fields: ["*"] }).items[0].offsets, { count: 2 });
  const full = queryItems(model, { target: "morphs", where, fields: ["offsets"] }).items[0].offsets as { values: number[] };
  assert.deepEqual(full.values, [0, 0.1, 0.2, 0.3, 0.4, 0.5]);
});

test("全対象の結果がJSONを往復しても変わらない（NaNを含む）", () => {
  const broken = { ...model, rigidBodies: model.rigidBodies.map((b) => ({ ...b, mass: NaN, size: [Infinity, 0, 0] })) } as unknown as PmxModel;
  for (const target of [...collections, "info", "summary"] as const) {
    const r = queryItems(broken, { target, fields: target === "textures" ? undefined : ["*"] });
    assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  }
  assert.equal(queryItems(broken, { target: "rigidBodies" }).items[0].mass, "NaN");
});

test("項目の説明", () => {
  assert.match(describeSchema(), /renameTexture[\s\S]*rigidBodies（剛体）/);
  assert.match(describeSchema("rigidBodies"), /mode: 動き方。0=ボーン追従/);
  for (const c of [...collections, "info", "commands"] as const) assert.ok(describeSchema(c).length > 20);
});

test("差分の文章", () => {
  assert.deepEqual(lines([{ op: "update", target: "materials", where: { names: ["髪"] }, changes: [{ path: "edgeSize", value: 1.5 }] }]),
    ["材質「髪」: 輪郭の太さ 1 → 1.5"]);
  assert.deepEqual(lines([
    { op: "update", target: "materials", where: { all: true }, changes: [{ path: "flags.doubleSided", value: true }] },
    { op: "update", target: "joints", where: { indices: [0] }, changes: [{ path: "angularMax.0", value: Math.PI / 6 }] },
    { op: "insert", target: "textures", items: ["a.png"] },
  ]), ["テクスチャ「a.png」を追加", "材質「肌」「髪」「服」: 両面描画 オフ → オン", "ジョイント「J1」: 回転上限 (0°, 0°, 0°) → (30°, 0°, 0°)"]);
  assert.equal(summarizeDiff(diffModels(model, applyCommands(model, [{ op: "remove", target: "bones", where: { indices: [0] } }])), 1).length, 2);
});
