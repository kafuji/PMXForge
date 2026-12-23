import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommands, decodeCsv, parseCsv, pickCsv, planCsv, writeCsv } from "../src/index.ts";
import type { CsvTarget, PmxModel } from "../src/index.ts";
import { makeModel } from "./fixture.ts";

const targets: readonly CsvTarget[] = ["materials", "bones", "rigidBodies", "joints", "morphs", "displayFrames"];
const plan = (m: PmxModel, text: string, mode: "merge" | "add" = "merge", chosen: Parameters<typeof planCsv>[3] = null) => planCsv(m, parseCsv(text)!, mode, chosen);

test("PMX Editor と同じ形で書く", () => {
  // PMX Editor 0.2.7.5 が書く形（値は架空のもの）
  const m = applyCommands(makeModel(), [{ op: "insert", target: "bones", items: [{
    name: "左足ＩＫ", nameEn: "left leg IK", position: [0.8765432, 1.234567, 0.3456789], parent: 0, flags: 0x3e, tailOffset: [0, 0, 1.012345],
    ik: { target: 2, loopCount: 20, limitAngle: 114.514 * Math.PI / 180, links: [{ bone: 1, limit: { min: [-Math.PI, 0, 0], max: [-0.5 * Math.PI / 180, 0, 0] } }, { bone: 0, limit: null }] },
  }] }]);
  assert.equal(writeCsv(m, "bones", [4]).split("\r\n").filter((l) => !l.startsWith(";")).join("\n"), [
    'PmxBone,"左足ＩＫ","left leg IK",0,0,0.8765432,1.234567,0.3456789,1,1,1,1,1,"センター",0,"",0,0,1.012345,0,0,0,1,"",0,0,0,0,0,1,0,0,0,0,1,0,0,"頭",20,114.514',
    'PmxIKLink,"左足ＩＫ","上半身",1,-180,-0.5,0,0,0,0', 'PmxIKLink,"左足ＩＫ","センター",0,0,0,0,0,0,0', "",
  ].join("\n"));
  // 見出しと行の列の数は同じ
  for (const t of targets) {
    const width = new Map<string, number>();
    for (const line of writeCsv(makeModel({ version: 2.1 }), t).trim().split("\r\n")) {
      const cells = line.replace(/"[^"]*"/g, "").split(","), kind = cells[0].replace(";", "");
      if (line.startsWith(";")) width.set(kind, cells.length); else assert.equal(cells.length, width.get(kind), line);
    }
  }
});

test("書いて読むと同じになる", () => {
  const m = makeModel({ version: 2.1 });
  for (const t of targets) {
    const text = writeCsv(m, t);
    assert.deepEqual(plan(m, text).commands, [], t);
    const added = plan(m, text, "add"), after = applyCommands(m, added.commands);
    assert.equal(writeCsv(after, t, added.added[t]), text, t);
  }
  // 一緒に加えたものどうしは、互いを指す
  const bones = applyCommands(m, plan(m, writeCsv(m, "bones"), "add").commands).bones;
  assert.deepEqual([bones[5].parent, bones[5].tailBone, bones[7].ik!.links[0].bone], [4, 6, 5]);
});

test("上書き・追加・保護", () => {
  const m = makeModel(), bone = (name: string, ...at: string[]) => `PmxBone,${name},,,,${at.join()},${",".repeat(31)}`;
  // 空欄の項目は変えない。同じ名前がなければ加える
  const p = plan(m, [bone('"頭"', "", "5", ""), bone('"新しい骨"', "1", "2", "3").replace("PmxBone,\"新しい骨\",", 'PmxBone,"新しい骨","new"')].join("\r\n"));
  assert.deepEqual([p.updated.bones, p.added.bones], [[2], [4]]);
  const after = applyCommands(m, p.commands);
  assert.deepEqual(after.bones[2], { ...m.bones[2], position: [0, 5, 0] });
  assert.deepEqual([after.bones[4].nameEn, after.bones[4].position], ["new", [1, 2, 3]]);
  // 名前が空欄なら、選んだものすべてに入れる
  const values = writeCsv(m, "bones", [2], { name: false, fields: ["inherit"] });
  assert.match(values, /^PmxBone,{19}0,1,1,0\.5,"センター",{16}\r$/m);
  const pasted = applyCommands(m, plan(m, values, "merge", { target: "bones", indices: [0, 1] }).commands);
  assert.deepEqual(pasted.bones.map((b) => b.inherit), [m.bones[2].inherit, m.bones[2].inherit, m.bones[2].inherit, null]);
  assert.deepEqual(pasted.bones.map((b) => b.name), m.bones.map((b) => b.name));
  assert.match(plan(m, values).notes[0], /選んでから/);
  // 名前まで書かれた行からも、項目を選んで値だけを取り出せる
  const row = parseCsv('PmxBone,"頭","head",3,0,1,2,3,1,1,0,1,1,"上半身"')!, picked = planCsv(m, pickCsv(row, "bones", ["position", "layer"])!, "merge", { target: "bones", indices: [0] });
  assert.deepEqual(applyCommands(m, picked.commands).bones[0], { ...m.bones[0], position: [1, 2, 3], layer: 3 });
  assert.equal(pickCsv(parseCsv(values)!, "bones", ["position"]), null);
  // 書いた項目だけを消せる（"" は空の文字）
  assert.equal(applyCommands(m, plan(m, `PmxMaterial,"肌",${",".repeat(24)}"",,,,`).commands).materials[0].texture, -1);
});

