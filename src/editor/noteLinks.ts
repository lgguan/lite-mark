import {
  FenceState,
  INLINE_TAG_REGEX,
  findFrontmatterEndIndex,
  isFenceClose,
  isValidInlineTagName,
  maskInlineCodeSpans,
  matchFenceOpen,
} from "./fenceUtils";

export interface ParsedWikiLink {
  target: string;
  alias: string;
  anchor: string | null;
}

const NOTE_EXTENSIONS = [".md", ".markdown", ".mdown", ".txt"];

/** Normalize slashes and strip leading `./` when comparing paths. */
function normalizePath(value: string): string {
  return value.replace(/\\/g, "/");
}

function splitDir(filePath: string): string {
  const norm = normalizePath(filePath);
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}

function basenameOf(filePath: string): string {
  const norm = normalizePath(filePath);
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function stripNoteExtension(fileName: string): string {
  const lower = fileName.toLowerCase();
  for (const ext of NOTE_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return fileName.slice(0, fileName.length - ext.length);
    }
  }
  return fileName;
}

function resolveRelativePath(baseDir: string, relPath: string): string {
  const normBase = normalizePath(baseDir);
  const driveMatch = /^([a-zA-Z]:)(.*)$/.exec(normBase);
  const prefix = driveMatch ? driveMatch[1] : normBase.startsWith("/") ? "/" : "";
  const baseBody = driveMatch ? driveMatch[2] : normBase;
  const parts = baseBody.split("/").filter(Boolean);

  for (const segment of normalizePath(relPath).split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length > 0) parts.pop();
    } else {
      parts.push(segment);
    }
  }

  return prefix ? `${prefix}/${parts.join("/")}` : parts.join("/");
}

/**
 * Split a link target into its file path part and optional heading anchor.
 * Preserves pure anchor links (`#section` -> `{ pathPart: "", anchor: "section" }`).
 */
export function splitLinkTargetAndAnchor(rawTarget: string): {
  pathPart: string;
  anchor: string | null;
} {
  const trimmed = rawTarget.trim();
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx === -1) {
    return { pathPart: trimmed, anchor: null };
  }
  const pathPart = trimmed.slice(0, hashIdx).trim();
  const anchorRaw = trimmed.slice(hashIdx + 1).trim();
  let anchor: string | null = anchorRaw || null;
  if (anchor) {
    try {
      anchor = decodeURIComponent(anchor);
    } catch {
      // Keep raw anchor if malformed percent encoding
    }
  }
  return { pathPart, anchor };
}

/**
 * Parse the inside of `[[...]]`, supporting `[[note]]`, `[[note|alias]]`,
 * `[[note#anchor]]`, and `[[note#anchor|alias]]`.
 */
export function parseWikiLinkInner(inner: string): ParsedWikiLink {
  const pipeIdx = inner.indexOf("|");
  const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
  const rawAlias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
  const { pathPart, anchor } = splitLinkTargetAndAnchor(rawTarget);
  const displayTarget = pathPart || (anchor ? `#${anchor}` : rawTarget);
  const alias = rawAlias || (anchor && pathPart ? `${pathPart}#${anchor}` : displayTarget);
  return {
    target: pathPart,
    alias,
    anchor,
  };
}

/**
 * Match a markdown or wiki note link target against known candidate file paths.
 * Returns the matched absolute/workspace path, or `null` when no file matches.
 */
