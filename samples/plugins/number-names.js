/**
 * * 見本のプラグイン。選んだボーンに連番の名前を付ける。
 * 作り方は docs/plugins.md。使うには、このファイルを PMX Forge の画面に落とす。
 */
definePlugin({
  api: 1,
  id: "sample-number-names",
  name: "連番の見本",
  version: "1.0",
  author: "PMX Forge",
  description: "選んだボーンに、連番の名前を付ける",
  tools: [{
    id: "number-bones",
    label: "ボーンに連番を付ける",
    help: "選んだボーンの名前を、上から順に「髪1」「髪2」のようにする",
    target: "bones",
    params: {
      name: { kind: "text", label: "名前", default: "髪" },
      start: { kind: "number", label: "始まりの番号", default: 1, min: 0, max: 999, integer: true, step: 1 },
      order: { kind: "choice", label: "並べる順", default: "list", options: [{ value: "list", label: "一覧の順" }, { value: "height", label: "高い順" }] },
    },
    run({ model, selection, params, note, select }) {
      if (params.name === "") throw new Error("名前を入れてください");
      const bones = [...selection];
      if (params.order === "height") bones.sort((a, b) => model.bones[b].position[1] - model.bones[a].position[1]);
      const others = new Set(model.bones.filter((_, i) => !selection.includes(i)).map((bone) => bone.name));
      bones.forEach((index, k) => {
        const name = `${params.name}${params.start + k}`;
        if (others.has(name)) note(`「${name}」は、ほかのボーンも使っています`, "warning");
        model.bones[index].name = name;
      });
      note(`${bones.length}個のボーンの名前を付けた`);
      select("bones", bones);
    },
  }],
});
