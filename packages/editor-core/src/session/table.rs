//! Tab travel between table cells.

use crate::session::EditorSession;

impl EditorSession {
    /// Navigates the table cell containing the current selection.
    pub fn navigate_table(
        &mut self,
        backward: bool,
    ) -> Option<crate::table_navigation::TableNavigation> {
        // Cached per committed revision. `apply` invalidates this after a source change.
        if self.parsed_blocks.is_none() {
            self.parsed_blocks = self.document.blocks().ok();
        }
        let blocks = self.parsed_blocks.as_ref()?;
        crate::table_navigation::navigate_table_in_blocks(
            self.source(),
            blocks,
            self.selection.range(),
            backward,
        )
    }
}
