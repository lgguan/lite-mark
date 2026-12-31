---
title: LiteMark User Guide & Feature Overview
author: LiteMark Contributors
version: 1.5.1
---

[中文文档](README.md) | **English**

# LiteMark — Lightweight Native Windows Markdown Editor

**LiteMark** is a fast, lightweight native Markdown editor, previewer, and offline exporter for Windows 10/11, built with **Rust (Tauri 2) + CodeMirror 6 + Edge WebView2**. Instant startup, low memory footprint, zero database, zero cloud dependency.

## 1. Key Features

- **Four Seamless Views**: Defaults to **WYSIWYG (Live Preview)**, with instant switching between Split View, Source Editor, Preview Only, and **Side-by-Side Line Diff** (`Ctrl+\`, Myers diff supporting 5,000+ line documents).
- **Smooth Writing & Editing**:
  - **Heading & Code Block Folding**: Hover just left of any heading in WYSIWYG to click `▾`/`▸`, or use gutter folding & `Ctrl+Shift+[` / `]` in Source/Split modes.
  - **In-Place Visual Table Editor**: Edit cells directly in WYSIWYG with a floating toolbar for adding/deleting rows & columns, sorting, per-column/cell alignment, rich-text copy, and Markdown source toggle.
  - **Format Document & Section Reorder**: `Alt+Shift+F` formats tables, renumbers ordered lists, and normalizes spacing (skipping Frontmatter and fenced code blocks). Move sections up/down with `Alt+Shift+↑/↓` or **drag-and-drop in the Outline panel**, with a **sticky heading breadcrumb** bar at the top.
  - **Typora + Sublime Micro-Interactions**: Smart Paste URL wraps selected text into `[text](URL)`; optional **Typewriter Mode** (`Ctrl+Alt+T`); Sublime-style multi-cursor (`Ctrl+D`), move line (`Alt+↑/↓`), duplicate line (`Ctrl+Shift+D`), and automatic ordered-list renumbering on Enter.
  - **Local Templates & Quick Image Resize**: Create notes from local `templates/*.md` (supporting `{{date}}` / `{{time}}` / `{{title}}`); right-click images to resize (`25% / 50% / 75% / 100%`), reveal in Explorer, or safely move to Recycle Bin.
- **File-Native Workspace & Bidirectional Links**:
  - Real-time watched Workspace sidebar with filter, create/rename/recycle-bin delete, and folder drag-and-drop. Renaming a `.md` file scans and offers to update all `[[Wiki]]` and relative Markdown links across the workspace.
  - Supports relative `.md`, `file:///`, and **`[[Wiki]]` links** (`[[` autocomplete & create-on-click), **`Alt+←/→` & mouse side-button navigation history**, collapsible **Backlinks**, and workspace **`#tag` index**.
  - Cross-file **Workspace Search & Replace** preserving original file encodings (UTF-8 / UTF-8-BOM / GBK) and line endings (CRLF / LF) via atomic writes.
- **Themes & Desktop Polish**: 6 light/dark theme pairs (GitHub, Sepia, Solarized, Nord, Dracula, Forest), live-reloading **`custom.css`**, 3 content widths (`740px` / `920px` / `100%`), **pinned tabs**, `F11` Focus Mode, optional Auto-Save & Save All, `Ctrl+=/-/0` & `Ctrl+Wheel` zoom, detailed word-count popover, Read-Only lock, and manual/optional update check.
- **Smart Paste & 100% Offline Export**: Automatic clipboard HTML-to-GFM conversion (`Ctrl+Shift+V` for plain text), screenshot paste to local relative assets folder, unused-image cleanup; offline export to **Portable Markdown**, **Single-File Interactive HTML**, **Vector PDF**, and **High-DPI Long PNG**.

## 2. Installation & CLI (`lm`)

- **Scoop (Recommended)**:
  ```powershell
  scoop bucket add litemark https://github.com/lgguan/lite-mark
  scoop install litemark
  ```
  Automatically configures the `lm` CLI shim, Start Menu shortcut, and persistent `data/` folder. To optionally register HKCU `.md` file associations & Explorer context menus, run the command printed in Scoop `notes` (`reg import "<scoop-dir>\install-context.reg"`).
- **NSIS Installer**: Run `LiteMark_1.5.1_x64-setup.exe` from [GitHub Releases](https://github.com/lgguan/lite-mark/releases) to install to `%LOCALAPPDATA%\LiteMark` with `lm` CLI and Explorer integration.
- **Portable ZIP**: Extract `LiteMark_1.5.1_x64-portable.zip` and run `litemark.exe` directly (`portable.marker` keeps all drafts and state inside `.\data\`).
- **Developer Script**: `.\scripts\install-user.ps1 -CloseRunning` (per-user, no admin required).

Common CLI usage (non-blocking single-instance forwarding):

- `lm .` — Open current directory as workspace
- `lm README.md` — Open in a new tab of the existing window
- `lm notes.md:42` — Open file and jump to line 42
- `lm --diff a.md b.md` — Open side-by-side line diff
- `lm -p plan.md` — Open in Preview Only mode
- `Get-Content README.md | lm -` — Pipe Markdown from stdin
- `lm -n` — Open a new blank tab

## 3. Default Keyboard Shortcuts

| Action | Default Shortcut | Notes |
| :--- | :---: | :--- |
| New / Open / Save / Save All / Close | `Ctrl+N` / `O` / `S` / `Ctrl+Alt+S` / `W` | Double-click tab bar to create, middle-click to close |
| Reopen Closed Tab | `Ctrl+Shift+T` | Restores closed tabs in order |
| Quick Open / Command Palette | `Ctrl+P` / `Ctrl+Shift+P` | Tabs, workspace files, recent files & all commands |
| Find / Replace in Document | `Ctrl+F` / `Ctrl+H` | Sublime-style bottom bar with regex, whole word, in-selection |
| Workspace Search & Replace | `Ctrl+Shift+F` | Cross-file search & encoding-preserving batch replace |
| Go to Line | `Ctrl+G` | Also clickable from status bar Ln/Col |
| Navigate Back / Forward | `Alt+←` / `Alt+→` | Also bound to mouse side buttons |
| Workspace / Outline / Diff / Focus | `Ctrl+Shift+B` / `O` / `Ctrl+\` / `F11` | `Esc` exits Focus Mode & lightbox |
| Zoom In / Out / Reset / Read-Only | `Ctrl+=` / `-` / `0` / `Ctrl+Alt+R` | Also `Ctrl+Wheel` zoom & `Ctrl+Middle-Click` reset |
| Format Document / Move Section | `Alt+Shift+F` / `Alt+Shift+↑/↓` | Formats tables/lists; moves entire heading sections |
| Multi-Cursor / Move / Duplicate Line | `Ctrl+D` / `Alt+↑/↓` / `Ctrl+Shift+D` | Sublime-style line editing & Smart Paste URL |
| Typewriter Mode | `Ctrl+Alt+T` | Keeps active line vertically centered |
| Fold / Unfold Section | `Ctrl+Shift+[` / `Ctrl+Shift+]` | Or hover-click `▾`/`▸` beside headings in WYSIWYG |
| Plain Text Paste | `Ctrl+Shift+V` | Bypasses HTML-to-Markdown conversion |
| Bold / Italic / Highlight / Strike / Code | `Ctrl+B` / `I` / `Ctrl+Shift+H` / `Alt+Shift+S` / `Ctrl+E` | Toggle inline formatting on selection |

## 4. Build from Source

Prerequisites: Windows 10/11, Node.js 20+, Rust (stable MSVC toolchain), and Microsoft Edge WebView2 Runtime.

```powershell
npm ci
npm run test
cargo test --manifest-path src-tauri/Cargo.toml
.\scripts\build-release.ps1
```

## License

MIT
