# SPDX-License-Identifier: GPL-3.0-or-later
"""メッシュを、PMXの向きと単位の配列にして読む。"""
import bpy
import numpy as np


def _get(data, attr, count, dtype=np.float32):
    out = np.empty(count, dtype)
    data.foreach_get(attr, out)
    return out


def _attr(me, name, field, count, dtype, fallback):
    """属性の生の配列から読む。me.loops などから読むより2桁速い。"""
    a = me.attributes.get(name)
    return _get(a.data, field, count, dtype) if a and len(a.data) * (3 if field == "vector" else 1) == count else fallback()


def _to_pmx(co, matrix, scale=None):
    """scale がなければ、向きだけを直す。"""
    m = np.array(matrix, np.float32)[(0, 2, 1), :]
    out = co.reshape(-1, 3) @ m[:, :3].T
    return out if scale is None else (out + m[:, 3]) / np.float32(scale)


def _matrix(obj):
    """モデルの親（mmd_tools の Root）から見た位置。モデルごと動かしていても変わらない。"""
    root = obj
    while root and getattr(root, "mmd_type", "NONE") != "ROOT":
        root = root.parent
    return root.matrix_world.inverted() @ obj.matrix_world if root else obj.matrix_world


def _is_edge_preview(modifier):
    return modifier.name.startswith("mmd_edge_preview")


def shaping(obj):
    """形を作るモディファイア（ミラーなど）があるか。あれば、かけた後の形を送る。"""
    return any(m.show_viewport and m.type != "ARMATURE" and not _is_edge_preview(m) for m in obj.modifiers)


def waiting(obj):
    """今は正しい形を読めないなら、その理由。モディファイアをかけた後の形には、ポーズとシェイプキーも混ざる。"""
    if not shaping(obj):
        return ""
    if any(m.show_viewport and _is_edge_preview(m) for m in obj.modifiers):
        return "エッジのプレビューを切ると反映します"
    keys = obj.data.shape_keys.key_blocks if obj.data.shape_keys else ()
    chosen = obj.active_shape_key_index > 0 and (obj.show_only_shape_key or obj.mode == "EDIT")
    if chosen or any(k.value != 0 and not k.mute and not k.name.startswith("mmd_") for k in keys[1:]):
        return "シェイプキーを Basis（値 0）に戻すと反映します"
    for m in obj.modifiers:
        arm = m.object if m.type == "ARMATURE" and m.show_viewport else None
        if arm and arm.data.pose_position == "POSE" and any(abs(a - b) > 1e-3 for p in arm.pose.bones for x, y in zip(p.matrix, p.bone.matrix_local) for a, b in zip(x, y)):
            return "ポーズを初期に戻すと反映します"
    return ""


class Source:
    """読むあいだだけ使う、メッシュの写し。plain は、元のメッシュそのままか。"""

    def __init__(self, obj):
        self.plain = not shaping(obj)
        if self.plain:
            if obj.mode == "EDIT":
                obj.update_from_editmode()  # 元のメッシュのUVは編集モードでは読めないので、写し（中身は共有なので一瞬）から読む
            self.owner = obj
        else:
            self.owner = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())

    def __enter__(self):
        return self.owner.to_mesh(), self.plain

    def __exit__(self, *_):
        self.owner.to_mesh_clear()


def shape(obj, sent, scale):
    """今の形と、面のつながりが変わったか。変わっていなければ、三角形は読まない。"""
    with Source(obj) as (me, plain):
        keys = obj.data.shape_keys.key_blocks if plain and obj.data.shape_keys else None
        verts, loops, faces, matrix = len(me.vertices), len(me.loops), len(me.polygons), _matrix(obj)
        co = _get(keys[0].points, "co", verts * 3) if keys else _attr(me, "position", "vector", verts * 3, np.float32, lambda: _get(me.vertices, "co", verts * 3))
        layer = me.uv_layers.active if me.uv_layers else None
        uv = _get((next((x for x in me.uv_layers if x.active_render), layer)).uv, "vector", loops * 2) if layer else np.zeros(loops * 2, np.float32)
        uv[1::2] = 1 - uv[1::2]
        normal = _to_pmx(_get(me.corner_normals, "vector", loops * 3), matrix.to_3x3().inverted_safe().transposed().to_4x4())
        if any(abs(x - 1) > 1e-5 for x in matrix.to_scale()):
            normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
        slots = max(1, len(obj.material_slots))
        out = {
            "co": _to_pmx(co, matrix, scale).ravel(), "uv": uv, "normal": normal.ravel(),
            "loopVert": _attr(me, ".corner_vert", "value", loops, np.int32, lambda: _get(me.loops, "vertex_index", loops, np.int32)),
            "start": _get(me.polygons, "loop_start", faces, np.int32),
            "slot": np.clip(_attr(me, "material_index", "value", faces, np.int32, lambda: np.zeros(faces, np.int32)), 0, slots - 1),
        }
        rebuilt = any(k not in sent or not np.array_equal(out[k], sent[k]) for k in ("loopVert", "start", "slot"))
        if rebuilt:
            me.calc_loop_triangles()
            count = len(me.loop_triangles)
            tris, poly = _get(me.loop_triangles, "loops", count * 3, np.int32), _get(me.loop_triangles, "polygon_index", count, np.int32)
            if not matrix.is_negative:  # 軸の入れ替えで裏返るので、回る向きを逆にする
                tris = tris.reshape(-1, 3)[:, ::-1].ravel()
            out.update(tris=tris, poly=poly, mat=out["slot"][poly])
        return out, rebuilt


def details(obj, scale):
    """ウェイトとシェイプキー。頂点ごとに読むので遅い。"""
    with Source(obj) as (me, plain):
        out, start, group, weight = {}, [0], [], []
        count, skip = len(obj.vertex_groups), {g.index for g in obj.vertex_groups if g.name.startswith("mmd_")}
        for v in me.vertices:
            for g in v.groups:
                if g.weight > 0 and g.group < count and g.group not in skip:
                    group.append(g.group)
                    weight.append(g.weight)
            start.append(len(group))
        out["w.start"], out["w.group"], out["w.weight"] = np.array(start, np.int32), np.array(group, np.int32), np.array(weight, np.float32)
        names = []
        if plain and obj.data.shape_keys:
            blocks, size, matrix = obj.data.shape_keys.key_blocks, len(me.vertices) * 3, _matrix(obj)
            base = _get(blocks[0].points, "co", size)
            for kb in blocks[1:]:
                if kb.name.startswith("mmd_"):
                    continue
                d = (_get(kb.points, "co", size) - base).reshape(-1, 3)
                index = np.flatnonzero(np.abs(d).max(axis=1) > 1e-6).astype(np.int32) if size else np.zeros(0, np.int32)
                out[f"k{len(names)}.index"] = index
                out[f"k{len(names)}.value"] = (_to_pmx(d[index], matrix) / scale).astype(np.float32).ravel()
                names.append(kb.name)
        return out, names


def materials(obj):
    """スロットごとの、PMXでの材質名。"""
    def name(mat):
        mmd = getattr(mat, "mmd_material", None)
        return (mmd and mmd.name_j) or (mat.name if mat else "")
    return [name(s.material) for s in obj.material_slots]


def groups(obj):
    """頂点グループごとの、PMXでのボーン名。"""
    arm = obj.find_armature()
    bones = arm.pose.bones if arm else {}
    return [getattr(getattr(bones.get(g.name), "mmd_bone", None), "name_j", "") or g.name for g in obj.vertex_groups]
