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

/**
 * 画像を加えるフォルダー。区切り文字で終わるか、モデルと同じ場所なら空。
 * lists は手本にするテクスチャのパスで、近いものから並べる。初めの空でない組で、いちばん多く使われている場所にする
 */
export function imageFolder(lists: readonly (readonly string[])[]): string {
  for (const list of lists) {
    // 作者の環境の絶対パスと、モデルのフォルダーの外は、手本にしない
    const folders = list.filter((p) => p !== "" && !/^([a-z]:|[\\/])|(^|[\\/])\.\.([\\/]|$)/i.test(p)).map((p) => p.slice(0, -fileName(p).length));
    const count = (f: string) => folders.filter((x) => x === f).length;
    if (folders.length > 0) return folders.reduce((best, f) => (count(f) > count(best) ? f : best));
  }
  return "tex\\";
}
/** 2つめからは、名前の後ろに番号を付ける */
export const numbered = (name: string, n: number): string => (n < 2 ? name : name.replace(/(\.[^.]*)?$/, (ext) => `_${n}${ext}`));

/** エフェクトの割り当てに書くパス。モデルのフォルダーの中ならそこから、外なら絶対パス（.emd は、モデルと同じフォルダーに置くため） */
export const effectPathFrom = (modelPath: string | null, path: string): string => (modelPath === null ? null : relativeTo(folderOf(modelPath), path)) ?? path.replaceAll("/", "\\");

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

/** この会話の仕事をスキルにする依頼の文。書き方の決まりは、道具 draft_skill の説明にある */
export const draftRequest = (note: string): string => [
  "この会話でいちばん最近うまくいった仕事を、別のモデルでも同じように頼めるスキルにしてください。始める前に、get_state の history で、人があとから直したり戻したりしていないかを見てください。モデルは変えず、draft_skill の説明のとおりに書いて、下書きを渡してください。",
  ...(note ? [`補足（こちらを優先）:\n${note}`] : []),
].join("\n\n");

/** スキルを使う依頼の文。note は、入力欄に書いてあった補足 */
export const skillRequest = (skill: { readonly title: string; readonly body: string }, note: string): string => [
  `スキル「${skill.title}」を、開いているモデルに使ってください。次の手順書に従ってください。変更案の分け方と、返事に書くことも、手順書のとおりにしてください。`, `<skill>\n${skill.body}\n</skill>`, ...(note ? [`補足（手順書と食い違うときは、こちらを優先）:\n${note}`] : []),
].join("\n\n");
