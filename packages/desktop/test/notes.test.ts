import assert from "node:assert/strict";
import { test } from "node:test";
import { plainNotes } from "../src/notes.ts";

test("リリースの説明は、HTMLを文字だけにして見せる", () => {
  assert.equal(plainNotes("<h2>変更</h2>\n<ul>\n<li>A &amp; B</li>\n<li><a href=\"https://example.com\">C</a> &lt;b&gt;</li>\n</ul>"), "変更\n・A & B\n・C <b>");
});
