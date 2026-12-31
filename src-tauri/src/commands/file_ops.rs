use base64::{engine::general_purpose::STANDARD, Engine};
use encoding_rs::{GBK, UTF_16BE, UTF_16LE, UTF_8};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::AppState;

static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_OPEN_FILE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_SCAN_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_WORKSPACE_DEPTH: usize = 32;
const MAX_WORKSPACE_DIRS: usize = 20_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileReadResult {
    pub path: String,
    pub content: String,
    pub encoding: String,
    pub line_ending: String,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftEntry {
    pub tab_id: String,
    pub file_path: Option<String>,
    pub title: String,
    pub content: String,
    pub encoding: String,
    pub line_ending: String,
    pub is_dirty: bool,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchHit {
    pub path: String,
    pub rel_path: String,
    pub line: u32,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTagGroup {
    pub tag: String,
    pub count: usize,
    pub hits: Vec<WorkspaceSearchHit>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplaceResult {
    pub files_modified: usize,
    pub replacements: usize,
    pub modified_paths: Vec<String>,
    pub failed_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCleanupResult {
    pub target_dir: String,
    pub files: Vec<String>,
    pub total_bytes: u64,
    pub moved_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateItem {
    pub name: String,
    pub path: String,
    pub content: String,
}

/// Resolve app data directory with portable-mode priority (no admin rights ever needed).
pub fn resolve_data_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let portable_marker = dir.join("portable.marker");
            let portable_data = dir.join("data");
            if portable_marker.exists() || portable_data.is_dir() {
                let _ = fs::create_dir_all(&portable_data);
                return portable_data;
            }
        }
    }

    #[cfg(windows)]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let dir = PathBuf::from(local_app_data).join("LiteMark");
        let _ = fs::create_dir_all(&dir);
        return dir;
    }

    let fallback = std::env::temp_dir().join("LiteMark");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

pub fn decode_markdown_bytes_checked(bytes: &[u8]) -> (String, String, String, bool) {
    let (raw_text, encoding, had_lossy) = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let (decoded, _, had_errors) = UTF_8.decode(&bytes[3..]);
        if !had_errors {
            (decoded.into_owned(), "UTF-8-BOM".to_string(), false)
        } else {
            (
                String::from_utf8_lossy(&bytes[3..]).into_owned(),
                "UTF-8-BOM".to_string(),
                true,
            )
        }
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        let (decoded, had_errors) = UTF_16LE.decode_without_bom_handling(&bytes[2..]);
        (decoded.into_owned(), "UTF-16LE".to_string(), had_errors)
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        let (decoded, had_errors) = UTF_16BE.decode_without_bom_handling(&bytes[2..]);
        (decoded.into_owned(), "UTF-16BE".to_string(), had_errors)
    } else if let Ok(utf8) = std::str::from_utf8(bytes) {
        (utf8.to_string(), "UTF-8".to_string(), false)
    } else {
        let (decoded, _, had_errors) = GBK.decode(bytes);
        if !had_errors {
            (decoded.into_owned(), "GBK".to_string(), false)
        } else {
            (
                String::from_utf8_lossy(bytes).into_owned(),
                "UTF-8".to_string(),
                true,
            )
        }
    };

    let line_ending = if raw_text.contains("\r\n") {
        "CRLF".to_string()
    } else {
        "LF".to_string()
    };

    let normalized = raw_text.replace("\r\n", "\n").replace('\r', "\n");
    (normalized, encoding, line_ending, had_lossy)
}

pub fn decode_markdown_bytes(bytes: &[u8]) -> (String, String, String) {
    let (text, enc, eol, _) = decode_markdown_bytes_checked(bytes);
    (text, enc, eol)
}

pub fn encode_markdown_text_checked(
    content: &str,
    encoding: &str,
    line_ending: &str,
) -> Result<Vec<u8>, String> {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let formatted = if line_ending.eq_ignore_ascii_case("CRLF") {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    };

    match encoding.to_uppercase().as_str() {
        "UTF-8-BOM" => {
            let mut out = vec![0xEF, 0xBB, 0xBF];
            out.extend_from_slice(formatted.as_bytes());
            Ok(out)
        }
        "UTF-16LE" => {
            let mut out = vec![0xFF, 0xFE];
            for u in formatted.encode_utf16() {
                out.extend_from_slice(&u.to_le_bytes());
            }
            Ok(out)
        }
        "UTF-16BE" => {
            let mut out = vec![0xFE, 0xFF];
            for u in formatted.encode_utf16() {
                out.extend_from_slice(&u.to_be_bytes());
            }
            Ok(out)
        }
        "GBK" => {
            let (cow, _, had_unmappable) = GBK.encode(&formatted);
            if had_unmappable {
                return Err(
                    "内容包含 GBK 无法表示的字符（如 Emoji 或特殊符号），请先切换编码为 UTF-8 后再保存"
                        .into(),
                );
            }
            Ok(cow.into_owned())
        }
        _ => Ok(formatted.into_bytes()),
    }
}

#[cfg(test)]
pub fn encode_markdown_text(content: &str, encoding: &str, line_ending: &str) -> Vec<u8> {
    encode_markdown_text_checked(content, encoding, line_ending)
        .unwrap_or_else(|_| content.as_bytes().to_vec())
}

#[tauri::command]
pub fn read_markdown_file(path: String, state: State<'_, AppState>) -> Result<FileReadResult, String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Ok(FileReadResult {
            path,
            content: String::new(),
            encoding: "UTF-8".into(),
            line_ending: "CRLF".into(),
            exists: false,
        });
    }
    if target.is_dir() {
        return Err(format!("目标是目录而非文件: {path}"));
    }
    if let Ok(meta) = fs::metadata(&target) {
        if meta.len() > MAX_OPEN_FILE_BYTES {
            return Err(format!(
                "文件过大（{} MB），超过安全读取上限（50 MB）",
                meta.len() / (1024 * 1024)
            ));
        }
    }

    let bytes = fs::read(&target).map_err(|e| format!("无法读取文件 {path}: {e}"))?;
    let (content, encoding, line_ending) = decode_markdown_bytes(&bytes);
    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.watch_file(&target);
        }
    }

    Ok(FileReadResult {
        path,
        content,
        encoding,
        line_ending,
        exists: true,
    })
}

#[tauri::command]
pub fn write_markdown_file(
    path: String,
    content: String,
    encoding: String,
    line_ending: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }

    let bytes = encode_markdown_text_checked(&content, &encoding, &line_ending)?;

    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.suppress_briefly(&target);
        }
    }

    write_atomic(&target, &bytes).map_err(|e| format!("保存文件失败 {path}: {e}"))?;

    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.watch_file(&target);
        }
    }

    Ok(())
}

#[tauri::command]
pub fn watch_markdown_file(path: String, state: State<'_, AppState>) {
    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.watch_file(Path::new(&path));
        }
    }
}

#[tauri::command]
pub fn unwatch_markdown_file(path: String, state: State<'_, AppState>) {
    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.unwatch_file(Path::new(&path));
        }
    }
}

#[tauri::command]
pub fn watch_workspace_dir(dir_path: String, state: State<'_, AppState>) {
    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.watch_workspace(Path::new(&dir_path));
        }
    }
}

#[tauri::command]
pub fn unwatch_workspace_dir(state: State<'_, AppState>) {
    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.unwatch_workspace();
        }
    }
}

#[tauri::command]
pub fn is_directory(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[tauri::command]
pub fn rename_markdown_file(
    old_path: String,
    new_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let old_p = PathBuf::from(&old_path);
    let new_p = PathBuf::from(&new_path);

    if !old_p.exists() {
        return Err(format!("原文件不存在: {old_path}"));
    }
    let is_case_only_rename = old_p
        .to_string_lossy()
        .replace('/', "\\")
        .eq_ignore_ascii_case(&new_p.to_string_lossy().replace('/', "\\"));
    if new_p.exists() && !is_case_only_rename {
        return Err(format!("目标文件已存在: {new_path}"));
    }
    if let Some(parent) = new_p.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }

    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.suppress_briefly(&old_p);
            w.suppress_briefly(&new_p);
        }
    }

    fs::rename(&old_p, &new_p).map_err(|e| format!("重命名失败: {e}"))?;

    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.unwatch_file(&old_p);
            w.watch_file(&new_p);
        }
    }

    Ok(new_p.to_string_lossy().into_owned())
}

pub(crate) fn write_atomic(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    // Follow existing symlink so atomic rename updates the link target rather than replacing the symlink itself.
    let actual_target = if target
        .symlink_metadata()
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf())
    } else {
        target.to_path_buf()
    };

    let parent = actual_target.parent().unwrap_or_else(|| Path::new("."));
    let pid = std::process::id();
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".lm.{pid}.{seq}.tmp"));
    if let Err(write_err) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(write_err);
    }

    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..3 {
        match fs::rename(&tmp, &actual_target) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 2 {
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp);
    Err(last_err.unwrap_or_else(|| std::io::Error::other("atomic rename failed")))
}

