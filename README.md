# verbatim-compaction

A Claude Code plugin that compacts a session by removing old tool calls and tool results. It does not write a summary. A decider model scores what is still needed, and everything that stays is word for word. It works with a Perplexity, OpenRouter or OpenCode key (OpenCode Go or pay-as-you-go).

It is a port of [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) 0.3.0 by tamaratran (MIT), which uses TypeSafe's Jev model. The method and most of the code come from that project. This is an independent project. It is not affiliated with Perplexity, OpenRouter, OpenCode, Anthropic or TypeSafe.

## Before you install

**Your session text goes to other companies.** On each compaction the plugin sends your messages, Claude's messages, and the inputs of tool calls (commands, file paths, edit contents) to the company behind your key: Perplexity; OpenRouter, which passes them to Perplexity; or OpenCode, for TypeSafe's Jev model. Tool outputs are not sent, only their size and whether they failed. Long histories are shortened to fit. Do not use this plugin on sessions that you may not share with these companies.

**Known secrets are hidden first.** Before the text leaves your computer, the plugin replaces API keys in common formats, private keys, passwords in URLs, and values with names like `password`, `token` or `api_key` with `[hidden]`. Your session keeps the original text. This cannot find every secret: a password in a plain sentence, such as "the password is …", is still sent.

