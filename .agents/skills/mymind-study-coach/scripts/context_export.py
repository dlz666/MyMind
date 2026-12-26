#!/usr/bin/env python3
"""MyMind 学习上下文导出脚本（极简二元状态：只区分 已学 vs 未学）。"""

from __future__ import annotations

import argparse
import json
import sys
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")


def load_space(space_id: str) -> tuple[dict, dict]:
    spaces = server.ensure_spaces_initialized()
    sp = next((s for s in spaces if s["id"] == space_id), None)
    if not sp:
        ids = ", ".join(s["id"] for s in spaces)
        raise SystemExit(f"错误：未找到分区 '{space_id}'（可用分区：{ids}）")
    graph = server.read_json(server.space_graph_path(space_id), server.EMPTY_GRAPH)
    return sp, graph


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
        "prereqs_of": prereqs_of,
        "dependents_of": dependents_of,
        "related_of": related_of,
    }


def is_leaf(nid: str, idx: dict) -> bool:
    return len(idx["children_of"][nid]) == 0


def is_learned(nid: str, idx: dict) -> bool:
    """极简二元判定：叶子看 level==2，父容器看全部叶子是否均已学。"""
    kids = idx["children_of"][nid]
    if not kids:
        return idx["by_id"][nid].get("level") == 2
    return all(is_learned(c["id"], idx) for c in kids)


def status_label(learned: bool) -> str:
    return "已学" if learned else "未学"


def node_path(nid: str, idx: dict) -> str:
    parts = []
    cur: str | None = nid
    seen: set[str] = set()
    while cur and cur in idx["by_id"] and cur not in seen:
        seen.add(cur)
        parts.append(idx["by_id"][cur]["name"])
        cur = idx["by_id"][cur].get("parentId")
    return " / ".join(reversed(parts))


def top_root_name(nid: str, idx: dict) -> str:
    cur: str | None = nid
    last = idx["by_id"][nid]["name"]
    seen: set[str] = set()
    while cur and cur in idx["by_id"] and cur not in seen:
        seen.add(cur)
        last = idx["by_id"][cur]["name"]
        cur = idx["by_id"][cur].get("parentId")
    return last


def leaf_descendants(nid: str, idx: dict) -> list[str]:
    kids = idx["children_of"][nid]
    if not kids:
        return [nid]
    out: list[str] = []
    for c in kids:
        out.extend(leaf_descendants(c["id"], idx))
    return out


def resolve_node(graph: dict, ref: str) -> dict:
    nodes = graph.get("nodes", [])
    for n in nodes:
        if n["id"] == ref:
            return n
    exact = [n for n in nodes if n.get("name", "").strip() == ref.strip()]
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        ids = ", ".join(f"{n['id']}({n['name']})" for n in exact)
        raise SystemExit(f"错误：存在多个同名节点 '{ref}'，请改用节点 ID：{ids}")
    ci = [n for n in nodes if n.get("name", "").strip().casefold() == ref.strip().casefold()]
    if len(ci) == 1:
        return ci[0]
    raise SystemExit(f"错误：找不到节点 '{ref}'")


def resolve_preset(graph: dict, ref: str) -> dict:
    presets = graph.get("viewPresets", [])
    for p in presets:
        if p.get("id") == ref:
            return p
    exact = [p for p in presets if p.get("name", "").strip() == ref.strip()]
    if len(exact) == 1:
        return exact[0]
    ci = [p for p in presets if ref.strip().casefold() in p.get("name", "").strip().casefold()]
    if len(ci) == 1:
        return ci[0]
    if len(ci) > 1:
        names = ", ".join(f"{p['id']}({p['name']})" for p in ci)
        raise SystemExit(f"错误：匹配到多个视图预设 '{ref}'，请改用 ID：{names}")
    raise SystemExit(f"错误：找不到视图预设 '{ref}'")


