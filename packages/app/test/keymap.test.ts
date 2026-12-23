import assert from "node:assert/strict";
import { test } from "node:test";
import { assign, assignments, readKeymap } from "../src/keymap.ts";
import type { Keymap } from "../src/keymap.ts";
import { isAssignable, isTypingKey } from "../src/keys.ts";

const commands = [{ id: "move", keys: ["g"] }, { id: "redo", keys: ["ctrl+shift+z", "ctrl+y"] }, { id: "test" }];
const now = (keymap: Keymap) => Object.fromEntries(assignments(commands, keymap));
const initial = { move: ["g"], redo: ["ctrl+shift+z", "ctrl+y"], test: [] };

test("キー割り当て: ほかの操作から移し、やめると元の操作に戻る", () => {
  const moved = assign(commands, {}, "test", ["g", "ctrl+y"]);
  assert.deepEqual(now(moved), { move: [], redo: ["ctrl+shift+z"], test: ["g", "ctrl+y"] });
  assert.deepEqual(now(assign(commands, moved, "test", ["ctrl+y"])), { move: ["g"], redo: ["ctrl+shift+z"], test: ["ctrl+y"] });
  // 取られた側を初めに戻すと、取った側から外れ、変更は残らない
  const back = assign(commands, assign(commands, moved, "move", ["g"]), "redo", ["ctrl+shift+z", "ctrl+y"]);
  assert.deepEqual([now(back), back], [initial, {}]);
});
test("キー割り当て: 変えた操作どうしでも重ならない。すべて外せて、同じキーは1つになる", () => {
  const map = assign(commands, assign(commands, {}, "move", ["m", "m"]), "test", ["m"]);
  assert.deepEqual(now(map), { ...initial, move: [], test: ["m"] });
  assert.deepEqual(now(assign(commands, {}, "move", [])), { ...initial, move: [] });
});
test("壊れた保存は捨てる", () => {
  assert.deepEqual(readKeymap(null), {});
  assert.deepEqual(readKeymap({ move: "g", redo: [1], test: ["x"], gone: ["y"] }), { test: ["x"], gone: ["y"] });
});
test("割り当てられるキーと、文字の入力に使うキー", () => {
  for (const k of ["g", "ctrl+shift+z", "ctrl++", "numpad+", " ", "f5", "alt+arrowup"]) assert.ok(isAssignable(k), k);
  for (const k of ["escape", "ctrl+control", "shift+shift", "process", "alt+alt", "shift+escape"]) assert.ok(!isAssignable(k), k);
  for (const k of ["g", "shift+a", " ", "delete", "ctrl+c", "ctrl+shift+z"]) assert.ok(isTypingKey(k), k);
  for (const k of ["ctrl+s", "f3", "ctrl+,", "alt+s"]) assert.ok(!isTypingKey(k), k);
});
