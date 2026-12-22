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
- Return all tips sorted lexicographically by ID. The base token is the comma-joined tip IDs, or the literal `empty`. Status is empty, ready (one tip), or conflict (multiple tips).
- Use complete snapshots so a reader can resume from the tips alone. Check remote claims and referenced files independently. Do not fetch or execute a reference automatically.
- A writer must compare the submitted base with the observed base. Reject stale writes. Reconcile multiple tips explicitly before submitting a combined base. Set parents to all observed tips. Generate a fresh ID, validate and write a unique temporary file, then rename in the same directory.
- Writers that overlap after the base check may create siblings. Preserve both and resolve with a subsequent snapshot. There is no global lock or automatic conflict resolution.
- Search across summaries, including old records. A record matches when it contains every whitespace-separated term, ignoring case and diacritics. The CLI returns at most ten matches sorted by timestamp, each labeled current or historical.

## Moving between devices

For a one-off handoff, share only a reviewed summary through an authorized channel. To preserve lineage, run init at the destination, verify it is the same project, and privately copy the reviewed JSON records including all ancestors into its .mem-cortex folder. Never overwrite differing content under the same ID. Resume and inspect any conflicts. No project identity check, transport or automatic sync is built in. Never commit real notes to a public repository.
