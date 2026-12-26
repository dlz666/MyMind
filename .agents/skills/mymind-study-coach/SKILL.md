---
name: mymind-study-coach
description: Graph-aware study coaching, topic/paper breakdown, and next-step recommendations using MyMind's local knowledge graph with simplified binary status (learned vs. unlearned). Use when the user asks to learn a node/topic based on their existing knowledge, break down a new subject or paper into MyMind nodes, decide what to study next, or review and mark a topic as learned.
---

# MyMind 图谱学习教练

结合用户在 MyMind 中**学过 / 没学过**的个人知识图谱，提供“跳过已学废话、复用已有类比、学完顺手沉淀”的个性化学习与拆解工作流。

## 核心原则

1. **状态极简，只看学没学过**：
   - `已学` = 叶子节点 `level == 2`（父容器下所有叶子均为 `2` 时整体视为已学）。
   - `未学` = 其余所有节点（新建或重置未学统一写 `level = 0`）。
   - **不要**给用户做复杂的多级掌握度打分、百分比评估或“学习中”细分层级；讲解后只确认“学过了没，要不要点亮”。
2. **先读图，再开口讲**：讲解或拆解任何主题前，先用 `scripts/context_export.py` 导出用户的已学背景、未学先修和历史笔记，避免从零重复讲已知概念。
3. **跨概念复用到已有节点**：把论文、课程或新方向拆入图谱时，先对照已有节点，能连到已有已学节点当 `prereq` 就不要重复造轮子。
4. **学完及时更新图谱**：用户确认某个概念学懂/学过时，联动 `mymind-graph` 点亮节点（`--learned`）并按需补充一两句核心直觉笔记（`--append-note`）。

## 命令速查

以下命令均在项目根目录（`d:\Projects\MyMind`）执行：

```bash
# 1. 导出某个分区的全局背景（已学清单、可直接学前沿、未学阻塞、视图预设）
python .agents/skills/mymind-study-coach/scripts/context_export.py --space stem

# 2. 导出单个节点的学习简报（已学/未学先修、后续解锁、已有笔记）
python .agents/skills/mymind-study-coach/scripts/context_export.py --space stem --node "多头注意力"

# 3. 导出某个视图预设的拓扑学习路径（已学 vs 按先修排好的待学顺序）
python .agents/skills/mymind-study-coach/scripts/context_export.py --space stem --preset "吃透 Transformer 底层"

# 需要结构化数据时可追加 --json
python .agents/skills/mymind-study-coach/scripts/context_export.py --space stem --node "多头注意力" --json
```

## 三类标准工作流

### 场景 A：结合已有基础讲解某个节点

1. 先运行 `context_export.py --space <id> --node "<节点>"`。
2. 按导出的简报定制讲解策略：
   - **已学先修**：直接当作已知前提，用用户已学过的概念做类比和推导起点，不再从头科普。
   - **未学先修**：先判断是否强依赖；强依赖则给 1 分钟直觉铺垫，或询问用户要不要先学那个前置节点。
   - **已有笔记**：结合用户已有笔记直接往下推进，避免重复讲已知内容。
3. 讲完后轻量收尾：
   - 问用户“这个点感觉学过/通了吗？需要我帮你点亮节点并补记核心要点吗？”
   - 用户确认后：调用 `mymind-graph` 的 `update-node --learned`（可附带 `--append-note`）。

### 场景 B：把一篇论文 / 一门课 / 一个新方向拆解进图谱

1. 先运行 `context_export.py --space <id>`（必要时配合 `mymind-graph` 的 `tree`），摸清现有分层和已学节点。
2. 设计一份精炼的拆解草案先给用户看（通常 3–8 个关键概念，避免过度碎裂）：
   - 标出哪些直接挂到现有父容器、哪些需要新父容器；
   - 标出每条 `prereq` 先修边，尽量连接到图谱里**已学/已有**的节点；
   - 如果用户提到某些基础已经学过，标出来一起设 `--level 2`。
3. 用户确认后，使用 `mymind-graph` 的 `add-node`、`add-edge`、`save-preset` 和 `arrange` 落盘。

### 场景 C：不知道接下来学什么（前沿推荐）

1. 运行 `context_export.py --space <id>`（或针对特定 `--preset`）。
2. 从 **当前可直接学（先修全已学）** 中挑选 1–3 个高价值节点推荐给用户，简明说明：
   - 它正好踩在哪些**已学**基础上；
   - 学过之后会直接解锁哪些后续节点或推进哪个视图预设。
