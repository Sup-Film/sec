# sec

sec lets a coding agent use secrets by name without the values reaching the model.

It has two parts:

- A Claude Code mod that swaps secret values for labels before the model reads them.
- A command, `sec`, that the agent runs to store and use values by name.

Your `.env` files stay as they are. Apps that load them keep working.

## What the mod does

| When | What happens |
| --- | --- |
| You paste a key into a prompt | The key becomes a label such as `{{sec:k1abc0}}`. The real value waits in `~/.sec/pending/`. The transcript and prompt history store the label. |
| You paste a value that an env file already holds | The value becomes `[sec:NAME]`. |
| A tool result holds a value from an env file | The value becomes `[sec:NAME]`. This covers Read, `cat .env` and a script that prints the file. It also covers a commented-out line, a quoted value with escapes, and each line of a multi-line key. |
| A tool result holds a key in a known format that no env file holds | The key becomes `[sec:unnamed-FORMAT]`, for example in the output of `cat ~/.npmrc`. |
| A tool result holds a `NAME=value` line with a random-looking value | The value becomes `[sec:NAME]`, for example in the output of `printenv`. A hash or an id under a plain name is left alone. |
| The agent replaces a whole env file that holds secrets | The call is refused, because the agent only knows the labels. This covers the Write tool and a shell command that uses `>`, `tee`, `Set-Content` or `Out-File`. Adding a line with `>>` still works. |
| The agent writes or runs a label as if it were the value | The call is refused. This covers a label that sec showed in this session and the label of a name an env file holds. |
| The mod fails while a key is in your prompt | The prompt is not sent. |
| The mod fails while it checks a tool result | The result is withheld. |

The mod reads env files in the working directory and two levels below it, plus any env file a tool call names. It reads them again after each tool call that can change files.

## Commands

| Command | Use |
| --- | --- |
| `sec show` | List the names in `.env` with secret values hidden. A value under a secret-sounding name is always hidden. |
| `sec set NAME --from LABEL` | Store the value behind a `{{sec:...}}` label. |
| `sec set NAME --clip` | Store the key on the clipboard, then clear the clipboard. |
| `sec set NAME --stdin` | Store what is piped in. |
| `sec set NAME=VALUE` | Store a value that is not secret. |
| `sec unset NAME` | Remove a name. |
| `sec gen NAME` | Create a random secret. Add `--force` to replace an existing one. |
| `sec check NAME` | Print the length, format and fingerprint of a value. |
| `sec copy NAME --to FILE` | Copy a value to another env file. Add `--as OTHER` to rename it. |
| `sec copy NAME --to-clipboard` | Put a value on the clipboard for the user. |
| `sec run 'COMMAND'` | Run a command with `.env` loaded. Secret values in its output become labels. |

Every command takes `--env FILE`. The default is `./.env`. No command prints a secret value.

Quote the command for `sec run` with single quotes, so that `$NAME` expands inside it.

## Install

Requires Node 22.18 or later and Claude Code 2.1.287 or later.

At the prompt of a terminal session:

`/plugin install sec --marketplace Sup-Film/sec`

From a shell:

`claude plugin install sec --marketplace Sup-Film/sec`

In the desktop app, click + next to the prompt box, then Plugins, Add marketplace with `Sup-Film/sec`, then Add plugin.

To try a local copy for one session instead:

```sh
claude --plugin-dir /path/to/sec
```

The mod adds `bin/` to `PATH` when a session starts, so the agent can run `sec`.

## Which values count as secrets

A value in an env file is a secret when one of these holds:

- It has a known key format: an OpenAI, Anthropic, OpenRouter, GitHub, GitLab, AWS, Google, Slack, Stripe, Hugging Face, npm, xAI or Groq key, or a PEM private key.
- Its name has a part such as KEY, SECRET, TOKEN, PASSWORD or PASSPHRASE.
- It is a URL that carries credentials or a long random token.
- It is 24 or more random-looking characters.

A value is left alone when it is shorter than 8 characters, all digits, a file path, or a short lowercase word such as `postgres` or `changeme`. Tool results and `sec run` still show such a value. `sec show` hides it when its name sounds secret.

## Limits

- sec reduces accidents. An agent that sets out to read a secret can still do so, for example with a script that encodes the value.
- A value that is encoded or split before it is printed is not recognized.
- A pasted key is recognized by its format. A key with no known format passes through unless an env file already holds it.
- A secret written in source code or in a config file is hidden only when it has a known key format or an env file holds the same value.
- Other ways to replace an env file, such as `cp`, `mv` or a script, are not checked.
- `sec set NAME --clip` clears the clipboard. It does not clear the Windows clipboard history (Win+V).
- A key inside a slash command line stops the prompt. Send it as a plain message.
- Pending values in `~/.sec/pending/` are plain files. `sec set --from` deletes the one it uses, and any `sec set` deletes those older than one day.
- A secret in an image or on a web page is not covered.
- An env file deeper than two levels is covered only after a tool call names it.

## Tests

| Command | What it checks |
| --- | --- |
| `npm test` | The parser, the masking and every command with `node --test`, then the mod's hooks with `claude plugin test`. All keys are fake. |
| `node test/mutate.mjs` | Breaks the code one way at a time and reports whether the tests notice. |
| `node test/e2e.mjs` | Runs real Claude Code sessions with the mod loaded. Uses model credit. |
| `node test/clipboard-live.mjs` | Drives the real Windows clipboard and puts its text back. |
