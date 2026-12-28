import assert from "node:assert/strict";
import { test } from "node:test";
import { boxed, leadBy, makeSelection, sameSelection, toggled } from "../src/selection.ts";

test("種類を混ぜて選び、一覧に出す種類を替えても、選択は変わらない", () => {
  const bones = makeSelection("bones", { bones: [3, 1, 1] }), mixed = toggled(toggled(bones, "joints", 5), "rigidBodies", 2);
  assert.deepEqual(mixed, { target: "bones", indices: [1, 3], also: { rigidBodies: [2], joints: [5] } });
  const led = leadBy(mixed, "joints")!;
  assert.deepEqual(led, { target: "joints", indices: [5], also: { bones: [1, 3], rigidBodies: [2] } });
  assert.ok(sameSelection(mixed, led));
  assert.ok(!sameSelection(mixed, bones));
  assert.equal(leadBy(bones, "joints"), null);
  assert.deepEqual(toggled(led, "joints", 5), { target: "bones", indices: [1, 3], also: { rigidBodies: [2] } }); // 空になったら、残りを一覧に出す
});

test("囲んだものを、種類ごとに選び直す・加える・外す。材質とは混ぜない", () => {
  const now = makeSelection("rigidBodies", { rigidBodies: [1, 2], joints: [4] }), found = { rigidBodies: [2, 3], joints: [4] };
  assert.deepEqual(boxed(now, "rigidBodies", found, "add"), { target: "rigidBodies", indices: [1, 2, 3], also: { joints: [4] } });
  assert.deepEqual(boxed(now, "rigidBodies", found, "remove"), { target: "rigidBodies", indices: [1] });
  assert.deepEqual(boxed(now, "joints", { joints: [7], rigidBodies: [] }, "replace"), { target: "joints", indices: [7] });
  assert.equal(boxed(now, "materials", { materials: [] }, "add"), now);
  assert.deepEqual(boxed(now, "materials", { materials: [0] }, "add"), { target: "materials", indices: [0] });
  assert.equal(boxed(now, "materials", { materials: [0] }, "remove"), now);
});