/// Validate `assets_dir` strictly as a relative subdirectory path (no drive prefix, root slash, or `..`).
pub(crate) fn sanitize_relative_assets_dir(assets_dir: Option<&str>) -> PathBuf {
    let raw = assets_dir.map(str::trim).unwrap_or("");
    if raw.is_empty() {
        return PathBuf::from("assets");
    }
    let mut clean = PathBuf::new();
    for comp in Path::new(raw).components() {
        match comp {
            Component::Normal(seg) if !seg.is_empty() => clean.push(seg),
            _ => return PathBuf::from("assets"),
        }
    }
    if clean.as_os_str().is_empty() {
        PathBuf::from("assets")
    } else {
        clean
    }
}

fn save_image_bytes(
    doc_path: Option<String>,
    suggested_name: Option<&str>,
    bytes: &[u8],
    assets_dir: Option<String>,
) -> Result<String, String> {
    let sanitized = sanitize_image_filename(suggested_name.unwrap_or("image.png"));
    let folder_rel = sanitize_relative_assets_dir(assets_dir.as_deref());
    let folder_str = folder_rel.to_string_lossy().replace('\\', "/");

    let (target_dir, markdown_prefix) = match doc_path.as_deref().filter(|s| !s.is_empty()) {
        Some(p) => {
            let parent = Path::new(p)
                .parent()
                .ok_or_else(|| "无法解析文档目录".to_string())?;
            (parent.join(&folder_rel), Some(folder_str))
        }
        None => (resolve_data_dir().join("temp_assets"), None),
    };

    fs::create_dir_all(&target_dir).map_err(|e| format!("创建图片目录失败: {e}"))?;
    let final_path = unique_file_path(&target_dir, &sanitized);
    fs::write(&final_path, bytes).map_err(|e| format!("保存图片失败: {e}"))?;

    let file_name = final_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("image.png");
    if let Some(prefix) = markdown_prefix {
        Ok(format!("{prefix}/{file_name}"))
    } else {
        Ok(final_path.to_string_lossy().replace('\\', "/"))
    }
}

#[tauri::command]
pub fn save_image_asset(
    doc_path: Option<String>,
    suggested_name: Option<String>,
    base64_data: String,
    assets_dir: Option<String>,
) -> Result<String, String> {
    let raw_b64 = base64_data
        .split_once(",")
        .map(|(_, data)| data)
        .unwrap_or(base64_data.as_str());
    let bytes = STANDARD
        .decode(raw_b64.trim())
        .map_err(|e| format!("图片 Base64 解码失败: {e}"))?;
    save_image_bytes(doc_path, suggested_name.as_deref(), &bytes, assets_dir)
}

#[tauri::command]
pub fn save_image_from_path(
    doc_path: Option<String>,
    source_path: String,
    assets_dir: Option<String>,
) -> Result<String, String> {
    let src = Path::new(&source_path);
    let bytes = fs::read(src).map_err(|e| format!("读取图片失败 {source_path}: {e}"))?;
    let suggested = src.file_name().and_then(|n| n.to_str());
    save_image_bytes(doc_path, suggested, &bytes, assets_dir)
}

fn is_reparse_or_symlink(entry: &fs::DirEntry) -> bool {
    entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(false)
}

fn read_filtered_dir_entries(dir: &Path) -> Result<Vec<WorkspaceEntry>, String> {
    if !dir.is_dir() {
        return Err(format!("目录不存在: {}", dir.display()));
    }

    let read_dir = fs::read_dir(dir).map_err(|e| format!("读取目录失败 {}: {e}", dir.display()))?;
    let mut entries: Vec<WorkspaceEntry> = Vec::new();
    for item in read_dir.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let is_dir = path.is_dir();
        if is_dir {
            if matches!(name.as_str(), "node_modules" | "target" | "dist") {
                continue;
            }
        } else {
            let ext_ok = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| matches!(s.to_ascii_lowercase().as_str(), "md" | "markdown" | "mdown" | "txt"))
                .unwrap_or(false);
            if !ext_ok {
                continue;
            }
        }
        entries.push(WorkspaceEntry {
            name,
            path: path.to_string_lossy().into_owned(),
            is_dir,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
pub fn list_workspace_entries(dir_path: String) -> Result<Vec<WorkspaceEntry>, String> {
    read_filtered_dir_entries(Path::new(&dir_path))
}

pub(crate) fn list_workspace_files_recursive_sync(
    root_path: &str,
    max_files: Option<usize>,
) -> Result<Vec<WorkspaceEntry>, String> {
    let root = PathBuf::from(root_path);
    if !root.is_dir() {
        return Err(format!("目录不存在: {root_path}"));
    }
    let limit = max_files.unwrap_or(2000).clamp(1, 10000);
    let mut visited_dirs: HashSet<PathBuf> = HashSet::new();
    let root_canon = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
    visited_dirs.insert(root_canon);

    let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
    let mut files: Vec<WorkspaceEntry> = Vec::new();
    let mut dirs_scanned = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        if dirs_scanned >= MAX_WORKSPACE_DIRS {
            break;
        }
        dirs_scanned += 1;

        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };
        for item in read_dir.flatten() {
            let path = item.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            if is_reparse_or_symlink(&item) {
                // Skip symlink/NTFS junction directories to prevent cycle infinite loops
                if path.is_dir() {
                    continue;
                }
            }
            let is_dir = item.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
            if is_dir {
                if depth >= MAX_WORKSPACE_DEPTH
                    || matches!(name.as_str(), "node_modules" | "target" | "dist")
                {
                    continue;
                }
                let canon = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                if visited_dirs.insert(canon) {
                    stack.push((path, depth + 1));
                }
            } else {
                let ext_ok = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|s| {
                        matches!(
                            s.to_ascii_lowercase().as_str(),
                            "md" | "markdown" | "mdown" | "txt"
                        )
                    })
                    .unwrap_or(false);
                if !ext_ok {
                    continue;
                }
                let rel = path
                    .strip_prefix(&root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or(name);
                files.push(WorkspaceEntry {
                    name: rel,
                    path: path.to_string_lossy().into_owned(),
                    is_dir: false,
                });
                if files.len() >= limit {
                    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
                    return Ok(files);
                }
            }
        }
    }

    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(files)
}

#[tauri::command]
pub async fn list_workspace_files_recursive(
    root_path: String,
    max_files: Option<usize>,
) -> Result<Vec<WorkspaceEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_workspace_files_recursive_sync(&root_path, max_files)
    })
    .await
    .map_err(|e| format!("扫描工作区失败: {e}"))?
}

fn replace_literal(
    text: &str,
    needle: &str,
    replacement: &str,
    case_sensitive: bool,
) -> (String, usize) {
    if needle.is_empty() {
        return (text.to_string(), 0);
    }
    if case_sensitive {
        let count = text.matches(needle).count();
        if count == 0 {
            return (text.to_string(), 0);
        }
        return (text.replace(needle, replacement), count);
    }

    let needle_chars: Vec<char> = needle.chars().flat_map(|c| c.to_lowercase()).collect();
    if needle_chars.is_empty() {
        return (text.to_string(), 0);
    }

    let mut out = String::with_capacity(text.len());
    let mut count = 0usize;
    let mut cursor = 0usize;

    while cursor < text.len() {
        let slice = &text[cursor..];
        let mut match_end_rel: Option<usize> = None;
        let mut matched_len = 0usize;
        let mut ci = slice.char_indices();

        'probe: loop {
            if matched_len == needle_chars.len() {
                match_end_rel = Some(ci.next().map(|(i, _)| i).unwrap_or(slice.len()));
                break;
            }
            let Some((_, ch)) = ci.next() else {
                break;
            };
            for lc in ch.to_lowercase() {
                if matched_len >= needle_chars.len() || lc != needle_chars[matched_len] {
                    break 'probe;
                }
                matched_len += 1;
            }
        }

        if let Some(end_rel) = match_end_rel {
            out.push_str(replacement);
            count += 1;
            cursor += end_rel;
        } else if let Some(ch) = slice.chars().next() {
            out.push(ch);
            cursor += ch.len_utf8();
        } else {
            break;
        }
    }

    (out, count)
}

pub(crate) fn search_workspace_text_sync(
    root_path: &str,
    query: &str,
    max_results: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let sensitive = case_sensitive.unwrap_or(false);
    let needle = if sensitive {
        query.to_string()
    } else {
        query.to_lowercase()
    };
    let limit = max_results.unwrap_or(200).clamp(1, 1000);
    let files = list_workspace_files_recursive_sync(root_path, Some(2000))?;
    let mut hits: Vec<WorkspaceSearchHit> = Vec::new();

    for file in files {
        if let Ok(meta) = fs::metadata(&file.path) {
            if meta.len() > MAX_SCAN_FILE_BYTES {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&file.path) else {
            continue;
        };
        let (text, _, _) = decode_markdown_bytes(&bytes);
        for (idx, line_str) in text.lines().enumerate() {
            let matched = if sensitive {
                line_str.contains(&needle)
            } else {
                line_str.to_lowercase().contains(&needle)
            };
            if matched {
                let trimmed_line = line_str.trim();
                let snippet: String = trimmed_line.chars().take(120).collect();
                hits.push(WorkspaceSearchHit {
                    path: file.path.clone(),
                    rel_path: file.name.clone(),
                    line: (idx + 1) as u32,
                    snippet,
                });
                if hits.len() >= limit {
                    return Ok(hits);
                }
            }
        }
    }

    Ok(hits)
}

#[tauri::command]
pub async fn search_workspace_text(
    root_path: String,
    query: String,
    max_results: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_workspace_text_sync(&root_path, &query, max_results, case_sensitive)
    })
    .await
    .map_err(|e| format!("搜索工作区失败: {e}"))?
}

