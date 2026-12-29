use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};
use url::Url;

use crate::commands::file_ops::{resolve_data_dir, unique_file_path};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPayload {
    pub title: String,
    pub body_html: String,
    pub styles_css: String,
    pub theme: String,
    pub doc_path: Option<String>,
    pub inline_images: bool,
    pub lang: Option<String>,
    pub include_toc: Option<bool>,
    pub light_styles_css: Option<String>,
    pub dark_styles_css: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfExportOptions {
    pub landscape: bool,
    pub paper_size: String,
    pub margin_mm: f64,
    pub print_backgrounds: bool,
    pub display_header_footer: bool,
    #[serde(default)]
    pub open_after_export: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PngExportOptions {
    pub width_px: u32,
    pub scale: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub output_path: String,
    pub bytes_written: usize,
}

fn find_closing_bracket_inline(line: &str, start_after_open: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut i = start_after_open;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if bytes[i] == b']' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn parse_inline_md_link_dest(after_paren: &str) -> Option<(String, usize)> {
    let trimmed = after_paren.trim_start();
    let lead_ws = after_paren.len() - trimmed.len();
    if let Some(rest) = trimmed.strip_prefix('<') {
        let end_angle = rest.find('>')?;
        let dest = rest[..end_angle].trim().to_string();
        let after_angle = &rest[end_angle + 1..];
        let close_paren = after_angle.find(')')?;
        return Some((dest, lead_ws + 1 + end_angle + 1 + close_paren + 1));
    }

    let bytes = trimmed.as_bytes();
    let mut depth = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'(' => depth += 1,
            b')' => {
                if depth == 0 {
                    let dest = trimmed[..i].trim().to_string();
                    return Some((dest, lead_ws + i + 1));
                }
                depth -= 1;
            }
            b' ' | b'\t' if depth == 0 => {
                let dest = trimmed[..i].to_string();
                let close_paren = trimmed[i..].find(')')?;
                return Some((dest, lead_ws + i + close_paren + 1));
            }
            _ => {}
        }
        i += 1;
    }
    None
}

pub fn build_portable_markdown(
    markdown: &str,
    doc_path: Option<&str>,
    output_path: &Path,
    inline_base64: bool,
) -> Result<(String, usize), String> {
    let doc_dir = doc_path.and_then(|p| Path::new(p).parent());
    let out_parent = output_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let assets_out_dir = out_parent.join("assets");

    let mut path_to_ref: std::collections::HashMap<PathBuf, String> =
        std::collections::HashMap::new();
    let mut ref_defs: Vec<(String, String)> = Vec::new();
    let mut copied_paths: std::collections::HashMap<PathBuf, String> =
        std::collections::HashMap::new();
    let mut copied_count = 0usize;

    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fence: Option<(char, usize)> = None;

    for raw_line in markdown.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let trimmed = line.trim_start();

        if let Some(fence_ch) = trimmed.chars().next().filter(|c| *c == '`' || *c == '~') {
            let count = trimmed.chars().take_while(|c| *c == fence_ch).count();
            if count >= 3 {
                if let Some((open_ch, open_len)) = in_fence {
                    if open_ch == fence_ch && count >= open_len {
                        in_fence = None;
                    }
                } else {
                    in_fence = Some((fence_ch, count));
                }
                out_lines.push(line.to_string());
                continue;
            }
        }
        if in_fence.is_some() {
            out_lines.push(line.to_string());
            continue;
        }

        let mut rebuilt = String::with_capacity(line.len());
        let mut cursor = 0usize;
        while let Some(rel_idx) = line[cursor..].find("![") {
            let bang_idx = cursor + rel_idx;
            rebuilt.push_str(&line[cursor..bang_idx]);
            if let Some(close_bracket) = find_closing_bracket_inline(line, bang_idx + 2) {
                if line.as_bytes().get(close_bracket + 1) == Some(&b'(') {
                    if let Some((dest, consumed)) =
                        parse_inline_md_link_dest(&line[close_bracket + 2..])
                    {
                        let full_end = close_bracket + 2 + consumed;
                        let alt = &line[bang_idx + 2..close_bracket];
                        if let Some(local_path) = resolve_local_image_path(&dest, doc_dir) {
                            let canon = fs::canonicalize(&local_path)
                                .unwrap_or_else(|_| local_path.clone());
                            if inline_base64 {
                                let ref_id = if let Some(existing) = path_to_ref.get(&canon) {
                                    existing.clone()
                                } else if let Ok(bytes) = fs::read(&local_path) {
                                    let id = format!("lm-img-{}", ref_defs.len() + 1);
                                    let mime = mime_from_ext(&local_path);
                                    let b64 = STANDARD.encode(bytes);
                                    ref_defs.push((id.clone(), format!("data:{mime};base64,{b64}")));
                                    path_to_ref.insert(canon, id.clone());
                                    copied_count += 1;
                                    id
                                } else {
                                    String::new()
                                };
                                if !ref_id.is_empty() {
                                    rebuilt.push_str(&format!("![{alt}][{ref_id}]"));
                                    cursor = full_end;
                                    continue;
                                }
                            } else {
                                let rel_asset = if let Some(existing) = copied_paths.get(&canon) {
                                    existing.clone()
                                } else {
                                    fs::create_dir_all(&assets_out_dir)
                                        .map_err(|e| format!("创建资源目录失败: {e}"))?;
                                    let fname = local_path
                                        .file_name()
                                        .and_then(|n| n.to_str())
                                        .unwrap_or("image.png");
                                    let target_asset = unique_file_path(&assets_out_dir, fname);
                                    fs::copy(&local_path, &target_asset)
                                        .map_err(|e| format!("复制图片失败: {e}"))?;
                                    let final_name = target_asset
                                        .file_name()
                                        .and_then(|n| n.to_str())
                                        .unwrap_or(fname);
                                    let rel = format!("./assets/{final_name}");
                                    copied_paths.insert(canon, rel.clone());
                                    copied_count += 1;
                                    rel
                                };
                                let formatted_dest = if rel_asset.contains(' ') {
                                    format!("<{rel_asset}>")
                                } else {
                                    rel_asset
                                };
                                rebuilt.push_str(&format!("![{alt}]({formatted_dest})"));
                                cursor = full_end;
                                continue;
                            }
                        }
                        rebuilt.push_str(&line[bang_idx..full_end]);
                        cursor = full_end;
                        continue;
                    }
                }
            }
            rebuilt.push_str("![");
            cursor = bang_idx + 2;
        }
        rebuilt.push_str(&line[cursor..]);
        out_lines.push(rebuilt);
    }

    let mut result = out_lines.join("\n");
    if inline_base64 && !ref_defs.is_empty() {
        result.push_str("\n\n<!-- LiteMark Embedded Images -->\n");
        for (id, data_uri) in &ref_defs {
            result.push_str(&format!("[{id}]: {data_uri}\n"));
        }
    }
    Ok((result, copied_count))
}

