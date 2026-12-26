#!/usr/bin/env python3
"""MyMind 图谱读写与排布 CLI（零第三方依赖，复用 server.py 校验与原子写盘）。"""

from __future__ import annotations

import argparse
import json
import math
import random
import string
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402
from node_lookup import describe, matches, resolve_node, terms

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")


def make_uid(prefix: str) -> str:
    ts = format(int(time.time() * 1000), "x")[-7:]
    rand = "".join(random.choices(string.ascii_lowercase + string.digits, k=4))
    return f"{prefix}_{ts}_{rand}"


def load_space(space_id: str) -> tuple[Path, dict]:
    spaces = server.ensure_spaces_initialized()
    if not any(s["id"] == space_id for s in spaces):
        ids = ", ".join(s["id"] for s in spaces)
        raise SystemExit(f"错误：未找到分区 '{space_id}'（可用分区：{ids}）")
    path = server.space_graph_path(space_id)
    return path, server.read_json(path, server.EMPTY_GRAPH)


def save_space(path: Path, graph: dict) -> None:
    server.validate_graph(graph)
    server.write_json_atomic(path, graph, backup=path.with_suffix(".json.bak"))


def build_index(graph: dict) -> dict:
    nodes = graph.get("nodes", [])
    edges = graph.get("edges", [])
    by_id = {n["id"]: n for n in nodes}
    children_of: dict[str | None, list[dict]] = {None: []}
    for n in nodes:
        children_of[n["id"]] = []
    for n in nodes:
        pid = n.get("parentId")
        if pid not in by_id:
            pid = None
        children_of[pid].append(n)

    depth_of: dict[str, int] = {}

    def walk_depth(nid: str, d: int) -> None:
        depth_of[nid] = d
        for c in children_of[nid]:
            walk_depth(c["id"], d + 1)

    for r in children_of[None]:
        walk_depth(r["id"], 0)

    prereqs_of: dict[str, list[str]] = {n["id"]: [] for n in nodes}
    dependents_of: dict[str, list[str]] = {n["id"]: [] for n in nodes}
    related_of: dict[str, list[tuple[str, str]]] = {n["id"]: [] for n in nodes}
    for e in edges:
        src, dst = e.get("from"), e.get("to")
        if src not in by_id or dst not in by_id:
            continue
        if e.get("type") == "prereq":
            prereqs_of[dst].append(src)
            dependents_of[src].append(dst)
        else:
            lbl = e.get("label", "")
            related_of[src].append((dst, lbl))
            related_of[dst].append((src, lbl))

    return {
        "by_id": by_id,
        "children_of": children_of,
        "depth_of": depth_of,
        "prereqs_of": prereqs_of,
        "dependents_of": dependents_of,
        "related_of": related_of,
    }


def cmd_search(args):
    _, graph = load_space(args.space)
    by_id = {n["id"]: n for n in graph["nodes"]}
    hits = matches(graph["nodes"], args.query, suggest=True)
    for node in hits:
        print(describe(node, by_id))
    if not hits:
        print("未找到匹配节点。")


def cmd_audit(args):
    _, graph = load_space(args.space)
    idx = build_index(graph)
    nodes = idx["by_id"]
    scope = descendants(resolve_node(graph, args.node)["id"], idx) if args.node else set(nodes)
    findings = []

    def label(nid):
        return describe(nodes[nid], nodes)

    def upstream(nid):
        seen = set()
        stack = list(idx["prereqs_of"][nid])
        while stack:
            cur = stack.pop()
            if cur not in seen:
                seen.add(cur)
                stack.extend(idx["prereqs_of"][cur])
        return seen

    names = {nid: terms(n) for nid, n in nodes.items()}
    previous = []
    for nid in nodes:
        for other in previous:
            if (nid in scope or other in scope) and names[nid] & names[other]:
                findings.append(f"疑似重复：{label(other)} ↔ {label(nid)}")
        previous.append(nid)
        if nid not in scope:
            continue
        pre = idx["prereqs_of"][nid]
        kids = idx["children_of"][nid]
        if not (kids or pre or idx["dependents_of"][nid] or idx["related_of"][nid]):
            findings.append(f"无知识连线：{label(nid)}")
        if kids and len({bool(idx["children_of"][c["id"]]) for c in kids}) > 1:
            findings.append(f"同层混有板块与单点，检查粒度：{label(nid)}")
        for via in pre:
            for src in upstream(via).intersection(pre):
                findings.append(f"可能冗余：{label(src)} → {label(nid)}，已有途径 {label(via)}")
    print("\n".join(findings) or "未发现结构性疑点。")


def is_node_learned(nid: str, idx: dict) -> bool:
    if idx["by_id"][nid].get("level") == 2:
        return True
    # 纯容器仍按全部叶子的覆盖情况判断，子节点的自身标记不代表整个子树。
    learned, total = count_leaves(nid, idx)
    return learned == total


