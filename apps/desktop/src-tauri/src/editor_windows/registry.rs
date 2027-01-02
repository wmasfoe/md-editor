use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    time::Instant,
};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use uuid::Uuid;

use super::identity::{Locator, OpenKind, OpenTarget, ResolvedPath};

pub(crate) const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
pub(crate) const STALE_OPEN: &str = "This editor open request is no longer current";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotInput {
    pub(crate) revision: u64,
    pub(crate) document_path: Option<PathBuf>,
    pub(crate) workspace_path: Option<PathBuf>,
    #[serde(default)]
    pub(crate) occupied: bool,
}

#[derive(Default, Eq, PartialEq)]
pub(crate) struct Snapshot {
    pub(crate) revision: u64,
    pub(crate) document: Option<Locator>,
    pub(crate) workspace: Option<Locator>,
    pub(crate) occupied: bool,
}

impl TryFrom<SnapshotInput> for Snapshot {
    type Error = String;

    fn try_from(input: SnapshotInput) -> Result<Self, Self::Error> {
        if input.revision > MAX_SAFE_INTEGER {
            return Err("Editor snapshot revision is out of range".into());
        }
        Ok(Self {
            revision: input.revision,
            document: input
                .document_path
                .map(|path| Locator::snapshot(path, OpenKind::Document))
                .transpose()?,
            workspace: input
                .workspace_path
                .map(|path| Locator::snapshot(path, OpenKind::Workspace))
                .transpose()?,
            occupied: input.occupied,
        })
    }
}

impl Snapshot {
    fn locator(&self, kind: OpenKind) -> Option<&Locator> {
        match kind {
            OpenKind::Document => self.document.as_ref(),
            OpenKind::Workspace => self.workspace.as_ref(),
        }
    }
}

