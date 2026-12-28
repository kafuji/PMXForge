import assert from "node:assert/strict";
import { test } from "node:test";
import { anglesToQuaternion, applyCommands, bySeverity, calculate, CommandError, diffModels, followItems, isAtLeast, isEdit, itemDefaults, numberText, PmxDocument, quaternionToTidyAngles, readPmx, tidyDegrees, tidyFloat, validateModel, writePmx } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

for (const version of [2, 2.1] as const) for (const encoding of [0, 1] as const) {
  test(`PMX ${version} ${encoding ? "UTF-8" : "UTF-16"} の往復`, () => {
    const model = makeModel({ version, encoding });
    const bytes = writePmx(model);
    const again = readPmx(bytes);
    assert.deepEqual(diffModels(model, again), []);
    assert.deepEqual(writePmx(again), bytes);
    assert.throws(() => readPmx(bytes.subarray(0, bytes.length >> 1)), /途中|不正/);
  });
}

test("要素が増えると番号のバイト幅が広がる", () => {
  const items = Array.from({ length: 200 }, (_, i) => ({ name: `b${i}`, parent: 0 }));
  const model = applyCommands(makeModel(), [{ op: "insert", target: "bones", items }]);
  const again = readPmx(writePmx(model));
  assert.equal(again.header.indexSizes.bone, 2);
  assert.equal(again.bones[203].name, "b199");
  assert.equal(again.rigidBodies[0].bone, 2);
});

test("番号がずれても、同じ要素を追う", () => {
  const before = applyCommands(makeModel(), [{ op: "insert", target: "bones", items: ["a", "b", "c", "c"].map((name, i) => ({ name, parent: 2 + i })) }]);
  const n = before.bones.length, names = (m: typeof before, indices: number[]) => indices.map((i) => m.bones[i].name);
  // 前のボーンを消すと、後ろのボーンは親の番号が付け替わって別の値になる
  const removed = applyCommands(before, [{ op: "remove", target: "bones", where: { indices: [n - 4] } }]);
  assert.deepEqual(names(removed, followItems(before, removed, "bones", [n - 4, n - 3, n - 1])), ["b", "c"]);
  assert.deepEqual(followItems(removed, before, "bones", followItems(before, removed, "bones", [n - 3, n - 1])), [n - 3, n - 1]);
  const moved = applyCommands(before, [{ op: "move", target: "bones", where: { indices: [n - 3] }, to: 0 }]);
  assert.deepEqual(followItems(before, moved, "bones", [n - 3, 0]), [0, 1]);
  const renamed = applyCommands(before, [{ op: "update", target: "bones", where: { indices: [n - 3] }, changes: [{ path: "name", value: "x" }] }]);
  assert.deepEqual(followItems(before, renamed, "bones", [n - 3]), [n - 3]);
});

test("一括変更", () => {
  const model = makeModel();
  const next = applyCommands(model, [{
    op: "update", target: "materials", where: { match: "肌|髪" },
    changes: [{ path: "diffuse", action: "mul", value: [0.5, 0.5, 0.5, 1] }, { path: "flags.doubleSided", value: true }, { path: "edgeSize", action: "add", value: 0.5 }],
  }]);
  assert.deepEqual(next.materials[1].diffuse, [0.5, 0.5, 0.5, 1]);
  assert.equal(next.materials[1].flags & 1, 1);
  assert.equal(next.materials[0].edgeSize, 1.5);
  assert.equal(next.materials[2], model.materials[2]);
  assert.deepEqual(model.materials[0].diffuse, [1, 1, 1, 1]);
  const spring = applyCommands(model, [{
    op: "update", target: "joints", where: { conditions: [{ path: "linearSpring.2", cmp: ">", value: 0 }] },
    changes: [{ path: "linearSpring.2", action: "mul", value: 2 }],
  }]);
  assert.deepEqual(spring.joints[0].linearSpring, [0, 0, 200]);
  assert.equal(spring.joints[1], model.joints[1]);
});