def count_leaves(nid: str, idx: dict) -> tuple[int, int]:
    kids = idx["children_of"][nid]
    if not kids:
        return (1 if idx["by_id"][nid].get("level") == 2 else 0, 1)
    learned = total = 0
    for c in kids:
        cl, ct = count_leaves(c["id"], idx)
        learned += cl
        total += ct
    return learned, total


def descendants(nid: str, idx: dict, include_self: bool = True) -> set[str]:
    out: set[str] = set()

    def walk(cur: str) -> None:
        out.add(cur)
        for c in idx["children_of"][cur]:
            walk(c["id"])

    if include_self:
        walk(nid)
    else:
        for c in idx["children_of"][nid]:
            walk(c["id"])
    return out


def compute_tight_radius(container: dict, children: list[dict]) -> float:
    min_r = 130.0 if container.get("parentId") is None else 46.0
    needed = min_r
    for c in children:
        r = float(c.get("radius", 28))
        dist = math.hypot(float(c.get("x", 0)), float(c.get("y", 0))) + r + max(12.0, r * 0.30)
        if dist > needed:
            needed = dist
    return round(needed, 1)


def recenter_ancestors(graph: dict, start_parent_id: str | None) -> None:
    idx = build_index(graph)
    cur_id = start_parent_id
    while cur_id is not None:
        container = idx["by_id"].get(cur_id)
        if not container:
            break
        children = idx["children_of"][cur_id]
        if not children:
            container["radius"] = 120 if container.get("parentId") is None else 28
            cur_id = container.get("parentId")
            continue
        min_x = min(float(c.get("x", 0)) - float(c.get("radius", 28)) for c in children)
        max_x = max(float(c.get("x", 0)) + float(c.get("radius", 28)) for c in children)
        min_y = min(float(c.get("y", 0)) - float(c.get("radius", 28)) for c in children)
        max_y = max(float(c.get("y", 0)) + float(c.get("radius", 28)) for c in children)
        cx = (min_x + max_x) / 2.0
        cy = (min_y + max_y) / 2.0
        if abs(cx) > 1e-6 or abs(cy) > 1e-6:
            container["x"] = round(float(container.get("x", 0)) + cx, 1)
            container["y"] = round(float(container.get("y", 0)) + cy, 1)
            for c in children:
                c["x"] = round(float(c.get("x", 0)) - cx, 1)
                c["y"] = round(float(c.get("y", 0)) - cy, 1)
        container["radius"] = compute_tight_radius(container, children)
        cur_id = container.get("parentId")


def find_slot(graph: dict, parent_id: str | None, prereq_ids: list[str]) -> tuple[float, float, int]:
    idx = build_index(graph)
    parent = idx["by_id"].get(parent_id) if parent_id else None
    siblings = idx["children_of"][parent_id]
    if parent:
        radius = int(round(max(18.0, min(86.0, float(parent.get("radius", 100)) * 0.29))))
    else:
        radius = 210

    sib_ids = {s["id"] for s in siblings}
    local_prereqs = [idx["by_id"][pid] for pid in prereq_ids if pid in sib_ids]
    if local_prereqs:
        ax = sum(float(n.get("x", 0)) for n in local_prereqs) / len(local_prereqs)
        ay = min(float(n.get("y", 0)) for n in local_prereqs) - radius * 2.4
    else:
        ax, ay = 0.0, 0.0

    gap = max(12.0, radius * 0.35)

    def overlaps(x: float, y: float) -> bool:
        return any(
            math.hypot(float(s.get("x", 0)) - x, float(s.get("y", 0)) - y) < float(s.get("radius", 28)) + radius + gap
            for s in siblings
        )

    if not overlaps(ax, ay):
        return round(ax, 1), round(ay, 1), radius

    golden = 2.3999632297
    step = max(18.0, radius * 0.55)
    for i in range(1, 200):
        dist = step * math.sqrt(i)
        angle = i * golden
        cx = ax + math.cos(angle) * dist
        cy = ay + math.sin(angle) * dist
        if not overlaps(cx, cy):
            return round(cx, 1), round(cy, 1), radius
    return round(ax + radius * 2.5, 1), round(ay, 1), radius


