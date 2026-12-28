/**
 * サンプルモデル「棒人間ちゃん（準標準ボーン）」（samples/stickman）を作る。すべて計算で描くので、ほかの人のデータは含まない。
 * 使い方: node tools/make-stickman.mjs
 * 標準ボーンまでをここで作り、準標準ボーンとそのウェイトは、アプリの道具「準標準ボーンを追加」で加える。
 */
import { BoneFlag, builtinPlugin, runTool } from "../packages/core/src/index.ts";
import {
  PI, abs, add, ball, body, bone, cos, cross, exp, faceOn, floor, frame, grid, groups, hypot, max, min, mix, mixAll, nothing, only, png, rgb, ring, sides, sin, skirt, smooth, solidOf, sqrt, strand, sub, times, toward, unit, vertexMorph,
  save,
} from "./sample-kit.mjs";

// ---- ボーン ----

const { Movable, Ik, LocalAxis } = BoneFlag, degree = PI / 180;
const headCenter = [0, 18.95, 0], headRadii = [2.05, 2.05, 2.05];
const spots = { waist: [0, 12, 0], neck: [0, 16.3, 0], head: [0, 17, 0] };
/** 片側の位置。左を基準に書き、右は裏返す */
const place = (x) => {
  const flip = ([a, b, c]) => [a * x, b, c], arm = [cos(-38 * degree), sin(-38 * degree), 0];
  const shoulder = [0.45, 15.75, 0], upper = [1.4, 15.55, 0], elbow = add(upper, add(times(arm, 2.8), [0, 0, 0.05])), wrist = add(upper, times(arm, 5.4));
  const reach = (along, z) => add(wrist, add(times(arm, along), [0, 0, z]));
  const fingers = [["人指", "Index", -0.33, 0.74], ["中指", "Middle", -0.11, 0.8], ["薬指", "Ring", 0.11, 0.75], ["小指", "Little", 0.33, 0.62]]
    .map(([name, en, z, length]) => ({ name, en, at: [0, 0.4, 0.72, 1].map((t) => flip(reach(0.85 + length * t, z * (1 + 0.25 * t)))) }));
  return {
    shoulder: flip(shoulder), upper: flip(upper), elbow: flip(elbow), wrist: flip(wrist), palm: flip(reach(0.9, 0)), arm: flip(arm), fingers,
    thumb: [[0.3, -0.38], [0.62, -0.66], [0.9, -0.86]].map(([along, z]) => flip(reach(along, z))),
    leg: flip([0.92, 10.9, 0]), knee: flip([0.92, 6, -0.12]), ankle: flip([0.92, 1.25, 0.15]), toe: flip([0.92, 0, -1.3]),
  };
};
const parts = sides.map(([side, en, x]) => ({ side, en, x, at: place(x) }));

