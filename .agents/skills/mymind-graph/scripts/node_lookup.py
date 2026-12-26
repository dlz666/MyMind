"""图谱与归档共用的节点名称、别名和候选项查找。"""

import re
import unicodedata
from difflib import SequenceMatcher


def key(text):
    return re.sub(r"[\s_-]+", "", unicodedata.normalize("NFKC", text).casefold())


# 只展开明确同义的词。其余领域通过节点 aliases 补充。
GROUPS = [
    ("SVD", "奇异值分解", "Singular Value Decomposition"),
    ("Transformer", "变换器"),
    ("MHA", "多头注意力", "Multi-Head Attention"),
    ("GD", "梯度下降", "Gradient Descent"),
    ("自注意力", "Self-Attention"),
    ("FFN", "前馈网络", "Feed Forward Network"),
    ("MLP", "多层感知机", "Multilayer Perceptron"),
    ("反向传播", "Backpropagation"),
    ("层归一化", "LayerNorm", "Layer Normalization"),
    ("RoPE", "旋转位置编码", "Rotary Position Embedding"),
]
SYNONYMS = {key(word): {key(w) for w in group} for group in GROUPS for word in group}


def terms(node):
    names = [node["name"], *node.get("aliases", [])]
    result = {key(name) for name in names if name.strip()}
    # 识别“特征值与 SVD”、“前馈网络 FFN”，不把“SVD 应用”当成 SVD 本身。
    for part in re.split(r"[与和、/&]", node["name"]):
        word = key(part)
        if word in SYNONYMS:
            result.add(word)
        suffix = re.fullmatch(r"\s*([\u4e00-\u9fff]+)\s+([A-Za-z]+)\s*", part)
        if suffix:
            label, acronym = map(key, suffix.groups())
            if label in SYNONYMS.get(acronym, ()) or (label, acronym) == ("位置编码", "rope"):
                result.add(acronym)
    for word in list(result):
        result.update(SYNONYMS.get(word, ()))
    return result


def describe(node, by_id):
    path = [node["name"]]
    parent = node.get("parentId")
    while parent:
        path.append(by_id[parent]["name"])
        parent = by_id[parent].get("parentId")
    return f"{' / '.join(reversed(path))} ({node['id']})"


def matches(nodes, ref, *, suggest=False):
    query = key(ref)
    if not query:
        return [n for n in nodes if n["id"] == ref]
    hits = []
    for node in nodes:
        words = terms(node)
        if node["id"] == ref:
            score = 5
        elif key(node["name"]) == query:
            score = 4
        elif query in words:
            score = 3
        elif not suggest:
            continue
        elif any(query in word for word in words):
            score = 2
        elif query in key(node.get("note") or ""):
            score = 1
        else:
            score = max((SequenceMatcher(None, query, w).ratio() for w in words), default=0)
            if score < 0.75:
                continue
        hits.append((score, node))
    return [n for _, n in sorted(hits, key=lambda hit: -hit[0])]


def resolve_node(graph, ref):
    nodes = graph["nodes"]
    hits = matches(nodes, ref)
    if len(hits) == 1 or (hits and hits[0]["id"] == ref):
        return hits[0]
    by_id = {n["id"]: n for n in nodes}
    reason = "匹配多个节点" if hits else "找不到节点"
    options = hits or matches(nodes, ref, suggest=True)[:5]
    hint = "，候选如下，请使用节点 ID：\n" + "\n".join(describe(n, by_id) for n in options) if options else ""
    raise SystemExit(f"错误：{reason} '{ref}'{hint}")
