import assert from "node:assert/strict";
import { test } from "node:test";
import { dropPosition, moveRows } from "../src/rows.ts";

test("行を落とす位置: まとめる、動かない、絞り込み中", () => {
  const all = [0, 1, 2, 3, 4, 5], at = (moving: number[], k: number, shown = all) => {
    const set = new Set(moving), to = dropPosition(shown, set, k);
    return to === null ? null : moveRows(all, set, to).join("");
  };
  assert.equal(at([1, 2], 5), "034125");
  assert.equal(at([4], 0), "401235");
  assert.equal(at([1, 4], 6), "023514");
  assert.equal(at([1, 4], 2), "014235");
  for (const k of [1, 2, 3]) assert.equal(at([1, 2], k), null);
  assert.equal(at([5], 1, [0, 3, 5]), "012534");
  assert.equal(at([0], 2, [0, 3]), "123045");
});
