//! The open documents a window shows, and which one is in front.
//!
//! A tab pairs a document with the editor entity that renders it: the editing
//! session, undo history and scroll position all live in that entity, so two tabs
//! are independent by construction rather than by copying state around.
//!
//! The ordering rules are the part that is easy to get wrong — which tab becomes
//! active after a close, and what happens when the last one goes — so the set is
//! generic over what a tab holds and tested without a window.

use std::sync::Arc;

use gpui_kit::Entity;
use inkpoint_editor_gpui::TypesetView as DesktopEditor;

use crate::document::Document;

/// One open document and the editor that shows it.
/// Identity of an open tab.
///
/// Stable across saves: Save As and a first save both change the path, so the
/// path cannot be what a finished write is matched against.
pub(crate) type TabId = u64;

static NEXT_TAB_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Anything a tab set can find again by identity.
pub(crate) trait Identified {
    fn tab_id(&self) -> TabId;
}

pub(crate) struct Tab {
    pub(crate) id: TabId,
    pub(crate) document: Arc<Document>,
    pub(crate) editor: Entity<DesktopEditor>,
    /// Bumped on every edit to *this* document.
    ///
    /// It is per tab on purpose: a pending autosave has to survive the user typing
    /// in another document, or switching tabs within the idle window would silently
    /// cancel it.
    pub(crate) autosave_generation: u64,
}

impl Tab {
    /// Wraps a document and its editor.
    pub(crate) fn new(document: Arc<Document>, editor: Entity<DesktopEditor>) -> Self {
        Self {
            id: NEXT_TAB_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            document,
            editor,
            autosave_generation: 0,
        }
    }

    /// Whether the buffer differs from what is on disk.
    pub(crate) fn is_dirty(&self, cx: &gpui_kit::App) -> bool {
        self.editor.read(cx).markdown() != self.document.markdown
    }
}

/// Ordered tabs with one in front.
pub(crate) struct TabSet<T> {
    tabs: Vec<T>,
    active: usize,
}

impl<T> TabSet<T> {
    /// A set holding one tab, which is therefore active.
    pub(crate) fn new(tab: T) -> Self {
        Self {
            tabs: vec![tab],
            active: 0,
        }
    }

    /// How many tabs are open.
    pub(crate) fn len(&self) -> usize {
        self.tabs.len()
    }

    /// Whether nothing is open.
    pub(crate) fn is_empty(&self) -> bool {
        self.tabs.is_empty()
    }

    /// The tab in front.
    pub(crate) fn active(&self) -> &T {
        &self.tabs[self.active]
    }

    /// Where the active tab sits in the strip.
    pub(crate) fn active_index(&self) -> usize {
        self.active
    }

    /// Every tab, mutably, for a change that applies to all of them.
    pub(crate) fn iter_mut(&mut self) -> impl Iterator<Item = &mut T> {
        self.tabs.iter_mut()
    }

    /// Every tab, in strip order.
    pub(crate) fn tabs(&self) -> &[T] {
        &self.tabs
    }

    /// Opens `tab` and puts it in front.
    pub(crate) fn push(&mut self, tab: T) -> usize {
        self.tabs.push(tab);
        self.active = self.tabs.len() - 1;
        self.active
    }

    /// The index of the first tab `matches` accepts.
    pub(crate) fn position(&self, matches: impl Fn(&T) -> bool) -> Option<usize> {
        self.tabs.iter().position(matches)
    }

    /// Applies `change` to the first tab `matches` accepts.
    ///
    /// Both save paths need "the tab that owns this document", which is not the
    /// tab in front once the write has been running in the background. Returns
    /// whether a tab was found, so a caller can tell "applied" from "the document
    /// was closed meanwhile".
    pub(crate) fn update_where(
        &mut self,
        matches: impl Fn(&T) -> bool,
        change: impl FnOnce(&mut T),
    ) -> bool {
        let Some(index) = self.tabs.iter().position(matches) else {
            return false;
        };
        change(&mut self.tabs[index]);
        true
    }

    /// Puts the tab at `index` in front, if there is one.
    pub(crate) fn activate(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        self.active = index;
        true
    }

    /// Moves to the next or previous tab, wrapping at the ends.
    pub(crate) fn activate_next(&mut self, forward: bool) -> bool {
        if self.tabs.len() < 2 {
            return false;
        }
        let count = self.tabs.len();
        self.active = if forward {
            (self.active + 1) % count
        } else {
            (self.active + count - 1) % count
        };
        true
    }

