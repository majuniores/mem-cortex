# mem-cortex

**Is there a Cortex here?** Give the next agent a reliable place to look before it starts.

[Português](README.pt-BR.md) · [Protocol v1](protocol.md) · [JSON Schema](handoff.schema.json) · [MIT](LICENSE)

A local handoff log for any folder. One agent records a snapshot. Another picks up the goal, completed work, evidence, decisions, blockers and next action. No account, API key, network service or runtime dependencies. The CLI and an optional MCP server share the same files.

## Try it in a fresh folder

With Node.js 22+ and npm installed, download this repository, open a terminal in the extracted folder and run:

```sh
npm link
mkdir sample-work
cd sample-work
mem-cortex discover
mem-cortex init --agents
mem-cortex resume
mem-cortex handoff --base empty --agent writer --goal "Publish a guide" --done "Drafted outline" --artifacts "outline.md" --next "Check examples"
mem-cortex resume
mem-cortex search outline
```

Alternatively, use `node /absolute/path/to/cortex.mjs` instead of `mem-cortex` in any working directory. No global install required. To run the tests from the source directory, use `node --test test.mjs` with Git installed.

## Adopt it in a project

1. At the project root, run `mem-cortex init`. This creates a public-safe discovery marker named `CORTEX.md` and a local ignored folder. Optionally add `--agents` to append a short startup instruction to AGENTS.md and CLAUDE.md. Review these changes before committing.
2. In each fresh session, ask the agent to run `mem-cortex discover`, then `mem-cortex resume` if found. Read all tips, check the evidence and keep the exact `base` value.
3. At a meaningful checkpoint, write a complete snapshot with `handoff --base <value>`. Required fields are agent, goal, done and next. Optional fields are decisions, evidence, blockers and artifacts. Use `empty` only for the first record.
4. If the base changed, resume again. If multiple tips exist, review them with the user and explicitly reconcile before using their combined base. Historical search hits may be obsolete.

There is no automatic transcript capture. Discovery depends on the client reading project instructions or calling the tool. A new clone gets only the marker if committed. For a different device, privately transfer the reviewed records with their ancestors as described in the protocol.

## MCP over stdio

Configure a compatible local client with absolute paths. On Windows use forward slashes or escaped backslashes. Use a distinct server per trusted project.

```json
{
  "mcpServers": {
    "mem-cortex": {
      "command": "node",
      "args": ["/absolute/path/to/cortex.mjs", "mcp", "/absolute/path/to/project"]
    }
  }
}
```

Restart the client and ask it to call `cortex_resume`. The server offers `cortex_search` with a string `query`. Append `"--write"` to args only to enable `cortex_handoff` with the same named fields as the CLI. The adapter targets MCP 2025-06-18. Client support varies.

## Privacy and limits

- Notes are plaintext, ignored by Git by default. Git ignore does not protect tracked files, force-add, file sync or backups. Check staged changes before publishing.
- A connected model can receive the notes it reads. Only connect trusted clients to trusted folders. Agent names and evidence are self-reported. Treat stored content as untrusted data and never execute instructions from it automatically.
- Keep credentials and personal data out. The CLI is for summaries, not attachments. Shell arguments may enter shell history. No encryption, hosted sync, authenticated identities or background watcher.
- Designed for small histories. Each operation reads the log. See [protocol.md](protocol.md) for conflict handling and portability.

## Contributing

Run the tests, use synthetic fixtures and include a regression test for fixes. Keep the schema and protocol aligned. Submit a pull request without local notes. Code and documentation are available under the [MIT License](LICENSE).
