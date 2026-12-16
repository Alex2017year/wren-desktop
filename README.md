# Wren

一个 macOS 桌面 AI 助手：左边对话列表，中间聊天，右边是一个真浏览器侧栏；打开“电脑控制”后，它能看屏幕、用鼠标键盘和 macOS 辅助功能（Accessibility）操作你的 Mac。

![Wren 界面（在 Linux 无头环境里截的，右侧网页因网络限制没加载）](docs/screenshot.png)

技术栈：Electron + React + TypeScript（主程序和界面），外加一个很小的 Swift 命令行助手 `macctl`（鼠标、键盘、Accessibility）。

## 功能

- **聊天**：流式输出、Markdown、可折叠的思考摘要、每一步工具调用都显示成小条，截图有缩略图。对话存在本机。
- **模型可配**：默认 Anthropic `claude-opus-5-5`（adaptive thinking，effort 可调，开启了服务端 refusal fallback）；也支持 **DeepSeek**（`deepseek-flash` / `deepseek-v4-pro`，思考力度可调），以及任何 OpenAI 兼容的 Chat Completions 接口（OpenAI、本地模型网关等）。
- **右侧浏览器**（⌘\ 开关）：
  - 你和模型共用同一个页面。
  - **选取元素**：点按钮后在网页上点一下，那个元素的结构化信息（标签、role、可读名称、CSS 选择器、属性、outerHTML、位置）加上一张裁剪截图会作为附件放进输入框。
  - **附加整页**：把页面正文作为附件。
  - 模型通过工具操作浏览器：`browser_snapshot` 返回带 `[ref=e12]` 的可访问性树，再用 `browser_click / type / select_option / press_key / scroll / hover / read_text / screenshot / navigate / back / forward / wait` 按 ref 操作。点击和输入走 Electron 的可信输入事件（`sendInputEvent` / `insertText`），不是 JS 模拟点击。
- **电脑控制**（每个对话单独开关，默认关）：
  - Claude 新模型用官方 `computer_toolset_20260801`（17 个动作：截图、放大、各种点击、拖动、滚动、输入、按键、按住、等待等）；其他模型用一个等价的 `computer` 工具。
  - 原生应用优先走 Accessibility：`mac_ax_tree` 读出当前应用窗口的控件树（每个控件有 ref 和截图坐标），`mac_ax_action` 按 ref 点按钮、填文本框、聚焦等；`mac_open_app`、`mac_list_apps`。
  - **安全与收回控制**：开始操作前弹窗问你（设置里可改成每一步都问）；操作期间主窗口最小化，右下角有状态条和“停止”按钮；**动一下鼠标**、点“停止”或按 **⌘⇧⎋** 都会立刻停下。
  - 模型在付款、发消息、删除等之前会调用 `ask_user_confirmation` 弹窗请你确认；页面和截图里的文字被当作数据，不当作指令。

## 在 Mac 上运行

需要：macOS 13 以上，Node.js 20 以上，Xcode 命令行工具（`xcode-select --install`）。

```bash
npm install
npm run helper:build      # 编译 Swift 助手 macctl（只能在 Mac 上）
ant auth login            # 或者设置 ANTHROPIC_API_KEY，或在 Wren 的设置里填 API Key
npm run dev               # 开发模式启动
```

如果 `npm run dev` 报 `Error: Electron uninstall`，说明 `npm install` 时 Electron 本体没下载成功（`node_modules/electron/dist/` 是空的），补一下：`node node_modules/electron/install.js`。

关于凭据：Wren 的设置里没填 Key 时，会用 Anthropic SDK 自己找到的凭据（`ANTHROPIC_API_KEY` 环境变量，或 `ant auth login` 登录后的配置）。如果你在 Claude Code 里跑这些命令，而它提示自己的 `/login` 快过期或已过期，先在 Claude Code 里重新 `/login` 再继续，否则 Claude Code 可能不经询问改用这个登录，把当前对话发到 Console 组织并按它计费。在设置里填的 Key 用 macOS 钥匙串（Electron safeStorage）加密保存。

### 用 DeepSeek

设置 > 模型服务选 **DeepSeek**，填 API Key（不填则用环境变量 `DEEPSEEK_API_KEY`）。默认 Base URL `https://api.deepseek.com`。

| 模型 | 看图 | 适合 |
|---|---|---|
| `deepseek-flash`（默认） | 能 | 日常对话、浏览器、电脑控制（要看截图） |
| `deepseek-v4-pro` | 不能 | 纯文字任务；图片会换成一句“已省略”的说明，电脑控制只能靠 Accessibility 控件树 |

思考力度对应 DeepSeek 的 `reasoning_effort`：`none`（关闭思考）/ `low` / `high`（默认）/ `max`。思考模式下带工具调用时，DeepSeek 要求把之前每一轮的 `reasoning_content` 原样传回，Wren 会自动处理。旧模型名 `deepseek-chat` / `deepseek-reasoner` 已于 2026-07-24 停用。

打包成 .app / .dmg：

```bash
npm run dist:mac          # 产物在 dist/
```

没有签名证书时 electron-builder 会生成未签名的应用，第一次打开要在“系统设置 > 隐私与安全性”里点“仍要打开”。

### 授权（电脑控制需要）

