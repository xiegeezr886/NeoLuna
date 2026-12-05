//! The QR window's state machine, driven once per poll of `/api/qr`. Pure: the
//! shell feeds it what the console server said and a clock, and does what the
//! returned actions say.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// A QR is on screen.
    Scanning,
    /// The QR file is gone; whether that was a scan is being found out.
    Checking,
    /// The gateway came online right after the QR went away.
    Confirmed,
    /// It did not.
    Expired,
}

/// What the QR window shows. Sent to it on every change and returned by
/// `qr_current`. It never contains the file's path, only the image.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct State {
    pub present: bool,
    pub since: Option<i64>,
    pub challenge: bool,
    pub deadline_at: Option<i64>,
    pub image: Option<String>,
    pub phase: Phase,
}

/// `/api/qr` as the console server reports it.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Poll {
    #[serde(default)]
    pub present: bool,
    #[serde(default)]
    pub since: Option<i64>,
    #[serde(default)]
    pub challenge: bool,
    #[serde(default)]
    pub deadline_at: Option<i64>,
    #[serde(default)]
    pub image: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// The page must show `Machine::state`.
    Announce,
    /// Bring the window up.
    Open,
    /// The window has done its job.
    Close,
}

/// How long the gateway gets to come online after the QR file is gone. The
/// worker rewrites `traffic.json` the moment a login succeeds, so a real
/// confirmation is seen on the next poll; four seconds cover a slow one.
const CHECK_MS: u64 = 4_000;
/// How long the outcome stays readable before the window closes.
const LINGER_MS: u64 = 2_500;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    Idle,
    Showing,
    Leaving,
    Verdict,
}

#[derive(Debug)]
pub struct Machine {
    stage: Stage,
    leave_by: u64,
    close_at: u64,
    /// Set when the user closes the window: the QR is still there, but it is
    /// not brought back until a new one arrives (or the tray asks).
    dismissed: bool,
    state: Option<State>,
}

impl Default for Machine {
    fn default() -> Self {
        Machine { stage: Stage::Idle, leave_by: 0, close_at: 0, dismissed: false, state: None }
    }
}

impl Machine {
    pub fn state(&self) -> Option<State> {
        self.state.clone()
    }

    /// `poll` is `None` when the console server could not be reached: nothing
    /// is known then, so nothing changes. `online` is asked at most once, and
    /// only while the outcome of a disappeared QR is still undecided.
    pub fn observe(
        &mut self,
        poll: Option<Poll>,
        now: u64,
        mut online: impl FnMut() -> Option<bool>,
    ) -> Vec<Action> {
        let mut actions = Vec::new();
        let Some(poll) = poll else { return actions };
        if poll.present {
            let state = State {
                present: true,
                since: poll.since,
                challenge: poll.challenge,
                deadline_at: poll.deadline_at,
                image: poll.image,
                phase: Phase::Scanning,
            };
            let new_qr = self.stage != Stage::Showing || self.state.as_ref().is_none_or(|shown| shown.since != poll.since);
            if new_qr {
                // Also the way back from "the QR expired" when a new one came
                // before the window closed.
                self.stage = Stage::Showing;
                self.dismissed = false;
                self.state = Some(state);
                actions.push(Action::Announce);
                actions.push(Action::Open);
            } else if let Some(shown) = &mut self.state {
                // The image is the same file; the demand behind it may not be.
                if (shown.challenge, shown.deadline_at) != (poll.challenge, poll.deadline_at) {
                    shown.challenge = poll.challenge;
                    shown.deadline_at = poll.deadline_at;
                    actions.push(Action::Announce);
                }
            }
            return actions;
        }
        self.dismissed = false;
        match self.stage {
            Stage::Idle => {}
            Stage::Showing => {
                self.stage = Stage::Leaving;
                self.leave_by = now + CHECK_MS;
                if let Some(state) = &mut self.state {
                    state.present = false;
                    state.image = None;
                    state.phase = Phase::Checking;
                }
                actions.push(Action::Announce);
            }
            Stage::Leaving => {
                let confirmed = online().unwrap_or(false);
                if confirmed || now >= self.leave_by {
                    self.stage = Stage::Verdict;
                    self.close_at = now + LINGER_MS;
                    if let Some(state) = &mut self.state {
                        state.phase = if confirmed { Phase::Confirmed } else { Phase::Expired };
                    }
                    actions.push(Action::Announce);
                }
            }
            Stage::Verdict => {
                if now >= self.close_at {
                    self.stage = Stage::Idle;
                    self.state = None;
                    actions.push(Action::Close);
                }
            }
        }
        actions
    }