def arrange_children(graph: dict, container_id: str | None) -> int:
    idx = build_index(graph)
    siblings = idx["children_of"][container_id]
    if len(siblings) <= 1:
        return len(siblings)
    sib_ids = {s["id"] for s in siblings}
    local_pre: dict[str, list[str]] = {s["id"]: [] for s in siblings}
    for e in graph.get("edges", []):
        if e.get("type") == "prereq" and e["from"] in sib_ids and e["to"] in sib_ids:
            local_pre[e["to"]].append(e["from"])

    memo: dict[str, int] = {}
    visiting: set[str] = set()

    def calc_row(nid: str) -> int:
        if nid in visiting:
            return 0
        if nid in memo:
            return memo[nid]
        visiting.add(nid)
        r = 1 + max([-1] + [calc_row(p) for p in local_pre[nid]])
        visiting.remove(nid)
        memo[nid] = r
        return r

    for s in siblings:
        calc_row(s["id"])

    rows: dict[int, list[dict]] = {}
    for s in siblings:
        rows.setdefault(memo[s["id"]], []).append(s)

    max_r = max(float(s.get("radius", 28)) for s in siblings)
    col_gap = max_r * 2.45
    row_gap = max_r * 2.15
    ordered_rows = [rows[k] for k in sorted(rows)]
    total_rows = len(ordered_rows)
    for r_idx, row in enumerate(ordered_rows):
        row.sort(key=lambda n: float(n.get("x", 0)))
        y = ((total_rows - 1) / 2.0 - r_idx) * row_gap
        for c_idx, node in enumerate(row):
            node["x"] = round((c_idx - (len(row) - 1) / 2.0) * col_gap, 1)
            node["y"] = round(y, 1)

    if container_id is not None:
        recenter_ancestors(graph, container_id)
    return len(siblings)


def parse_link_arg(raw: str) -> dict:
    if "|" in raw:
        title, url = raw.split("|", 1)
        return {"title": title.strip() or url.strip(), "url": url.strip()}
    return {"title": raw.strip(), "url": raw.strip()}


# ---- Subcommands ----

def cmd_spaces(_args: argparse.Namespace) -> None:
    spaces = server.ensure_spaces_initialized()
    for sp in spaces:
        g = server.read_json(server.space_graph_path(sp["id"]), server.EMPTY_GRAPH)
        idx = build_index(g)
        concepts = [n for n in g["nodes"] if n["level"] == 2 or not idx["children_of"][n["id"]]]
        learned = sum(1 for n in concepts if n.get("level") == 2)
        print(f"{sp['id']:12s}  {sp.get('icon',''):2s} {sp['name']}  [主题:{sp['theme']}]  已学 {learned}/{len(concepts)}  (节点:{len(g['nodes'])} 边:{len(g['edges'])})")


def cmd_create_space(args: argparse.Namespace) -> None:
    spaces = server.ensure_spaces_initialized()
    if args.theme not in server.VALID_THEMES:
        raise SystemExit(f"错误：不支持的主题 '{args.theme}'（可选：{', '.join(server.VALID_THEMES)}）")
    sid = server.make_space_id(args.name, {s["id"] for s in spaces})
    icon = (args.icon or args.name[0]).strip()[:2]
    sp = {"id": sid, "name": args.name.strip(), "icon": icon, "theme": args.theme}
    spaces.append(sp)
    server.save_spaces_index(spaces)
    server.write_json_atomic(server.space_graph_path(sid), server.EMPTY_GRAPH)
    print(f"已创建独立分区：{sid} ({icon} {sp['name']} · {sp['theme']})")


def cmd_tree(args: argparse.Namespace) -> None:
    _, g = load_space(args.space)
    idx = build_index(g)

    def print_node(node: dict, prefix: str, is_last: bool) -> None:
        nid = node["id"]
        kids = idx["children_of"][nid]
        branch = "└── " if is_last else "├── "
        color_tag = f" ({node['color']})" if node.get("color") else ""
        if kids:
            learned, total = count_leaves(nid, idx)
            own = "✓ 本身已学，子项 " if node.get("level") == 2 else ""
            print(f"{prefix}{branch}[{own}{learned}/{total}] {node['name']} ({nid}){color_tag}")
            next_prefix = prefix + ("    " if is_last else "│   ")
            ordered = sorted(kids, key=lambda c: (0 if idx["children_of"][c["id"]] else 1, -float(c.get("y", 0)), float(c.get("x", 0))))
            for i, c in enumerate(ordered):
                print_node(c, next_prefix, i == len(ordered) - 1)
        else:
            lvl = node.get("level", 0)
            mark = "✓" if lvl == 2 else ("◐" if lvl == 1 else " ")
            prereqs = [idx["by_id"][p]["name"] for p in idx["prereqs_of"][nid]]
            pre_txt = f"  <- {', '.join(prereqs)}" if prereqs else ""
            print(f"{prefix}{branch}[{mark}] {node['name']} ({nid}){color_tag}{pre_txt}")

    if args.node:
        root = resolve_node(g, args.node)
        print_node(root, "", True)
        return

    roots = sorted(idx["children_of"][None], key=lambda n: float(n.get("x", 0)))
    if not roots:
        print(f"分区 '{args.space}' 暂无节点。")
        return
    print(f"Space: {args.space} (nodes={len(g['nodes'])}, edges={len(g['edges'])})")
    for i, r in enumerate(roots):
        print_node(r, "", i == len(roots) - 1)


