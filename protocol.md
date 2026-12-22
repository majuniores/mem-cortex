# mem-cortex handoff protocol v1

Status: experimental. Independent implementations can use ordinary UTF-8 files. No specific LLM, SDK, database or CLI is required.

## Discovery

Start in the authorized working directory. At each level look for a regular file named `CORTEX.md` with the exact first line `<!-- mem-cortex/v1 -->`. Stop at the nearest marker, the first Git root (directory or file named .git), the authorized workspace boundary or the filesystem root. Check the marker before stopping at that level. Reject unrecognized markers. Never initialize implicitly. A second line `<!-- project: UUID -->` identifies the project across devices. It is random and optional. In non-Git workspaces initialize at the intended root first or use MCP with a fixed root. The CLI can walk to filesystem root outside Git.

## Data

A regular directory named `.mem-cortex` holds a local .gitignore containing a single * and one file per snapshot, named ID.json. Never follow links to external records. Read only completed .json files. Ignore files not named after an ID, and a sync tool's copy of a record that is present under its own name. Stop when a record exists only under another name, because it may be the one that replaced a decision. Each file must conform to [the schema](handoff.schema.json), be at most 262144 bytes, use a lowercase UUID v4 matching its filename and a UTC timestamp with milliseconds.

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
- Status is conflict when there are multiple tips or contradictory decisions in force, with the affected areas in conflict_in. Otherwise it is ready when there is a tip, a decision in force or an active task, and empty when there is none. A conflict in decisions alone does not block a snapshot, because refusing it would lose the work. The writer is warned instead.
- A snapshot older than a decision in force or a revocation may still say the opposite. Name those topics, because the decision applies. A snapshot dated in the future came from a wrong clock, so name every topic decided.
- Use complete snapshots so a reader can resume from the tips alone. Check remote claims and referenced files independently. Do not fetch or execute a reference automatically.
- A writer must compare the submitted base with the observed base. Reject stale writes. Reconcile multiple tips explicitly before submitting a combined base. Set parents to all observed tips. Generate a fresh ID, validate and write a unique temporary file, then rename in the same directory.
- Writers on one machine hold `.mem-cortex/.lock` between the base check and the write, created exclusively and removed afterwards. A lock holds a random token, the process number, the computer name and, on Linux, the process namespace, since containers may share the name. One older than 30 seconds may be removed, unless that process still runs or the name or namespace is another one, and then after 10 minutes. The same time applies when the lock cannot be read, and a date in the future never ends the turn of a process that still runs. Whoever removes one first creates `.lock.takeover` exclusively, checks the lock again and then deletes both. Writers on different machines can still create siblings. Preserve both and resolve with a subsequent snapshot. There is no automatic conflict resolution.
- Shared memories have other writers, so compare the decisions in force again after saving. If they changed, tell the writer, and return a base with the digest the writer had read, so that its next handoff needs a new resume.
- `.mem-cortex/.records` lists the path of every record ever seen, one per line. It is optional. When a listed record is missing, something it replaced may look current again: report a conflict in `missing_records` and do not export. A reader may also keep the list outside the folder, to notice that the whole folder was lost or went back to an older copy. Restoring the records, or the user accepting the loss, settles it. Every answer that shows records carries these warnings, and a loss in a linked memory is a conflict in the project.
- Search across summaries, including old records. A record matches when it contains every whitespace-separated term, ignoring case and diacritics. The CLI returns at most ten matches of each kind sorted by timestamp, each labeled current or historical, with a total that counts every kind.

## Versions and extensions

