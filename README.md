# Gemini Companion

基于 **Tauri v2 + React 18 + TypeScript + Rust** 构建的超轻量 Windows 桌面悬浮 AI 助手。通过后台持久化 **WebView2** 直接桥接 **Google Gemini 网页端登录态**（**无需申请或配置 API Key**），支持屏幕划词快捷胶囊、冻结框选截图批注与桌面贴图、本地 OCR 识别、多模态附件直传、模型与思考深度实时切换，以及网页端历史对话 / Google Notebook / Gems 双向同步。

---

## 下载与安装（推荐 · 免编译直接运行）

无需配置本地编译环境，可直接前往 **[GitHub Releases 最新版本页面](https://github.com/Yiluo2333/Gemini-Companion/releases/latest)** 下载已编译好的 Windows (x64) 安装包或单文件便携版：

| 安装包类型 | 文件名与直链下载 | 体积 | 适用场景说明 |
| :--- | :--- | :--- | :--- |
| **NSIS 安装包（推荐）** | [**`Gemini_Companion_0.2.1_x64-setup.exe`**](https://github.com/Yiluo2333/Gemini-Companion/releases/download/v0.2.1/Gemini_Companion_0.2.1_x64-setup.exe) | ~2.89 MB | 标准桌面安装向导，支持自定义安装路径、自动创建桌面与开始菜单快捷方式及一键卸载 |
| **MSI 安装包** | [**`Gemini_Companion_0.2.1_x64_en-US.msi`**](https://github.com/Yiluo2333/Gemini-Companion/releases/download/v0.2.1/Gemini_Companion_0.2.1_x64_en-US.msi) | ~4.03 MB | Windows Installer 标准安装包，适合系统级部署与软件管理 |
| **单文件便携版** | [**`gemini-companion.exe`**](https://github.com/Yiluo2333/Gemini-Companion/releases/download/v0.2.1/gemini-companion.exe) | ~7.94 MB | 免安装绿色单文件可执行程序，放入任意目录双击即可直接启动（需系统内置 WebView2 Runtime，Windows 11 默认自带） |

### v0.2.1 更新亮点

- **Angular 内存组件零点击模型直调引擎**：模型探测、模型切换与思考档位（Thinking Level）切换全面升级为直接读写 Gemini 网页端 `<bard-mode-switcher>` 组件 Signal 与 `bardModeService` 内存状态，全程零菜单点击、零弹层闪烁，彻底避开连续点击触发元素周期表彩蛋，同时兼容新版 `<gem-popover>` 兜底结构。
- **完整模型名纯净展示**：加宽后的底部工具栏与快捷菜单直接显示完整模型名称（如 `Auto`、`4 Hydrogen`、`4 Neon`、`4 Carbon`），去除缩写与冗余描述副标题。
- **按需路由分包与 LTO 体积瘦身**：四大窗口与功能抽屉全面切换 `React.lazy` 按需分包，剔除冗余旧版字体（仅保留 `.woff2`），并开启 Rust `lto = true` + `strip = true` 编译优化，大幅缩减安装包体积与轻量浮窗冷启动内存占用。
- **异构多屏与高分屏（Mixed-DPI）精准校准**：增强跨显示器不同缩放比例下的 `WM_DPICHANGED` 二次窗口尺寸校准、多屏副任务栏识别、截图马赛克高分屏自适应，以及桌面贴图（Pin）物理坐标原位钉住与无损 HUD 交互。
- **长推理 / Canvas / Deep Research 完整流式同步**：支持从 Monaco / CodeMirror 6 实例直接提取非虚拟化完整 Canvas 文档，增强 Deep Research、长思考（Thinking）与图片生成的流式保活，新增跨页导航状态暂存恢复与多 Google 账号 `/u/N/` 路由兼容。
- **设置内一键检查更新与 GitHub Actions 自动构建**：设置面板新增版本检测与一键下载入口，仓库接入 GitHub Actions 持续集成（`ci.yml`）与 Tag 自动打包发布（`release.yml`）流水线。

### 首次启动与账号登录说明

1. 启动 **Gemini Companion** 后，屏幕边缘会出现四角星悬浮图标，任务栏右下角同时常驻系统托盘图标。
2. **首次登录 Google 账号**：右键点击系统托盘图标选择「**打开网页会话窗**」（或展开悬浮面板进入「**设置**」-> 点击「**打开网页会话窗**」），在弹出的内置窗口中完成一次 Google 账号登录即可。
3. **登录态持久化与网络复用**：登录成功后可关闭该网页会话窗，会话 Cookie 与本地配置会自动持久化保存在 `%LOCALAPPDATA%\com.gemini.companion.desktop` 目录下，后续启动无需重复登录；内置 WebView2 自动复用系统代理与 TUN 模式网络环境。

---

## 核心特性

- **丝滑桌面悬浮交互与高分屏自适应**
  - 纯净矢量四角星悬浮球，支持靠屏幕左右边缘自动半隐藏收纳（鼠标移近零抖动滑出），贴右边缘展开时保持向左 1:1 Logo 中心精准对齐。
  - 支持自由拖拽定位、面板边缘拖拽无级缩放、宽屏阅读模式切换，以及多显示器不同缩放比例下的高分屏 DPI 自适应。
- **屏幕划词快捷动作胶囊**
  - 采用 **Windows UI Automation 零剪贴板优先取词** + **多格式剪贴板无损快照恢复回退** 双引擎，不污染用户剪贴板历史。
  - 鼠标划选文本后在光标旁弹出无焦点轻量胶囊（不抢占原窗口输入焦点），支持一键**翻译 / 解释 / 润色 / 总结 / 追问 / 复制**，点击外部区域或按 `Esc` 自动收起。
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
- **NSIS 安装包**：`src-tauri/target/release/bundle/nsis/Gemini Companion_0.2.0_x64-setup.exe`
- **MSI 安装包**：`src-tauri/target/release/bundle/msi/Gemini Companion_0.2.0_x64_en-US.msi`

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
│   ├── utils/                          # IndexedDB 会话存储、窗口拖拽、导出与模型名称格式化工具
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