def expand_preset_leaves(preset: dict, graph: dict, idx: dict) -> set[str]:
    hset = set(preset.get("hiddenIds", []))
    leaves: set[str] = set()
    for n in graph.get("nodes", []):
        if idx["children_of"][n["id"]]:
            continue
        cur = n
        hidden = False
        while cur:
            if cur["id"] in hset:
                hidden = True
                break
            pid = cur.get("parentId")
            cur = idx["by_id"].get(pid) if pid else None
        if not hidden:
            leaves.add(n["id"])
    return leaves


def resolve_goal(graph: dict, ref: str) -> dict:
    goals = graph.get("goals", [])
    for g in goals:
        if g.get("id") == ref:
            return g
    exact = [g for g in goals if g.get("name", "").strip() == ref.strip()]
    if len(exact) == 1:
        return exact[0]
    ci = [g for g in goals if ref.strip().casefold() in g.get("name", "").strip().casefold()]
    if len(ci) == 1:
        return ci[0]
    if len(ci) > 1:
        names = ", ".join(f"{g['id']}({g['name']})" for g in ci)
        raise SystemExit(f"错误：匹配到多个主线目标 '{ref}'，请改用 ID：{names}")
    raise SystemExit(f"错误：找不到主线目标 '{ref}'")


def collect_upstream(start_ids: list[str], idx: dict) -> set[str]:
    """收集所有传递先修（不含 start_ids 自身，除非被其他节点依赖）。"""
    seen: set[str] = set()
    q = deque(start_ids)
    while q:
        cur = q.popleft()
        for p in idx["prereqs_of"][cur]:
            if p not in seen:
                seen.add(p)
                q.append(p)
    return seen


def expand_goal_leaves(goal: dict, idx: dict) -> tuple[set[str], set[str]]:
    """将主线目标展开为 (目标叶子集合, 含全部先修的叶子总集合)。"""
    raw_targets = [tid for tid in goal.get("targetNodeIds", []) if tid in idx["by_id"]]
    target_leaves: set[str] = set()
    for tid in raw_targets:
        target_leaves.update(leaf_descendants(tid, idx))

    upstream_nodes = collect_upstream(list(set(raw_targets) | target_leaves), idx)
    all_leaves: set[str] = set(target_leaves)
    for uid in upstream_nodes:
        all_leaves.update(leaf_descendants(uid, idx))
    return target_leaves, all_leaves


def topo_order(node_ids: set[str], idx: dict) -> list[str]:
    in_deg = {nid: 0 for nid in node_ids}
    adj: dict[str, list[str]] = {nid: [] for nid in node_ids}
    for nid in node_ids:
        for p in idx["prereqs_of"][nid]:
            if p in node_ids:
                adj[p].append(nid)
                in_deg[nid] += 1
    q = deque(sorted((nid for nid, d in in_deg.items() if d == 0), key=lambda x: idx["by_id"][x]["name"]))
    order: list[str] = []
    while q:
        cur = q.popleft()
        order.append(cur)
        for nxt in sorted(adj[cur], key=lambda x: idx["by_id"][x]["name"]):
            in_deg[nxt] -= 1
            if in_deg[nxt] == 0:
                q.append(nxt)
    # 兜底：若有未入队节点（异常图谱）按名称追加
    for nid in sorted(node_ids):
        if nid not in order:
            order.append(nid)
    return order


def brief_node(nid: str, idx: dict) -> dict:
    n = idx["by_id"][nid]
    return {
        "id": nid,
        "name": n["name"],
        "path": node_path(nid, idx),
        "learned": is_learned(nid, idx),
        "status": status_label(is_learned(nid, idx)),
    }


