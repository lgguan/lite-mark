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
    watcher: Option<RecommendedWatcher>,
    watched_files: HashSet<PathBuf>,
    watched_dirs: HashMap<PathBuf, usize>,
    watched_workspace: Option<(PathBuf, PathBuf)>,
    suppressed_until: HashMap<PathBuf, Instant>,
    last_emitted: HashMap<PathBuf, Instant>,
    last_ws_emit: HashMap<PathBuf, Instant>,
}

pub struct FileWatcherManager {
    inner: Arc<Mutex<WatcherInner>>,
}

impl FileWatcherManager {
    pub fn new(app: AppHandle) -> Self {
        let inner = Arc::new(Mutex::new(WatcherInner {
            watcher: None,
            watched_files: HashSet::new(),
            watched_dirs: HashMap::new(),
            watched_workspace: None,
            suppressed_until: HashMap::new(),
            last_emitted: HashMap::new(),
            last_ws_emit: HashMap::new(),
        }));

        let inner_cb = Arc::clone(&inner);
        let watcher = RecommendedWatcher::new(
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
                let is_tree_struct_change = matches!(
                    event.kind,
                    EventKind::Create(_)
                        | EventKind::Remove(_)
                        | EventKind::Modify(ModifyKind::Name(_) | ModifyKind::Any)
                );

                let now = Instant::now();
                let mut to_emit: Vec<ExternalFileChangeEvent> = Vec::new();
                let mut ws_parents: Vec<String> = Vec::new();

                if let Ok(mut guard) = inner_cb.lock() {
                    let ws_root = guard.watched_workspace.as_ref().map(|(norm, _)| norm.clone());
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
                                guard.last_emitted.insert(norm.clone(), now);
                                to_emit.push(ExternalFileChangeEvent {
                                    path: raw_path.to_string_lossy().into_owned(),
                                    removed: is_remove && !raw_path.exists(),
                                });
                            }
                        }

                        if is_tree_struct_change && !should_ignore_workspace_path(raw_path) {
                            if let Some(ref root) = ws_root {
                                if norm.starts_with(root) {
                                    let parent = raw_path.parent().unwrap_or(raw_path);
                                    let parent_key = normalize_key(parent);
                                    let debounced = guard
                                        .last_ws_emit
                                        .get(&parent_key)
                                        .map(|p| now.duration_since(*p) < Duration::from_millis(380))
                                        .unwrap_or(false);
                                    if !debounced {
                                        guard.last_ws_emit.insert(parent_key, now);
                                        ws_parents.push(parent.to_string_lossy().into_owned());
                                    }
                                }
                            }
                        }
                    }
                }

                for payload in to_emit {
                    let _ = app.emit("file-externally-modified", payload);
                }
                for dir in ws_parents {
                    let _ = app.emit("workspace-entries-changed", dir);
                }
            },
            Config::default(),
        )
        .ok();

        if let Ok(mut guard) = inner.lock() {
            guard.watcher = watcher;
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
            let current_count = guard.watched_dirs.get(&parent_buf).copied().unwrap_or(0);
            if current_count == 0 && parent.exists() {
                if let Some(w) = guard.watcher.as_mut() {
                    let _ = w.watch(parent, RecursiveMode::NonRecursive);
                }
            }
            guard.watched_dirs.insert(parent_buf, current_count + 1);
        }
    }

    pub fn unwatch_file(&self, path: &Path) {
        let key = normalize_key(path);
        let Some(parent) = path.parent() else { return };
        let parent_buf = normalize_key(parent);

        if let Ok(mut guard) = self.inner.lock() {
            if !guard.watched_files.remove(&key) {
                return;
            }
            if let Some(count) = guard.watched_dirs.get_mut(&parent_buf) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    guard.watched_dirs.remove(&parent_buf);
                    if let Some(w) = guard.watcher.as_mut() {
                        let _ = w.unwatch(parent);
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
            if let Some((prev_norm, prev_raw)) = guard.watched_workspace.take() {
                if !guard.watched_dirs.contains_key(&prev_norm) {
                    if let Some(w) = guard.watcher.as_mut() {
                        let _ = w.unwatch(&prev_raw);
                    }
                }
            }
            if let Some(w) = guard.watcher.as_mut() {
                let _ = w.watch(dir, RecursiveMode::Recursive);
            }
            guard.watched_workspace = Some((norm_dir, dir.to_path_buf()));
        }
    }

    pub fn unwatch_workspace(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some((prev_norm, prev_raw)) = guard.watched_workspace.take() {
                if !guard.watched_dirs.contains_key(&prev_norm) {
                    if let Some(w) = guard.watcher.as_mut() {
                        let _ = w.unwatch(&prev_raw);
                    }
                }
            }
            guard.last_ws_emit.clear();
        }
    }

    pub fn suppress_briefly(&self, path: &Path) {
        let key = normalize_key(path);
        if let Ok(mut guard) = self.inner.lock() {
            guard
                .suppressed_until
                .insert(key, Instant::now() + Duration::from_millis(900));
        }
    }
}

fn should_ignore_workspace_path(path: &Path) -> bool {
    for comp in path.components() {
        let std::path::Component::Normal(os_str) = comp else {
            continue;
        };
        let s = os_str.to_string_lossy();
        if s.starts_with('.') || matches!(s.as_ref(), "node_modules" | "target" | "dist") {
            return true;
        }
    }
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.ends_with(".tmp"))
        .unwrap_or(false)
}

fn normalize_key(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_noisy_workspace_paths() {
        assert!(should_ignore_workspace_path(Path::new("C:/repo/.git/index")));
        assert!(should_ignore_workspace_path(Path::new("C:/repo/node_modules/pkg/readme.md")));
        assert!(should_ignore_workspace_path(Path::new("C:/repo/src-tauri/target/debug/a.md")));
        assert!(should_ignore_workspace_path(Path::new("C:/repo/docs/.note.md.123.tmp")));
        assert!(!should_ignore_workspace_path(Path::new("C:/repo/docs/guide.md")));
    }
}
