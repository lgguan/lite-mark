use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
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
    suppressed_until: HashMap<PathBuf, Instant>,
    last_emitted: HashMap<PathBuf, Instant>,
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
            suppressed_until: HashMap::new(),
            last_emitted: HashMap::new(),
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

                let now = Instant::now();
                let mut to_emit: Vec<ExternalFileChangeEvent> = Vec::new();
                if let Ok(mut guard) = inner_cb.lock() {
                    for raw_path in &event.paths {
                        let norm = normalize_key(raw_path);
                        if !guard.watched_files.contains(&norm) {
                            continue;
                        }
                        if let Some(until) = guard.suppressed_until.get(&norm) {
                            if now < *until {
                                continue;
                            }
                        }
                        if let Some(prev) = guard.last_emitted.get(&norm) {
                            if now.duration_since(*prev) < Duration::from_millis(350) {
                                continue;
                            }
                        }
                        guard.last_emitted.insert(norm.clone(), now);
                        to_emit.push(ExternalFileChangeEvent {
                            path: raw_path.to_string_lossy().into_owned(),
                            removed: is_remove && !raw_path.exists(),
                        });
                    }
                }

                for payload in to_emit {
                    let _ = app.emit("file-externally-modified", payload);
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

    pub fn suppress_briefly(&self, path: &Path) {
        let key = normalize_key(path);
        if let Ok(mut guard) = self.inner.lock() {
            guard
                .suppressed_until
                .insert(key, Instant::now() + Duration::from_millis(900));
        }
    }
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
