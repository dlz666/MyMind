# MyMind

专注个人知识图谱（Map）本身，极简、纯本地、零第三方依赖：

1. **无限画布，任意缩放拖拽**：全屏自由画布与多层级平滑放缩，支持地图与目录树视图切换，以及多独立分区与学科主题。
2. **灵活筛选与自动排版**：支持树状勾选显隐、保存/切换视图预设布局，以及多风格一键自动排版。
3. **全本地数据，完美适配 AI Agent 修改管理**：图谱以清晰 JSON 直存本地仓库（`data/spaces/`），天然支持 Git 备份与本地 AI Agent 直接读写维护（AI 对话知识库独立落在 [Chatbase](https://github.com/dlz666/Chatbase)，后续再做耦合）。

![MyMind 根视图](docs/screenshots/cs.png)

![MyMind 节点内部](docs/screenshots/cs2.png)

![MyMind 人文主题](docs/screenshots/literature.png)

## 启动

```powershell
python server.py --open
```

或双击 [start.bat](start.bat)，打开 `http://127.0.0.1:8765`。

## 图谱命令

[图谱命令](.agents/skills/mymind-graph/SKILL.md)支持节点增删改查、视图预设管理、`search` 和只读的 `audit`。节点可用 `--alias` 添加别名，保存在可选的 `aliases` 字符串列表中；拆分已学节点时，保留自身已学标记，子项覆盖率单独计算。命令行写入后刷新页面或切换分区查看；若网页提示保存冲突，先导出要保留的修改再刷新。
