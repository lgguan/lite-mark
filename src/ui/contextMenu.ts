export type ContextMenuEntry =
  | {
      separator: true;
    }
  | {
      label: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void | Promise<void>;
    };

/** Reusable floating context menu positioned near pointer coordinates and clamped to the viewport. */
export class ContextMenuController {
  private el: HTMLDivElement;
  private activeItems: HTMLButtonElement[] = [];

  constructor(private root: HTMLElement = document.body) {
    this.el = document.createElement("div");
    this.el.className = "lm-context-menu hidden";
    this.el.setAttribute("role", "menu");
    this.root.appendChild(this.el);

    document.addEventListener("mousedown", (e) => {
      if (!this.el.classList.contains("hidden") && !this.el.contains(e.target as Node)) {
        this.close();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (this.el.classList.contains("hidden")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        this.moveFocus(e.key === "ArrowDown" ? 1 : -1);
      }
    });
    window.addEventListener("resize", () => this.close());
    window.addEventListener("blur", () => this.close());
  }

  public isOpen(): boolean {
    return !this.el.classList.contains("hidden");
  }

  public close(): void {
    this.el.classList.add("hidden");
    this.el.innerHTML = "";
    this.activeItems = [];
  }

  public show(clientX: number, clientY: number, entries: ContextMenuEntry[]): void {
    this.el.innerHTML = "";
    this.activeItems = [];

    for (const entry of entries) {
      if ("separator" in entry) {
        const sep = document.createElement("div");
        sep.className = "lm-context-sep";
        this.el.appendChild(sep);
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `lm-context-item${entry.danger ? " danger" : ""}`;
      btn.setAttribute("role", "menuitem");
      btn.textContent = entry.label;
      if (entry.disabled) {
        btn.disabled = true;
      } else {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.close();
          void entry.onSelect();
        });
        this.activeItems.push(btn);
      }
      this.el.appendChild(btn);
    }

    this.el.style.left = `${clientX}px`;
    this.el.style.top = `${clientY}px`;
    this.el.classList.remove("hidden");

    const rect = this.el.getBoundingClientRect();
    const maxX = Math.max(4, window.innerWidth - rect.width - 6);
    const maxY = Math.max(4, window.innerHeight - rect.height - 6);
    this.el.style.left = `${Math.min(Math.max(4, clientX), maxX)}px`;
    this.el.style.top = `${Math.min(Math.max(4, clientY), maxY)}px`;
  }

  private moveFocus(delta: number): void {
    if (this.activeItems.length === 0) return;
    const currentIdx = this.activeItems.findIndex((btn) => btn === document.activeElement);
    const nextIdx =
      currentIdx === -1
        ? delta > 0
          ? 0
          : this.activeItems.length - 1
        : (currentIdx + delta + this.activeItems.length) % this.activeItems.length;
    this.activeItems[nextIdx]?.focus();
  }
}
