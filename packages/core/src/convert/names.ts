/** 英語のボーン名を、短い日本語にする。モーションの名前に使える長さ（15バイト）に収めたいため。 */
const words: Readonly<Record<string, string>> = {
  hair: "髪", ponytail: "ポニテ", bangs: "前髪", skirt: "スカート", ribbon: "リボン", bow: "リボン", breast: "胸", breasts: "胸", bust: "胸", chest: "胸",
  head: "", eyebrow: "眉", eyelid: "瞼", eyelids: "瞼", eyelashes: "まつ毛", eyefold: "二重", eyeball: "目", eye: "目", jaw: "あご", chin: "あご先", lip: "唇", mouth: "口", tongue: "舌", teeth: "歯", cheek: "頬", nose: "鼻", ear: "耳", earring: "耳飾り",
  front: "前", back: "後", side: "横", middle: "中", mid: "中", center: "中", ctr: "中", upper: "上", up: "上", lower: "下", low: "下", corner: "角", inner: "内", outer: "外", inside: "内", outside: "外",
  arm: "腕", elbow: "ひじ", wrist: "手首", shoulder: "肩", finger: "指", leg: "足", thigh: "もも", knee: "ひざ", ankle: "足首", toes: "つま先", spine: "背", neck: "首", hip: "腰", hips: "腰", pelvis: "骨盤",
  adj: "補助", adjustment: "補助", twist: "捩", roll: "捩", wing: "翼", tail: "尾", necklace: "首飾り", tops: "服", coat: "コート", hood: "フード", string: "ひも", sleeve: "袖", collar: "襟", cape: "マント", root: "親", weapon: "武器", zipper: "ファスナー", feathers: "羽",
};

export function japaneseName(name: string): string {
  const parts = name.replace(/^J_(Bip|Sec|Adj|Aim|Roll)_/, (_, kind) => (kind === "Aim" ? "補助_" : kind === "Roll" ? "捩_" : "")).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Za-z])(\d)/g, "$1 $2").split(/[\s_.]+/).filter((x) => x !== "" && x.toLowerCase() !== "unused");
  let side = "", text = "", known = false;
  for (const part of parts) {
    const word = part.toLowerCase();
    if (word === "left" || word === "l") side = "左";
    else if (word === "right" || word === "r") side = "右";
    else if (word === "c") continue;
    else if (Object.hasOwn(words, word)) { text += words[word]; known = true; }
    else text += part;
  }
  return known && text !== "" ? side + text : name;
}

/** 同じ名前があれば、番号を付ける */
export function uniqueName(name: string, used: Set<string>): string {
  let made = name;
  for (let n = 2; used.has(made); n++) made = `${name}_${n}`;
  used.add(made);
  return made;
}
/** Windows でファイル名に使えない文字と、フォルダーの区切りを除く */
export const fileNameOf = (name: string): string => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+|[. ]+$/g, "") || "texture";
