# SPDX-License-Identifier: GPL-3.0-or-later
"""PMX Forge とのつながり。いつ読んで、いつ送るか。bpy に触るのは主スレッドだけで、送って待つのは別のスレッド。"""
import http.client
import json
import os
import struct
import threading
import time
from pathlib import Path

import bpy
import numpy as np

from . import read

PROTOCOL = 1
TICK = 0.02
SETTLE = 0.25  # ウェイトとシェイプキーは読むのが遅いので、手が止まってから読む
BEAT = 3.0  # つながっている合図の間隔
RETRY = 1.0

current = None  # つないでいなければ None


def _session():
    home = os.environ.get("PMXFORGE_HOME") or str(Path.home() / ".pmxforge")
    return json.loads(Path(home, "session.json").read_text(encoding="utf-8"))


def _dragging():
    """変形や筆の途中か。遅い項目は、終わるまで読まない。"""
    kinds = ("TRANSFORM_", "SCULPT_", "PAINT_", "MESH_")
    return any(o.bl_idname.startswith(kinds) for w in bpy.context.window_manager.windows for o in w.modal_operators)


class Link:
    """1つのオブジェクト。"""

    def __init__(self, obj):
        self.uid, self.name = obj.session_uid, obj.name
        self.shaping = read.shaping(obj)
        self.problem = ""  # 人に見せる、反映できていない理由
        self.waiting = ""  # そのうち、Blender側で待っているもの
        self.partial = False  # 形の合わない所があり、足すかどうかを選べる
        self.adding = False
        self.sent_at = 0.0
        self.reset()

    def reset(self):
        """次は、全部を送る。"""
        self.sent, self.keys, self.halted = {}, [], False
        self.not_before = 0.0
        self.touch()

    def touch(self):
        self.dirty = self.stale = True
        self.touched = time.monotonic()

    def find(self):
        obj = bpy.data.objects.get(self.name)
        if obj is None or obj.session_uid != self.uid:
            obj = next((x for x in bpy.data.objects if x.session_uid == self.uid), None)
        if obj:
            self.name = obj.name
        return obj

    def due(self, now):
        settled = self.stale and now - self.touched > SETTLE and not _dragging()
        return not self.halted and now >= self.not_before and (self.dirty or settled)

    def collect(self, obj, scale):
        """変わった分の、頭と配列。変わっていなければ None。"""
        self.dirty, full = False, not self.sent
        now, rebuilt = read.shape(obj, self.sent, scale)
        slow = rebuilt or (self.stale and time.monotonic() - self.touched > SETTLE and not _dragging())
        if slow:
            more, self.keys = read.details(obj, scale)
            now.update(more)
            self.stale = False
            self.sent = {k: v for k, v in self.sent.items() if k[0] != "k" or k in now}
        changed = {k: v for k, v in now.items() if k not in self.sent or not np.array_equal(v, self.sent[k])}
        if not changed and not self.adding:
            return None
        self.sent.update(changed)
        at, parts = 0, []
        for k, v in changed.items():
            parts.append([k, v.dtype.str[1:], at, v.size])
            at += v.nbytes
        head = {"id": str(self.uid), "object": self.name, "materials": read.materials(obj), "groups": read.groups(obj), "keys": self.keys, "full": full, "add": self.adding, "parts": parts}
        self.adding = False
        return head, [v.tobytes() for v in changed.values()]


