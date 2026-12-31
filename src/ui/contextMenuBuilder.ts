import { invoke } from "@tauri-apps/api/core";
import { confirm, message } from "@tauri-apps/plugin-dialog";
import { EditorManager } from "../editor/editorManager";
import { rewriteImageWidthInDoc } from "../editor/imageResize";
import { getActiveTableCellInput } from "../editor/livePreview";
import { t } from "../i18n";
import { resolveLocalImageFsPath } from "../preview/previewRenderer";
import { TabDoc, extractFileName, normalizePathKey } from "../state/tabStore";
import { ContextMenuEntry } from "./contextMenu";

export interface ContextMenuBuilderDeps {
  getActiveTab: () => TabDoc | null | undefined;
  getWorkspaceDir: () => string | null;
  getEditor: () => EditorManager;
  getPreviewContentEl: () => HTMLElement;
  revealInExplorer: (path: string) => Promise<void>;
  refreshWorkspaceForPath: (path: string) => void;
  executeCommand: (cmd: string) => void | Promise<void>;
}

function canonicalizeWindowsPathKey(rawPath: string): string | null {
  const norm = normalizePathKey(rawPath);
  const isUnc = norm.startsWith("//");
  const minDepth = isUnc ? 2 : 1;
  const parts: string[] = [];
  for (const seg of norm.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      // Never allow popping past drive root (`c:`) or UNC share (`//server/share`)
      if (parts.length <= minDepth) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  if (isUnc && parts.length < 2) return null;
  return isUnc ? `//${parts.join("/")}` : parts.join("/");
}

export function isLocalImageSafeToTrash(
  imgPath: string,
  docPath: string | null,
  workspaceDir: string | null
): boolean {
  const normImg = canonicalizeWindowsPathKey(imgPath);
  if (!normImg) return false;
  const allowedRoots: string[] = [];
  if (workspaceDir) {
    const normWs = canonicalizeWindowsPathKey(workspaceDir);
    if (normWs) allowedRoots.push(normWs);
  }
  if (docPath) {
    const normDoc = canonicalizeWindowsPathKey(docPath);
    if (normDoc) {
      const slash = normDoc.lastIndexOf("/");
      if (slash > 0) allowedRoots.push(normDoc.slice(0, slash));
    }
  }
  for (const root of allowedRoots) {
    if (normImg === root || normImg.startsWith(`${root}/`)) {
      return true;
    }
  }
  return normImg.includes("/litemark/temp_assets/");
}

function resizeImageInActiveDoc(
  deps: ContextMenuBuilderDeps,
  rawSrc: string,
  widthPercent: number | null,
  hintOffset?: number
): void {
  const active = deps.getActiveTab();
  if (!active || active.readOnly) return;
  const view = deps.getEditor().view;
  const docText = view.state.doc.toString();
  const edit = rewriteImageWidthInDoc(docText, rawSrc, widthPercent, hintOffset);
  if (!edit) return;
  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    userEvent: "input",
  });
}

export function buildImageContextEntries(
  e: MouseEvent,
  deps: ContextMenuBuilderDeps
): ContextMenuEntry[] {
  const rawTarget = e.target as HTMLElement | null;
  const imgEl = rawTarget?.closest("img") as HTMLImageElement | null;
  if (!imgEl) return [];
  const active = deps.getActiveTab();
  const rawSrc = imgEl.dataset.rawSrc || imgEl.getAttribute("src") || "";
  const parsedFrom = imgEl.dataset.imgFrom !== undefined ? Number(imgEl.dataset.imgFrom) : NaN;
  const hintOffset = Number.isFinite(parsedFrom) ? parsedFrom : undefined;

  const entries: ContextMenuEntry[] = [];

  if (active && !active.readOnly && rawSrc) {
    entries.push(
      {
        label: t("ctx.imgResize25"),
        onSelect: () => resizeImageInActiveDoc(deps, rawSrc, 25, hintOffset),
      },
      {
        label: t("ctx.imgResize50"),
        onSelect: () => resizeImageInActiveDoc(deps, rawSrc, 50, hintOffset),
      },
      {
        label: t("ctx.imgResize75"),
        onSelect: () => resizeImageInActiveDoc(deps, rawSrc, 75, hintOffset),
      },
      {
        label: t("ctx.imgResize100"),
        onSelect: () => resizeImageInActiveDoc(deps, rawSrc, 100, hintOffset),
      }
    );
  }

  const fsPath = resolveLocalImageFsPath(rawSrc, active?.filePath ?? null);
  if (fsPath) {
    if (entries.length > 0) entries.push({ separator: true });
    entries.push(
      {
        label: t("ctx.revealImage"),
        onSelect: () => deps.revealInExplorer(fsPath),
      },
      {
        label: t("ctx.copyImagePath"),
        onSelect: () => navigator.clipboard?.writeText(fsPath),
      },
      {
        label: t("ctx.trashImage"),
        danger: true,
        onSelect: async () => {
          if (!isLocalImageSafeToTrash(fsPath, active?.filePath ?? null, deps.getWorkspaceDir())) {
            await message(t("img.trashOutOfScope"), { title: "LiteMark", kind: "warning" });
            return;
          }
          const ok = await confirm(
            t("img.trashConfirm", { name: extractFileName(fsPath) }),
            { title: "LiteMark", kind: "warning" }
          );
          if (!ok) return;
          try {
            await invoke("move_to_trash", { path: fsPath });
            deps.refreshWorkspaceForPath(fsPath);
          } catch (err) {
            await message(String(err), { title: "LiteMark", kind: "error" });
          }
        },
      }
    );
  }

  if (entries.length > 0) {
    entries.push({ separator: true });
  }
  return entries;
}