Readers of v1 look only at `.json` files directly inside `.mem-cortex`. Everything added later lives in subfolders, so an older reader still finds the snapshots: `decisions`, `tasks`, `sessions` (imported conversations) and `cache` (rebuildable). An older writer does not know that decisions are part of the base and will not detect a stale decision.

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
- A writer may only supersede records on the same topic that are proposed or in force. A decision in force that retired an approved one about another topic came from elsewhere or from an early version: report it as a conflict until the user revokes it, approves it again or accepts it. Look through every record it descends from, and do the same for a current revocation, since a second record could hide the first. The acceptance is kept on the device, outside the folder. It must refuse to approve a decision while another is in force on the same topic, unless that one is superseded. Refuse approvals and revocations while a decision is missing. When a retired topic holds a credential, the new record carries it redacted, so compare topics after redaction. Compare topics ignoring case, diacritics, repeated spaces, invisible characters, compatibility forms (NFKD), typographic hyphens and quotation marks, and Cyrillic or Greek letters that look Latin inside a word with Latin letters. Marks that make another letter count, such as those of Japanese kana, Hindi or Thai vowels, the breve of Cyrillic й and the diaeresis of ӥ. Inside one memory, also treat as one topic two that look the same although each uses a single alphabet. Between memories, keep both and say so.
- A decision in force that descends from one retired by a current revocation is a conflict: two devices disagreed without knowing it. Settle it by revoking the decision, or by approving a new one that supersedes both it and every revocation involved.
- Copies merged from elsewhere can still leave several approvals on one topic. Report them as conflicts and let the user choose, in every place that shows the decision, including search. A timestamp never resolves a conflict.
- Contradictions across different topics are not detected. The ledger takes precedence over the free-text decisions field of a snapshot.
- Approval is self-reported, like agent names. Mark a decision approved only after the user confirms it. The bundled MCP server can only propose.

## Tasks

`.mem-cortex/tasks` holds one immutable file per change to a task, conforming to [the task schema](task.schema.json). The first record of a task has `task` equal to its own `id` and an empty supersedes. Each later record repeats the full task, keeps `task` and `depends`, and supersedes the previous record.

- The record that none supersedes is the current one. Several current records mean the task changed on two devices: report a conflict, and settle it with an open or cancelled record that supersedes them all and keeps the files and notes of each, also when it brings a note of its own.
- Status is open, claimed, done or cancelled. The agent of a claimed record holds the task. Another agent must not claim, finish, release or cancel it unless the user decides so. Only the holder can finish it. Done and cancelled are final.
- assignee reserves a task for one agent. A task cannot be claimed until every task in depends is done. A cancelled dependency keeps blocking until the user cancels or replaces the waiting task.
- files is a comma-separated list of project paths, a folder covering what is inside it. Warn when a claim overlaps files of a task held by another agent.
- Tasks do not change the base. A conflict in tasks counts for the main status.

## Origin

Approval is only a field in a file, so a downloaded folder may bring false decisions, with or without Git. A memory created on this device keeps a random token in `.mem-cortex/.origin`, and the user's home has a file named after it in `trusted`, with `path`, `project`, the `records` this device wrote or imported, their `digests` and the `accepted` decisions. A file with the same name and the ending `.at` holds the `path`, `project`, `node` (inode) and `disk` (device number) seen last, and any reader may update it. When that pair is missing and there are records, readers warn that the memory came from elsewhere until the user trusts it. Never trust it implicitly, and never reuse the token that was there.

- A folder at another path is the same memory only if its `.mem-cortex` has the same `node` on the same `disk`, because every disk numbers its folders from the start. Otherwise it is a copy, or was moved to another disk: treat it as unknown, and neither use nor change the links of the original. For a different path, require both numbers even if the former path is unavailable. The main entry also stores both numbers so that a lost location cache can be recovered. A legacy link without both numbers must be linked again at a new path.
- A trust preview records a local fingerprint of the project, reviewed records and proposed acceptance. Under the writer lock, verify the requested revision or latest pending preview before changing any record. Note only the reviewed names and digests. A new preview may supersede an old one, so concurrent reviewers should pass their explicit revision.
- The optional home field `legacyTopics` lists decisions from before migration. For older inventories without this field, consider all listed decisions. Warn when decisions formerly grouped under the 0.7.2 rules now have separate topics, when formerly distinct active topics now conflict, or when an earlier replacement now crosses topics. Acknowledging the notice does not resolve a conflict between active decisions. Keep their current meanings and let the user review them by ID.
- Two homes may use one folder, such as those of a computer and a container. When one of them trusts it, the token that was in `.origin` moves to `.mem-cortex/.origins`, so the other home still finds its own. What one records is new to the other.
- A digest is the first 32 hexadecimal digits of the SHA-256 of the record as compact JSON, keys in the order of the file. Report a record that no longer matches as a conflict. An import that brings the noted version restores it. A list started for a folder that vanished keeps the digests of the former one. Version 0.7.0 keeps no digests and drops the ones it finds, so do not use it on the same memory as a later one.
- An entry without a list of `records` is damaged, unless it is empty and has no `.at` file, as version 0.6.0 left it. Report it, and do not start a new list until the user trusts the memory.
- When the token has no entry, or another entry names the same path and project, compare with the records of those entries too. An older copy of the folder, or an interrupted trust, brings back an older token.
- Note an approval or a revocation in the home before writing it, and refuse it if the home cannot be written. Take the note back if the record could not be saved. Do not approve or replace a record that no longer matches its digest until it is restored or reviewed. Revocation may retire it with a warning, preserving the original digest and conflict.
- An approved or revoked decision that is not in `records` did not come through a writer of this device. Report it as a conflict until the user revokes it, or accepts it or the whole memory. Without a list, start one at the next write.
- Warn about a proposal, handoff or task record that is not in `records`.
- Never export or sync an unknown memory, or one with such records. Shared memories follow the same rules.

