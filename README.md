# MyMind

1. **无限画布，任意缩放拖拽**：全屏自由画布与多层级平滑放缩，支持地图与目录树视图切换。
2. **与 AI 对话耦合，把一次性 Token 建立为自己的知识库**：将 Antigravity、ChatGPT、Gemini 等 AI 讲解会话直接附着到对应知识点，随时速览回顾或跳回继续追问。
3. **全本地数据，完美适配 AI Agent 修改管理**：图谱以清晰 JSON 直存本地仓库（`data/spaces/`），基础功能零第三方依赖，天然支持 Git 备份与本地 AI Agent 直接读写维护。

![MyMind 知识地图与节点详情](docs/screenshots/map-stem-dark.png)

![MyMind 独立分区与主题](docs/screenshots/space-humanities-light.png)

![MyMind 目录树视图](docs/screenshots/tree-view-dark.png)

## 启动

```powershell
python server.py --open
```

或双击 [start.bat](start.bat)，打开 `http://127.0.0.1:8765`。

在「绑定讲解 → Gemini」粘贴分享链接或私人对话地址即可保存。公开分享页可选「读取并缓存」，需安装 Playwright 和 Chromium（`python -m pip install playwright`、`python -m playwright install chromium`）。正文仅缓存在 `data/gemini-shares/`，图谱保留链接与摘录。