class Connection:
    def __init__(self, scale):
        self.scale, self.links = scale, {}
        self.model, self.epoch, self.trouble = None, None, ""  # model は、開いているモデルの名前。None なら、まだ送れない
        self.busy, self.answer, self.last, self.http = False, None, 0.0, None

    # ---- 主スレッド ----

    def step(self):
        if self.answer:
            (link, reply, trouble), self.answer, self.busy = self.answer, None, False
            self.take(link, reply, trouble)
        if self.busy:
            return
        now = time.monotonic()
        ready = self.model is not None and not self.trouble  # 送れるようになるまでは、合図だけを送って待つ
        for link in sorted(self.links.values(), key=lambda x: x.sent_at) if ready else ():  # 1つを動かし続けても、ほかの番が来るように
            if not link.due(now):
                continue
            obj = link.find()
            waiting = read.waiting(obj) if obj else "Blender で消されています"
            if waiting != link.waiting:
                link.waiting = link.problem = waiting
                self.last = 0.0
                redraw()
            if waiting:
                link.not_before = now + RETRY / 2
                continue
            try:
                message = link.collect(obj, self.scale)
            except Exception as e:  # 読めない形でも、ほかのメッシュは続ける。次に編集されたら、もう一度読む
                link.reset()
                link.dirty = link.stale = False
                link.problem = f"読めませんでした（{e}）"
                redraw()
                continue
            if message:
                link.sent_at = now
                return self.post(link, *message)
        if now - self.last > (BEAT if ready else RETRY):
            self.post(None, None, [])

    def take(self, link, reply, trouble):
        before = (self.trouble, self.model, link and (link.problem, link.partial))
        self.trouble = trouble
        if trouble:
            if link:
                link.reset()
        else:
            self.model = reply["model"]
            if self.model is None:
                self.trouble = reply.get("message", "")
            if self.epoch != reply["epoch"]:
                # 別のモデルが開かれた。届いたばかりの分は、新しいモデルに当たっているので、そのままでよい
                self.epoch = reply["epoch"]
                for x in self.links.values():
                    if x is not link:
                        x.reset()
                        x.problem, x.partial = x.waiting, False
            if link:
                self.settle(link, reply)
        if before != (self.trouble, self.model, link and (link.problem, link.partial)):
            redraw()

    def settle(self, link, reply):
        state = reply["state"]
        link.problem = "" if state in ("resend", "wait") else reply.get("message", "")
        if state == "ok":
            link.partial = reply["unmatched"] > 0
            if reply["missingBones"]:
                link.problem = "モデルにないボーンのウェイトは反映しません: " + "、".join(reply["missingBones"][:3])
            elif link.partial:
                link.problem = "モデルと形の合わない所があり、そこの面の変更は反映しません"
        elif state in ("resend", "wait"):
            link.reset()
        else:
            touched = link.dirty or link.stale
            link.reset()
            link.partial = link.halted = state == "unmatched"
            if not touched:
                link.dirty = link.stale = False  # 同じものを送り続けない

    def post(self, link, mesh, arrays):
        self.last = time.monotonic()
        head = {"protocol": PROTOCOL, "objects": [{"id": str(x.uid), "name": x.name, "waiting": x.waiting} for x in self.links.values()], "mesh": mesh}
        text = json.dumps(head).encode()
        text += b" " * (-(len(text) + 4) % 8)
        self.busy = True
        threading.Thread(target=self.send, args=(link, b"".join([struct.pack("<I", len(text)), text, *arrays])), daemon=True).start()

    # ---- 別のスレッド ----

    def send(self, link, body):
        try:
            s = _session()
            if not self.http or self.http.port != s["port"]:
                self.http = http.client.HTTPConnection("127.0.0.1", s["port"], timeout=130)
            try:
                reply = self.request(body, s["token"])
            except (http.client.RemoteDisconnected, ConnectionResetError, BrokenPipeError):  # 使い回しの接続は、しばらく使わないと閉じられている
                self.http.close()
                reply = self.request(body, s["token"])
            self.answer = (link, reply, reply.get("error", ""))
        except (OSError, ValueError, KeyError, http.client.HTTPException):
            self.http = None
            self.answer = (link, None, "PMX Forge が見つかりません。起動してモデルを開くと、つながります")

    def request(self, body, token):
        self.http.request("POST", "/api/bridge", body, {"x-editor-token": token})
        return json.loads(self.http.getresponse().read())


def redraw():
    for w in bpy.context.window_manager.windows:
        for area in w.screen.areas:
            if area.type == "VIEW_3D":
                area.tag_redraw()


def _tick():
    if not current:
        return None
    current.step()
    return TICK


def _on_update(scene, depsgraph):
    if not current:
        return
    for u in depsgraph.updates:
        kind = u.id.id_type
        if kind == "OBJECT" and u.id.session_uid in current.links:
            link, obj = current.links[u.id.session_uid], u.id.original
            shaping, before = read.shaping(obj), link.shaping
            link.shaping = shaping
            # ポーズを動かしただけでも「形が変わった」と届く。元のメッシュを送っているなら、読まなくてよい
            if u.is_updated_transform or obj.mode != "OBJECT" or shaping or before:
                link.touch()
        elif kind in ("MESH", "KEY"):
            data = u.id.original
            for link in current.links.values():
                obj = link.find()
                if obj and data in (obj.data, obj.data.shape_keys):
                    link.touch()


def _on_undo(*_):
    if current:
        for link in current.links.values():
            link.touch()


_hooks = ((bpy.app.handlers.depsgraph_update_post, _on_update), (bpy.app.handlers.undo_post, _on_undo), (bpy.app.handlers.redo_post, _on_undo))


def connect(objects, scale):
    """つなぐ。すでにつながっていれば、加える。"""
    global current
    if not current:
        current = Connection(scale)
        for handlers, hook in _hooks:
            handlers.append(hook)
        bpy.app.timers.register(_tick)
    for obj in objects:
        if obj.session_uid not in current.links:
            current.links[obj.session_uid] = Link(obj)


def disconnect():
    global current
    if not current:
        return
    old, current = current, None
    for handlers, hook in _hooks:
        if hook in handlers:
            handlers.remove(hook)
    if bpy.app.timers.is_registered(_tick):
        bpy.app.timers.unregister(_tick)
    old.links, old.http = {}, None  # 送っている途中のものとは別の接続で、やめたことだけを伝える
    old.post(None, None, [])
    redraw()


def add(uid):
    """形の合わない所も、新しい頂点と面として足す。"""
    link = current and current.links.get(uid)
    if link:
        link.reset()
        link.adding, link.partial, link.problem = True, False, ""
