use base64::{engine::general_purpose::STANDARD, Engine};
use encoding_rs::{GBK, UTF_8};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::AppState;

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
pub struct CliSetupResult {
    pub lm_exe_path: String,
    pub bin_dir: String,
    pub added_to_path: bool,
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

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplaceResult {
    pub files_modified: usize,
    pub replacements: usize,
    pub modified_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCleanupResult {
    pub target_dir: String,
    pub files: Vec<String>,
    pub total_bytes: u64,
    pub moved_count: usize,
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

pub fn decode_markdown_bytes(bytes: &[u8]) -> (String, String, String) {
    let (raw_text, encoding) = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let (decoded, _, had_errors) = UTF_8.decode(&bytes[3..]);
        if !had_errors {
            (decoded.into_owned(), "UTF-8-BOM".to_string())
        } else {
            (String::from_utf8_lossy(&bytes[3..]).into_owned(), "UTF-8-BOM".to_string())
        }
    } else if let Ok(utf8) = std::str::from_utf8(bytes) {
        (utf8.to_string(), "UTF-8".to_string())
    } else {
        let (decoded, _, had_errors) = GBK.decode(bytes);
        if !had_errors {
            (decoded.into_owned(), "GBK".to_string())
        } else {
            (String::from_utf8_lossy(bytes).into_owned(), "UTF-8".to_string())
        }
    };

    let line_ending = if raw_text.contains("\r\n") {
        "CRLF".to_string()
    } else {
        "LF".to_string()
    };

    let normalized = raw_text.replace("\r\n", "\n").replace('\r', "\n");
    (normalized, encoding, line_ending)
}

pub fn encode_markdown_text(content: &str, encoding: &str, line_ending: &str) -> Vec<u8> {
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
            out
        }
        "GBK" => {
            let (cow, _, _) = GBK.encode(&formatted);
            cow.into_owned()
        }
        _ => formatted.into_bytes(),
    }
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

    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.suppress_briefly(&target);
        }
    }

    let bytes = encode_markdown_text(&content, &encoding, &line_ending);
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
    if new_p.exists() {
        return Err(format!("目标文件已存在: {new_path}"));
    }
    if let Some(parent) = new_p.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }

    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.unwatch_file(&old_p);
            w.suppress_briefly(&new_p);
        }
    }

    fs::rename(&old_p, &new_p).map_err(|e| format!("重命名失败: {e}"))?;

    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.watch_file(&new_p);
        }
    }

    Ok(new_p.to_string_lossy().into_owned())
}

fn write_atomic(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("doc.md");
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = parent.join(format!(".{file_name}.{ts}.tmp"));
    fs::write(&tmp, bytes)?;
    if let Err(rename_err) = fs::rename(&tmp, target) {
        // Fallback if target handle is temporarily locked by cloud sync / AV scanner
        let write_res = fs::write(target, bytes);
        let _ = fs::remove_file(&tmp);
        if write_res.is_err() {
            return Err(rename_err);
        }
    }
    Ok(())
}

