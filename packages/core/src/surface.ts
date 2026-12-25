/**
 * 材質タイプ（質感のヒント）の一覧。RevivR の surface-types.json と同じ値で、増やすときはここに足すだけでよい。
 * 値は「タイプ」か「タイプ/サブタイプ」。
 */
interface SurfaceType { readonly value: string; readonly label: string; readonly subtypes: readonly (readonly [name: string, label: string])[] }
const surfaceTypes: readonly SurfaceType[] = [
  { value: "skin", label: "肌", subtypes: [["mucous", "粘膜"], ["lips", "唇"]] },
  { value: "eye", label: "眼球全体", subtypes: [["iris", "虹彩"], ["white", "白目"]] },
  { value: "hair", label: "髪", subtypes: [["matte", "つや控えめ"]] },
  { value: "cloth", label: "布", subtypes: [["satin", "サテン"], ["velvet", "ベルベット"], ["knit", "ニット"], ["stocking", "ストッキング"]] },
  { value: "leather", label: "革", subtypes: [["patent", "エナメル革"]] },
  { value: "metal", label: "金属", subtypes: [["polished", "鏡面"], ["brushed", "ヘアライン"]] },
  { value: "plastic", label: "樹脂", subtypes: [["matte", "つや消し"], ["gloss", "光沢"]] },
  { value: "rubber", label: "ゴム", subtypes: [["gloss", "光沢"]] },
  { value: "glass", label: "ガラス", subtypes: [["frosted", "すりガラス"]] },
  { value: "ceramic", label: "陶磁器・歯", subtypes: [] },
];

/** 選べる値。group は、画面の一覧でのまとまり。空ならまとめない */
export interface Choice { readonly value: string; readonly label: string; readonly group: string }
export const surfaceChoices: readonly Choice[] = surfaceTypes.flatMap(({ value, label, subtypes }) => [
  { value, label, group: label }, ...subtypes.map(([name, sub]) => ({ value: `${value}/${name}`, label: `${label}（${sub}）`, group: label })),
]);