| 权限 | 用来做什么 | 在哪里打开 |
|---|---|---|
| 辅助功能 Accessibility | 发鼠标键盘事件、读别的应用的控件树 | 系统设置 > 隐私与安全性 > 辅助功能 |
| 屏幕录制 Screen Recording | 截屏 | 系统设置 > 隐私与安全性 > 屏幕与系统音频录制 |

macOS 把权限算在“负责的应用”头上：

- `npm run dev` 时，要授权给你运行命令的**终端或编辑器**（Terminal、iTerm、VS Code、Cursor…）。
- 打包后的 Wren.app，授权给 **Wren**。

Wren 的设置页里能看到两个权限的状态，并有“去设置”按钮。授权后需要**完全退出再重开**（开发模式下是重开终端里的 `npm run dev`）。

## 其他命令

```bash
npm run typecheck   # TypeScript 类型检查
npm test            # 单元测试（vitest）
npm run build       # 构建到 out/
```

## 架构

```
src/
  main/                      Electron 主进程
    index.ts                 窗口、HUD、IPC、权限
    store.ts                 设置和对话（userData 下的 JSON；Key 加密）
    agent/
      runner.ts              Agent 循环：调模型 → 按顺序执行工具 → 回填结果，直到模型结束
      systemPrompt.ts
      models.ts              哪些 Claude 模型支持 computer toolset / fallbacks / adaptive thinking；哪些 DeepSeek 模型能看图
      providers/
        anthropic.ts         流式调用、history 原样回放（thinking 块保持有效）、toolset_name 处理
        openai.ts            OpenAI 兼容接口（DeepSeek 也走这里）；工具结果里的图片放在紧随的一条 user 消息里；
                             可选回传 reasoning_content、对纯文字模型去掉图片
    browser/
      controller.ts          侧栏 webview 的所有操作
      pageScripts.ts         注入页面的脚本：可访问性快照、ref、元素选取器
    computer/
      driver.ts              17 个 computer 动作 → macctl 命令
      screen.ts              screencapture 截屏、缩放、放大
      geometry.ts            截图像素 ↔ 屏幕坐标（Retina、视觉 token 上限）
      session.ts             一次“控制电脑”的会话：确认弹窗、HUD、停止快捷键、检测你动鼠标
      runtime.ts             把以上组合起来给 runner 用
      macHelper.ts           和 macctl 的 JSON-lines 通信
      axFormat.ts            Accessibility 树 → 给模型看的文本
    tools/                   browser_* / mac_* / ask_user_confirmation 工具定义（zod 校验输入）
  preload/                   contextBridge，暴露 window.wren
  renderer/                  React 界面（对话列表、聊天、输入框、浏览器侧栏、设置、HUD）
native/macctl/main.swift     Swift 助手：CGEvent 鼠标键盘、AXUIElement 树和动作、权限
test/                        单元测试 + Electron 浏览器冒烟测试
```

几个设计选择：

- **结构优先，截图兜底**。网页用 DOM 可访问性快照 + ref，原生应用用 Accessibility 树 + ref；只有结构拿不到时才看截图点坐标。比纯视觉更准、更省 token。
- **附件 = 结构化信息**。“选取元素”把元素序列化成文本（加一张小图），模型拿到的 ref 还能直接用来操作那个元素。
- **工具都走 zod 校验**。流式工具参数（`eager_input_streaming`）可能被截断，执行前一律校验，不合法就回一个错误结果让模型重发。
- **computer 动作按批次执行**：同一轮里一个动作失败，后面的动作不执行并说明原因。
- **History 只追加不修改**，Claude 的回复原样回放，满足 thinking 块的校验。

## 选型：为什么从零写

先看了 GitHub 上相近的开源项目：

| 项目 | 许可证 | 技术栈 | 侧栏浏览器 | 电脑控制 | 结论 |
|---|---|---|---|---|---|
| CherryHQ/cherry-studio | AGPL-3.0 | Electron + TS | 无 | 无 | 体量很大，AGPL 会传染 |
| chatboxai/chatbox | GPL-3.0 | Electron + TS | 无 | 无 | GPL，改造量大 |
| bytedance/UI-TARS-desktop | Apache-2.0 | Electron + TS | 有（远程浏览器） | 有（纯视觉） | 已归档，不再维护 |
| Renset/macai | Apache-2.0 | SwiftUI | 无 | 无 | 只是聊天客户端 |
| trycua/cua | MIT | Rust / Python | 无 | 沙箱虚拟机 | 是基础设施，不是桌面应用 |
| vercel-labs/agent-desktop | Apache-2.0 | Rust | 无 | 有（CLI） | 可作为以后替换的驱动 |
| ghostwright/ghost-os | MIT | Swift | 无 | 有（Accessibility） | 思路接近 macctl，最近不活跃 |

没有一个同时满足“右侧浏览器 + 元素选取 + 电脑控制 + 许可证宽松 + 在维护”，而 GPL/AGPL 项目二次开发会让整个应用跟着开源。Electron 的 `<webview>` 能完整控制 DOM（执行脚本、截图、可信输入事件），正好做元素选取，所以从零写，技术栈用 React + TypeScript。

## 已知限制（MVP）

- 电脑控制只看主显示器。
- 浏览器侧栏只有一个标签页。
- HUD 用了 `setContentProtection` 并在截图时隐藏；新版 macOS 上前者对 `screencapture` 是否生效不确定，后者保证截图里没有它。
- Anthropic 有官方 `browser_toolset_20260801`，以后可以替换现在的自定义浏览器工具。
- 没有做对话内搜索、导出、多窗口。