#[tauri::command]
pub fn export_markdown_portable(
    output_path: String,
    markdown: String,
    doc_path: Option<String>,
    inline_base64: bool,
) -> Result<ExportResult, String> {
    let out_p = PathBuf::from(&output_path);
    if let Some(parent) = out_p.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let (content, _) = build_portable_markdown(&markdown, doc_path.as_deref(), &out_p, inline_base64)?;
    let bytes = content.into_bytes();
    let bytes_written = bytes.len();
    fs::write(&out_p, &bytes).map_err(|e| format!("写入 Markdown 失败: {e}"))?;
    Ok(ExportResult {
        output_path,
        bytes_written,
    })
}

fn escape_html_text(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn mime_from_ext(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    }
}

/// Resolve an image `src` attribute from preview DOM into a local filesystem path if applicable.
fn resolve_local_image_path(raw_src: &str, doc_dir: Option<&Path>) -> Option<PathBuf> {
    if raw_src.starts_with("data:")
        || raw_src.starts_with("http://") && !raw_src.starts_with("http://asset.localhost/")
        || raw_src.starts_with("https://") && !raw_src.starts_with("https://asset.localhost/")
    {
        return None;
    }

    if let Some(rest) = raw_src
        .strip_prefix("https://asset.localhost/")
        .or_else(|| raw_src.strip_prefix("http://asset.localhost/"))
        .or_else(|| raw_src.strip_prefix("asset://localhost/"))
    {
        let decoded = url::form_urlencoded::parse(rest.as_bytes())
            .map(|(k, _)| k.into_owned())
            .collect::<String>();
        let fallback = percent_decode(rest);
        let candidate = if !fallback.is_empty() { fallback } else { decoded };
        let p = PathBuf::from(candidate);
        if p.exists() {
            return Some(p);
        }
    }

    if raw_src.starts_with("file:///") {
        if let Ok(parsed) = Url::parse(raw_src) {
            if let Ok(p) = parsed.to_file_path() {
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }

    let decoded_rel = percent_decode(raw_src);
    let direct = PathBuf::from(&decoded_rel);
    if direct.is_absolute() && direct.exists() {
        return Some(direct);
    }

    if let Some(dir) = doc_dir {
        let joined = dir.join(&decoded_rel);
        if joined.exists() {
            return Some(joined);
        }
    }

    None
}

fn percent_decode(input: &str) -> String {
    url::Url::parse(&format!("http://local/{input}"))
        .ok()
        .map(|u| {
            let p = u.path().trim_start_matches('/');
            percent_decode_bytes(p)
        })
        .unwrap_or_else(|| input.to_string())
}

fn percent_decode_bytes(s: &str) -> String {
    let mut bytes = Vec::with_capacity(s.len());
    let raw = s.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            if let (Some(h), Some(l)) = (hex_val(raw[i + 1]), hex_val(raw[i + 2])) {
                bytes.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        bytes.push(raw[i]);
        i += 1;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Inline local `<img src="...">` paths as Base64 data URIs or file:// URLs.
pub fn rewrite_html_images(html: &str, doc_path: Option<&str>, inline: bool) -> String {
    let doc_dir = doc_path.and_then(|p| Path::new(p).parent());
    let mut out = String::with_capacity(html.len());
    let mut rest = html;

    while let Some(idx) = rest.find("src=\"") {
        let (before, after_key) = rest.split_at(idx + 5);
        out.push_str(before);
        if let Some(end_quote) = after_key.find('"') {
            let src_val = &after_key[..end_quote];
            let replacement = if let Some(local_path) = resolve_local_image_path(src_val, doc_dir) {
                if inline {
                    if let Ok(bytes) = fs::read(&local_path) {
                        let mime = mime_from_ext(&local_path);
                        let b64 = STANDARD.encode(bytes);
                        format!("data:{mime};base64,{b64}")
                    } else {
                        src_val.to_string()
                    }
                } else {
                    Url::from_file_path(&local_path)
                        .map(|u| u.to_string())
                        .unwrap_or_else(|_| src_val.to_string())
                }
            } else {
                src_val.to_string()
            };
            out.push_str(&replacement);
            out.push('"');
            rest = &after_key[end_quote + 1..];
        } else {
            out.push_str(after_key);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

pub fn build_standalone_html(payload: &ExportPayload, force_inline_images: bool) -> String {
    let body = rewrite_html_images(
        &payload.body_html,
        payload.doc_path.as_deref(),
        payload.inline_images || force_inline_images,
    );
    let theme_attr = if payload.theme.eq_ignore_ascii_case("dark") {
        "dark"
    } else {
        "light"
    };
    let bg = if theme_attr == "dark" {
        "#0d1117"
    } else {
        "#ffffff"
    };
    let fg = if theme_attr == "dark" {
        "#e6edf3"
    } else {
        "#1f2328"
    };
    let lang_attr = payload
        .lang
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("zh-CN");
    let show_toc = payload.include_toc.unwrap_or(false);
    let toc_label = if lang_attr.starts_with("en") { "Outline" } else { "目录" };
    let toc_html = if show_toc {
        format!(
            r##"<aside id="lm-exp-toc" class="lm-exp-toc"><div class="lm-exp-toc-head"><span>{toc_label}</span><button id="lm-exp-theme" type="button" title="Light / Dark">☀/🌙</button></div><nav id="lm-exp-toc-list"></nav></aside>
<button id="lm-exp-toc-toggle" type="button" class="lm-exp-toc-toggle" title="{toc_label}">☰</button>"##
        )
    } else {
        String::new()
    };
    let toc_css = if show_toc {
        r##"
.lm-exp-toc { position: fixed; top: 16px; left: 16px; width: 230px; max-height: calc(100vh - 32px); overflow-y: auto; padding: 10px 12px; border: 1px solid var(--border, #d0d7de); border-radius: 8px; background: var(--bg-elevated, #f6f8fa); font-size: 12px; z-index: 50; box-sizing: border-box; }
.lm-exp-toc.collapsed { display: none; }
.lm-exp-toc-head { display: flex; align-items: center; justify-content: space-between; font-weight: 600; margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1px solid var(--border-light, #d8dee4); }
.lm-exp-toc-head button, .lm-exp-toc-toggle { border: 1px solid var(--border, #d0d7de); background: var(--bg-surface, #fff); color: inherit; border-radius: 4px; cursor: pointer; padding: 2px 6px; font-size: 12px; }
.lm-exp-toc a { display: block; padding: 3px 4px; color: inherit; text-decoration: none; border-radius: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; opacity: 0.82; }
.lm-exp-toc a:hover { background: var(--bg-hover, rgba(128,128,128,0.14)); opacity: 1; }
.lm-exp-toc-toggle { position: fixed; top: 16px; left: 16px; z-index: 60; display: none; }
.lm-exp-toc.collapsed + .lm-exp-toc-toggle { display: inline-flex; }
@media (min-width: 1380px) { .export-container.has-toc { margin-left: 270px; } }
@media (max-width: 1100px) { .lm-exp-toc { display: none; } .lm-exp-toc:not(.open) + .lm-exp-toc-toggle { display: inline-flex; } .lm-exp-toc.open { display: block; } }
html[data-theme="dark"], html[data-theme="dark"] body { background: #0d1117 !important; color: #e6edf3 !important; --bg-surface: #0d1117; --bg-elevated: #161b22; --border: #30363d; --border-light: #21262d; }
html[data-theme="light"], html[data-theme="light"] body { background: #ffffff !important; color: #1f2328 !important; --bg-surface: #ffffff; --bg-elevated: #f6f8fa; --border: #d0d7de; --border-light: #d8dee4; }
@media print { .lm-exp-toc, .lm-exp-toc-toggle { display: none !important; } .export-container.has-toc { margin-left: 0 !important; } }
"##
    } else {
        ""
    };
    let toc_script = if show_toc {
        r##"
(function () {
  var toc = document.getElementById("lm-exp-toc");
  var list = document.getElementById("lm-exp-toc-list");
  var toggle = document.getElementById("lm-exp-toc-toggle");
  var themeBtn = document.getElementById("lm-exp-theme");
  var headings = document.querySelectorAll(".export-container h1[id], .export-container h2[id], .export-container h3[id], .export-container h4[id]");
  if (list && headings.length > 0) {
    var minLvl = 6;
    headings.forEach(function (h) { var l = parseInt(h.tagName.slice(1), 10); if (l < minLvl) minLvl = l; });
    headings.forEach(function (h) {
      var a = document.createElement("a");
      a.href = "#" + h.id;
      a.textContent = (h.textContent || "").trim();
      var lvl = parseInt(h.tagName.slice(1), 10);
      a.style.paddingLeft = (4 + (lvl - minLvl) * 12) + "px";
      list.appendChild(a);
    });
  } else if (toc) {
    toc.classList.add("collapsed");
  }
  if (toggle && toc) {
    toggle.addEventListener("click", function () {
      toc.classList.toggle("collapsed");
      toc.classList.toggle("open");
    });
  }
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var root = document.documentElement;
      var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      var l = document.getElementById("lm-theme-light");
      var d = document.getElementById("lm-theme-dark");
      if (l) l.media = next === "dark" ? "not all" : "all";
      if (d) d.media = next === "dark" ? "all" : "not all";
    });
  }
})();
"##
    } else {
        ""
    };
    let container_cls = if show_toc {
        "export-container markdown-body has-toc"
    } else {
        "export-container markdown-body"
    };
    let theme_styles_html = match (&payload.light_styles_css, &payload.dark_styles_css) {
        (Some(light_css), Some(dark_css)) => {
            let light_media = if theme_attr == "dark" { "not all" } else { "all" };
            let dark_media = if theme_attr == "dark" { "all" } else { "not all" };
            format!(
                "<style id=\"lm-theme-light\" media=\"{light_media}\">\n{light_css}\n</style>\n<style id=\"lm-theme-dark\" media=\"{dark_media}\">\n{dark_css}\n</style>"
            )
        }
        _ => String::new(),
    };

    format!(
        r##"<!doctype html>
<html lang="{lang_attr}" data-theme="{theme_attr}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>{title}</title>
{theme_styles_html}
<style>
{styles}
html, body {{
  margin: 0;
  padding: 0;
  background: {bg};
  color: {fg};
  font-family: "Segoe UI", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif;
  height: auto !important;
  overflow: visible !important;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}}
.export-container {{
  max-width: 920px;
  margin: 0 auto;
  padding: 32px 36px;
  box-sizing: border-box;
}}
.lm-copy-btn {{
  display: none !important;
}}
.markdown-body pre,
.markdown-body pre code {{
  white-space: pre-wrap !important;
  word-break: break-word !important;
  overflow-x: visible !important;
}}
.markdown-body .contains-task-list {{
  padding-left: 0.4em !important;
}}
.markdown-body .task-list-item {{
  margin-left: 0 !important;
  padding-left: 0 !important;
}}
.markdown-body table {{
  width: 100%;
  display: table !important;
  overflow: visible !important;
}}
.markdown-body img,
.markdown-body svg {{
  max-width: 100% !important;
  height: auto !important;
}}
{toc_css}
@media print {{
  html, body {{
    background: {bg} !important;
    color: {fg} !important;
  }}
  .export-container {{
    max-width: none !important;
    width: 100% !important;
    margin: 0 !important;
    padding: 4px 14px !important;
  }}
  .markdown-body h1:first-child,
  .markdown-body h2:first-child {{
    margin-top: 0 !important;
  }}
  .lm-frontmatter,
  pre,
  blockquote,
  table,
  .markdown-alert,
  .lm-mermaid-container {{
    break-inside: avoid;
    page-break-inside: avoid;
  }}
  h1, h2, h3, h4 {{
    break-after: avoid;
    page-break-after: avoid;
  }}
}}
</style>
</head>
<body>
{toc_html}
<main class="{container_cls}">
{body}
</main>
<script>
{toc_script}
document.addEventListener("click", function (e) {{
  var link = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
  if (!link) return;
  var raw = link.getAttribute("href");
  if (!raw || raw.length < 2) return;
  var id = raw.slice(1);
  var target = document.getElementById(id);
  if (!target) {{
    try {{ target = document.getElementById(decodeURIComponent(id)); }} catch (_) {{}}
  }}
  if (!target) return;
  e.preventDefault();
  var details = target.closest("details:not([open])");
  while (details) {{
    details.setAttribute("open", "");
    details = details.parentElement ? details.parentElement.closest("details:not([open])") : null;
  }}
  var isFootnote = link.classList.contains("footnote-backref") || Boolean(link.closest(".footnote-ref"));
  var scrollTarget = isFootnote ? (target.closest("li, p, tr, h1, h2, h3, h4, h5, h6") || target) : target;
  scrollTarget.scrollIntoView({{ behavior: "smooth", block: isFootnote ? "center" : "start" }});
  try {{ history.replaceState(null, "", "#" + id); }} catch (_) {{}}
  var flashEl = target.closest(".footnote-ref") || target;
  flashEl.classList.remove("lm-anchor-flash");
  void flashEl.offsetWidth;
  flashEl.classList.add("lm-anchor-flash");
  setTimeout(function () {{ flashEl.classList.remove("lm-anchor-flash"); }}, 900);
}});
</script>
</body>
</html>"##,
        title = escape_html_text(&payload.title),
        styles = payload.styles_css,
        bg = bg,
        fg = fg,
        body = body,
        theme_attr = theme_attr,
        lang_attr = escape_html_text(lang_attr),
    )
}

#[tauri::command]
pub async fn export_html(
    output_path: String,
    payload: ExportPayload,
) -> Result<ExportResult, String> {
    let html = build_standalone_html(&payload, false);
    let bytes = html.into_bytes();
    let len = bytes.len();
    fs::write(&output_path, bytes).map_err(|e| format!("写入 HTML 失败: {e}"))?;
    Ok(ExportResult {
        output_path,
        bytes_written: len,
    })
}

struct ExportCleanup {
    tmp_html: PathBuf,
    win: Option<tauri::WebviewWindow>,
}

impl Drop for ExportCleanup {
    fn drop(&mut self) {
        if let Some(win) = self.win.take() {
            let _ = win.destroy();
        }
        let _ = fs::remove_file(&self.tmp_html);
    }
}

fn create_temp_export_file(html: &str) -> Result<PathBuf, String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let path = resolve_data_dir().join(format!("export_render_{ts}.html"));
    fs::write(&path, html.as_bytes()).map_err(|e| format!("创建导出临时文件失败: {e}"))?;
    Ok(path)
}

async fn open_hidden_export_window(
    app: &AppHandle,
    html_file: &Path,
    width_px: f64,
) -> Result<tauri::WebviewWindow, String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let label = format!("export-{ts}");
    let url = Url::from_file_path(html_file).map_err(|_| "生成临时文件 URL 失败".to_string())?;

    let (load_tx, load_rx) = tokio::sync::oneshot::channel::<()>();
    let load_tx = std::sync::Mutex::new(Some(load_tx));

    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title("LiteMark Export")
        .inner_size(width_px, 900.0)
        .visible(false)
        .skip_taskbar(true)
        .decorations(false)
        .on_page_load(move |_window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                if let Ok(mut guard) = load_tx.lock() {
                    if let Some(tx) = guard.take() {
                        let _ = tx.send(());
                    }
                }
            }
        })
        .build()
        .map_err(|e| format!("初始化导出 WebView 失败: {e}"))?;

    let _ = tokio::time::timeout(std::time::Duration::from_secs(15), load_rx).await;
    tokio::time::sleep(std::time::Duration::from_millis(180)).await;
    Ok(win)
}

#[cfg(windows)]
#[tauri::command]
pub async fn export_pdf(
    app: AppHandle,
    output_path: String,
    payload: ExportPayload,
    options: PdfExportOptions,
) -> Result<ExportResult, String> {
    use tauri_plugin_opener::OpenerExt;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_2, ICoreWebView2_7,
        COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{Interface, HSTRING};

    let html = build_standalone_html(&payload, true);
    let tmp_html = create_temp_export_file(&html)?;
    let mut cleanup = ExportCleanup {
        tmp_html: tmp_html.clone(),
        win: None,
    };
    let win = open_hidden_export_window(&app, &tmp_html, 920.0).await?;
    cleanup.win = Some(win.clone());

    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let tx_shared = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    let tx_invoke = tx_shared.clone();
    let out_path_clone = output_path.clone();
    let open_after = options.open_after_export;

    let invoke_res = win.with_webview(move |platform_wv| {
        let send_err = |msg: String| {
            if let Ok(mut g) = tx_invoke.lock() {
                if let Some(s) = g.take() {
                    let _ = s.send(Err(msg));
                }
            }
        };

        unsafe {
            let Ok(core) = platform_wv.controller().CoreWebView2() else {
                send_err("无法获取 CoreWebView2".into());
                return;
            };
            let Ok(core7) = core.cast::<ICoreWebView2_7>() else {
                send_err("当前 WebView2 运行时不支持 PrintToPdf".into());
                return;
            };
            let Ok(core2) = core.cast::<ICoreWebView2_2>() else {
                send_err("当前 WebView2 运行时不支持 ICoreWebView2_2".into());
                return;
            };
            let Ok(env) = core2.Environment() else {
                send_err("无法获取 WebView2 Environment".into());
                return;
            };
            let Ok(env6) = env.cast::<ICoreWebView2Environment6>() else {
                send_err("当前 WebView2 运行时不支持 ICoreWebView2Environment6".into());
                return;
            };
            let Ok(settings) = env6.CreatePrintSettings() else {
                send_err("无法创建打印设置".into());
                return;
            };

            let orientation = if options.landscape {
                COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
            } else {
                COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
            };
            let _ = settings.SetOrientation(orientation);

            let (w_in, h_in) = match options.paper_size.as_str() {
                "Letter" => (8.5, 11.0),
                "A3" => (11.69, 16.54),
                _ => (8.27, 11.69), // A4
            };
            let _ = settings.SetPageWidth(w_in);
            let _ = settings.SetPageHeight(h_in);

            let margin_in = options.margin_mm.max(0.0) / 25.4;
            let _ = settings.SetMarginTop(margin_in);
            let _ = settings.SetMarginBottom(margin_in);
            let _ = settings.SetMarginLeft(margin_in);
            let _ = settings.SetMarginRight(margin_in);
            let _ = settings.SetShouldPrintBackgrounds(options.print_backgrounds);
            let _ = settings.SetShouldPrintHeaderAndFooter(options.display_header_footer);

            let h_path = HSTRING::from(&out_path_clone);
            let tx_cb = tx_invoke.clone();

            let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr_res, is_ok| {
                let res = match hr_res {
                    Ok(()) if is_ok => Ok(()),
                    Ok(()) => Err("WebView2 PrintToPdf 返回失败".to_string()),
                    Err(e) => Err(format!("PrintToPdf 错误: {e}")),
                };
                if let Ok(mut g) = tx_cb.lock() {
                    if let Some(s) = g.take() {
                        let _ = s.send(res);
                    }
                }
                Ok(())
            }));

            if let Err(e) = core7.PrintToPdf(&h_path, &settings, &handler) {
                send_err(format!("调用 PrintToPdf 失败: {e}"));
            }
        }
    });

    if let Err(e) = invoke_res {
        return Err(format!("调度 PDF 导出失败: {e}"));
    }

    let pdf_res = tokio::time::timeout(std::time::Duration::from_secs(30), rx)
        .await
        .map_err(|_| "PDF 导出超时".to_string())
        .and_then(|r| r.map_err(|_| "PDF 导出通道中断".to_string()))
        .and_then(|r| r);

    drop(cleanup);
    pdf_res?;

    if open_after {
        let app_open = app.clone();
        let open_target = output_path.clone();
        tauri::async_runtime::spawn_blocking(move || {
            app_open
                .opener()
                .open_path(&open_target, None::<&str>)
                .map_err(|e| format!("PDF 已导出至 {open_target}，但自动打开失败: {e}"))
        })
        .await
        .map_err(|e| format!("PDF 已导出，但调度外部阅读器失败: {e}"))??;
    }

    let bytes_written = fs::metadata(&output_path)
        .map(|m| m.len() as usize)
        .unwrap_or(0);
    Ok(ExportResult {
        output_path,
        bytes_written,
    })
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn export_pdf(
    _app: AppHandle,
    output_path: String,
    _payload: ExportPayload,
    _options: PdfExportOptions,
) -> Result<ExportResult, String> {
    Err("PDF 原生导出仅支持 Windows WebView2".into())
}

#[cfg(windows)]
#[tauri::command]
pub async fn export_png(
    app: AppHandle,
    output_path: String,
    payload: ExportPayload,
    options: PngExportOptions,
) -> Result<ExportResult, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    let width = options.width_px.clamp(480, 2400);
    let scale = options.scale.clamp(1.0, 3.0);

    let html = build_standalone_html(&payload, true);
    let tmp_html = create_temp_export_file(&html)?;
    let mut cleanup = ExportCleanup {
        tmp_html: tmp_html.clone(),
        win: None,
    };
    let win = open_hidden_export_window(&app, &tmp_html, width as f64).await?;
    cleanup.win = Some(win.clone());

    // Step 1: Query layout metrics via CDP
    let (metrics_tx, metrics_rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let metrics_tx = std::sync::Arc::new(std::sync::Mutex::new(Some(metrics_tx)));
    let m_tx_clone = metrics_tx.clone();

    let invoke_metrics = win.with_webview(move |platform_wv| unsafe {
        let send_err = |msg: String| {
            if let Ok(mut g) = m_tx_clone.lock() {
                if let Some(s) = g.take() {
                    let _ = s.send(Err(msg));
                }
            }
        };
        let Ok(core) = platform_wv.controller().CoreWebView2() else {
            send_err("无法获取 CoreWebView2".into());
            return;
        };
        let method = HSTRING::from("Page.getLayoutMetrics");
        let params = HSTRING::from("{}");
        let tx_cb = m_tx_clone.clone();
        let handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr_res, json_str| {
                let res = hr_res
                    .map(|_| json_str)
                    .map_err(|e| format!("CDP getLayoutMetrics 失败: {e}"));
                if let Ok(mut g) = tx_cb.lock() {
                    if let Some(s) = g.take() {
                        let _ = s.send(res);
                    }
                }
                Ok(())
            }));
        if let Err(e) = core.CallDevToolsProtocolMethod(&method, &params, &handler) {
            send_err(format!("调用 CDP getLayoutMetrics 失败: {e}"));
        }
    });
    if let Err(e) = invoke_metrics {
        return Err(format!("调度页面尺寸查询失败: {e}"));
    }

    let metrics_json = tokio::time::timeout(std::time::Duration::from_secs(15), metrics_rx)
        .await
        .map_err(|_| "获取页面尺寸超时".to_string())
        .and_then(|r| r.map_err(|_| "获取页面尺寸中断".to_string()))
        .and_then(|r| r)?;

    let parsed_metrics: serde_json::Value =
        serde_json::from_str(&metrics_json).unwrap_or(serde_json::Value::Null);
    let content_height = parsed_metrics["cssContentSize"]["height"]
        .as_f64()
        .or_else(|| parsed_metrics["contentSize"]["height"].as_f64())
        .unwrap_or(1200.0)
        .ceil()
        .max(200.0);

    // Step 2: Capture full-page PNG beyond viewport using explicit clip
    let capture_params = serde_json::json!({
        "format": "png",
        "fromSurface": true,
        "captureBeyondViewport": true,
        "clip": {
            "x": 0,
            "y": 0,
            "width": width,
            "height": content_height,
            "scale": scale
        }
    })
    .to_string();

    let (cap_tx, cap_rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let cap_tx = std::sync::Arc::new(std::sync::Mutex::new(Some(cap_tx)));
    let c_tx_clone = cap_tx.clone();

    let invoke_cap = win.with_webview(move |platform_wv| unsafe {
        let send_err = |msg: String| {
            if let Ok(mut g) = c_tx_clone.lock() {
                if let Some(s) = g.take() {
                    let _ = s.send(Err(msg));
                }
            }
        };
        let Ok(core) = platform_wv.controller().CoreWebView2() else {
            send_err("无法获取 CoreWebView2".into());
            return;
        };
        let method = HSTRING::from("Page.captureScreenshot");
        let params = HSTRING::from(&capture_params);
        let tx_cb = c_tx_clone.clone();
        let handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr_res, json_str| {
                let res = hr_res
                    .map(|_| json_str)
                    .map_err(|e| format!("CDP captureScreenshot 失败: {e}"));
                if let Ok(mut g) = tx_cb.lock() {
                    if let Some(s) = g.take() {
                        let _ = s.send(res);
                    }
                }
                Ok(())
            }));
        if let Err(e) = core.CallDevToolsProtocolMethod(&method, &params, &handler) {
            send_err(format!("调用 CDP captureScreenshot 失败: {e}"));
        }
    });
    if let Err(e) = invoke_cap {
        return Err(format!("调度长图截图失败: {e}"));
    }

    let cap_json = tokio::time::timeout(std::time::Duration::from_secs(30), cap_rx)
        .await
        .map_err(|_| "长图截图超时".to_string())
        .and_then(|r| r.map_err(|_| "长图截图中断".to_string()))
        .and_then(|r| r);

    drop(cleanup);

    let cap_str = cap_json?;
    let val: serde_json::Value =
        serde_json::from_str(&cap_str).map_err(|e| format!("解析截图 JSON 失败: {e}"))?;
    let b64 = val["data"]
        .as_str()
        .ok_or_else(|| "截图返回数据为空".to_string())?;
    let png_bytes = STANDARD
        .decode(b64)
        .map_err(|e| format!("解码 PNG Base64 失败: {e}"))?;
    let bytes_written = png_bytes.len();
    fs::write(&output_path, png_bytes).map_err(|e| format!("保存 PNG 失败: {e}"))?;

    Ok(ExportResult {
        output_path,
        bytes_written,
    })
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn export_png(
    _app: AppHandle,
    output_path: String,
    _payload: ExportPayload,
    _options: PngExportOptions,
) -> Result<ExportResult, String> {
    Err("长图 PNG 原生导出仅支持 Windows WebView2".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_standalone_html_and_inlines_local_image() {
        let dir = std::env::temp_dir().join("litemark_export_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("assets").join("dot.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        let doc = dir.join("note.md");

        let payload = ExportPayload {
            title: "测试文档 <1>".into(),
            body_html: r#"<p><img src="assets/dot.png" alt="dot"></p>"#.into(),
            styles_css: "body { color: #111; }".into(),
            theme: "dark".into(),
            doc_path: Some(doc.to_string_lossy().into_owned()),
            inline_images: true,
            lang: Some("en-US".into()),
            include_toc: Some(true),
            light_styles_css: Some(".markdown-body{color:#1f2328;}".into()),
            dark_styles_css: Some(".markdown-body{color:#f0f6fc;}".into()),
        };

        let out = build_standalone_html(&payload, false);
        assert!(out.contains(r#"<html lang="en-US""#));
        assert!(out.contains("测试文档 &lt;1&gt;"));
        assert!(out.contains("data:image/png;base64,"));
        assert!(out.contains("footnote-backref"));
        assert!(out.contains("lm-exp-toc"));
        assert!(out.contains("lm-exp-theme"));
        assert!(out.contains(r#"<style id="lm-theme-light" media="not all">"#));
        assert!(out.contains(r#"<style id="lm-theme-dark" media="all">"#));

        // Also test http://asset.localhost/ URL rewriting with spaces
        let spaced = dir.join("assets").join("my shot.png");
        fs::write(&spaced, b"\x89PNG\r\n\x1a\n").unwrap();
        let encoded = spaced.to_string_lossy().replace('\\', "/").replace(' ', "%20").replace(':', "%3A");
        let asset_html = format!(r#"<p><img src="http://asset.localhost/{encoded}"></p>"#);
        let rewritten = rewrite_html_images(&asset_html, None, true);
        assert!(rewritten.contains("data:image/png;base64,"));

        let md_src = format!(
            "# Title\n\n![first](assets/dot.png)\n\n![second](<assets/my shot.png>)\n\n```md\n![ignore](assets/dot.png)\n```\n"
        );
        let single_out = dir.join("single.md");
        let (single_md, embedded_cnt) = build_portable_markdown(
            &md_src,
            Some(&doc.to_string_lossy()),
            &single_out,
            true,
        )
        .unwrap();
        assert_eq!(embedded_cnt, 2);
        assert!(single_md.contains("![first][lm-img-1]"));
        assert!(single_md.contains("![second][lm-img-2]"));
        assert!(single_md.contains("[lm-img-1]: data:image/png;base64,"));
        assert!(single_md.contains("![ignore](assets/dot.png)"));

        let bundle_dir = dir.join("bundle");
        fs::create_dir_all(&bundle_dir).unwrap();
        let bundle_out = bundle_dir.join("out.md");
        let (bundle_md, copied_cnt) = build_portable_markdown(
            &md_src,
            Some(&doc.to_string_lossy()),
            &bundle_out,
            false,
        )
        .unwrap();
        assert_eq!(copied_cnt, 2);
        assert!(bundle_md.contains("![first](./assets/dot.png)"));
        assert!(bundle_md.contains("![second](<./assets/my shot.png>)"));
        assert!(bundle_dir.join("assets").join("dot.png").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