test("誤った指定は理由を示して拒否する", () => {
  const model = makeModel();
  const bad = (command: unknown, pattern: RegExp) => assert.throws(() => applyCommands(model, [command as never]), (e: Error) => e instanceof CommandError && pattern.test(e.message));
  bad({ op: "update", target: "materials", where: {}, changes: [{ path: "edgeSize", value: 1 }] }, /all: true/);
  bad({ op: "update", target: "materials", where: { all: true }, changes: [{ path: "edgesize", value: 1 }] }, /edgesize/);
  bad({ op: "update", target: "materials", where: { all: true }, changes: [{ path: "edgeSize", value: "1" }] }, /数値/);
  bad({ op: "update", target: "materials", where: { all: true }, changes: [{ path: "texture", value: 99 }] }, /範囲/);
  bad({ op: "update", target: "materials", where: { all: true }, changes: [{ path: "indexCount", value: 3 }] }, /変更できません/);
  bad({ op: "update", target: "joints", where: { names: ["なし"] }, changes: [] }, /ありません/);
  bad({ op: "explode" }, /不明/);
});

test("ボーンのフラグと付随データが一致し続ける", () => {
  let m = makeModel();
  const set = (path: string, value: unknown) => { m = applyCommands(m, [{ op: "update", target: "bones", where: { indices: [0] }, changes: [{ path, value }] }]); };
  set("flags.ik", true);
  assert.ok(m.bones[0].ik);
  set("ik", null);
  assert.equal(m.bones[0].flags & 0x20, 0);
  set("inherit", { parent: 1, ratio: 1 });
  assert.equal(m.bones[0].flags & 0x300, 0x100);
  set("tailBone", 2);
  assert.equal(m.bones[0].flags & 1, 1);
  assert.equal(m.bones[0].tailOffset, null);
  set("tailOffset", [0, 1, 0]);
  assert.equal(m.bones[0].tailBone, null);
  assert.deepEqual(diffModels(m, readPmx(writePmx(m))), []);
});

test("削除・並べ替えで参照が付け替わる", () => {
  const model = makeModel();
  const noNeck = applyCommands(model, [{ op: "remove", target: "bones", where: { names: ["上半身"] } }]);
  assert.equal(noNeck.bones[1].name, "頭");
  assert.equal(noNeck.bones[1].parent, 0);
  assert.equal(noNeck.rigidBodies[0].bone, 1);
  assert.deepEqual(noNeck.bones[2].ik!.links.map((l) => l.bone), [0]);
  assert.deepEqual(noNeck.displayFrames[2].items, [{ kind: "bone", index: 1 }]);
  assert.deepEqual([...noNeck.vertices.boneIndices.slice(4, 6)], [0, 0]);

  const noBody = applyCommands(model, [{ op: "remove", target: "rigidBodies", where: { names: ["頭"] } }]);
  assert.deepEqual(noBody.joints.map((j) => [j.name, j.bodyA, j.bodyB]), [["J2", 0, 1]]);

  const moved = applyCommands(model, [{ op: "move", target: "materials", where: { names: ["服"] }, to: 0 }]);
  assert.deepEqual([...moved.indices], [2, 3, 4, 0, 1, 2, 1, 2, 3]);
  assert.deepEqual((moved.morphs[4].offsets as unknown as { material: number }[]).map((o) => o.material), [-1, 2]);

  const noMaterial = applyCommands(model, [{ op: "remove", target: "materials", where: { names: ["服"] } }, { op: "cleanup", remove: ["vertices", "textures"] }]);
  assert.equal(noMaterial.vertices.count, 4);
  assert.deepEqual(noMaterial.textures, ["tex\\body.png", "tex\\toon.bmp"]);

  const inserted = applyCommands(model, [{ op: "insert", target: "rigidBodies", at: 0, items: [{ name: "新" }] }]);
  assert.deepEqual(inserted.joints.map((j) => [j.bodyA, j.bodyB]), [[1, 2], [2, 3]]);
  for (const m of [noNeck, noBody, moved, noMaterial, inserted]) {
    assert.deepEqual(validateModel(m).filter((x) => x.severity === "error"), []);
    assert.deepEqual(diffModels(m, readPmx(writePmx(m))), []);
  }
});

test("材質の結合", () => {
  const m = applyCommands(makeModel(), [{ op: "mergeMaterials", where: { names: ["肌", "服"] } }]);
  assert.deepEqual(m.materials.map((x) => [x.name, x.indexCount]), [["肌", 6], ["髪", 3]]);
  assert.deepEqual([...m.indices], [0, 1, 2, 2, 3, 4, 1, 2, 3]);
  assert.deepEqual((m.morphs[4].offsets as unknown as { material: number }[]).map((o) => o.material), [-1, 1]);
});