pub fn replace_workspace_text_in_dir(
    root_path: &str,
    query: &str,
    replacement: &str,
    case_sensitive: bool,
    skip_paths: &[String],
) -> Result<WorkspaceReplaceResult, String> {
    if query.is_empty() {
        return Ok(WorkspaceReplaceResult::default());
    }
    let skip_set: HashSet<String> = skip_paths
        .iter()
        .map(|p| p.replace('\\', "/").to_lowercase())
        .collect();

    let files = list_workspace_files_recursive_sync(root_path, Some(2000))?;
    let mut result = WorkspaceReplaceResult::default();

    for file in files {
        let norm_key = file.path.replace('\\', "/").to_lowercase();
        if skip_set.contains(&norm_key) {
            continue;
        }
        if let Ok(meta) = fs::metadata(&file.path) {
            if meta.len() > MAX_SCAN_FILE_BYTES {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&file.path) else {
            continue;
        };
        let (text, encoding, line_ending, had_lossy) = decode_markdown_bytes_checked(&bytes);
        if had_lossy {
            // Never overwrite a file whose encoding could not be decoded losslessly.
            continue;
        }
        let (updated, count) = replace_literal(&text, query, replacement, case_sensitive);
        if count == 0 {
            continue;
        }
        let encoded = encode_markdown_text_checked(&updated, &encoding, &line_ending)
            .map_err(|e| format!("替换文件失败 {}: {e}", file.path))?;
        write_atomic(Path::new(&file.path), &encoded)
            .map_err(|e| format!("替换文件失败 {}: {e}", file.path))?;
        result.files_modified += 1;
        result.replacements += count;
        result.modified_paths.push(file.path);
    }

    Ok(result)
}

#[tauri::command]
pub async fn replace_workspace_text(
    root_path: String,
    query: String,
    replacement: String,
    case_sensitive: Option<bool>,
    skip_paths: Option<Vec<String>>,
) -> Result<WorkspaceReplaceResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        replace_workspace_text_in_dir(
            &root_path,
            &query,
            &replacement,
            case_sensitive.unwrap_or(false),
            &skip_paths.unwrap_or_default(),
        )
    })
    .await
    .map_err(|e| format!("批量替换失败: {e}"))?
}

fn strip_note_ext(name: &str) -> &str {
    for ext in [".markdown", ".mdown", ".md", ".txt"] {
        if let Some(stripped) = name.strip_suffix(ext) {
            return stripped;
        }
    }
    name
}

fn line_references_note(
    line: &str,
    file_dir_lower: &str,
    target_abs_lower: &str,
    target_filename: &str,
    target_stem: &str,
    target_rel_path: &str,
    target_rel_stem: &str,
) -> bool {
    let code_spans = inline_code_byte_spans(line);

    // 1. Check [[Wiki]] links (outside inline code)
    let mut pos = 0usize;
    while let Some(rel_open) = line[pos..].find("[[") {
        let open = pos + rel_open;
        if offset_in_spans(&code_spans, open) {
            pos = open + 2;
            continue;
        }
        let inner_start = open + 2;
        let Some(rel_close) = line[inner_start..].find("]]") else {
            break;
        };
        let close = inner_start + rel_close;
        let raw_inner = &line[inner_start..close];
        let target_part = raw_inner
            .split('|')
            .next()
            .unwrap_or("")
            .split('#')
            .next()
            .unwrap_or("")
            .trim()
            .replace('\\', "/")
            .to_lowercase();
        let clean = strip_note_ext(target_part.trim_start_matches("./"));
        if !clean.is_empty()
            && (clean == target_stem
                || clean == target_rel_stem
                || target_rel_stem.ends_with(&format!("/{clean}")))
        {
            return true;
        }
        pos = close + 2;
    }

    // 2. Check standard Markdown [text](dest) links (outside inline code, directory-aware)
    let mut mpos = 0usize;
    while let Some(rel_open) = line[mpos..].find("](") {
        let open = mpos + rel_open;
        let dest_start = open + 2;
        if offset_in_spans(&code_spans, open) {
            mpos = dest_start;
            continue;
        }
        let Some(rel_close) = find_md_link_close(&line[dest_start..]) else {
            mpos = dest_start;
            continue;
        };
        let close = dest_start + rel_close;
        let raw_dest = &line[dest_start..close];
        let (dest_only, _) = split_md_dest_and_title(raw_dest);
        let wrapped_angle = dest_only.starts_with('<') && dest_only.ends_with('>');
        let inner_dest = if wrapped_angle {
            &dest_only[1..dest_only.len() - 1]
        } else {
            dest_only
        };
        let path_part = inner_dest.split('#').next().unwrap_or("");
        let lower_path = percent_decode_bytes(path_part)
            .replace('\\', "/")
            .to_lowercase();
        if !lower_path.is_empty()
            && !lower_path.starts_with("http://")
            && !lower_path.starts_with("https://")
            && !lower_path.starts_with("mailto:")
        {
            let resolved_lower = resolve_lexical_norm_path(file_dir_lower, &lower_path);
            let trimmed = lower_path.trim_start_matches("./");
            let matches_target = if !file_dir_lower.is_empty() {
                resolved_lower == target_abs_lower
            } else {
                trimmed == target_filename || trimmed == target_rel_path
            };
            if matches_target {
                return true;
            }
        }
        mpos = close + 1;
    }

    false
}

pub fn find_workspace_backlinks_in_dir(
    root_path: &str,
    target_path: &str,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    let target_norm = target_path.replace('\\', "/").to_lowercase();
    let target_filename = target_norm
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_string();
    if target_filename.is_empty() {
        return Ok(Vec::new());
    }
    let target_stem = strip_note_ext(&target_filename).to_string();
    let target_rel_path = strip_root_prefix_case_insensitive(root_path, target_path)
        .map(|s| s.to_lowercase())
        .unwrap_or_else(|| target_filename.clone());
    let target_rel_stem = strip_note_ext(&target_rel_path).to_string();

    let files = list_workspace_files_recursive_sync(root_path, Some(2000))?;
    let mut hits: Vec<WorkspaceSearchHit> = Vec::new();

    for file in files {
        let f_lower = file.path.replace('\\', "/").to_lowercase();
        if f_lower == target_norm {
            continue;
        }
        if let Ok(meta) = fs::metadata(&file.path) {
            if meta.len() > MAX_SCAN_FILE_BYTES {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&file.path) else {
            continue;
        };
        let (text, _, _) = decode_markdown_bytes(&bytes);
        let file_dir_lower = f_lower.rfind('/').map(|i| &f_lower[..i]).unwrap_or("");
        let mut active_fence: Option<(char, usize)> = None;
        for (idx, line_str) in text.lines().enumerate() {
            if update_fence_state(line_str, &mut active_fence) || active_fence.is_some() {
                continue;
            }
            if line_references_note(
                line_str,
                file_dir_lower,
                &target_norm,
                &target_filename,
                &target_stem,
                &target_rel_path,
                &target_rel_stem,
            ) {
                let snippet: String = line_str.trim().chars().take(120).collect();
                hits.push(WorkspaceSearchHit {
                    path: file.path.clone(),
                    rel_path: file.name.clone(),
                    line: (idx + 1) as u32,
                    snippet,
                });
                if hits.len() >= 100 {
                    return Ok(hits);
                }
            }
        }
    }

    Ok(hits)
}

#[tauri::command]
pub async fn find_workspace_backlinks(
    root_path: String,
    target_path: String,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        find_workspace_backlinks_in_dir(&root_path, &target_path)
    })
    .await
    .map_err(|e| format!("检索反向链接失败: {e}"))?
}

fn update_fence_state(line: &str, active: &mut Option<(char, usize)>) -> bool {
    let trimmed_start = line.trim_start_matches([' ', '\t']);
    let indent = line.len() - trimmed_start.len();
    if indent > 3 {
        return false;
    }
    let Some(first) = trimmed_start.chars().next() else {
        return false;
    };
    if first != '`' && first != '~' {
        return false;
    }
    let run = trimmed_start.chars().take_while(|&c| c == first).count();
    if run < 3 {
        return false;
    }
    let rest = &trimmed_start[run..];
    if let Some((open_ch, open_len)) = *active {
        if first == open_ch && run >= open_len && rest.trim().is_empty() {
            *active = None;
            return true;
        }
        return false;
    }
    // CommonMark: backtick fence info string cannot contain backticks (prevents ```` ```inline``` ```` opening a fence)
    if first == '`' && rest.contains('`') {
        return false;
    }
    *active = Some((first, run));
    true
}

fn inline_code_byte_spans(line: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let bytes = line.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let mut run = 1usize;
            while i + run < bytes.len() && bytes[i + run] == b'`' {
                run += 1;
            }
            let mut j = i + run;
            let mut closed = None;
            while j < bytes.len() {
                if bytes[j] == b'`' {
                    let mut crun = 1usize;
                    while j + crun < bytes.len() && bytes[j + crun] == b'`' {
                        crun += 1;
                    }
                    if crun == run {
                        closed = Some(j + crun);
                        break;
                    }
                    j += crun;
                } else {
                    j += 1;
                }
            }
            if let Some(end) = closed {
                spans.push((i, end));
                i = end;
                continue;
            }
            i += run;
        } else {
            i += 1;
        }
    }
    spans
}

