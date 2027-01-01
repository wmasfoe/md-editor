pub(crate) const MAIN_WINDOW_LABEL: &str = "main";

pub(crate) fn is_editor_webview(label: &str) -> bool {
    crate::editor_windows::is_editor_label(label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_editor_labels_have_editor_runtime_authority() {
        assert!(is_editor_webview(MAIN_WINDOW_LABEL));
        assert!(is_editor_webview(
            "editor-12345678-9abc-4def-8012-3456789abcde"
        ));
        assert!(!is_editor_webview("editor-invalid"));
        assert!(!is_editor_webview("settings"));
        assert!(!is_editor_webview("preview"));
    }
}