fn save_image_bytes(
    doc_path: Option<String>,
    suggested_name: Option<&str>,
    bytes: &[u8],
    assets_dir: Option<String>,
) -> Result<String, String> {
    let sanitized = sanitize_image_filename(suggested_name.unwrap_or("image.png"));
    let folder_name = assets_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains(".."))
        .unwrap_or("assets");

    let (target_dir, markdown_prefix) = match doc_path.as_deref().filter(|s| !s.is_empty()) {
        Some(p) => {
            let parent = Path::new(p)
                .parent()
                .ok_or_else(|| "无法解析文档目录".to_string())?;
            (parent.join(folder_name), Some(folder_name.replace('\\', "/")))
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

#[tauri::command]
pub fn list_workspace_files_recursive(
    root_path: String,
    max_files: Option<usize>,
) -> Result<Vec<WorkspaceEntry>, String> {
    let root = PathBuf::from(&root_path);
    if !root.is_dir() {
        return Err(format!("目录不存在: {root_path}"));
    }
    let limit = max_files.unwrap_or(2000).clamp(1, 10000);
    let mut stack = vec![root.clone()];
    let mut files: Vec<WorkspaceEntry> = Vec::new();

    while let Some(dir) = stack.pop() {
        let Ok(entries) = read_filtered_dir_entries(&dir) else {
            continue;
        };
        for entry in entries {
            if entry.is_dir {
                stack.push(PathBuf::from(entry.path));
            } else {
                let rel = Path::new(&entry.path)
                    .strip_prefix(&root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| entry.name.clone());
                files.push(WorkspaceEntry {
                    name: rel,
                    path: entry.path,
                    is_dir: false,
                });
                if files.len() >= limit {
                    return Ok(files);
                }
            }
        }
    }

    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(files)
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

#[tauri::command]
pub fn search_workspace_text(
    root_path: String,
    query: String,
    max_results: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let sensitive = case_sensitive.unwrap_or(false);
    let needle = if sensitive {
        trimmed.to_string()
    } else {
        trimmed.to_lowercase()
    };
    let limit = max_results.unwrap_or(200).clamp(1, 1000);
    let files = list_workspace_files_recursive(root_path, Some(2000))?;
    let mut hits: Vec<WorkspaceSearchHit> = Vec::new();

    for file in files {
        if let Ok(meta) = fs::metadata(&file.path) {
            if meta.len() > 2 * 1024 * 1024 {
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
    let skip_set: std::collections::HashSet<String> = skip_paths
        .iter()
        .map(|p| p.replace('\\', "/").to_lowercase())
        .collect();

    let files = list_workspace_files_recursive(root_path.to_string(), Some(2000))?;
    let mut result = WorkspaceReplaceResult::default();

    for file in files {
        let norm_key = file.path.replace('\\', "/").to_lowercase();
        if skip_set.contains(&norm_key) {
            continue;
        }
        if let Ok(meta) = fs::metadata(&file.path) {
            if meta.len() > 2 * 1024 * 1024 {
                continue;
            }
        }
        let Ok(bytes) = fs::read(&file.path) else {
            continue;
        };
        let (text, encoding, line_ending) = decode_markdown_bytes(&bytes);
        let (updated, count) = replace_literal(&text, query, replacement, case_sensitive);
        if count == 0 {
            continue;
        }
        let encoded = encode_markdown_text(&updated, &encoding, &line_ending);
        write_atomic(Path::new(&file.path), &encoded)
            .map_err(|e| format!("替换文件失败 {}: {e}", file.path))?;
        result.files_modified += 1;
        result.replacements += count;
        result.modified_paths.push(file.path);
    }

    Ok(result)
}

#[tauri::command]
pub fn replace_workspace_text(
    root_path: String,
    query: String,
    replacement: String,
    case_sensitive: Option<bool>,
    skip_paths: Option<Vec<String>>,
) -> Result<WorkspaceReplaceResult, String> {
    replace_workspace_text_in_dir(
        &root_path,
        &query,
        &replacement,
        case_sensitive.unwrap_or(false),
        &skip_paths.unwrap_or_default(),
    )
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

#[tauri::command]
pub fn save_draft(entry: DraftEntry) -> Result<(), String> {
    let safe_id: String = entry
        .tab_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect();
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
    let safe_id: String = tab_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect();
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
    let active: std::collections::HashSet<&str> =
        active_tab_ids.iter().map(String::as_str).collect();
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

pub fn merge_user_path_entries(
    existing: &str,
    add_dir: Option<&str>,
    remove_dirs: &[&str],
) -> (String, bool) {
    let normalize = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_ascii_lowercase();
    let remove_set: Vec<String> = remove_dirs
        .iter()
        .map(|s| normalize(s))
        .filter(|s| !s.is_empty())
        .collect();
    let add_norm = add_dir.map(normalize).filter(|s| !s.is_empty());

    let mut filtered: Vec<String> = Vec::new();
    let mut has_add = false;
    let mut removed_any = false;

    for part in existing.split(';') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let norm = normalize(trimmed);
        if remove_set.iter().any(|r| r == &norm) {
            removed_any = true;
            continue;
        }
        if add_norm.as_deref() == Some(norm.as_str()) {
            if !has_add {
                filtered.push(trimmed.to_string());
                has_add = true;
            }
            continue;
        }
        filtered.push(trimmed.to_string());
    }

    let mut added_now = false;
    if let (Some(a), false) = (add_dir, has_add) {
        let trimmed = a.trim();
        if !trimmed.is_empty() {
            filtered.push(trimmed.to_string());
            added_now = true;
        }
    }

    (filtered.join(";"), added_now || removed_any)
}

#[cfg(windows)]
fn update_user_path_env(add_dir: Option<&Path>, remove_dirs: &[PathBuf]) -> Result<bool, String> {
    use windows::core::w;
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, LPARAM, WPARAM};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, KEY_WRITE, REG_EXPAND_SZ, REG_VALUE_TYPE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    unsafe {
        let mut hkey = HKEY::default();
        let open_res = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!("Environment"),
            Some(0),
            KEY_READ | KEY_WRITE,
            &mut hkey,
        );
        if open_res.is_err() {
            return Err(format!("打开 HKCU\\Environment 失败: {:?}", open_res));
        }

        let mut val_type = REG_VALUE_TYPE::default();
        let mut byte_len: u32 = 0;
        let size_res = RegQueryValueExW(
            hkey,
            w!("Path"),
            None,
            Some(&mut val_type),
            None,
            Some(&mut byte_len),
        );

        let existing = if size_res.is_ok() && byte_len >= 2 {
            let mut buf = vec![0u16; (byte_len as usize).div_ceil(2)];
            let read_res = RegQueryValueExW(
                hkey,
                w!("Path"),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut byte_len),
            );
            if read_res.is_ok() {
                let u16_len = (byte_len as usize / 2).min(buf.len());
                let slice = &buf[..u16_len];
                let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
                String::from_utf16_lossy(&slice[..end])
            } else {
                String::new()
            }
        } else if size_res.0 == ERROR_FILE_NOT_FOUND.0 {
            String::new()
        } else {
            String::new()
        };

        let add_str = add_dir.map(|p| p.to_string_lossy().into_owned());
        let rem_strs: Vec<String> = remove_dirs
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let rem_refs: Vec<&str> = rem_strs.iter().map(|s| s.as_str()).collect();
        let (next_path, changed) = merge_user_path_entries(&existing, add_str.as_deref(), &rem_refs);

        if changed {
            let wide: Vec<u16> = next_path.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
            let set_res = RegSetValueExW(hkey, w!("Path"), Some(0), REG_EXPAND_SZ, Some(bytes));
            let _ = RegCloseKey(hkey);
            if set_res.is_err() {
                return Err(format!("写入用户 PATH 失败: {:?}", set_res));
            }
            let env_w = w!("Environment");
            let _ = SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                WPARAM(0),
                LPARAM(env_w.as_ptr() as isize),
                SMTO_ABORTIFHUNG,
                2000,
                None,
            );
            Ok(true)
        } else {
            let _ = RegCloseKey(hkey);
            Ok(false)
        }
    }
}

#[cfg(not(windows))]
fn update_user_path_env(_add_dir: Option<&Path>, _remove_dirs: &[PathBuf]) -> Result<bool, String> {
    Ok(false)
}

fn legacy_cli_dirs(current_bin_dir: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let legacy = PathBuf::from(local).join("Programs").join("LiteMark");
        if legacy != current_bin_dir {
            dirs.push(legacy);
        }
    }
    dirs
}

/// Create `lm.exe` next to `litemark.exe` (hardlink or copy) and register its directory in User PATH.
#[tauri::command]
pub fn ensure_lm_executable() -> Result<CliSetupResult, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let bin_dir = exe
        .parent()
        .ok_or_else(|| "无法获取程序目录".to_string())?;
    let lm_exe = bin_dir.join("lm.exe");
    if !lm_exe.exists() {
        if fs::hard_link(&exe, &lm_exe).is_err() {
            fs::copy(&exe, &lm_exe).map_err(|e| format!("创建 lm.exe 失败: {e}"))?;
        }
    }
    let stale = legacy_cli_dirs(bin_dir);
    let added_to_path = update_user_path_env(Some(bin_dir), &stale).unwrap_or(false);
    Ok(CliSetupResult {
        lm_exe_path: lm_exe.to_string_lossy().into_owned(),
        bin_dir: bin_dir.to_string_lossy().into_owned(),
        added_to_path,
    })
}

/// Remove the current executable directory from User PATH (invoked by uninstaller).
pub fn remove_lm_from_user_path() -> Result<bool, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let bin_dir = exe
        .parent()
        .ok_or_else(|| "无法获取程序目录".to_string())?;
    let mut remove_dirs = legacy_cli_dirs(bin_dir);
    remove_dirs.push(bin_dir.to_path_buf());
    update_user_path_env(None, &remove_dirs)
}

