import { EditorView } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { message, save as saveDialog } from "@tauri-apps/plugin-dialog";

import { flushActiveTableCell, focusTableCell, getActiveTableCellInput } from "../editor/livePreview";
import { TableAlign, parseTableAtLine, runTableMutation } from "../editor/tableCommands";
import { getLocale, t } from "../i18n";
import {
  collectExportBaseCss,
  collectExportStylesCss,
  collectThemeVariantCss,
} from "../preview/previewRenderer";
import { ColorScheme } from "../state/settingsStore";
import { ThemeMode } from "../state/tabStore";

export interface ExportDocumentSource {
  title: string;
  filePath: string | null;
  source: string;
}

export interface ExportModalsDeps {
  getEditorView: () => EditorView;
  getActiveTheme: () => ThemeMode;
  getColorScheme?: () => ColorScheme;
  getActiveDocument: () => ExportDocumentSource | null;
  renderForExport: (
    source: string,
    filePath: string | null,
    theme: ThemeMode
  ) => Promise<string>;
}

/**
 * Manages the export option modals (HTML, PDF, PNG) and table alignment modal.
 */
export class ExportModalsController {
  private elModal = document.getElementById("export-modal")!;
  private elTitle = document.getElementById("export-modal-title")!;
  private elBody = document.getElementById("export-modal-body")!;
  private elConfirmBtn = document.getElementById("btn-export-confirm")!;
  private confirmHandler: (() => void) | null = null;

  constructor(private deps: ExportModalsDeps) {
    document.getElementById("btn-export-cancel")!.addEventListener("click", () => {
      this.elModal.classList.add("hidden");
    });
    this.elConfirmBtn.addEventListener("click", () => {
      this.confirmHandler?.();
    });
  }