fn offset_in_spans(spans: &[(usize, usize)], pos: usize) -> bool {
    spans.iter().any(|&(s, e)| pos >= s && pos < e)
}

fn find_md_link_close(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'<' {
        let angle_start = i;
        i += 1;
        let mut closed_angle = false;
        while i < bytes.len() && bytes[i] != b'\n' {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                i += 2;
            } else if bytes[i] == b'>' {
                i += 1;
                closed_angle = true;
                break;
            } else {
                i += 1;
            }
        }
        if !closed_angle {
            i = angle_start + 1;
        }
    }
    let mut paren_depth = 0usize;
    let mut in_quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if let Some(q) = in_quote {
            if b == q {
                in_quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            // Only enter title quote mode after whitespace so apostrophes like `don't.md` don't break parsing
            b'"' | b'\'' if i > 0 && bytes[i - 1].is_ascii_whitespace() => in_quote = Some(b),
            b'(' => paren_depth += 1,
            b')' => {
                if paren_depth == 0 {
                    return Some(i);
                }
                paren_depth -= 1;
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn is_tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '/')
}

fn extract_tags_from_line(line: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let code_spans = inline_code_byte_spans(line);
    let chars: Vec<(usize, char)> = line.char_indices().collect();
    let mut i = 0usize;

    while i < chars.len() {
        let (byte_pos, ch) = chars[i];
        if ch == '#' && !offset_in_spans(&code_spans, byte_pos) {
            // Require `#` at line start or after whitespace/opening bracket/CJK punctuation (avoids URL#anchor and `[text](#anchor)`)
            let prev_ok = i == 0 || {
                let prev = chars[i - 1].1;
                let is_md_anchor = prev == '(' && i >= 2 && chars[i - 2].1 == ']';
                !is_md_anchor
                    && (prev.is_whitespace()
                        || matches!(prev, '(' | '[' | '（' | '【' | ',' | '，' | '、' | ';' | '；'))
            };
            if prev_ok && i + 1 < chars.len() {
                let next_ch = chars[i + 1].1;
                // Skip Markdown headings (`# Title`, `## Title`) and numeric fragments (`#123`)
                if next_ch != '#' && !next_ch.is_whitespace() && is_tag_char(next_ch) {
                    let start_byte = chars[i + 1].0;
                    let mut j = i + 1;
                    while j < chars.len() && is_tag_char(chars[j].1) {
                        j += 1;
                    }
                    let end_byte = if j < chars.len() { chars[j].0 } else { line.len() };
                    let raw = line[start_byte..end_byte].trim_end_matches(['/', '-']);
                    let has_letter = raw.chars().any(|c| c.is_alphabetic());
                    let looks_like_hex_color = matches!(raw.len(), 3 | 4 | 6 | 8)
                        && raw.bytes().all(|b| b.is_ascii_hexdigit());
                    if !raw.is_empty() && has_letter && !looks_like_hex_color {
                        tags.push(raw.to_string());
                    }
                    i = j;
                    continue;
                }
            }
        }
        i += 1;
    }

    tags
}

pub fn find_workspace_tags_in_dir(root_path: &str) -> Result<Vec<WorkspaceTagGroup>, String> {
    let files = list_workspace_files_recursive_sync(root_path, Some(2000))?;
    let mut map: std::collections::HashMap<String, (String, Vec<WorkspaceSearchHit>)> =
        std::collections::HashMap::new();

    for file in files {
        if let Ok(meta) = fs::metadata(&file.path) {
            if meta.len() > MAX_SCAN_FILE_BYTES {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&file.path) else {
            continue;
        };
        let (text, _, _) = decode_markdown_bytes(&bytes);
        let lines_vec: Vec<&str> = text.lines().collect();
        let start_idx = if lines_vec.first().map(|l| l.trim()) == Some("---") {
            lines_vec
                .iter()
                .enumerate()
                .skip(1)
                .find(|(_, l)| matches!(l.trim(), "---" | "..."))
                .map(|(close_i, _)| close_i + 1)
                .unwrap_or(0)
        } else {
            0
        };
        let mut active_fence: Option<(char, usize)> = None;
        let mut seen_in_file: HashSet<String> = HashSet::new();

        for (idx, line_str) in lines_vec.iter().enumerate().skip(start_idx) {
            if update_fence_state(line_str, &mut active_fence) || active_fence.is_some() {
                continue;
            }
            let trimmed = line_str.trim();

            for tag in extract_tags_from_line(line_str) {
                let key = tag.to_lowercase();
                if !seen_in_file.insert(key.clone()) {
                    continue;
                }
                let snippet: String = trimmed.chars().take(120).collect();
                let entry = map.entry(key).or_insert_with(|| (tag, Vec::new()));
                if entry.1.len() < 80 {
                    entry.1.push(WorkspaceSearchHit {
                        path: file.path.clone(),
                        rel_path: file.name.clone(),
                        line: (idx + 1) as u32,
                        snippet,
                    });
                }
            }
        }
    }

    let mut groups: Vec<WorkspaceTagGroup> = map
        .into_values()
        .map(|(tag, hits)| {
            let count = hits.len();
            WorkspaceTagGroup { tag, count, hits }
        })
        .collect();
    groups.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.tag.to_lowercase().cmp(&b.tag.to_lowercase()))
    });
    groups.truncate(200);
    Ok(groups)
}

#[tauri::command]
pub async fn find_workspace_tags(root_path: String) -> Result<Vec<WorkspaceTagGroup>, String> {
    tauri::async_runtime::spawn_blocking(move || find_workspace_tags_in_dir(&root_path))
        .await
        .map_err(|e| format!("检索工作区标签失败: {e}"))?
}

fn resolve_lexical_norm_path(base_dir_norm: &str, rel_norm: &str) -> String {
    let is_abs_rel = rel_norm.contains(':') || rel_norm.starts_with("//") || rel_norm.starts_with('/');
    let source_prefix = if is_abs_rel { rel_norm } else { base_dir_norm };
    let is_unc = source_prefix.starts_with("//");
    let is_posix = !is_unc && source_prefix.starts_with('/');
    let min_depth = if is_unc {
        2
    } else if is_posix {
        0
    } else {
        1
    };

    let mut parts: Vec<&str> = if is_abs_rel {
        Vec::new()
    } else {
        base_dir_norm
            .split('/')
            .filter(|s| !s.is_empty())
            .collect()
    };
    for seg in rel_norm.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if parts.len() > min_depth {
                    parts.pop();
                }
            }
            other => parts.push(other),
        }
    }
    let joined = parts.join("/");
    if is_unc {
        format!("//{joined}")
    } else if is_posix {
        format!("/{joined}")
    } else {
        joined
    }
}

fn split_md_dest_and_title(raw_dest: &str) -> (&str, &str) {
    let trimmed = raw_dest.trim();
    if trimmed.starts_with('<') {
        if let Some(gt) = trimmed.find('>') {
            return (&trimmed[..=gt], &trimmed[gt + 1..]);
        }
    }
    for (idx, ch) in trimmed.char_indices() {
        if ch.is_whitespace() {
            let rest = trimmed[idx..].trim_start();
            if rest.starts_with('"') || rest.starts_with('\'') || rest.starts_with('(') {
                return (&trimmed[..idx], &trimmed[idx..]);
            }
        }
    }
    (trimmed, "")
}

fn strip_root_prefix_case_insensitive(root_path: &str, target_path: &str) -> Option<String> {
    let root_norm = root_path.replace('\\', "/");
    let root_segs: Vec<&str> = root_norm.split('/').filter(|s| !s.is_empty()).collect();
    let target_norm = target_path.replace('\\', "/");
    let target_segs: Vec<&str> = target_norm.split('/').filter(|s| !s.is_empty()).collect();
    if target_segs.len() <= root_segs.len() {
        return None;
    }
    for (r, t) in root_segs.iter().zip(target_segs.iter()) {
        if r.to_lowercase() != t.to_lowercase() {
            return None;
        }
    }
    Some(target_segs[root_segs.len()..].join("/"))
}

