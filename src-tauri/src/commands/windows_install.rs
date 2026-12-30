use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliSetupResult {
    pub lm_exe_path: String,
    pub bin_dir: String,
    pub added_to_path: bool,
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
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, LPARAM, WPARAM};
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

        let existing = if size_res.0 == ERROR_FILE_NOT_FOUND.0 {
            String::new()
        } else if size_res.is_err() {
            let _ = RegCloseKey(hkey);
            return Err(format!("查询用户 PATH 长度失败: {:?}", size_res));
        } else if byte_len < 2 {
            String::new()
        } else {
            let mut buf = vec![0u16; (byte_len as usize).div_ceil(2)];
            let mut read_res = RegQueryValueExW(
                hkey,
                w!("Path"),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut byte_len),
            );
            if read_res.0 == ERROR_MORE_DATA.0 {
                buf.resize((byte_len as usize).div_ceil(2).max(1), 0);
                read_res = RegQueryValueExW(
                    hkey,
                    w!("Path"),
                    None,
                    Some(&mut val_type),
                    Some(buf.as_mut_ptr() as *mut u8),
                    Some(&mut byte_len),
                );
            }
            if read_res.is_err() {
                let _ = RegCloseKey(hkey);
                return Err(format!("读取用户 PATH 失败: {:?}", read_res));
            }
            let u16_len = (byte_len as usize / 2).min(buf.len());
            let slice = &buf[..u16_len];
            let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
            String::from_utf16_lossy(&slice[..end])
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

fn same_dir_case_insensitive(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        crate::cli::strip_extended_path_prefix(fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()))
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase()
    };
    norm(a) == norm(b)
}

fn legacy_cli_dirs(current_bin_dir: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let legacy = PathBuf::from(local).join("Programs").join("LiteMark");
        if !same_dir_case_insensitive(&legacy, current_bin_dir) {
            dirs.push(legacy);
        }
    }
    dirs
}

pub fn ensure_lm_executable_sync() -> Result<CliSetupResult, String> {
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
    let added_to_path = update_user_path_env(Some(bin_dir), &stale)?;
    Ok(CliSetupResult {
        lm_exe_path: lm_exe.to_string_lossy().into_owned(),
        bin_dir: bin_dir.to_string_lossy().into_owned(),
        added_to_path,
    })
}

/// Create `lm.exe` next to `litemark.exe` (hardlink or copy) and register its directory in User PATH.
#[tauri::command]
pub async fn ensure_lm_executable() -> Result<CliSetupResult, String> {
    tauri::async_runtime::spawn_blocking(ensure_lm_executable_sync)
        .await
        .map_err(|e| format!("后台配置 CLI 失败: {e}"))?
}

/// Remove the current executable directory from User PATH (invoked by NSIS uninstaller).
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

    let _ = ensure_lm_executable_sync();
    for dir in legacy_cli_dirs(bin_dir) {
        if dir.is_dir() {
            for fname in ["litemark.exe", "lm.exe", "install-user.ps1", "uninstall.exe"] {
                let f = dir.join(fname);
                if f.exists() {
                    let _ = fs::remove_file(&f);
                }
            }
            // Only removes directory if completely empty (never wipes user data/drafts)
            let _ = fs::remove_dir(&dir);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_and_removes_user_path_entries_case_insensitively() {
        let existing =
            r"C:\Windows\System32;C:\Users\Test\AppData\Local\Programs\LiteMark\;C:\Tools";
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

    #[test]
    fn compares_legacy_cli_dirs_case_insensitively() {
        assert!(same_dir_case_insensitive(
            Path::new(r"C:\Users\Test\AppData\Local\Programs\LiteMark\"),
            Path::new(r"c:/users/test/appdata/local/programs/litemark"),
        ));
        assert!(!same_dir_case_insensitive(
            Path::new(r"C:\Users\Test\AppData\Local\LiteMark"),
            Path::new(r"C:\Users\Test\AppData\Local\Programs\LiteMark"),
        ));
    }
}
