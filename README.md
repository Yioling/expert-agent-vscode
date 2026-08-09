# ExpertHub kilo 定制插件 · 编译运行手册

> 交付物 ①：从零到在 VS Code 中 F5 调试的完整步骤 + 自测方案（含常见问题）。
> 覆盖 Windows / macOS / Linux 三个平台。
> 本文档配套本仓库的 `mock/`、`src/`、`scripts/`、`kilo.jsonc`。

---

## 0. 本仓库是什么

本目录是一个 **基于 Kilo Code 的定制扩展包**（采用「插件 + 扩展包方式」，不 fork 不改核心逻辑）。
它把 Kilo Code 变成一个 ExpertHub 专用客户端：

- 通过 `kilo.jsonc` 预置了 Mock 专家 Agent MCP Bridge（`mock/mcp-bridge.js`）
- 通过 VS Code 命令提供：选 Agent / 选项目 / Skill 目录 / 运行 Skill / 对话 / 配置令牌
- 实现了 Skill 同步客户端（`src/skill/`）：缓存 / checksum 校验 / 增量更新 / 版本回滚
- 实现了 Skill 本地执行引擎（`src/skill/executor.ts`）：4 种 action + knowledge_query 调 chat

目录结构：

```
kilo/
├── package.json            # 扩展包定义（extensionPack 声明依赖 Kilo Code）
├── tsconfig.json
├── kilo.jsonc              # MCP 配置：连接 mock bridge（项目级）
├── mock/
│   ├── mcp-bridge.js       # Mock MCP Bridge（零依赖，4 工具 stdio）
│   └── mock-data.js        # mock 数据（Agent/Skill 定义，对齐 UC-CROSS-06 6 维）
├── scripts/
│   ├── self-test.js        # mock bridge 自测（零依赖）
│   ├── demo.js             # 集成 demo（一键跑通全链路，无需 VS Code）
│   └── install.ps1         # Windows 一键安装（见下方）
├── src/
│   ├── extension.ts        # VS Code 扩展入口（命令/上下文注入/溯源跳转）
│   ├── bridge/client.ts    # stdio MCP 客户端
│   ├── chat/chatView.ts    # 对话视图（多轮聊天 UI，F-9/F-16/F-17）
│   └── skill/
│       ├── types.ts        # 类型定义
│       ├── cache.ts        # 本地缓存 + checksum + 增量 + 版本
│       ├── sync.ts         # Skill 同步客户端
│       └── executor.ts     # Skill 执行引擎
└── resources/              # 扩展图标（占位）
```

---

## 1. 环境前置（三平台通用）

| 工具 | 最低版本 | 说明 |
|:--|:--|:--|
| Node.js | v18+（推荐 v20 LTS） | 运行 mock bridge、编译 TS、打包 vsix |
| npm | v9+ | Node 自带 |
| Git | 任意 | 克隆 Kilo Code 仓库（仅调试 Kilo Code 本体时需要） |
| VS Code | v1.90+ | 扩展宿主 |
| 扩展 | CodeLLDB / esbuild（可选） | TS 调试可选 |

**安装 Node（三平台）：**

- **Windows**：下载 https://nodejs.org 的 LTS 安装包，或用 winget：
  ```powershell
  winget install OpenJS.NodeJS.LTS
  ```
- **macOS**（Homebrew）：
  ```bash
  brew install node
  ```
- **Linux**（Ubuntu/Debian）：
  ```bash
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
  ```

验证：
```bash
node --version   # 期望 v18 或更高
npm --version
```

---

## 2. 方式一：独立运行本扩展包（最快，无需克隆 Kilo Code 仓库）

> 如果你想**只用 mock 验证 ExpertHub 插件能力**（对话 / Skill 同步 / Skill 执行 / 溯源跳转），
> 不需要动 Kilo Code 本体，推荐此方式。本扩展作为独立扩展加载即可。

### 2.1 安装依赖

```bash
cd /path/to/kilo          # 本仓库目录
npm install
```

> 若网络受限，可只装必要依赖：mock bridge / 脚本均为零第三方依赖，可直接运行；
> `npm install` 主要用于 TypeScript 编译与 vsce 打包。

### 2.2 打开扩展开发宿主（F5）

1. 用 VS Code 打开本仓库目录
2. 确保已安装官方 **Kilo Code** 扩展（本扩展 `extensionPack` 声明了它）：
   ```bash
   code --install-extension Kilo-Org.kilocode
   ```