fn rewrite_note_links_on_line(
    line: &str,
    file_dir_lower: &str,
    old_abs_lower: &str,
    old_filename_lower: &str,
    old_stem_lower: &str,
    old_rel_path_lower: &str,
    old_rel_stem_lower: &str,
    new_filename: &str,
    new_stem: &str,
    new_rel_stem: &str,
) -> (String, usize) {
    let mut count = 0usize;
    let code_spans_orig = inline_code_byte_spans(line);

    // 1. Rewrite [[Wiki]] links (skip inline backtick spans)
    let mut after_wiki = String::with_capacity(line.len());
    let mut pos = 0usize;
    while let Some(rel_open) = line[pos..].find("[[") {
        let open = pos + rel_open;
        let inner_start = open + 2;
        if offset_in_spans(&code_spans_orig, open) {
            after_wiki.push_str(&line[pos..inner_start]);
            pos = inner_start;
            continue;
        }
        let Some(rel_close) = line[inner_start..].find("]]") else {
            break;
        };
        let close = inner_start + rel_close;
        let inner = &line[inner_start..close];

        let (target_and_anchor, alias_suffix) = match inner.find('|') {
            Some(i) => (&inner[..i], &inner[i..]),
            None => (inner, ""),
        };
        let (raw_target, anchor_suffix) = match target_and_anchor.find('#') {
            Some(i) => (&target_and_anchor[..i], &target_and_anchor[i..]),
            None => (target_and_anchor, ""),
        };
        let trimmed_target = raw_target.trim();
        let norm_lower = trimmed_target.replace('\\', "/").to_lowercase();
        let clean_lower = strip_note_ext(norm_lower.trim_start_matches("./"));

        let replaced_target: Option<String> = if clean_lower == old_stem_lower {
            Some(new_stem.to_string())
        } else if clean_lower == old_rel_stem_lower {
            Some(new_rel_stem.to_string())
        } else if !clean_lower.is_empty() && old_rel_stem_lower.ends_with(&format!("/{clean_lower}"))
        {
            Some(new_rel_stem.to_string())
        } else {
            None
        };

        after_wiki.push_str(&line[pos..inner_start]);
        if let Some(next_t) = replaced_target {
            after_wiki.push_str(&next_t);
            after_wiki.push_str(anchor_suffix);
            after_wiki.push_str(alias_suffix);
            count += 1;
        } else {
            after_wiki.push_str(inner);
        }
        after_wiki.push_str("]]");
        pos = close + 2;
    }
    after_wiki.push_str(&line[pos..]);

    // 2. Rewrite Markdown [text](dest) links (skip inline code, support balanced parens & titles)
    let code_spans_md = inline_code_byte_spans(&after_wiki);
    let mut final_line = String::with_capacity(after_wiki.len());
    let mut mpos = 0usize;
    while let Some(rel_open) = after_wiki[mpos..].find("](") {
        let open = mpos + rel_open;
        let dest_start = open + 2;
        if offset_in_spans(&code_spans_md, open) {
            final_line.push_str(&after_wiki[mpos..dest_start]);
            mpos = dest_start;
            continue;
        }
        let Some(rel_close) = find_md_link_close(&after_wiki[dest_start..]) else {
            final_line.push_str(&after_wiki[mpos..dest_start]);
            mpos = dest_start;
            continue;
        };
        let close = dest_start + rel_close;
        let raw_dest = &after_wiki[dest_start..close];
        let (dest_only, title_suffix) = split_md_dest_and_title(raw_dest);
        let wrapped_angle = dest_only.starts_with('<') && dest_only.ends_with('>');
        let inner_dest = if wrapped_angle {
            &dest_only[1..dest_only.len() - 1]
        } else {
            dest_only
        };
        let (path_part, anchor_suffix) = match inner_dest.find('#') {
            Some(i) => (&inner_dest[..i], &inner_dest[i..]),
            None => (inner_dest, ""),
        };
        let decoded_path = percent_decode_bytes(path_part).replace('\\', "/");
        let lower_path = decoded_path.to_lowercase();
        let is_remote = lower_path.starts_with("http://")
            || lower_path.starts_with("https://")
            || lower_path.starts_with("mailto:");

        let mut next_dest: Option<String> = None;
        if !is_remote && !lower_path.is_empty() {
            let resolved_lower = resolve_lexical_norm_path(file_dir_lower, &lower_path);
            let trimmed_rel = lower_path.trim_start_matches("./");
            let matches_target = if !file_dir_lower.is_empty() {
                resolved_lower == old_abs_lower
            } else {
                trimmed_rel == old_filename_lower || trimmed_rel == old_rel_path_lower
            };
            if matches_target {
                let norm_orig = path_part.replace('\\', "/");
                let safe_new_filename = new_filename.replace('%', "%25").replace('#', "%23");
                let replaced_path = match norm_orig.rfind('/') {
                    Some(slash_idx) => format!("{}{}", &norm_orig[..=slash_idx], safe_new_filename),
                    None => safe_new_filename,
                };
                let needs_angle = wrapped_angle
                    || replaced_path.contains(' ')
                    || replaced_path.contains('(')
                    || replaced_path.contains(')');
                let encoded = if needs_angle {
                    format!("<{replaced_path}{anchor_suffix}>{title_suffix}")
                } else {
                    format!("{replaced_path}{anchor_suffix}{title_suffix}")
                };
                next_dest = Some(encoded);
            }
        }

        final_line.push_str(&after_wiki[mpos..dest_start]);
        if let Some(nd) = next_dest {
            final_line.push_str(&nd);
            count += 1;
        } else {
            final_line.push_str(raw_dest);
        }
        final_line.push(')');
        mpos = close + 1;
    }
    final_line.push_str(&after_wiki[mpos..]);

    (final_line, count)
}

pub fn rewrite_workspace_note_links_in_dir(
    root_path: &str,
    old_path: &str,
    new_path: &str,
    skip_paths: &[String],
    watcher: Option<&crate::watcher::FileWatcherManager>,
) -> Result<WorkspaceReplaceResult, String> {
    let old_norm = old_path.replace('\\', "/");
    let new_norm = new_path.replace('\\', "/");
    let old_lower = old_norm.to_lowercase();
    let new_lower = new_norm.to_lowercase();

    let old_filename_lower = old_lower.rsplit('/').next().unwrap_or("").to_string();
    let new_filename = new_norm.rsplit('/').next().unwrap_or("").to_string();
    if old_filename_lower.is_empty() || new_filename.is_empty() {
        return Ok(WorkspaceReplaceResult::default());
    }
    let old_stem_lower = strip_note_ext(&old_filename_lower).to_string();
    let new_stem = strip_note_ext(&new_filename).to_string();
    let old_rel_path_lower = strip_root_prefix_case_insensitive(root_path, old_path)
        .map(|s| s.to_lowercase())
        .unwrap_or_else(|| old_filename_lower.clone());
    let old_rel_stem_lower = strip_note_ext(&old_rel_path_lower).to_string();
    let new_rel_path = strip_root_prefix_case_insensitive(root_path, new_path)
        .unwrap_or_else(|| new_filename.clone());
    let new_rel_stem = strip_note_ext(&new_rel_path).to_string();

    let skip_set: HashSet<String> = skip_paths
        .iter()
        .map(|p| p.replace('\\', "/").to_lowercase())
        .collect();

    let files = list_workspace_files_recursive_sync(root_path, Some(2000))?;
    let mut result = WorkspaceReplaceResult::default();
    let mut errors: Vec<String> = Vec::new();

    for file in files {
        let f_lower = file.path.replace('\\', "/").to_lowercase();
        if f_lower == old_lower || f_lower == new_lower || skip_set.contains(&f_lower) {
            continue;
        }
        if let Ok(meta) = fs::metadata(&file.path) {
            if meta.len() > MAX_SCAN_FILE_BYTES {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&file.path) else {
            continue;
        };
        let (text, encoding, line_ending, had_lossy) = decode_markdown_bytes_checked(&bytes);
        if had_lossy {
            continue;
        }

        let file_dir_lower = f_lower
            .rfind('/')
            .map(|i| &f_lower[..i])
            .unwrap_or("");

        let mut active_fence: Option<(char, usize)> = None;
        let mut file_replacements = 0usize;
        let mut out_lines: Vec<String> = Vec::new();
        for line_str in text.split('\n') {
            let clean_line = line_str.strip_suffix('\r').unwrap_or(line_str);
            if update_fence_state(clean_line, &mut active_fence) || active_fence.is_some() {
                out_lines.push(line_str.to_string());
                continue;
            }
            let (rewritten, n) = rewrite_note_links_on_line(
                line_str,
                file_dir_lower,
                &old_lower,
                &old_filename_lower,
                &old_stem_lower,
                &old_rel_path_lower,
                &old_rel_stem_lower,
                &new_filename,
                &new_stem,
                &new_rel_stem,
            );
            file_replacements += n;
            out_lines.push(rewritten);
        }

        if file_replacements == 0 {
            continue;
        }
        let updated = out_lines.join("\n");
        let encoded = match encode_markdown_text_checked(&updated, &encoding, &line_ending) {
            Ok(bytes) => bytes,
            Err(e) => {
                errors.push(format!("{}: {e}", file.name));
                continue;
            }
        };
        let target = PathBuf::from(&file.path);
        if let Some(w) = watcher {
            w.suppress_briefly(&target);
        }
        match write_atomic(&target, &encoded) {
            Ok(()) => {
                result.files_modified += 1;
                result.replacements += file_replacements;
                result.modified_paths.push(file.path);
            }
            Err(e) => {
                errors.push(format!("{}: {e}", file.name));
            }
        }
    }

    if !errors.is_empty() && result.files_modified == 0 {
        return Err(format!("更新链接失败: {}", errors.join("; ")));
    }
    result.failed_files = errors;
    Ok(result)
}

#[tauri::command]
pub async fn rewrite_workspace_note_links(
    root_path: String,
    old_path: String,
    new_path: String,
    skip_paths: Vec<String>,
    state: State<'_, AppState>,
) -> Result<WorkspaceReplaceResult, String> {
    let watcher_clone = state
        .watcher
        .lock()
        .ok()
        .and_then(|g| g.clone());
    tauri::async_runtime::spawn_blocking(move || {
        rewrite_workspace_note_links_in_dir(
            &root_path,
            &old_path,
            &new_path,
            &skip_paths,
            watcher_clone.as_ref(),
        )
    })
    .await
    .map_err(|e| format!("更新工作区引用链接失败: {e}"))?
}

pub fn sanitize_image_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("image.png");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        format!("image_{cleaned}")
    } else {
        cleaned
    }
}

