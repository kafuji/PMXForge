/** AIへの手順書（スキル）。ファイルの読み書きと書式の確認は server/src/skills.ts が行う。 */
import { askAi, getState, setDraft, setSkillDraft, setSkills, showSkill, toast } from "./editor.ts";
import type { SkillEntry } from "./editor.ts";
import { ApiError, ask, serverAvailable, skillFiles } from "./server.ts";
import { allText, store, stored } from "./settings.ts";
import { draftRequest, skillRequest } from "./text.ts";

/** 利用者のスキルのうち、中身を見て有効にしたもの。MCPも、設定からこの項目を読む */
const onSkills = () => stored<string[]>("skills-on", [], allText);

/** 読んだフォルダー。管理の画面に出す */
export let skillFolder = "";

export async function loadSkills(): Promise<void> {
  if (!serverAvailable) return;
  const { folder, skills } = await skillFiles.list(), on = new Set(onSkills());
  skillFolder = folder;
  setSkills(skills.map((x) => ({ ...x, on: x.standard || on.has(x.name) })));
}
export async function setSkillOn(name: string, on: boolean): Promise<void> {
  const others = onSkills().filter((x) => x !== name);
  store("skills-on", on ? [...others, name] : others);
  await loadSkills();
}
/** SKILL.md を加え、中身を見せる。有効にするのは、利用者がそれを見てから。 */
export async function installSkill(text: string): Promise<void> {
  if (!serverAvailable) throw new Error("スキルは、アプリかコマンドから開いた画面で使えます");
  const add = (overwrite: boolean) => skillFiles.add(text, overwrite);
  const { name } = await add(false).catch(async (e) => {
    if (!(e instanceof ApiError && e.code === "conflict")) throw e;
    return await ask(`${e.message}\n新しいものに置き換えますか？`, "置き換える") ? add(true) : { name: null };
  });
  if (name === null) return;
  await setSkillOn(name, false);
  showSkill(name);
}
export async function uninstallSkill(skill: SkillEntry): Promise<void> {
  if (!await ask(`スキル「${skill.title}」を削除しますか？\nフォルダーごと消えます。`, "削除")) return;
  await skillFiles.remove(skill.name);
  await setSkillOn(skill.name, false);
}
export async function enableSkill(skill: SkillEntry): Promise<void> {
  await setSkillOn(skill.name, true);
  showSkill(null);
  toast(`スキル「${skill.title}」を、「AI」の欄から使えるようにしました`);
}

/** この会話の仕事をスキルにするよう、AIに頼む。下書きは skillDraft に届く。 */
export function askSkillDraft(): Promise<void> {
  const note = getState().draft.trim();
  setDraft("");
  return askAi(draftRequest(note), ["この仕事をスキルにする", note].filter(Boolean).join("\n"), true);
}
/** 利用者が中身を見て直したものなので、そのまま使えるようにする */
export async function saveSkillDraft(): Promise<void> {
  const { open: _, ...draft } = getState().skillDraft!;
  await skillFiles.save(draft, getState().skills.some((x) => !x.standard && x.name === draft.name));
  setSkillDraft(null);
  await setSkillOn(draft.name, true);
  toast(`スキル「${draft.title.trim()}」を保存しました。「AI」の欄の「スキル」から頼めます`);
}

/** スキルを使うよう、AIに頼む。入力欄に書きかけの文は、補足にする。 */
export function sendSkill(skill: SkillEntry): Promise<void> {
  const note = getState().draft.trim();
  setDraft("");
  return askAi(skillRequest(skill, note), [`スキル「${skill.title}」`, note].filter(Boolean).join("\n"));
}