export function buildEditorContextMenuEntries(
  e: MouseEvent,
  deps: ContextMenuBuilderDeps
): ContextMenuEntry[] {
  const active = deps.getActiveTab();
  const isReadOnly = Boolean(active?.readOnly);
  const editor = deps.getEditor();
  const activeCell = getActiveTableCellInput(editor.view);
  const sel = editor.view.state.selection.main;
  const selectedText = activeCell
    ? activeCell.value.slice(activeCell.selectionStart ?? 0, activeCell.selectionEnd ?? 0)
    : editor.view.state.sliceDoc(sel.from, sel.to);
  const hasSelection = selectedText.length > 0;

  return [
    ...buildImageContextEntries(e, deps),
    {
      label: t("ctx.cut"),
      disabled: isReadOnly || !hasSelection,
      onSelect: () => {
        void navigator.clipboard?.writeText(selectedText);
        if (activeCell) {
          const start = activeCell.selectionStart ?? 0;
          const end = activeCell.selectionEnd ?? start;
          activeCell.setRangeText("", start, end, "end");
          activeCell.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          editor.view.dispatch({
            changes: { from: sel.from, to: sel.to, insert: "" },
            userEvent: "delete.cut",
          });
        }
      },
    },
    {
      label: t("ctx.copy"),
      disabled: !hasSelection,
      onSelect: () => navigator.clipboard?.writeText(selectedText),
    },
    {
      label: t("ctx.paste"),
      disabled: isReadOnly,
      onSelect: async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (!text) return;
          if (activeCell) {
            const start = activeCell.selectionStart ?? activeCell.value.length;
            const end = activeCell.selectionEnd ?? activeCell.value.length;
            activeCell.setRangeText(text, start, end, "end");
            activeCell.dispatchEvent(new Event("input", { bubbles: true }));
          } else {
            editor.insertPlainText(text);
          }
        } catch {
          // Clipboard permission denied
        }
      },
    },
    {
      label: t("ctx.pastePlain"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("edit:paste-plain"),
    },
    {
      label: t("toolbar.copyRichText"),
      onSelect: () => deps.executeCommand("edit:copy-rich-text"),
    },
    {
      label: t("ctx.selectAll"),
      onSelect: () => {
        if (activeCell) {
          activeCell.select();
        } else {
          editor.view.dispatch({
            selection: { anchor: 0, head: editor.view.state.doc.length },
          });
          editor.view.focus();
        }
      },
    },
    { separator: true },
    {
      label: t("ctx.formatBold"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("fmt:bold"),
    },
    {
      label: t("ctx.formatItalic"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("fmt:italic"),
    },
    {
      label: t("ctx.formatHighlight"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("fmt:highlight"),
    },
    {
      label: t("ctx.formatCode"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("fmt:code"),
    },
    {
      label: t("ctx.formatLink"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("fmt:link"),
    },
    { separator: true },
    {
      label: t("ctx.findReplace"),
      onSelect: () => deps.executeCommand("edit:find"),
    },
    {
      label: t("ctx.insertTable"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("table:insert"),
    },
    {
      label: t("ctx.insertCodeBlock"),
      disabled: isReadOnly,
      onSelect: () => deps.executeCommand("fmt:codeblock"),
    },
  ];
}

export function buildPreviewContextMenuEntries(
  e: MouseEvent,
  deps: ContextMenuBuilderDeps
): ContextMenuEntry[] {
  const active = deps.getActiveTab();
  const selectedText = window.getSelection()?.toString() ?? "";
  const entries: ContextMenuEntry[] = [
    ...buildImageContextEntries(e, deps),
    {
      label: t("ctx.copy"),
      disabled: selectedText.length === 0,
      onSelect: () => navigator.clipboard?.writeText(selectedText),
    },
    {
      label: t("toolbar.copyRichText"),
      onSelect: () => deps.executeCommand("edit:copy-rich-text"),
    },
    {
      label: t("ctx.selectAll"),
      onSelect: () => {
        const range = document.createRange();
        range.selectNodeContents(deps.getPreviewContentEl());
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      },
    },
    { separator: true },
  ];

  if (active?.viewMode === "preview") {
    entries.push({
      label: t("ctx.switchToEdit"),
      onSelect: () => deps.executeCommand("view:wysiwyg"),
    });
  }
  entries.push({
    label: t("toolbar.exportPdf"),
    onSelect: () => deps.executeCommand("export:pdf"),
  });

  return entries;
}
