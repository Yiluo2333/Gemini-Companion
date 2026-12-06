# Gemini Companion

基于 **Tauri v2 + React + TypeScript + Rust** 开发的超轻量 Windows 桌面悬浮助手，通过后台持久化 WebView2 桥接 **Gemini 网页登录态**（免 API Key），支持即截即标即问、真实历史对话同步、**Google Notebook 内连续对话**及 LaTeX 数学公式无损渲染。

## 核心特性

- **纯四角星无底色悬浮图标**：高纯度矢量抠图（零白底圆盘、零边缘阴影方框），靠左右屏幕边缘通过静止窗口内 GPU CSS 半隐藏收纳（鼠标移至屏幕最边缘零抖动滑出），生成时自带旋转动效。
- **小巧紧凑两行展开栏（ResizeObserver 实时定高防裁切）**：
  - **第 1 行（对话框）**：紧凑输入框、多张截图缩略图、剪贴板新图一键附带、`Ctrl+V` 粘贴。
  - **第 2 行（工具栏）**：`截图`、**新版分层模型与 Thinking level 选择器**（精准提取 `Auto`、`4 Hydrogen`、`4 Neon`、`4 Carbon` 及 `Low / Medium / High` 思考深度）、`新对话`、`历史对话 & Notebook 面板`、`钉住常驻`、`设置`。
- **真实历史对话 & Notebook 对话**：
  - 直接同步账号在网页端的近期历史对话以及 **Google Notebook / Gems** 列表；
  - 点击任意历史会话或 Notebook 即可载入完整上下文，并在悬浮窗内直接向该 Notebook 发送问题继续对话。
- **仿微信 / Snipaste 冻结框选标注**：支持矩形框、箭头、画笔、文字批注、像素级马赛克、`Ctrl+Z` 撤销，支持「`✓ 带入输入框`」与「`⚡ 一键直发`」。

## 默认全局快捷键（设置内可改）

| 快捷键 | 功能说明 |
| :--- | :--- |
| `Alt + Space` | 随时唤起 / 折叠悬浮窗 |
| `Alt + S` | 任意界面直接框选屏幕并批注提问 |
| `Alt + Q` | 屏幕划词直达输入框 |
| `Esc` | 取消截图或收起回四角星（未钉住时） |

## 运行与编译

双击直接运行：
```text
src-tauri/target/release/gemini-companion.exe
```
