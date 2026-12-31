---
title: LiteMark 功能指南与语法测试
author: LiteMark Contributors
version: 1.5.1
---

**中文文档** | [English](README_en.md)

# LiteMark — 轻量级 Windows Markdown 编辑器

**LiteMark** 是一款面向 Windows 10/11 的原生轻量 Markdown 编辑器、预览器与离线导出工具，基于 Rust（Tauri 2）+ CodeMirror 6 + 系统原生 Edge WebView2 构建，秒开低占用、零云端依赖。

## 1. 核心特性

- **四视图无缝切换**：默认 **所见即所得（WYSIWYG）**，随时切换左右分栏、纯编辑、纯预览与 **双文件行级 Diff 对比**（`Ctrl+\`，Myers 算法支持 5,000+ 行长文档）。
- **顺手写作与高效编辑**：
  - **标题与代码块折叠**：WYSIWYG 模式下悬停标题文字紧左侧即可点击 `▾`/`▸` 折叠章节，源码/分屏支持侧边槽折叠与 `Ctrl+Shift+[` / `]`、全部折叠/展开。
  - **原地可视化表格编辑**：WYSIWYG 下支持格内编辑、悬浮工具栏增删行列、列排序、列/行/单元格独立对齐、一键复制富文本与 Markdown 源码切换。
  - **一键整理与章节重排**：`Alt+Shift+F` 一键整理当前文档（自动对齐表格、重编有序列表序号、规范标题空格与空行，跳过 Frontmatter 与代码块）；`Alt+Shift+↑/↓` 快捷键或 **右侧大纲拖拽** 整体重排章节；顶部提供 **章节面包屑** 一键跳回父标题。
  - **Typora + Sublime 级微交互**：选中文字粘贴 URL 自动生成 `[文字](URL)`；可选 **打字机居中模式**（当前行保持垂直居中）；支持 `Ctrl+D` 多光标、`Alt+↑/↓` 移动行、`Ctrl+Shift+D` 复制行与有序列表回车自动顺延编号。
  - **本地模板 & 图片快捷缩放**：右键 `+` 新建按钮或命令面板从 `templates/*.md` 新建文档（支持 `{{date}}` / `{{time}}` / `{{title}}` 变量）；WYSIWYG 与预览区右键图片可一键切换 `25% / 50% / 75% / 100%` 缩放比例、定位文件或安全移入回收站。
- **轻量工作区与双向链接（零配置纯文件）**：
  - 左侧工作区目录树支持实时监听、过滤、新建/重命名/回收站删除与文件夹拖拽打开；重命名 `.md` 时自动扫描并提示同步更新所有 `[[Wiki]]` 与相对路径引用。
  - 支持相对路径 `.md`、`file:///` 与 **`[[Wiki]]` 双向链接**（输入 `[[` 自动补全、缺失笔记确认创建）、**`Alt+←/→` 与鼠标侧键跳转历史**、以及右侧大纲底部折叠 **反向链接（Backlinks）** 与 **工作区 `#标签` 聚合索引**。
  - 顶部搜索面板集成 **跨文件全文检索与原编码批量替换**（保护已打开标签页撤销栈，未打开文件保留 UTF-8 / UTF-8-BOM / GBK 与 CRLF / LF 原子写盘）。
- **多套双模阅读主题 & 顺手桌面交互**：内置 6 套浅/深双模配色方案（GitHub、暖纸护眼 Sepia、Solarized、Nord、Dracula、Forest）、**自定义样式 `custom.css`**（保存即热重载并自动注入导出）、3 档正文版心宽度（`740px` / `920px` / `100%`）、**固定标签页（Pin）**、`F11` 专注写作、可选自动保存与全部保存、`Ctrl+=/-/0` 与 `Ctrl+滚轮` 实时字号缩放、状态栏详细字数统计弹窗、只读锁定模式、手动/可选启动更新检查，以及原生编辑器与预览区右键菜单。
- **富文本智能粘贴与离线导出**：剪贴板 HTML 自动转 GFM Markdown（`Ctrl+Shift+V` 纯文本粘贴）、截图粘贴自动保存至相对资源目录、未引用图片一键移入回收站；离线导出 **单文件便携 Markdown**、**带互动目录单文件 HTML**、**矢量 PDF（支持纸张/方向/边距/页眉页脚与导出后自动打开）** 与 **高清长图 PNG**。

## 2. 安装方式与命令行 (`lm`)

- **Scoop 安装（推荐，支持一键升级）**：
  ```powershell
  scoop bucket add litemark https://github.com/lgguan/lite-mark
  scoop install litemark
  ```
  自动配置 `lm` 命令行与开始菜单快捷方式，并持久化 `data/` 目录（升级不丢草稿、模板与自定义样式）。如需注册 `.md` 关联与右键菜单，可按安装提示运行 `reg import "<安装目录>\install-context.reg"`。
- **NSIS 安装包**：运行 `LiteMark_1.5.1_x64-setup.exe`，自动安装至 `%LOCALAPPDATA%\LiteMark` 并配置 `lm` 命令行。
- **脚本安装（开发者）**：`.\scripts\install-user.ps1 -CloseRunning`（单用户免管理员，注册 `.md` 右键菜单与默认关联）。
- **免安装便携包**：解压 `LiteMark_1.5.1_x64-portable.zip` 即可直接运行（检测到同目录 `portable.marker` 自动将草稿与状态保存在本地 `data/` 目录）。
- **一键发布打包**：`.\scripts\build-release.ps1`（自动跑全量测试并同时产出 NSIS 安装包与 Portable ZIP）。

常用命令行用法（非阻塞转发至已有实例）：

- `lm .`：打开当前目录为工作区
- `lm README.md`：在已有窗口新标签页打开（文件不存在时创建缓冲区）
- `lm notes.md:42`：打开文件并直接跳转第 42 行
- `lm --diff a.md b.md`：以双文件行级对比模式并排打开
- `lm -p plan.md`：以纯预览模式打开
- `Get-Content README.md | lm -`：从标准输入管道读取 Markdown 内容打开
- `lm -n`：新建空白标签页

## 3. 常用快捷键

| 功能 | 默认快捷键 | 说明 |
| :--- | :---: | :--- |
| 新建 / 打开 / 保存 / 全部保存 / 关闭 | `Ctrl+N` / `O` / `S` / `Ctrl+Alt+S` / `W` | 支持双击标签栏空白处新建、中键关闭与可选自动保存 |
| 恢复关闭的标签页 | `Ctrl+Shift+T` | 支持按历史逐个恢复 |
| 快速打开文件 / 命令面板 | `Ctrl+P` / `Ctrl+Shift+P` | 覆盖标签、工作区、最近文件与全部命令 |
| 文档内查找 / 替换 | `Ctrl+F` / `Ctrl+H` | Sublime 风格底部面板，支持正则、整词、选区内查找与保留大小写 |
| 工作区全文查找与替换 | `Ctrl+Shift+F` | 内置替换栏与大小写切换 `Aa` |
| 跳转指定行 | `Ctrl+G` | 点击状态栏「行/列」也可唤起 |
| 跳转后退 / 前进 | `Alt+←` / `Alt+→` | 同时支持鼠标前进/后退侧键 |
| 工作区 / 章节大纲 / 双栏对比 / 专注 | `Ctrl+Shift+B` / `O` / `Ctrl+\` / `F11` | `Esc` 退出专注模式与灯箱 |
| 字体缩放 / 重置 / 只读锁定 | `Ctrl+=` / `-` / `0` / `Ctrl+Alt+R` | 同时支持 `Ctrl+滚轮` 缩放、`Ctrl+中键` 或点击字号气泡复位 |
| 一键整理文档 / 章节上下移动 | `Alt+Shift+F` / `Alt+Shift+↑/↓` | 自动对齐表格与列表编号并清理空行；同级章节整体交换顺序 |
| 多光标 / 移动行 / 复制行 | `Ctrl+D` / `Alt+↑/↓` / `Ctrl+Shift+D` | Sublime 风格多光标与行编辑；选中文字粘贴 URL 自动成链 |
| 打字机居中模式 | `Ctrl+Alt+T` | 编辑时当前行保持视口垂直居中（可在设置中自定义） |
| 折叠 / 展开标题与代码块 | `Ctrl+Shift+[` / `Ctrl+Shift+]` | WYSIWYG 模式下悬停标题左侧直接点击 `▾`/`▸` |
| 纯文本粘贴 | `Ctrl+Shift+V` | 跳过 HTML 转 Markdown 逻辑 |
| 加粗 / 斜体 / 高亮 / 删除线 / 代码 | `Ctrl+B` / `I` / `Ctrl+Shift+H` / `Alt+Shift+S` / `Ctrl+E` | 支持选中成对包裹与二次取消 |

## 4. 扩展 Markdown 语法演示

### GitHub Alerts 提示块

> [!NOTE]
> 提示块与 GitHub 仓库页面配色及图标保持一致。

> [!TIP]
> 在 WYSIWYG 模式下输入行首 `/` 可快速插入标题、表格、公式与 Mermaid；行内输入 `[[` 可触发笔记补全。

> [!WARNING]
> 导出为 **单文件 HTML**、**便携 Markdown**、**矢量 PDF** 与 **长图 PNG** 时均支持 100% 离线渲染。

### 任务列表、高亮、上下标与脚注

- [x] 多标签页与 Hot Exit 自动草稿恢复
- [x] ==重要高亮==、H~2~O 下标、x^2^ 上标与 `:rocket:` :rocket: 表情实时渲染
- [ ] 点击复选框可直接回写 Markdown 源码[^1]

[^1]: 这是脚注示例，支持点击跳转与返回。

### 数学公式 (LaTeX / KaTeX)

行内公式：质能方程 $E = mc^2$，欧拉恒等式 $e^{i\pi} + 1 = 0$。

$$
\int_{-\infty}^{\infty} e^{-x^2} dx = \sqrt{\pi}
$$

### Mermaid 图表（支持灯箱放大与 SVG / PNG 下载）

```mermaid
flowchart LR
    A[Markdown 源码] --> B[CodeMirror 6 WYSIWYG]
    B --> C[双向链接 & 反向链接]
    C --> D{离线导出}
    D --> E[便携 Markdown / HTML]
    D --> F[矢量 PDF / 长图 PNG]
```