def export_space(sp: dict, graph: dict, idx: dict, as_json: bool) -> None:
    leaves = [n["id"] for n in graph.get("nodes", []) if is_leaf(n["id"], idx)]
    learned_leaves = [nid for nid in leaves if is_learned(nid, idx)]
    unlearned_leaves = [nid for nid in leaves if not is_learned(nid, idx)]

    ready: list[dict] = []
    blocked: list[dict] = []
    for nid in unlearned_leaves:
        missing = [p for p in idx["prereqs_of"][nid] if not is_learned(p, idx)]
        item = {
            **brief_node(nid, idx),
            "prereqs": [idx["by_id"][p]["name"] for p in idx["prereqs_of"][nid]],
            "missingPrereqs": [idx["by_id"][p]["name"] for p in missing],
            "unlocks": [idx["by_id"][d]["name"] for d in idx["dependents_of"][nid]],
        }
        if not missing:
            ready.append(item)
        else:
            blocked.append(item)

    learned_by_domain: dict[str, list[str]] = {}
    for nid in learned_leaves:
        dom = top_root_name(nid, idx)
        learned_by_domain.setdefault(dom, []).append(idx["by_id"][nid]["name"])

    presets_data = []
    for p in graph.get("viewPresets", []):
        scope_leaves = expand_preset_leaves(p, graph, idx)
        done_t = [tid for tid in scope_leaves if is_learned(tid, idx)]
        todo_t = [tid for tid in scope_leaves if not is_learned(tid, idx)]
        next_ready = sorted(
            idx["by_id"][tid]["name"]
            for tid in todo_t
            if all(is_learned(pr, idx) for pr in idx["prereqs_of"][tid])
        )
        presets_data.append({
            "id": p["id"],
            "name": p["name"],
            "learnedCount": len(done_t),
            "totalCount": len(scope_leaves),
            "nextReady": next_ready,
        })

    payload = {
        "mode": "space",
        "space": {"id": sp["id"], "name": sp["name"]},
        "summary": {
            "totalLeaves": len(leaves),
            "learnedLeaves": len(learned_leaves),
            "unlearnedLeaves": len(unlearned_leaves),
        },
        "learnedByDomain": learned_by_domain,
        "readyToLearn": ready,
        "blockedUnlearned": blocked,
        "viewPresets": presets_data,
    }

    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    print(f"# MyMind 学习背景 · {sp['name']} ({sp['id']})")
    print(f"总计叶子概念：{len(leaves)} | 已学：{len(learned_leaves)} | 未学：{len(unlearned_leaves)}")

    print("\n## 一、已学知识（可直接作为前提与类比）")
    if not learned_by_domain:
        print("- 暂无已学节点")
    else:
        for dom, names in learned_by_domain.items():
            print(f"- **{dom}**：{'、'.join(names)}")

    print(f"\n## 二、当前可直接学（先修全部已学，共 {len(ready)} 项）")
    if not ready:
        print("- 暂无")
    else:
        for item in ready:
            pre = f"（已具备先修：{'、'.join(item['prereqs'])}）" if item["prereqs"] else "（无先修要求）"
            unl = f" -> 解锁：{'、'.join(item['unlocks'])}" if item["unlocks"] else ""
            print(f"- {item['path']} [{item['id']}] {pre}{unl}")

    print(f"\n## 三、其余未学节点（仍有未学先修，共 {len(blocked)} 项）")
    if not blocked:
        print("- 暂无")
    else:
        for item in blocked:
            print(f"- {item['path']} [{item['id']}]（待补先修：{'、'.join(item['missingPrereqs'])}）")

    if presets_data:
        print("\n## 四、视图预设")
        for p in presets_data:
            nxt = f" | 可直接推进：{'、'.join(p['nextReady'])}" if p["nextReady"] else ""
            print(f"- {p['name']} [{p['id']}]：已学 {p['learnedCount']}/{p['totalCount']}{nxt}")


