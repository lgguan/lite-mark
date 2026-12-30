# Changelog

All notable changes to **LiteMark** are documented in this file.

## [1.0.0] - 2026-12-29

### Added
- **6 Curated Light/Dark Color Schemes & Document Width Presets**: GitHub Default, Warm Paper (Sepia), Solarized, Nord, Dracula, and Forest (applied consistently across editor, WYSIWYG, preview, and exported HTML), plus `compact` (740px) / `standard` (920px) / `wide` (100%) reading widths.
- **Navigation History & Backlinks**: Cross-note and heading jump stack (`Alt+Left` / `Alt+Right` and mouse Back/Forward side buttons), plus a collapsible **Backlinks** section at the bottom of the right outline sidebar powered by Rust `find_workspace_backlinks`.
- **Mermaid Diagram Lightbox & Go to Line**: Click Mermaid charts in Preview or use the hover zoom button in WYSIWYG to inspect diagrams with wheel zoom (40%–400%) and one-click `.svg` download; added `Ctrl+G` (and clickable status bar cursor indicator) to jump directly to a line.
- **Desktop UX Polish**: Added opt-in Auto-Save (off by default, 1.5s debounce for disk-backed files) + Save All (`Ctrl+Alt+S`), real-time font zoom (`Ctrl+=`/`-`/`0` & `Ctrl+Wheel`), status-bar selection character/line counts, native Editor/Preview context menus (with inline formatting shortcuts), per-tab Read-Only Lock (`Ctrl+Alt+R`), and Outline heading filter with right-click Markdown anchor link copy.
- **Portable ZIP Release Pipeline & Docs**: Added `scripts/build-release.ps1` producing both NSIS installer and zero-install `LiteMark_1.0.0_x64-portable.zip`; refreshed `README.md` and added `CHANGELOG.md`.

### Changed
- Consolidated printing into **Export Vector PDF** with an optional **Open after export (for preview / print)** checkbox (`tauri-plugin-opener`) to avoid WebView2 printer-driver freezes, and skipped bundling KaTeX fonts when exporting documents without math formulas.

### Refactored
- Extracted `src/ui/noteNavigation.ts` and `src/state/sessionController.ts` from `src/main.ts`, and `src-tauri/src/commands/windows_install.rs` from `src-tauri/src/commands/file_ops.rs`.

## [0.9.0] - 2026-12-29
- Added relative `.md` and `[[Wiki]]` note link resolution, `[[` autocomplete, missing-note creation prompt, and `file:///` link support (including inside WYSIWYG tables).
- Added `requestAnimationFrame`-throttled WYSIWYG scroll-synced TOC outline highlighting.
- Added in-palette Workspace Search & Replace bar (`replace_workspace_text`) preserving open-tab undo stacks and original disk encodings/line endings.

## [0.8.0] - 2026-12-28
- Added smart clipboard HTML-to-Markdown paste and `Ctrl+Shift+V` plain-text paste.
- Added WYSIWYG incremental block caching and viewport-lazy Mermaid rendering (`IntersectionObserver`).
- Modularized `tableWidget.ts`, `workspaceSidebar.ts`, and `compareManager.ts`; added UI contract tests (`uiShell.test.ts`); unified NSIS/script install path (`%LOCALAPPDATA%\LiteMark`) and removed NSIS AV false-positive heuristics.

## [0.7.0] - 2026-12-25
- Added portable single-file Markdown export, CLI stdin pipe (`lm -`), native print, unified 16×16 SVG icons, and WYSIWYG defaults for new configurations.

## [0.6.0] - 2026-12-25
- Added live workspace file watching, drag-and-drop folder opening, line-level diff highlights in Compare mode, and `F11` Focus Mode.

## [0.5.0] - 2026-12-25
- Added workspace/tab context menus, Windows Recycle Bin integration, unused image cleanup, redesigned table floating toolbar, and NSIS running-process handling.

## [0.1.0 - 0.4.0] - 2026-12-24
- Initial Windows Tauri 2 + CodeMirror 6 editor, WYSIWYG live preview, in-place table editing, emoji picker & shortcode rendering, workspace sidebar, Quick Open, workspace search, rich-text copy, interactive HTML outline export, PDF/PNG offline export, and `lm` CLI.
