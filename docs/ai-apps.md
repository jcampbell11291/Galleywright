# Using Galleywright with other AI apps

Galleywright's book tools are an MCP server, so any AI app that supports
local MCP servers can use them, not just Claude Desktop. The tools are the
same everywhere: read and search the manuscript, add margin comments, edit or
add scenes and chapters, and keep the glossary and case files up to date.
Every scene an assistant changes gets a snapshot of the earlier text first,
and nothing is deleted for good: planning items an assistant removes go to the
book's trash folder, and it can put them back.

The quickest way is in the app: **Book → Connect other AI apps…** (or the
button of the same name in the File panel). Pick your app and Galleywright
shows the exact text for your computer, with a Copy button. For Gemini CLI
and LM Studio it can add itself directly.

## How it starts

The AI app starts the server itself, in the background, whenever it needs it:

```
"C:\Users\<you>\AppData\Local\Programs\Galleywright\Galleywright.exe" --mcp
```

`--mcp` makes Galleywright serve the tools over stdin/stdout and open no
window. It needs nothing else installed, and it works whether or not the
Galleywright window is open. If you use the portable zip, the path is wherever
you unzipped it; if you move Galleywright, set your AI app up again.

Apps that would rather run servers with their own Node.js (18 or later) can
run the plain script that ships beside the app instead:

```
node "C:\Users\<you>\AppData\Local\Programs\Galleywright\resources\galleywright-mcp.mjs"
```

Options, as arguments or environment variables:

| Argument | Environment variable | What it does |
| --- | --- | --- |
| `--book <folder>` | `GALLEY_BOOK` | Use this `.galley` book, or every book in this folder. Without it: the books you opened recently in Galleywright, newest first. |
| `--name <name>` | `GALLEY_AI_NAME` | The name shown on the assistant's comments and snapshots. Without it, Galleywright names the app that connected (Claude, Gemini, LM Studio, Copilot…) or says "AI assistant". |

## Gemini CLI

Run once in PowerShell or Command Prompt:

```
gemini mcp add --scope user galleywright "C:\...\Galleywright.exe" -- --mcp
```

or add this to `%USERPROFILE%\.gemini\settings.json` (the app's *Add to
Gemini CLI* button does this for you, keeping your other settings and a copy
of the old file as `settings.json.before-galleywright`):

```json
{
  "mcpServers": {
    "galleywright": { "command": "C:\\...\\Galleywright.exe", "args": ["--mcp"] }
  }
}
```

Start `gemini` and type `/mcp` to check it is connected. If it shows as
disconnected, start Gemini in a folder you have marked as trusted, since
Gemini only starts local servers in trusted folders. Gemini asks before
each tool call unless you trust the server. What Gemini reads from the book
goes to Google under your Gemini account's terms.

## LM Studio (local models)

LM Studio 0.3.17 or later. *Add to LM Studio* in Galleywright opens LM
Studio's own "add MCP server" prompt. By hand: Program tab (right sidebar) →
Install → Edit mcp.json, and add the same `mcpServers` entry as above.

Use a model trained for tool use (LM Studio shows which ones support it);
small models often call tools badly. With a local model nothing
leaves your computer.

## Other apps

- **Cursor, Windsurf, Jan, AnythingLLM, Msty and most others**: the same
  `mcpServers` JSON as above, in the app's MCP settings.
- **VS Code (Copilot agent mode)**: *MCP: Open User Configuration*, then
  `{"servers": {"galleywright": {"type": "stdio", "command": "…\\Galleywright.exe", "args": ["--mcp"]}}}`.
- **Codex CLI**: in `%USERPROFILE%\.codex\config.toml`:
  ```toml
  [mcp_servers.galleywright]
  command = "C:\\...\\Galleywright.exe"
  args = ["--mcp"]
  ```

## ChatGPT

ChatGPT can't start programs on your computer. It only connects to MCP
servers on the internet, over HTTPS, from OpenAI's side, and custom servers
are added in ChatGPT on the web (developer mode). OpenAI's Secure MCP Tunnel
can reach a server on your own computer, but it needs an OpenAI Platform
organization, a tunnel set up there, an API key for the tunnel client, and
that client kept running; it is aimed at company networks. Galleywright
doesn't offer either yet. If you want ChatGPT, the Codex CLI above uses your
ChatGPT sign-in and works with Galleywright today.