bone("全ての親", "root", [0, 0, 0], null, { flags: Movable, tail: "センター" });
bone("センター", "center", [0, 8, 0], "全ての親", { flags: Movable, tail: [0, -8, 0] });
bone("上半身", "upper body", spots.waist, "センター", { tail: "首" });
bone("首", "neck", spots.neck, "上半身", { tail: "頭" });
bone("頭", "head", spots.head, "首", { tail: [0, 3, 0] });
bone("両目", "eyes", add(headCenter, [0, 3, 0]), "頭", { tail: [0, 0, -1] });
for (const { side, en, x } of parts) {
  // 目が頭の丸みに沿って動くように、回る中心は頭の中に置く
  bone(`${side}目`, `eye_${en}`, add(headCenter, [0.1 * x, 0, 0]), "頭", { flags: BoneFlag.InheritRotation, inherit: { parent: "両目", ratio: 1 }, tail: [0, 0, -1] });
}
for (const { side, en, at } of parts) {
  const local = (from, to) => ({ flags: LocalAxis, localAxis: { x: unit(sub(to, from)), z: [0, 0, -1] } });
  bone(`${side}肩`, `shoulder_${en}`, at.shoulder, "上半身", { tail: `${side}腕` });
  bone(`${side}腕`, `arm_${en}`, at.upper, `${side}肩`, { ...local(at.upper, at.elbow), tail: `${side}ひじ` });
  bone(`${side}ひじ`, `elbow_${en}`, at.elbow, `${side}腕`, { ...local(at.elbow, at.wrist), tail: `${side}手首` });
  bone(`${side}手首`, `wrist_${en}`, at.wrist, `${side}ひじ`, { ...local(at.wrist, at.palm), tail: sub(at.palm, at.wrist) });
  const finger = (name, nameEn, points) => points.slice(0, -1).forEach((from, i, all) => {
    const digit = ["１", "２", "３"][i];
    bone(`${side}${name}${digit}`, `${nameEn}${i + 1}_${en}`, from, i === 0 ? `${side}手首` : `${side}${name}${["１", "２", "３"][i - 1]}`, {
      ...local(from, points[i + 1]), tail: i + 1 < all.length ? `${side}${name}${["１", "２", "３"][i + 1]}` : sub(points[i + 1], from),
    });
  });
  finger("親指", "thumb", at.thumb);
  for (const f of at.fingers) finger(f.name, f.en.toLowerCase(), f.at);
}
bone("下半身", "lower body", spots.waist, "センター", { tail: [0, -1.8, 0] });
for (const { side, en, at } of parts) {
  bone(`${side}足`, `leg_${en}`, at.leg, "下半身", { tail: `${side}ひざ` });
  bone(`${side}ひざ`, `knee_${en}`, at.knee, `${side}足`, { tail: `${side}足首` });
  bone(`${side}足首`, `ankle_${en}`, at.ankle, `${side}ひざ`, { tail: `${side}つま先` });
  bone(`${side}つま先`, `toe_${en}`, at.toe, `${side}足首`, { tail: [0, 0, -0.5] });
}
for (const { side, en, at } of parts) {
  const bent = { min: [-PI, 0, 0], max: [-0.5 * degree, 0, 0] };
  bone(`${side}足ＩＫ`, `leg IK_${en}`, at.ankle, "全ての親", {
    flags: Movable | Ik, tail: [0, 0, 1.3], ik: { target: `${side}足首`, loopCount: 40, limitAngle: 2, links: [{ bone: `${side}ひざ`, limit: bent }, { bone: `${side}足`, limit: null }] },
  });
  bone(`${side}つま先ＩＫ`, `toe IK_${en}`, at.toe, `${side}足ＩＫ`, { flags: Movable | Ik, tail: [0, -1, 0], ik: { target: `${side}つま先`, loopCount: 3, limitAngle: 4, links: [{ bone: `${side}足首`, limit: null }] } });
}

const curve = (points, t) => { while (points.length > 1) points = points.slice(1).map((p, i) => mixAll(points[i], p, t)); return points[0]; };
const tailNames = [1, 2, 3, 4, 5], tailEn = tailNames.map((i) => `Hair${i}`);
const tail = strand((t) => curve([[0, 20.6, 1.4], [0, 21.8, 3.3], [0, 18.8, 4.3], [0, 16.2, 3], [0, 13.6, 3.7]], t), tailNames.map((i) => `後ろ髪${i}`), [1, 0, 0]);
tail.bones(tailEn, "頭");

const pleats = 16;
const hemPoint = (angle, v, fold = 0) => {
  const r = 1.13 + 1.75 * v ** 0.85 + fold * 0.13 * v * cos(pleats * angle);
  return [r * sin(angle), mix(11.95, 8.4, v), -r * 0.92 * cos(angle)];
};
const hem = skirt((angle, v) => hemPoint(angle, v), 3);
hem.bones("下半身");

// ---- 形 ----

/**
 * 折れ線に沿った円柱。両端は丸める。径と重みと模様は、付け根からの長さ d で決める。
 * front は、模様の正面が向く方向。節ごとに細かく割り、曲げたときの形を見えやすくする
 */
