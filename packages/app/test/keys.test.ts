import assert from "node:assert/strict";
import { test } from "node:test";
import { keyName, showKey } from "../src/keys.ts";

const press = (key: string, code: string, held = "") => keyName({
  key, code, ctrlKey: held.includes("c"), metaKey: false, altKey: held.includes("a"), shiftKey: held.includes("s"),
});
test("キーの名前", () => {
  assert.equal(press("g", "KeyG"), "g");
  assert.equal(press("D", "KeyD", "s"), "shift+d");
  assert.equal(press("Z", "KeyZ", "cs"), "ctrl+shift+z");
  assert.equal(press("Process", "KeyG"), "g", "日本語入力がオンでも効く");
  assert.equal(press("å", "KeyA", "a"), "alt+a");
  assert.equal(press("~", "Equal", "s"), "~", "記号はShiftを含めた1文字");
  assert.equal(press("1", "Numpad1"), "numpad1");
  assert.equal(press("1", "Digit1"), "1");
  assert.equal(press("End", "Numpad1", "c"), "ctrl+numpad1");
  assert.equal(press(" ", "Space", "s"), "shift+ ");
});
test("キーの表示", () => {
  assert.equal(showKey("ctrl+shift+z"), "Ctrl+Shift+Z");
  assert.equal(showKey("numpad+"), "テンキー+");
  assert.equal(showKey("shift+ "), "Shift+Space");
});