#[derive(Serialize)]
pub(crate) struct WindowSession {
    pub(crate) label: String,
    pub(crate) generation: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Completion {
    Opened,
    Positioned,
    Unpositioned,
    Cancelled,
    Failed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RouteOutcome {
    Focused,
    Opened,
    Positioned,
    Unpositioned,
    Cancelled,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct RouteResponse {
    pub(crate) label: String,
    pub(crate) outcome: RouteOutcome,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenDelivery {
    pub(crate) request_id: String,
    pub(crate) generation: u64,
    pub(crate) kind: OpenKind,
    pub(crate) path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) navigation: Option<serde_json::Value>,
    pub(crate) navigation_only: bool,
}

pub(crate) type OutcomeReceiver = watch::Receiver<Option<Result<RouteResponse, String>>>;
pub(crate) type ObservedPaths = HashMap<Locator, ResolvedPath>;

#[derive(Clone, Copy, PartialEq, Eq)]
enum OpenPhase {
    Reserved,
    Claimed,
    Applying,
}

struct Pending {
    id: Uuid,
    target: OpenTarget,
    navigation: Option<serde_json::Value>,
    navigation_only: bool,
    initial_document: Option<Locator>,
    deadline: Instant,
    phase: OpenPhase,
    outcome: watch::Sender<Option<Result<RouteResponse, String>>>,
}

struct Entry {
    generation: u64,
    ready: bool,
    reveal_on_ready: bool,
    last_active: u64,
    initial_main: bool,
    snapshot: Snapshot,
    pending: Option<Pending>,
}

pub(crate) struct Assignment {
    pub(crate) label: String,
    pub(crate) request_id: Uuid,
    pub(crate) create: bool,
    pub(crate) ready: bool,
    pub(crate) outcome: OutcomeReceiver,
}

pub(crate) enum Plan {
    Focus(String),
    Join(OutcomeReceiver),
    Wait,
    Assigned(Assignment),
}

pub(crate) struct Registry {
    entries: BTreeMap<String, Entry>,
    changes: watch::Sender<u64>,
    generation: u64,
    activity: u64,
    admissions: usize,
    frozen: bool,
}

impl Default for Registry {
    fn default() -> Self {
        Self {
            entries: BTreeMap::new(),
            changes: watch::channel(0).0,
            generation: 0,
            activity: 0,
            admissions: 0,
            frozen: false,
        }
    }
}

impl Registry {
    pub(crate) fn begin_open(&mut self) -> Result<(), String> {
        if self.frozen {
            return Err("The application is preparing to quit".into());
        }
        self.admissions += 1;
        Ok(())
    }

    pub(crate) fn end_open(&mut self) {
        self.admissions -= 1;
    }

    pub(crate) fn freeze(&mut self) -> Result<(), String> {
        if self.frozen {
            return Err("The application is already preparing to quit".into());
        }
        if self.admissions != 0 || self.entries.values().any(|entry| entry.pending.is_some()) {
            return Err("An editor window is still opening".into());
        }
        self.frozen = true;
        Ok(())
    }

    pub(crate) fn thaw(&mut self) {
        self.frozen = false;
    }

    pub(crate) fn register(&mut self, label: String, reveal_on_ready: bool) {
        let generation = self.next_generation();
        let initial_main = label == "main" && !reveal_on_ready;
        let replaced = self.entries.insert(
            label,
            Entry {
                generation,
                ready: false,
                reveal_on_ready,
                last_active: 0,
                initial_main,
                snapshot: Snapshot::default(),
                pending: None,
            },
        );
        debug_assert!(replaced.is_none());
        self.signal();
    }

    pub(crate) fn new_window(&mut self) -> String {
        let label = format!("editor-{}", Uuid::new_v4());
        self.register(label.clone(), true);
        label
    }

    pub(crate) fn reopen(&mut self) -> (String, bool) {
        if let Some(label) = self.most_recent(false) {
            return (label, false);
        }
        (self.new_window(), true)
    }

    pub(crate) fn generation(&self, label: &str) -> Result<u64, String> {
        self.entries
            .get(label)
            .map(|entry| entry.generation)
            .ok_or_else(|| "Only a registered editor window can use editor routing".into())
    }

    pub(crate) fn require_ready(&self, label: &str, generation: u64) -> Result<(), String> {
        let entry = self.current_entry(label, generation)?;
        if !entry.ready {
            return Err("The editor window is not ready".into());
        }
        Ok(())
    }

    pub(crate) fn page_started(&mut self, label: &str) -> bool {
        if !self.entries.contains_key(label) {
            return false;
        }
        let generation = self.next_generation();
        let entry = self.entries.get_mut(label).expect("registered window");
        entry.generation = generation;
        entry.ready = false;
        if entry
            .pending
            .as_ref()
            .is_some_and(|pending| pending.phase != OpenPhase::Reserved)
        {
            let pending = entry.pending.take().expect("claimed request");
            pending.outcome.send_replace(Some(Err(
                "The target editor reloaded during the open request".into(),
            )));
        }
        self.signal();
        true
    }

    pub(crate) fn ready(
        &mut self,
        label: &str,
        generation: u64,
        snapshot: Snapshot,
        observed: &ObservedPaths,
    ) -> Result<Option<bool>, String> {
        let entry = self.current_entry(label, generation)?;
        if entry.ready {
            return Ok(None);
        }
        self.check_owners(label, &snapshot, observed)?;
        let entry = self.entries.get_mut(label).expect("current window");
        if entry.initial_main
            && (snapshot.occupied || snapshot.document.is_some() || snapshot.workspace.is_some())
        {
            entry.initial_main = false;
        }
        entry.snapshot = snapshot;
        entry.ready = true;
        let reveal = std::mem::take(&mut entry.reveal_on_ready);
        self.signal();
        Ok(Some(reveal))
    }

    pub(crate) fn update(
        &mut self,
        label: &str,
        generation: u64,
        mut snapshot: Snapshot,
        observed: &ObservedPaths,
    ) -> Result<(), String> {
        self.require_ready(label, generation)?;
        let entry = self.current_entry(label, generation)?;
        if snapshot.revision <= entry.snapshot.revision {
            return Err("The editor snapshot revision is stale".into());
        }
        self.keep_uncontested_workspace(label, &mut snapshot, observed);
        self.check_owners(label, &snapshot, observed)?;
        let entry = self.entries.get_mut(label).expect("current window");
        entry.initial_main = false;
        entry.snapshot = snapshot;
        self.signal();
        Ok(())
    }

    pub(crate) fn record_focus(&mut self, label: &str) {
        if let Some(entry) = self.entries.get_mut(label) {
            self.activity += 1;
            entry.last_active = self.activity;
        }
    }

    pub(crate) fn most_recent(&self, require_ready: bool) -> Option<String> {
        self.entries
            .iter()
            .filter(|(_, entry)| entry.ready || !require_ready)
            .max_by_key(|(label, entry)| (entry.ready, entry.last_active, Reverse(*label)))
            .map(|(label, _)| label.clone())
    }

    fn initial_empty_main(&self) -> Option<String> {
        self.entries
            .iter()
            .find(|(_, entry)| {
                entry.initial_main
                    && entry.pending.is_none()
                    && !entry.snapshot.occupied
                    && entry.snapshot.document.is_none()
                    && entry.snapshot.workspace.is_none()
            })
            .map(|(label, _)| label.clone())
    }

    pub(crate) fn is_ready(&self, label: &str) -> Option<bool> {
        self.entries.get(label).map(|entry| entry.ready)
    }

    pub(crate) fn unregister(&mut self, label: &str, reason: &str) {
        if let Some(entry) = self.entries.remove(label) {
            if let Some(pending) = entry.pending {
                pending.outcome.send_replace(Some(Err(reason.into())));
            }
            self.signal();
        }
    }

    pub(crate) fn abort_before_apply(&mut self, label: &str, id: Uuid, reason: &str) {
        let Some(entry) = self.entries.get_mut(label) else {
            return;
        };
        if entry
            .pending
            .as_ref()
            .is_some_and(|pending| pending.id == id && pending.phase != OpenPhase::Applying)
        {
            let pending = entry.pending.take().expect("current request");
            pending.outcome.send_replace(Some(Err(reason.into())));
            self.signal();
        }
    }

    pub(crate) fn observe(&self) -> (watch::Receiver<u64>, Vec<Locator>) {
        let paths = self
            .entries
            .values()
            .flat_map(|entry| {
                entry
                    .snapshot
                    .document
                    .iter()
                    .chain(entry.snapshot.workspace.iter())
                    .chain(entry.pending.iter().map(|pending| &pending.target.locator))
                    .chain(
                        entry
                            .pending
                            .iter()
                            .filter_map(|pending| pending.initial_document.as_ref()),
                    )
            })
            .cloned()
            .collect();
        (self.changes.subscribe(), paths)
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub(crate) fn plan(
        &mut self,
        target: &OpenTarget,
        observed: &ObservedPaths,
        deadline: Instant,
        navigation: Option<&serde_json::Value>,
    ) -> Plan {
        let existing = self
            .entries
            .iter()
            .filter(|(_, entry)| {
                entry
                    .snapshot
                    .locator(target.kind)
                    .is_some_and(|locator| target.resolved.same_entry(&observed[locator]))
            })
            .max_by_key(|(_, entry)| (entry.ready, entry.last_active))
            .map(|(label, entry)| (label.clone(), entry.ready, entry.pending.is_some()));
        if let Some((label, ready, busy)) = existing {
            if !ready || (navigation.is_some() && busy) {
                return Plan::Wait;
            }
            if navigation.is_none() {
                return Plan::Focus(label);
            }
            let entry = self.entries.get_mut(&label).expect("existing window");
            let request_id = Uuid::new_v4();
            let (sender, outcome) = watch::channel(None);
            entry.pending = Some(Pending {
                id: request_id,
                target: target.clone(),
                navigation: navigation.cloned(),
                navigation_only: true,
                initial_document: None,
                deadline,
                phase: OpenPhase::Reserved,
                outcome: sender,
            });
            self.signal();
            return Plan::Assigned(Assignment {
                label,
                request_id,
                create: false,
                ready: true,
                outcome,
            });
        }

        for pending in self
            .entries
            .values()
            .filter_map(|entry| entry.pending.as_ref())
        {
            if pending.target.kind == target.kind
                && target
                    .resolved
                    .same_entry(&observed[&pending.target.locator])
            {
                if navigation.is_some() {
                    return Plan::Wait;
                }
                return Plan::Join(pending.outcome.subscribe());
            }
            if target.kind == OpenKind::Document
                && pending
                    .initial_document
                    .as_ref()
                    .is_some_and(|locator| target.resolved.same_entry(&observed[locator]))
            {
                return Plan::Wait;
            }
        }

        let existing = match target.kind {
            OpenKind::Workspace => self.initial_empty_main(),
            OpenKind::Document => self
                .innermost_workspace(target, observed)
                .or_else(|| self.most_recent(false)),
        };
        let create = existing.is_none();
        let label = existing.unwrap_or_else(|| self.new_window());
        let entry = self.entries.get_mut(&label).expect("assigned window");
        if entry.pending.is_some() {
            return Plan::Wait;
        }
        entry.initial_main = false;

        let request_id = Uuid::new_v4();
        let (sender, outcome) = watch::channel(None);
        let ready = entry.ready;
        entry.pending = Some(Pending {
            id: request_id,
            target: target.clone(),
            navigation: navigation.cloned(),
            navigation_only: false,
            initial_document: None,
            deadline,
            phase: OpenPhase::Reserved,
            outcome: sender,
        });
        self.signal();
        Plan::Assigned(Assignment {
            label,
            request_id,
            create,
            ready,
            outcome,
        })
    }

    pub(crate) fn take(
        &mut self,
        label: &str,
        generation: u64,
        now: Instant,
    ) -> Result<Option<OpenDelivery>, String> {
        self.require_ready(label, generation)?;
        let entry = self.entries.get_mut(label).expect("current window");
        let Some(pending) = &mut entry.pending else {
            return Ok(None);
        };
        if now >= pending.deadline || pending.phase != OpenPhase::Reserved {
            return Ok(None);
        }
        let path =
            crate::file_commands::path_utils::strip_verbatim_prefix(&pending.target.locator.path);
        let path = path
            .to_str()
            .ok_or("This path cannot be represented in the editor")?
            .into();
        pending.phase = OpenPhase::Claimed;
        Ok(Some(OpenDelivery {
            request_id: pending.id.to_string(),
            generation,
            kind: pending.target.kind,
            path,
            navigation: pending.navigation.clone(),
            navigation_only: pending.navigation_only,
        }))
    }

    fn current_claim(
        &self,
        label: &str,
        generation: u64,
        request_id: Uuid,
        now: Instant,
    ) -> Result<&Pending, String> {
        let entry = self.current_entry(label, generation)?;
        entry
            .pending
            .as_ref()
            .filter(|pending| {
                entry.ready
                    && pending.id == request_id
                    && match pending.phase {
                        OpenPhase::Reserved => false,
                        OpenPhase::Claimed => now < pending.deadline,
                        OpenPhase::Applying => true,
                    }
            })
            .ok_or_else(|| STALE_OPEN.into())
    }

    pub(crate) fn require_before_apply(
        &self,
        label: &str,
        generation: u64,
        request_id: Uuid,
        now: Instant,
    ) -> Result<(), String> {
        if self
            .current_claim(label, generation, request_id, now)?
            .phase
            != OpenPhase::Claimed
        {
            return Err(STALE_OPEN.into());
        }
        Ok(())
    }

    pub(crate) fn begin_apply(
        &mut self,
        label: &str,
        generation: u64,
        request_id: Uuid,
        now: Instant,
    ) -> Result<(), String> {
        self.require_before_apply(label, generation, request_id, now)?;
        // Once the renderer can mutate the editor, only a terminal receipt or
        // native lifecycle invalidation can give the reservation back.
        self.claimed_request_mut(label).phase = OpenPhase::Applying;
        Ok(())
    }

    /// Confirm a navigation-only request still targets the live document before
    /// applying cursor movement. The target, registered snapshot and renderer path
    /// must all resolve freshly to the filesystem identity captured when planned.
    pub(crate) fn verify_navigation_target(
        &self,
        label: &str,
        generation: u64,
        request_id: Uuid,
        live: &Locator,
        observed: &ObservedPaths,
        now: Instant,
    ) -> Result<bool, String> {
        let pending = self.current_claim(label, generation, request_id, now)?;
        if !pending.navigation_only
            || pending.target.kind != OpenKind::Document
            || pending.phase != OpenPhase::Applying
        {
            return Err(STALE_OPEN.into());
        }
        let entry = self.current_entry(label, generation)?;
        let Some(current) = entry.snapshot.document.as_ref() else {
            return Ok(false);
        };
        let Some(current_observed) = observed.get(current) else {
            return Ok(false);
        };
        let Some(target_observed) = observed.get(&pending.target.locator) else {
            return Ok(false);
        };
        let Some(live_observed) = observed.get(live) else {
            return Ok(false);
        };
        let frozen = &pending.target.resolved;
        Ok(target_observed.same_identity(frozen)
            && current_observed.same_identity(frozen)
            && live_observed.same_identity(frozen))
    }

    pub(crate) fn validate_completion(
        &self,
        session: &WindowSession,
        request_id: Uuid,
        outcome: Completion,
        now: Instant,
    ) -> Result<(), String> {
        let pending = self.current_claim(&session.label, session.generation, request_id, now)?;
        if matches!(
            outcome,
            Completion::Opened | Completion::Positioned | Completion::Unpositioned
        ) && pending.phase != OpenPhase::Applying
        {
            return Err("The editor open request has not started applying".into());
        }
        Ok(())
    }

    pub(crate) fn fail_completion(
        &mut self,
        session: &WindowSession,
        request_id: Uuid,
        message: &str,
    ) {
        if self
            .current_claim(
                &session.label,
                session.generation,
                request_id,
                Instant::now(),
            )
            .is_err()
        {
            return;
        }
        let pending = self
            .entries
            .get_mut(&session.label)
            .expect("current window")
            .pending
            .take()
            .expect("current claim");
        pending.outcome.send_replace(Some(Err(message.into())));
        self.signal();
    }

    pub(crate) fn reserve_initial_document(
        &mut self,
        session: &WindowSession,
        request_id: Uuid,
        document: OpenTarget,
        observed: &ObservedPaths,
        now: Instant,
    ) -> Result<bool, String> {
        let label = &session.label;
        self.require_before_apply(label, session.generation, request_id, now)?;
        let workspace = &self.entries[label]
            .pending
            .as_ref()
            .expect("claimed workspace")
            .target
            .locator;
        if !workspace.directory || document.workspace_distance(&observed[workspace]).is_none() {
            return Ok(false);
        }
        let candidate = Snapshot {
            document: Some(document.locator),
            ..Snapshot::default()
        };
        if self.check_owners(label, &candidate, observed).is_err() {
            return Ok(false);
        }
        self.claimed_request_mut(label).initial_document = candidate.document;
        self.signal();
        Ok(true)
    }

    pub(crate) fn complete(
        &mut self,
        session: &WindowSession,
        request_id: Uuid,
        outcome: Completion,
        mut snapshot: Snapshot,
        observed: &ObservedPaths,
        now: Instant,
    ) -> Result<(), String> {
        let label = &session.label;
        self.validate_completion(session, request_id, outcome, now)?;
        let pending = self.entries[label]
            .pending
            .as_ref()
            .expect("current request");
        let target = &pending.target.locator;
        if pending.target.kind == OpenKind::Document || outcome != Completion::Opened {
            self.keep_uncontested_workspace(label, &mut snapshot, observed);
        }
        let settled = (|| {
            let current = &self.entries[label].snapshot;
            if snapshot.revision <= current.revision && &snapshot != current {
                return Err("The editor snapshot revision is stale".into());
            }
            if matches!(outcome, Completion::Opened | Completion::Positioned) {
                let matches = snapshot
                    .locator(pending.target.kind)
                    .and_then(|actual| observed.get(actual).zip(observed.get(target)))
                    .is_some_and(|(actual, target)| {
                        if pending.navigation_only {
                            actual.same_identity(target)
                                && target.same_identity(&pending.target.resolved)
                        } else {
                            actual.same_entry(target)
                        }
                    });
                if !matches {
                    return Err("The editor completed a different target".into());
                }
            }
            self.check_owners(label, &snapshot, observed)
        })();
        let entry = self.entries.get_mut(label).expect("current window");
        let pending = entry.pending.take().expect("current request");
        let result = match &settled {
            Err(error) => Err(error.clone()),
            Ok(()) => {
                entry.snapshot = snapshot;
                match outcome {
                    Completion::Opened => Ok(RouteResponse {
                        label: label.clone(),
                        outcome: RouteOutcome::Opened,
                    }),
                    Completion::Positioned => Ok(RouteResponse {
                        label: label.clone(),
                        outcome: RouteOutcome::Positioned,
                    }),
                    Completion::Unpositioned => Ok(RouteResponse {
                        label: label.clone(),
                        outcome: RouteOutcome::Unpositioned,
                    }),
                    Completion::Cancelled => Ok(RouteResponse {
                        label: label.clone(),
                        outcome: RouteOutcome::Cancelled,
                    }),
                    Completion::Failed => {
                        Err("The target editor failed to open the requested path".into())
                    }
                }
            }
        };
        pending.outcome.send_replace(Some(result));
        self.signal();
        settled
    }

    fn check_owners(
        &self,
        label: &str,
        snapshot: &Snapshot,
        observed: &ObservedPaths,
    ) -> Result<(), String> {
        for (other_label, other) in &self.entries {
            if other_label == label {
                continue;
            }
            for kind in [OpenKind::Document, OpenKind::Workspace] {
                let Some(path) = snapshot.locator(kind).map(|locator| &observed[locator]) else {
                    continue;
                };
                if entry_owns(other, kind, path, observed) {
                    return Err(format!(
                        "The path is already owned or reserved by {other_label}"
                    ));
                }
            }
        }
        Ok(())
    }

    fn keep_uncontested_workspace(
        &self,
        label: &str,
        snapshot: &mut Snapshot,
        observed: &ObservedPaths,
    ) {
        if snapshot.workspace.as_ref().is_some_and(|locator| {
            self.entries.iter().any(|(other_label, entry)| {
                other_label != label
                    && entry_owns(entry, OpenKind::Workspace, &observed[locator], observed)
            })
        }) {
            // A save in a separate editor may populate its sidebar from an
            // already-open directory. Register the saved document while leaving
            // folder open requests with the workspace's original owner.
            snapshot.workspace = None;
        }
    }

    fn innermost_workspace(&self, target: &OpenTarget, observed: &ObservedPaths) -> Option<String> {
        self.entries
            .iter()
            .filter_map(|(label, entry)| {
                let workspace = entry.snapshot.workspace.iter().chain(
                    entry
                        .pending
                        .iter()
                        .filter(|pending| pending.target.kind == OpenKind::Workspace)
                        .map(|pending| &pending.target.locator),
                );
                let distance = workspace
                    .filter_map(|root| target.workspace_distance(&observed[root]))
                    .min()?;
                Some((label, (Reverse(distance), entry.last_active)))
            })
            .max_by_key(|(_, rank)| *rank)
            .map(|(label, _)| label.clone())
    }

    fn current_entry(&self, label: &str, generation: u64) -> Result<&Entry, String> {
        if self.generation(label)? != generation {
            return Err("The editor window generation is stale".into());
        }
        Ok(&self.entries[label])
    }

    fn claimed_request_mut(&mut self, label: &str) -> &mut Pending {
        self.entries
            .get_mut(label)
            .and_then(|entry| entry.pending.as_mut())
            .expect("current claim")
    }

    fn next_generation(&mut self) -> u64 {
        self.generation += 1;
        assert!(self.generation <= MAX_SAFE_INTEGER);
        self.generation
    }

    fn signal(&self) {
        self.changes.send_modify(|revision| *revision += 1);
    }
}

fn entry_owns(
    entry: &Entry,
    kind: OpenKind,
    path: &ResolvedPath,
    observed: &ObservedPaths,
) -> bool {
    let same = |locator: &Locator| path.same_entry(&observed[locator]);
    entry.snapshot.locator(kind).is_some_and(same)
        || entry
            .pending
            .as_ref()
            .is_some_and(|pending| pending.target.kind == kind && same(&pending.target.locator))
        || (kind == OpenKind::Document
            && entry
                .pending
                .as_ref()
                .and_then(|pending| pending.initial_document.as_ref())
                .is_some_and(same))
}