def export_node(sp: dict, graph: dict, idx: dict, ref: str, as_json: bool) -> None:
    node = resolve_node(graph, ref)
    nid = node["id"]
    learned = is_learned(nid, idx)

    direct_pre = idx["prereqs_of"][nid]
    all_upstream = collect_upstream([nid], idx)
    indirect_pre = [p for p in topo_order(all_upstream, idx) if p not in direct_pre]

    pre_learned = [brief_node(p, idx) for p in direct_pre if is_learned(p, idx)]
    pre_unlearned = [brief_node(p, idx) for p in direct_pre if not is_learned(p, idx)]
    up_unlearned = [brief_node(p, idx) for p in indirect_pre if not is_learned(p, idx)]

    dependents = [brief_node(d, idx) for d in idx["dependents_of"][nid]]
    related = [{**brief_node(rid, idx), "label": lbl} for rid, lbl in idx["related_of"][nid]]

    sub_leaves = []
    if not is_leaf(nid, idx):
        for lid in leaf_descendants(nid, idx):
            sub_leaves.append(brief_node(lid, idx))

    payload = {
        "mode": "node",
        "space": {"id": sp["id"], "name": sp["name"]},
        "node": {
            "id": nid,
            "name": node["name"],
            "path": node_path(nid, idx),
            "isLeaf": is_leaf(nid, idx),
            "learned": learned,
            "status": status_label(learned),
            "note": node.get("note", ""),
        },
        "subLeaves": sub_leaves,
        "directPrereqsLearned": pre_learned,
        "directPrereqsUnlearned": pre_unlearned,
        "indirectPrereqsUnlearned": up_unlearned,
        "dependents": dependents,
        "related": related,
    }

    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    print(f"# 学习简报：{node['name']} [{nid}]")
    print(f"- 分区：{sp['name']} ({sp['id']})")
    print(f"- 路径：{node_path(nid, idx)}")
    print(f"- 当前状态：**{status_label(learned)}**")

    if sub_leaves:
        done_s = [x["name"] for x in sub_leaves if x["learned"]]
        todo_s = [x["name"] for x in sub_leaves if not x["learned"]]
        print(f"\n## 包含子概念（已学 {len(done_s)}/{len(sub_leaves)}）")
        print(f"- 已学：{'、'.join(done_s) if done_s else '无'}")
        print(f"- 未学：{'、'.join(todo_s) if todo_s else '无'}")

    print("\n## 先修背景")
    print(f"- 已学直接先修（可直接当已知）：{'、'.join(x['name'] for x in pre_learned) if pre_learned else '无'}")
    print(f"- 未学直接先修（需铺垫或先补）：{'、'.join(x['name'] for x in pre_unlearned) if pre_unlearned else '无'}")
    if up_unlearned:
        print(f"- 更上游未学先修：{'、'.join(x['name'] for x in up_unlearned)}")

    if dependents:
        dep_txt = "、".join(f"{x['name']}({x['status']})" for x in dependents)
        print(f"\n## 学完后解锁\n- {dep_txt}")

    if related:
        rel_txt = "、".join(
            f"{x['name']}({x['status']}{(':' + x['label']) if x['label'] else ''})"
            for x in related
        )
        print(f"\n## 跨领域关联\n- {rel_txt}")

    if node.get("note"):
        print(f"\n## 已有笔记\n{node['note']}")


