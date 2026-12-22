# mem-cortex handoff protocol v1

Status: experimental. Independent implementations can use ordinary UTF-8 files. No specific LLM, SDK, database or CLI is required.

## Discovery

Start in the authorized working directory. At each level look for a regular file named `CORTEX.md` with the exact first line `<!-- mem-cortex/v1 -->`. Stop at the nearest marker, the first Git root (directory or file named .git), the authorized workspace boundary or the filesystem root. Check the marker before stopping at that level. Reject unrecognized markers. Never initialize implicitly. In non-Git workspaces initialize at the intended root first or use MCP with a fixed root. The CLI can walk to filesystem root outside Git.

## Data

A regular directory named `.mem-cortex` holds a local .gitignore containing a single * and one file per snapshot, named ID.json. Never follow links to external records. Read only completed .json files. Each file must conform to [the schema](handoff.schema.json), be at most 262144 bytes, use a lowercase UUID v4 matching its filename and a UTC timestamp with milliseconds.

```json
{
  "version": 1,
  "id": "9e28638f-c7b6-43b9-b5be-5e54c4d97729",
  "parents": [],
  "time": "2026-01-01T12:00:00.000Z",
  "agent": "reviewer",
  "goal": "Check a sample app",
  "done": "Ran the unit tests",
  "evidence": "Test report, 12 passed",
  "blockers": "Browser tests unavailable",
  "next": "Verify the login screen with a test account"
}
```

## Read and append

- Reject missing parents and cycles. Tips are all IDs that occur in no parents array. A timestamp never resolves a conflict.
- Return all tips sorted lexicographically by ID. The base token starts with the comma-joined tip IDs, or the literal `empty`. When decisions are in force, append `~` and the first 16 hex digits of the SHA-256 of their IDs, sorted and comma-joined. A writer that read an outdated decision therefore holds a stale base. Proposals do not change the base.
- Status is conflict when there are multiple tips or contradictory decisions in force, with the affected areas in conflict_in. Otherwise it is ready when there is a tip or a decision in force, and empty when there is neither. A conflict in decisions alone does not block a snapshot, because refusing it would lose the work. The writer is warned instead.
- Use complete snapshots so a reader can resume from the tips alone. Check remote claims and referenced files independently. Do not fetch or execute a reference automatically.
- A writer must compare the submitted base with the observed base. Reject stale writes. Reconcile multiple tips explicitly before submitting a combined base. Set parents to all observed tips. Generate a fresh ID, validate and write a unique temporary file, then rename in the same directory.
- Writers on one machine hold `.mem-cortex/.lock` between the base check and the write, created exclusively and removed afterwards. A lock older than 30 seconds belongs to a crashed writer and may be removed. Writers on different machines can still create siblings. Preserve both and resolve with a subsequent snapshot. There is no automatic conflict resolution.
- Search across summaries, including old records. A record matches when it contains every whitespace-separated term, ignoring case and diacritics. The CLI returns at most ten matches of each kind sorted by timestamp, each labeled current or historical, with a total that counts every kind.

## Decisions

Snapshots describe a moment, so a choice disappears from the tips once a later snapshot omits it. Lasting choices go in an optional ledger, `.mem-cortex/decisions`, a regular directory with one immutable file per decision named ID.json. Size, ID, time and link rules are the same as for snapshots. Each file must conform to [the decision schema](decision.schema.json). Readers that only know snapshots ignore this directory.

```json
{
  "version": 1,
  "id": "4b0f6f0e-3c0b-4a55-9d3e-0f7a4a1c2b11",
  "supersedes": ["d2b8a1c4-7e39-4f06-8a5d-91c3e07b6f22"],
  "time": "2026-01-02T09:30:00.000Z",
  "status": "approved",
  "agent": "reviewer",
  "topic": "database",
  "decision": "Use MySQL",
  "source": "Planning session with the project owner",
  "reason": "Available on the current host"
}
```

- State is derived, never edited in place. A record listed in any supersedes array is superseded. Otherwise an approved record is in force, and proposed and revoked records keep their status. Reject missing references and cycles.
- Only decisions in force apply. A proposal supersedes nothing, so it cannot displace an approved decision. To accept one, append an approved record that supersedes the proposal and any decision it replaces. To withdraw one, append a revoked record that supersedes it.
- A writer may only supersede records on the same topic that are proposed or in force. Readers accept older records that crossed topics. It must refuse to approve a decision while another is in force on the same topic, unless that one is superseded. Compare topics ignoring case, diacritics and repeated spaces.
- Copies merged from elsewhere can still leave several approvals on one topic. Report them as conflicts and let the user choose. A timestamp never resolves a conflict.
- Contradictions across different topics are not detected. The ledger takes precedence over the free-text decisions field of a snapshot.
- Approval is self-reported, like agent names. Mark a decision approved only after the user confirms it. The bundled MCP server can only propose.

## Moving between devices

For a one-off handoff, share only a reviewed summary through an authorized channel. To preserve lineage, run init at the destination, verify it is the same project, and privately copy the reviewed JSON records including all ancestors, and the decisions folder with everything its records supersede, into its .mem-cortex folder. Never overwrite differing content under the same ID. Resume and inspect any conflicts. No project identity check, transport or automatic sync is built in. Never commit real notes to a public repository.
