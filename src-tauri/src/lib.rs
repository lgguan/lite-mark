pub mod cli;
pub mod commands;
pub mod watcher;
pub mod window_state;

use std::io::{IsTerminal, Read};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, LogicalSize, Manager, Size, WindowEvent};

use cli::{parse_cli_args, print_to_parent_console, CliLaunchAction, CLI_HELP_TEXT};
use commands::export::{
    export_html, export_markdown_portable, export_pdf, export_png, export_svg,
};
use commands::file_ops::{
    cleanup_unused_images, clear_draft, create_workspace_folder, decode_markdown_bytes,
    ensure_custom_css_file, ensure_templates_dir, find_workspace_backlinks, find_workspace_tags,
    is_directory, list_templates, list_workspace_entries, list_workspace_files_recursive,
    load_drafts, move_to_trash, prune_drafts, read_custom_css, read_markdown_file,
    rename_markdown_file, replace_workspace_text, resolve_data_dir, reveal_in_explorer,
    rewrite_workspace_note_links, save_draft, save_image_asset, save_image_from_path,
    search_workspace_text, unwatch_markdown_file, unwatch_workspace_dir, watch_markdown_file,
    watch_workspace_dir, write_markdown_file,
};
use commands::windows_install::ensure_lm_executable;
use watcher::FileWatcherManager;
use window_state::{
    load_window_state, save_window_state, window_state_path, WindowState, WindowStateTracker,
};

pub struct AppState {
    pub watcher: Mutex<Option<FileWatcherManager>>,
    pub initial_cli: Mutex<Option<CliLaunchAction>>,
    pub window_state: Mutex<WindowStateTracker>,
    pub pending_maximize: Mutex<bool>,
}

#[tauri::command]
fn get_initial_launch_action(state: tauri::State<'_, AppState>) -> Option<CliLaunchAction> {
    state
        .initial_cli
        .lock()
        .ok()
        .and_then(|mut guard| guard.take())
}

#[tauri::command]
fn take_pending_maximize(state: tauri::State<'_, AppState>) -> bool {
    state
        .pending_maximize
        .lock()
        .ok()
        .map(|mut guard| {
            let val = *guard;
            *guard = false;
            val
        })
        .unwrap_or(false)
}

fn persist_window_state_if_needed(app_handle: &tauri::AppHandle, force: bool) {
    let state = app_handle.state::<AppState>();
    let snapshot = {
        let Ok(mut guard) = state.window_state.lock() else {
            return;
        };
        if !force && !guard.dirty {
            return;
        }
        guard.dirty = false;
        guard.state
    };
    let path = window_state_path();
    if !force || snapshot != WindowState::default() || path.exists() {
        let _ = save_window_state(&path, &snapshot);
    }
}

fn write_pending_stdin_handoff(bytes: &[u8]) -> std::path::PathBuf {
    let dir = resolve_data_dir();
    let _ = std::fs::create_dir_all(&dir);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let path = dir.join(format!("pending_stdin_{}_{}.txt", ts, std::process::id()));
    let _ = std::fs::write(&path, bytes);
    path
}

fn take_latest_pending_stdin_handoff() -> Option<Vec<u8>> {
    let dir = resolve_data_dir();
    let mut matches: Vec<std::path::PathBuf> = std::fs::read_dir(&dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("pending_stdin_") && n.ends_with(".txt"))
                .unwrap_or(false)
        })
        .collect();
    matches.sort();
    let newest = matches.pop()?;
    let bytes = std::fs::read(&newest).ok();
    let _ = std::fs::remove_file(&newest);
    bytes
}

fn cleanup_pending_stdin_handoffs(own_file: Option<&std::path::Path>) {
    if let Some(p) = own_file {
        let _ = std::fs::remove_file(p);
    }
    let dir = resolve_data_dir();
    let now = std::time::SystemTime::now();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name == "pending_stdin.txt" {
                let _ = std::fs::remove_file(&p);
            } else if name.starts_with("pending_stdin_") && name.ends_with(".txt") {
                // Only prune stale handoffs older than 60s so concurrent second-instance launches aren't wiped
                let is_stale = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mt| now.duration_since(mt).ok())
                    .map(|age| age.as_secs() > 60)
                    .unwrap_or(false);
                if is_stale {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }
    }
}