function tube(material, points, { columns = 24, radius, front, weights, v, step = 0.2, caps = [1, 1] }) {
  const lengths = points.slice(1).map((p, i) => hypot(...sub(p, points[i]))), total = lengths.reduce((a, b) => a + b, 0);
  const at = (d) => {
    let i = 0;
    while (i < lengths.length - 1 && d > lengths[i]) d -= lengths[i++];
    return add(points[i], times(sub(points[i + 1], points[i]), d / lengths[i]));
  };
  const [first, last] = [0, total].map((d, i) => max(...radius(d)) * caps[i]);
  const round = 5, rows = max(2, floor((total - first - last) / step));
  const stations = [
    ...Array.from({ length: round }, (_, i) => first * (1 - cos(i / round * PI / 2))),
    ...Array.from({ length: rows + 1 }, (_, i) => mix(first, total - last, i / rows)),
    ...Array.from({ length: round }, (_, i) => total - last * (1 - sin((i + 1) / round * PI / 2))),
  ];
  const narrow = (d) => sqrt(max(0, 1 - max(0, 1 - d / first, 1 - (total - d) / last) ** 2));
  grid(material, columns, stations.length - 1, {
    point: (u, r) => {
      const d = stations[floor(r * (stations.length - 1) + 0.5)], [a, b] = times(radius(d), narrow(d));
      const forward = unit(sub(at(min(total, d + 0.25)), at(max(0, d - 0.25)))), across = unit(cross(forward, front)), face = cross(across, forward);
      return add(at(d), add(times(face, a * cos(u * 2 * PI)), times(across, b * sin(u * 2 * PI))));
    },
    inside: (p) => { let best = at(0); for (let i = 1; i <= 80; i++) { const q = at(i / 80 * total); if (hypot(...sub(p, q)) < hypot(...sub(p, best))) best = q; } return best; },
    weights: (u, r) => weights(stations[floor(r * (stations.length - 1) + 0.5)]), uv: (u, r) => [u, v(stations[floor(r * (stations.length - 1) + 0.5)])],
  });
}
/** 関節ごとの重み。[ボーン, 始まる長さ, なじませる幅の半分] を付け根から並べる */
const blend = (...joints) => (d) => joints.reduce((made, [name, start, half], i) => {
  const t = i === 0 ? 1 : smooth(start - half, start + half, d);
  return [...made.map(([n, w]) => [n, w * (1 - t)]), [name, t]];
}, []);
/** 長さと模様の位置の組を、折れ線でつなぐ */
const fit = (...pairs) => (d) => { let i = 1; while (i < pairs.length - 1 && d > pairs[i][0]) i++; const [[a, from], [b, to]] = [pairs[i - 1], pairs[i]]; return mix(from, to, (d - a) / (b - a)); };
const between = (a, b) => hypot(...sub(b, a));