export function resolveWorkspaceNoteTarget(
  rawTarget: string,
  currentDocPath: string | null,
  candidates: string[]
): string | null {
  const clean = rawTarget.trim().replace(/^<|>$/g, "");
  if (!clean) return null;

  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // Keep raw target if malformed
  }

  const normalizedTarget = normalizePath(decoded);
  const lowerCandidates = new Map<string, string>();
  for (const candidate of candidates) {
    lowerCandidates.set(normalizePath(candidate).toLowerCase(), candidate);
  }

  const lookupExactOrExt = (probe: string): string | null => {
    const key = normalizePath(probe).toLowerCase();
    const direct = lowerCandidates.get(key);
    if (direct) return direct;
    for (const ext of NOTE_EXTENSIONS) {
      const withExt = lowerCandidates.get(`${key}${ext}`);
      if (withExt) return withExt;
    }
    return null;
  };

  // 1. Direct relative resolution against current document folder
  if (currentDocPath) {
    const baseDir = splitDir(currentDocPath);
    if (baseDir) {
      const joined = resolveRelativePath(baseDir, normalizedTarget);
      const matched = lookupExactOrExt(joined);
      if (matched) return matched;
    }
  }

  // 2. Suffix match (supports workspace-relative paths like `docs/spec` or `docs/spec.md`)
  const probeLower = normalizedTarget.replace(/^\.\//, "").toLowerCase();
  const suffixProbes = [probeLower, ...NOTE_EXTENSIONS.map((ext) => `${probeLower}${ext}`)];
  for (const candidate of candidates) {
    const normCand = normalizePath(candidate).toLowerCase();
    for (const suffix of suffixProbes) {
      if (normCand === suffix || normCand.endsWith(`/${suffix}`)) {
        return candidate;
      }
    }
  }

  // 3. Unique basename / stem match (mainly for Wiki links `[[Note Name]]`)
  if (!probeLower.includes("/")) {
    const targetStem = stripNoteExtension(probeLower);
    const stemMatches = candidates.filter((c) => {
      const base = basenameOf(c).toLowerCase();
      return base === probeLower || stripNoteExtension(base) === targetStem;
    });
    if (stemMatches.length === 1) {
      return stemMatches[0];
    }
    if (stemMatches.length > 1 && currentDocPath) {
      // Prefer same directory when multiple files share a stem
      const curDir = splitDir(currentDocPath).toLowerCase();
      const sameDir = stemMatches.find((c) => splitDir(c).toLowerCase() === curDir);
      if (sameDir) return sameDir;
      return stemMatches[0];
    }
  }

  return null;
}

/**
 * Compute the default sibling/workspace target path when creating a missing Wiki note.
 */
export function buildNewNotePath(
  rawTarget: string,
  currentDocPath: string | null,
  workspaceRoot: string | null
): string | null {
  let trimmed = rawTarget.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  try {
    trimmed = decodeURIComponent(trimmed);
  } catch {
    // Keep raw target if percent-encoding is malformed
  }
  const clean = normalizePath(trimmed).replace(/^\.\//, "");
  if (!clean) return null;
  // Block absolute paths, drive letters, UNC paths, and null bytes
  if (/^[a-zA-Z]:|^\/|^\\|\0/.test(clean)) return null;

  const hasKnownExt = NOTE_EXTENSIONS.some((ext) => clean.toLowerCase().endsWith(ext));
  const withExt = hasKnownExt ? clean : `${clean}.md`;
  const baseDir = currentDocPath ? splitDir(currentDocPath) : workspaceRoot ? normalizePath(workspaceRoot) : "";
  if (!baseDir) return null;
  const resolved = resolveRelativePath(baseDir, withExt);

  // Prevent path traversal (`../`) from escaping the workspace root (or current doc dir when no workspace is open)
  const boundary = normalizePath(workspaceRoot || baseDir).replace(/\/+$/, "").toLowerCase();
  const resolvedLower = resolved.toLowerCase();
  if (resolvedLower !== boundary && !resolvedLower.startsWith(`${boundary}/`)) {
    return null;
  }
  return resolved;
}

/**
 * Format a candidate file path for `[[...]]` autocomplete:
 * uses bare stem (`note`) when unambiguous, or workspace-relative path (`sub/note`) on collisions.
 */
export function formatWikiCompletion(
  entryPath: string,
  workspaceRoot: string | null,
  allPaths: string[]
): string {
  const normEntry = normalizePath(entryPath);
  const fileName = basenameOf(normEntry);
  const stem = stripNoteExtension(fileName);
  const lowerStem = stem.toLowerCase();

  let sameStemCount = 0;
  for (const p of allPaths) {
    if (stripNoteExtension(basenameOf(p)).toLowerCase() === lowerStem) {
      sameStemCount++;
      if (sameStemCount > 1) break;
    }
  }

  if (sameStemCount <= 1) {
    return stem;
  }

  if (workspaceRoot) {
    const normRoot = normalizePath(workspaceRoot).replace(/\/+$/, "");
    if (normEntry.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
      const rel = normEntry.slice(normRoot.length + 1);
      return stripNoteExtension(rel);
    }
  }

  return stem;
}

/**
 * Rewrite `[[Wiki]]` and Markdown `[text](dest)` links pointing to `oldPath` so they point to `newPath`.
 * Skips fenced code blocks so code examples remain untouched.
 */
function resolveLexicalPathLower(baseDirLower: string, relLower: string): string {
  const parts =
    /^[a-z]:\//i.test(relLower) || relLower.startsWith("//")
      ? []
      : baseDirLower.split("/").filter(Boolean);
  for (const seg of relLower.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 1) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join("/");
}

function splitDestAndTitle(rawDest: string): { dest: string; titleSuffix: string } {
  const trimmed = rawDest.trim();
  if (trimmed.startsWith("<")) {
    const gt = trimmed.indexOf(">");
    if (gt > 0) {
      return { dest: trimmed.slice(0, gt + 1), titleSuffix: trimmed.slice(gt + 1) };
    }
  }
  const m = trimmed.match(/^(\S+)(\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))$/);
  if (m) return { dest: m[1], titleSuffix: m[2] };
  return { dest: trimmed, titleSuffix: "" };
}

