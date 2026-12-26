---
name: mymind-graph
description: >-
  Safely inspect, query, and modify MyMind knowledge graphs (spaces, nested
  nodes, prerequisite DAG edges, related edges, goals, mastery states, notes,
  colors, and automatic non-overlapping layout). Use whenever the user asks to
  view their graph, check what they learned or can learn next, add/split/move/
  rename/delete nodes, connect prerequisites, organize a container, create a
  space, find aliases, review granularity or duplicate concepts, audit prerequisites, or validate data/spaces/*.json.
---

# MyMind Graph Operations

Always use [graph_cli.py](./scripts/graph_cli.py) instead of hand-editing `data/spaces/*.json`. The script automatically assigns non-overlapping coordinates, updates ancestor enclosing circles, enforces hierarchy and prerequisite cycle checks via `server.py`, and writes atomically with `.bak` backups.

Run commands from the repository root (`d:\Projects\MyMind`). Any `--node`, `--parent`, `--from`, `--to`, `--container`, or `--target` argument accepts a node **ID**, name, or unique alias. Use IDs when several nodes match.

## 如何组织和维护知识

- **先找已有概念。** 把用户的描述转成中文名、英文名、缩写或关键机制，分别用 `search` 查找。结合路径、笔记与先修判断是否同义。例如“把矩阵分解为两个正交矩阵和对角矩阵”先查 `SVD`。脚本识别常用术语和已记录的别名，笔记与近似拼写只作候选。不要把相关概念当成同义词。语义明确时复用原节点，用 `--alias` 记录其他叫法。确实同名但概念不同才指定新的 `--id`。
- **控制粒度。** 需要独立学习、复习或被其他节点引用的概念才单独建点。公式、例题、误区和实现细节先用 `--append-note` 记录。同一层尽量处在相似抽象层次，例如 Transformer 与 CNN 可以并列，ReLU 放在激活函数下，Adam 放在优化算法下。跨板块复用先修或关联边。
- **拆分时保留原节点。** 用 `add-node --parent` 或 `move-node` 增加子项，保留原 ID、笔记、讲解和学习标记。原来已学的概念仍满足对应先修和主线，子项覆盖率另算。新子项默认未学，除非用户明确要求点亮。需要把它纳入主线时可以单独指定为目标。
- **检查时先给建议。** 配合 `tree`、`audit`、`show` 核对候选，结合学习目标逐条检查先修方向、缺失环节与分类。区分“理解所必需”和“有关联”。脚本只提示结构上的疑点。给出具体路径、理由、建议和对进度的影响。只要求检查时不改数据。调整整个分支用 `move-node`，合并前逐项核对笔记、讲解、先修和主线引用，不直接删掉含学习记录的子树。

## Common Commands

### Inspect spaces and graph structure (token-efficient)

```powershell
# List all independent spaces and learned counts
python .agents/skills/mymind-graph/scripts/graph_cli.py spaces

# Print compact tree of a space (or a subtree)
python .agents/skills/mymind-graph/scripts/graph_cli.py tree --space stem
python .agents/skills/mymind-graph/scripts/graph_cli.py tree --space stem --node Transformer

# Find names, aliases, notes and close spellings. Audit a branch against the whole space.
python .agents/skills/mymind-graph/scripts/graph_cli.py search --space stem --query "奇异值分解"
python .agents/skills/mymind-graph/scripts/graph_cli.py audit --space stem --node "AI 核心"

# Show full details of one node (notes, prereqs, related, links)
python .agents/skills/mymind-graph/scripts/graph_cli.py show --space stem --node 多头注意力

# List unlearned leaf nodes whose prerequisites are all learned
python .agents/skills/mymind-graph/scripts/graph_cli.py frontier --space stem

# List learning goals and progress
python .agents/skills/mymind-graph/scripts/graph_cli.py goals --space stem
```

### Add, update, move, and delete nodes

```powershell
# Add a new node (auto-places in open slot and resizes parent circles)
python .agents/skills/mymind-graph/scripts/graph_cli.py add-node `
  --space stem --name "GQA 分组查询注意力" --parent 注意力机制 `
  --prereq 多头注意力 --note "减少 KV Cache 显存带宽占用"

# Append aliases, or use --clear-aliases before replacing them
python .agents/skills/mymind-graph/scripts/graph_cli.py update-node `
  --space stem --node "KV Cache" --alias "键值缓存" --alias "KV 缓存"

# Mark learned / unlearned (or set level 0/1/2), edit note or color tag
python .agents/skills/mymind-graph/scripts/graph_cli.py update-node `
  --space stem --node 多头注意力 --learned --append-note "已手写 PyTorch 实现"

python .agents/skills/mymind-graph/scripts/graph_cli.py update-node `
  --space stem --node FlashAttention --color "#3b6ea5"

# Reparent a node (use --parent root to move to top level)
python .agents/skills/mymind-graph/scripts/graph_cli.py move-node `
  --space stem --node Softmax --parent 数学基础

# Delete a node and its subtree (cleans dangling edges and goal refs)
python .agents/skills/mymind-graph/scripts/graph_cli.py delete-node `
  --space stem --node 临时节点
```

### Edges, goals, layout, spaces, and validation

```powershell
# Add/remove prerequisite (prereq) or cross-domain weak link (related)
python .agents/skills/mymind-graph/scripts/graph_cli.py add-edge `
  --space stem --from 自注意力 --to 多头注意力 --type prereq

python .agents/skills/mymind-graph/scripts/graph_cli.py add-edge `
  --space stem --from Softmax --to "交叉熵与 KL 散度" --type related --label "温度系数直觉"

# Manage view presets (show/hide specific domains or topics + optional saved layout)
python .agents/skills/mymind-graph/scripts/graph_cli.py presets --space stem
python .agents/skills/mymind-graph/scripts/graph_cli.py save-preset `
  --space stem --name "推理优化专题" --show "KV Cache" --show FlashAttention --with-prereqs
python .agents/skills/mymind-graph/scripts/graph_cli.py apply-preset --space stem --preset "推理优化专题"
python .agents/skills/mymind-graph/scripts/graph_cli.py apply-preset --space stem --preset all
python .agents/skills/mymind-graph/scripts/graph_cli.py delete-preset --space stem --preset "推理优化专题"

# Locally arrange children inside one container (does not disturb other domains)
python .agents/skills/mymind-graph/scripts/graph_cli.py arrange --space stem --container Transformer

# Create a new independent space (themes: stem, humanities, arts, minimal)
python .agents/skills/mymind-graph/scripts/graph_cli.py create-space `
  --name 外语 --icon 语 --theme minimal

# Validate all space JSON files (cycles, references, schema)
python .agents/skills/mymind-graph/scripts/graph_cli.py validate
```

## Notes & Safeguards

- Available restrained tag colors: `#3b6ea5` (静蓝), `#2f856d` (松绿), `#b57a2e` (暖赭), `#a84a54` (绛红), `#71599c` (暮紫), `#5c6670` (岩灰), or `none` to clear.
- Prefer `--learned` (`level=2`) and `--unlearned` (`level=0`) for simple binary tracking; `--level 1` remains supported if the user explicitly asks for "学习中".
- After batch structural edits, run `validate` once to confirm every space passes integrity checks, and remind the user to refresh `http://127.0.0.1:8765` to see the updated map.
