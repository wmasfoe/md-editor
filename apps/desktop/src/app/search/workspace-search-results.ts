import type {
  WorkspaceSearchGroup,
  WorkspaceSearchIssue,
  WorkspaceSearchIssueReason,
  WorkspaceSearchProgress,
} from "./workspace-search-types";

export const ISSUE_SAMPLE_LIMIT = 100;

export type SearchContribution =
  | { readonly target: string; readonly group: WorkspaceSearchGroup }
  | { readonly target?: string | undefined; readonly issue: WorkspaceSearchIssue };

export function projectSearchResults(
  contributions: Iterable<SearchContribution>,
  previewLimit: number,
  complete: boolean,
) {
  const groups: WorkspaceSearchGroup[] = [];
  const issues: WorkspaceSearchIssue[] = [];
  const targets = new Map<string, WorkspaceSearchIssue | null>();
  const issueCounts: Record<WorkspaceSearchIssueReason, number> = {
    "too-large": 0,
    missing: 0,
    "outside-workspace": 0,
    unsupported: 0,
    changed: 0,
    "invalid-utf8": 0,
    "read-failed": 0,
  };
  let scannedFiles = 0;
  let matchedFiles = 0;
  let totalMatches = 0;
  let returnedMatches = 0;
  let skippedFiles = 0;

  function recordIssue(issue: WorkspaceSearchIssue) {
    skippedFiles++;
    issueCounts[issue.reason]++;
    if (issues.length < ISSUE_SAMPLE_LIMIT) issues.push(issue);
  }

  for (const contribution of contributions) {
    const { target } = contribution;
    if ("issue" in contribution) {
      if (target === undefined) recordIssue(contribution.issue);
      else if (!targets.has(target)) targets.set(target, contribution.issue);
      continue;
    }
    if (targets.get(contribution.target) === null) continue;
    targets.set(contribution.target, null);
    const { group } = contribution;
    scannedFiles++;
    if (!group.totalMatches) continue;
    matchedFiles++;
    totalMatches += group.totalMatches;
    const remaining = previewLimit - returnedMatches;
    if (remaining <= 0 || !group.matches.length) continue;
    const visible =
      group.matches.length <= remaining
        ? group
        : { ...group, matches: group.matches.slice(0, remaining) };
    groups.push(visible);
    returnedMatches += visible.matches.length;
  }
  // A visible alias may still read a canonical target that failed earlier in tree order.
  if (complete) for (const issue of targets.values()) if (issue) recordIssue(issue);
  const progress: WorkspaceSearchProgress = {
    scannedFiles,
    matchedFiles,
    totalMatches,
    returnedMatches,
    truncated: totalMatches > returnedMatches,
    issuesTruncated: skippedFiles > ISSUE_SAMPLE_LIMIT,
    issueCounts,
  };
  return { groups, issues, progress };
}
