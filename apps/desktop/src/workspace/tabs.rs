//! The open documents a window shows, and which one is in front.
//!
//! The ordering rules are the part that is easy to get wrong — which tab becomes
//! active after a close, and what happens when the last one goes — so the set is
//! generic over what a tab holds and tested without a window. Wiring it to the
//! editor entities is the next step; until then it is compiled for tests only.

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

    /// The tab in front, mutably.
    pub(crate) fn active_mut(&mut self) -> &mut T {
        &mut self.tabs[self.active]
    }

    /// Where the active tab sits in the strip.
    pub(crate) fn active_index(&self) -> usize {
        self.active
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

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn the_active_tab_can_be_edited_through_the_set() {
        let mut set = set();
        set.push("second");
        *set.active_mut() = "renamed";
        assert_eq!(*set.active(), "renamed");
        assert_eq!(set.tabs(), ["first", "renamed"]);
    }
}