export function rewriteNoteLinksInText(
  content: string,
  oldPath: string,
  newPath: string,
  workspaceRoot: string | null,
  docPath?: string | null
): { nextText: string; count: number } {
  const normRoot = workspaceRoot ? normalizePath(workspaceRoot).replace(/\/+$/, "").toLowerCase() : "";
  const oldNorm = normalizePath(oldPath);
  const newNorm = normalizePath(newPath);
  const oldLower = oldNorm.toLowerCase();
  const newLower = newNorm.toLowerCase();

  const oldFilenameLower = basenameOf(oldLower);
  const newFilename = basenameOf(newNorm);
  if (!oldFilenameLower || !newFilename) return { nextText: content, count: 0 };

  const oldStemLower = stripNoteExtension(oldFilenameLower);
  const newStem = stripNoteExtension(newFilename);
  const oldRelPathLower =
    normRoot && oldLower.startsWith(`${normRoot}/`)
      ? oldLower.slice(normRoot.length + 1)
      : oldFilenameLower;
  const oldRelStemLower = stripNoteExtension(oldRelPathLower);
  const newRelPath =
    normRoot && newLower.startsWith(`${normRoot}/`)
      ? newNorm.slice(normRoot.length + 1)
      : newFilename;
  const newRelStem = stripNoteExtension(newRelPath);
  const docDirLower = docPath
    ? normalizePath(docPath).toLowerCase().replace(/\/[^/]*$/, "")
    : "";

  let count = 0;
  let activeFence: FenceState | null = null;
  const outLines = content.split("\n").map((line) => {
    const cleanLine = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (activeFence) {
      if (isFenceClose(cleanLine, activeFence)) activeFence = null;
      return line;
    }
    const opened = matchFenceOpen(cleanLine);
    if (opened) {
      activeFence = opened;
      return line;
    }

    const masked = maskInlineCodeSpans(line);

    // 1. [[Wiki]] links (outside inline code)
    let updated = line.replace(/\[\[([^\]]+)\]\]/g, (full, inner: string, offset: number) => {
      if (masked.slice(offset, offset + 2) !== "[[") return full;
      const pipeIdx = inner.indexOf("|");
      const targetAndAnchor = pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner;
      const aliasSuffix = pipeIdx >= 0 ? inner.slice(pipeIdx) : "";
      const hashIdx = targetAndAnchor.indexOf("#");
      const rawTarget = hashIdx >= 0 ? targetAndAnchor.slice(0, hashIdx) : targetAndAnchor;
      const anchorSuffix = hashIdx >= 0 ? targetAndAnchor.slice(hashIdx) : "";

      const cleanLower = stripNoteExtension(
        normalizePath(rawTarget.trim()).replace(/^\.\//, "").toLowerCase()
      );
      if (!cleanLower) return full;
      let nextTarget: string | null = null;
      if (cleanLower === oldStemLower) {
        nextTarget = newStem;
      } else if (
        cleanLower === oldRelStemLower ||
        oldRelStemLower.endsWith(`/${cleanLower}`)
      ) {
        nextTarget = newRelStem;
      }
      if (!nextTarget) return full;
      count++;
      return `[[${nextTarget}${anchorSuffix}${aliasSuffix}]]`;
    });

    // 2. Markdown [text](dest) links (outside inline code, supports balanced parens & titles, directory-aware)
    const maskedAfterWiki = maskInlineCodeSpans(updated);
    updated = updated.replace(
      /\]\(((?:<[^>\n]+>|(?:[^\s()]+|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?)\)/g,
      (full, rawDest: string, offset: number) => {
        if (maskedAfterWiki.slice(offset, offset + 2) !== "](") return full;
        const { dest, titleSuffix } = splitDestAndTitle(rawDest);
        const wrappedAngle = dest.startsWith("<") && dest.endsWith(">");
        const innerDest = wrappedAngle ? dest.slice(1, -1) : dest;
        const hashIdx = innerDest.indexOf("#");
        const pathPart = hashIdx >= 0 ? innerDest.slice(0, hashIdx) : innerDest;
        const anchorSuffix = hashIdx >= 0 ? innerDest.slice(hashIdx) : "";

        let decodedPath = pathPart;
        try {
          decodedPath = decodeURIComponent(pathPart);
        } catch {
          decodedPath = pathPart;
        }
        const lowerPath = decodedPath.replace(/\\/g, "/").toLowerCase();
        if (
          !lowerPath ||
          lowerPath.startsWith("http://") ||
          lowerPath.startsWith("https://") ||
          lowerPath.startsWith("mailto:")
        ) {
          return full;
        }
        const trimmedRel = lowerPath.replace(/^\.\//, "");
        const resolvedLower = docDirLower ? resolveLexicalPathLower(docDirLower, lowerPath) : "";
        const matchesTarget = docDirLower
          ? resolvedLower === oldLower
          : trimmedRel === oldRelPathLower || trimmedRel === oldFilenameLower;
        if (!matchesTarget) {
          return full;
        }
        const normOrig = pathPart.replace(/\\/g, "/");
        const slashIdx = normOrig.lastIndexOf("/");
        const safeNewFilename = newFilename.replace(/%/g, "%25").replace(/#/g, "%23");
        const replacedPath =
          slashIdx >= 0 ? `${normOrig.slice(0, slashIdx + 1)}${safeNewFilename}` : safeNewFilename;
        const needsAngle =
          wrappedAngle ||
          replacedPath.includes(" ") ||
          replacedPath.includes("(") ||
          replacedPath.includes(")");
        const encoded = needsAngle
          ? `<${replacedPath}${anchorSuffix}>${titleSuffix}`
          : `${replacedPath}${anchorSuffix}${titleSuffix}`;
        count++;
        return `](${encoded})`;
      }
    );

    return updated;
  });

  return { nextText: outLines.join("\n"), count };
}

export interface ExtractedTagHit {
  tag: string;
  line: number;
  snippet: string;
}

/**
 * Extract `#tag` markers from Markdown text (skipping frontmatter, code blocks, inline code,
 * Markdown headings `# `, URL anchors, and hex colors like `#ff00aa`).
 */
export function extractTagsFromMarkdown(content: string): ExtractedTagHit[] {
  const hits: ExtractedTagHit[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);
  const startIdx = findFrontmatterEndIndex(lines);
  let activeFence: FenceState | null = null;

  for (let idx = startIdx; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (activeFence) {
      if (isFenceClose(line, activeFence)) activeFence = null;
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      activeFence = opened;
      continue;
    }

    const noCode = maskInlineCodeSpans(line);
    const tagRe = new RegExp(INLINE_TAG_REGEX.source, INLINE_TAG_REGEX.flags);
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(noCode)) !== null) {
      // Reject Markdown same-file anchor links like `[Installation](#installation)`
      if (m[1] === "(" && m.index > 0 && noCode[m.index - 1] === "]") continue;
      const raw = isValidInlineTagName(m[2]);
      if (!raw) continue;
      const key = raw.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ tag: raw, line: idx + 1, snippet: trimmed.slice(0, 120) });
    }
  }

  return hits;
}
