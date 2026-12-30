import { EditorView } from "@codemirror/view";

interface LineAnchor {
  line: number;
  top: number;
}

export class ScrollSynchronizer {
  private editorView: EditorView;
  private previewPane: HTMLElement;
  private previewContent: HTMLElement;
  private enabled = true;
  private lockSource: "editor" | "preview" | null = null;
  private lockTimer: number | null = null;
  private suppressedUntil = 0;
  private cachedAnchors: LineAnchor[] | null = null;
  private cachedDocLines = -1;

  constructor(
    editorView: EditorView,
    previewPane: HTMLElement,
    previewContent: HTMLElement
  ) {
    this.editorView = editorView;
    this.previewPane = previewPane;
    this.previewContent = previewContent;
    this.bindEvents();
  }

  public invalidateAnchors(): void {
    this.cachedAnchors = null;
  }

  public setEnabled(val: boolean): void {
    this.enabled = val;
  }

  public suppressBriefly(ms = 450): void {
    this.suppressedUntil = Date.now() + ms;
  }

  private lockBriefly(source: "editor" | "preview"): void {
    this.lockSource = source;
    if (this.lockTimer !== null) {
      window.clearTimeout(this.lockTimer);
    }
    this.lockTimer = window.setTimeout(() => {
      this.lockSource = null;
      this.lockTimer = null;
    }, 90);
  }

  private collectAnchors(): LineAnchor[] {
    const totalLines = Math.max(1, this.editorView.state.doc.lines - 1);
    if (this.cachedAnchors && this.cachedDocLines === totalLines) {
      return this.cachedAnchors;
    }

    const paneRect = this.previewPane.getBoundingClientRect();
    const scrollTop = this.previewPane.scrollTop;
    const maxScroll = Math.max(0, this.previewPane.scrollHeight - this.previewPane.clientHeight);
    const elements = this.previewContent.querySelectorAll<HTMLElement>("[data-line-start]");
    const anchors: LineAnchor[] = [{ line: 0, top: 0 }];

    elements.forEach((el) => {
      const lineStr = el.getAttribute("data-line-start");
      if (!lineStr) return;
      const line = parseInt(lineStr, 10);
      if (Number.isNaN(line)) return;
      const prev = anchors[anchors.length - 1];
      if (line <= prev.line) return;
      const closedDetails = el.closest("details:not([open])");
      if (closedDetails && closedDetails !== el) return;
      const rect = el.getBoundingClientRect();
      const top = Math.min(maxScroll, Math.max(0, rect.top - paneRect.top + scrollTop));
      if (top >= prev.top) {
        anchors.push({ line, top });
      }
    });

    const last = anchors[anchors.length - 1];
    if (last.line < totalLines || last.top < maxScroll) {
      anchors.push({ line: totalLines, top: maxScroll });
    }
    this.cachedAnchors = anchors;
    this.cachedDocLines = totalLines;
    return anchors;
  }

  public syncFromEditor(): void {
    if (!this.enabled || this.lockSource === "preview" || Date.now() < this.suppressedUntil) return;
    const scroller = this.editorView.scrollDOM;
    if (scroller.clientHeight === 0 || this.previewPane.clientHeight === 0) return;

    this.lockBriefly("editor");

    const topBlock = this.editorView.lineBlockAtHeight(scroller.scrollTop);
    const topLine = this.editorView.state.doc.lineAt(topBlock.from).number - 1;
    const anchors = this.collectAnchors();
    const last = anchors[anchors.length - 1];

    let targetTop = 0;
    if (topLine >= last.line) {
      targetTop = last.top;
    } else {
      for (let i = 0; i < anchors.length - 1; i++) {
        const a = anchors[i];
        const b = anchors[i + 1];
        if (topLine >= a.line && topLine <= b.line) {
          const span = Math.max(1, b.line - a.line);
          const ratio = (topLine - a.line) / span;
          targetTop = a.top + ratio * (b.top - a.top);
          break;
        }
      }
    }

    this.previewPane.scrollTop = targetTop;
  }

  public syncFromPreview(): void {
    if (!this.enabled || this.lockSource === "editor" || Date.now() < this.suppressedUntil) return;
    const scroller = this.editorView.scrollDOM;
    if (scroller.clientHeight === 0 || this.previewPane.clientHeight === 0) return;

    this.lockBriefly("preview");

    const scrollTop = this.previewPane.scrollTop;
    const anchors = this.collectAnchors();
    const last = anchors[anchors.length - 1];

    let targetLine = 0;
    if (scrollTop >= last.top) {
      targetLine = last.line;
    } else {
      for (let i = 0; i < anchors.length - 1; i++) {
        const a = anchors[i];
        const b = anchors[i + 1];
        if (scrollTop >= a.top && scrollTop <= b.top) {
          const span = Math.max(1, b.top - a.top);
          const ratio = (scrollTop - a.top) / span;
          targetLine = a.line + ratio * (b.line - a.line);
          break;
        }
      }
    }

    const lineNum = Math.max(
      1,
      Math.min(Math.round(targetLine) + 1, this.editorView.state.doc.lines)
    );
    const lineObj = this.editorView.state.doc.line(lineNum);
    const block = this.editorView.lineBlockAt(lineObj.from);
    scroller.scrollTop = block.top;
  }

  private bindEvents(): void {
    this.editorView.scrollDOM.addEventListener(
      "scroll",
      () => {
        this.syncFromEditor();
      },
      { passive: true }
    );

    this.previewPane.addEventListener(
      "scroll",
      () => {
        this.syncFromPreview();
      },
      { passive: true }
    );

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => this.invalidateAnchors());
      ro.observe(this.previewContent);
      ro.observe(this.previewPane);
    }
    this.previewContent.addEventListener("toggle", () => this.invalidateAnchors(), true);
    this.previewContent.addEventListener("load", () => this.invalidateAnchors(), true);
  }
}
