---
name: check-surface
description: 法線とUVを点検して直す。陰影の線や黒ずみ、裏返った面、絵のずれやはみ出しがあるとき、部品をつないだあとや変換したあとの仕上げに使う
metadata:
  title: 法線とUVの点検
---

# 法線とUVの点検

陰影とテクスチャの崩れを見つけて直す。頂点の位置とつながりは変えない。人が範囲を指しているか、材質を選んでいれば、そこだけを調べる。

## 1. 調べる

1. inspect_mesh を checks: ["normals", "uv", "shape"] で呼び、件数を控える（最後に比べる）。
2. warning を先に見る。info は、わざとそうしたことが多い。人の困りごとに関わるものだけを扱う。
3. 気になる場所を画像で見る。数字だけで直さない。
   - a. 法線: screenshot の mesh にその範囲を入れ、ふつうの見え方（paint: false）、shading: "normals"、"facing" で撮る。
   - b. UV: view_uv で、線がテクスチャの絵に合っているかを見る。細かい所は zoom: true。

## 2. 直すか決める

| 見つかったもの | 直すとき | 直さないとき |
| --- | --- | --- |
| zeroNormal | 黒ずむか、ほかのアプリで崩れる。repairNormals | 顔の陰影を消すために、わざと0にしてある |
| longNormal | ほかのアプリでも使うと言われた。repairNormals | MMDだけで使う |
| againstFace | facing で裏に見える面は flipFaces。表なのに暗い面は recalcNormals | 顔や髪で、陰影のために法線をそろえてある |
| windingMismatch | 裏返っている側だけを選んで flipFaces | 薄い板を裏表で重ねてある |
| normalSeam | 見た目に線が出ている。recalcNormals を、線の両側を含む範囲に | 服の縁、折り目、材質の境目で、線が自然に見える |
| uvOutside | 整数だけずれている。wrapUv | くり返しの模様（布、チェック）。1つのかたまりが何枚分にも広がっている |
| uvStretch | 絵が流れて見える。relaxUv（縁は動かない）。単色か模様の面なら projectUv | 絵が描き込まれていて、今の見た目が正しい |
| uvOverlap、uvMirrored | 人が、片側だけに絵を入れたいと言っている | 左右で絵を使い回している。ふつうはこちら |

1. 顔の法線は、特に慎重に扱う。全体を recalcNormals すると、鼻や頬に余計な影が出ることが多い。必要な所だけを選ぶ。
2. 部品どうしのつなぎ目の線は、正しいほうを手本に copyNormals を使う。つなぎ目の頂点を grow: 1〜2 で選び、from に手本の材質を書く。まわりとの差は smoothNormals でならす。
3. 角をくっきりさせたいときだけ、recalcNormals に split: true を付ける。頂点が増える。

## 3. 直す

1. 直し方は propose_edit の editMesh で書く。書き方は get_schema の target: "mesh"。
2. 同じ理由の直しを1つの変更案にまとめる。法線とUVは分ける。理由には、どこを、なぜ直すかを書く。

## 4. 確かめて、伝える

1. 同じ範囲で inspect_mesh をもう一度行い、前と比べる。
2. 前と同じ向きで screenshot を撮り、見た目がよくなったかを見る。悪くなっていたら undo_last_ai_edit で戻し、範囲を狭めてやり直す。
3. 返事には、直した場所、直さずに残したものとその理由、人に見てほしい所を短く書く。
