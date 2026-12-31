# Changelog

All notable changes to **LiteMark** are documented in this file.

## [1.0.0] - 2026-12-31

First stable Windows release of **LiteMark** (Tauri 2 + Rust + CodeMirror 6 + Edge WebView2).

### Highlights
- **Editing & Views**: WYSIWYG default mode, side-by-side Split, pure Editor, pure Preview, and dual-file line-level Diff Compare (`Ctrl+\`); in-place visual table editing with floating toolbar (row/column CRUD, sort, per-cell alignment, copy rich text).
- **Sublime-Style Find & Replace**: Bottom search/replace panel (`Ctrl+F` / `Ctrl+H`) with regex capture groups, whole word, case sensitivity, wrap-around, in-selection scope, and preserve-case replacement.
- **Workspace & Bidirectional Notes**: Live-watched workspace tree, `[[Wiki]]` link autocomplete and navigation, collapsible Backlinks panel, `Alt+←/→` & mouse side-button navigation history, and workspace-wide search & encoding-preserving batch replace (`Ctrl+Shift+F`).
- **Reading & Desktop Polish**: 6 dual-mode color schemes (GitHub, Sepia, Solarized, Nord, Dracula, Forest), 3 document widths (`740px` / `920px` / `100%`), `F11` Focus Mode, optional Auto-Save & Save All, `Ctrl+Wheel` zoom with mouse-only reset, read-only lock, native context menus, and Hot Exit draft recovery.
- **Offline Exports**: Portable single-file / folder Markdown, standalone HTML with collapsible TOC & theme switcher, native vector PDF (with optional open-after-export), HiDPI long PNG, and Mermaid lightbox zoom with native **SVG / PNG** export.
- **Windows Packaging & CLI**: Non-blocking `lm` CLI with `:line`, `--diff`, `-p`, `-n`, and stdin pipe (`lm -`); unified per-user NSIS installer (`LiteMark_1.0.0_x64-setup.exe`), developer install script (`scripts/install-user.ps1`), and zero-install Portable ZIP (`LiteMark_1.0.0_x64-portable.zip`).
