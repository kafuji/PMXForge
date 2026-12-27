/**
 * スキル（よくある仕事の手順書）。書式は https://agentskills.io の SKILL.md。
 * 標準のものはアプリに入れ、利用者のものは設定のフォルダーに置く。ここでは読み書きするだけで、使うのは画面と MCP。
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { UserError, toUserError } from "./errors.ts";
import { inOrder, renameWithRetry } from "./files.ts";
import { home } from "./session.ts";
import { readSettings } from "./settings.ts";

export const skillFolder = (): string => join(home(), "skills");
/** 本文はそのまま依頼に入るので、長すぎるものは断る */
export const maxSkill = 64 << 10;

export interface Skill {
  /** フォルダーの名前。書式の決まりで、SKILL.md の name と同じ */
  readonly name: string;
  readonly standard: boolean;
  /** 画面に出す名前。metadata の title で、なければ name */
  readonly title: string;
  readonly description: string;
  readonly body: string;
  /** 使えない理由 */
  readonly error?: string;
}

const isName = (name: unknown): name is string => typeof name === "string" && name.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);

/** 書き方が誤っていれば、理由を投げる。 */
export function parseSkill(text: string): Omit<Skill, "standard" | "error"> {
  const wrong = (reason: string) => new UserError(400, "bad-skill", `スキルとして読めません: ${reason}`);
  if (Buffer.byteLength(text) > maxSkill) throw wrong(`大きすぎます（${maxSkill >> 10}KBまで）`);
  // 中身を見て決めてもらうので、画面に見えない文字や、並びを入れ替える文字は通さない
  if (/[\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u.test(text)) throw wrong("画面に見えない文字が入っています");
  const parts = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!parts) throw wrong("先頭に、--- で挟んだ name と description がありません");
  let head: any;
  try { head = parse(parts[1]); } catch (e) { throw wrong(`先頭の項目の書き方が誤っています（${(e as Error).message.split("\n")[0]}）`); }
  const { name, description, metadata } = head ?? {}, body = (parts[2] ?? "").trim();
  if (!isName(name)) throw wrong("name は、半角の英小文字、数字、- で、64文字までです");
  if (typeof description !== "string" || description.trim() === "" || description.length > 1024) throw wrong("description は、1〜1024文字で書いてください");
  if (body === "") throw wrong("手順の本文がありません");
  const title = metadata?.title;
  return { name, title: typeof title === "string" && title.trim() !== "" ? title.trim().slice(0, 60) : name, description: description.trim(), body };
}

export type SkillDraft = Pick<Skill, "name" | "title" | "description" | "body">;
/** 下書きを SKILL.md の文にする。読み直せないもの、加えられない名前は、理由を投げる。 */
export function draftText({ name, title, description, body }: SkillDraft): string {
  const text = `---\n${stringify({ name, description, metadata: { title } }, { lineWidth: 0 })}---\n\n${String(body).trim()}\n`;
  refuseStandard(parseSkill(text).name);
  return text;
}
function refuseStandard(name: string): void {
  if (existsSync(join(standardFolder(), name))) throw new UserError(400, "bad-skill", `標準のスキル「${name}」と名前が重なっています。name を変えてください`);
}

/** ビルドしたものからは隣の skills、ソースからは リポジトリの skills */
function standardFolder(): string {
  const here = dirname(fileURLToPath(import.meta.url)), built = join(here, "skills");
  return existsSync(built) ? built : join(here, "../../../skills");
}

async function readFolder(folder: string, standard: boolean): Promise<Skill[]> {
  const names = await readdir(folder).catch((e) => { if (e.code === "ENOENT") return [] as string[]; throw toUserError(e, folder); });
  const found = await Promise.all(names.sort().map(async (name): Promise<Skill | null> => {
    const path = join(folder, name, "SKILL.md");
    try {
      const { size } = await stat(path);
      if (size > maxSkill) throw new UserError(400, "bad-skill", `スキルとして読めません: 大きすぎます（${maxSkill >> 10}KBまで）`);
      const skill = parseSkill(await readFile(path, "utf8"));
      if (skill.name !== name) throw new UserError(400, "bad-skill", `フォルダーの名前を、SKILL.md の name と同じ「${skill.name}」にしてください`);
      return { ...skill, standard };
    } catch (e) {
      if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return null;
      return { name, standard, title: name, description: "", body: "", error: toUserError(e, path).message };
    }
  }));
  return found.filter((x) => x !== null);
}

export async function listSkills(): Promise<{ folder: string; skills: Skill[] }> {
  const folder = skillFolder(), standard = await readFolder(standardFolder(), true), taken = new Set(standard.map((x) => x.name));
  const own = (await readFolder(folder, false)).map((x) => (taken.has(x.name) ? { ...x, error: `標準のスキル「${x.name}」と名前が重なっています` } : x));
  return { folder, skills: [...standard, ...own] };
}

/** 標準のものと、利用者が中身を見て有効にしたもの。有効にしたものの名前は、画面（app/src/skills.ts）が設定に書く */
export async function usableSkills(): Promise<Skill[]> {
  const { skills } = await listSkills(), on = (await readSettings())["skills-on"];
  return skills.filter((x) => !x.error && (x.standard || (Array.isArray(on) && on.includes(x.name))));
}

/** SKILL.md の中身を、利用者のフォルダーに加える。加えただけでは、使えるようにならない。 */
export async function addSkill(text: unknown, overwrite: boolean): Promise<{ name: string }> {
  if (typeof text !== "string") throw new UserError(400, "bad-request", "SKILL.md の中身がありません");
  const { name } = parseSkill(text), folder = join(skillFolder(), name), path = join(folder, "SKILL.md");
  refuseStandard(name);
  await inOrder(path, async () => {
    if (!overwrite && existsSync(path)) throw new UserError(409, "conflict", `同じ名前のスキルがすでにあります: ${name}`);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(`${path}.tmp`, text, { mode: 0o600 });
    await renameWithRetry(`${path}.tmp`, path);
  }).catch((e) => { throw toUserError(e, path); });
  return { name };
}
export async function removeSkill(name: unknown): Promise<void> {
  // 読めないスキルも消せるように、書式ではなく、実際にあるフォルダーかどうかで確かめる
  if (typeof name !== "string" || !(await readdir(skillFolder()).catch(() => [] as string[])).includes(name)) throw new UserError(404, "not-found", "そのスキルはありません");
  const path = join(skillFolder(), name);
  await rm(path, { recursive: true }).catch((e) => { throw toUserError(e, path); });
}
