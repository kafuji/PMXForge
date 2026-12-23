/** 画面の設定。ポート番号が変わっても、アプリを入れ直しても残るよう、ブラウザではなくファイルに置く。 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { UserError } from "./errors.ts";
import { inOrder } from "./files.ts";
import { home, writeHome } from "./session.ts";

export type Settings = Record<string, unknown>;
const file = "settings.json", maxSize = 4 << 20;

export async function readSettings(): Promise<Settings> {
  try {
    const value = JSON.parse(await readFile(join(home(), file), "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Settings : {};
  } catch (e) {
    // まだないか、壊れていれば、初めの設定で始める。読めないだけのときに空とみなすと、次の書き込みで消してしまう
    if (e instanceof SyntaxError || (e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

/** 変わった項目だけを書き換える。null の項目は消す。changes が null なら、すべて初めの設定に戻す。 */
export const changeSettings = (changes: Settings | null): Promise<void> => inOrder(file, async () => {
  const all = changes ? { ...await readSettings(), ...changes } : {};
  const kept = Object.fromEntries(Object.entries(all).filter(([key, v]) => v !== null && key !== "__proto__"));
  if (JSON.stringify(kept).length > maxSize) throw new UserError(413, "too-large", "設定が大きすぎるため保存しませんでした");
  await writeHome(file, kept);
});
