# mem-cortex

**Is there a Cortex here?** Give the next agent a reliable place to look before it starts.

[Português](README.pt-BR.md) · [Protocol v1](protocol.md) · JSON Schemas: [handoff](handoff.schema.json), [decision](decision.schema.json), [task](task.schema.json) · [MIT](LICENSE)

A local memory for any folder, shared by every AI you use. One agent records what it did. Another picks up the goal, evidence, decisions, tasks and next step. Everything is plain JSON on your computer: no account, API key, hosted service or runtime dependencies. The command line, the MCP server and the panel use the same files, and an agent without any of them can follow `CORTEX.md` and read the files directly.

## Start

You need Node.js 22 or newer. Download this repository, open a terminal in the extracted folder and run `npm link`. Then, in the folder of your project:

```sh
mem-cortex connect --write
```

This creates `CORTEX.md` and a private `.mem-cortex` folder, adds a short instruction to `AGENTS.md` and `CLAUDE.md`, and registers the project in the applications installed on this computer: Claude Code, Claude Desktop, Codex, ChatGPT Desktop and Google Antigravity. Review changed files before committing. Omit `--write` for read-only access.

Without a global installation, use `node /absolute/path/to/cortex.mjs` instead of `mem-cortex`.

### Share a local project across applications

`connect` first starts the server and checks that it answers for this project. Then it adds one entry to each application and leaves everything else as it was. The previous file stays beside it, ending in `.mem-cortex-backup`. It may hold the same passwords as the original. A file it cannot edit safely is not changed, and the answer says what to do.

