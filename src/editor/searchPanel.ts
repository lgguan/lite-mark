import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView, Panel } from "@codemirror/view";
import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  searchPanelOpen,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import { t } from "../i18n";

export const setSearchReplaceVisibleEffect = StateEffect.define<boolean>();

const HISTORY_STORAGE_KEY = "litemark:searchHistory:v1";
const MAX_HISTORY_ITEMS = 15;

const REGEX_ICON_SVG = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="4.2" cy="11.5" r="1.15" fill="currentColor" stroke="none"/><path d="M10.5 3.6v5.2M8.25 4.9l4.5 2.6M12.75 4.9l-4.5 2.6"/></svg>`;
const WORD_ICON_SVG = `<svg viewBox="0 0 18 16" width="17" height="15" fill="currentColor" aria-hidden="true"><path d="M3.6 5.6C2.3 6.2 1.7 7.1 1.7 8.4v1.8h1.9V8.3h-.9c0-.7.4-1.2 1.1-1.6l-.2-1.1Zm2.9 0C5.2 6.2 4.6 7.1 4.6 8.4v1.8h1.9V8.3h-.9c0-.7.4-1.2 1.1-1.6l-.2-1.1Zm5 4.8c1.3-.6 1.9-1.5 1.9-2.8V5.8h-1.9v1.9h.9c0 .7-.4 1.2-1.1 1.6l.2 1.1Zm2.9 0c1.3-.6 1.9-1.5 1.9-2.8V5.8h-1.9v1.9h.9c0 .7-.4 1.2-1.1 1.6l.2 1.1Z"/></svg>`;
const WRAP_ICON_SVG = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.2 5.4A4.6 4.6 0 1 0 12.6 9"/><path d="M12.6 2.8v2.8H9.8"/></svg>`;
const IN_SEL_ICON_SVG = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3" width="8.5" height="10" rx="1.4" stroke-dasharray="2.1 1.6"/><path d="M2 8h5.5M5.5 6l2 2-2 2"/></svg>`;
const HIGHLIGHT_ICON_SVG = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4.2" width="11" height="7.6" rx="1.6"/></svg>`;
const PREV_ICON_SVG = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 2.5L4 6l3.5 3.5"/></svg>`;
const CHEVRON_DOWN_SVG = `<svg viewBox="0 0 10 10" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 3.6L5 6.5l2.8-2.9"/></svg>`;
const EXPAND_RIGHT_SVG = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.8L7.8 6l-3.3 3.2"/></svg>`;
const EXPAND_DOWN_SVG = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 4.5L6 7.8l3.2-3.3"/></svg>`;
const CLOSE_ICON_SVG = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>`;

export interface SearchMatchStats {
  total: number;
  current: number;
  capped: boolean;
  invalid: boolean;
}

interface SearchHistoryStore {
  find: string[];
  replace: string[];
}

function loadHistory(): SearchHistoryStore {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SearchHistoryStore>;
      return {
        find: Array.isArray(parsed.find)
          ? parsed.find.filter((x): x is string => typeof x === "string").slice(0, MAX_HISTORY_ITEMS)
          : [],
        replace: Array.isArray(parsed.replace)
          ? parsed.replace.filter((x): x is string => typeof x === "string").slice(0, MAX_HISTORY_ITEMS)
          : [],
      };
    }
  } catch {
    // Ignore storage failures
  }
  return { find: [], replace: [] };
}

function pushHistory(kind: "find" | "replace", value: string): SearchHistoryStore {
  const store = loadHistory();
  if (!value) return store;
  const list = [value, ...store[kind].filter((v) => v !== value)].slice(0, MAX_HISTORY_ITEMS);
  store[kind] = list;
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage failures
  }
  return store;
}

/** Mirror the casing style of `matched` onto `replacement` (Sublime Preserve Case). */
export function applyPreserveCase(matched: string, replacement: string): string {
  if (!matched || !replacement) return replacement;
  const hasLetter = /[a-zA-Z]/.test(matched);
  if (!hasLetter) return replacement;
  if (matched === matched.toUpperCase() && matched !== matched.toLowerCase()) {
    return replacement.toUpperCase();
  }
  if (matched === matched.toLowerCase()) {
    return replacement.toLowerCase();
  }
  if (
    matched[0] === matched[0].toUpperCase() &&
    matched[0] !== matched[0].toLowerCase() &&
    matched.slice(1) === matched.slice(1).toLowerCase()
  ) {
    return replacement[0].toUpperCase() + replacement.slice(1).toLowerCase();
  }
  return replacement;
}

/** Expand standard Sublime escape sequences (`\n`, `\t`, `\r`, `\\`) for replace text. */
function unescapeReplaceText(raw: string): string {
  return raw.replace(/\\([nrt\\])/g, (_m, ch: string) => {
    if (ch === "n") return "\n";
    if (ch === "r") return "\r";
    if (ch === "t") return "\t";
    return "\\";
  });
}

/** Count matches for the active query (capped for responsiveness on large files). */
export function countSearchMatches(
  state: EditorState,
  query: SearchQuery,
  limit = 2000
): SearchMatchStats {
  if (!query.search) {
    return { total: 0, current: 0, capped: false, invalid: false };
  }
  if (!query.valid) {
    return { total: 0, current: 0, capped: false, invalid: true };
  }

  let total = 0;
  let current = 0;
  let capped = false;
  const sel = state.selection.main;
  const cursor = query.getCursor(state);
  let next = cursor.next();
  while (!next.done) {
    total += 1;
    if (next.value.from === sel.from && next.value.to === sel.to) {
      current = total;
    } else if (current === 0 && next.value.from >= sel.from && sel.empty) {
      current = total;
    }
    if (total >= limit) {
      capped = true;
      break;
    }
    next = cursor.next();
  }
  return { total, current, capped, invalid: false };
}

/** Open the bottom Sublime-style search panel in either Find or Find & Replace mode. */
export function openSublimeSearch(view: EditorView, withReplace: boolean): void {
  const wasOpen = searchPanelOpen(view.state);
  if (!wasOpen) {
    openSearchPanel(view);
  }
  view.dispatch({ effects: setSearchReplaceVisibleEffect.of(withReplace) });

  // Prefill from single-line selection if user selected text in the editor
  const sel = view.state.selection.main;
  if (!sel.empty && sel.to - sel.from <= 200) {
    const selectedText = view.state.sliceDoc(sel.from, sel.to);
    if (!selectedText.includes("\n") && !selectedText.includes("\r")) {
      const prev = getSearchQuery(view.state);
      if (prev.search !== selectedText) {
        view.dispatch({
          effects: setSearchQuery.of(
            new SearchQuery({
              search: selectedText,
              caseSensitive: prev.caseSensitive,
              regexp: prev.regexp,
              wholeWord: prev.wholeWord,
              replace: prev.replace,
              test: prev.test,
            })
          ),
        });
      }
    }
  }

  window.requestAnimationFrame(() => {
    const panel = view.dom.querySelector<HTMLElement>(".lm-sublime-search");
    if (!panel) return;
    const findInput = panel.querySelector<HTMLInputElement>('input[name="search"]');
    const replaceInput = panel.querySelector<HTMLInputElement>('input[name="replace"]');
    if (withReplace && replaceInput && findInput?.value && !view.state.readOnly) {
      replaceInput.focus();
      replaceInput.select();
    } else if (findInput) {
      findInput.focus();
      findInput.select();
    }
  });
}

function findNextWithoutWrap(view: EditorView, query: SearchQuery): boolean {
  if (!query.valid || !query.search) return false;
  const sel = view.state.selection.main;
  const docLen = view.state.doc.length;
  let start = sel.to;
  const cursor = query.getCursor(view.state, start);
  let next = cursor.next();
  // Avoid stalling on zero-width regex matches (`^`, `$`, `a*`) at the current cursor.
  if (!next.done && next.value.from === sel.from && next.value.to === sel.to) {
    if (sel.to < docLen) {
      start = sel.to + 1;
      next = query.getCursor(view.state, start).next();
    } else {
      return false;
    }
  }
  if (next.done) return false;
  view.dispatch({
    selection: EditorSelection.range(next.value.from, next.value.to),
    effects: EditorView.scrollIntoView(next.value.from, { y: "center" }),
    userEvent: "select.search",
  });
  return true;
}

function findPrevWithoutWrap(view: EditorView, query: SearchQuery): boolean {
  if (!query.valid || !query.search) return false;
  const sel = view.state.selection.main;
  const limit = sel.from;
  const cursor = query.getCursor(view.state, 0, limit);
  let last: { from: number; to: number } | null = null;
  let next = cursor.next();
  while (!next.done) {
    const m = next.value;
    const isSame = m.from === sel.from && m.to === sel.to;
    if (!isSame && (m.to < limit || (m.to === limit && m.from < sel.from))) {
      last = m;
    }
    next = cursor.next();
  }
  if (!last) return false;
  view.dispatch({
    selection: EditorSelection.range(last.from, last.to),
    effects: EditorView.scrollIntoView(last.from, { y: "center" }),
    userEvent: "select.search",
  });
  return true;
}

function runPreserveCaseReplaceNext(view: EditorView, query: SearchQuery, wrap: boolean): boolean {
  if (view.state.readOnly || !query.valid || !query.search) return false;
  const sel = view.state.selection.main;
  const cursor = query.getCursor(view.state, sel.from);
  const first = cursor.next();
  if (!first.done && first.value.from === sel.from && first.value.to === sel.to) {
    const matched = view.state.sliceDoc(sel.from, sel.to);
    const replacement = applyPreserveCase(matched, unescapeReplaceText(query.replace));
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: replacement },
      selection: EditorSelection.cursor(sel.from + replacement.length),
      userEvent: "input.replace",
    });
    if (wrap) findNext(view);
    else findNextWithoutWrap(view, query);
    return true;
  }
  return wrap ? findNext(view) : findNextWithoutWrap(view, query);
}

function runPreserveCaseReplaceAll(view: EditorView, query: SearchQuery): boolean {
  if (view.state.readOnly || !query.valid || !query.search) return false;
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  const rawRepl = unescapeReplaceText(query.replace);
  const cursor = query.getCursor(view.state);
  let next = cursor.next();
  while (!next.done) {
    const matched = view.state.sliceDoc(next.value.from, next.value.to);
    changes.push({
      from: next.value.from,
      to: next.value.to,
      insert: applyPreserveCase(matched, rawRepl),
    });
    next = cursor.next();
  }
  if (changes.length === 0) return false;
  view.dispatch({ changes, userEvent: "input.replace.all" });
  return true;
}

/** Create a Sublime Text-style bottom Find / Replace panel with aligned 2x2 CSS Grid layout. */
export function createSublimeSearchPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);
  let replaceVisible = false;
  let flagRegexp = query.regexp;
  let flagCase = query.caseSensitive;
  let flagWord = query.wholeWord;
  let flagWrap = true;
  let flagInSelection = false;
  let flagPreserveCase = false;
  let flagHighlight = true;
  let selectionScope: { from: number; to: number } | null = null;
  let historyCursor: { kind: "find" | "replace"; idx: number } | null = null;

  const dom = document.createElement("div");
  dom.className = "cm-search lm-sublime-search";
  dom.setAttribute("role", "search");

  // Reusable icon/text toggle builder
  const makeToggle = (
    content: string,
    flag: string,
    title: string,
    isHtml = false
  ): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lm-search-toggle";
    btn.dataset.flag = flag;
    if (isHtml) btn.innerHTML = content;
    else btn.textContent = content;
    btn.title = title;
    return btn;
  };

  // --- Col 0 (Row 1): Dedicated left replace-expander chevron ---
  const btnToggleReplace = document.createElement("button");
  btnToggleReplace.type = "button";
  btnToggleReplace.className = "lm-search-expander";
  btnToggleReplace.dataset.flag = "toggle-replace";
  btnToggleReplace.title = t("search.toggleReplaceTip");
  btnToggleReplace.innerHTML = EXPAND_RIGHT_SVG;

  // --- Row 1 (Find) ---
  const findToggles = document.createElement("div");
  findToggles.className = "lm-search-toggles";
  const btnRegex = makeToggle(REGEX_ICON_SVG, "regexp", t("search.regexTip"), true);
  const btnCase = makeToggle("Aa", "case", t("search.caseTip"));
  const btnWord = makeToggle(WORD_ICON_SVG, "word", t("search.wordTip"), true);
  const btnWrap = makeToggle(WRAP_ICON_SVG, "wrap", t("search.wrapTip"), true);
  const btnInSel = makeToggle(IN_SEL_ICON_SVG, "in-selection", t("search.inSelectionTip"), true);
  findToggles.append(btnRegex, btnCase, btnWord, btnWrap, btnInSel);

  const findLabel = document.createElement("span");
  findLabel.className = "lm-search-label";
  findLabel.textContent = t("search.findLabel");

  const findInputWrap = document.createElement("div");
  findInputWrap.className = "lm-search-input-wrap";

  const findInput = document.createElement("input");
  findInput.type = "text";
  findInput.name = "search";
  findInput.className = "lm-search-input";
  findInput.setAttribute("main-field", "true");
  findInput.placeholder = t("search.findPlaceholder");
  findInput.value = query.search;

  const countBadge = document.createElement("span");
  countBadge.className = "lm-search-count";

  const btnFindHistory = document.createElement("button");
  btnFindHistory.type = "button";
  btnFindHistory.className = "lm-search-hist-btn";
  btnFindHistory.title = t("search.historyTip");
  btnFindHistory.innerHTML = CHEVRON_DOWN_SVG;

  findInputWrap.append(findInput, countBadge, btnFindHistory);

  // Col 1 button cell on Row 1: compact split [ ‹ | Find ]
  const findNavPair = document.createElement("div");
  findNavPair.className = "lm-search-btn-pair";

  const btnPrev = document.createElement("button");
  btnPrev.type = "button";
  btnPrev.className = "lm-search-btn lm-search-btn-prev";
  btnPrev.dataset.action = "prev";
  btnPrev.innerHTML = PREV_ICON_SVG;
  btnPrev.title = t("search.prevTip");
  btnPrev.setAttribute("aria-label", t("search.prev"));

  const btnNext = document.createElement("button");
  btnNext.type = "button";
  btnNext.className = "lm-search-btn lm-search-btn-next";
  btnNext.dataset.action = "next";
  btnNext.textContent = t("search.next");
  btnNext.title = t("search.nextTip");

  findNavPair.append(btnPrev, btnNext);

  // Col 2 button cell on Row 1: shows "Find All" in Find-only mode, "Replace" in Replace mode
  const btnRow1Col2FindAll = document.createElement("button");
  btnRow1Col2FindAll.type = "button";
  btnRow1Col2FindAll.className = "lm-search-btn lm-search-col2-btn";
  btnRow1Col2FindAll.dataset.action = "find-all";
  btnRow1Col2FindAll.textContent = t("search.findAll");
  btnRow1Col2FindAll.title = t("search.findAllTip");

  const btnReplace = document.createElement("button");
  btnReplace.type = "button";
  btnReplace.className = "lm-search-btn lm-search-col2-btn hidden";
  btnReplace.dataset.action = "replace";
  btnReplace.textContent = t("search.replace");
  btnReplace.title = t("search.replaceTip");

  const row1Col2Wrap = document.createElement("div");
  row1Col2Wrap.className = "lm-search-col-cell";
  row1Col2Wrap.append(btnRow1Col2FindAll, btnReplace);

  const btnClose = document.createElement("button");
  btnClose.type = "button";
  btnClose.className = "lm-search-close";
  btnClose.dataset.action = "close";
  btnClose.innerHTML = CLOSE_ICON_SVG;
  btnClose.title = t("search.closeTip");

  // --- Row 2 (Replace) — exact same 7 grid columns ---
  const row2ExpanderSpacer = document.createElement("span");
  row2ExpanderSpacer.className = "lm-search-expander-spacer lm-search-row2";

  const replaceToggles = document.createElement("div");
  replaceToggles.className = "lm-search-toggles lm-search-row2";
  const btnPreserveCase = makeToggle("AB", "preserve-case", t("search.preserveCaseTip"));
  const spacer1 = document.createElement("span");
  spacer1.className = "lm-search-toggle-spacer";
  const spacer2 = document.createElement("span");
  spacer2.className = "lm-search-toggle-spacer";
  const btnHighlight = makeToggle(HIGHLIGHT_ICON_SVG, "highlight", t("search.highlightTip"), true);
  const spacer3 = document.createElement("span");
  spacer3.className = "lm-search-toggle-spacer";
  replaceToggles.append(btnPreserveCase, spacer1, spacer2, btnHighlight, spacer3);

  const replaceLabel = document.createElement("span");
  replaceLabel.className = "lm-search-label lm-search-row2";
  replaceLabel.textContent = t("search.replaceLabel");

  const replaceInputWrap = document.createElement("div");
  replaceInputWrap.className = "lm-search-input-wrap lm-search-row2";

  const replaceInput = document.createElement("input");
  replaceInput.type = "text";
  replaceInput.name = "replace";
  replaceInput.className = "lm-search-input";
  replaceInput.placeholder = t("search.replacePlaceholder");
  replaceInput.value = query.replace;

  const btnReplaceHistory = document.createElement("button");
  btnReplaceHistory.type = "button";
  btnReplaceHistory.className = "lm-search-hist-btn";
  btnReplaceHistory.title = t("search.historyTip");
  btnReplaceHistory.innerHTML = CHEVRON_DOWN_SVG;

  replaceInputWrap.append(replaceInput, btnReplaceHistory);

  const btnRow2FindAll = document.createElement("button");
  btnRow2FindAll.type = "button";
  btnRow2FindAll.className = "lm-search-btn lm-search-row2";
  btnRow2FindAll.dataset.action = "find-all";
  btnRow2FindAll.textContent = t("search.findAll");
  btnRow2FindAll.title = t("search.findAllTip");

  const btnReplaceAll = document.createElement("button");
  btnReplaceAll.type = "button";
  btnReplaceAll.className = "lm-search-btn lm-search-row2";
  btnReplaceAll.dataset.action = "replace-all";
  btnReplaceAll.textContent = t("search.replaceAll");
  btnReplaceAll.title = t("search.replaceAllTip");

  const row2CloseSpacer = document.createElement("span");
  row2CloseSpacer.className = "lm-search-close-spacer lm-search-row2";

  // History popup menu (opens upward above active input)
  const historyMenu = document.createElement("div");
  historyMenu.className = "lm-search-history-menu hidden";
  let historyOpenKind: "find" | "replace" | null = null;

  const closeHistoryMenu = () => {
    historyOpenKind = null;
    historyMenu.classList.add("hidden");
  };

  const openHistoryMenu = (kind: "find" | "replace", anchorWrap: HTMLElement) => {
    if (historyOpenKind === kind) {
      closeHistoryMenu();
      return;
    }
    const items = loadHistory()[kind];
    historyMenu.innerHTML = "";
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "lm-search-history-empty";
      empty.textContent = t("search.historyEmpty");
      historyMenu.appendChild(empty);
    } else {
      for (const entry of items) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "lm-search-history-item";
        btn.textContent = entry;
        btn.addEventListener("mousedown", (e) => {
          e.preventDefault();
          if (kind === "find") {
            findInput.value = entry;
            commitQuery();
            findInput.focus();
          } else {
            replaceInput.value = entry;
            commitQuery();
            replaceInput.focus();
          }
          closeHistoryMenu();
        });
        historyMenu.appendChild(btn);
      }
    }
    const panelRect = dom.getBoundingClientRect();
    const wrapRect = anchorWrap.getBoundingClientRect();
    historyMenu.style.left = `${Math.round(wrapRect.left - panelRect.left)}px`;
    historyMenu.style.width = `${Math.round(wrapRect.width)}px`;
    historyMenu.style.bottom = `${Math.round(panelRect.bottom - wrapRect.top + 4)}px`;
    historyMenu.classList.remove("hidden");
    historyOpenKind = kind;
  };

  dom.append(
    btnToggleReplace,
    findToggles,
    findLabel,
    findInputWrap,
    findNavPair,
    row1Col2Wrap,
    btnClose,
    row2ExpanderSpacer,
    replaceToggles,
    replaceLabel,
    replaceInputWrap,
    btnRow2FindAll,
    btnReplaceAll,
    row2CloseSpacer,
    historyMenu
  );

  const row2Els = [
    row2ExpanderSpacer,
    replaceToggles,
    replaceLabel,
    replaceInputWrap,
    btnRow2FindAll,
    btnReplaceAll,
    row2CloseSpacer,
  ];

  const buildQuery = (): SearchQuery => {
    const activeInSel = flagInSelection && selectionScope !== null;
    return new SearchQuery({
      search: findInput.value,
      caseSensitive: flagCase,
      regexp: flagRegexp,
      wholeWord: flagWord,
      replace: replaceInput.value,
      test: activeInSel
        ? (_m, _s, from, to) =>
            selectionScope !== null && from >= selectionScope.from && to <= selectionScope.to
        : undefined,
    });
  };

  let queryVersion = 0;

  const commitQuery = () => {
    queryVersion += 1;
    const nextQuery = buildQuery();
    if (!nextQuery.eq(query) || nextQuery.test !== query.test) {
      query = nextQuery;
      view.dispatch({ effects: setSearchQuery.of(nextQuery) });
    }
    syncCountAndState();
  };

  const syncToggleButtons = () => {
    const setBtn = (btn: HTMLButtonElement, active: boolean) => {
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    };
    setBtn(btnRegex, flagRegexp);
    setBtn(btnCase, flagCase);
    setBtn(btnWord, flagWord);
    setBtn(btnWrap, flagWrap);
    setBtn(btnInSel, flagInSelection);
    setBtn(btnPreserveCase, flagPreserveCase);
    setBtn(btnHighlight, flagHighlight);
    view.dom.classList.toggle("lm-search-no-highlight", !flagHighlight);
  };

  const syncReplaceVisibility = () => {
    const readOnly = view.state.readOnly;
    const show = replaceVisible && !readOnly;
    dom.classList.toggle("has-replace", show);
    for (const el of row2Els) {
      el.classList.toggle("hidden", !show);
    }
    btnRow1Col2FindAll.classList.toggle("hidden", show);
    btnReplace.classList.toggle("hidden", !show);
    btnToggleReplace.innerHTML = show ? EXPAND_DOWN_SVG : EXPAND_RIGHT_SVG;
    btnToggleReplace.setAttribute("aria-expanded", String(show));
    btnToggleReplace.disabled = readOnly;
    replaceInput.disabled = readOnly;
    btnReplace.disabled = readOnly;
    btnReplaceAll.disabled = readOnly;
  };

  const syncCountAndState = () => {
    const stats = countSearchMatches(view.state, query);
    findInputWrap.classList.toggle("is-invalid", stats.invalid);
    findInputWrap.classList.toggle(
      "is-empty-match",
      !stats.invalid && Boolean(query.search) && stats.total === 0
    );

    if (!query.search) {
      countBadge.textContent = "";
    } else if (stats.invalid) {
      countBadge.textContent = t("search.invalidRegex");
    } else if (stats.total === 0) {
      countBadge.textContent = t("search.noMatches");
    } else {
      const totalLabel = stats.capped ? `${stats.total}+` : String(stats.total);
      countBadge.textContent = stats.current > 0 ? `${stats.current} / ${totalLabel}` : totalLabel;
    }
  };

  const runFindNext = () => {
    pushHistory("find", findInput.value);
    commitQuery();
    if (flagWrap) findNext(view);
    else findNextWithoutWrap(view, query);
    syncCountAndState();
  };

  const runFindPrev = () => {
    pushHistory("find", findInput.value);
    commitQuery();
    if (flagWrap) findPrevious(view);
    else findPrevWithoutWrap(view, query);
    syncCountAndState();
  };

  const runFindAll = () => {
    pushHistory("find", findInput.value);
    commitQuery();
    selectMatches(view);
    view.focus();
  };

  const runReplaceOne = () => {
    if (view.state.readOnly) return;
    pushHistory("find", findInput.value);
    pushHistory("replace", replaceInput.value);
    commitQuery();
    if (flagPreserveCase && !flagRegexp) {
      runPreserveCaseReplaceNext(view, query, flagWrap);
    } else if (!flagWrap) {
      const sel = view.state.selection.main;
      const cur = query.getCursor(view.state, sel.from).next();
      if (!cur.done && cur.value.from === sel.from && cur.value.to === sel.to) {
        let replacement = unescapeReplaceText(query.replace);
        if (flagRegexp && query.search) {
          const matchArr = (cur.value as { match?: RegExpExecArray }).match;
          if (matchArr) {
            replacement = replacement.replace(/\$([$&1-9])/g, (_all, tok: string) => {
              if (tok === "$") return "$";
              if (tok === "&") return matchArr[0] ?? "";
              const idx = Number(tok);
              return matchArr[idx] ?? "";
            });
          } else {
            try {
              const re = new RegExp(query.search, flagCase ? "u" : "iu");
              const matchedText = view.state.doc.sliceString(sel.from, sel.to);
              replacement = matchedText.replace(re, replacement);
            } catch {
              // Fall back to unescaped replacement on invalid regex
            }
          }
        }
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: replacement },
          selection: EditorSelection.cursor(sel.from + replacement.length),
          userEvent: "input.replace",
        });
        findNextWithoutWrap(view, query);
      } else {
        findNextWithoutWrap(view, query);
      }
    } else {
      replaceNext(view);
    }
    syncCountAndState();
  };

  const runReplaceAll = () => {
    if (view.state.readOnly) return;
    pushHistory("find", findInput.value);
    pushHistory("replace", replaceInput.value);
    commitQuery();
    if (flagPreserveCase && !flagRegexp) {
      runPreserveCaseReplaceAll(view, query);
    } else {
      replaceAll(view);
    }
    syncCountAndState();
  };

  const toggleReplaceRow = () => {
    if (view.state.readOnly) return;
    replaceVisible = !replaceVisible;
    syncReplaceVisibility();
    if (replaceVisible) {
      replaceInput.focus();
      replaceInput.select();
    } else {
      findInput.focus();
    }
  };

  btnRegex.addEventListener("click", () => {
    flagRegexp = !flagRegexp;
    syncToggleButtons();
    commitQuery();
    findInput.focus();
  });
  btnCase.addEventListener("click", () => {
    flagCase = !flagCase;
    syncToggleButtons();
    commitQuery();
    findInput.focus();
  });
  btnWord.addEventListener("click", () => {
    flagWord = !flagWord;
    syncToggleButtons();
    commitQuery();
    findInput.focus();
  });
  btnWrap.addEventListener("click", () => {
    flagWrap = !flagWrap;
    syncToggleButtons();
    findInput.focus();
  });
  btnInSel.addEventListener("click", () => {
    if (!flagInSelection) {
      const sel = view.state.selection.main;
      if (sel.empty) {
        selectionScope = null;
        flagInSelection = false;
      } else {
        selectionScope = { from: sel.from, to: sel.to };
        flagInSelection = true;
      }
    } else {
      flagInSelection = false;
      selectionScope = null;
    }
    syncToggleButtons();
    commitQuery();
    findInput.focus();
  });
  btnPreserveCase.addEventListener("click", () => {
    flagPreserveCase = !flagPreserveCase;
    syncToggleButtons();
    replaceInput.focus();
  });
  btnHighlight.addEventListener("click", () => {
    flagHighlight = !flagHighlight;
    syncToggleButtons();
    findInput.focus();
  });
  btnToggleReplace.addEventListener("click", toggleReplaceRow);

  btnFindHistory.addEventListener("click", (e) => {
    e.stopPropagation();
    openHistoryMenu("find", findInputWrap);
  });
  btnReplaceHistory.addEventListener("click", (e) => {
    e.stopPropagation();
    openHistoryMenu("replace", replaceInputWrap);
  });

  findInput.addEventListener("input", () => {
    historyCursor = null;
    commitQuery();
  });
  replaceInput.addEventListener("input", () => {
    historyCursor = null;
    commitQuery();
  });

  btnPrev.addEventListener("click", runFindPrev);
  btnNext.addEventListener("click", runFindNext);
  btnRow1Col2FindAll.addEventListener("click", runFindAll);
  btnRow2FindAll.addEventListener("click", runFindAll);
  btnReplace.addEventListener("click", runReplaceOne);
  btnReplaceAll.addEventListener("click", runReplaceAll);
  btnClose.addEventListener("click", () => {
    closeHistoryMenu();
    closeSearchPanel(view);
    view.focus();
  });

  const cycleInputHistory = (kind: "find" | "replace", dir: -1 | 1, input: HTMLInputElement) => {
    const items = loadHistory()[kind];
    if (items.length === 0) return;
    if (!historyCursor || historyCursor.kind !== kind) {
      historyCursor = { kind, idx: dir < 0 ? 0 : items.length - 1 };
    } else {
      historyCursor.idx = (historyCursor.idx + (dir < 0 ? 1 : -1) + items.length) % items.length;
    }
    input.value = items[historyCursor.idx];
    input.select();
    commitQuery();
  };

  dom.addEventListener("mousedown", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target?.closest(".lm-search-history-menu") && !target?.closest(".lm-search-hist-btn")) {
      closeHistoryMenu();
    }
  });

  dom.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (historyOpenKind) {
        closeHistoryMenu();
        return;
      }
      closeSearchPanel(view);
      view.focus();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const lower = e.key.toLowerCase();
      if (lower === "r") {
        e.preventDefault();
        btnRegex.click();
        return;
      }
      if (lower === "c") {
        e.preventDefault();
        btnCase.click();
        return;
      }
      if (lower === "w") {
        e.preventDefault();
        btnWord.click();
        return;
      }
      if (lower === "a" && replaceVisible) {
        e.preventDefault();
        btnPreserveCase.click();
        return;
      }
    }
    if (e.key === "F3") {
      e.preventDefault();
      if (e.shiftKey) runFindPrev();
      else runFindNext();
      return;
    }
    if ((e.target === findInput || e.target === replaceInput) && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const kind = e.target === findInput ? "find" : "replace";
      cycleInputHistory(kind, e.key === "ArrowUp" ? -1 : 1, e.target as HTMLInputElement);
      return;
    }
    if (e.target === findInput && e.key === "Enter") {
      e.preventDefault();
      if (e.altKey) {
        runFindAll();
      } else if (e.shiftKey) {
        runFindPrev();
      } else {
        runFindNext();
      }
      return;
    }
    if (e.target === replaceInput && e.key === "Enter") {
      e.preventDefault();
      if (e.ctrlKey && e.altKey) {
        runReplaceAll();
      } else {
        runReplaceOne();
      }
    }
  });

  syncToggleButtons();
  syncReplaceVisibility();
  syncCountAndState();

  return {
    dom,
    top: false,
    update(update) {
      let queryChanged = false;
      let scopeMapped = false;
      for (const tr of update.transactions) {
        if (tr.docChanged && selectionScope) {
          const nextFrom = tr.changes.mapPos(selectionScope.from, -1);
          const nextTo = tr.changes.mapPos(selectionScope.to, 1);
          selectionScope = { from: nextFrom, to: Math.max(nextFrom, nextTo) };
          scopeMapped = true;
        }
        for (const eff of tr.effects) {
          if (eff.is(setSearchQuery)) {
            query = eff.value;
            flagRegexp = query.regexp;
            flagCase = query.caseSensitive;
            flagWord = query.wholeWord;
            if (findInput.value !== query.search) findInput.value = query.search;
            if (replaceInput.value !== query.replace) replaceInput.value = query.replace;
            syncToggleButtons();
            queryChanged = true;
          } else if (eff.is(setSearchReplaceVisibleEffect)) {
            replaceVisible = eff.value;
            syncReplaceVisibility();
          }
        }
      }
      if (scopeMapped && flagInSelection && !queryChanged) {
        const expectedVersion = queryVersion;
        const refreshed = buildQuery();
        query = refreshed;
        queueMicrotask(() => {
          if (dom.isConnected && flagInSelection && queryVersion === expectedVersion) {
            view.dispatch({ effects: setSearchQuery.of(refreshed) });
          }
        });
      }
      if (update.startState.readOnly !== update.state.readOnly) {
        syncReplaceVisibility();
      }
      if (queryChanged || update.docChanged || update.selectionSet) {
        syncCountAndState();
      }
    },
    destroy() {
      view.dom.classList.remove("lm-search-no-highlight");
    },
    mount() {
      findInput.focus();
      findInput.select();
    },
  };
}