3. 按 `F5` 启动 **Extension Development Host**
4. 在新窗口里：
   - 点活动栏 ExpertHub 图标 → 侧边栏最上方出现「对话」视图
   - 命令面板（`Ctrl+Shift+P` / `Cmd+Shift+P`）→ 运行 `ExpertHub: 选择领域 Agent`
   - 选「充电领域专家」→ 自动同步 6 个 Skill
   - 在「对话」视图直接输入问题（多轮自由对话；Agent 返回带溯源的回答与可点击的功能建议按钮，如「运行 Skill：充电 Bringup SOP」）
   - 命令面板 → `ExpertHub: Skill 目录` → 选一个 Skill 逐步执行

> 本扩展加载机制：`package.json` 的 `contributes.commands` + `extensionPack`。
> 它把 Kilo Code 作为底层 Agent 运行时，本扩展负责 ExpertHub 专属 UI 与 MCP 配置。

### 2.3 常见问题（独立运行）

| 现象 | 原因 / 解法 |
|:--|:--|
| F5 无扩展开发宿主 | 需为扩展开发环境，先 `npm install` 并确认 `src/extension.ts` 已被 tsc 编译到 `dist/` |
| 找不到 `ExpertHub:` 命令 | 扩展未激活；先执行 `npm run compile`，再 F5 |
| mock bridge 报 `Cannot find module` | 用 Node 直接 `node mock/mcp-bridge.js` 定位路径问题 |

---

## 3. 方式二：在 Kilo Code 源码仓库上叠加本扩展（完整开发）

> 如果你想同时调试 Kilo Code 本体 + 本定制扩展。

### 3.1 克隆 Kilo Code

```bash
git clone https://github.com/Kilo-Org/kilocode.git
cd kilocode
```

### 3.2 安装依赖并构建

```bash
npm install
# 若仓库是 monorepo（有 workspace），可能需要：
npm run build       # 按 package.json 实际脚本
```

> **注意**：Kilo Code 仓库的实际构建脚本以其 `package.json` 为准。常见为：
> - `npm install`
> - `npm run build` 或 `npm run compile`
> - 开发调试：VS Code 中按 F5（仓库通常自带 `.vscode/launch.json`）

### 3.3 叠加本扩展包

把本仓库的 `src/`、`package.json`、`kilo.jsonc` 复制到 Kilo Code 仓库内（或作为独立扩展安装到 `~/.vscode/extensions/`），
然后在 Kilo Code 的 `kilo.jsonc`（项目级或全局）中确认 mock bridge 配置。

### 3.4 生产打包 vsix

```bash
cd /path/to/kilo
npm run package          # 调用 vsce package
# 产物 experthub-kilo-extension-0.1.0.vsix
```

离线安装：
```bash
code --install-extension experthub-kilo-extension-0.1.0.vsix
```

---

## 4. MCP 配置说明（kilo.jsonc）

本仓库根目录的 `kilo.jsonc` 已预置 Mock 专家 Agent MCP Bridge：

```jsonc
{
  "mcp": {
    "experthub": {
      "type": "local",
      "command": ["node", "./mock/mcp-bridge.js"],
      "environment": { "API_KEY": "" },
      "enabled": true,
      "timeout": 30000
    }
  }
}
```

- 项目级 `kilo.jsonc` 优先级高于全局 `~/.config/kilo/kilo.jsonc`
- 切换真实后端时，把 `command` 换成真实 MCP Bridge 的启动命令即可，业务层无需改动

---

## 5. 自测方案

### 5.1 自测 Mock MCP Bridge（4 工具）

```bash
node scripts/self-test.js
```

期望输出（最后一行）：
```
ALL CHECKS PASSED
```

覆盖断言：
1. `initialize` 握手成功
2. `tools/list` 包含 4 个工具：`list_agents` / `chat` / `list_skills` / `get_skill`
3. `list_agents` 返回 充电 / LCD 两个 Agent
4. `chat` 返回带 `sources[]`（含 file_path + line_number）的回答
5. `list_skills` 对充电 Agent 返回 6 个 Skill（对齐 UC-CROSS-06 6 维）
6. `get_skill` 返回含 4 类 action（navigate/check/input/verify）的步骤
7. 未知 skill_id 返回错误（`-32603`）

### 5.2 集成 Demo（一键全链路）

