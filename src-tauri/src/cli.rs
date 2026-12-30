use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliFileTarget {
    pub path: String,
    pub line: Option<u32>,
    pub create_if_missing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliLaunchAction {
    pub files: Vec<CliFileTarget>,
    pub workspace_dir: Option<String>,
    pub diff_mode: bool,
    pub new_tab: bool,
    pub preview_only: bool,
    pub read_stdin: bool,
    pub stdin_content: Option<String>,
    pub show_help: bool,
    pub show_version: bool,
}

pub const CLI_HELP_TEXT: &str = r#"LiteMark (lm) - Lightweight Markdown Editor, Previewer & Exporter

USAGE:
    lm [OPTIONS] [DIR | FILE[:LINE]... | -]

OPTIONS:
    -d, --diff       Open two files side by side in compare mode
    -n, --new        Open a new untitled tab
    -p, --preview    Open target file(s) directly in preview mode
    -                Read Markdown content from standard input (stdin)
    -h, --help       Print help information
    -v, --version    Print version information

EXAMPLES:
    lm .
    lm README.md
    lm docs\plan.md:42
    lm --diff a.md b.md
    lm -p walkthrough.md
    Get-Content README.md | lm -
    lm -n
"#;

/// Lexically normalize a path without requiring it to exist on disk.
pub fn normalize_lexical(path: &Path) -> PathBuf {
    let mut stack: Vec<Component<'_>> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if let Some(last) = stack.last() {
                    if matches!(last, Component::Normal(_)) {
                        stack.pop();
                    } else if !matches!(last, Component::RootDir | Component::Prefix(_)) {
                        stack.push(comp);
                    }
                } else {
                    stack.push(comp);
                }
            }
            _ => stack.push(comp),
        }
    }
    stack.iter().collect()
}

/// Split optional `:line` suffix safely even on Windows drive paths like `C:\dir\file.md:42`.
pub fn split_path_and_line(raw: &str) -> (&str, Option<u32>) {
    if let Some(colon_idx) = raw.rfind(':') {
        let suffix = &raw[colon_idx + 1..];
        let prefix = &raw[..colon_idx];
        // Ignore Windows drive letters like "C:" or empty prefix
        if !prefix.is_empty() && !(prefix.len() == 1 && prefix.chars().all(|c| c.is_ascii_alphabetic())) {
            if !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(line) = suffix.parse::<u32>() {
                    if line > 0 {
                        return (prefix, Some(line));
                    }
                }
            }
        }
    }
    (raw, None)
}

pub fn resolve_target_path(raw: &str, cwd: &Path) -> CliFileTarget {
    // Windows Explorer Directory\Background "%V" on drive roots like `C:\` turns into `C:"` under CommandLineToArgvW.
    let cleaned_raw: std::borrow::Cow<'_, str> = if raw.ends_with('"') {
        let stripped = raw.trim_end_matches('"');
        if stripped.len() == 2
            && stripped.as_bytes()[0].is_ascii_alphabetic()
            && stripped.as_bytes()[1] == b':'
        {
            std::borrow::Cow::Owned(format!(r"{stripped}\"))
        } else {
            std::borrow::Cow::Borrowed(stripped)
        }
    } else {
        std::borrow::Cow::Borrowed(raw)
    };
    let (path_part, line) = split_path_and_line(&cleaned_raw);
    let candidate = Path::new(path_part);
    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        cwd.join(candidate)
    };
    let normalized = normalize_lexical(&joined);
    let exists = normalized.exists();
    let final_path = if exists {
        std::fs::canonicalize(&normalized)
            .map(strip_extended_path_prefix)
            .unwrap_or(normalized)
    } else {
        normalized
    };

    CliFileTarget {
        path: final_path.to_string_lossy().into_owned(),
        line,
        create_if_missing: !exists,
    }
}

pub fn strip_extended_path_prefix(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        // Avoid breaking \\?\UNC\...
        if let Some(unc_rest) = stripped.strip_prefix(r"UNC\") {
            return PathBuf::from(format!(r"\\{}", unc_rest));
        }
        return PathBuf::from(stripped);
    }
    path
}

