# Changelog

All notable changes to **LiteMark** are documented in this file.

## [1.5.1] - 2026-12-31

### Added
- **Scoop Context Menu & File Association `.reg` Integration**: Bundled UTF-16 LE `install-context.reg` and `uninstall-context.reg` into the Portable ZIP; Scoop `post_install` automatically patches `current\litemark.exe` and runs `reg import` (falling back to a manual command prompt if blocked), and `pre_uninstall` cleans all HKCU keys on uninstall.

## [1.5.0] - 2026-12-31

### Added
- **Smart Paste URL**: Pasting an `http://` or `https://` URL over selected text automatically wraps it into a Markdown link `[selected](url)` (with `<url>` escaping when URLs contain parentheses).
- **Typewriter Mode**: Toggle from Settings or Command Palette (`view:typewriter`) to keep the active editing line vertically centered in the viewport.
- **Sublime-Style Multi-Cursor & Line Editing**: Added `Ctrl+D` (select next occurrence), `Alt+↑/↓` (move current line up/down), and `Ctrl+Shift+D` (duplicate line/selection).
- **Smart Ordered List Auto-Renumbering**: Pressing Enter inside a numbered list (`1. / 2. / 3.`) automatically renumbers subsequent sibling items in the same transaction; `Alt+Shift+F` Format Document also normalizes ordered list numbering.
- **Outline Drag-and-Drop Section Reorder**: Drag any heading in the right-hand Outline sidebar to move its entire section (including nested subsections and body) before or after another heading in a single undoable transaction.
- **Sticky Heading Breadcrumb**: Displays the current ancestor heading hierarchy above the document pane with one-click jump back to any parent section.
- **Scoop Package Support (`bucket/litemark.json`)**: Install and update LiteMark directly via Scoop (`scoop bucket add litemark https://github.com/lgguan/lite-mark && scoop install litemark`) with automatic `lm` CLI shims, Start Menu shortcut, `data/` persistence, and CI-synced SHA-256 hashes.

### Refactored
- **Extracted `contextMenuBuilder.ts`**: Moved editor, preview, and image context menu builders out of `src/main.ts` into `src/ui/contextMenuBuilder.ts`.

## [1.4.0] - 2026-12-31

### Added
- **One-Click Lightweight Document Format (`Alt+Shift+F`)**: Safely formats the active Markdown document in a single undoable transaction—skipping YAML frontmatter and fenced code blocks while aligning all GFM tables, normalizing ATX heading spacing, collapsing excess blank lines, and preserving intentional 2-space hard line breaks.
- **Move Section Up / Down (`Alt+Shift+↑` / `Alt+Shift+↓`)**: Swap the current ATX heading section (including nested subsections and body) with its previous or next sibling section while preserving cursor position and respecting parent heading boundaries.

### Docs
- Updated `README.md` to cover all features shipped through `v1.4.0`.

## [1.3.0] - 2026-12-31

