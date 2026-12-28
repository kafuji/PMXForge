/** 名前の意味。作者の違うモデルどうしで、同じ役割のものを見つけるのに使う。 */

/** 上ほど細かいものを先に読む。読んだ所は、下の行では読まない */
const words: readonly (readonly [meaning: string, pattern: RegExp, also?: string])[] = [
  ["前髪", /前髪|髪 ?前|bangs?|fringe|(?:front|f) ?hair|(?:hair|kami) ?(?:front|mae)/g, "髪"], ["後ろ髪", /後ろ?髪|髪 ?後ろ?|後ろ?毛|襟足|えりあし|back ?hair|(?:hair|kami) ?(?:back|usiro|ushiro)/g, "髪"],
  ["横髪", /横髪|髪 ?横|もみあげ|揉み上げ|momiage|side ?hair|(?:hair|kami) ?(?:side|yoko)|side ?burns?/g, "髪"], ["ツインテール", /ツイン ?テ(?:ール|イル)?|おさげ|twin ?tails?/g, "髪"],
  ["ポニーテール", /ポニー ?テ(?:ール|イル)?|ポニテ|pony ?tails?/g, "髪"], ["アホ毛", /[アあ][ホほ]毛|ahoge/g, "髪"],
  ["白目", /白目|しろめ|eyes? ?whites?|white ?eyes?|sclera/g], ["ハイライト", /ハイライト|high ?lights?|hl|目光/g], ["眉", /眉毛?|まゆげ?|マユ|mayu|(?:eye ?)?brows?/g],
  ["まつげ", /(?:まつ|睫)[げ毛]?|マツゲ|mat(?:u|su)ge|アイライン|(?:eye ?)?lash(?:es)?|eye ?lines?/g], ["靴下", /靴下|ソックス|ニーソ|タイツ|ストッキング|socks?|stockings?|tights/g],
  ["下着", /下着|ショーツ|ぱんつ|ブラジャー|パンティ|underwear|panty|panties|lingerie/g], ["手袋", /手袋|グローブ|gloves?/g], ["ネクタイ", /ネクタイ|neck ?ties?/g],
  // 表情のために重ねるものと影は、下の部位とは別の役割
  ["重ね", /影|涙|汗|よだれ|青ざめ|ハート|星|しいたけ|(?:ぐる){2}|(?:きら|キラ){1,2}|shadows?|shade|tears?|sweat|drool|juice|hearts?|stars?|kira|tatt?oo|fx/g],
  ["目", /瞳|目|hitomi|eyes?|iris|pupils?/g], ["髪", /髪|ヘアー?|hair|kami/g], ["顔", /顔|かお|face/g], ["舌", /舌|ベロ|tongue/g], ["歯", /歯|teeth|tooth/g], ["口", /口|(?<!陰)唇|mouth|lips?/g],
  ["頬", /頬|照れ|ほほ|tere|cheeks?|blush/g], ["爪", /爪|nails?/g], ["スカート", /スカート|裙|skirt|skt/g], ["ズボン", /ズボン|パンツ|pants|trousers|shorts/g], ["靴", /靴|くつ|ブーツ|shoes?|boots?/g],
  ["袖", /袖|sleeves?/g], ["リボン", /リボン|ribbons?|ribon/g], ["帽子", /帽子|hat/g], ["眼鏡", /眼鏡|メガネ|glasses/g], ["マント", /マント|ケープ|cape|cloak/g], ["ベルト", /ベルト|belt/g],
  ["服", /服|衣装|シャツ|ジャケット|ワンピース|cloth(?:es|ing)?|dress|costume|shirt|jacket/g], ["胸", /胸|乳(?!首)|mune|おっぱい|breasts?|bust|oppai/g], ["尻", /お?尻(?!尾)|hips?|butt/g],
  ["尻尾", /尻尾|しっぽ|シッポ|tail/g], ["羽", /羽|翼|wings?/g], ["耳", /耳|みみ|mimi|ears?/g], ["肌", /肌|体|身体|素体|skin|body/g],
];

/** 全角と半角、大文字と小文字、区切りの違いを除き、英語の左右を漢字にする。番号と左右は残す */
export function plainName(name: string): string {
  return name.normalize("NFKC").replace(/[髮发]/g, "髪").replaceAll("后", "後").replaceAll("侧", "横").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/(?<![a-z])(?:left|l)(?![a-z])/g, "左").replace(/(?<![a-z])(?:right|r)(?![a-z])/g, "右").trim();
}
export const tightName = (name: string): string => {
  const plain = plainName(name).replaceAll(" ", ""), side = /[左右]/.exec(plain);
  // 髪左 と 左髪 を、同じとみなす
  return side && !plain.includes("左右") ? side[0] + plain.replace(side[0], "") : plain;
};
/** 番号、左右、前後を除いた、まとまりの名前。何も残らなければ空 */
export const stemOf = (name: string): string => plainName(name).replace(/[左右]/g, "").replace(/\p{N}+/gu, " ").replace(/(?<![a-z])[a-z](?![a-z])/g, " ")
  .replace(/(?:^| )[裏横] /g, " ").replace(/(?<=\p{L}{2})[前後横]+(?=$| )/gu, "").replace(/ +/g, " ").trim();

export interface Meaning { readonly all: ReadonlySet<string>; /** いちばん後ろの言葉。「髪リボン」ならリボン */ readonly head: string | null }
export function meaningOf(name: string): Meaning {
  let rest = plainName(name).replace(/[左右\p{N}]+/gu, " ").replace(/ +/g, " ").trim();
  const all = new Set<string>();
  let head: string | null = null, last = -1;
  for (const [meaning, pattern, also] of words) {
    rest = rest.replace(pattern, (found, ...rest_) => {
      const at = rest_.find((x) => typeof x === "number") as number, whole = rest_.at(-1) as string;
      // 短い英語が、別の単語の一部になっている所（ear と year、hat と that）は読まない
      if (/^[a-z]/.test(found) && /[a-z]/.test(whole[at - 1] ?? "") || /[a-z]$/.test(found) && /[a-z]/.test(whole[at + found.length] ?? "")) return found;
      all.add(meaning);
      if (also) all.add(also);
      if (at > last) { last = at; head = meaning; }
      return "\u0000".repeat(found.length);
    });
  }
  return { all, head };
}
const wider = new Map(words.flatMap(([meaning, , also]) => (also ? [[meaning, also] as const] : [])));
/** 意味の近さ。0なら、共通する意味がない。「髪リボン」は、髪よりリボンに近い */
export function closeness(a: Meaning, b: Meaning): number {
  const both = [...a.all].filter((x) => b.all.has(x)).length;
  return both === 0 ? 0 : both / (a.all.size + b.all.size - both) + (a.head === b.head || wider.get(a.head ?? "") === b.head || wider.get(b.head ?? "") === a.head ? 0.1 : 0);
}
/** これ以上なら、同じ役割とみなす */
export const closeEnough = 0.55;
