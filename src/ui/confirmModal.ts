import { t } from "../i18n";

export type SaveConfirmChoice = "save" | "discard" | "cancel";

let activeConfirm: Promise<void> | null = null;

/**
 * Three-choice confirmation modal (Save / Discard / Cancel) so Escape or closing the dialog
 * safely cancels without discarding unsaved user edits.
 */
export function showSaveConfirmModal(opts: {
  messageText: string;
  saveLabel: string;
  discardLabel?: string;
  cancelLabel?: string;
}): Promise<SaveConfirmChoice> {
  const run = (): Promise<SaveConfirmChoice> => {
    const overlay = document.getElementById("confirm-modal");
    const msgEl = document.getElementById("confirm-modal-msg");
    const btnSave = document.getElementById("btn-confirm-save") as HTMLButtonElement | null;
    const btnDiscard = document.getElementById("btn-confirm-discard") as HTMLButtonElement | null;
    const btnCancel = document.getElementById("btn-confirm-cancel") as HTMLButtonElement | null;

    if (!overlay || !msgEl || !btnSave || !btnDiscard || !btnCancel) {
      return Promise.resolve("cancel");
    }

    overlay.style.zIndex = "250";
    msgEl.textContent = opts.messageText;
    btnSave.textContent = opts.saveLabel;
    btnDiscard.textContent = opts.discardLabel ?? t("dialog.discard");
    btnCancel.textContent = opts.cancelLabel ?? t("export.cancel");
    overlay.classList.remove("hidden");

    return new Promise<SaveConfirmChoice>((resolve) => {
      let settled = false;
      const finish = (choice: SaveConfirmChoice) => {
        if (settled) return;
        settled = true;
        overlay.classList.add("hidden");
        btnSave.removeEventListener("click", onSave);
        btnDiscard.removeEventListener("click", onDiscard);
        btnCancel.removeEventListener("click", onCancel);
        overlay.removeEventListener("click", onBackdrop);
        window.removeEventListener("keydown", onKeydown, true);
        resolve(choice);
      };

      const onSave = () => finish("save");
      const onDiscard = () => finish("discard");
      const onCancel = () => finish("cancel");
      const onBackdrop = (e: MouseEvent) => {
        if (e.target === overlay) finish("cancel");
      };
      const onKeydown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish("cancel");
        }
      };

      btnSave.addEventListener("click", onSave);
      btnDiscard.addEventListener("click", onDiscard);
      btnCancel.addEventListener("click", onCancel);
      overlay.addEventListener("click", onBackdrop);
      window.addEventListener("keydown", onKeydown, true);
      btnSave.focus();
    });
  };

  const prev = activeConfirm;
  const result = prev ? prev.then(run, run) : run();
  const tail = result.then(
    () => {
      if (activeConfirm === tail) activeConfirm = null;
    },
    () => {
      if (activeConfirm === tail) activeConfirm = null;
    }
  );
  activeConfirm = tail;
  return result;
}