pub fn unique_file_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png");

    for i in 1..10000 {
        let next = dir.join(format!("{stem}_{i}.{ext}"));
        if !next.exists() {
            return next;
        }
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    dir.join(format!("{stem}_{ts}.{ext}"))
}

fn drafts_dir() -> PathBuf {
    let dir = resolve_data_dir().join("drafts");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn sanitize_tab_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect()
}

#[tauri::command]
pub fn save_draft(entry: DraftEntry) -> Result<(), String> {
    let safe_id = sanitize_tab_id(&entry.tab_id);
    if safe_id.is_empty() {
        return Err("无效的 tab_id".into());
    }
    let path = drafts_dir().join(format!("{safe_id}.json"));
    let json = serde_json::to_vec_pretty(&entry).map_err(|e| e.to_string())?;
    write_atomic(&path, &json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_drafts() -> Result<Vec<DraftEntry>, String> {
    let dir = drafts_dir();
    let mut entries = Vec::new();
    let read_dir = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for item in read_dir.flatten() {
        let path = item.path();
        if path.extension().and_then(|s| s.to_str()) == Some("json") {
            if let Ok(bytes) = fs::read(&path) {
                if let Ok(parsed) = serde_json::from_slice::<DraftEntry>(&bytes) {
                    entries.push(parsed);
                }
            }
        }
    }
    entries.sort_by_key(|e| e.updated_at);
    Ok(entries)
}

#[tauri::command]
pub fn clear_draft(tab_id: String) -> Result<(), String> {
    let safe_id = sanitize_tab_id(&tab_id);
    if safe_id.is_empty() {
        return Ok(());
    }
    let path = drafts_dir().join(format!("{safe_id}.json"));
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn prune_drafts_in_dir(dir: &Path, active_tab_ids: &[String]) -> Result<usize, String> {
    let active: HashSet<String> = active_tab_ids
        .iter()
        .map(|id| sanitize_tab_id(id))
        .filter(|id| !id.is_empty())
        .collect();
    let mut removed = 0;
    let read_dir = fs::read_dir(dir).map_err(|e| e.to_string())?;
    for item in read_dir.flatten() {
        let path = item.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !active.contains(stem) && fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

#[tauri::command]
pub fn prune_drafts(active_tab_ids: Vec<String>) -> Result<usize, String> {
    prune_drafts_in_dir(&drafts_dir(), &active_tab_ids)
}

#[tauri::command]
pub fn reveal_in_explorer(path: String, app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("路径不存在: {path}"));
    }
    let abs = if target.is_absolute() {
        target
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(target)
    };
    let normalized = crate::cli::strip_extended_path_prefix(crate::cli::normalize_lexical(&abs));
    app.opener()
        .reveal_item_in_dir(&normalized)
        .map_err(|e| format!("打开资源管理器失败: {e}"))
}

#[tauri::command]
pub fn create_workspace_folder(dir_path: String) -> Result<String, String> {
    let p = PathBuf::from(dir_path.trim());
    if p.as_os_str().is_empty() {
        return Err("文件夹路径不能为空".into());
    }
    if p.exists() {
        return Err(format!("目录已存在: {}", p.display()));
    }
    fs::create_dir_all(&p).map_err(|e| format!("新建文件夹失败: {e}"))?;
    Ok(p.to_string_lossy().into_owned())
}

pub(crate) fn move_path_to_trash_impl(target: &Path) -> Result<(), String> {
    // Use symlink_metadata so broken symlinks can still be trashed without following into targets.
    if fs::symlink_metadata(target).is_err() {
        return Err(format!("路径不存在: {}", target.display()));
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
        };
        use windows::Win32::UI::Shell::{
            FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName,
            FOFX_ADDUNDORECORD, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO,
            FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
        };

        struct ComGuard(bool);
        impl Drop for ComGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { CoUninitialize() };
                }
            }
        }

        // Normalize lexically without canonicalize() so symlinks themselves (never their targets) are deleted.
        let abs = if target.is_absolute() {
            target.to_path_buf()
        } else {
            std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join(target)
        };
        let normalized = crate::cli::strip_extended_path_prefix(crate::cli::normalize_lexical(&abs));
        let win_str = normalized.to_string_lossy().replace('/', "\\");
        if win_str.starts_with(r"\\") {
            return Err("网络共享路径不支持移入系统回收站，请在文件资源管理器中手动删除".into());
        }

        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let _com_guard = ComGuard(hr.is_ok());

            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)
                .map_err(|e| format!("初始化系统回收站失败: {e}"))?;
            let flags = FOF_ALLOWUNDO
                | FOF_NOCONFIRMATION
                | FOF_SILENT
                | FOF_NOERRORUI
                | FOFX_ADDUNDORECORD
                | FOFX_RECYCLEONDELETE
                | FOFX_EARLYFAILURE;
            op.SetOperationFlags(flags)
                .map_err(|e| format!("配置回收站选项失败: {e}"))?;

            let wide = HSTRING::from(win_str.as_str());
            let item: IShellItem = SHCreateItemFromParsingName(&wide, None)
                .map_err(|e| format!("解析待删除路径失败: {e}"))?;
            op.DeleteItem(&item, None)
                .map_err(|e| format!("加入回收站队列失败: {e}"))?;
            op.PerformOperations()
                .map_err(|e| format!("移入回收站失败（文件可能正被占用或所在磁盘不支持回收站）: {e}"))?;
            if op.GetAnyOperationsAborted().map(|b| b.as_bool()).unwrap_or(false) {
                return Err("移入回收站被取消（文件可能正被占用或该磁盘不支持回收站）".into());
            }
        }
        if fs::symlink_metadata(target).is_ok() {
            return Err("目标文件未能移入回收站（可能正被其他程序占用）".into());
        }
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        if target.is_dir() {
            fs::remove_dir_all(target).map_err(|e| e.to_string())
        } else {
            fs::remove_file(target).map_err(|e| e.to_string())
        }
    }
}

#[tauri::command]
pub async fn move_to_trash(path: String, state: State<'_, AppState>) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let was_dir = target.is_dir();
    if was_dir {
        if let Ok(guard) = state.watcher.lock() {
            if let Some(w) = guard.as_ref() {
                w.unwatch_under_dir(&target);
            }
        }
    }

    let trash_target = target.clone();
    let res = tauri::async_runtime::spawn_blocking(move || move_path_to_trash_impl(&trash_target))
        .await
        .map_err(|e| format!("执行回收站删除失败: {e}"))?;

    if res.is_ok() && !was_dir {
        if let Ok(guard) = state.watcher.lock() {
            if let Some(w) = guard.as_ref() {
                w.unwatch_file(&target);
            }
        }
    }
    res
}

#[tauri::command]
pub fn read_custom_css() -> Result<String, String> {
    let path = resolve_data_dir().join("custom.css");
    if !path.is_file() {
        return Ok(String::new());
    }
    let meta = fs::metadata(&path).map_err(|e| format!("读取自定义样式失败: {e}"))?;
    if meta.len() > MAX_TEMPLATE_BYTES {
        return Err("custom.css 超过 512 KB 上限".into());
    }
    let bytes = fs::read(&path).map_err(|e| format!("读取自定义样式失败: {e}"))?;
    let (decoded, _, _) = decode_markdown_bytes(&bytes);
    Ok(decoded)
}

#[tauri::command]
pub fn ensure_custom_css_file() -> Result<String, String> {
    let dir = resolve_data_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    let path = dir.join("custom.css");
    if !path.exists() {
        let starter = r#"/* LiteMark Custom CSS (saved here and hot-reloaded on save)
 * Examples:
 * .markdown-body { line-height: 1.85; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; }
 * .markdown-body h1 { border-bottom: 2px solid var(--accent); }
 * .cm-editor { font-family: "Cascadia Code", Consolas, monospace; }
 */
"#;
        write_atomic(&path, starter.as_bytes()).map_err(|e| format!("创建 custom.css 失败: {e}"))?;
    }
    Ok(path.to_string_lossy().into_owned())
}

const MAX_TEMPLATE_BYTES: u64 = 512 * 1024;

pub(crate) fn ensure_templates_dir_at(templates_dir: &Path) -> Result<PathBuf, String> {
    if !templates_dir.exists() {
        fs::create_dir_all(templates_dir).map_err(|e| format!("创建模板目录失败: {e}"))?;
        let starters: &[(&str, &str)] = &[
            (
                "周报.md",
                "# 周报（{{date}}）\n\n## 本周完成\n- \n\n## 进行中 / 风险\n- \n\n## 下周计划\n- \n",
            ),
            (
                "会议纪要.md",
                "# 会议纪要 - {{date}}\n\n- **时间**：{{datetime}}\n- **参会人**：\n- **主题**：\n\n## 讨论要点\n1. \n\n## 决议与行动项\n- [ ] @负责人：事项（截止日期）\n",
            ),
            (
                "技术方案.md",
                "# {{title}}\n\n> 日期：{{date}}\n\n## 背景与目标\n\n## 方案设计\n\n## 风险与验证计划\n- [ ] 单元测试\n- [ ] 回归验证\n",
            ),
        ];
        for (name, body) in starters {
            let p = templates_dir.join(name);
            let _ = write_atomic(&p, body.as_bytes());
        }
    }
    Ok(templates_dir.to_path_buf())
}