def cmd_show(args: argparse.Namespace) -> None:
    _, g = load_space(args.space)
    idx = build_index(g)
    node = resolve_node(g, args.node)
    nid = node["id"]

    # 祖先路径
    anc = []
    cur = node.get("parentId")
    while cur:
        anc.append(idx["by_id"][cur]["name"])
        cur = idx["by_id"][cur].get("parentId")
    anc.reverse()

    kids = idx["children_of"][nid]
    print(f"ID:       {nid}")
    print(f"名称:     {node['name']}")
    if node.get("aliases"):
        print(f"别名:     {', '.join(node['aliases'])}")
    print(f"路径:     {' / '.join(anc) if anc else '顶层板块'}")
    if kids:
        l, t = count_leaves(nid, idx)
        if node.get("level") == 2:
            print("状态:     本身已学 (2)")
        print(f"类型:     容器板块（子项已学 {l}/{t}，直接子节点 {len(kids)} 个）")
    else:
        lvl = node.get("level", 0)
        print(f"状态:     {'已学 (2)' if lvl == 2 else ('学习中 (1)' if lvl == 1 else '未学 (0)')}")
    if node.get("color"):
        print(f"标注色:   {node['color']}")
    prereqs = [f"{idx['by_id'][p]['name']}({p})" for p in idx["prereqs_of"][nid]]
    deps = [f"{idx['by_id'][d]['name']}({d})" for d in idx["dependents_of"][nid]]
    rels = [f"{idx['by_id'][r]['name']}({r})" + (f":{lbl}" if lbl else "") for r, lbl in idx["related_of"][nid]]
    print(f"先修依赖: {', '.join(prereqs) if prereqs else '无'}")
    print(f"后续解锁: {', '.join(deps) if deps else '无'}")
    if rels:
        print(f"跨区关联: {', '.join(rels)}")
    if node.get("note"):
        print(f"学习记录: {node['note']}")
    if node.get("links"):
        print("参考资料:")
        for lk in node["links"]:
            print(f"  - {lk.get('title')}: {lk.get('url')}")


def cmd_frontier(args: argparse.Namespace) -> None:
    _, g = load_space(args.space)
    idx = build_index(g)
    ready = []
    for n in g.get("nodes", []):
        nid = n["id"]
        if idx["children_of"][nid]:
            continue
        if n.get("level") == 2:
            continue
        if all(is_node_learned(p, idx) for p in idx["prereqs_of"][nid]):
            ready.append(n)
    if not ready:
        print("当前没有新的可学前沿节点（可能已全部学完）。")
        return
    print(f"当前可学前沿（先修均已学，共 {len(ready)} 个）：")
    for n in ready:
        parent_name = idx["by_id"][n["parentId"]]["name"] if n.get("parentId") else "顶层"
        print(f"  - {n['name']} ({n['id']})  [{parent_name}]")


def cmd_goals(args: argparse.Namespace) -> None:
    _, g = load_space(args.space)
    idx = build_index(g)
    goals = g.get("goals", [])
    if not goals:
        print("暂无学习主线。")
        return
    for goal in goals:
        # 已学概念满足原有目标和先修，新增细分点可单独列为目标。
        core = set()
        leaves = []
        queue = list(goal.get("targetNodeIds", []))
        while queue:
            cur = queue.pop()
            if cur in core or cur not in idx["by_id"]:
                continue
            core.add(cur)
            queue.extend(idx["prereqs_of"][cur])
            kids = idx["children_of"][cur]
            if not kids or idx["by_id"][cur]["level"] == 2:
                leaves.append(cur)
            else:
                queue.extend(c["id"] for c in kids)
        learned = sum(1 for nid in leaves if idx["by_id"][nid].get("level") == 2)
        next_ready = [
            idx["by_id"][nid]["name"]
            for nid in leaves
            if idx["by_id"][nid].get("level") != 2 and all(is_node_learned(p, idx) for p in idx["prereqs_of"][nid])
        ]
        print(f"- {goal['name']} ({goal['id']}): 已学 {learned}/{len(leaves)}")
        if next_ready:
            print(f"  下一步可学: {', '.join(next_ready)}")