/// Reconcile PATH and legacy script leftovers on startup when running from an NSIS install.
pub fn reconcile_nsis_install() {
    let Ok(exe) = std::env::current_exe() else { return; };
    let Some(bin_dir) = exe.parent() else { return; };
    if !bin_dir.join("uninstall.exe").exists() {
        return;
    }

    let _ = ensure_lm_executable();
    for dir in legacy_cli_dirs(bin_dir) {
        if dir.exists() {
            let _ = fs::remove_dir_all(&dir);
        }
    }
    let legacy_script = bin_dir.join("install-user.ps1");
    if legacy_script.exists() {
        let _ = fs::remove_file(&legacy_script);
    }

    #[cfg(windows)]
    unsafe {
        use windows::core::w;
        use windows::Win32::System::Registry::{RegDeleteTreeW, HKEY_CURRENT_USER};
        let _ = RegDeleteTreeW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LiteMark.UserScript"),
        );
    }
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err(format!("路径不存在: {path}"));
    }
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("explorer.exe");
        if target.is_dir() {
            cmd.arg(target);
        } else {
            cmd.args(["/select,", &path]);
        }
        cmd.spawn().map_err(|e| format!("打开资源管理器失败: {e}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("仅支持 Windows 资源管理器定位".into())
    }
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

fn move_path_to_trash_impl(target: &Path) -> Result<(), String> {
    if !target.exists() {
        return Err(format!("路径不存在: {}", target.display()));
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
            FO_DELETE, SHFILEOPSTRUCTW,
        };

        let canonical = dunce_like_strip(fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf()));
        let mut wide: Vec<u16> = canonical.as_os_str().encode_wide().collect();
        // SHFileOperationW requires double-NUL terminated string list
        wide.push(0);
        wide.push(0);

        let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
        op.wFunc = FO_DELETE;
        op.pFrom = PCWSTR(wide.as_ptr());
        op.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16;

        let ret = unsafe { SHFileOperationW(&mut op) };
        if ret != 0 || op.fAnyOperationsAborted.as_bool() {
            return Err(format!("移入回收站失败 (code: {ret})"));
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

#[cfg(windows)]
fn dunce_like_strip(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if let Some(unc) = rest.strip_prefix(r"UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        return PathBuf::from(rest);
    }
    p
}

#[tauri::command]
pub fn move_to_trash(path: String, state: State<'_, AppState>) -> Result<(), String> {
    let target = Path::new(&path);
    if let Ok(guard) = state.watcher.lock() {
        if let Some(w) = guard.as_ref() {
            w.unwatch_file(target);
        }
    }
    move_path_to_trash_impl(target)
}

fn is_image_ext(path: &Path) -> bool {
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

fn cleanup_unused_images_in_dir(
    target_dir: &Path,
    reference_corpus_lower: &str,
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
        let lower = name.to_ascii_lowercase();
        let encoded_space = lower.replace(' ', "%20");
        if reference_corpus_lower.contains(&lower)
            || reference_corpus_lower.contains(&encoded_space)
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

#[tauri::command]
pub fn cleanup_unused_images(
    doc_path: Option<String>,
    assets_dir: Option<String>,
    open_contents: Vec<String>,
    dry_run: bool,
) -> Result<ImageCleanupResult, String> {
    let folder_name = assets_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains(".."))
        .unwrap_or("assets");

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
                            .map(|s| matches!(s.to_ascii_lowercase().as_str(), "md" | "markdown" | "mdown" | "txt"))
                            .unwrap_or(false);
                        if is_md {
                            if let Ok(bytes) = fs::read(&sp) {
                                let (decoded, _, _) = decode_markdown_bytes(&bytes);
                                corpus.push_str(&decoded);
                                corpus.push('\n');
                            }
                        }
                    }
                }
            }
            parent.join(folder_name)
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

    cleanup_unused_images_in_dir(&target_dir, &corpus.to_ascii_lowercase(), dry_run, true)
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
            list_workspace_files_recursive(dir.to_string_lossy().into_owned(), None).unwrap();
        let rels: Vec<&str> = rec_files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(rels, vec!["a.txt", "b.md", "sub/nested.md"]);

        let hits =
            search_workspace_text(dir.to_string_lossy().into_owned(), "find me".into(), None, None)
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
    fn merges_and_removes_user_path_entries_case_insensitively() {
        let existing = r"C:\Windows\System32;C:\Users\Test\AppData\Local\Programs\LiteMark\;C:\Tools";
        let (updated, changed) = merge_user_path_entries(
            existing,
            Some(r"C:\Users\Test\AppData\Local\LiteMark"),
            &[r"C:\Users\Test\AppData\Local\Programs\LiteMark"],
        );
        assert!(changed);
        assert_eq!(
            updated,
            r"C:\Windows\System32;C:\Tools;C:\Users\Test\AppData\Local\LiteMark"
        );

        let (deduped, changed_again) = merge_user_path_entries(
            &updated,
            Some(r"c:\users\test\appdata\local\litemark"),
            &[],
        );
        assert!(!changed_again);
        assert_eq!(deduped, updated);

        let (removed, did_remove) = merge_user_path_entries(
            &updated,
            None,
            &[r"C:\Users\Test\AppData\Local\LiteMark"],
        );
        assert!(did_remove);
        assert_eq!(removed, r"C:\Windows\System32;C:\Tools");
    }
}