test("画面だけの操作も履歴に入り、モデルの編集とは別に数える", () => {
  const doc = new PmxDocument<{ hidden?: number; chosen?: number }>(makeModel()), original = doc.model;
  const slide = (value: number) => doc.apply([{ op: "update", target: "materials", where: { indices: [0] }, changes: [{ path: "edgeSize", value }] }], { label: "輪郭", mergeKey: "a" });
  doc.note("隠す", { before: { hidden: 0 }, after: { hidden: 1 } });
  doc.note("隠す", { before: { chosen: 1 }, after: { chosen: 0 } }, true);
  assert.deepEqual([doc.history.length, doc.dirty, doc.history[0].view], [1, false, { before: { hidden: 0, chosen: 1 }, after: { hidden: 1, chosen: 0 } }]);
  slide(1.1);
  doc.note("輪郭", { before: { chosen: 0 }, after: { chosen: 2 } }, true);
  doc.note("表示", { before: { hidden: 1 }, after: { hidden: 0 } });
  // 間に別の操作があれば、同じ欄の編集でもまとめない
  slide(1.2);
  assert.deepEqual(doc.history.map(isEdit), [false, true, false, true]);
  doc.undo();
  assert.deepEqual(doc.undo()?.view?.before, { hidden: 1 });
  assert.equal(doc.undo()?.label, "輪郭");
  assert.equal(doc.model, original);
  doc.redo();
  doc.forgetViews();
  assert.deepEqual([doc.history.length, doc.future.length, doc.history[0].view], [1, 1, undefined]);
});

test("履歴はドラッグをまとめ、元に戻せる", () => {
  const doc = new PmxDocument(makeModel());
  const original = doc.model;
  const drag = (value: number) => doc.apply([{ op: "update", target: "materials", where: { indices: [0] }, changes: [{ path: "edgeSize", value }] }], { label: "輪郭", mergeKey: "a" });
  drag(1.1); drag(1.2); drag(1.3);
  assert.equal(doc.history.length, 1);
  doc.endMerge(); drag(1.4);
  assert.equal(doc.history.length, 2);
  doc.undo(); doc.undo();
  assert.equal(doc.model, original);
  assert.equal(doc.dirty, false);
  doc.redo();
  assert.equal(tidyFloat(doc.model.materials[0].edgeSize), 1.3);
});

test("検証", () => {
  assert.deepEqual(validateModel(makeModel()).map((x) => [x.severity, x.target, x.index]), [["info", "textures", 2], ["info", "bones", 3], ["info", "morphs", 1]],
    "使われていないテクスチャと、表示枠にないボーンとモーフは、お知らせ");
  const loop = applyCommands(makeModel(), [{ op: "update", target: "bones", where: { indices: [0] }, changes: [{ path: "parent", value: 2 }] }]);
  assert.ok(validateModel(loop).some((x) => /循環/.test(x.message)));
  assert.equal(validateModel(loop).sort(bySeverity)[0].severity, "error");
  assert.deepEqual(["info", "warning", "error"].map((x) => isAtLeast(x as "info", "warning")), [false, true, true]);
  assert.equal(itemDefaults.bones.tailBone, null);
});

test("検証: 表示枠、IK、モーションの名前", () => {
  const model = makeModel(), [root, face, body] = model.displayFrames, ik = model.bones[3].ik!;
  const messages = (change: Partial<typeof model>) => validateModel({ ...model, ...change }).map((x) => x.message).join();
  assert.match(messages({ displayFrames: [] }), /「Root」がありません.*「表情」がありません/);
  assert.match(messages({ displayFrames: [root, { ...face, special: false }, body] }), /2番目の表示枠が、特殊枠の「表情」ではありません/);
  assert.match(messages({ displayFrames: [root, face, { ...body, items: [...body.items, { kind: "bone", index: 0 }, { kind: "bone", index: 9 }] }] }), /存在しないボーン 9 .*「センター」が、表示枠に2回以上/);
  const withIk = (change: Partial<typeof ik>) => messages({ bones: model.bones.with(3, { ...model.bones[3], ik: { ...ik, ...change } }) });
  assert.match(withIk({ links: [...ik.links, ik.links[0], { bone: 3, limit: { min: [0, 0, 1], max: [0, 0, 0] } }] }), /「上半身」が2回.*「足IK」自身.*「足IK」の角度制限/);
  const named = (name: string) => messages({ bones: model.bones.with(0, { ...model.bones[0], name }) });
  assert.match(named("右ｽｶｰﾄ_𠮷"), /「𠮷」がモーションの文字コード/);
  assert.match(named("左足ＩＫ補助ＥＸ"), /15バイト/);
  assert.doesNotMatch(named("左足ＩＫ補助ﾎﾞ"), /15バイト|文字コード/);
});

