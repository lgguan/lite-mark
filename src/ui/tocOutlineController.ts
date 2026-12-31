import { invoke } from "@tauri-apps/api/core";
import { message, save } from "@tauri-apps/plugin-dialog";
import DOMPurify from "dompurify";
import { t } from "../i18n";
import { TocHeadingItem } from "../preview/previewRenderer";
import { ContextMenuController } from "./contextMenu";

export function sanitizeMermaidSvg(svgMarkup: string): string {
  return DOMPurify.sanitize(svgMarkup, {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ["foreignObject"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover"],
  });
}

export function computeHeadingBreadcrumbTrail(
  headings: TocHeadingItem[],
  currentLine: number
): TocHeadingItem[] {
  const trail: TocHeadingItem[] = [];
  for (const h of headings) {
    if (h.line !== undefined && h.line > currentLine) break;
    while (trail.length > 0 && trail[trail.length - 1].level >= h.level) {
      trail.pop();
    }
    trail.push(h);
  }
  return trail;
}

export interface TocOutlineDeps {
  contextMenu: ContextMenuController;
  isWysiwygActive: () => boolean;
  getCursorLine: () => number;
  jumpToEditorLine: (line: number) => void;
  scrollToPreviewAnchor: (id: string) => void;
  recordNavPosition: () => void;
  canReorderSections?: () => boolean;
  onReorderSection?: (sourceLine: number, targetLine: number, position: "before" | "after") => void;
}

/**
 * Manages the right-hand TOC outline (filtering, folding, active heading tracking)
 * and the full-screen Image / Mermaid diagram lightbox.
 */
export class TocOutlineController {
  public headings: TocHeadingItem[] = [];
  private collapsedIndexes = new Set<number>();
  private filterQuery = "";
  private lastHeadingsSig = "";
  private lightboxSvgMarkup = "";
  private lightboxScale = 1;
  private lightboxBaseWidth = 640;

  private elTocSidebar = document.getElementById("toc-sidebar")!;
  private elTocList = document.getElementById("toc-list")!;
  private elBreadcrumb = document.getElementById("heading-breadcrumb");
  private elPreviewPane = document.getElementById("preview-pane")!;
  private suppressNextTocClick = false;
  private breadcrumbVisible = true;
  private lastBreadcrumbSig = "";
  private elPreviewContent = document.getElementById("preview-content")!;
  public readonly elLightbox = document.getElementById("lightbox")!;
  private elLightboxImg = document.getElementById("lightbox-img") as HTMLImageElement;
  private elLightboxSvgStage = document.getElementById("lightbox-svg-stage")!;
  private elLightboxControls = document.getElementById("lightbox-controls")!;

  constructor(private deps: TocOutlineDeps) {}

  public setFilterQuery(query: string): void {
    this.filterQuery = query;
    this.render(true);
  }

  public setHeadings(next: TocHeadingItem[], resetFold = false): void {
    const sig = next.map((h) => `${h.level}:${h.id}:${h.line ?? ""}:${h.text}`).join("|");
    this.headings = next;
    if (resetFold) {
      this.collapsedIndexes.clear();
    }
    if (!resetFold && sig === this.lastHeadingsSig && this.elTocList.childElementCount > 0) {
      this.updateActiveItem();
      return;
    }
    this.lastHeadingsSig = sig;
    this.render(true);
  }

  public render(force = false): void {
    if (!force && this.headings.length > 0 && this.elTocList.childElementCount > 0) {
      this.updateActiveItem();
      return;
    }
    this.elTocList.innerHTML = "";
    if (this.headings.length === 0) {
      this.elTocList.innerHTML = `<div class="toc-empty">${t("toc.empty")}</div>`;
      this.updateBreadcrumb();
      return;
    }

    const query = this.filterQuery.trim().toLowerCase();
    const minLevel = Math.min(...this.headings.map((h) => h.level));
    let hiddenBelowLevel: number | null = null;
    let renderedCount = 0;

    this.headings.forEach((item, idx) => {
      if (query) {
        if (!item.text.toLowerCase().includes(query)) return;
      } else if (hiddenBelowLevel !== null) {
        if (item.level > hiddenBelowLevel) return;
        hiddenBelowLevel = null;
      }

      const next = this.headings[idx + 1];
      const hasChildren = !query && Boolean(next && next.level > item.level);
      const isCollapsed = !query && this.collapsedIndexes.has(idx);
      if (hasChildren && isCollapsed) hiddenBelowLevel = item.level;

      const row = document.createElement("div");
      row.className = "toc-item";
      row.dataset.headingId = item.id;
      if (item.line !== undefined) {
        row.dataset.line = String(item.line);
      }
      row.style.paddingLeft = `${6 + (item.level - minLevel) * 12}px`;

      if (!query && item.line !== undefined && this.deps.onReorderSection) {
        const sourceLine = item.line;
        row.addEventListener("mousedown", (e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest(".toc-fold-btn")) return;
          if (this.deps.canReorderSections && !this.deps.canReorderSections()) return;

          const startY = e.clientY;
          let dragging = false;
          let dropTargetLine: number | null = null;
          let dropPosition: "before" | "after" = "before";

          const clearIndicators = () => {
            this.elTocList
              .querySelectorAll<HTMLElement>(".toc-item")
              .forEach((el) =>
                el.classList.remove("is-dragging", "toc-drop-before", "toc-drop-after")
              );
          };

          const onMove = (ev: MouseEvent) => {
            if (!dragging && Math.abs(ev.clientY - startY) > 5) {
              dragging = true;
              row.classList.add("is-dragging");
              document.body.style.cursor = "grabbing";
              document.body.style.userSelect = "none";
            }
            if (!dragging) return;

            clearIndicators();
            row.classList.add("is-dragging");
            dropTargetLine = null;

            const rows = Array.from(
              this.elTocList.querySelectorAll<HTMLElement>(".toc-item[data-line]")
            );
            for (const candidate of rows) {
              const rect = candidate.getBoundingClientRect();
              if (ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
                const candLine = Number(candidate.dataset.line);
                if (Number.isFinite(candLine) && candLine !== sourceLine) {
                  dropTargetLine = candLine;
                  dropPosition = ev.clientY < rect.top + rect.height / 2 ? "before" : "after";
                  candidate.classList.add(
                    dropPosition === "before" ? "toc-drop-before" : "toc-drop-after"
                  );
                }
                break;
              }
            }
          };

          const cleanupDrag = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            window.removeEventListener("blur", onCancel);
            clearIndicators();
            document.body.style.cursor = "";
            document.body.style.userSelect = "";
          };

          const onCancel = () => {
            cleanupDrag();
            dragging = false;
            dropTargetLine = null;
          };

          const onUp = () => {
            cleanupDrag();
            if (dragging) {
              this.suppressNextTocClick = true;
              window.setTimeout(() => {
                this.suppressNextTocClick = false;
              }, 0);
              if (dropTargetLine !== null && dropTargetLine !== sourceLine) {
                this.deps.onReorderSection?.(sourceLine, dropTargetLine, dropPosition);
              }
            }
          };

          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
          window.addEventListener("blur", onCancel);
        });
      }

      if (hasChildren) {
        const foldBtn = document.createElement("button");
        foldBtn.className = "toc-fold-btn";
        foldBtn.textContent = isCollapsed ? "▸" : "▾";
        foldBtn.title = isCollapsed ? t("toc.expandSub") : t("toc.collapseSub");
        foldBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (this.collapsedIndexes.has(idx)) {
            this.collapsedIndexes.delete(idx);
          } else {
            this.collapsedIndexes.add(idx);
          }
          this.render(true);
        });
        row.appendChild(foldBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "toc-fold-spacer";
        row.appendChild(spacer);
      }

      const label = document.createElement("span");
      label.className = "toc-label";
      label.textContent = item.text;
      label.title = item.text;
      row.appendChild(label);

      const jumpToHeading = () => {
        if (this.suppressNextTocClick) return;
        this.deps.recordNavPosition();
        if (this.deps.isWysiwygActive() && item.line) {
          this.deps.jumpToEditorLine(item.line);
        } else {
          this.deps.scrollToPreviewAnchor(item.id);
        }
        this.setActiveItem(item.id);
        this.deps.recordNavPosition();
      };

      row.addEventListener("click", jumpToHeading);
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.deps.contextMenu.show(e.clientX, e.clientY, [
          {
            label: t("ctx.tocJump"),
            onSelect: jumpToHeading,
          },
          {
            label: t("ctx.tocCopyAnchor"),
            onSelect: () => {
              void navigator.clipboard?.writeText(`[${item.text}](#${item.id})`);
            },
          },
        ]);
      });

      this.elTocList.appendChild(row);
      renderedCount += 1;
    });

    if (renderedCount === 0 && query) {
      this.elTocList.innerHTML = `<div class="toc-empty">${t("toc.emptyMatch")}</div>`;
      return;
    }

    this.updateActiveItem();
  }

  public setActiveItem(headingId: string): void {
    this.elTocList.querySelectorAll<HTMLElement>(".toc-item").forEach((el) => {
      el.classList.toggle("active", el.dataset.headingId === headingId);
    });
  }

  public updateBreadcrumb(overrideLine?: number): void {
    const el = this.elBreadcrumb;
    if (!el) return;
    if (!this.breadcrumbVisible || this.headings.length === 0) {
      this.lastBreadcrumbSig = "";
      el.classList.add("hidden");
      el.innerHTML = "";
      return;
    }
    const refLine = overrideLine ?? this.deps.getCursorLine();
    const trail = computeHeadingBreadcrumbTrail(this.headings, refLine);
    if (trail.length === 0) {
      this.lastBreadcrumbSig = "";
      el.classList.add("hidden");
      el.innerHTML = "";
      return;
    }
    const sig = trail.map((h) => `${h.id}:${h.line ?? ""}:${h.text}`).join("|");
    if (sig === this.lastBreadcrumbSig && !el.classList.contains("hidden")) {
      return;
    }
    this.lastBreadcrumbSig = sig;
    el.innerHTML = "";
    trail.forEach((item, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "heading-breadcrumb-sep";
        sep.textContent = "›";
        el.appendChild(sep);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "heading-breadcrumb-item";
      btn.textContent = item.text;
      btn.title = item.text;
      btn.addEventListener("click", () => {
        this.deps.recordNavPosition();
        if (this.deps.isWysiwygActive() && item.line) {
          this.deps.jumpToEditorLine(item.line);
        } else {
          this.deps.scrollToPreviewAnchor(item.id);
        }
        this.setActiveItem(item.id);
        this.deps.recordNavPosition();
      });
      el.appendChild(btn);
    });
    el.classList.remove("hidden");
  }

  public setBreadcrumbVisible(visible: boolean): void {
    this.breadcrumbVisible = visible;
    if (!this.elBreadcrumb) return;
    if (!visible) {
      this.elBreadcrumb.classList.add("hidden");
    } else if (this.headings.length > 0) {
      this.updateBreadcrumb();
    }
  }

  public updateActiveItem(overrideLine?: number): void {
    if (this.headings.length === 0) {
      this.updateBreadcrumb(overrideLine);
      return;
    }
    const tocVisible = !this.elTocSidebar.classList.contains("hidden");
    if (this.deps.isWysiwygActive()) {
      const refLine = overrideLine ?? this.deps.getCursorLine();
      this.updateBreadcrumb(refLine);
      if (!tocVisible) return;
      let activeId = this.headings[0]?.id ?? "";
      for (const h of this.headings) {
        if (h.line !== undefined && h.line <= refLine) {
          activeId = h.id;
        } else {
          break;
        }
      }
      if (activeId) {
        this.setActiveItem(activeId);
      }
      return;
    }

    const paneTop = this.elPreviewPane.getBoundingClientRect().top;
    let activeHeading: TocHeadingItem | undefined = this.headings[0];
    for (const h of this.headings) {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(h.id)
          : h.id;
      const el = this.elPreviewContent.querySelector<HTMLElement>(`[id="${escaped}"]`);
      if (el) {
        const top = el.getBoundingClientRect().top - paneTop;
        if (top <= 48) {
          activeHeading = h;
        } else {
          break;
        }
      }
    }
    this.updateBreadcrumb(overrideLine ?? activeHeading?.line);
    if (tocVisible && activeHeading) {
      this.setActiveItem(activeHeading.id);
    }
  }

  public openImageLightbox(src: string): void {
    this.lightboxSvgMarkup = "";
    this.elLightboxSvgStage.innerHTML = "";
    this.elLightboxSvgStage.classList.add("hidden");
    this.elLightboxControls.classList.add("hidden");
    this.elLightboxImg.src = src;
    this.elLightboxImg.classList.remove("hidden");
    this.elLightbox.classList.remove("hidden");
  }

  public openMermaidLightbox(svgMarkup: string): void {
    const safeSvg = sanitizeMermaidSvg(svgMarkup);
    this.lightboxSvgMarkup = safeSvg;
    this.lightboxScale = 1;
    this.elLightboxImg.classList.add("hidden");
    this.elLightboxSvgStage.innerHTML = safeSvg;
    this.elLightboxSvgStage.classList.remove("hidden");
    this.elLightboxControls.classList.remove("hidden");
    const svg = this.elLightboxSvgStage.querySelector("svg") as SVGElement | null;
    if (svg) {
      const vb = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
      const vbW = vb && vb.length === 4 && Number.isFinite(vb[2]) && vb[2] > 0 ? vb[2] : 640;
      const maxInitial = Math.max(480, Math.round(window.innerWidth * 0.78));
      this.lightboxBaseWidth = Math.min(maxInitial, Math.max(Math.round(vbW * 1.35), 640));
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.style.maxWidth = "none";
      svg.style.height = "auto";
    }
    this.applyLightboxSvgScale();
    this.elLightbox.classList.remove("hidden");
  }

  private applyLightboxSvgScale(): void {
    const svg = this.elLightboxSvgStage.querySelector("svg") as SVGElement | null;
    if (svg) {
      svg.style.width = `${Math.round(this.lightboxBaseWidth * this.lightboxScale)}px`;
    }
    const resetBtn = document.getElementById("btn-lb-zoom-reset");
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(this.lightboxScale * 100)}%`;
    }
  }

  public closeLightbox(): void {
    this.elLightbox.classList.add("hidden");
    this.elLightboxSvgStage.innerHTML = "";
    this.lightboxSvgMarkup = "";
  }

  public bindLightboxEvents(): void {
    this.elLightbox.addEventListener("click", (e) => {
      if (e.target === this.elLightbox || e.target === this.elLightboxImg) {
        this.closeLightbox();
      }
    });
    this.elLightbox.addEventListener(
      "wheel",
      (e) => {
        if (!this.lightboxSvgMarkup) return;
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        this.lightboxScale = Math.max(0.4, Math.min(4, +(this.lightboxScale + delta).toFixed(2)));
        this.applyLightboxSvgScale();
      },
      { passive: false }
    );
    document.getElementById("btn-lb-zoom-out")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.lightboxScale = Math.max(0.4, +(this.lightboxScale - 0.2).toFixed(2));
      this.applyLightboxSvgScale();
    });
    document.getElementById("btn-lb-zoom-reset")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.lightboxScale = 1;
      this.applyLightboxSvgScale();
    });
    document.getElementById("btn-lb-zoom-in")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.lightboxScale = Math.min(4, +(this.lightboxScale + 0.2).toFixed(2));
      this.applyLightboxSvgScale();
    });
    document.getElementById("btn-lb-download-svg")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const svgMarkup = this.lightboxSvgMarkup;
      if (!svgMarkup) return;
      const btn = e.currentTarget as HTMLButtonElement | null;
      if (btn?.disabled) return;
      if (btn) btn.disabled = true;
      try {
        const outputPath = await save({
          defaultPath: "mermaid-diagram.svg",
          filters: [{ name: "SVG", extensions: ["svg"] }],
        });
        if (!outputPath) return;
        const svgContent = /<svg\b[^>]*\bxmlns\s*=/i.test(svgMarkup)
          ? svgMarkup
          : svgMarkup.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
        await invoke("export_svg", { outputPath, svgContent });
      } catch (err) {
        await message(t("dialog.saveFail", { err: String(err) }), {
          title: t("export.failTitle"),
          kind: "error",
        });
      } finally {
        if (btn) btn.disabled = false;
      }
    });
    document.getElementById("btn-lb-download-png")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const svgMarkup = this.lightboxSvgMarkup;
      if (!svgMarkup) return;
      const btn = e.currentTarget as HTMLButtonElement | null;
      if (btn?.disabled) return;
      if (btn) btn.disabled = true;
      const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      const targetWidth = Math.max(
        480,
        Math.min(2400, Math.round(this.lightboxBaseWidth * this.lightboxScale) + 48)
      );
      try {
        const outputPath = await save({
          defaultPath: "mermaid-diagram.png",
          filters: [{ name: "PNG", extensions: ["png"] }],
        });
        if (!outputPath) return;
        const stylesCss = `
          html, body { margin: 0 !important; padding: 0 !important; min-height: 0 !important; height: auto !important; }
          main.markdown-body { max-width: none !important; width: 100% !important; margin: 0 !important; padding: 24px !important; box-sizing: border-box !important; }
          .lm-mermaid-export { width: 100%; display: block; margin: 0; padding: 0; }
          .lm-mermaid-export svg { width: 100% !important; max-width: none !important; height: auto !important; display: block !important; }
        `;
        await invoke("export_png", {
          outputPath,
          payload: {
            title: "mermaid-diagram",
            bodyHtml: `<div class="lm-mermaid-export">${svgMarkup}</div>`,
            stylesCss,
            theme,
            docPath: null,
            inlineImages: true,
          },
          options: {
            widthPx: targetWidth,
            scale: 2,
          },
        });
      } catch (err) {
        await message(t("export.pngFail", { err: String(err) }), {
          title: t("export.failTitle"),
          kind: "error",
        });
      } finally {
        if (btn) btn.disabled = false;
      }
    });
    document.getElementById("btn-lb-close")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeLightbox();
    });
  }
}