    /// Closes the tab at `index`, returning it.
    ///
    /// The neighbour that takes over is the one that was to its right, or the new
    /// last tab when the closed one was at the end. Closing the active tab
    /// therefore keeps the strip where the user is looking instead of jumping
    /// back to the first one.
    pub(crate) fn close(&mut self, index: usize) -> Option<T> {
        if index >= self.tabs.len() {
            return None;
        }
        let closed = self.tabs.remove(index);
        if self.tabs.is_empty() {
            self.active = 0;
        } else if index < self.active {
            self.active -= 1;
        } else if self.active >= self.tabs.len() {
            self.active = self.tabs.len() - 1;
        }
        Some(closed)
    }
}

impl Identified for Tab {
    fn tab_id(&self) -> TabId {
        self.id
    }
}

/// Installing a result by identity, for sets of identified tabs.
impl<T: Identified> TabSet<T> {
    /// Applies `change` to the tab with `id`, reporting whether it is still open.
    pub(crate) fn update_by_id(&mut self, id: TabId, change: impl FnOnce(&mut T)) -> bool {
        self.update_where(|tab| tab.tab_id() == id, change)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui_kit::AppContext as _;

    /// Two open documents keep their own history and dirty state.
    ///
    /// This is the whole point of a tab owning its editor entity: undo in one
    /// document must not reach into another, and a document that differs from
    /// disk must not make its neighbour look unsaved.
    #[gpui_kit::test]
    fn two_tabs_keep_their_own_history_and_dirty_state(cx: &mut gpui_kit::TestAppContext) {
        cx.update(gpui_kit::init);
        // One window holds both editors: what is being tested is that they are
        // separate entities, not that they are in separate windows.
        let (first, vcx) = cx.add_window_view(|window, cx| DesktopEditor::new(window, cx, ""));
        let second = vcx.update(|window, cx| cx.new(|cx| DesktopEditor::new(window, cx, "")));
        let mut set = TabSet::new(Tab::new(Arc::new(Document::default()), first.clone()));
        set.push(Tab::new(Arc::new(Document::default()), second.clone()));

        // An edited document has something to undo; the untouched one does not.
        first.update(cx, |editor, cx| {
            editor
                .replace_markdown_undoable("edited", None, cx)
                .expect("the edit applies");
        });
        cx.update(|cx| {
            assert!(first.read(cx).can_undo(), "the edited tab can undo");
            assert!(
                !second.read(cx).can_undo(),
                "the untouched tab has its own, empty history"
            );
        });

        // Dirty follows the buffer, so only the edited tab is unsaved.
        cx.update(|cx| {
            assert!(set.tabs()[0].is_dirty(cx));
            assert!(!set.tabs()[1].is_dirty(cx));
        });

        // Opening a document in the second tab does not touch the first.
        cx.update(|cx| {
            assert_eq!(first.read(cx).markdown(), "edited");
            assert_eq!(second.read(cx).markdown(), "");
        });
    }

    fn set() -> TabSet<&'static str> {
        TabSet::new("first")
    }

    #[test]
    fn one_tab_is_active_and_alone() {
        let set = set();
        assert_eq!(set.len(), 1);
        assert_eq!(set.active_index(), 0);
        assert_eq!(*set.active(), "first");
        assert!(!set.is_empty());
    }

    #[test]
    fn opening_a_tab_puts_it_in_front() {
        let mut set = set();
        assert_eq!(set.push("second"), 1);
        assert_eq!(set.active_index(), 1);
        assert_eq!(set.len(), 2);
        assert_eq!(*set.active(), "second");
    }

    #[test]
    fn moving_between_tabs_wraps() {
        let mut set = set();
        set.push("second");
        set.push("third");
        set.activate(0);
        assert!(set.activate_next(true));
        assert_eq!(set.active_index(), 1);
        set.activate(2);
        assert!(set.activate_next(true));
        assert_eq!(set.active_index(), 0, "forward from the last wraps");
        assert!(set.activate_next(false));
        assert_eq!(set.active_index(), 2, "backward from the first wraps");
    }

    #[test]
    fn one_tab_cannot_be_cycled() {
        let mut set = set();
        assert!(!set.activate_next(true));
        assert!(!set.activate_next(false));
    }

    #[test]
    fn closing_the_active_tab_selects_its_neighbour() {
        let mut set = set();
        set.push("second");
        set.push("third");
        set.activate(1);
        assert_eq!(set.close(1), Some("second"));
        assert_eq!(set.len(), 2);
        assert_eq!(set.active_index(), 1, "the tab to the right took over");
        assert_eq!(*set.active(), "third");
    }

    #[test]
    fn closing_the_last_tab_selects_the_new_last() {
        let mut set = set();
        set.push("second");
        set.activate(1);
        assert_eq!(set.close(1), Some("second"));
        assert_eq!(set.active_index(), 0);
        assert_eq!(set.len(), 1);
    }

