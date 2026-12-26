/** パスと、AIへの依頼の文。画面に触れない。 */

export const fileName = (path: string): string => path.split(/[\\/]/).at(-1)!;
export const folderOf = (path: string): string => path.replace(/[\\/][^\\/]*$/, "");

/** 同じフォルダーの、別の名前のファイル */
export const besideOf = (path: string, name: string): string => path.slice(0, -fileName(path).length) + name;

/** folder の中にあるファイルの、folder からのパス。PMXの習慣に合わせて「\\」で区切る。中になければ null */
export function relativeTo(folder: string, path: string): string | null {
  const plain = (p: string) => p.replaceAll("\\", "/").replace(/\/$/, ""), start = `${plain(folder)}/`, full = plain(path);
  return full.toLowerCase().startsWith(start.toLowerCase()) ? full.slice(start.length).replaceAll("/", "\\") : null;
}

/** 一覧に出すときの名前。同じ名前のファイルがあれば、フォルダーの名前を添える */
export function fileLabels(paths: readonly string[]): string[] {
  const names = paths.map(fileName);
  return paths.map((path, i) => (names.filter((n) => n === names[i]).length > 1 ? `${names[i]}（${fileName(folderOf(path))}）` : names[i]));
}

const lead = "検証で見つかった、次の問題を直してください。原因を調べてから、変更を提案してください。";
/** 書きかけの依頼に、直してほしい問題を足す。同じ問題は2度書かない */
export function requestToFix(draft: string, problems: readonly string[]): string {
  const text = draft.trimEnd(), start = text.includes(lead) ? text : text ? `${text}\n\n${lead}` : lead, lines = new Set(start.split("\n"));
  return [start, ...new Set(problems.map((p) => `- ${p}`).filter((l) => !lines.has(l)))].join("\n");
}