test("壊れた面数や長い親子でも止まらず、面を失わない", () => {
  const model = makeModel(), counts = (...n: number[]) => ({ ...model, materials: model.materials.map((x, i) => ({ ...x, indexCount: n[i] })) });
  const swap = (m: typeof model) => applyCommands(m, [{ op: "move", target: "materials", where: { indices: [1] }, to: 0 }]);
  const short = swap(counts(3, 3, 0)), huge = swap(counts(-5, 2 ** 31 - 1, 3));
  assert.deepEqual([...short.indices], [1, 2, 3, 0, 1, 2, 2, 3, 4]);
  assert.deepEqual([[...huge.indices], huge.materials.map((x) => x.indexCount)], [[...model.indices], [9, 0, 0]]);
  assert.match(validateModel(counts(-5, 14, 0)).map((x) => x.message).join(), /面の頂点数 -5 /);

  const count = 50_000, bones = Array.from({ length: count }, (_, i) => ({ ...itemDefaults.bones, name: `${i}`, parent: (i + 1) % count }));
  assert.equal(validateModel({ ...model, bones }).filter((x) => /循環/.test(x.message)).length, count);
});

test("途中で取り消した編集は、履歴にもやり直しにも残らない", () => {
  const doc = new PmxDocument(makeModel());
  const mass = (value: number) => [{ op: "update", target: "rigidBodies", where: { indices: [0] }, changes: [{ path: "mass", value }] }] as const;
  const before = doc.model;
  doc.apply(mass(5), { label: "質量" });
  doc.undo();
  doc.apply(mass(6), { label: "調整", mergeKey: "gizmo" });
  doc.apply(mass(7), { label: "調整", mergeKey: "gizmo" });
  doc.cancelMerge();
  assert.equal(doc.model, before);
  assert.equal(doc.history.length, 0);
  doc.redo();
  assert.equal(doc.model.rigidBodies[0].mass, 5);
});

test("値の誤りは、画面での呼び名とパスで知らせる", () => {
  const model = makeModel(), change = (target: "rigidBodies" | "bones", path: string, value: unknown) => () => applyCommands(model, [{ op: "update", target, where: { indices: [0] }, changes: [{ path, value }] }]);
  assert.throws(change("rigidBodies", "size.1", -1), /「サイズ Y（size\.1）」は0以上の範囲で指定してください: -1/);
  assert.throws(change("bones", "ik", { target: 0, loopCount: 1, limitAngle: 1, links: [{ bone: 99 }] }), /「IK リンク 1番目 ボーン（ik\.links\.0\.bone）」/);
});

test("数値は丸めずに、いちばん短く見せる", () => {
  const text = (v: number) => numberText(tidyFloat(Math.fround(v)));
  assert.deepEqual([0.9999, 0.999999, 1.3, 12.34567, -4.37e-8, 0, 1].map(text), ["0.9999", "0.999999", "1.3", "12.34567", "-0.0000000437", "0", "1"]);
  const radians = (d: number) => Math.fround(d * Math.PI / 180);
  assert.deepEqual([30, 89.9999, -0.05, 0].map((d) => tidyDegrees(radians(d))), [30, 89.9999, -0.05, 0]);
});

test("見えている値どうしで足し引きし、単精度の誤差を見せない", () => {
  let angle = 0, size = 0;
  for (let i = 1; i <= 90; i++) {
    angle = Math.fround(calculate("add", angle, Math.fround(Math.PI / 180), true));
    size = Math.fround(calculate("add", size, Math.fround(0.01)));
    assert.equal(tidyDegrees(angle), i);
    assert.equal(tidyFloat(size), Number((i / 100).toFixed(2)));
  }
  assert.equal(tidyFloat(Math.fround(calculate("mul", Math.fround(1.1), 3))), 3.3);
});

test("四元数の角度は、誤差を除いた最も短い度で見せる", () => {
  for (const turn of [[30, 0, 0], [12.5, -45, 170], [90, 20, 0], [0.01, 29.999, 0]]) {
    const q = anglesToQuaternion(turn.map((d) => d * Math.PI / 180) as [number, number, number]).map(Math.fround) as [number, number, number, number];
    assert.deepEqual(quaternionToTidyAngles(q).map(tidyDegrees), turn);
  }
});