    #[test]
    fn closing_before_the_active_tab_keeps_the_same_tab_in_front() {
        let mut set = set();
        set.push("second");
        set.push("third");
        set.activate(2);
        assert_eq!(set.close(0), Some("first"));
        assert_eq!(set.active_index(), 1);
        assert_eq!(*set.active(), "third", "the tab in front did not change");
    }

    #[test]
    fn closing_every_tab_empties_the_set() {
        let mut set = set();
        assert_eq!(set.close(0), Some("first"));
        assert_eq!(set.len(), 0);
        assert!(set.is_empty());
        assert!(set.close(0).is_none());
    }

    #[test]
    fn an_index_past_the_end_is_ignored() {
        let mut set = set();
        assert!(!set.activate(9));
        assert!(set.close(9).is_none());
        assert_eq!(set.len(), 1);
    }

    /// A save is matched by identity, not by path.
    ///
    /// Save As and the first save of an untitled document both write a path the
    /// tab has never had, so a path-keyed lookup would drop the result and leave
    /// that tab on its old path, still dirty.
    #[gpui_kit::test]
    fn a_saved_document_lands_on_the_tab_that_started_the_save(cx: &mut gpui_kit::TestAppContext) {
        cx.update(gpui_kit::init);
        let (first, vcx) = cx.add_window_view(|window, cx| DesktopEditor::new(window, cx, ""));
        let second = vcx.update(|window, cx| cx.new(|cx| DesktopEditor::new(window, cx, "")));
        let mut set = TabSet::new(Tab::new(Arc::new(Document::default()), first.clone()));
        set.push(Tab::new(Arc::new(Document::default()), second.clone()));

        let id = set.tabs()[0].tab_id();
        // The user switched to the other tab while the write was running.
        set.activate(1);

        // Built field by field: the other fields (encoding, line endings) are the
        // document's own business, not something a test should invent.
        let mut saved = Document::default();
        saved.path = Some("/tmp/first-save.md".into());
        saved.markdown = "written".into();
        assert!(set.update_by_id(id, |tab| tab.document = Arc::new(saved)));

        assert_eq!(
            set.tabs()[0].document.path.as_deref(),
            Some(std::path::Path::new("/tmp/first-save.md")),
            "the saving tab took the new path"
        );
        assert!(
            set.tabs()[1].document.path.is_none(),
            "the front tab is untouched"
        );
        assert!(
            !set.update_by_id(id + 999, |_| panic!("no such tab")),
            "a closed tab takes no result"
        );
    }

    /// A document already open is found again by its path.
    ///
    /// Opening the same file twice used to push a second tab with its own editor,
    /// its own parse and its own undo history: every visit to a file the user had
    /// already opened paid the full open cost again and left another copy of the
    /// document behind.
    #[gpui_kit::test]
    fn an_open_document_is_found_by_its_path(cx: &mut gpui_kit::TestAppContext) {
        cx.update(gpui_kit::init);
        let (first, vcx) = cx.add_window_view(|window, cx| DesktopEditor::new(window, cx, "a"));
        let second = vcx.update(|window, cx| cx.new(|cx| DesktopEditor::new(window, cx, "b")));
        let mut a = Document::default();
        a.path = Some("/tmp/a.md".into());
        let mut b = Document::default();
        b.path = Some("/tmp/b.md".into());
        let mut set = TabSet::new(Tab::new(Arc::new(a), first.clone()));
        set.push(Tab::new(Arc::new(b), second.clone()));

        assert_eq!(
            set.position(
                |tab| tab.document.path.as_deref() == Some(std::path::Path::new("/tmp/b.md"))
            ),
            Some(1)
        );
        assert_eq!(
            set.position(
                |tab| tab.document.path.as_deref() == Some(std::path::Path::new("/tmp/none.md"))
            ),
            None
        );
    }

    #[test]
    fn an_update_lands_on_the_matching_tab_only() {
        let mut set = set();
        set.push("second");
        assert!(set.update_where(|tab| *tab == "second", |tab| *tab = "renamed"));
        assert_eq!(set.tabs(), ["first", "renamed"]);
    }

    #[test]
    fn an_update_with_no_match_changes_nothing() {
        let mut set = set();
        assert!(!set.update_where(|tab| *tab == "absent", |tab| *tab = "x"));
        assert_eq!(set.tabs(), ["first"]);
    }

    #[test]
    fn the_active_tab_can_be_edited_through_the_set() {
        let mut set = set();
        set.push("second");
        set.update_where(|tab| *tab == "second", |tab| *tab = "renamed");
        assert_eq!(*set.active(), "renamed");
        assert_eq!(set.tabs(), ["first", "renamed"]);
    }
}