pub fn parse_cli_args(args: &[String], cwd: &Path) -> CliLaunchAction {
    let mut action = CliLaunchAction::default();
    let mut after_double_dash = false;

    for arg in args.iter().skip(1) {
        if !after_double_dash {
            match arg.as_str() {
                "--" => {
                    after_double_dash = true;
                    continue;
                }
                "-" => {
                    action.read_stdin = true;
                    continue;
                }
                "-h" | "--help" => {
                    action.show_help = true;
                    continue;
                }
                "-v" | "--version" => {
                    action.show_version = true;
                    continue;
                }
                "-d" | "--diff" => {
                    action.diff_mode = true;
                    continue;
                }
                "-n" | "--new" => {
                    action.new_tab = true;
                    continue;
                }
                "-p" | "--preview" => {
                    action.preview_only = true;
                    continue;
                }
                _ if arg.starts_with('-') && arg.len() > 1 => {
                    // Support combined short flags like -pn; ignore unknown flags before `--`
                    let chars = &arg[1..];
                    if chars.chars().all(|c| matches!(c, 'd' | 'n' | 'p' | 'h' | 'v')) {
                        for c in chars.chars() {
                            match c {
                                'd' => action.diff_mode = true,
                                'n' => action.new_tab = true,
                                'p' => action.preview_only = true,
                                'h' => action.show_help = true,
                                'v' => action.show_version = true,
                                _ => {}
                            }
                        }
                    }
                    continue;
                }
                _ => {}
            }
        }

        if !arg.trim().is_empty() {
            let target = resolve_target_path(arg, cwd);
            if target.line.is_none() && Path::new(&target.path).is_dir() {
                action.workspace_dir = Some(target.path);
            } else {
                action.files.push(target);
            }
        }
    }

    action
}

/// Print help/version output to parent console on Windows when invoked from a terminal.
#[cfg(windows)]
pub fn print_to_parent_console(text: &str) {
    use windows::Win32::System::Console::{AttachConsole, FreeConsole, ATTACH_PARENT_PROCESS};
    unsafe {
        let attached = AttachConsole(ATTACH_PARENT_PROCESS).is_ok();
        println!("\n{}", text);
        if attached {
            let _ = FreeConsole();
        }
    }
}

#[cfg(not(windows))]
pub fn print_to_parent_console(text: &str) {
    println!("{}", text);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_windows_drive_and_line() {
        assert_eq!(
            split_path_and_line(r"C:\docs\readme.md:42"),
            (r"C:\docs\readme.md", Some(42))
        );
        assert_eq!(
            split_path_and_line(r"C:\docs\readme.md"),
            (r"C:\docs\readme.md", None)
        );
        assert_eq!(split_path_and_line("plan.md:10"), ("plan.md", Some(10)));
        assert_eq!(split_path_and_line("plan.md:0"), ("plan.md:0", None));
    }

    #[test]
    fn parses_flags_and_relative_paths() {
        let cwd = PathBuf::from(r"C:\work\project");
        let args = vec![
            "lm.exe".into(),
            "-p".into(),
            r".\docs\notes.md:15".into(),
            "--new".into(),
        ];
        let parsed = parse_cli_args(&args, &cwd);
        assert!(parsed.preview_only);
        assert!(parsed.new_tab);
        assert_eq!(parsed.files.len(), 1);
        assert_eq!(parsed.files[0].line, Some(15));
        assert!(parsed.files[0].path.ends_with(r"docs\notes.md"));
    }

    #[test]
    fn ignores_unknown_flags_unless_after_double_dash() {
        let cwd = PathBuf::from(r"C:\work\project");
        let args = vec![
            "lm.exe".into(),
            "--unknown-flag".into(),
            "-x".into(),
            "--".into(),
            "-literal.md".into(),
        ];
        let parsed = parse_cli_args(&args, &cwd);
        assert_eq!(parsed.files.len(), 1);
        assert!(parsed.files[0].path.ends_with("-literal.md"));
    }

    #[test]
    fn parses_directory_and_diff_flags() {
        let dir = std::env::temp_dir().join("litemark_cli_dir_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let args = vec![
            "lm.exe".into(),
            "--diff".into(),
            ".".into(),
            "a.md".into(),
            "b.md".into(),
        ];
        let parsed = parse_cli_args(&args, &dir);
        assert!(parsed.diff_mode);
        assert!(parsed.workspace_dir.is_some());
        assert_eq!(parsed.files.len(), 2);

        let piped = parse_cli_args(&["lm.exe".into(), "-p".into(), "-".into()], &dir);
        assert!(piped.preview_only);
        assert!(piped.read_stdin);
        assert!(piped.files.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalizes_windows_explorer_drive_root_trailing_quote() {
        let target = resolve_target_path(r#"C:""#, Path::new(r"C:\work"));
        assert!(target.path.eq_ignore_ascii_case(r"C:\"));
        assert_eq!(target.line, None);
    }
}
