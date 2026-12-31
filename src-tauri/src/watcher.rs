use notify::{
    event::ModifyKind, Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalFileChangeEvent {
    pub path: String,
    pub removed: bool,
}

struct WatcherInner {
    file_watcher: Option<RecommendedWatcher>,
    ws_watcher: Option<RecommendedWatcher>,
    watched_files: HashSet<PathBuf>,
    watched_dirs: HashMap<PathBuf, (PathBuf, usize)>,
    watched_workspace: Option<(PathBuf, PathBuf)>,
    suppressed_until: HashMap<PathBuf, Instant>,
    last_emitted: HashMap<PathBuf, Instant>,
    last_ws_emit: HashMap<PathBuf, Instant>,
}

#[derive(Clone)]
pub struct FileWatcherManager {
    inner: Arc<Mutex<WatcherInner>>,
}

impl FileWatcherManager {
    pub fn new(app: AppHandle) -> Self {
        let inner = Arc::new(Mutex::new(WatcherInner {
            file_watcher: None,
            ws_watcher: None,
            watched_files: HashSet::new(),
            watched_dirs: HashMap::new(),
            watched_workspace: None,
            suppressed_until: HashMap::new(),
            last_emitted: HashMap::new(),
            last_ws_emit: HashMap::new(),
        }));

        let inner_file_cb = Arc::clone(&inner);
        let app_file = app.clone();
        let file_watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| {
                let Ok(event) = res else { return };
                let is_remove = matches!(event.kind, EventKind::Remove(_));
                let is_modify = matches!(
                    event.kind,
                    EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)
                );
                if !is_modify {
                    return;
                }

                let now = Instant::now();
                let mut to_emit: Vec<ExternalFileChangeEvent> = Vec::new();
                if let Ok(mut guard) = inner_file_cb.lock() {
                    for raw_path in &event.paths {
                        let norm = normalize_key(raw_path);
                        if guard.watched_files.contains(&norm) {
                            let suppressed = guard
                                .suppressed_until
                                .get(&norm)
                                .map(|u| now < *u)
                                .unwrap_or(false);
                            let debounced = guard
                                .last_emitted
                                .get(&norm)
                                .map(|p| now.duration_since(*p) < Duration::from_millis(350))
                                .unwrap_or(false);
                            if !suppressed && !debounced {
                                guard.last_emitted.insert(norm, now);
                                let clean_path =
                                    crate::cli::strip_extended_path_prefix(raw_path.clone());
                                to_emit.push(ExternalFileChangeEvent {
                                    path: clean_path.to_string_lossy().into_owned(),
                                    removed: is_remove && !raw_path.exists(),
                                });
                            }
                        }
                    }
                }

                for payload in to_emit {
                    let _ = app_file.emit("file-externally-modified", payload);
                }
            },
            Config::default(),
        )
        .ok();

        let inner_ws_cb = Arc::clone(&inner);
        let ws_watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| {
                let Ok(event) = res else { return };
                // Only tree-structure events (create/remove/rename) refresh the sidebar; ordinary content saves do not.
                let is_tree_struct_change = matches!(
                    event.kind,
                    EventKind::Create(_)
                        | EventKind::Remove(_)
                        | EventKind::Modify(ModifyKind::Name(_))
                );
                if !is_tree_struct_change {
                    return;
                }

                let now = Instant::now();
                let mut ws_parents: Vec<String> = Vec::new();

                if let Ok(mut guard) = inner_ws_cb.lock() {
                    let ws_root = guard.watched_workspace.as_ref().map(|(norm, _)| norm.clone());
                    let Some(ref root) = ws_root else {
                        return;
                    };
                    for raw_path in &event.paths {
                        let norm = normalize_key(raw_path);
                        let is_rename_suppressed = matches!(
                            event.kind,
                            EventKind::Modify(ModifyKind::Name(_))
                        ) && guard
                            .suppressed_until
                            .get(&norm)
                            .map(|until| now < *until)
                            .unwrap_or(false);
                        if is_rename_suppressed {
                            continue;
                        }
                        let Ok(rel_norm) = norm.strip_prefix(root) else {
                            continue;
                        };
                        if should_ignore_relative_workspace_path(rel_norm) {
                            continue;
                        }
                        let parent = raw_path.parent().unwrap_or(raw_path);
                        let parent_key = normalize_key(parent);
                        let debounced = guard
                            .last_ws_emit
                            .get(&parent_key)
                            .map(|p| now.duration_since(*p) < Duration::from_millis(380))
                            .unwrap_or(false);
                        if !debounced {
                            if guard.last_ws_emit.len() > 512 {
                                guard
                                    .last_ws_emit
                                    .retain(|_, ts| now.duration_since(*ts) < Duration::from_secs(5));
                            }
                            guard.last_ws_emit.insert(parent_key, now);
                            let clean_parent =
                                crate::cli::strip_extended_path_prefix(parent.to_path_buf());
                            ws_parents.push(clean_parent.to_string_lossy().into_owned());
                        }
                    }
                }

                for dir in ws_parents {
                    let _ = app.emit("workspace-entries-changed", dir);
                }
            },
            Config::default(),
        )
        .ok();

        if let Ok(mut guard) = inner.lock() {
            guard.file_watcher = file_watcher;
            guard.ws_watcher = ws_watcher;
        }

        Self { inner }
    }

    pub fn watch_file(&self, path: &Path) {
        let key = normalize_key(path);
        let Some(parent) = path.parent() else { return };
        let parent_buf = normalize_key(parent);

        if let Ok(mut guard) = self.inner.lock() {
            if !guard.watched_files.insert(key) {
                return;
            }
            let current_count = guard
                .watched_dirs
                .get(&parent_buf)
                .map(|(_, c)| *c)
                .unwrap_or(0);
            if current_count == 0 {
                if !parent.exists() {
                    guard.watched_files.remove(&normalize_key(path));
                    return;
                }
                let watch_ok = guard
                    .file_watcher
                    .as_mut()
                    .map(|w| w.watch(parent, RecursiveMode::NonRecursive).is_ok())
                    .unwrap_or(false);
                if watch_ok {
                    guard
                        .watched_dirs
                        .insert(parent_buf, (parent.to_path_buf(), 1));
                } else {
                    guard.watched_files.remove(&normalize_key(path));
                }
            } else if let Some((_, count)) = guard.watched_dirs.get_mut(&parent_buf) {
                *count += 1;
            }
        }
    }

    pub fn unwatch_file(&self, path: &Path) {
        let key = normalize_key(path);
        let Some(parent) = path.parent() else { return };
        let parent_buf = normalize_key(parent);

        if let Ok(mut guard) = self.inner.lock() {
            guard.suppressed_until.remove(&key);
            guard.last_emitted.remove(&key);
            if !guard.watched_files.remove(&key) {
                return;
            }
            let mut remove_dir_raw: Option<PathBuf> = None;
            if let Some((raw_parent, count)) = guard.watched_dirs.get_mut(&parent_buf) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    remove_dir_raw = Some(raw_parent.clone());
                }
            }
            if let Some(raw_parent) = remove_dir_raw {
                guard.watched_dirs.remove(&parent_buf);
                if let Some(w) = guard.file_watcher.as_mut() {
                    let _ = w.unwatch(&raw_parent);
                }
            }
        }
    }

    /// Release any single-file or workspace watches covering `target_dir` before moving a folder to trash.
    pub fn unwatch_under_dir(&self, target_dir: &Path) {
        let norm_target = normalize_key(target_dir);
        if let Ok(mut guard) = self.inner.lock() {
            let matching_dirs: Vec<(PathBuf, PathBuf)> = guard
                .watched_dirs
                .iter()
                .filter(|(k, _)| k.starts_with(&norm_target))
                .map(|(k, (raw, _))| (k.clone(), raw.clone()))
                .collect();
            for (k, raw) in matching_dirs {
                guard.watched_dirs.remove(&k);
                if let Some(w) = guard.file_watcher.as_mut() {
                    let _ = w.unwatch(&raw);
                }
            }
            guard.watched_files.retain(|f| !f.starts_with(&norm_target));

            if let Some((ref ws_norm, ref ws_raw)) = guard.watched_workspace {
                if ws_norm.starts_with(&norm_target) {
                    let raw = ws_raw.clone();
                    guard.watched_workspace = None;
                    if let Some(w) = guard.ws_watcher.as_mut() {
                        let _ = w.unwatch(&raw);
                    }
                }
            }
        }
    }

    pub fn watch_workspace(&self, dir: &Path) {
        if !dir.is_dir() {
            return;
        }
        let norm_dir = normalize_key(dir);
        if let Ok(mut guard) = self.inner.lock() {
            if guard.watched_workspace.as_ref().map(|(n, _)| n) == Some(&norm_dir) {
                return;
            }
            if let Some((_, prev_raw)) = guard.watched_workspace.take() {
                if let Some(w) = guard.ws_watcher.as_mut() {
                    let _ = w.unwatch(&prev_raw);
                }
            }
            let watch_ok = guard
                .ws_watcher
                .as_mut()
                .map(|w| w.watch(dir, RecursiveMode::Recursive).is_ok())
                .unwrap_or(false);
            if watch_ok {
                guard.watched_workspace = Some((norm_dir, dir.to_path_buf()));
            }
        }
    }

    pub fn unwatch_workspace(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some((_, prev_raw)) = guard.watched_workspace.take() {
                if let Some(w) = guard.ws_watcher.as_mut() {
                    let _ = w.unwatch(&prev_raw);
                }
            }
            guard.last_ws_emit.clear();
        }
    }

    pub fn suppress_briefly(&self, path: &Path) {
        let key = normalize_key(path);
        let now = Instant::now();
        if let Ok(mut guard) = self.inner.lock() {
            if guard.suppressed_until.len() > 256 {
                guard.suppressed_until.retain(|_, until| now < *until);
            }
            guard
                .suppressed_until
                .insert(key, now + Duration::from_millis(900));
        }
    }
}