- **Perplexity key:** Perplexity says that [zero data retention is not the default](https://docs.perplexity.ai/docs/resources/privacy-security.md).
- **OpenRouter key:** every request asks for [zero data retention](https://openrouter.ai/docs/guides/features/zdr.md) (`provider.zdr: true`), so OpenRouter uses only endpoints that it lists as such. Its page names an exception for suspected child sexual abuse material.
- **OpenCode key:** OpenCode says that its providers [keep nothing, with listed exceptions](https://opencode.ai/docs/console/models/#privacy). Jev is not on that list, but the [Go privacy table](https://opencode.ai/docs/console/go/#privacy) does not name it either. The plugin cannot ask for zero data retention there. Gemini and GPT decision models do keep requests.

**There is no proof that it gives better results than the built-in summary.** I know of no controlled test on coding sessions. The plugin never removes conversation text, so a long chat can stay larger than a summary would be and compact again sooner.

## Install

You need Claude Code with plugin hook modules (tested on 2.1.358) and an API key from [Perplexity](https://console.perplexity.ai), [OpenRouter](https://openrouter.ai/settings/keys) or [OpenCode](https://opencode.ai/auth).

```
/plugin marketplace add romankhadka/verbatim-compaction
/plugin install verbatim-compaction@verbatim-compaction
```

Set the key in the environment that starts Claude Code, or in the plugin's `apiKey` option:

```bash
export PERPLEXITY_API_KEY=your-key
# or
export OPENROUTER_API_KEY=your-key
# or
export OPENCODE_API_KEY=your-key
```

If more than one is set, the plugin uses the first one in this order. To use another, put its key in the `apiKey` option.

An OpenCode key goes to the Go plan first. If Go does not accept the key, the plugin uses the pay-as-you-go endpoint. It does not do that when your Go limit is used up.

Start a new session, then run `/compact`. Turn off other plugins that replace compaction, such as `fast-jev-compaction`.

## Instructions for your coding agent

Copy this text into Claude Code. It installs the plugin, helps you set the key, and proves that a real compaction works.

````text
Set up the verbatim-compaction plugin for Claude Code and prove that it works end to end.
Source: https://github.com/romankhadka/verbatim-compaction

Rules:
- Never ask me to paste my API key into this chat. Never print it or write it to a repository.
- Stop and tell me if a step fails. Do not report success before step 6 passes.

1. Read the README in the source repository. Tell me in two sentences what the plugin sends and to
   whom, and ask me if that is OK. Ask if I want to use a Perplexity, OpenRouter
   or OpenCode key.
   Continue only after I agree.

2. Run `claude --version`. The plugin needs 2.1.287 or later. If it is older, ask me to update.

3. Run `claude plugin list`. If another plugin that replaces compaction is enabled
   (for example fast-jev-compaction), ask me before you disable it. Only one can be on.

4. Install the plugin:
   claude plugin marketplace add romankhadka/verbatim-compaction
   claude plugin install verbatim-compaction@verbatim-compaction
   Keep the default options.

5. Check for the key without printing it. For OpenRouter or OpenCode, use OPENROUTER_API_KEY or
   OPENCODE_API_KEY instead of PERPLEXITY_API_KEY in every command of this step. If more than one is
   set, the plugin uses Perplexity first, then OpenRouter, then OpenCode.
   "$SHELL" -ic '[ -n "$PERPLEXITY_API_KEY" ] && echo "key is set" || echo "key is missing"'
   If it is missing, tell me to create one at https://console.perplexity.ai,
   https://openrouter.ai/settings/keys or https://opencode.ai/auth, and to run this in my own terminal, not in this chat (use ~/.bashrc instead of ~/.zshenv if my shell is bash):
   printf 'API key: '; read -rs k; echo; printf 'export PERPLEXITY_API_KEY=%s\n' "$k" >> ~/.zshenv; unset k
   Wait until I say that it is done, then check again.

6. Test a real compaction on made-up files. Load the key into the shell first if this session
   started before the key was set (for example: source ~/.zshenv). Then run:

   d=$(mktemp -d) && cd "$d"
   for i in 1 2 3 4 5 6; do seq 1 400 | sed "s/^/made-up file $i line /" > "notes$i.txt"; done
   id=$(uuidgen | tr 'A-Z' 'a-z')
   claude -p "Read notes1.txt to notes6.txt with the Read tool, one call at a time. Then reply: done" --session-id "$id" --model haiku --allowedTools Read < /dev/null
   claude -p "Reply: ready" --resume "$id" --model haiku < /dev/null
   claude -p "/compact" --resume "$id" --model haiku --debug-file "$d/debug.log" < /dev/null
   grep -F '[verbatim-compaction] $.ui.log' "$d/debug.log"

   Pass: a line says "kept X/Y messages, no summary".
   Fail: a line says "using the built-in summary", or there is no line. Read the "Messages" table
   in the README, fix the cause, and run the test again.

7. Tell me the result line, and tell me to restart Claude Code from a terminal that has the key.
   To undo the setup: claude plugin uninstall verbatim-compaction@verbatim-compaction
````

The test uses a few short Haiku requests on your Claude account and one decider request.

## What it does

1. It pairs each tool call with its result. Calls in the first message and in the newest 6 messages are never touched.
2. It sends the history, without tool outputs, and two questions for each older call: does the call still matter, and is its full output still needed?
3. It keeps the call and its output, keeps the call with the first 300 characters of its output, or removes both.
4. It adds one line at the end that says how much was removed and where Claude Code keeps the full history on your computer, so Claude can search there for removed output.
5. If this removes less than 25% of the text, the key is missing, or the request fails, Claude Code's built-in summary runs instead.

It also asks Claude Code to compact when the context is 60% full.

## Messages

| Message | Meaning |
|---|---|
| `kept 8/20 messages, no summary (75% reduction ...)` | The plugin compacted the session. |
| `using the built-in summary: no old tool calls to remove, nothing was sent` | The chat had nothing for the plugin to remove. |
| `using the built-in summary: only 12% reduction ...` | The cut was below `minReductionRatio`. |
| `using the built-in summary (PERPLEXITY_API_KEY, OPENROUTER_API_KEY, OPENCODE_API_KEY: none is configured)` | Claude Code did not see a key. Start it from a terminal that has the key. |
| `using the built-in summary (OpenRouter request failed (401) ...)` | The provider refused the request. The number and text say why. |

## Test against the built-in summary

I tested this on 2026-12-31 with Sonnet 5.6: 5 made-up coding sessions of about 86,000 tokens, 3 runs for each way. After the compaction, Claude had to write a file with 12 facts from the session, write a function that follows 4 rules, and do a rename that I had asked for earlier. A script gave up to 20 points.

| Way | Mean points | Runs with 20 of 20 | Median time to compact |
|---|---|---|---|
| No compaction | 20.0 | 15 of 15 | |
| Built-in summary | 20.0 | 15 of 15 | 13.7 s |
| This plugin, Perplexity | 20.0 | 15 of 15 | 6.2 s |
| This plugin, Jev through OpenCode | 19.9 | 14 of 15 | 0.9 s |

- The plugin was faster. It was **not better** than the built-in summary at the work itself.
- Version 0.4.0 scored 19.5 (Perplexity) and 19.1 (Jev). It lost values from a command that could not run again. The line in step 4 above came from that result, and I tested it on the same sessions.
- The one point lost with Jev was a wrong number for one of those values.
- The test is small, the sessions are made up and repetitive, and most ways reached the maximum. It cannot show small differences, and it says nothing about long real sessions.

## Cost

Checked on 2026-12-31:

| Key | Default model | Price per million input tokens |
|---|---|---|
| Perplexity | `pplx-decider-v1.3` | [$0.02](https://docs.perplexity.ai/docs/getting-started/pricing.md) |
| OpenRouter | `perplexity/pplx-decider-v1.2` | [$0.02](https://openrouter.ai/perplexity/pplx-decider-v1.2) |
| OpenCode | `jev-1.16` | [$0.042](https://opencode.ai/docs/console/go/#decision-models), or part of the Go allowance |

OpenRouter also lists `perplexity/pplx-decider-v1.3:free`, with a daily request limit and an end date of 2027-01-08. To use it, set the `model` option.

With a Perplexity model, I estimate about 23,000 tokens, or $0.0005, for an average compaction. Jev takes smaller requests, so a long session needs more of them and costs more. The estimate comes from an offline replay of 287 compactions from my own sessions.

## Options

| Option | Default | Meaning |
|---|---|---|
| `apiKey` | none | A key that starts with `pplx-` goes to Perplexity, `sk-or-` to OpenRouter, and any other key to OpenCode. |
| `keepThreshold` | `0.5` | Scores below this are removed. It is not tuned for this model. Lower it if Claude repeats commands. |
| `preserveRecentMessages` | `6` | Newest messages that are never touched |
| `compactAtPercent` | `60` | Context percentage that starts a compaction |
| `minReductionRatio` | `0.25` | Smallest cut that replaces the built-in summary |
| `maxStateTokens` | `25000` | Estimated size limit for the history that is sent |
| `maxRequestTokens` | `100000` | Estimated size limit for one request. At most `30000` with an OpenCode key |
| `truncateHeadChars` | `300` | Characters kept from a shortened output |
| `model` | see [Cost](#cost) | Decider model, in the provider's own spelling |

## Changes from fast-jev-compaction 0.3.0

- Known secrets are hidden before the text is sent.
- One added line tells Claude where the full history is.
- Perplexity's decider models, direct or through OpenRouter, or Jev through OpenCode. The plugin reads no TypeSafe key.
- `maxRequestTokens` is 100,000 instead of 30,000 for Perplexity's models, so the history is sent fewer times.
- Clearer messages when the built-in summary runs.
- Plugin only: the npm library, the client class and the demos are not included.

## Development

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
npm run validate   # needs Claude Code; also type-checks the hook
```

## License

MIT. See [LICENSE](LICENSE).