const front = [0, 0, -1];
ball("頭", 32, 20, headCenter, headRadii, { weights: only("頭") });
{
  const top = 16.1, bottom = 10.15, y = (d) => top - d;
  tube("胴", [[0, top, 0], [0, bottom, 0]], {
    columns: 32, front, step: 0.24, caps: [0.6, 0.8], v: (d) => d / (top - bottom),
    radius: (d) => [0.95, 1.05 + 0.3 * smooth(12.4, 10.9, y(d)) + 0.12 * smooth(13, 15.2, y(d))],
    weights: blend(["上半身", 0, 0], ["下半身", top - spots.waist[1], 0.7]),
  });
  tube("胴", [[0, 15.7, 0], [0, 17.4, 0]], { columns: 16, front, step: 0.15, v: (d) => 0.05 + d * 0.1, radius: () => [0.4, 0.4], weights: blend(["上半身", 0, 0], ["首", 0.6, 0.25], ["頭", 1.3, 0.25]) });
}
for (const { side, at } of parts) {
  // 腕。模様は、肩・ひじ・手首が、画像の決まった高さに来るようにする
  const reach = [between(at.shoulder, at.upper), between(at.upper, at.elbow), between(at.elbow, at.wrist)], upper = reach[0], elbow = upper + reach[1], wrist = elbow + reach[2];
  const armSkin = fit([0, 0], [upper, 0.1], [elbow, 0.5], [wrist, 0.9], [wrist + 0.6, 1]);
  tube(`${side}腕`, [at.shoulder, at.upper, at.elbow, at.wrist, add(at.wrist, times(at.arm, 0.3))], {
    front, radius: () => [0.42, 0.42], v: armSkin, step: 0.16,
    weights: blend([`${side}肩`, 0, 0], [`${side}腕`, upper, 0.4], [`${side}ひじ`, elbow, 0.45], [`${side}手首`, wrist, 0.25]),
  });
  tube(`${side}腕`, [add(at.wrist, times(at.arm, -0.1)), add(at.wrist, times(at.arm, 1.08))], { columns: 20, front, radius: () => [0.5, 0.24], v: (d) => 0.91 + d * 0.07, weights: only(`${side}手首`), caps: [0.6, 0.5], step: 0.12 });
  const finger = (name, points, thick) => {
    const root = sub(points[0], times(unit(sub(points[1], points[0])), 0.18)), lengths = points.map((p) => between(points[0], p) + 0.18), digits = ["１", "２", "３"].slice(0, points.length - 1);
    tube(`${side}腕`, [root, ...points], {
      columns: 10, front, radius: () => [thick, thick], v: (d) => 0.52 + d * 0.1, step: 0.05,
      weights: blend([`${side}手首`, 0, 0], ...digits.map((n, i) => [`${side}${name}${n}`, lengths[i], 0.09])),
    });
  };
  finger("親指", at.thumb, 0.14);
  for (const f of at.fingers) finger(f.name, f.at, 0.115);

  // 足。付け根の丸みは、腰の中に隠れる
  const hip = add(at.leg, [0, 0.45, 0]), ankleEnd = add(at.ankle, [0, -0.75, 0]);
  const start = 0.45, knee = start + between(at.leg, at.knee), ankle = knee + between(at.knee, at.ankle);
  tube(`${side}足`, [hip, at.leg, at.knee, at.ankle, ankleEnd], {
    front, radius: () => [0.55, 0.55], step: 0.2, v: fit([0, 0], [start, 0.05], [knee, 0.5], [ankle, 0.9], [ankle + 0.75, 0.96]),
    weights: blend(["下半身", 0, 0], [`${side}足`, start, 0.4], [`${side}ひざ`, knee, 0.55], [`${side}足首`, ankle, 0.3]),
  });
  const [x, , z] = at.ankle;
  tube(`${side}足`, [[x, 0.45, z + 0.6], [x, 0.45, at.toe[2] - 0.35]], { front: [0, 1, 0], radius: () => [0.45, 0.6], v: (d) => 0.52 + d * 0.13, weights: only(`${side}足首`), step: 0.12 });
}

// 髪。頭にかぶせた殻と、1本の後ろ髪
const { facePart, onHead, morphs } = faceOn(headCenter, headRadii);
{
  const hairline = (yaw) => { const a = abs(yaw); return mix(0.42 - 0.2 * abs(sin(yaw * 3.6 + 0.7)), -0.55, smooth(0.8, 1.15, a)) - 0.12 * smooth(2, PI, a); };
  grid("髪", 64, 14, {
    point: (u, v) => { const yaw = u * 2 * PI - PI; return onHead(yaw, mix(PI / 2, hairline(yaw), v), 0.1 + 0.08 * sin(v * PI)); },
    inside: () => headCenter, weights: only("頭"), uv: (u, v) => [u * 6, v * 0.45], edge: (u, v) => (v === 1 ? 0.6 : 1),
  });
  tail.shape("髪", "頭", (t) => (0.3 + 0.5 * smooth(0, 0.35, t)) * sqrt(max(0, 1 - ((t - 0.02) / 0.98) ** 4)));
  const knot = [0, 21, 1.5];
  ball("リボン", 14, 8, knot, [0.36, 0.36, 0.36], { weights: only("頭") });
  for (const [, , x] of sides) ball("リボン", 16, 10, add(knot, [0.95 * x, 0.35, 0]), [0.85, 0.6, 0.24], { weights: only("頭") });
}

// スカートと、腰の帯
grid("スカート", 96, 14, {
  point: (u, v) => hemPoint(u * 2 * PI, v, 1), inside: (p) => [0, p[1] - 0.5, 0], weights: (u, v) => hem.weights(u, v, "下半身"),
});
ring("リボン", 32, 6, [0, 11.95, 0], 1.12, 0.13, { weights: only("下半身") });