```bash
node scripts/demo.js          # 交互式
node scripts/demo.js --auto   # 全自动
```

演示链路：
连接 mock Bridge → `list_agents` → 选 Agent → `list_skills` 同步 → 本地缓存 → **二次同步验证 checksum 增量** → 展示 Skill 目录 → 选 Skill 逐步执行（含 `knowledge_query` 调 chat）→ chat 溯源演示。

### 5.3 VS Code 中手动验收

按「2.2」启动扩展开发宿主后，按验收标准逐项核对：

| 验收项 | 操作 | 期望 |
|:--|:--|:--|
| 连接 mock Bridge | 命令 `ExpertHub: 选择领域 Agent` | 弹出充电/LCD 列表 |
| 对话视图出现 | 活动栏 ExpertHub 图标 | 侧边栏顶部有「对话」视图 |
| 多轮自由对话 | 对话视图连续提问（含“运行充电 bringup sop”等） | 回答带溯源；返回可点击的功能建议按钮 |
| 通过对话选功能 | 点击建议按钮 | 自动切换 Agent / 运行 Skill / 打开目录 |
| chat 带溯源 | 对话视图输入 JEITA 问题 | 回答含可点击的文件路径:行号（溯源跳转） |
| Skill 列表出现 | `ExpertHub: Skill 目录` | 显示 6 个充电 Skill |
| Skill 逐步执行 | 选一个 Skill | 每步显示引导语，知识步骤调 chat |
| 切换 Agent 隔离 | 重选 LCD Agent | Skill 列表刷新为 LCD 的 |
| checksum 增量 | 重复 `ExpertHub: 同步 Skills` | 显示「未变化」，不重复下载 |

---

## 6. 跨平台命令汇总

| 步骤 | Windows (PowerShell) | macOS / Linux (bash) |
|:--|:--|:--|
| 装依赖 | `npm install` | `npm install` |
| 编译 TS | `npm run compile` | `npm run compile` |
| 自测 mock | `node scripts/self-test.js` | `node scripts/self-test.js` |
| 集成 demo | `node scripts/demo.js --auto` | `node scripts/demo.js --auto` |
| 启动 mock | `node mock/mcp-bridge.js` | `node mock/mcp-bridge.js` |
| 打包 vsix | `npm run package` | `npm run package` |
| 克隆 Kilo Code | `git clone https://github.com/Kilo-Org/kilocode.git` | 同左 |

---

## 7. 常见问题（FAQ）

**Q1：`npm install` 因网络失败？**
mock bridge、self-test、demo 均为**零第三方依赖**，可直接 `node` 运行，不依赖 `npm install`。
`npm install` 仅用于 TS 编译 / vsce 打包。若仍失败，可跳过编译，直接用 mock 演示。

**Q2：`node` 命令找不到？**
未安装 Node.js，见「1. 环境前置」。

**Q3：F5 打开的窗口里没有 `ExpertHub:` 命令？**
- 确认已执行 `npm run compile`（`dist/extension.js` 存在）
- 确认 `package.json` 的 `main` 指向 `./dist/extension.js`
- 重启扩展开发宿主

**Q4：想连真实后端怎么改？**
把 `kilo.jsonc` 中 `experthub` 的 `command` 换成真实 MCP Bridge 启动命令，
并在扩展配置里填入 token（命令 `ExpertHub: 配置访问令牌`）。

**Q5：Skill 同步走 MCP 而非 REST？**
是。架构图中 kilo 仅通过 MCP stdio 连接专家 Agent MCP Bridge，Skill 同步复用该链路，
不需要额外 HTTP 客户端，也不直连 CocoIndex (:8699)。

---

## 8. 安全与边界（B.3 / 约束）

- Skill 定义来自内部私有化后台，下载时校验 checksum
- 禁止执行 Skill 定义中的任意脚本：仅支持 `navigate/check/input/verify` 4 种 action
- 本地缓存仅存 JSON 定义，不包含可执行代码
- 不直连 CocoIndex；Skill 同步走 MCP 而非 REST

*手册结束。*


---

## 本项目说明
基于 kilo-code 框架的 **ExpertHub 专家系统 VSCode 插件**，实现工程师在编辑器内直接提问、结果溯源跳转、项目隔离的入口界面。

### 我负责的部分
- VSCode 插件 UI 开发（入口界面、交互）
- 对接专家系统后端能力

> 本项目为实习期间参与的企业级 AI 工程插件开发。
