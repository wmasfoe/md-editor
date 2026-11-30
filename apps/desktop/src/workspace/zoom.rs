//! The body size steps the zoom shortcuts walk through.
//!
//! The settings accept 13–22 px, so a zoom step is clamped to the same range: a
//! shortcut that pushed the stored value outside it would be silently rewritten on
//! the next load, and the document would jump.

/// The smallest body size the settings accept, in pixels.
pub(crate) const MIN: u8 = 13;

/// The largest body size the settings accept, in pixels.
pub(crate) const MAX: u8 = 22;

/// The default body size, and what "actual size" restores.
pub(crate) const DEFAULT: u8 = 17;

/// The next size up or down, clamped to the accepted range.
pub(crate) fn step(current: u8, larger: bool) -> u8 {
    if larger {
        current.saturating_add(1).clamp(MIN, MAX)
    } else {
        current.saturating_sub(1).clamp(MIN, MAX)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_step_moves_one_pixel() {
        assert_eq!(step(17, true), 18);
        assert_eq!(step(17, false), 16);
    }

    #[test]
    fn the_top_and_bottom_of_the_range_are_where_the_settings_stop() {
        assert_eq!(step(MAX, true), MAX);
        assert_eq!(step(MIN, false), MIN);
    }

    #[test]
    fn a_stored_value_outside_the_range_is_pulled_back_into_it() {
        // An older build could have written anything; the first zoom fixes it.
        assert_eq!(step(4, false), MIN);
        assert_eq!(step(40, true), MAX);
    }

    #[test]
    fn actual_size_is_the_default() {
        assert!((MIN..=MAX).contains(&DEFAULT), "the default is usable");
    }
}
