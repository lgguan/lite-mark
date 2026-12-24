---
title: LiteMark 功能指南与语法测试
author: LiteMark
version: 0.3.0
---

# LiteMark — 轻量级 Windows Markdown 编辑器

**LiteMark** 是一款面向 Windows 10/11 的轻量级 Markdown 编辑、预览与导出工具（基于 Rust + 系统原生 Edge WebView2）。

## 1. 命令行快速打开 (`lm`)

无需管理员权限，执行一次安装脚本将 `lm.exe` 目录加入当前用户 `PATH`：

```powershell
.\scripts\install-cli.ps1
```

常用命令行用法（与 `subl` 一致，不阻塞终端）：

- `lm README.md`：在已有窗口的新标签页中打开（若文件不存在则直接创建对应路径的缓冲区）
- `lm notes.md:42`：打开文件并直接跳转至第 42 行
- `lm -p plan.md`：直接以 **纯预览模式** 打开（适合 AI Agent 生成计划/报告后展示）
- `lm -n`：新建空白标签页

## 2. 常用快捷键

| 功能 | 快捷键 | 说明 |
| :--- | :---: | :--- |
| 新建标签页 | `Ctrl+N` | 或双击标签栏空白处 |
| 关闭标签页 | `Ctrl+W` | 或鼠标中键点击标签 |
| 恢复关闭的标签页 | `Ctrl+Shift+T` | 支持最近关闭历史恢复 |
| 切换标签页 | `Ctrl+Tab` | 向后/向前切换 |
| 命令面板 | `Ctrl+Shift+P` | 快速搜索全部格式、表格与导出命令 |
| 加粗 / 斜体 | `Ctrl+B` / `Ctrl+I` | 支持选中包裹与二次取消 |
| **高亮** `==text==` | `Ctrl+Shift+H` | ==重要内容高亮显示== |
| ~~删除线~~ `~~text~~` | `Alt+Shift+S` | ~~过时内容标记~~ |
| 行内代码 / 代码块 | `Ctrl+E` / `Ctrl+Shift+C` | 支持多语言高亮与一键复制 |
| 插入链接 / 任务列表 | `Ctrl+K` / `Ctrl+Shift+L` | 预览区复选框支持点击回写源码 |
| 查找与替换 | `Ctrl+F` / `Ctrl+H` | 支持正则与大小写匹配 |

## 3. GitHub Flavored Markdown & 扩展语法

### GitHub Alerts 提示块

> [!NOTE]
> 提示块与 GitHub 仓库页面配色及图标保持一致。

> [!TIP]
> 直接将截图 `Ctrl+V` 粘贴进编辑器，图片会自动保存至 `./assets/` 目录。

> [!WARNING]
> 导出为 **单文件 HTML**、**矢量 PDF** 与 **长图 PNG** 时均支持 100% 离线渲染。

### 任务列表与脚注

- [x] 多标签页与 Hot Exit 自动草稿恢复
- [x] 左右分栏双向同步滚动
- [ ] 点击此复选框可直接修改左侧源码[^1]

[^1]: 这是脚注示例，支持点击跳转与返回。

### 数学公式 (LaTeX / KaTeX)

行内公式：质能方程 $E = mc^2$，欧拉恒等式 $e^{i\pi} + 1 = 0$。

$$
\int_{-\infty}^{\infty} e^{-x^2} dx = \sqrt{\pi}
$$

### Mermaid 图表

```mermaid
flowchart LR
    A[Markdown 源码] --> B[markdown-it AST]
    B --> C[实时预览 & 同步滚动]
    C --> D{导出格式}
    D --> E[单文件 HTML]
    D --> F[矢量 PDF]
    D --> G[长图 PNG]
```