def cmd_add_node(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    parent_id = None
    if args.parent and args.parent.lower() != "root":
        parent_id = resolve_node(g, args.parent)["id"]

    prereq_ids = [resolve_node(g, p)["id"] for p in (args.prereq or [])]
    related_ids = [resolve_node(g, r)["id"] for r in (args.related or [])]

    x, y, radius = find_slot(g, parent_id, prereq_ids)
    nid = args.id or make_uid("n")
    if any(n["id"] == nid for n in g["nodes"]):
        raise SystemExit(f"错误：节点 ID '{nid}' 已存在")

    level = 2 if args.learned else (0 if args.unlearned else args.level)
    node = {
        "id": nid,
        "name": args.name.strip(),
        "parentId": parent_id,
        "x": x,
        "y": y,
        "radius": radius,
        "color": None if (not args.color or args.color.lower() == "none") else args.color,
        "level": level,
        "note": args.note or "",
        "links": [parse_link_arg(lk) for lk in (args.link or [])],
    }
    if args.alias:
        node["aliases"] = list(dict.fromkeys(a.strip() for a in args.alias if a.strip()))
    if not args.id:
        duplicates = [n for n in g["nodes"] if terms(node) & terms(n)]
        if duplicates:
            by_id = build_index(g)["by_id"]
            paths = "、".join(describe(n, by_id) for n in duplicates)
            raise SystemExit(f"已有同名或别名节点：{paths}。请复用，确属不同概念时用 --id 区分。")
    g["nodes"].append(node)
    for pid in prereq_ids:
        g["edges"].append({"id": make_uid("e"), "from": pid, "to": nid, "type": "prereq", "label": ""})
    for rid in related_ids:
        g["edges"].append({"id": make_uid("e"), "from": nid, "to": rid, "type": "related", "label": ""})

    if parent_id is not None:
        recenter_ancestors(g, parent_id)
    save_space(path, g)
    print(f"已添加节点：{node['name']} ({nid})  parent={parent_id or 'root'}  pos=({node['x']}, {node['y']})")


def cmd_update_node(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    node = resolve_node(g, args.node)
    if args.alias or args.clear_aliases:
        aliases = [] if args.clear_aliases else node.get("aliases", [])
        aliases.extend(a.strip() for a in args.alias or [] if a.strip())
        node["aliases"] = list(dict.fromkeys(aliases))
    if args.name is not None:
        node["name"] = args.name.strip()
    if args.learned:
        node["level"] = 2
    elif args.unlearned:
        node["level"] = 0
    elif args.level is not None:
        node["level"] = args.level
    if args.note is not None:
        node["note"] = args.note
    if args.append_note:
        prev = (node.get("note") or "").strip()
        node["note"] = (prev + "\n" + args.append_note.strip()).strip()
    if args.color is not None:
        node["color"] = None if args.color.lower() == "none" else args.color
    for lk in args.add_link or []:
        node.setdefault("links", []).append(parse_link_arg(lk))

    save_space(path, g)
    print(f"已更新节点：{node['name']} ({node['id']})  level={node['level']}")


def cmd_move_node(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    node = resolve_node(g, args.node)
    old_parent = node.get("parentId")
    new_parent = None if args.parent.lower() == "root" else resolve_node(g, args.parent)["id"]
    if old_parent == new_parent:
        print("父容器未变化。")
        return
    idx = build_index(g)
    if new_parent in descendants(node["id"], idx, True):
        raise SystemExit("错误：不能将节点移入自身或子节点下")
    prereqs = idx["prereqs_of"][node["id"]]
    x, y, radius = find_slot(g, new_parent, prereqs)
    node["parentId"] = new_parent
    node["x"], node["y"] = x, y
    if not idx["children_of"][node["id"]]:
        node["radius"] = radius
    recenter_ancestors(g, old_parent)
    recenter_ancestors(g, new_parent)
    save_space(path, g)
    print(f"已移动节点：{node['name']} ({node['id']}) -> {new_parent or 'root'}")


def cmd_delete_node(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    node = resolve_node(g, args.node)
    idx = build_index(g)
    old_parent = node.get("parentId")
    dead = descendants(node["id"], idx, True)
    g["nodes"] = [n for n in g["nodes"] if n["id"] not in dead]
    g["edges"] = [e for e in g["edges"] if e["from"] not in dead and e["to"] not in dead]
    for goal in g.get("goals", []):
        goal["targetNodeIds"] = [t for t in goal.get("targetNodeIds", []) if t not in dead]
    if isinstance(g.get("hiddenNodeIds"), list):
        g["hiddenNodeIds"] = [nid for nid in g["hiddenNodeIds"] if nid not in dead]
    for vp in g.get("viewPresets", []):
        vp["hiddenIds"] = [nid for nid in vp.get("hiddenIds", []) if nid not in dead]
        if isinstance(vp.get("positions"), dict):
            for nid in dead:
                vp["positions"].pop(nid, None)
    if isinstance(g.get("fullLayoutBackup"), dict):
        for nid in dead:
            g["fullLayoutBackup"].pop(nid, None)
    recenter_ancestors(g, old_parent)
    save_space(path, g)
    print(f"已删除节点及其子树（共 {len(dead)} 个节点）：{node['name']} ({node['id']})")


def cmd_add_edge(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    src = resolve_node(g, args.source)
    dst = resolve_node(g, args.target)
    if src["id"] == dst["id"]:
        raise SystemExit("错误：节点不能指向自身")
    for e in g["edges"]:
        if e["type"] == args.type and (
            (e["from"] == src["id"] and e["to"] == dst["id"])
            or (args.type == "related" and e["from"] == dst["id"] and e["to"] == src["id"])
        ):
            print("该连线已存在。")
            return
    g["edges"].append({
        "id": make_uid("e"),
        "from": src["id"],
        "to": dst["id"],
        "type": args.type,
        "label": args.label or "",
    })
    save_space(path, g)
    arrow = "-->" if args.type == "prereq" else "<..>"
    print(f"已添加连线：{src['name']} {arrow} {dst['name']} ({args.type})")


def cmd_remove_edge(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    src = resolve_node(g, args.source)
    dst = resolve_node(g, args.target)
    before = len(g["edges"])

    def keep(e: dict) -> bool:
        if args.type and e["type"] != args.type:
            return True
        if e["from"] == src["id"] and e["to"] == dst["id"]:
            return False
        if e["type"] == "related" and e["from"] == dst["id"] and e["to"] == src["id"]:
            return False
        return True

    g["edges"] = [e for e in g["edges"] if keep(e)]
    removed = before - len(g["edges"])
    save_space(path, g)
    print(f"已移除 {removed} 条连线。")


def cmd_add_goal(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    targets = [resolve_node(g, t)["id"] for t in args.target]
    goal = {
        "id": make_uid("goal"),
        "name": args.name.strip(),
        "color": None,
        "targetNodeIds": targets,
        "note": args.note or "",
    }
    g.setdefault("goals", []).append(goal)
    save_space(path, g)
    print(f"已创建学习主线：{goal['name']} ({goal['id']})")


def cmd_arrange(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    cid = None
    if args.container and args.container.lower() != "root":
        cid = resolve_node(g, args.container)["id"]
    count = arrange_children(g, cid)
    save_space(path, g)
    print(f"已局部整理 '{args.container or 'root'}' 下 {count} 个直接子节点。")


def _resolve_preset(g: dict, ref: str) -> dict:
    presets = g.get("viewPresets", [])
    for p in presets:
        if p.get("id") == ref:
            return p
    exact = [p for p in presets if p.get("name", "").strip() == ref.strip()]
    if len(exact) == 1:
        return exact[0]
    ci = [p for p in presets if p.get("name", "").strip().casefold() == ref.strip().casefold()]
    if len(ci) == 1:
        return ci[0]
    raise SystemExit(f"错误：找不到视图预设 '{ref}'")


def _preset_leaf_counts(g: dict, hidden_ids: list[str], idx: dict) -> tuple[int, int]:
    hset = set(hidden_ids or [])
    vis = total = 0
    for n in g.get("nodes", []):
        if idx["children_of"][n["id"]]:
            continue
        total += 1
        cur = n
        hidden = False
        while cur:
            if cur["id"] in hset:
                hidden = True
                break
            pid = cur.get("parentId")
            cur = idx["by_id"].get(pid) if pid else None
        if not hidden:
            vis += 1
    return vis, total


def cmd_presets(args: argparse.Namespace) -> None:
    _, g = load_space(args.space)
    idx = build_index(g)
    presets = g.get("viewPresets", [])
    active_id = g.get("activePresetId")
    if not presets:
        print("暂无自定义视图预设。")
        return
    for p in presets:
        vis, total = _preset_leaf_counts(g, p.get("hiddenIds", []), idx)
        mark = " *当前" if p.get("id") == active_id else ""
        pos_tag = " [含坐标]" if p.get("positions") else ""
        print(f"- {p['name']} ({p['id']}): 显示 {vis}/{total}{pos_tag}{mark}")


def cmd_save_preset(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    idx = build_index(g)
    all_ids = {n["id"] for n in g["nodes"]}

    if args.show:
        keep: set[str] = set()
        for ref in args.show:
            nid = resolve_node(g, ref)["id"]
            keep.update(descendants(nid, idx, True))
        if args.with_prereqs:
            stack = list(keep)
            while stack:
                cur = stack.pop()
                for pid in idx["prereqs_of"].get(cur, []):
                    if pid not in keep:
                        keep.update(descendants(pid, idx, True))
                        stack.extend(descendants(pid, idx, True))
        for nid in list(keep):
            cur = idx["by_id"].get(nid)
            while cur and cur.get("parentId"):
                keep.add(cur["parentId"])
                cur = idx["by_id"].get(cur["parentId"])
        hidden = all_ids - keep
    else:
        hidden = set(g.get("hiddenNodeIds", []))

    for ref in args.hide or []:
        nid = resolve_node(g, ref)["id"]
        hidden.update(descendants(nid, idx, True))

    hidden_list = [n["id"] for n in g["nodes"] if n["id"] in hidden]
    positions = (
        {n["id"]: {"x": n["x"], "y": n["y"], "radius": n["radius"]} for n in g["nodes"]}
        if args.save_positions
        else None
    )

    presets = g.setdefault("viewPresets", [])
    name = args.name.strip()
    existing = next((p for p in presets if p.get("name") == name), None)
    if existing:
        existing["hiddenIds"] = hidden_list
        existing["positions"] = positions
        preset = existing
        verb = "已更新"
    else:
        preset = {"id": make_uid("vp"), "name": name, "hiddenIds": hidden_list, "positions": positions}
        presets.append(preset)
        verb = "已创建"

    if args.apply:
        g["hiddenNodeIds"] = list(hidden_list)
        g["activePresetId"] = preset["id"]

    save_space(path, g)
    vis, total = _preset_leaf_counts(g, hidden_list, idx)
    print(f"{verb}视图预设：{preset['name']} ({preset['id']})  显示 {vis}/{total}")


def cmd_apply_preset(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    if args.preset.strip().lower() in ("all", "全部", "全部图谱"):
        if isinstance(g.get("fullLayoutBackup"), dict):
            for n in g["nodes"]:
                pos = g["fullLayoutBackup"].get(n["id"])
                if pos:
                    n["x"], n["y"] = pos["x"], pos["y"]
                    if "radius" in pos:
                        n["radius"] = pos["radius"]
            g["fullLayoutBackup"] = None
        g["hiddenNodeIds"] = []
        g["activePresetId"] = None
        save_space(path, g)
        print("已恢复显示全部图谱。")
        return

    preset = _resolve_preset(g, args.preset)
    if isinstance(preset.get("positions"), dict):
        if not g.get("fullLayoutBackup"):
            g["fullLayoutBackup"] = {n["id"]: {"x": n["x"], "y": n["y"], "radius": n["radius"]} for n in g["nodes"]}
        for n in g["nodes"]:
            pos = preset["positions"].get(n["id"])
            if pos:
                n["x"], n["y"] = pos["x"], pos["y"]
                if "radius" in pos:
                    n["radius"] = pos["radius"]
    g["hiddenNodeIds"] = list(preset.get("hiddenIds", []))
    g["activePresetId"] = preset["id"]
    save_space(path, g)
    print(f"已切换到视图预设：{preset['name']} ({preset['id']})")


def cmd_delete_preset(args: argparse.Namespace) -> None:
    path, g = load_space(args.space)
    preset = _resolve_preset(g, args.preset)
    g["viewPresets"] = [p for p in g.get("viewPresets", []) if p.get("id") != preset["id"]]
    if g.get("activePresetId") == preset["id"]:
        g["activePresetId"] = None
    save_space(path, g)
    print(f"已删除视图预设：{preset['name']} ({preset['id']})")


def cmd_validate(args: argparse.Namespace) -> None:
    spaces = server.ensure_spaces_initialized()
    targets = [s for s in spaces if not args.space or s["id"] == args.space]
    if not targets:
        raise SystemExit(f"错误：未找到分区 '{args.space}'")
    for sp in targets:
        p = server.space_graph_path(sp["id"])
        g = server.read_json(p, server.EMPTY_GRAPH)
        server.validate_graph(g)
        print(f"OK  {sp['id']:12s}  nodes={len(g['nodes']):3d}  edges={len(g['edges']):3d}  presets={len(g.get('viewPresets', []))}")


def main() -> None:
    parser = argparse.ArgumentParser(description="MyMind 图谱读写 CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("spaces", help="列出所有独立分区").set_defaults(func=cmd_spaces)

    p_cs = sub.add_parser("create-space", help="新建独立分区")
    p_cs.add_argument("--name", required=True)
    p_cs.add_argument("--icon", default="")
    p_cs.add_argument("--theme", default="minimal", choices=server.VALID_THEMES)
    p_cs.set_defaults(func=cmd_create_space)

    search = sub.add_parser("search", help="按名称、别名和笔记查找节点")
    search.add_argument("--space", default="stem")
    search.add_argument("--query", required=True)
    search.set_defaults(func=cmd_search)

    audit = sub.add_parser("audit", help="只读检查重复、孤立、粒度与冗余先修")
    audit.add_argument("--space", default="stem")
    audit.add_argument("--node")
    audit.set_defaults(func=cmd_audit)

    p_tree = sub.add_parser("tree", help="以紧凑目录树查看分区")
    p_tree.add_argument("--space", default="stem")
    p_tree.add_argument("--node", default="")
    p_tree.set_defaults(func=cmd_tree)

    p_show = sub.add_parser("show", help="查看单个节点详情")
    p_show.add_argument("--space", default="stem")
    p_show.add_argument("--node", required=True)
    p_show.set_defaults(func=cmd_show)

    p_fr = sub.add_parser("frontier", help="列出当前可学前沿节点")
    p_fr.add_argument("--space", default="stem")
    p_fr.set_defaults(func=cmd_frontier)

    p_gl = sub.add_parser("goals", help="查看学习主线及进度")
    p_gl.add_argument("--space", default="stem")
    p_gl.set_defaults(func=cmd_goals)

    p_add = sub.add_parser("add-node", help="添加知识点或板块（自动寻找不重叠空位）")
    p_add.add_argument("--space", default="stem")
    p_add.add_argument("--name", required=True)
    p_add.add_argument("--alias", action="append", help="别名，可重复")
    p_add.add_argument("--id", default="")
    p_add.add_argument("--parent", default="")
    p_add.add_argument("--level", type=int, default=0, choices=(0, 1, 2))
    p_add.add_argument("--learned", action="store_true")
    p_add.add_argument("--unlearned", action="store_true")
    p_add.add_argument("--prereq", action="append")
    p_add.add_argument("--related", action="append")
    p_add.add_argument("--note", default="")
    p_add.add_argument("--color", default="")
    p_add.add_argument("--link", action="append", help="格式：标题|URL 或直接 URL")
    p_add.set_defaults(func=cmd_add_node)

    p_upd = sub.add_parser("update-node", help="更新节点状态、名称、笔记或标色")
    p_upd.add_argument("--space", default="stem")
    p_upd.add_argument("--node", required=True)
    p_upd.add_argument("--alias", action="append", help="追加别名，可重复")
    p_upd.add_argument("--clear-aliases", action="store_true", help="先清空已有别名")
    p_upd.add_argument("--name", default=None)
    p_upd.add_argument("--level", type=int, default=None, choices=(0, 1, 2))
    p_upd.add_argument("--learned", action="store_true")
    p_upd.add_argument("--unlearned", action="store_true")
    p_upd.add_argument("--note", default=None)
    p_upd.add_argument("--append-note", default="")
    p_upd.add_argument("--color", default=None)
    p_upd.add_argument("--add-link", action="append")
    p_upd.set_defaults(func=cmd_update_node)

    p_mv = sub.add_parser("move-node", help="更换节点所属父板块")
    p_mv.add_argument("--space", default="stem")
    p_mv.add_argument("--node", required=True)
    p_mv.add_argument("--parent", required=True, help="父节点 ID/名称，或 root")
    p_mv.set_defaults(func=cmd_move_node)

    p_del = sub.add_parser("delete-node", help="删除节点及其子树")
    p_del.add_argument("--space", default="stem")
    p_del.add_argument("--node", required=True)
    p_del.set_defaults(func=cmd_delete_node)

    p_ae = sub.add_parser("add-edge", help="添加先修边或跨领域关联边")
    p_ae.add_argument("--space", default="stem")
    p_ae.add_argument("--from", dest="source", required=True)
    p_ae.add_argument("--to", dest="target", required=True)
    p_ae.add_argument("--type", default="prereq", choices=("prereq", "related"))
    p_ae.add_argument("--label", default="")
    p_ae.set_defaults(func=cmd_add_edge)

    p_re = sub.add_parser("remove-edge", help="移除连线")
    p_re.add_argument("--space", default="stem")
    p_re.add_argument("--from", dest="source", required=True)
    p_re.add_argument("--to", dest="target", required=True)
    p_re.add_argument("--type", default="", choices=("", "prereq", "related"))
    p_re.set_defaults(func=cmd_remove_edge)

    p_ag = sub.add_parser("add-goal", help="添加学习主线")
    p_ag.add_argument("--space", default="stem")
    p_ag.add_argument("--name", required=True)
    p_ag.add_argument("--target", action="append", required=True)
    p_ag.add_argument("--note", default="")
    p_ag.set_defaults(func=cmd_add_goal)

    p_pr = sub.add_parser("presets", help="查看所有视图预设")
    p_pr.add_argument("--space", default="stem")
    p_pr.set_defaults(func=cmd_presets)

    p_sp = sub.add_parser("save-preset", help="创建或更新视图预设（指定显示/隐藏板块）")
    p_sp.add_argument("--space", default="stem")
    p_sp.add_argument("--name", required=True)
    p_sp.add_argument("--show", action="append", help="仅显示指定节点/板块及其子树，可重复")
    p_sp.add_argument("--hide", action="append", help="隐藏指定节点/板块及其子树，可重复")
    p_sp.add_argument("--with-prereqs", action="store_true", help="配合 --show 自动一并保留全部先修节点")
    p_sp.add_argument("--save-positions", action="store_true", help="同时保存当前节点坐标")
    p_sp.add_argument("--apply", action="store_true", help="保存后立即切换为当前生效预设")
    p_sp.set_defaults(func=cmd_save_preset)

    p_ap = sub.add_parser("apply-preset", help="切换视图预设（传入 all 恢复全部图谱）")
    p_ap.add_argument("--space", default="stem")
    p_ap.add_argument("--preset", required=True)
    p_ap.set_defaults(func=cmd_apply_preset)

    p_dp = sub.add_parser("delete-preset", help="删除视图预设")
    p_dp.add_argument("--space", default="stem")
    p_dp.add_argument("--preset", required=True)
    p_dp.set_defaults(func=cmd_delete_preset)

    p_arr = sub.add_parser("arrange", help="局部拓扑整理指定容器")
    p_arr.add_argument("--space", default="stem")
    p_arr.add_argument("--container", default="root")
    p_arr.set_defaults(func=cmd_arrange)

    p_val = sub.add_parser("validate", help="校验所有或单个分区的 JSON 完整性与防环")
    p_val.add_argument("--space", default="")
    p_val.set_defaults(func=cmd_validate)

    args = parser.parse_args()
    try:
        args.func(args)
    except ValueError as exc:
        raise SystemExit(f"校验失败：{exc}") from None


if __name__ == "__main__":
    main()