def export_goal(sp: dict, graph: dict, idx: dict, ref: str, as_json: bool) -> None:
    goal = resolve_goal(graph, ref)
    target_leaves, scope = expand_goal_leaves(goal, idx)

    ordered = topo_order(scope, idx)
    done_list = [brief_node(nid, idx) for nid in ordered if is_learned(nid, idx)]
    todo_list = []
    for nid in ordered:
        if is_learned(nid, idx):
            continue
        missing = [idx["by_id"][p]["name"] for p in idx["prereqs_of"][nid] if not is_learned(p, idx)]
        todo_list.append({
            **brief_node(nid, idx),
            "isTarget": nid in target_leaves,
            "ready": len(missing) == 0,
            "missingPrereqs": missing,
        })

    payload = {
        "mode": "goal",
        "space": {"id": sp["id"], "name": sp["name"]},
        "goal": {"id": goal["id"], "name": goal["name"], "note": goal.get("note", "")},
        "learned": done_list,
        "todoOrdered": todo_list,
    }

    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    print(f"# 主线学习简报：{goal['name']} [{goal['id']}]")
    print(f"- 分区：{sp['name']} ({sp['id']})")
    if goal.get("note"):
        print(f"- 备注：{goal['note']}")
    print(f"- 涉及概念：已学 {len(done_list)} / 待学 {len(todo_list)}")

    print("\n## 已学（跳过或作类比）")
    if done_list:
        print("- " + "、".join(x["name"] for x in done_list))
    else:
        print("- 暂无")

    print("\n## 待学路线（按先修先后顺序）")
    if not todo_list:
        print("- 全部已学！")
    else:
        for i, item in enumerate(todo_list, 1):
            tag = "[可直接学]" if item["ready"] else f"[待先修：{'、'.join(item['missingPrereqs'])}]"
            star = " ★目标" if item["isTarget"] else " (前置)"
            print(f"{i}. {item['path']} [{item['id']}] {tag}{star}")


def export_preset(sp: dict, graph: dict, idx: dict, ref: str, as_json: bool) -> None:
    preset = resolve_preset(graph, ref)
    scope = expand_preset_leaves(preset, graph, idx)
    ordered = topo_order(scope, idx)
    done_list = [brief_node(nid, idx) for nid in ordered if is_learned(nid, idx)]
    todo_list = []
    for nid in ordered:
        if is_learned(nid, idx):
            continue
        missing = [idx["by_id"][p]["name"] for p in idx["prereqs_of"][nid] if not is_learned(p, idx)]
        todo_list.append({
            **brief_node(nid, idx),
            "ready": len(missing) == 0,
            "missingPrereqs": missing,
        })

    payload = {
        "mode": "preset",
        "space": {"id": sp["id"], "name": sp["name"]},
        "preset": {"id": preset["id"], "name": preset["name"]},
        "learned": done_list,
        "todoOrdered": todo_list,
    }

    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    print(f"# 预设学习简报：{preset['name']} [{preset['id']}]")
    print(f"- 分区：{sp['name']} ({sp['id']})")
    print(f"- 涉及概念：已学 {len(done_list)} / 待学 {len(todo_list)}")

    print("\n## 已学（跳过或作类比）")
    print("- " + ("、".join(x["name"] for x in done_list) if done_list else "暂无"))

    print("\n## 待学路线（按先修先后顺序）")
    if not todo_list:
        print("- 全部已学！")
    else:
        for i, item in enumerate(todo_list, 1):
            tag = "[可直接学]" if item["ready"] else f"[待先修：{'、'.join(item['missingPrereqs'])}]"
            print(f"{i}. {item['path']} [{item['id']}] {tag}")


def main() -> None:
    p = argparse.ArgumentParser(description="MyMind 学习上下文导出（二元状态：已学 / 未学）")
    p.add_argument("--space", required=True, help="分区 ID，如 stem / humanities / arts")
    group = p.add_mutually_exclusive_group()
    group.add_argument("--node", help="导出单个节点的学习简报（节点 ID 或名称）")
    group.add_argument("--preset", help="导出某个视图预设的学习路线（预设 ID 或名称）")
    group.add_argument("--goal", help="兼容参数：按旧版主线或同名预设导出")
    p.add_argument("--json", action="store_true", help="以 JSON 格式输出")
    args = p.parse_args()

    sp, graph = load_space(args.space)
    idx = build_index(graph)

    if args.node:
        export_node(sp, graph, idx, args.node, args.json)
    elif args.preset:
        export_preset(sp, graph, idx, args.preset, args.json)
    elif args.goal:
        if graph.get("goals"):
            export_goal(sp, graph, idx, args.goal, args.json)
        else:
            export_preset(sp, graph, idx, args.goal, args.json)
    else:
        export_space(sp, graph, idx, args.json)


if __name__ == "__main__":
    main()