## Shared memories

A global memory and one per organization use the same marker and folders as a project. The reference implementation keeps them in `~/.cortex/global` and `~/.cortex/orgs/NAME`, or under `MEM_CORTEX_HOME`. Preferences, processes and other lasting facts are recorded there as decisions.

- A project reads a shared memory only after the user links it. Links live outside the project, in `links` under the same home, so files that come with a repository cannot open a private memory. The file is named with a random UUID that the project keeps in `.mem-cortex/.links`, and holds `{"version": 1, "project": "/path", "links": [{"scope": "global", "topics": ["language"]}, {"scope": "org:acme"}]}`. Without topics, every decision in force is visible. Handoffs, tasks, proposals and conversations of a shared memory are never visible.
- At most one organization per project, so that two clients never mix. An organization may link only to global, and global to nothing. Refuse a shared memory whose folder is a symbolic link, since it would pass for a project.
- On the same topic the project wins over the organization, and the organization over global.
- Inherited decisions are part of the base. A linked memory missing on this device is skipped and reported as a conflict, because the rule of another memory may apply in its place. An unreadable one stops the project.

## Moving between devices

A bundle is a JSON file with `format` "mem-cortex-bundle", `version` 1, `project` and `records` (handoffs, decisions, tasks). Encrypted bundles hold salt, iv, tag and data in base64: AES-256-GCM, with a key from scrypt (N 65536, r 8, p 1). Imported conversations and links are not included.

- An identity travels with CORTEX.md, so projects made from one template share it. When a bundle and a memory have no record in common, sync refuses until the user imports it once, and an import into a memory with records needs the user to insist.
- An import may replace a local file that cannot be read with the valid record of the same ID, and keeps every damaged one under a name of its own.
- When a record that others name is lost for good, the user may accept a stand-in with the same ID, `agent` mem-cortex and a text that says so. It supersedes nothing that is known, so the decision it had replaced becomes a conflict. In an import, the real record always replaces it.
- An import that finishes an interrupted one reports the decisions of both parts.
- Refuse a bundle from another project unless the user insists. A project without records, conversations, links or joined identities may adopt the identity of the bundle, and must say so.
- Say which decisions came into force with an import, which ones it replaced, and which records look like they hold a credential. A single import refuses those unless the user insists.
- Accept only a UUID or null as the project. Two projects without an identity are not the same project.
- `also` lists other identities of the same memory, kept in `.mem-cortex/.identities`. Memories started apart keep their own and read each other's files. A synced file must name the identity it is stored under. Believe a new identity it claims only if the file of that identity names a known one, or else one altered line would pull another client's memory in. Store the union under every known identity. `scope` names a shared memory. Never import one into a project, or the reverse.
- When merging with an encrypted copy, refuse an unencrypted one, since anyone could have changed it.
- Create `.mem-cortex/.importing` before noting incoming records in the home or moving damaged files aside, as a JSON list of the files to come, and delete it once all of them exist. A notice that cannot be read does not say what is missing, so only the user may delete it. While it exists, readers stop, because decisions may look current when their replacement has not arrived yet.
- Validate everything before writing, including the final size of each record. Refuse a record that differs from the local one with the same ID. Write linked records before the ones that refer to them.

Without a bundle, the original procedure still works. For a one-off handoff, share only a reviewed summary through an authorized channel. To preserve lineage, run init at the destination, verify it is the same project, and privately copy the reviewed JSON records including all ancestors, and the decisions folder with everything its records supersede, into its .mem-cortex folder. Never overwrite differing content under the same ID. Resume and inspect any conflicts. There is no transport or background sync. Never commit real notes to a public repository.