// 顔。閉じた目は、目の光を線の中にたたんで隠す
for (const { side, x } of parts) {
  const eye = [0.36 * x, -0.03], wink = x > 0 ? "winkL" : "winkR", hide = (y) => () => [0, y, -0.12];
  const line = (a, b) => [a * 0.15, -0.08 + 0.05 * a * a + b * 0.018], arch = (a, b) => [a * 0.15, 0.05 - 0.11 * a * a + b * 0.02];
  const dot = () => [0.75, 0.25], shut = { blink: hide(-0.08), smile: hide(0.05), [wink]: hide(0.05) };
  facePart("顔", eye, 0.03, 16, 3, (a, b) => [a * 0.105, b * 0.175], (a, b) => [0.25 + a * 0.23, 0.5 - b * 0.46], { blink: line, smile: arch, [wink]: arch }, `${side}目`);
  facePart("顔", eye, 0.045, 10, 1, (a, b) => [-0.032 + a * 0.04, 0.075 + b * 0.05], dot, shut, `${side}目`);
  facePart("顔", eye, 0.045, 8, 1, (a, b) => [0.036 + a * 0.02, -0.075 + b * 0.024], dot, shut, `${side}目`);
  facePart("頬", [0.66 * x, -0.25], 0.02, 14, 2, (a, b) => [a * 0.16, b * 0.1], (a, b) => [0.5 + a * 0.5, 0.5 - b * 0.5]);
}
const lips = (wide, high, y = 0) => (a, b) => [a * wide, y + b * high];
facePart("顔", [0, -0.27], 0.03, 20, 3, (a, b) => [a * 0.1, -0.02 + 0.05 * a * a + b * 0.014], (a, b) => [0.75 + a * 0.2, 0.75 - b * 0.2], {
  a: (a, b) => [a * 0.1, b > 0 ? 0.01 + b * 0.012 : 0.01 + b * 0.15], i: lips(0.14, 0.035), u: lips(0.045, 0.05), e: lips(0.11, 0.065), o: lips(0.07, 0.095, -0.02),
});

// ---- テクスチャ ----

const [paper, teal, coral, gold, ink, iris, mouth, hairDark, hairLight, navy, sky] = [0xfff3e4, 0x1fa9a4, 0xf0685f, 0xeda72c, 0x2f2a4c, 0x7763b8, 0x9c4650, 0x4b3f63, 0x8a7bb0, 0x34406e, 0x8fb4e8].map(rgb);
const near = (v, at, half) => 1 - smooth(half * 0.7, half, abs(v - at));
/**
 * 変形を見るための模様。市松の1マスはほぼ正方形で、縦横のつぶれがわかる。正面の太い線と背中の破線で、ねじれがわかる。
 * bands は関節の位置で、輪の形のつぶれがわかる
 */
const pattern = (color, columns, rows, bands) => png(256, 1024, (u, v) => {
  const line = max(near(u, 0, 0.035), near(u, 1, 0.035)), dashes = near(u, 0.5, 0.02) * smooth(-0.1, 0.1, sin(v * rows * PI + 0.5 * PI));
  const check = sin(u * columns * PI) * sin(v * rows * PI), square = smooth(-0.04, 0.04, check);
  return mixAll(mixAll(paper, color, 0.42 * square), mixAll(color, ink, 0.12), max(line, dashes, ...bands.map((at) => near(v, at, 0.011))));
});
const textures = {
  "body.png": pattern(gold, 12, 10, [(16.1 - spots.waist[1]) / 5.95]),
  "arm_l.png": pattern(teal, 8, 20, [0.1, 0.5, 0.9]), "arm_r.png": pattern(coral, 8, 20, [0.1, 0.5, 0.9]),
  "leg_l.png": pattern(teal, 8, 26, [0.05, 0.5, 0.9]), "leg_r.png": pattern(coral, 8, 26, [0.05, 0.5, 0.9]),
  "skirt.png": png(512, 256, (u, v) => {
    const fold = 0.5 - 0.5 * cos(u * pleats * 2 * PI), lines = max(near(v, 0.86, 0.022), near(v, 0.93, 0.01), 0.3 * near(v, 0.33, 0.012), 0.3 * near(v, 0.66, 0.012));
    return mixAll(mixAll(navy, times(navy, 0.72), fold), sky, lines);
  }),
  "hair.png": png(64, 256, (u, v) => {
    const strands = 0.5 + 0.5 * cos(u * 2 * PI * 5) * sin(u * 2 * PI * 3 + v * 2);
    return mixAll(mixAll(hairDark, hairLight, smooth(0.1, 1, v) * 0.8), hairDark, 0.3 * strands);
  }),
  "hair_s.png": png(64, 64, (u, v) => { const x = u * 2 - 1, y = v * 2 - 1, light = exp(-(((y + 0.42 + 0.25 * x * x) / 0.16) ** 2)) * 0.22 * smooth(1, 0.5, hypot(x, y)); return [light, light, light * 1.1]; }),
  // 左が瞳、右上が目の光、右下が口
  "face.png": png(128, 128, (u, v) => (u < 0.5 ? mixAll(ink, iris, smooth(0.45, 0.95, v) * 0.85) : v < 0.5 ? [1, 1, 1] : mouth)),
  "cheek.png": png(64, 64, (u, v) => [1, 0.52, 0.56, smooth(1, 0.25, hypot(u * 2 - 1, v * 2 - 1))]),
  "toon.png": png(8, 64, (u, v) => mixAll([1, 1, 1], rgb(0xd3cbe0), smooth(0.46, 0.56, v))),
};
const texture = (name) => Object.keys(textures).indexOf(name);

