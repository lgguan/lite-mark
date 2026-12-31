import pkg from "../../package.json";

export const APP_VERSION: string = pkg.version;
export const GITHUB_RELEASES_API =
  "https://api.github.com/repos/lgguan/lite-mark/releases/latest";
export const GITHUB_RELEASES_PAGE = "https://github.com/lgguan/lite-mark/releases";

export interface DocStats {
  chars: number;
  charsNoSpaces: number;
  cjkChars: number;
  latinWords: number;
  totalWords: number;
  lines: number;
  paragraphs: number;
  readMinutes: number;
}

export function computeDocStats(text: string): DocStats {
  const chars = text.length;
  let charsNoSpaces = 0;
  let cjkChars = 0;
  let latinWords = 0;
  let lines = chars === 0 ? 1 : 1;
  let inLatinWord = false;

  for (let i = 0; i < chars; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      lines++;
      inLatinWord = false;
    } else if (code === 32 || code === 9 || code === 13) {
      inLatinWord = false;
    } else {
      charsNoSpaces++;
      if (
        (code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0x3040 && code <= 0x30ff) ||
        (code >= 0xac00 && code <= 0xd7af)
      ) {
        cjkChars++;
        inLatinWord = false;
      } else if (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 95
      ) {
        if (!inLatinWord) {
          latinWords++;
          inLatinWord = true;
        }
      } else {
        inLatinWord = false;
      }
    }
  }

  const paragraphs = text
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0).length;
  const totalWords = cjkChars + latinWords;
  const readMinutes = totalWords === 0 ? 0 : Math.max(1, Math.ceil(totalWords / 350));

  return {
    chars,
    charsNoSpaces,
    cjkChars,
    latinWords,
    totalWords,
    lines,
    paragraphs,
    readMinutes,
  };
}

/**
 * Compare two semver strings (e.g. "v1.1.0" vs "1.0.0").
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const clean = v.trim().replace(/^v/i, "").split("-")[0];
    const parts = clean.split(".").map((n) => parseInt(n, 10));
    return [
      Number.isFinite(parts[0]) ? parts[0] : 0,
      Number.isFinite(parts[1]) ? parts[1] : 0,
      Number.isFinite(parts[2]) ? parts[2] : 0,
    ];
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export interface UpdateCheckResult {
  status: "available" | "up-to-date" | "error";
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  notes?: string;
  error?: string;
}

export async function checkForGitHubUpdate(
  currentVersion = APP_VERSION
): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(GITHUB_RELEASES_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        status: "error",
        currentVersion,
        error: `HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
    };
    const latestTag = (data.tag_name ?? "").trim();
    if (!latestTag) {
      return { status: "up-to-date", currentVersion };
    }
    if (compareSemver(latestTag, currentVersion) > 0) {
      const notes = (data.body ?? "").trim().slice(0, 420);
      return {
        status: "available",
        currentVersion,
        latestVersion: latestTag.replace(/^v/i, ""),
        releaseUrl: data.html_url || GITHUB_RELEASES_PAGE,
        notes,
      };
    }
    return {
      status: "up-to-date",
      currentVersion,
      latestVersion: latestTag.replace(/^v/i, ""),
      releaseUrl: data.html_url || GITHUB_RELEASES_PAGE,
    };
  } catch (err) {
    return {
      status: "error",
      currentVersion,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    window.clearTimeout(timer);
  }
}