  public async openTableAlignment(): Promise<void> {
    const view = this.deps.getEditorView();
    const hadTableCell = getActiveTableCellInput(view) !== null;
    flushActiveTableCell(view);
    const state = view.state;
    const pos = state.selection.main.from;
    const line = state.doc.lineAt(pos);
    const parsed = parseTableAtLine(
      state.doc.toString().split("\n"),
      line.number - 1,
      pos - line.from
    );
    if (!parsed) {
      await message(t("tableModal.needCursor"), {
        title: t("tableModal.infoTitle"),
        kind: "info",
      });
      return;
    }

    const aligns = [...parsed.alignments];
    const headers = parsed.rows[0] ?? [];

    this.elTitle.textContent = t("tableModal.title");
    this.elConfirmBtn.textContent = t("tableModal.applyBtn");
    const colRows = aligns
      .map((a, idx) => {
        const colTitle = (headers[idx] || t("tableModal.colFallback", { idx: idx + 1 }))
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
        return `
          <div class="dialog-row">
            <span>${t("tableModal.colHeader", { idx: idx + 1, title: colTitle })}</span>
            <select class="tbl-col-align-select" data-col="${idx}">
              <option value="left" ${a === "left" ? "selected" : ""}>${t("tableModal.alignLeft")}</option>
              <option value="center" ${a === "center" ? "selected" : ""}>${t("tableModal.alignCenter")}</option>
              <option value="right" ${a === "right" ? "selected" : ""}>${t("tableModal.alignRight")}</option>
            </select>
          </div>`;
      })
      .join("");

    this.elBody.innerHTML = `
      ${colRows}
      <hr style="border:none;border-top:1px solid var(--border);margin:4px 0;" />
      <div class="dialog-row">
        <span>${t("tableModal.rowShortcut", { row: parsed.currentRowIndex + 1 })}</span>
        <div style="display:flex;gap:4px;">
          <button type="button" class="tb-btn" data-row-align="left">${t("tableModal.rowLeft")}</button>
          <button type="button" class="tb-btn" data-row-align="center">${t("tableModal.rowCenter")}</button>
          <button type="button" class="tb-btn" data-row-align="right">${t("tableModal.rowRight")}</button>
          <button type="button" class="tb-btn" data-row-align="clear">${t("tableModal.rowClear")}</button>
        </div>
      </div>
    `;

    this.elBody.querySelectorAll<HTMLButtonElement>("[data-row-align]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const align = btn.dataset.rowAlign as TableAlign | "clear";
        const res = runTableMutation(view, { type: "align-row", align });
        this.elModal.classList.add("hidden");
        if (hadTableCell && res) {
          focusTableCell(view, res.startLine, res.targetRowIndex, res.targetColIndex);
        }
      });
    });

    this.elModal.classList.remove("hidden");
    this.confirmHandler = () => {
      const nextAligns: TableAlign[] = [];
      this.elBody
        .querySelectorAll<HTMLSelectElement>(".tbl-col-align-select")
        .forEach((sel) => {
          nextAligns.push(sel.value as TableAlign);
        });
      const res = runTableMutation(view, { type: "set-alignments", alignments: nextAligns });
      this.elModal.classList.add("hidden");
      if (hadTableCell && res) {
        focusTableCell(view, res.startLine, res.targetRowIndex, res.targetColIndex);
      }
    };
  }

  private async buildPayload(
    inlineImages: boolean,
    exportTheme: ThemeMode,
    includeToc = false,
    schemeOverride?: ColorScheme
  ) {
    const doc = this.deps.getActiveDocument();
    if (!doc) throw new Error(t("export.noActiveDoc"));

    const bodyHtml = await this.deps.renderForExport(doc.source, doc.filePath, exportTheme);
    const needsKatex = bodyHtml.includes("katex");
    const scheme = schemeOverride ?? this.deps.getColorScheme?.() ?? "github";
    const stylesCss = includeToc
      ? await collectExportBaseCss(needsKatex)
      : await collectExportStylesCss(exportTheme, scheme, needsKatex);

    return {
      title: doc.title.replace(/\.[^.]+$/, ""),
      bodyHtml,
      stylesCss,
      theme: exportTheme,
      docPath: doc.filePath,
      inlineImages,
      lang: getLocale(),
      includeToc,
      lightStylesCss: includeToc ? collectThemeVariantCss("light", scheme) : null,
      darkStylesCss: includeToc ? collectThemeVariantCss("dark", scheme) : null,
    };
  }

  public openExportMarkdown(): void {
    const doc = this.deps.getActiveDocument();
    if (!doc) {
      void message(t("export.noActiveDoc"), { title: t("export.failTitle"), kind: "error" });
      return;
    }
    this.elTitle.textContent = t("export.mdModalTitle");
    this.elConfirmBtn.textContent = t("export.confirm");
    this.elBody.innerHTML = `
      <label class="dialog-row">
        <span>${t("export.mdModeLabel")}</span>
        <select id="exp-md-mode">
          <option value="single" selected>${t("export.mdModeSingle")}</option>
          <option value="folder">${t("export.mdModeFolder")}</option>
        </select>
      </label>
      <p class="dialog-hint" style="margin:6px 0 0;font-size:12px;color:var(--text-muted);">${t("export.mdModeHint")}</p>
    `;
    this.elModal.classList.remove("hidden");
    this.confirmHandler = async () => {
      const inlineBase64 =
        (this.elBody.querySelector("#exp-md-mode") as HTMLSelectElement).value === "single";
      this.elModal.classList.add("hidden");
      const outPath = await saveDialog({
        title: t("export.mdDialogTitle"),
        defaultPath: `${doc.title.replace(/\.[^.]+$/, "") || "document"}.md`,
        filters: [{ name: t("dialog.openFilterMd"), extensions: ["md", "markdown"] }],
      });
      if (!outPath) return;
      try {
        await invoke("export_markdown_portable", {
          outputPath: outPath,
          markdown: doc.source,
          docPath: doc.filePath,
          inlineBase64,
        });
        await message(t("export.mdSuccess", { path: outPath }), {
          title: t("export.successTitle"),
        });
      } catch (err) {
        await message(t("export.mdFail", { err: String(err) }), {
          title: t("export.failTitle"),
          kind: "error",
        });
      }
    };
  }

  public openExportHtml(): void {
    this.elTitle.textContent = t("export.htmlModalTitle");
    this.elConfirmBtn.textContent = t("export.confirm");
    this.elBody.innerHTML = `
      <label class="dialog-row">
        <span>${t("export.htmlThemeLabel")}</span>
        <select id="exp-html-theme">
          <option value="current" selected>${t("export.themeCurrent")}</option>
          <option value="light">${t("export.htmlThemeLight")}</option>
          <option value="dark">${t("export.htmlThemeDark")}</option>
        </select>
      </label>
      <label class="dialog-row">
        <span>${t("export.htmlInlineImages")}</span>
        <input id="exp-inline-img" type="checkbox" checked />
      </label>
      <label class="dialog-row">
        <span>${t("export.htmlIncludeToc")}</span>
        <input id="exp-html-toc" type="checkbox" checked />
      </label>
    `;
    this.elModal.classList.remove("hidden");
    this.confirmHandler = async () => {
      const themeChoice = (this.elBody.querySelector("#exp-html-theme") as HTMLSelectElement).value;
      const exportTheme: ThemeMode =
        themeChoice === "current" ? this.deps.getActiveTheme() : (themeChoice as ThemeMode);
      const inlineImages = (this.elBody.querySelector("#exp-inline-img") as HTMLInputElement).checked;
      const includeToc = (this.elBody.querySelector("#exp-html-toc") as HTMLInputElement).checked;
      this.elModal.classList.add("hidden");
      const doc = this.deps.getActiveDocument();
      const outPath = await saveDialog({
        title: t("export.htmlDialogTitle"),
        defaultPath: `${doc?.title.replace(/\.[^.]+$/, "") || "document"}.html`,
        filters: [{ name: t("export.htmlFilter"), extensions: ["html"] }],
      });
      if (!outPath) return;
      try {
        const payload = await this.buildPayload(inlineImages, exportTheme, includeToc);
        await invoke("export_html", { outputPath: outPath, payload });
        await message(t("export.htmlSuccess", { path: outPath }), {
          title: t("export.successTitle"),
        });
      } catch (err) {
        await message(t("export.htmlFail", { err: String(err) }), {
          title: t("export.failTitle"),
          kind: "error",
        });
      }
    };
  }

  public openExportPdf(): void {
    this.elTitle.textContent = t("export.pdfModalTitle");
    this.elConfirmBtn.textContent = t("export.confirm");
    this.elBody.innerHTML = `
      <label class="dialog-row">
        <span>${t("export.pdfThemeLabel")}</span>
        <select id="exp-pdf-theme">
          <option value="light" selected>${t("export.pdfThemeLight")}</option>
          <option value="current">${t("export.themeCurrent")}</option>
        </select>
      </label>
      <label class="dialog-row">
        <span>${t("export.pdfPaperSize")}</span>
        <select id="exp-pdf-paper">
          <option value="A4" selected>A4</option>
          <option value="Letter">Letter</option>
          <option value="A3">A3</option>
        </select>
      </label>
      <label class="dialog-row">
        <span>${t("export.pdfOrientation")}</span>
        <select id="exp-pdf-orient">
          <option value="portrait" selected>${t("export.pdfPortrait")}</option>
          <option value="landscape">${t("export.pdfLandscape")}</option>
        </select>
      </label>
      <label class="dialog-row">
        <span>${t("export.pdfMargin")}</span>
        <input id="exp-pdf-margin" type="number" min="0" max="40" value="14" />
      </label>
      <label class="dialog-row">
        <span>${t("export.pdfBackgrounds")}</span>
        <input id="exp-pdf-bg" type="checkbox" checked />
      </label>
      <label class="dialog-row">
        <span>${t("export.pdfHeaderFooter")}</span>
        <input id="exp-pdf-hf" type="checkbox" />
      </label>
      <label class="dialog-row">
        <span>${t("export.pdfOpenAfter")}</span>
        <input id="exp-pdf-open" type="checkbox" />
      </label>
    `;
    this.elModal.classList.remove("hidden");
    this.confirmHandler = async () => {
      const themeChoice = (this.elBody.querySelector("#exp-pdf-theme") as HTMLSelectElement).value;
      const exportTheme: ThemeMode =
        themeChoice === "current" ? this.deps.getActiveTheme() : "light";
      const paperSize = (this.elBody.querySelector("#exp-pdf-paper") as HTMLSelectElement).value;
      const landscape =
        (this.elBody.querySelector("#exp-pdf-orient") as HTMLSelectElement).value === "landscape";
      const marginMm = Number(
        (this.elBody.querySelector("#exp-pdf-margin") as HTMLInputElement).value || "14"
      );
      const printBackgrounds = (this.elBody.querySelector("#exp-pdf-bg") as HTMLInputElement).checked;
      const displayHeaderFooter = (this.elBody.querySelector("#exp-pdf-hf") as HTMLInputElement)
        .checked;
      const openAfterExport = (this.elBody.querySelector("#exp-pdf-open") as HTMLInputElement).checked;

      this.elModal.classList.add("hidden");
      const doc = this.deps.getActiveDocument();
      const outPath = await saveDialog({
        title: t("export.pdfDialogTitle"),
        defaultPath: `${doc?.title.replace(/\.[^.]+$/, "") || "document"}.pdf`,
        filters: [{ name: t("export.pdfFilter"), extensions: ["pdf"] }],
      });
      if (!outPath) return;
      try {
        const scheme = themeChoice === "light" ? "github" : undefined;
        const payload = await this.buildPayload(true, exportTheme, false, scheme);
        await invoke("export_pdf", {
          outputPath: outPath,
          payload,
          options: {
            landscape,
            paperSize,
            marginMm,
            printBackgrounds,
            displayHeaderFooter,
            openAfterExport,
          },
        });
        if (!openAfterExport) {
          await message(t("export.pdfSuccess", { path: outPath }), {
            title: t("export.successTitle"),
          });
        }
      } catch (err) {
        await message(t("export.pdfFail", { err: String(err) }), {
          title: t("export.failTitle"),
          kind: "error",
        });
      }
    };
  }

  public openExportPng(): void {
    this.elTitle.textContent = t("export.pngModalTitle");
    this.elConfirmBtn.textContent = t("export.confirm");
    this.elBody.innerHTML = `
      <label class="dialog-row">
        <span>${t("export.htmlThemeLabel")}</span>
        <select id="exp-png-theme">
          <option value="current" selected>${t("export.themeCurrent")}</option>
          <option value="light">${t("export.pngThemeLight")}</option>
          <option value="dark">${t("export.pngThemeDark")}</option>
        </select>
      </label>
      <label class="dialog-row">
        <span>${t("export.pngWidth")}</span>
        <select id="exp-png-width">
          <option value="760">${t("export.pngWidth760")}</option>
          <option value="960" selected>${t("export.pngWidth960")}</option>
          <option value="1200">${t("export.pngWidth1200")}</option>
        </select>
      </label>
      <label class="dialog-row">
        <span>${t("export.pngScale")}</span>
        <select id="exp-png-scale">
          <option value="1">${t("export.pngScale1")}</option>
          <option value="2" selected>${t("export.pngScale2")}</option>
        </select>
      </label>
    `;
    this.elModal.classList.remove("hidden");
    this.confirmHandler = async () => {
      const themeChoice = (this.elBody.querySelector("#exp-png-theme") as HTMLSelectElement).value;
      const exportTheme: ThemeMode =
        themeChoice === "current" ? this.deps.getActiveTheme() : (themeChoice as ThemeMode);
      const widthPx = Number(
        (this.elBody.querySelector("#exp-png-width") as HTMLSelectElement).value
      );
      const scale = Number(
        (this.elBody.querySelector("#exp-png-scale") as HTMLSelectElement).value
      );
      this.elModal.classList.add("hidden");
      const doc = this.deps.getActiveDocument();
      const outPath = await saveDialog({
        title: t("export.pngDialogTitle"),
        defaultPath: `${doc?.title.replace(/\.[^.]+$/, "") || "document"}.png`,
        filters: [{ name: t("export.pngFilter"), extensions: ["png"] }],
      });
      if (!outPath) return;
      try {
        const payload = await this.buildPayload(true, exportTheme);
        await invoke("export_png", {
          outputPath: outPath,
          payload,
          options: { widthPx, scale },
        });
        await message(t("export.pngSuccess", { path: outPath }), {
          title: t("export.successTitle"),
        });
      } catch (err) {
        await message(t("export.pngFail", { err: String(err) }), {
          title: t("export.failTitle"),
          kind: "error",
        });
      }
    };
  }
}
