import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { boneMap, comparePose, readPmx } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";
import { bakePose, matchModel, matchPose, ModelRuntime, restPose, standardPose, withBones } from "../src/index.ts";

const model = readPmx(await readFile(new URL("../../../samples/stickman/stickman.pmx", import.meta.url))), bones = boneMap(model);
/** 腕を水平にし、足を開き、首と左のすねを伸ばした、体つきの違う相手 */
const other = bakePose(bakePose(model, withBones(restPose, [[bones.get("首")!, { scale: [1, 1.4, 1], alone: true }], [bones.get("左ひざ")!, { scale: [1, 1.1, 1], alone: true }], [bones.get("右ひざ")!, { scale: [1, 1.1, 1], alone: true }]])), standardPose(model, "arms-side")!);
const worst = (m: PmxModel) => { const { angles, lengths } = comparePose(m, other); return [Math.max(...angles.map((x) => x.between!)), Math.max(...lengths.map((x) => Math.abs(x.ratio! - 1)))]; };
const lowest = (m: PmxModel) => m.vertices.positions.reduce((low, y, i) => (i % 3 === 1 ? Math.min(low, y) : low), Infinity);

test("お手本に合わせる: 腕の角度と骨の長さがそろい、足は床に残る", () => {
  assert.ok(worst(model)[0] > 20 && worst(model)[1] > 0.25);
  const next = matchModel(model, other, ["arms", "legs", "lengths"]), [angle, length] = worst(next);
  assert.ok(angle < 0.5 && length < 0.01, `${angle} ${length}`);
  assert.ok(Math.abs(lowest(next) - lowest(model)) < 0.1);
  // 反映したあとに、IKで形が動かない
  const still = new ModelRuntime(next);
  next.bones.forEach((b, i) => b.position.forEach((v, k) => assert.ok(Math.abs(still.boneWorldMatrices[i * 16 + 12 + k] - v) < 1e-3, b.name)));
});

test("お手本に合わせる: 腕だけなら足は変えず、そろっていれば何も変えない", () => {
  const next = matchModel(model, other, ["arms"]), leg = bones.get("左ひざ")!;
  assert.deepEqual(next.bones[leg], model.bones[leg]);
  assert.equal(matchModel(model, model, ["arms", "fingers", "legs", "lengths"]), model);
  assert.deepEqual(matchPose(model, { ...other, bones: other.bones.filter((b) => b.name !== "左ひじ") }, ["arms"], restPose).missing, ["左腕", "左ひじ"]);
});