    /// The user closed the window while a QR was showing.
    pub fn dismiss(&mut self) {
        self.dismissed = true;
    }

    /// The tray asked for the window: the same QR is brought back.
    pub fn restore(&mut self) -> bool {
        if self.dismissed {
            self.dismissed = false;
            self.stage == Stage::Showing
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn qr(since: i64) -> Poll {
        Poll { present: true, since: Some(since), challenge: false, deadline_at: None, image: Some("data:image/png;base64,AA".into()) }
    }
    fn gone() -> Poll {
        Poll { present: false, since: None, challenge: false, deadline_at: None, image: None }
    }
    fn offline() -> Option<bool> {
        Some(false)
    }

    #[test]
    fn a_new_qr_opens_the_window_and_is_announced_once() {
        let mut machine = Machine::default();
        assert_eq!(machine.observe(Some(qr(10)), 0, offline), [Action::Announce, Action::Open]);
        // The same QR again changes nothing: the window is neither refocused nor redrawn.
        assert_eq!(machine.observe(Some(qr(10)), 1_000, offline), []);
        assert_eq!(machine.state().unwrap().phase, Phase::Scanning);
        // A challenge published after the QR appeared only updates the page.
        let mut demand = qr(10);
        demand.challenge = true;
        demand.deadline_at = Some(170_000);
        assert_eq!(machine.observe(Some(demand), 2_000, offline), [Action::Announce]);
        assert_eq!(machine.state().unwrap().deadline_at, Some(170_000));
    }

    #[test]
    fn a_qr_that_goes_away_with_the_gateway_online_is_confirmed_then_the_window_closes() {
        let mut machine = Machine::default();
        machine.observe(Some(qr(10)), 0, offline);
        assert_eq!(machine.observe(Some(gone()), 1_000, offline), [Action::Announce]);
        assert_eq!(machine.state().unwrap().phase, Phase::Checking);
        assert_eq!(machine.observe(Some(gone()), 2_000, || Some(true)), [Action::Announce]);
        assert_eq!(machine.state().unwrap().phase, Phase::Confirmed);
        assert_eq!(machine.observe(Some(gone()), 3_000, offline), [], "the outcome stays readable");
        assert_eq!(machine.observe(Some(gone()), 4_500, offline), [Action::Close]);
        assert_eq!(machine.state(), None);
        assert_eq!(machine.observe(Some(gone()), 5_000, offline), []);
    }

    #[test]
    fn a_qr_that_goes_away_unanswered_is_expired_after_the_check_window() {
        let mut machine = Machine::default();
        machine.observe(Some(qr(10)), 0, offline);
        let mut asked = 0;
        machine.observe(Some(gone()), 1_000, offline);
        assert_eq!(machine.observe(Some(gone()), 4_999, || { asked += 1; Some(false) }), []);
        assert_eq!(asked, 1);
        assert_eq!(machine.observe(Some(gone()), 5_000, offline), [Action::Announce]);
        assert_eq!(machine.state().unwrap().phase, Phase::Expired);
        assert_eq!(machine.observe(Some(gone()), 7_500, offline), [Action::Close]);
    }

    #[test]
    fn a_new_qr_during_the_outcome_wins_and_an_unreachable_server_changes_nothing() {
        let mut machine = Machine::default();
        machine.observe(Some(qr(10)), 0, offline);
        machine.observe(Some(gone()), 1_000, offline);
        assert_eq!(machine.observe(None, 2_000, offline), []);
        assert_eq!(machine.state().unwrap().phase, Phase::Checking);
        assert_eq!(machine.observe(Some(qr(11)), 3_000, offline), [Action::Announce, Action::Open]);
        assert_eq!(machine.state().unwrap().since, Some(11));
        assert_eq!(machine.state().unwrap().phase, Phase::Scanning);
    }

    #[test]
    fn a_dismissed_window_stays_away_until_a_new_qr_or_the_tray() {
        let mut machine = Machine::default();
        machine.observe(Some(qr(10)), 0, offline);
        machine.dismiss();
        assert_eq!(machine.observe(Some(qr(10)), 1_000, offline), []);
        assert!(machine.restore(), "the tray brings the same QR back");
        assert!(!machine.restore(), "and only once");
        assert_eq!(machine.observe(Some(gone()), 2_000, offline), [Action::Announce]);
        machine.dismiss();
        assert!(!machine.restore(), "the outcome is not a QR to restore");
        machine.observe(Some(qr(11)), 3_000, offline);
        machine.dismiss();
        assert_eq!(machine.observe(Some(qr(12)), 4_000, offline), [Action::Announce, Action::Open], "a new QR opens again");
    }
}