// ---- 材質 ----

const solid = solidOf(texture("toon.png")), outline = [0.3, 0.26, 0.42, 1];
const skin = (name, nameEn, file, memo) => ({ ...solid, name, nameEn, texture: texture(file), edgeColor: outline, memo });
const flatColor = (color) => ({ diffuse: [...color, 1], ambient: times(color, 0.5) });
const looks = [
  { ...solid, name: "頭", nameEn: "Head", ...flatColor(paper), edgeColor: outline },
  skin("胴", "Torso", "body.png", "正面の太い線と背中の破線で、ねじれを見る"),
  skin("左腕", "Arm_L", "arm_l.png", "太い輪は、肩・ひじ・手首の位置"), skin("右腕", "Arm_R", "arm_r.png", ""),
  skin("左足", "Leg_L", "leg_l.png", "太い輪は、足の付け根・ひざ・足首の位置"), skin("右足", "Leg_R", "leg_r.png", ""),
  { ...solid, name: "スカート", nameEn: "Skirt", flags: 0x1f, texture: texture("skirt.png"), edgeColor: [0.12, 0.14, 0.28, 1] },
  { ...solid, name: "髪", nameEn: "Hair", flags: 0x1f, texture: texture("hair.png"), sphereTexture: texture("hair_s.png"), sphereMode: 2, edgeColor: [0.18, 0.14, 0.26, 1] },
  { ...solid, name: "リボン", nameEn: "Ribbon", ...flatColor(gold), specular: [0.12, 0.12, 0.12], specularPower: 20, edgeColor: [0.55, 0.3, 0.1, 1] },
  { ...solid, name: "顔", nameEn: "Face", flags: 0, texture: texture("face.png"), sharedToon: true, toon: 9, memo: "目と口。モーフで動く" },
  { ...solid, name: "頬", nameEn: "Cheek", flags: 0, diffuse: [1, 1, 1, 0.55], texture: texture("cheek.png"), sharedToon: true, toon: 9, memo: "「照れ」で濃くなる" },
];

// ---- 剛体とジョイント ----

const capsule = (name, nameEn, radius, from, to) => body(name, nameEn, groups.body, 2, [radius, max(0.1, between(from, to) - radius), 0], mixAll(from, to, 0.5), toward(from, to));
body("頭", "Head", groups.body, 0, [2.05, 0, 0], headCenter, [0, 0, 0]);
body("上半身", "UpperBody", groups.body, 2, [0.95, 1.9, 0], [0, 14.1, 0], [0, 0, 0]);
body("下半身", "LowerBody", groups.body, 0, [1, 0, 0], [0, 11.2, 0], [0, 0, 0]);
for (const { side, en, at } of parts) {
  capsule(`${side}腕`, `Arm_${en}`, 0.42, at.upper, at.elbow);
  capsule(`${side}ひじ`, `Elbow_${en}`, 0.42, at.elbow, at.palm);
  // 布が骨と骨の間でたるんでも足が突き抜けないように、見た目より太くする
  capsule(`${side}足`, `Leg_${en}`, 0.75, at.leg, at.knee);
  capsule(`${side}ひざ`, `Knee_${en}`, 0.55, at.knee, at.ankle);
}
tail.bodies(tailEn, "頭", 0.4, 0.3);
hem.bodies("下半身", [75, 40, 30]);

