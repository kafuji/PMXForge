import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { changeSettings } from "../src/settings.ts";
import { addSkill, listSkills, parseSkill, removeSkill, usableSkills } from "../src/skills.ts";

let home: string;
before(async () => { home = process.env.PMXFORGE_HOME = await mkdtemp(join(tmpdir(), "pmxforge-skills-")); });
after(() => rm(home, { recursive: true, force: true }));
const skill = (name: string, body = "手順") => `---\nname: ${name}\ndescription: >\n  折り返した\n  説明\nmetadata:\n  title: 私の仕事\n---\n\n${body}\n`;
const own = async () => (await listSkills()).skills.filter((x) => !x.standard);

test("スキル: 書式の確認", () => {
  assert.deepEqual(parseSkill(`\uFEFF${skill("my-work").replaceAll("\n", "\r\n")}`), { name: "my-work", title: "私の仕事", description: "折り返した 説明", body: "手順" });
  assert.equal(parseSkill("---\nname: a\ndescription: b\n---\nc").title, "a");
  for (const text of ["# 見出しだけ", skill("My Work"), skill("../a"), skill("a", ""), "---\nname: a\n---\nb", "---\nname: a\ndescription: b: c\n---\nd", skill("a", "\u202e隠す"), skill("a", "\u{e0041}"), skill("a", "あ".repeat(30_000))])
    assert.throws(() => parseSkill(text), /スキルとして読めません/, text.slice(0, 60));
});

test("スキル: 加える、有効にしてから使える、重なり、削除", async () => {
  const standard = (await usableSkills()).map((x) => x.name);
  assert.ok(standard.length >= 3 && (await listSkills()).skills.every((x) => !x.error), "標準のスキルは、どれも読める");

  assert.deepEqual(await addSkill(skill("my-work"), false), { name: "my-work" });
  await assert.rejects(addSkill(skill("my-work"), false), /すでにあります/);
  await addSkill(skill("my-work", "新しい手順"), true);
  await assert.rejects(addSkill(skill(standard[0]), true), /標準のスキル/);
  assert.equal((await own())[0].body, "新しい手順");
  assert.deepEqual((await usableSkills()).map((x) => x.name), standard, "有効にするまで、AIには見せない");
  await changeSettings({ "skills-on": ["my-work"] });
  assert.deepEqual((await usableSkills()).map((x) => x.name), [...standard, "my-work"]);

  await mkdir(join(home, "skills", "wrong"));
  await writeFile(join(home, "skills", "wrong", "SKILL.md"), skill("other"));
  await writeFile(join(home, "skills", "memo.txt"), "");
  assert.deepEqual((await own()).map((x) => [x.name, x.error !== undefined]), [["my-work", false], ["wrong", true]]);
  for (const name of ["..", "", ".", "../skills", "none"]) await assert.rejects(removeSkill(name), /ありません/, name);
  await removeSkill("wrong");
  await removeSkill("my-work");
  assert.deepEqual(await own(), []);
});
