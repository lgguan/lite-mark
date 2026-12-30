use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

use crate::commands::file_ops::resolve_data_dir;

pub const DEFAULT_WINDOW_WIDTH: u32 = 1380;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 840;
pub const MIN_WINDOW_WIDTH: u32 = 720;
pub const MIN_WINDOW_HEIGHT: u32 = 480;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            maximized: false,
        }
    }
}

impl WindowState {
    /// Clamp saved logical dimensions into valid minimum and optional screen bounds.
    pub fn clamped(self, max_width: Option<u32>, max_height: Option<u32>) -> Self {
        let upper_w = max_width.map(|w| w.max(MIN_WINDOW_WIDTH)).unwrap_or(u32::MAX);
        let upper_h = max_height.map(|h| h.max(MIN_WINDOW_HEIGHT)).unwrap_or(u32::MAX);
        Self {
            width: self.width.clamp(MIN_WINDOW_WIDTH, upper_w),
            height: self.height.clamp(MIN_WINDOW_HEIGHT, upper_h),
            maximized: self.maximized,
        }
    }
}

#[derive(Debug, Default)]
pub struct WindowStateTracker {
    pub state: WindowState,
    pub dirty: bool,
    pub revision: u64,
}

impl WindowStateTracker {
    pub fn from_initial(state: WindowState) -> Self {
        Self {
            state,
            dirty: false,
            revision: 0,
        }
    }

    /// Update state from a window resize event while keeping the pre-maximized normal size.
    pub fn update_from_resize(
        &mut self,
        logical_width: u32,
        logical_height: u32,
        is_maximized: bool,
        is_minimized: bool,
    ) -> bool {
        if is_minimized {
            return false;
        }

        let next = if is_maximized {
            WindowState {
                width: self.state.width.max(MIN_WINDOW_WIDTH),
                height: self.state.height.max(MIN_WINDOW_HEIGHT),
                maximized: true,
            }
        } else {
            if logical_width == 0 || logical_height == 0 {
                return false;
            }
            WindowState {
                width: logical_width.max(MIN_WINDOW_WIDTH),
                height: logical_height.max(MIN_WINDOW_HEIGHT),
                maximized: false,
            }
        };

        if next == self.state {
            return false;
        }
        self.state = next;
        self.dirty = true;
        self.revision = self.revision.wrapping_add(1);
        true
    }
}

pub fn window_state_path() -> PathBuf {
    resolve_data_dir().join("window-state.json")
}

pub fn load_window_state(path: &Path) -> Option<WindowState> {
    let raw = fs::read_to_string(path).ok()?;
    let parsed: WindowState = serde_json::from_str(&raw).ok()?;
    if parsed.width == 0 || parsed.height == 0 {
        return None;
    }
    Some(parsed)
}

pub fn save_window_state(path: &Path, state: &WindowState) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(state)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = path.with_extension(format!("json.{}.{}.tmp", std::process::id(), unique));
    fs::write(&tmp_path, json)?;
    fs::rename(&tmp_path, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn preserves_normal_size_across_maximize_and_minimize() {
        let mut tracker = WindowStateTracker::from_initial(WindowState::default());

        assert!(tracker.update_from_resize(1460, 910, false, false));
        assert_eq!(
            tracker.state,
            WindowState {
                width: 1460,
                height: 910,
                maximized: false,
            }
        );

        // Maximizing updates maximized flag without overwriting normal dimensions.
        assert!(tracker.update_from_resize(1920, 1080, true, false));
        assert_eq!(
            tracker.state,
            WindowState {
                width: 1460,
                height: 910,
                maximized: true,
            }
        );

        // Minimizing must be ignored completely.
        assert!(!tracker.update_from_resize(0, 0, false, true));
        assert_eq!(
            tracker.state,
            WindowState {
                width: 1460,
                height: 910,
                maximized: true,
            }
        );

        // Restoring and resizing updates dimensions cleanly.
        assert!(tracker.update_from_resize(1390, 860, false, false));
        assert_eq!(
            tracker.state,
            WindowState {
                width: 1390,
                height: 860,
                maximized: false,
            }
        );
    }

    #[test]
    fn clamps_and_persists_window_state() {
        let clamped = WindowState {
            width: 320,
            height: 2400,
            maximized: true,
        }
        .clamped(Some(1600), Some(1000));
        assert_eq!(
            clamped,
            WindowState {
                width: MIN_WINDOW_WIDTH,
                height: 1000,
                maximized: true,
            }
        );

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("litemark-window-state-test-{nonce}"));
        let path = dir.join("window-state.json");

        save_window_state(&path, &clamped).expect("save should succeed");
        let loaded = load_window_state(&path).expect("load should succeed");
        assert_eq!(loaded, clamped);

        let _ = fs::remove_dir_all(&dir);
    }
}