test("古い版の形と、ほかのアプリが書いた形を読む", () => {
  const m = makeModel();
  // 種類の名前に Pmx が付かず、モーフの中身に番号の列がない
  const old = ";Morph,…\r\nMorph,\"曲げ\",\"\",4,2\r\n;BoneMorph,…\r\nBoneMorph,\"曲げ\",\"頭\",0,1,0,30,0,0\r\n;Face,…\r\nFace,\"肌\",0,1,2,3\r\n";
  const p = plan(m, old), morph = applyCommands(m, p.commands).morphs.at(-1)!;
  assert.ok(morph.type === 2 && morph.offsets[0].bone === 2 && Math.abs(morph.offsets[0].rotation[0] - Math.sin(Math.PI / 12)) < 1e-6);
  assert.deepEqual(p.notes, ["面の1行は読み込みません"]);
  // Excel は引用符を外し、行の長さを揃える。表からのコピーは、区切りがタブになる
  const joint = ["PmxJoint", "揺れ2", "", "体", "髪", "1", "1", "2", "3", ...Array<string>(18).fill("")];
  for (const separator of [",", "\t"]) {
    const { commands, added } = plan(m, `${joint.join(separator)}\n`), made = applyCommands(m, commands).joints.at(-1)!;
    assert.deepEqual([added.joints, made.type, made.position], [[m.joints.length], 1, [1, 2, 3]]);
  }
  // 手で書いたもの: 列の途中まで、「,」の前後の空き、種類の名前の大文字と小文字
  assert.deepEqual(applyCommands(m, plan(m, 'pmxbone , "頭" , "Head", 2\n').commands).bones[2], { ...m.bones[2], nameEn: "Head", layer: 2 });
  // 範囲を外れた値は、収まる値にする
  const heavy = plan(m, 'PmxBody,"頭",,,7,99,,,-1\n'), body = applyCommands(m, heavy.commands).rigidBodies[0];
  assert.deepEqual([body.mode, body.group, body.size[0]], [m.rigidBodies[0].mode, 99 & 15, 0]);
  assert.equal(heavy.notes.length, 2);
  assert.equal(parseCsv("名前,値\r\n頭,1\r\n"), null);
  assert.equal(decodeCsv(Uint8Array.from([0x93, 0xaa])), "頭");
  // 引用符・改行・ないボーン
  const odd = applyCommands(m, [{ op: "update", target: "materials", where: { indices: [0] }, changes: [{ path: "name", value: 'a"b,c' }, { path: "memo", value: "一行目\r\n二行目" }] }]);
  assert.deepEqual(plan(odd, writeCsv(odd, "materials")).commands, []);
  assert.match(plan(m, 'PmxBody,"体2","","ないボーン",0,0,"",0,1,1,1,0,0,0,0,0,0,1,0,0,0,0').notes[0], /「ないボーン」/);
});

test("中身の行だけなら、今の中身に加える", () => {
  const m = makeModel(), after = applyCommands(m, plan(m, [
    'PmxNodeItem,"体",0,"足IK"', 'PmxNodeItem,"新しい枠",1,"笑い"', 'PmxBoneMorph,"ボーン",0,"センター",0,2,0,0,0,0', 'PmxVertexMorph,"まばたき",0,3,0,1,0', 'PmxBoneMorph,"新しいポーズ",0,"頭",0,0,0,0,0,0',
  ].join("\r\n")).commands);
  assert.deepEqual(after.displayFrames.map((f) => f.items.length), [...m.displayFrames.map((f) => f.items.length + Number(f.name === "体")), 1]);
  assert.deepEqual(after.morphs.map((x) => ("indices" in x.offsets ? x.offsets.indices : x.offsets).length), [...m.morphs.map((x) => ("indices" in x.offsets ? x.offsets.indices : x.offsets).length + Number(["ボーン", "まばたき"].includes(x.name))), 1]);
});