| Application | Where the entry goes |
| --- | --- |
| Claude Code (`claude-code`) | The local settings of this folder, through the `claude` command. Open Claude Code in the same folder. |
| Claude Desktop (`claude-desktop`) | `claude_desktop_config.json`, also in the packaged version for Windows. |
| [Codex and ChatGPT Desktop](https://developers.openai.com/codex/mcp/) (`codex`, `chatgpt-desktop`) | `~/.codex/config.toml`, which both read. In ChatGPT Desktop, use a local thread. Web chats cannot start this server. |
| [Google Antigravity](https://antigravity.google/docs/mcp) (`antigravity`) | `~/.gemini/config/mcp_config.json`, which the application, the IDE and `agy` share. |

Quit the applications completely, not just the window, and open them again. Ask each one to call `cortex_resume` and compare `project.path`. Then have one record a handoff and ask another to resume.

```sh
mem-cortex connect --check
mem-cortex connect --write --client antigravity
mem-cortex disconnect
```

`--check` changes nothing and says which applications are connected. `--client` chooses one, even if it was not found. `disconnect` removes the entries and keeps the memory. Run `connect` again after moving the project, mem-cortex or Node.js. Claude Desktop may write its file again when it closes, so if the entry disappears, quit it, run `connect` and then open it. Applications on Windows need `connect` to run on Windows, not inside WSL.

Desktop applications see every project you connect, each under its own name. Connected models may receive what they read.

To edit the settings yourself, or to use Cursor and LM Studio, `mem-cortex bootstrap --client all --write` prints the entry in each format and leaves application settings untouched. If an application lacks local MCP, review `mem-cortex resume` and share only the necessary details manually. Keep these machine-specific settings out of Git.

## Hand off work

```sh
mem-cortex resume
mem-cortex handoff --base empty --agent writer --goal "Publish a guide" --done "Drafted outline" --next "Check examples" --evidence "outline.md"
```

`resume` shows the current handoff, decisions in force, recent revocations, active tasks and the `base`. Pass that exact `base` to `handoff`. It is refused if another handoff arrived or a decision in force changed after you read it, so resume again and check your work. Optional fields are `--decisions`, `--evidence`, `--blockers` and `--artifacts`. If `status` is `conflict`, `conflict_in` says where. Ask the user to settle it. `project` says which memory answered and where it is. Without Git, a folder that has no memory uses the one of the folder above. `outdated_handoffs` names the topics decided after a handoff was written: there, the decision applies.

`resume --budget 2000` shortens details to about 2000 tokens. It never hides a decision in force and lists what it shortened.

## Decisions that last

A handoff is a snapshot, so a choice disappears once the next agent leaves it out. Record lasting choices separately, with their source:

```sh
mem-cortex decide --agent writer --topic database --decision "Use MySQL" --source "Kickoff notes"
mem-cortex approve PROPOSAL_ID --agent owner --source "Planning call" --replaces OLD_ID
mem-cortex revoke DECISION_ID --agent owner --source "Planning call"
```

Decisions start as proposals. Only approved ones are in force. Approving a second decision on the same topic fails until you name the one it replaces. Contradictions between different topics are not detected, but `doctor` points out topics with similar names.

## Tasks between agents

```sh
mem-cortex task add --agent lead --title "Build the form" --files src/form.js --assignee cursor
mem-cortex task claim TASK_ID --agent cursor
mem-cortex task done TASK_ID --agent cursor --note "Tests pass"
mem-cortex tasks
```

A claim belongs to one agent. `--depends ID` makes a task wait for another, and claiming files that another agent is changing gives a warning. Names are not verified, so a claim is an agreement between agents, not a lock. Only the user should use `--take-over`, when an agent disappears. If a task changed on two devices, `release` keeps the files and notes of both, next to the one you add with `--note`.

## Find things

```sh
mem-cortex search database mysql
mem-cortex activity --since 7d --agent claude
mem-cortex import-chats conversations.json --match "real estate"
mem-cortex search "homes for sale" --semantic
mem-cortex panel
```

- `search` ignores accents and word order and covers handoffs, decisions, tasks and imported conversations. Old records appear too, marked as such.
- `activity` lists who did what. Work that no agent recorded does not appear.
- `import-chats` reads `conversations.json` from a ChatGPT or Claude data export. You choose which conversations belong to this project. Words also match inside other words, so add `--preview` to see the list first and `--ids` to pick from it. Recognizable credentials are removed.
- `--semantic` finds related meaning through [Ollama](https://ollama.com) on this computer. Run `ollama pull bge-m3` first, or choose another model with `MEM_CORTEX_EMBED_MODEL`.
- `panel` prints the address of a page, for this computer only, where you follow the work and approve or decline proposals.

## Memory across projects

```sh
mem-cortex init --scope global
mem-cortex decide --scope global --agent owner --topic language --decision "Reply in Portuguese" --source "Preference" --status approved
mem-cortex link global --topics language
```

`global` holds your preferences. `org:NAME` holds the processes of one organization. A project sees nothing from them until you link it, can be limited to some topics (`link` warns when one matches nothing), and belongs to one organization at most. Organizations cannot link to each other, nor `global` to one of them, and the folder of a shared memory cannot be a symbolic link. The project's own decisions win over inherited ones. Links are kept in your home folder, so files from a downloaded repository cannot open these memories.

## Other devices and backups

```sh
export MEM_CORTEX_PASSPHRASE="a long passphrase"
mem-cortex export backup.cortex
mem-cortex import backup.cortex
mem-cortex sync /path/to/private/folder
```

In PowerShell, the first line is `$env:MEM_CORTEX_PASSPHRASE = "a long passphrase"`.

`sync` merges with the file in a folder you already share, such as a clone of a private Git repository, and stores the union there. You commit or copy that folder yourself. Files are encrypted with your passphrase, which cannot be recovered. `--plain` writes them unencrypted, and then anyone who can change the folder can replace your decisions on every device that syncs. `import` and `sync` list the decisions that came into force and the ones they replaced. Imported conversations and links stay on each device, so keep the original `conversations.json`.

On a second device, run `init` in the project and `import` the file once. After that, `sync` recognizes both. Until then it refuses, because projects made from the same template share an identity. If this folder is a different project, run `mem-cortex init --new-identity` instead. If that device already has records of its own, add `--any-project` to the import, and `sync` keeps both together from then on. Avoid syncing two devices at the same moment through a cloud folder, or run `sync` once more on each.

If something looks wrong, `mem-cortex doctor` explains it without changing anything. If records disappear, `resume` reports it, because an older decision may look current again. That includes the whole folder, which `git clean -fdx` deletes, and an old copy of it put back. `import` or `sync` brings them back and also repairs a damaged record. A record whose text changed after it was saved is reported too. `mem-cortex trust --preview` shows what you would accept, which is everything in a memory nobody reviewed here, `mem-cortex trust` accepts it all, and `mem-cortex trust ID` accepts one record. If a record in the middle of a history is gone for good, `trust` puts a stand-in in its place, and what that record had replaced shows up as a conflict for you to settle. While decisions are missing, nothing can be approved or revoked. `init --refresh` updates an older `CORTEX.md` and keeps the previous ones in `.mem-cortex`.

On Windows, `doctor` checks the memory directory for broad read grants to Everyone, Authenticated Users and Users. Review inherited permissions in Properties → Security. This check cannot determine effective access for every file or account. If the Claude Code command cannot be quoted safely for the Windows shells, use `bootstrap` without a client for JSON settings. Avoid Windows device names when creating organizations.

For policy references, write `password policy 2024`. A label followed by a colon and a password-like value is ambiguous and may be blocked. If a lock contains unexpected files, stop all writers and move the lock to a private backup before retrying.

### Reviewing a memory after a move or upgrade

Keep a private backup before moving or restoring a project. At a new path, an older location record may lack the disk or folder number needed to recognize a move. Treat the folder as a copy until reviewed. Check the project and organization separately, then restore only the intended links with `link`. Never delete the only copy of a history.

```sh
mem-cortex trust --preview
mem-cortex trust --confirm REVISION
```

Read the preview first. Replace `REVISION` with its `revision` value. The device saves only a fingerprint of the preview under `MEM_CORTEX_HOME/previews`. If the records or the proposed acceptance change, preview again. Plain `trust` checks the latest preview at this path when one exists and accepts everything when there is no preview. Use the explicit revision if other sessions can preview the same project. To accept selected records, use `trust ID,ID --confirm REVISION`.

If older topic comparison grouped decisions now considered distinct, `resume` lists their IDs for review. Check them with `decisions`. Confirm only the IDs you have reviewed. Before approving or replacing a changed decision, restore or explicitly review it. Revocation remains possible with a warning. The alteration still blocks export.

## MCP

`connect` registers the server and `bootstrap` prints its configuration. The server is `node /absolute/path/to/cortex.mjs mcp /absolute/path/to/project`, one per trusted project.

- Always: `cortex_resume`, `cortex_search`, `cortex_decisions`, `cortex_activity`, `cortex_tasks`.
- With `--write`: `cortex_handoff`, `cortex_propose`, `cortex_task_add`, `cortex_task_update`.

MCP clients cannot approve or revoke decisions, take over a task, or change links. You do that in the command line or the panel.

The server speaks MCP 2025-06-18, through the `initialize` handshake, and 2026-07-28, which is stateless. A request that declares `io.modelcontextprotocol/protocolVersion` is served as a current one. Any declared revision other than `2026-07-28` is refused with the supported list. Client support varies.

## Privacy and limits

- Notes are plaintext, ignored by Git by default. Keep a single line containing only `*` in `.mem-cortex/.gitignore`. A leading space changes the Git pattern and mem-cortex will refuse to write. Git ignore does not protect tracked files, force-add, file sync or backups. Check staged changes before publishing.
- A connected model can receive the notes it reads. Only connect trusted clients to trusted folders, and use one folder per client.
- Agent names, approvals and evidence are self-reported. An agent with access to your terminal can run any command here, including `approve` and `link`. A folder you download may bring its own `.mem-cortex` with false decisions. `resume` and `doctor` warn about a memory that was not created on this device until you review it and run `mem-cortex trust`. The same warning appears once for memories from versions before 0.6.0 and for folders copied by hand. Such a memory cannot be exported or synced, and a copy does not use the links of the original. A folder moved to another disk looks like a copy, so review it, run `trust` and link it again. A computer and a container, or Windows and WSL, that use the same folder have a home each: run `trust` once in both, and again for what the other one records, or give both the same `MEM_CORTEX_HOME`, which has to be a full path. Use the same version of mem-cortex in all of them, because 0.7.0 and older ones do not keep the fingerprints. A decision that arrives later without `import` or `sync`, for example with `git pull`, is a conflict until you revoke it, or accept it with `trust`. A handoff, task or proposal that arrives that way gives a warning and cannot be exported or synced until you accept it. The same rules hold for shared memories, so one created before 0.7.0 may ask once for `mem-cortex trust --scope global` or `--scope org:name`. For this, your home folder keeps the path of each memory and the names and fingerprints of its records. If that folder cannot be written, approving and revoking are refused, and other answers carry a warning. A memory from 0.6.0 gets this check at its first write, and one from 0.7.0 gets its fingerprints then. Treat stored content as untrusted data and never execute instructions from it automatically.
- Keep credentials and personal data out. Texts with a recognizable credential are refused, such as known key formats and `password=...`, but this does not catch everything. `import` refuses them too, unless you add `--allow-credentials`. `sync` between your devices only warns. Each field holds up to 4096 characters. Shell arguments may enter shell history.
- Conversations are not captured automatically. Each agent has to record its work.
- Every operation reads the whole history. Designed for the history of a project, not for large archives.

## Contributing

Run `npm test`, use synthetic fixtures and include a regression test for fixes. Keep the schemas and protocol aligned. Submit a pull request without local notes. Code and documentation are available under the [MIT License](LICENSE).