fn read_piped_stdin_text() -> Option<String> {
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        return None;
    }
    const MAX_STDIN_BYTES: u64 = 16 * 1024 * 1024;
    let mut buf = Vec::new();
    let mut handle = stdin.take(MAX_STDIN_BYTES);
    if handle.read_to_end(&mut buf).is_err() || buf.is_empty() {
        return None;
    }
    let (decoded, _, _) = decode_markdown_bytes(&buf);
    Some(decoded)
}

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--uninstall-cli") {
        let _ = commands::windows_install::remove_lm_from_user_path();
        return;
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let mut initial_action = parse_cli_args(&args, &cwd);

    if initial_action.show_help {
        print_to_parent_console(CLI_HELP_TEXT);
        return;
    }
    if initial_action.show_version {
        print_to_parent_console(&format!("LiteMark {}", env!("CARGO_PKG_VERSION")));
        return;
    }

    let mut own_stdin_handoff: Option<std::path::PathBuf> = None;
    if initial_action.read_stdin {
        if let Some(text) = read_piped_stdin_text() {
            own_stdin_handoff = Some(write_pending_stdin_handoff(text.as_bytes()));
            initial_action.stdin_content = Some(text);
        }
    }

    let app_state = AppState {
        watcher: Mutex::new(None),
        initial_cli: Mutex::new(Some(initial_action)),
        window_state: Mutex::new(WindowStateTracker::from_initial(WindowState::default())),
        pending_maximize: Mutex::new(false),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd_str| {
            let mut action = parse_cli_args(&argv, std::path::Path::new(&cwd_str));
            if action.read_stdin {
                if let Some(bytes) = take_latest_pending_stdin_handoff() {
                    let (text, _, _) = decode_markdown_bytes(&bytes);
                    action.stdin_content = Some(text);
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            let _ = app.emit("cli-launch-request", action);
        }))
        .manage(app_state)
        .setup(move |app| {
            cleanup_pending_stdin_handoffs(own_stdin_handoff.as_deref());
            std::thread::spawn(|| {
                commands::windows_install::reconcile_nsis_install();
            });
            let watcher_mgr = FileWatcherManager::new(app.handle().clone());
            let state = app.state::<AppState>();
            if let Ok(mut guard) = state.watcher.lock() {
                *guard = Some(watcher_mgr);
            }

            if let Some(win) = app.get_webview_window("main") {
                #[cfg(windows)]
                {
                    let _ = win.with_webview(|wv| unsafe {
                        if let Ok(core) = wv.controller().CoreWebView2() {
                            if let Ok(settings) = core.Settings() {
                                let _ = settings.SetIsZoomControlEnabled(false);
                            }
                        }
                    });
                }

                if let Some(saved) = load_window_state(&window_state_path()) {
                    let monitor_bounds = win
                        .current_monitor()
                        .ok()
                        .flatten()
                        .or_else(|| win.primary_monitor().ok().flatten())
                        .map(|m| {
                            let logical = m.size().to_logical::<f64>(m.scale_factor());
                            (
                                logical.width.round().max(1.0) as u32,
                                logical.height.round().max(1.0) as u32,
                            )
                        });
                    let clamped = saved.clamped(
                        monitor_bounds.map(|b| b.0),
                        monitor_bounds.map(|b| b.1),
                    );
                    if let Ok(mut guard) = state.window_state.lock() {
                        *guard = WindowStateTracker::from_initial(clamped);
                    }
                    if let Ok(mut max_guard) = state.pending_maximize.lock() {
                        *max_guard = clamped.maximized;
                    }
                    let _ = win.set_size(Size::Logical(LogicalSize::new(
                        f64::from(clamped.width),
                        f64::from(clamped.height),
                    )));
                    let _ = win.center();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Resized(physical_size) => {
                    if !window.is_visible().unwrap_or(false) {
                        return;
                    }
                    let is_minimized = window.is_minimized().unwrap_or(false);
                    let is_maximized = window.is_maximized().unwrap_or(false);
                    let scale = window.scale_factor().unwrap_or(1.0);
                    let logical = physical_size.to_logical::<f64>(scale);
                    let w = logical.width.round().max(0.0) as u32;
                    let h = logical.height.round().max(0.0) as u32;

                    let app_handle = window.app_handle().clone();
                    let state = app_handle.state::<AppState>();
                    let maybe_rev = {
                        let Ok(mut guard) = state.window_state.lock() else {
                            return;
                        };
                        if guard.update_from_resize(w, h, is_maximized, is_minimized) {
                            Some(guard.revision)
                        } else {
                            None
                        }
                    };

                    if let Some(rev) = maybe_rev {
                        let handle_for_task = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(350)).await;
                            let state = handle_for_task.state::<AppState>();
                            let current_rev = state
                                .window_state
                                .lock()
                                .map(|g| g.revision)
                                .unwrap_or(0);
                            if current_rev == rev {
                                persist_window_state_if_needed(&handle_for_task, false);
                            }
                        });
                    }
                }
                WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                    persist_window_state_if_needed(window.app_handle(), true);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_initial_launch_action,
            take_pending_maximize,
            read_markdown_file,
            write_markdown_file,
            watch_markdown_file,
            unwatch_markdown_file,
            watch_workspace_dir,
            unwatch_workspace_dir,
            is_directory,
            rename_markdown_file,
            save_image_asset,
            save_image_from_path,
            list_workspace_entries,
            list_workspace_files_recursive,
            search_workspace_text,
            replace_workspace_text,
            find_workspace_backlinks,
            find_workspace_tags,
            rewrite_workspace_note_links,
            save_draft,
            load_drafts,
            clear_draft,
            prune_drafts,
            ensure_lm_executable,
            reveal_in_explorer,
            create_workspace_folder,
            move_to_trash,
            cleanup_unused_images,
            read_custom_css,
            ensure_custom_css_file,
            ensure_templates_dir,
            list_templates,
            export_html,
            export_markdown_portable,
            export_pdf,
            export_png,
            export_svg,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LiteMark");
}