// ---- モーフと表示枠 ----

const changed = (name, change) => ({ ...nothing, ...change, material: looks.findIndex((m) => m.name === name) });
/** 掛け算で、透明にして消す */
const gone = { operation: 0, diffuse: [1, 1, 1, 0], specular: [1, 1, 1], specularPower: 1, ambient: [1, 1, 1], edgeColor: [1, 1, 1, 0], edgeSize: 0, textureTint: [1, 1, 1, 1], sphereTint: [1, 1, 1, 1], toonTint: [1, 1, 1, 1] };
const allMorphs = [
  ...[["まばたき", "Blink", "blink"], ["笑い", "Smile", "smile"], ["ウィンク", "Wink", "winkL"], ["ウィンク右", "WinkR", "winkR"]].map(([name, en, key]) => vertexMorph(name, en, 2, morphs[key])),
  ...[["あ", "A", "a"], ["い", "I", "i"], ["う", "U", "u"], ["え", "E", "e"], ["お", "O", "o"]].map(([name, en, key]) => vertexMorph(name, en, 3, morphs[key])),
  { name: "照れ", nameEn: "Blush", panel: 4, type: 8, offsets: [changed("頬", { diffuse: [0, 0, 0, 0.45] })] },
  { name: "棒だけ", nameEn: "BodyOnly", panel: 4, type: 8, offsets: ["スカート", "髪", "リボン"].map((name) => changed(name, gone)) },
];
const displayFrames = [
  { ...frame("Root", "Root", /^全ての親$/), special: true },
  { name: "表情", nameEn: "Exp", special: true, items: allMorphs.map((_, index) => ({ kind: "morph", index })) },
  frame("センター", "Center", /^センター$/), frame("ＩＫ", "IK", /ＩＫ$/), frame("体(上)", "Upper Body", /^(上半身|首|頭|両目|左目|右目)$/), frame("腕", "Arms", /^[左右](肩|腕|ひじ|手首)$/), frame("指", "Fingers", /指/),
  frame("体(下)", "Lower Body", /^下半身$/), frame("足", "Legs", /^[左右](足|ひざ|足首|つま先)$/), frame("髪", "Hair", /髪/), frame("スカート", "Skirt", /^スカート/),
];

// ---- 書き出し ----

/** 準標準ボーンを、アプリの道具ですべて加える */
async function finish(model) {
  const tool = builtinPlugin.tools.find(({ id }) => id === "add-bones");
  const { draft, notes } = await runTool(tool, model, [], { bones: tool.params.bones.options.map(({ value }) => value) });
  for (const { text, level } of notes) if (level === "warning") throw new Error(text);
  return draft;
}
const comment = `PMX Forge のサンプルモデル「棒人間ちゃん（準標準ボーン）」\r
\r
標準ボーンと準標準ボーンを一通り持つ、動作確認用の人型です。\r
体の模様は、曲げたときのつぶれ（市松）、ねじれ（正面の太い線と背中の破線）、関節の位置（太い輪）を見るためのものです。水色がモデルの左、赤が右です。\r
表情「棒だけ」で、スカートと髪を消せます。\r
\r
tools/make-stickman.mjs が計算で作ったもので、ほかの人のデータは含みません。\r
CC0 1.0（著作権を放棄しています）。改造、再配布、商用利用など、断りなく自由に使えます。`;
const commentEn = `Sample model for PMX Forge: a humanoid with the standard and semi-standard bones.\r
\r
Checks show squashing, the front line shows twisting, and the thick rings mark the joints. Teal is the model's left, red is its right.\r
The "BodyOnly" morph hides the skirt and the hair.\r
\r
Generated by tools/make-stickman.mjs. Contains no third-party data.\r
CC0 1.0: no rights reserved. Use it freely for any purpose.`;
await save({ folder: "stickman", file: "stickman", info: { name: "棒人間ちゃん（準標準ボーン）", nameEn: "Stickman-chan", comment, commentEn }, textures, looks, morphs: allMorphs, displayFrames, finish });
