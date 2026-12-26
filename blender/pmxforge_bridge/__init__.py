# SPDX-License-Identifier: GPL-3.0-or-later
"""PMX Forge Bridge: Blenderで編集中のメッシュを、開いている PMX Forge に送る。

- 読むだけ。.blend には何も書き込まない。
- 送るのは変わった配列だけ。前の分の返事が来てから次を送るので、遅いPCでも溜まらない。
- 送る書式は packages/app/src/bridge.ts と対。変えたら、両方の PROTOCOL を上げる。
"""
import bpy
from bpy.app.handlers import persistent

from . import link


def meshes_from(context):
    """つなぐ相手。アーマチュアやモデルの親を選んでいれば、その下のメッシュ全部。剛体の表示用のメッシュは除く。"""
    out = []
    for obj in context.selected_objects or ([context.object] if context.object else []):
        family = [obj] if obj.type == "MESH" else [x for x in obj.children_recursive if x.type == "MESH"]
        out += [x for x in family if getattr(x, "mmd_type", "NONE") == "NONE" and x not in out]
    return out


def scale_of(context):
    addon = context.preferences.addons.get(__package__)
    return addon.preferences.scale if addon else 0.08


class PMXFORGE_OT_connect(bpy.types.Operator):
    bl_idname = "pmxforge.connect"
    bl_label = "PMX Forge とつなぐ"
    bl_description = "選んだメッシュの編集を、開いている PMX Forge にすぐ反映します。アーマチュアを選ぶと、その下のメッシュ全部をつなぎます"

    @classmethod
    def poll(cls, context):
        return context.object is not None or bool(context.selected_objects)

    def execute(self, context):
        found = meshes_from(context)
        if not found:
            self.report({"WARNING"}, "つなぐメッシュを選んでください")
            return {"CANCELLED"}
        link.connect(found, scale_of(context))
        return {"FINISHED"}


class PMXFORGE_OT_disconnect(bpy.types.Operator):
    bl_idname = "pmxforge.disconnect"
    bl_label = "切る"
    bl_description = "PMX Forge に反映するのをやめます。これまでに反映した分は残ります"

    def execute(self, context):
        link.disconnect()
        return {"FINISHED"}


class PMXFORGE_OT_add(bpy.types.Operator):
    bl_idname = "pmxforge.add"
    bl_label = "新しい頂点と面として加える"
    bl_description = "モデルと形の合わない所を、PMX Forge のモデルに加えます。腕の角度が違うだけの場合は、二重になるので使わないでください"

    uid: bpy.props.IntProperty(options={"HIDDEN", "SKIP_SAVE"})

    def execute(self, context):
        link.add(self.uid)
        return {"FINISHED"}


class PMXFORGE_PT_bridge(bpy.types.Panel):
    bl_label, bl_space_type, bl_region_type, bl_category = "PMX Forge", "VIEW_3D", "UI", "MMD"

    def draw(self, context):
        layout, now = self.layout, link.current
        if not now:
            layout.operator("pmxforge.connect", icon="LINKED")
            return
        if now.trouble:
            lines(layout, now.trouble, "ERROR")
        elif now.model is not None:
            layout.label(text=f"接続中: {now.model}", icon="CHECKMARK")
        else:
            layout.label(text="つないでいます", icon="SORTTIME")
        fine = [x.name for x in now.links.values() if not x.problem]
        if fine:
            layout.label(text=fine[0] if len(fine) == 1 else f"{len(fine)}個のメッシュを反映中", icon="MESH_DATA")
        for x in (x for x in now.links.values() if x.problem):
            box = layout.box().column(align=True)
            lines(box, f"{x.name}: {x.problem}", "ERROR")
            if x.partial:
                box.operator("pmxforge.add", icon="ADD").uid = x.uid
        if any(x.session_uid not in now.links for x in meshes_from(context)):
            layout.operator("pmxforge.connect", text="選んだメッシュもつなぐ", icon="LINKED")
        layout.operator("pmxforge.disconnect", icon="UNLINKED")


def lines(layout, text, icon, width=15):
    """パネルの幅で切れないように、折り返して出す。"""
    col = layout.column(align=True)
    for i in range(0, len(text), width):
        col.label(text=text[i:i + width], icon=icon if i == 0 else "BLANK1")


class PMXFORGE_Preferences(bpy.types.AddonPreferences):
    bl_idname = __package__

    scale: bpy.props.FloatProperty(name="取り込んだときの倍率", description="mmd_tools で PMX を取り込んだときの Scale と同じ値にします", default=0.08, min=0.0001, precision=4)

    def draw(self, context):
        self.layout.prop(self, "scale")


@persistent
def on_load(*_):
    link.disconnect()


classes = (PMXFORGE_OT_connect, PMXFORGE_OT_disconnect, PMXFORGE_OT_add, PMXFORGE_PT_bridge, PMXFORGE_Preferences)


def register():
    for c in classes:
        bpy.utils.register_class(c)
    bpy.app.handlers.load_pre.append(on_load)


def unregister():
    link.disconnect()
    bpy.app.handlers.load_pre.remove(on_load)
    for c in reversed(classes):
        bpy.utils.unregister_class(c)
