# Gemini Companion

基于 **Tauri v2 + React 18 + TypeScript + Rust** 构建的超轻量 Windows 桌面悬浮 AI 助手。通过后台持久化 **WebView2** 直接桥接 **Google Gemini 网页端登录态**（**无需申请或配置 API Key**），支持语境感知划词胶囊、6 种风格原位润色替换、跨窗口灵感暂存篮、冻结框选截图批注与桌面贴图、本地 OCR 识别、多模态附件直传、模型与思考深度实时切换，以及临时无痕对话 / 历史会话 / Google Notebook / Gems 双向同步。

> **⚠️ 使用前必读（非官方工具与风险提示）**  
> 本项目为个人开源桌面辅助工具，与 Google 官方无任何隶属或授权关系。程序基于本机真实 WebView2 浏览器加载官方网页（**零反代、零中转服务器、零凭据上传、零网络报文篡改**），但通过前端注入脚本辅助操作网页仍属于非官方自动化交互范畴，可能存在风控验证码拦截、高频受限或随网页改版暂时失效等风险。**仅供个人学习研究与日常效率辅助，下载使用前请务必阅读文末 [使用须知、潜在风险与免责声明](#️-使用须知潜在风险与免责声明)。**

---

## 下载与安装（推荐 · 免编译直接运行）

无需配置本地编译环境，可直接前往 **[GitHub Releases 最新版本页面](https://github.com/Yiluo2333/Gemini-Companion/releases/latest)** 下载已编译好的 Windows (x64) 安装包或单文件便携版：

| 安装包类型 | 文件名与直链下载 | 体积 | 适用场景说明 |
| :--- | :--- | :--- | :--- |
| **NSIS 安装包（推荐）** | [**`Gemini_Companion_0.3.0_x64-setup.exe`**](https://github.com/Yiluo2333/Gemini-Companion/releases/download/v0.3.0/Gemini_Companion_0.3.0_x64-setup.exe) | ~3.0 MB | 标准桌面安装向导，支持自定义安装路径、自动创建桌面与开始菜单快捷方式及一键卸载 |
| **MSI 安装包** | [**`Gemini_Companion_0.3.0_x64_en-US.msi`**](https://github.com/Yiluo2333/Gemini-Companion/releases/download/v0.3.0/Gemini_Companion_0.3.0_x64_en-US.msi) | ~4.1 MB | Windows Installer 标准安装包，适合系统级部署与软件管理 |
| **单文件便携版** | [**`gemini-companion.exe`**](https://github.com/Yiluo2333/Gemini-Companion/releases/download/v0.3.0/gemini-companion.exe) | ~8.0 MB | 免安装绿色单文件可执行程序，放入任意目录双击即可直接启动（需系统内置 WebView2 Runtime，Windows 11 默认自带） |

### v0.3.0 更新亮点

- **语境感知智能划词（Context-Aware Selection）**：通过克隆 `IUIAutomationTextRange` 在后台静默提取选中词前后 `±220` 字段落语境（不改变页面视觉高亮、不触碰系统剪贴板），并在非标准控件下自动回退本地光标窄条离线 OCR；即便仅划选孤立短词（如古诗句中的“日照”或专业缩写），也能结合上下文精准释义与翻译。
- **原位润色替换与一键写回原窗口（`⇄ 替换` / `↵ 写回原窗`）**：划词胶囊新增 `⇄ 替换`，对话流气泡新增 `↵ 写回原窗`；支持精确保留段首全角缩进（`　　`）与段末回车换行（融合 UIA 段落端点比对及 `HTML Format` / `RTF` 富文本段落标记识别），彻底杜绝 WPS / Word 等编辑器整段替换时吞并下一段，并在写回后完整还原用户剪贴板且不留 `Win+V` 历史记录。
- **6 种可选润色与替换风格**：划词胶囊（点击直接执行默认流畅风格，鼠标悬停 `✨ 润色 ▾` / `⇄ 替换 ▾` 平滑展开第二行风格栏）与主面板动态意图芯片同步内置 **`✦ 流畅` / `✂️ 精炼` / `🔍 扩写` / `🎓 学术` / `💼 商务` / `💬 自然`** 六档预设风格。
- **跨窗口灵感暂存篮与 `@窗口` 全文引用**：划词胶囊新增 `📥 暂存`，支持跨网页、PDF 与文档连续收集多条带来源标题与上下文的 `#1`、`#2` 片段芯片（折叠态悬浮球实时显示计数角标），主面板新增 `@窗口` 一键抓取当前活动窗口可见文本合并提问。
- **临时无痕对话（Temporary Chat）与后台完成轻气泡**：工具栏与右键菜单新增无痕对话开关，双向联动 Gemini 网页端原生 `isTemporaryChat` 状态；悬浮窗收起期间长推理或 Deep Research 完成后，会在四角星旁浮现 5 秒摘要轻气泡，点击即可直达对话抽屉。

### v0.2.3 更新亮点

- **精准唯一定位 `<bard-mode-switcher>` 原生内存切换**：深度递归扫描 Angular 18+ 嵌套 `LView` 视图树并通过 `togglePopover` 特征唯一锁定真实模式切换组件，兼容灰度账号字段映射，实现 `Auto` / `4 Hydrogen` / `4 Neon` 及 `Low / Medium / High` 思考档位一次即准的毫秒级无感切换。
- **NgRx 内存全量 Notebook 与 Gems 列表同步**：直接从网页端 NgRx `bard-projects` 状态树读取全部 Google Notebook（自动置顶优先并支持 SPA 路由直达），解除右键快捷菜单的列表截断限制。
- **完整模型名纯净展示与底层网页窗常驻修复**：工具栏胶囊与右键菜单直接展示完整模型名称（去除缩写与描述副标题），修复已登录状态下打开底层网页会话窗切换模型时窗口自动收起的问题。
- **按需路由分包、Mixed-DPI 校准与长推理同步**：保留 `React.lazy` 按需分包与 Rust `lto = true` 体积优化、异构多显示器 DPI 物理坐标校准，以及 Canvas / Deep Research / Thinking 完整流式同步。

### 首次启动与账号登录说明

1. 启动 **Gemini Companion** 后，屏幕边缘会出现四角星悬浮图标，任务栏右下角同时常驻系统托盘图标。
2. **首次登录 Google 账号**：右键点击系统托盘图标选择「**打开网页会话窗**」（或展开悬浮面板进入「**设置**」-> 点击「**打开网页会话窗**」），在弹出的内置窗口中完成一次 Google 账号登录即可。
3. **登录态持久化与网络复用**：登录成功后可关闭该网页会话窗，会话 Cookie 与本地配置会自动持久化保存在 `%LOCALAPPDATA%\com.gemini.companion.desktop` 目录下，后续启动无需重复登录；内置 WebView2 自动复用系统代理与 TUN 模式网络环境。

---

## 核心特性

- **丝滑桌面悬浮交互与高分屏自适应**
  - 纯净矢量四角星悬浮球，支持靠屏幕左右边缘自动半隐藏收纳（鼠标移近零抖动滑出），贴右边缘展开时保持向左 1:1 Logo 中心精准对齐。
  - 支持自由拖拽定位、面板边缘拖拽无级缩放、宽屏阅读模式切换，以及多显示器不同缩放比例下的高分屏 DPI 自适应。
- **语境感知划词胶囊、多风格改写与原位替换**
  - 采用 **Windows UI Automation 零剪贴板优先取词（含前后段落语境静默提取）** + **多格式剪贴板无损快照恢复** 双引擎，不污染系统剪贴板与 `Win+V` 历史。
  - 鼠标划选文本后在光标旁弹出无焦点轻量胶囊，支持一键**翻译 / 解释 / 润色 / 原位替换 / 总结 / 暂存 / 追问 / 复制**；悬停 `润色` 或 `替换` 可展开 **流畅、精炼、扩写、学术、商务、自然** 六种风格并保留原文档缩进与段落结构写回原窗口。
- **屏幕冻结框选标注、桌面贴图（Pin）与本地 OCR 识别**
  - 触发截图后即时冻结当前屏幕画面并支持窗口边界智能吸附，内置矩形框、箭头、画笔、文字批注、像素级马赛克与 `Ctrl + Z` 撤销。
  - 支持将选区一键**钉在桌面置顶贴图（Pin）**、调用 Windows 原生引擎执行**本地离线 OCR 文字提取**、复制/保存图片，或直接带入悬浮窗提问。
- **多模态输入与无损 Markdown 渲染**
  - 支持直接拖拽或 `Ctrl + V` 粘贴多张图片、PDF、代码源文件及常见文本文档上传分析，支持 `/触发词` 快捷指令模板。
  - 对话流完整支持 **KaTeX 数学公式**、语法高亮代码块（一键复制）、联网搜索来源角标跳转、**Gemini Canvas 代码/文档面板同步预览**，以及网页原生语音与 Web Speech 双通道朗读。
- **模型与思考深度实时同步**
  - 自动探测并双向同步账号可用的最新模型列表（如 `Auto`、`4 Hydrogen`、`4 Neon`、`4 Carbon` 等）与 `Low / Medium / High` 思考等级（Thinking Level）无缝切换。
  - 基于 Angular 内存组件直调实现零点击极速切换，并在工具栏与菜单中直接纯净展示完整模型名称。
- **网页端历史会话、Google Notebook 与 Gems 角色双向同步**
  - 实时同步账号在 Gemini 网页端的近期历史对话、**Google Notebook** 笔记本及 **Gems** 专属角色列表。
  - 点击任意历史会话、Notebook 或 Gem 即可载入上下文并在桌面悬浮窗内无缝续聊。

---

## 默认快捷键（支持在设置内自定义录制与冲突检测）

全局快捷键可在悬浮面板「**设置**」中随时点击录制修改，并带有实时按键预览与系统热键占用冲突检测：

| 快捷键 | 作用域 | 功能说明 |
| :--- | :--- | :--- |
| `Alt + Space` | 全局（可自定义） | 随时唤起 / 折叠 Gemini Companion 悬浮面板 |
| `Alt + S` | 全局（可自定义） | 冻结当前屏幕进入框选截图、标注、桌面贴图与本地 OCR |
| `Alt + Q` | 全局（可自定义） | 提取当前屏幕选中文本并直接带入悬浮窗引用提问 |
| `Esc` | 截图 / 胶囊 / 面板内 | 取消框选截图、关闭划词胶囊/弹出菜单，或将未钉住的悬浮窗收起回悬浮球 |
| `Alt + 1 ~ 9` | 悬浮面板展开时 | 一键触发当前动态快捷意图芯片或六种润色/替换风格 |
| `Ctrl + N` | 悬浮面板展开时 | 一键开启全新对话（同步重置后台 Gemini 网页会话） |
| `Ctrl + Shift + M` | 悬浮面板展开时 | 一键切换标准紧凑宽度 / 宽屏阅读模式 |

---

## 从源码本地编译构建（完整步骤）

> **说明**：源码仓库的 `.gitignore` 已忽略 `src-tauri/target/` 与 `dist/` 构建产物目录。若仅需日常使用，请直接在上方 [GitHub Releases](https://github.com/Yiluo2333/Gemini-Companion/releases/latest) 下载现成安装包；若需二次开发或自行编译，请按以下完整步骤操作。

### 1. 环境要求

在本地编译前，请确保已安装以下依赖工具链：

- **操作系统**：Windows 10 (1809+) 或 Windows 11 (x64)，并已安装 **Microsoft Edge WebView2 Runtime**（Windows 11 默认内置）
- **Node.js**：`>= 18.0`（推荐最新 LTS 版本，自带 `npm`）
- **Rust 工具链**：通过 `rustup` 安装最新 `stable` 工具链（默认 target 为 `x86_64-pc-windows-msvc`）
- **Visual Studio C++ 生成工具**：安装 **Visual Studio 2022 Build Tools**（或 Visual Studio 2022 Community），在安装器中勾选 **「使用 C++ 的桌面开发」**（Desktop development with C++）以及对应的 **Windows 10/11 SDK**

### 2. 获取源码与安装依赖

```powershell
git clone https://github.com/Yiluo2333/Gemini-Companion.git
cd Gemini-Companion
npm install
```

### 3. 开发调试模式

启动带前端 Vite 热更新（HMR）与 Rust 后端自动增量编译的开发模式：

```powershell
npm run tauri dev
```

如需在提交代码前单独执行前端类型检查与 Rust 编译静态校验：

```powershell
# 前端 TypeScript 类型检查
npx tsc --noEmit

# Rust 后端静态编译检查
cd src-tauri
cargo check
```

### 4. 编译生产 Release 安装包

执行以下命令编译前端生产静态资源并打包经过体积与性能优化的 Windows Release 产物：

```powershell
npm run tauri build
```

编译完成后，会在本地 `src-tauri/target/release/` 目录下生成以下三类产物（该目录已被 `.gitignore` 忽略，执行完构建命令后即在本地生成）：

- **单文件可执行程序**：`src-tauri/target/release/gemini-companion.exe`
- **NSIS 安装包**：`src-tauri/target/release/bundle/nsis/Gemini Companion_0.3.0_x64-setup.exe`
- **MSI 安装包**：`src-tauri/target/release/bundle/msi/Gemini Companion_0.3.0_x64_en-US.msi`

---

## 目录结构说明

```text
Gemini-Companion/
├── .github/workflows/                  # GitHub Actions 持续集成 (ci.yml) 与自动发版 (release.yml)
├── src/                                # React 18 + TypeScript 前端界面源码
│   ├── assets/                         # 四角星无底色图标等静态资源
│   ├── components/
│   │   ├── FloatingStar.tsx            # 桌面悬浮球组件（靠边半隐藏与生成态动效）
│   │   ├── TwoRowBar.tsx               # 紧凑两行输入与工具栏（模型/思考等级/附件/快捷指令）
│   │   ├── ChatDrawer.tsx              # 对话流抽屉（Markdown + KaTeX + 代码高亮 + Canvas + 朗读）
│   │   ├── HistoryDrawer.tsx           # 历史对话、Google Notebook 与 Gems 同步切换抽屉
│   │   ├── SettingsDrawer.tsx          # 设置抽屉（快捷键录制与冲突检测、外观、指令模板、会话管理）
│   │   └── ContextMenu.tsx             # 悬浮球与面板自定义右键菜单
│   ├── store/
│   │   └── useCompanionStore.ts        # Zustand 全局状态管理与本地持久化同步
│   ├── styles/                         # Material You 主题配色、动效与覆盖层样式
│   ├── types/                          # 前后端通信协议与全局状态 TypeScript 类型定义
│   ├── utils/                          # IndexedDB 存储、语境与多风格提示组装 (contextFormatter.ts)、拖拽与导出工具
│   ├── windows/
│   │   ├── CompanionApp.tsx            # 主悬浮窗应用容器与多窗口事件协调
│   │   ├── CaptureApp.tsx              # 屏幕冻结框选截图、标注画布、贴图触发与 OCR 交互窗口
│   │   ├── SelectionPopoverApp.tsx     # 屏幕划词光标旁无焦点快捷动作胶囊窗口
│   │   └── PinImageApp.tsx             # 桌面置顶贴图（Pin）独立窗口
│   └── main.tsx                        # 多窗口路由入口（按窗口 label 按需挂载对应视图）
└── src-tauri/                          # Tauri v2 + Rust 原生后端源码
    ├── src/
    │   ├── main.rs                     # Windows 子系统应用启动入口
    │   ├── lib.rs                      # Tauri 插件注册、系统托盘菜单、全局热键管理与 IPC 命令入口
    │   ├── windows.rs                  # 多窗口生命周期、DPI 物理坐标换算、靠边吸附与划词鼠标钩子
    │   ├── uia.rs                      # Windows UI Automation 零剪贴板优先取词实现
    │   ├── clipboard.rs                # 多格式剪贴板无损快照备份恢复与剪贴板图像读取
    │   ├── capture.rs                  # 多显示器屏幕捕获、窗口矩形枚举与区域裁剪编码
    │   ├── ocr.rs                      # Windows Media OCR 原生离线文字识别封装
    │   └── scripts/
    │       └── gemini_bridge.js        # 注入后台 Gemini WebView2 的 DOM/流式响应/模型/会话桥接脚本
    ├── icons/                          # 应用各尺寸图标资源
    ├── Cargo.toml                      # Rust 依赖配置与 Release 编译优化选项
    └── tauri.conf.json                 # Tauri 窗口标识、构建与打包配置
```

---

## ⚠️ 使用须知、潜在风险与免责声明

在使用本项目前，请您仔细阅读并充分理解以下说明：

1. **非官方独立项目声明**
   - **Gemini Companion** 为个人开发的免费开源桌面效率辅助工具，与 **Google LLC** 及其关联公司不存在任何隶属、合作、赞助、授权或官方背书关系。
   - 文中提及的 `Google`、`Gemini`、`NotebookLM` 等产品名称与相关商标均归 Google LLC 所有。

2. **技术实现边界与本地隐私说明（零反代 / 零中转）**
   - **不涉及反向代理（No Reverse Proxy / No 2API）**：本项目**不会**提取您的 Cookie 或 Session Token 搭建任何本地或远程 API 代理接口，**不会**向任何第三方服务器转发您的对话内容或账号凭据，亦**不会**拦截、伪造或篡改底层 `POST` 网络请求报文与防滥用校验头。
   - **纯本机 WebView2 直连**：程序直接调用系统内置的 Microsoft Edge WebView2 在您本机运行真实的 `https://gemini.google.com/app` 官方网页；登录 Cookie、浏览配置及本地会话缓存仅保存在您电脑本机的 `%LOCALAPPDATA%\com.gemini.companion.desktop` 目录中。

3. **潜在使用风险提示**
   - **平台条款与账号风控风险**：尽管本工具运行于本机真实浏览器环境且不篡改网络协议包，但其核心交互仍依赖向网页端注入前端桥接脚本（`gemini_bridge.js`）来辅助读写页面组件状态。严格对照《Google 服务条款》字面约定，任何非手动直接操作官方界面的脚本辅助行为均处于非官方自动化交互范畴。若平台风控策略收紧，或您在短时间内进行异常高频提问、自动化刷量等操作，您的 Google 账号仍可能面临弹出人机验证、临时速率限制，乃至极端情况下的服务受限风险。建议使用日常人工提问频率，或自备测试账号体验。
   - **网页端前端改版兼容风险**：由于工具直接对接 Gemini 网页版前端框架状态与 DOM 结构，当 Google 官方推送网页改版、混淆类名变更或 A/B 灰度测试时，可能出现模型切换、流式回复解析或列表同步暂时失灵的情况，需等待后续版本适配。
   - **合规与商业场景建议**：本项目**仅限个人学习、技术交流与日常桌面效率辅助**。请勿将本工具用于多人群控、共享账号池、商业售卖、自动化批量抓取等用途；若您的场景涉及商业产品集成、企业生产环境或严格合规审计，请务必使用 Google 官方正式开放的 **[Gemini API](https://ai.google.dev/)**。

4. **免责条款（AS-IS）**
   - 本项目按「**原样（AS IS）**」开源提供，作者不对软件的持续可用性、特定用途适用性或零缺陷作出任何明示或暗示的保证。
   - 下载、编译、安装或运行本软件，即视为您已充分知悉上述工作原理与潜在风险，并同意**自行承担使用本软件可能产生的一切后果**（包括但不限于账号出现验证/限流/状态异常、网页结构变动引发的解析错误或本地记录丢失等），项目作者及贡献者不对由此产生的任何直接、间接或附带损失承担责任。
