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
