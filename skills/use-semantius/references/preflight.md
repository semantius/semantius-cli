# Shared Preflight

Single source of truth for the environment checks a Semantius skill runs before doing work.

## Contents

- [Output discipline](#output-discipline)
- [Question format](#question-format)
- [Check 1: Stay in the repo root](#check-1-stay-in-the-repo-root)
- [Asking before an install](#asking-before-an-install)
- [Check 2: Install the supporting toolchain (Bun, jq)](#check-2-install-the-supporting-toolchain-bun-jq)
- [Check 3: Ensure the `semantius` CLI is installed and authenticated](#check-3-ensure-the-semantius-cli-is-installed-and-authenticated)
- [Outputs](#outputs)

This file is referenced, never copied. Fix a preflight rule here and every skill picks it up.

---

## Output discipline

Keep it quiet. The only user-facing output is a halt message (a required tool could not be installed), the install question ("Asking before an install"), or a setup action the user must see (installing a tool, getting the CLI on PATH, naming the host, or opening the sign-in link). Never mention the checks themselves or the org. On all-pass with everything already installed and authenticated, say nothing.

---

## Question format

This step runs on every invocation, even when a skill uses none of the checks below. It picks one way of asking for the whole invocation, so at most one of the two question-format files is read. Exactly one of these cases applies:

- **With `AskUserQuestion`** (in this session's tool list, or listed as a deferred tool you load first): ask every question with it, except a question a reference file says to ask as plain text, and read neither [`muse-questions.md`](./muse-questions.md) nor [`dot-questions.md`](./dot-questions.md). Their chat formats apply only where the tool is missing.
- **Muse chat without it:** read [`muse-questions.md`](./muse-questions.md) (this folder) now, before any question is asked in this invocation, and re-read it whenever the conversation has been summarized or reset since it was last read.
- **dot, OpenAI's personal assistant, or another similarly limited tool without it:** read [`dot-questions.md`](./dot-questions.md) (this folder) now, before any question is asked in this invocation, and re-read it whenever the conversation has been summarized or reset since it was last read.

Recorded run state, memory notes, and summaries record verdicts and progress only; they never override the question format this step picks.

---

## Check 1: Stay in the repo root

Never `cd`. The `semantius` CLI reads `./.env` from the current working directory (no parent search; only when there is none does it read the `.env` next to the executable), and Bun loads `.env.local` / `.env.<NODE_ENV>` from there too. So changing into a sibling project loads a different `.env` with different credentials pointing at a different instance, and every subsequent call lands on the wrong tenant. Run every `semantius` command from the session's repo root, full stop. If verifying something requires a different directory's config, ask the user to run it and paste the output. The global `.env` (`%APPDATA%\semantius\cli\.env` / `~/.config/semantius/cli/.env`) applies in every directory and fills whatever is still unset, so staying put does not escape it. Full order: use-semantius `references/cli-usage.md` § "Where `.env` files are read from".

This covers scripts as much as bare commands. The Bun helpers skills stage in scratch folders such as `.tmp_import/` spawn `semantius call …` as child processes, and a child inherits the shell's cwd — so a script run from inside its scratch folder never reads the repo's `.env`. Its calls then either fail with an auth error that reads like a CLI bug, or, worse, succeed with whatever the global `.env` or the current host supplies. Run every such script **from the repo root by path** (`bun run .tmp_import/run-<ts>/import.ts …`); the scripts resolve their inputs and outputs relative to their own file, so the working directory never needs to change. When a scratch folder needs a dependency install, use `bun add --cwd <folder> <pkg>` instead of `cd`. Never copy or symlink `.env` into a scratch folder to make a `cd` "work": a scratch folder may be committed or shared, so it must not carry credentials.

---

## Asking before an install

Checks 2 and 3a install a missing tool only when the request asks for it or the user agrees to it. Before any install, find every missing tool: Bun and jq (check 2) and the `semantius` CLI (check 3a), each looked for on PATH and then in its installer's folder, since a tool installed earlier in this session is not on the agent's PATH yet. A tool found in its folder is not missing. When nothing is missing, ask nothing.

**No question when the user explicitly asked for the install in this session:** the user's own words, in any message of this session, ask to install the Semantius CLI or its tools, or the user ran the get-started command (`/semantius:get-started`), whose description says it installs them. A request to install the CLI covers its companion tools. Install what is missing without asking. The get-started command started by the agent itself is no such request, and neither is a request to sign in, to connect to a host, or for work in Semantius ("build me a CRM"). When unsure, ask.

**Otherwise ask once, for every missing tool together**, before any install, in the question format above. Bun and jq are the CLI's companion tools; the question names them only in the description of its first option.

| Missing | Question |
|---|---|
| The CLI | *Semantius needs its command-line tool, which isn't installed here. Install it from https://github.com/semantius/semantius-cli?* |
| The CLI and companion tools | *Semantius needs its command-line tool (https://github.com/semantius/semantius-cli) and its companion tools, which aren't installed here. Install them?* |
| Both companion tools | *Semantius needs some companion tools that aren't installed here. Install them?* |
| One companion tool | *Semantius needs a companion tool that isn't installed here. Install it?* |

The options, in this order:

- **Install**, the recommended option: *"Installs <the missing tools by name, and no other>."* For example, with Bun already there: *"Installs the Semantius CLI and jq."*
- **Don't install**: *"Nothing is installed, and the work stops here."*

On **Install**, run check 2 and check 3a. On **Don't install**, and in a run where nobody can answer (a headless or scheduled run), install nothing and stop with the install command of each missing tool for this shell (check 2's table; for the CLI, use-semantius `references/cli-usage.md` § "Installation", with the guide at **https://www.semantius.com/docs/cli/use-semantius/**) and the line *"Semantius can't continue without these tools. Install them, then ask again."* Run no command that needs a missing tool.

---

## Check 2: Install the supporting toolchain (Bun, jq)

Besides the `semantius` CLI, these skills need two general-purpose tools on PATH:

- **Bun** — the mandated runtime: skills run their scripts with `bun run`. Python is forbidden across these skills (`cli-usage.md` → "Ad-hoc JSON and file work in Bun").
- **jq** — parses `semantius` JSON output, both in this preflight (check 3 reads `org` and `ui_baseurl` with `jq`) and in the skills' bash flows.

Install any that are missing once the request asked for it or the user agreed ("Asking before an install"), one plain line per tool actually installed (e.g. *"Installing jq..."*). **This check runs before check 3**, because the CLI probe there parses JSON with `jq`, so `jq` must already be on PATH. After installing, if the tool is still not found (`command -v <tool>` on POSIX, `Get-Command <tool>` on Windows PowerShell), it is installed but not on the agent's PATH yet: a PATH change reaches only programs started afterward. Do not stop. Look in the folder its installer uses:

| Installer | Folder |
|---|---|
| Bun installer | `~/.bun/bin` (Windows: `%USERPROFILE%\.bun\bin`) |
| winget | `%LOCALAPPDATA%\Microsoft\WinGet\Links` |
| scoop | `%USERPROFILE%\scoop\shims` |
| choco | `%ProgramData%\chocolatey\bin` |
| brew, apt / dnf / apk, snap | `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `/snap/bin` (normally on PATH already) |

If it is there, call it by its full path for the rest of the run, and put that folder on PATH in the same command as any script that calls the tool by name (use-semantius `references/cli-usage.md` § "Installing from an agent" shows the form per shell). Tell the user once, in one line, how to get it on PATH for good: on Windows, restart VS Code or the agent app (a new terminal tab inside it is not enough); on Linux / macOS, open a new shell, or add the line the installer printed to the shell profile.

For each missing tool, prefer the platform's package manager; fall back to the project's static release binary when no package manager is present. Detect the platform and use the matching cell:

| Tool | Windows | macOS | Linux | Static-binary fallback (no package manager) |
|---|---|---|---|---|
| **Bun** | `powershell -c "irm bun.sh/install.ps1 | iex"` | `curl -fsSL https://bun.sh/install | bash` | `curl -fsSL https://bun.sh/install | bash` | installer above is already a direct download — see https://bun.sh/install |
| **jq** | `winget install -e --id jqlang.jq` (or `scoop install jq`, `choco install jq`) | `brew install jq` | `sudo apt-get install -y jq` / `sudo dnf install -y jq` / `sudo apk add jq` | download from https://github.com/jqlang/jq/releases/latest (`jq-windows-amd64.exe`, `jq-macos-arm64`/`-amd64`, `jq-linux-amd64`), `chmod +x`, place on PATH |

Reference flow (per tool: check, then install via the matching cell, then re-check). Use the block for the shell you are running in:

**Linux / macOS (bash/zsh):**
```bash
for tool in bun jq; do
  command -v "$tool" >/dev/null 2>&1 && continue
  # install via the platform cell above (package manager first, static binary fallback),
  # then re-check: command -v "$tool"  (if still missing, look in the installer's folder above and use the full path)
done
```

**Windows (PowerShell):**
```powershell
foreach ($tool in 'bun','jq') {
  if (Get-Command $tool -ErrorAction SilentlyContinue) { continue }
  # install via the Windows cell above (winget/scoop/choco first, static-binary fallback),
  # then re-check: Get-Command $tool  (if still missing, look in the installer's folder above and use the full path)
}
```

If any install fails, surface the verbatim error, the exact host the install tried to reach, and the tool's download page, and stop. An HTTP 403 whose body says `egress denied: host not in whitelist` means the environment blocks that host and the user or their admin must allow it, not that the install is broken; say so. Never work around a blocked host: no mirror, proxy, other source or retry. Do not limp on without a required tool — a missing `jq` silently breaks the org probe in check 3.

---

## Check 3: Ensure the `semantius` CLI is installed and authenticated

This is the front door for every Semantius call, so it installs a missing binary (asking first as "Asking before an install" says) and routes a missing host or credential to the user instead of letting a raw CLI error surface later. One probe (`getCurrentUser`) folds the install check, the auth check, and the org/UI-base read into a single call. Probe once at the top of every invocation.

### 3a. Is the CLI on PATH? Install it if not

The `semantius` CLI ships as a **native installer, NOT an npm package**, so there is no base URL to ask for and no `npx` form. Detect it with `command -v semantius` (bash/zsh, Git Bash) or `Get-Command semantius -ErrorAction SilentlyContinue` (PowerShell). If it is missing from PATH, look in its install locations first, since a binary installed earlier in this session is not on the agent's PATH yet. Only if it is not there either, it is missing: run the installer for this shell once the request asked for it or the user agreed ("Asking before an install"), then look again. Install commands, install locations, and how to call the binary by its full path for the rest of the run (Bun scripts included): use-semantius `references/cli-usage.md` § "Installation" and § "Installing from an agent".

This is one of the places check 3 may speak to the user: the install question, at most one plain line, e.g. *"Installing the Semantius CLI..."*, and, when the binary is installed but not on PATH, one line on how to get it on PATH for good.

**If the install is not possible** — the install command fails, or the client sandbox forbids running it — do NOT limp on. Direct the user to install it themselves and stop until they confirm:

> "The Semantius CLI is required but I couldn't install it automatically. See **https://www.semantius.com/docs/cli/use-semantius/** for what it is and how to install it (Linux/macOS: `curl -fsSL …/install.sh | bash`; Windows PowerShell: `irm …/install.ps1 | iex`), then re-run."

### 3b. Probe once; this folds the auth check and reads org + UI base

One probe, three values (exit status, `semantius_org`, `ui_baseurl`). Read the web UI base from the SAME `getCurrentUser` call so any close-out can build a clickable "Open in Semantius" link; remember it for the rest of the run (as you do the org) and reuse it. Never hardcode the org host: the UI host (e.g. `tests.semantius.app`) differs from the API host (`tests.semantius.ai`), and only `getCurrentUser` knows the right one. Use the block for your shell:

**Linux / macOS (bash, parses with `jq`):**
```bash
me=$(semantius call crud getCurrentUser 2>&1) && rc=0 || rc=$?
org=$(printf '%s' "$me" | jq -r .semantius_org 2>/dev/null)
ui_baseurl=$(printf '%s' "$me" | jq -r .ui_baseurl 2>/dev/null)   # e.g. https://tests.semantius.app
```

**Windows (PowerShell, parses with `ConvertFrom-Json` — no jq needed):**
```powershell
# Pass '{}' explicitly. A bare no-argument `semantius call` reads its payload
# from stdin; in a persistent PowerShell session that stdin pipe never reaches
# EOF, so the call hangs forever with no error and no timeout (not a
# network/auth problem — do not retry, add the explicit '{}' instead).
$me = (semantius call crud getCurrentUser '{}' 2>&1 | Out-String); $rc = $LASTEXITCODE
$obj = try { $me | ConvertFrom-Json } catch { $null }
$org = $obj.semantius_org
$ui_baseurl = $obj.ui_baseurl   # e.g. https://tests.semantius.app
```

**Parse the full `getCurrentUser` response — never pipe it through `head` / `tail` / `cut` before `jq`.** The blocks above capture the whole output into a variable and read `semantius_org` and `ui_baseurl` with independent `jq` / `ConvertFrom-Json` reads; do not truncate the JSON, or you silently drop `ui_baseurl` (a single-line response means even `head -1` is not safe to assume). Keep the capture-then-parse shape.

**A successful probe ends credential handling.** If `getCurrentUser` returns a user object with `semantius_org`, authentication is settled for the entire session, whatever supplied it (a sign-in, an API key, a JWT-preauthenticated environment, credentials injected by the harness). Do not inspect, create, or edit `.env`, and do not revisit credentials later in the run.

If the probe fails (non-zero exit, or no `semantius_org` in the response), follow use-semantius `references/cli-usage.md` § "Checking the connection", re-probe after each fix, and continue only once `getCurrentUser` returns a user object with `semantius_org`. In short:

- **CLI not found** (`command not found` / `not recognized` / ENOENT): back to 3a.
- **Exit `3`:** re-probe once. If it fails again, show the error verbatim and stop: *"The Semantius API isn't reachable right now. Please check connectivity and re-run."* It is not an auth failure; never touch credentials over it.
- **The error says `egress denied`** (the environment's allow list blocks the Semantius host; the CLI reports this 403 as exit `5`): stop and say *"Your environment blocks `<host>`. Ask your admin to allow it, then run this again."* It is not a sign-in problem: never start a sign-in for it, and never retry or try another host.
- **`MISSING_ENV_VAR` or exit `5`:** sign the user in with `semantius use <host>` as cli-usage § "Signing the user in" describes: in the background, relaying the link, with `--login-flow device` when the user is not at this machine's screen. Ask for the host unless `whoami` shows it as `current`: *"Which Semantius host should I connect to? (for example `acme.semantius.app`) No instance yet? Sign up at https://app.semantius.com to get yours and the steps to connect."*. Then: *"Open <url> to sign in"* (device grant: *"Open <url> and enter the code <code>"*). Exception: an error naming `SEMANTIUS_API_KEY` or `SEMANTIUS_JWT` in a deliberate key or token setup (CI, a JWT-preauthenticated agent): show it and stop.
- **Anything else**, including "required audience not found" (a server-side configuration problem): show the error verbatim and stop.

Never run `logout`, never pick a host yourself, never ask for a base URL or an API key, never write a key to a `.env`, never offer to provision anything. A user who wants an API key sets it up themselves (cli-usage § "API keys"). All of this stays out of chat except the install question, the install line, the PATH line, the host question and the sign-in link.

**If the setup uses an API key, never carry it forward inline.** The CLI reads `SEMANTIUS_API_KEY` from the environment or a `.env` on every call, so never hardcode it or re-emit it in an inline `export SEMANTIUS_API_KEY=...` in a later command. A key pasted into chat can carry invisible corruption — most commonly a literal `…` (U+2026 horizontal ellipsis) or `...` where a console truncated a long token for display, plus stray whitespace or smart quotes — and an inline copy bypasses the value the probe validated. If a probe ever fails with an auth error *after* a successful one, suspect a stale inline copy first.

---

## Outputs

After a successful preflight these values are resolved and reused for the rest of the run:

- `org` — the active Semantius org.
- `ui_baseurl` — the web UI base for building deep-links.