### Added
- **Heading & Code Block Folding**: Native CodeMirror 6 fold service for ATX headings (`#` ~ `######`) and fenced code blocks across Editor, Split, and WYSIWYG modes, with clean hover-reveal fold chevrons in WYSIWYG, keyboard shortcuts (`Ctrl+Shift+[` / `Ctrl+Shift+]`), and Command Palette commands (`view:fold-toggle`, `view:fold-all`, `view:unfold-all`).
- **Local Markdown Templates (`templates/*.md`)**: Create new documents from `%LOCALAPPDATA%\LiteMark\templates\*.md` (or `data\templates\` in portable mode) via right-clicking the `+` tab button or Command Palette (`file:new-from-template`), with `{{date}}`, `{{time}}`, `{{datetime}}`, and `{{title}}` placeholder expansion and 3 starter templates seeded on first use.
- **Image Quick-Resize Menu**: Right-click any image in WYSIWYG or Preview to resize to `25%`, `50%`, `75%` (writes standard `<img src="..." alt="..." width="50%" />`, rendered live in WYSIWYG/Preview/Exports) or `100%` (restores clean `![alt](src)` Markdown).

## [1.2.0] - 2026-12-31

### Added
- **Auto-Update Links on Note Rename**: Renaming a `.md` note in the workspace automatically detects backlinks and prompts to update `[[Wiki]]` and Markdown relative links across both open tabs (preserving Undo) and closed files (preserving encoding/EOL atomically).
- **Workspace `#Tag` Collapsible Index**: Added a collapsible `#tags` panel at the bottom of the Outline sidebar, aggregating workspace tags (skipping frontmatter, code blocks, headings, and hex colors) with one-click jump to matching notes.
- **Image Context Menu (Preview & WYSIWYG)**: Right-clicking a local image now offers Reveal in Explorer, Copy Image Path, and Move to Recycle Bin (restricted safely to the active document folder, workspace, or temp assets directory).

### Refactored
- **Extracted `TabBarController`**: Moved titlebar tab rendering (pinned non-scrolling container + scrollable unpinned strip), partitioned drag-reorder, inline rename, and tab context menus out of `src/main.ts` into `src/ui/tabBarController.ts`.

## [1.1.0] - 2026-12-31

### Added
- **Pinned Tabs & Partitioned Reordering**: Pin/unpin tabs from the tab context menu or Command Palette (`file:toggle-pin`). Pinned tabs stay grouped on the left, hide the close button, resist `Ctrl+W` / Close Others / Close Right, and persist across sessions.
- **Custom CSS Injection (`custom.css`)**: Open and edit `%LOCALAPPDATA%\LiteMark\custom.css` (or `data\custom.css` in portable mode) directly from Settings or Command Palette (`app:custom-css`) with automatic hot-reload on save and automatic inclusion in HTML/PDF/PNG exports.
- **Myers Diff for Long Documents**: Upgraded `diffHighlight` to Myers $O((M+N)D)$ diff, removing the ~1,582-line quadratic DP truncation so 5,000+ line documents highlight accurately.
- **Detailed Document Statistics Popover & Quick Path Copy**: Click the status bar word count to inspect CJK characters, Latin words, characters with/without spaces, lines, paragraphs, and reading time; copy absolute or workspace-relative paths from the tab context menu and Command Palette.
- **Lightweight GitHub Releases Update Checker**: Manual update check from Settings or Command Palette (`app:check-update`), plus an opt-in startup check setting (off by default to preserve zero background network usage).

## [1.0.0] - 2026-12-31

First stable Windows release of **LiteMark** (Tauri 2 + Rust + CodeMirror 6 + Edge WebView2).

### Highlights
- **Editing & Views**: WYSIWYG default mode, side-by-side Split, pure Editor, pure Preview, and dual-file line-level Diff Compare (`Ctrl+\`); in-place visual table editing with floating toolbar (row/column CRUD, sort, per-cell alignment, copy rich text).
- **Sublime-Style Find & Replace**: Bottom search/replace panel (`Ctrl+F` / `Ctrl+H`) with regex capture groups, whole word, case sensitivity, wrap-around, in-selection scope, and preserve-case replacement.
- **Workspace & Bidirectional Notes**: Live-watched workspace tree, `[[Wiki]]` link autocomplete and navigation, collapsible Backlinks panel, `Alt+←/→` & mouse side-button navigation history, and workspace-wide search & encoding-preserving batch replace (`Ctrl+Shift+F`).
- **Reading & Desktop Polish**: 6 dual-mode color schemes (GitHub, Sepia, Solarized, Nord, Dracula, Forest), 3 document widths (`740px` / `920px` / `100%`), `F11` Focus Mode, optional Auto-Save & Save All, `Ctrl+Wheel` zoom with mouse-only reset, read-only lock, native context menus, and Hot Exit draft recovery.
- **Offline Exports**: Portable single-file / folder Markdown, standalone HTML with collapsible TOC & theme switcher, native vector PDF (with optional open-after-export), HiDPI long PNG, and Mermaid lightbox zoom with native **SVG / PNG** export.
- **Windows Packaging & CLI**: Non-blocking `lm` CLI with `:line`, `--diff`, `-p`, `-n`, and stdin pipe (`lm -`); unified per-user NSIS installer (`LiteMark_1.0.0_x64-setup.exe`), developer install script (`scripts/install-user.ps1`), and zero-install Portable ZIP (`LiteMark_1.0.0_x64-portable.zip`).