pub(crate) fn should_ignore_relative_workspace_path(rel_path: &Path) -> bool {
    for comp in rel_path.components() {
        let std::path::Component::Normal(os_str) = comp else {
            continue;
        };
        let s = os_str.to_string_lossy();
        if s.starts_with('.') || matches!(s.as_ref(), "node_modules" | "target" | "dist") {
            return true;
        }
    }
    rel_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.ends_with(".tmp"))
        .unwrap_or(false)
}

fn normalize_key(path: &Path) -> PathBuf {
    let stripped = crate::cli::strip_extended_path_prefix(path.to_path_buf());
    let lex = crate::cli::normalize_lexical(&stripped);
    #[cfg(windows)]
    {
        PathBuf::from(
            lex.to_string_lossy()
                .replace('/', "\\")
                .trim_end_matches('\\')
                .to_lowercase(),
        )
    }
    #[cfg(not(windows))]
    {
        lex
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_noisy_workspace_paths() {
        assert!(should_ignore_relative_workspace_path(Path::new(".git/index")));
        assert!(should_ignore_relative_workspace_path(Path::new(
            "node_modules/pkg/readme.md"
        )));
        assert!(should_ignore_relative_workspace_path(Path::new(
            "src-tauri/target/debug/a.md"
        )));
        assert!(should_ignore_relative_workspace_path(Path::new(
            "docs/.note.md.123.tmp"
        )));
        assert!(!should_ignore_relative_workspace_path(Path::new(
            "docs/guide.md"
        )));
    }

    #[test]
    fn allows_workspace_under_dot_ancestor_directory() {
        let root = normalize_key(Path::new(r"C:\Users\alice\.gemini\notes"));
        let child = normalize_key(Path::new(r"C:\Users\alice\.gemini\notes\docs\plan.md"));
        let rel = child.strip_prefix(&root).expect("child under root");
        assert!(!should_ignore_relative_workspace_path(rel));

        let hidden_child = normalize_key(Path::new(r"C:\Users\alice\.gemini\notes\.git\HEAD"));
        let rel_hidden = hidden_child.strip_prefix(&root).expect("hidden under root");
        assert!(should_ignore_relative_workspace_path(rel_hidden));
    }
}