pub(crate) fn list_templates_in_dir(templates_dir: &Path) -> Result<Vec<TemplateItem>, String> {
    ensure_templates_dir_at(templates_dir)?;
    let mut items: Vec<TemplateItem> = Vec::new();
    let entries = fs::read_dir(templates_dir).map_err(|e| format!("读取模板目录失败: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_md = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > MAX_TEMPLATE_BYTES {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let (content, _, _) = decode_markdown_bytes(&bytes);
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("template")
            .to_string();
        items.push(TemplateItem {
            name,
            path: path.to_string_lossy().into_owned(),
            content,
        });
    }
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(items)
}

#[tauri::command]
pub fn ensure_templates_dir() -> Result<String, String> {
    let dir = resolve_data_dir().join("templates");
    ensure_templates_dir_at(&dir)?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn list_templates() -> Result<Vec<TemplateItem>, String> {
    let dir = resolve_data_dir().join("templates");
    list_templates_in_dir(&dir)
}

pub(crate) fn is_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico"
            )
        })
        .unwrap_or(false)
}

pub(crate) fn percent_decode_bytes(s: &str) -> String {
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

fn cleanup_unused_images_in_dir(
    target_dir: &Path,
    reference_corpus: &str,
    dry_run: bool,
    use_trash: bool,
) -> Result<ImageCleanupResult, String> {
    let dir_str = target_dir.to_string_lossy().into_owned();
    if !target_dir.is_dir() {
        return Ok(ImageCleanupResult {
            target_dir: dir_str,
            files: Vec::new(),
            total_bytes: 0,
            moved_count: 0,
        });
    }

    let corpus_lower = reference_corpus.to_lowercase();
    let corpus_decoded_lower = percent_decode_bytes(reference_corpus).to_lowercase();

    let mut unused_paths: Vec<PathBuf> = Vec::new();
    let mut unused_names: Vec<String> = Vec::new();
    let mut total_bytes: u64 = 0;

    let read_dir = fs::read_dir(target_dir).map_err(|e| format!("读取图片目录失败: {e}"))?;
    for item in read_dir.flatten() {
        let path = item.path();
        if !path.is_file() || !is_image_ext(&path) {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = name.to_lowercase();
        let encoded_space = lower.replace(' ', "%20");
        if corpus_lower.contains(&lower)
            || corpus_lower.contains(&encoded_space)
            || corpus_decoded_lower.contains(&lower)
        {
            continue;
        }
        if let Ok(meta) = fs::metadata(&path) {
            total_bytes = total_bytes.saturating_add(meta.len());
        }
        unused_names.push(name.to_string());
        unused_paths.push(path);
    }

    unused_names.sort();

    let mut moved_count = 0;
    if !dry_run {
        for p in &unused_paths {
            if use_trash {
                move_path_to_trash_impl(p)?;
            } else {
                fs::remove_file(p).map_err(|e| e.to_string())?;
            }
            moved_count += 1;
        }
    }

    Ok(ImageCleanupResult {
        target_dir: dir_str,
        files: unused_names,
        total_bytes,
        moved_count,
    })
}

pub(crate) fn cleanup_unused_images_sync(
    doc_path: Option<String>,
    assets_dir: Option<String>,
    open_contents: Vec<String>,
    dry_run: bool,
) -> Result<ImageCleanupResult, String> {
    let folder_rel = sanitize_relative_assets_dir(assets_dir.as_deref());

    let mut corpus = String::new();
    for text in &open_contents {
        corpus.push_str(text);
        corpus.push('\n');
    }

    let target_dir = match doc_path.as_deref().filter(|s| !s.is_empty()) {
        Some(p) => {
            let parent = Path::new(p)
                .parent()
                .ok_or_else(|| "无法解析文档目录".to_string())?;
            // Include sibling markdown documents in the same directory so shared assets are preserved.
            if let Ok(siblings) = fs::read_dir(parent) {
                for item in siblings.flatten() {
                    let sp = item.path();
                    if sp.is_file() {
                        let is_md = sp
                            .extension()
                            .and_then(|e| e.to_str())
                            .map(|s| {
                                matches!(
                                    s.to_ascii_lowercase().as_str(),
                                    "md" | "markdown" | "mdown" | "txt"
                                )
                            })
                            .unwrap_or(false);
                        if is_md {
                            if let Ok(meta) = fs::metadata(&sp) {
                                if meta.len() > MAX_SCAN_FILE_BYTES {
                                    continue;
                                }
                            }
                            if let Ok(bytes) = fs::read(&sp) {
                                let (decoded, _, _) = decode_markdown_bytes(&bytes);
                                corpus.push_str(&decoded);
                                corpus.push('\n');
                            }
                        }
                    }
                }
            }
            parent.join(&folder_rel)
        }
        None => {
            // Preserve images still referenced by saved hot-exit drafts.
            if let Ok(draft_items) = fs::read_dir(drafts_dir()) {
                for item in draft_items.flatten() {
                    let dp = item.path();
                    if dp.extension().and_then(|e| e.to_str()) == Some("json") {
                        if let Ok(bytes) = fs::read(&dp) {
                            if let Ok(entry) = serde_json::from_slice::<DraftEntry>(&bytes) {
                                corpus.push_str(&entry.content);
                                corpus.push('\n');
                            }
                        }
                    }
                }
            }
            resolve_data_dir().join("temp_assets")
        }
    };

    cleanup_unused_images_in_dir(&target_dir, &corpus, dry_run, true)
}

#[tauri::command]
pub async fn cleanup_unused_images(
    doc_path: Option<String>,
    assets_dir: Option<String>,
    open_contents: Vec<String>,
    dry_run: bool,
) -> Result<ImageCleanupResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        cleanup_unused_images_sync(doc_path, assets_dir, open_contents, dry_run)
    })
    .await
    .map_err(|e| format!("清理未引用图片失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_decodes_utf8_bom_and_gbk() {
        let sample = "# 标题\n第二行";
        let bom_bytes = encode_markdown_text(sample, "UTF-8-BOM", "CRLF");
        assert!(bom_bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        let (text, enc, eol) = decode_markdown_bytes(&bom_bytes);
        assert_eq!(text, sample);
        assert_eq!(enc, "UTF-8-BOM");
        assert_eq!(eol, "CRLF");

        let gbk_bytes = encode_markdown_text(sample, "GBK", "LF");
        let (text2, enc2, eol2) = decode_markdown_bytes(&gbk_bytes);
        assert_eq!(text2, sample);
        assert_eq!(enc2, "GBK");
        assert_eq!(eol2, "LF");
    }

    #[test]
    fn resolves_unique_asset_names() {
        let dir = std::env::temp_dir().join("litemark_test_unique");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let p1 = unique_file_path(&dir, "shot.png");
        assert_eq!(p1.file_name().unwrap(), "shot.png");
        fs::write(&p1, b"1").unwrap();
        let p2 = unique_file_path(&dir, "shot.png");
        assert_eq!(p2.file_name().unwrap(), "shot_1.png");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_image_asset_and_handles_bare_filename_write() {
        let dir = std::env::temp_dir().join("litemark_test_asset");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let doc = dir.join("note.md");
        let png_b64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

        let rel = save_image_asset(
            Some(doc.to_string_lossy().into_owned()),
            Some("cap 1.png".into()),
            png_b64.into(),
            Some("img_dir".into()),
        )
        .unwrap();
        assert_eq!(rel, "img_dir/cap_1.png");
        assert!(dir.join("img_dir").join("cap_1.png").exists());

        // Ensure write_atomic works with a bare relative path if parent is "."
        let prev = std::env::current_dir().unwrap();
        std::env::set_current_dir(&dir).unwrap();
        let res = write_atomic(Path::new("bare.md"), b"hello");
        std::env::set_current_dir(prev).unwrap();
        assert!(res.is_ok());
        assert_eq!(fs::read(dir.join("bare.md")).unwrap(), b"hello");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_workspace_entries_and_copies_dropped_image() {
        let dir = std::env::temp_dir().join("litemark_test_ws");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::write(dir.join("b.md"), "# B").unwrap();
        fs::write(dir.join("a.txt"), "A").unwrap();
        fs::write(dir.join("skip.png"), "PNG").unwrap();

        let entries = list_workspace_entries(dir.to_string_lossy().into_owned()).unwrap();
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["sub", "a.txt", "b.md"]);

        let doc = dir.join("b.md");
        let copied = save_image_from_path(
            Some(doc.to_string_lossy().into_owned()),
            dir.join("skip.png").to_string_lossy().into_owned(),
            None,
        )
        .unwrap();
        assert_eq!(copied, "assets/skip.png");
        assert!(dir.join("assets").join("skip.png").exists());

        fs::write(dir.join("sub").join("nested.md"), "Line one\nFind Me Here\nLine three").unwrap();
        let rec_files =
            list_workspace_files_recursive_sync(&dir.to_string_lossy(), None).unwrap();
        let rels: Vec<&str> = rec_files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(rels, vec!["a.txt", "b.md", "sub/nested.md"]);

        let hits =
            search_workspace_text_sync(&dir.to_string_lossy(), "find me", None, None)
                .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, "sub/nested.md");
        assert_eq!(hits[0].line, 2);

        fs::write(dir.join("open.md"), "Find Me Open\r\n").unwrap();
        let rep = replace_workspace_text_in_dir(
            &dir.to_string_lossy(),
            "find me",
            "Replaced",
            false,
            &[dir.join("open.md").to_string_lossy().into_owned()],
        )
        .unwrap();
        assert_eq!(rep.files_modified, 1);
        assert_eq!(rep.replacements, 1);
        assert_eq!(
            fs::read_to_string(dir.join("sub").join("nested.md")).unwrap(),
            "Line one\nReplaced Here\nLine three"
        );
        assert_eq!(
            fs::read_to_string(dir.join("open.md")).unwrap(),
            "Find Me Open\r\n"
        );

        fs::write(dir.join("tab-keep.json"), "{}").unwrap();
        fs::write(dir.join("tab-stale.json"), "{}").unwrap();
        let pruned = prune_drafts_in_dir(&dir, &["tab-keep".to_string()]).unwrap();
        assert_eq!(pruned, 1);
        assert!(dir.join("tab-keep.json").exists());
        assert!(!dir.join("tab-stale.json").exists());

        fs::write(dir.join("assets").join("orphan.png"), "ORPHAN").unwrap();
        let dry = cleanup_unused_images_in_dir(
            &dir.join("assets"),
            "![kept](assets/skip.png)",
            true,
            false,
        )
        .unwrap();
        assert_eq!(dry.files, vec!["orphan.png"]);
        assert_eq!(dry.moved_count, 0);
        assert!(dir.join("assets").join("orphan.png").exists());

        let cleaned = cleanup_unused_images_in_dir(
            &dir.join("assets"),
            "![kept](assets/skip.png)",
            false,
            false,
        )
        .unwrap();
        assert_eq!(cleaned.moved_count, 1);
        assert!(dir.join("assets").join("skip.png").exists());
        assert!(!dir.join("assets").join("orphan.png").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_wiki_and_markdown_backlinks_excluding_self() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("litemark_backlinks_{unique}"));
        fs::create_dir_all(dir.join("docs")).unwrap();

        let target = dir.join("docs").join("spec.md");
        fs::write(&target, "# Spec\nSelf [[spec]] should be ignored\n").unwrap();
        fs::write(
            dir.join("index.md"),
            "Overview\nSee [[spec|Design Spec]] and plain word spec\n",
        )
        .unwrap();
        fs::write(
            dir.join("docs").join("guide.md"),
            "Read [details](./spec.md#goals) first\n",
        )
        .unwrap();

        let hits = find_workspace_backlinks_in_dir(
            &dir.to_string_lossy(),
            &target.to_string_lossy(),
        )
        .unwrap();
        assert_eq!(hits.len(), 2);
        let rels: Vec<&str> = hits.iter().map(|h| h.rel_path.as_str()).collect();
        assert!(rels.contains(&"index.md"));
        assert!(rels.contains(&"docs/guide.md"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn handles_utf16_rejects_unmappable_gbk_and_validates_assets_dir() {
        // UTF-16 LE BOM round-trip
        let sample = "# 标题\nHello";
        let utf16_bytes = encode_markdown_text_checked(sample, "UTF-16LE", "CRLF").unwrap();
        assert!(utf16_bytes.starts_with(&[0xFF, 0xFE]));
        let (decoded, enc, eol, lossy) = decode_markdown_bytes_checked(&utf16_bytes);
        assert_eq!(decoded, sample);
        assert_eq!(enc, "UTF-16LE");
        assert_eq!(eol, "CRLF");
        assert!(!lossy);

        // Unmappable GBK character (Emoji) must error instead of emitting `&#128640;`
        let gbk_err = encode_markdown_text_checked("Rocket 🚀", "GBK", "LF");
        assert!(gbk_err.is_err());

        // Absolute / rooted / traversal assets_dir values must fall back to "assets"
        assert_eq!(sanitize_relative_assets_dir(Some(r"C:\Users\victim\Pictures")), PathBuf::from("assets"));
        assert_eq!(sanitize_relative_assets_dir(Some(r"\Images")), PathBuf::from("assets"));
        assert_eq!(sanitize_relative_assets_dir(Some(r"\\server\share")), PathBuf::from("assets"));
        assert_eq!(sanitize_relative_assets_dir(Some("../escape")), PathBuf::from("assets"));
        assert_eq!(sanitize_relative_assets_dir(Some("img/sub")), PathBuf::from("img").join("sub"));

        // Percent-encoded non-ASCII image filenames must NOT be flagged unused during cleanup
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("litemark_cleanup_utf8_{unique}"));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("截图.png"), b"PNG").unwrap();
        fs::write(dir.join("unused.png"), b"PNG").unwrap();
        let res = cleanup_unused_images_in_dir(
            &dir,
            "![shot](assets/%E6%88%AA%E5%9B%BE.png)",
            true,
            false,
        )
        .unwrap();
        assert_eq!(res.files, vec!["unused.png"]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_workspace_tags_and_rewrites_renamed_note_links() {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("litemark_v120_{unique}"));
        fs::create_dir_all(dir.join("docs")).unwrap();

        let old_note = dir.join("docs").join("spec.md");
        let new_note = dir.join("docs").join("design.md");
        fs::write(&new_note, "# Heading\nBody #架构 #project/v1 color #ff00aa\n```\n#ignored_code\n```\n").unwrap();
        let index_md = dir.join("index.md");
        fs::write(
            &index_md,
            "# Index\nTag #架构 link [[spec|Spec Doc]] and [read](docs/spec.md#intro)\n```\n[[spec]]\n```\n",
        )
        .unwrap();

        let tags = find_workspace_tags_in_dir(&dir.to_string_lossy()).unwrap();
        let tag_names: Vec<&str> = tags.iter().map(|g| g.tag.as_str()).collect();
        assert!(tag_names.contains(&"架构"));
        assert!(tag_names.contains(&"project/v1"));
        assert!(!tag_names.contains(&"ff00aa"));
        assert!(!tag_names.contains(&"ignored_code"));
        assert_eq!(tags.iter().find(|g| g.tag == "架构").unwrap().count, 2);

        let rw = rewrite_workspace_note_links_in_dir(
            &dir.to_string_lossy(),
            &old_note.to_string_lossy(),
            &new_note.to_string_lossy(),
            &[],
            None,
        )
        .unwrap();
        assert_eq!(rw.files_modified, 1);
        assert_eq!(rw.replacements, 2);
        let updated = fs::read_to_string(&index_md).unwrap();
        assert!(updated.contains("[[design|Spec Doc]]"));
        assert!(updated.contains("[read](docs/design.md#intro)"));
        assert!(updated.contains("```\n[[spec]]\n```"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn seeds_and_lists_local_templates_without_resurrecting_deleted_starters() {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("litemark_templates_{unique}"));

        // First call creates dir and seeds 3 starter .md templates
        let initial = list_templates_in_dir(&dir).unwrap();
        assert_eq!(initial.len(), 3);
        let names: Vec<&str> = initial.iter().map(|t| t.name.as_str()).collect();
        assert!(names.contains(&"周报"));
        assert!(names.contains(&"会议纪要"));
        assert!(names.contains(&"技术方案"));

        // Deleting a starter and adding a custom template must NOT resurrect deleted starters
        fs::remove_file(dir.join("周报.md")).unwrap();
        fs::write(dir.join("RFC.md"), "# {{title}}\nDate: {{date}}\n").unwrap();
        fs::write(dir.join("ignored.txt"), "not markdown").unwrap();

        let next = list_templates_in_dir(&dir).unwrap();
        let next_names: Vec<&str> = next.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(next.len(), 3);
        assert!(!next_names.contains(&"周报"));
        assert!(next_names.contains(&"RFC"));
        assert!(!next_names.contains(&"ignored"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rewrites_only_matching_folder_note_links_and_handles_hr_and_double_backticks_in_tags() {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("litemark_audit_v150_{unique}"));
        fs::create_dir_all(dir.join("docs").join("a")).unwrap();
        fs::create_dir_all(dir.join("docs").join("b")).unwrap();

        let old_a = dir.join("docs").join("a").join("notes.md");
        let new_a = dir.join("docs").join("a").join("arch.md");
        let note_b = dir.join("docs").join("b").join("notes.md");
        fs::write(&new_a, "---\n#todo and ``#not_a_tag``\n").unwrap();
        fs::write(&note_b, "# B\n").unwrap();
        let index_md = dir.join("index.md");
        fs::write(
            &index_md,
            "[A](docs/a/notes.md \"Title\")\n[B](docs/b/notes.md)\n",
        )
        .unwrap();

        let tags = find_workspace_tags_in_dir(&dir.to_string_lossy()).unwrap();
        let names: Vec<&str> = tags.iter().map(|g| g.tag.as_str()).collect();
        assert!(names.contains(&"todo"));
        assert!(!names.contains(&"not_a_tag"));

        let rw = rewrite_workspace_note_links_in_dir(
            &dir.to_string_lossy(),
            &old_a.to_string_lossy(),
            &new_a.to_string_lossy(),
            &[],
            None,
        )
        .unwrap();
        assert_eq!(rw.files_modified, 1);
        assert_eq!(rw.replacements, 1);
        let updated = fs::read_to_string(&index_md).unwrap();
        assert!(updated.contains("[A](docs/a/arch.md \"Title\")"));
        assert!(updated.contains("[B](docs/b/notes.md)"));

        let _ = fs::remove_dir_all(&dir);
    }
}
