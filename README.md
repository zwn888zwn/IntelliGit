# IntelliGit - Jetbrains Git for VS Code

IntelliGit brings a JetBrains-style Git workflow into VS Code, so you can commit selected files, inspect history, and manage branches without bouncing between multiple tools.

![alt text](image.png)

## How Users Benefit 

- Move faster on daily Git work with one focused UI for commit, history, and branch actions.
- Reduce context switching by keeping file selection, diffs, commit graph, and commit details in IntelliGit panels.
- Handle risky Git operations with guardrails (confirmations and action availability rules for pushed/merge commits).
- Get familiar behavior if you are coming from IntelliJ/PyCharm Git tooling.

## Core Workflows

### SSH hosts and remote files

Open **IntelliGit SSH** in the Activity Bar. Click **+**, paste `ssh user@host` (or `user@host:port`), then enter a host alias and optional group. Selecting a host opens its native VS Code terminal in the bottom panel. Selecting it again focuses the existing session. Use the pencil on a host to edit its connection. Right-click to split the terminal. The disconnect action closes every IntelliGit terminal for that host. Closing its last terminal also ends its file session and cancels transfers.

The lower sidebar follows the active SSH terminal. Expand folders, use the upload button or drop local files onto a directory, and use the download action on a remote file. Select files with Shift or Cmd/Ctrl and right-click **删除文件…** to review the host and paths before deleting them. This version uses desktop OpenSSH on macOS and Windows (Windows OpenSSH Client), a POSIX shell for directory listings, and OpenSSH SFTP for transfers. Complete first-host verification in the terminal and refresh the file tree. For a password-only server select **登录密码** in the host editor. This mode connects directly to the address in the form, verifies the server fingerprint, and shares one authenticated SSH connection between the native terminal panes and SFTP. Use system OpenSSH for local SSH config aliases or jump hosts.

Enable VS Code Settings Sync on both machines to share the `intelligit.ssh.hosts` user setting (alias, address, user, port and group). IntelliGit writes a marked section of ordinary `Host` entries into the user-level `remote.SSH.configFile` or the default `~/.ssh/config`, so Remote - SSH can select the same aliases. A case-insensitive name collision with another saved host or a literal Host in that file adds a short suffix to the new alias, which is saved with the host. Keep machine-specific key paths in your local OpenSSH configuration. Password hosts can prompt at login, use the local VS Code credential store, or opt in to encrypted password sync. For encrypted sync, choose a separate passphrase (at least 12 characters). A new machine needs that passphrase once. Settings contain salted scrypt / AES-256-GCM ciphertext. The unlock passphrase stays in the local credential store. Remote - SSH reads the aliases and handles its own authentication.

In Copilot Chat Agent mode you can ask **“连 Test_Peter 查 /var/log/nginx/error.log 最近的超时，查完断开”**. `#sshHosts` lists saved aliases. For system OpenSSH, `#sshConnect` supplies the arguments for Copilot’s own terminal, including a custom SSH config path. Copilot starts SSH, sends commands in that terminal and exits it. For password hosts the same tool opens a separate authenticated connection using IntelliGit credentials (including encrypted sync). `#sshRun` takes normal read-only diagnostic commands and pipes such as `tail -n 200 service.log | grep -i timeout`, or `journalctl -u nginx -n 100`. Each invocation can specify an absolute working directory and returns up to 32 KiB with a 30-second timeout. `#sshDisconnect` closes that connection. Idle password sessions expire after 10 minutes. Tools run in trusted local VS Code windows; credential and host-fingerprint prompts use the usual IntelliGit UI.

### Create worktrees across repositories

In a multi-repository window, open **Worktrees → All → New Worktree…**. Enter the shared new branch name, check the repositories you need, and choose the base branch on each row. IntelliGit checks all selected targets before creating any worktree, then opens the new checkouts together in one VS Code workspace. If a repository fails during creation, its row shows the Git error. Retry the remaining rows or open the successful checkouts with **Open created workspace**. Filtering to one repository opens its usual single-worktree form.

Right-click a batch member in **Worktrees**. **Open this Worktree in Codex** starts a chat in just that checkout. **Open group in Codex (N)** lists the repository names and starts one new chat with those worktrees as its runtime workspace roots. Codex uses the first member as the working directory and the active permission profile for file access. If the repositories do not identify one common Codex project, choose an existing project. An ordinary checkout keeps its **Open in Codex** menu item. You can find a group chat again with **Resume Codex** on its primary worktree.

### Codex desktop chats

In the bottom IntelliGit panel, right-click a project in **Projects**. For a single repository, click **…** beside **Branches**. The same actions are available on individual **Worktrees** rows and in the Source Control repository menu. **Open in Codex** starts a fresh chat in that checkout. The Worktrees list loads chat counts and the latest title in the background. Click the count to choose a chat or the title to resume that specific chat. **Resume Codex** opens its only chat or lets you choose one, newest first. Add the main repository to Codex Projects once. IntelliGit uses Git's worktree records to select the existing Codex project. The desktop sidebar can still place a linked worktree's chat under **Recent**. If you want to keep working in the linked worktree, leave the chat in **Recent** and use **Resume Codex** from that worktree. The desktop’s **Move to project** action can change the chat’s working directory to the project’s main folder on the next turn.

Select code in the editor or either side of an IntelliGit text diff, then right-click **Send to Codex**. Choose a chat in that worktree or **新建 Codex 会话**. On macOS, click the chat row or press Enter to fill its draft with the file, line range, revision (for diffs), and selected text. This replaces any unsent draft. To keep the draft, use the copy icon on the row and paste the selection where you want it. For long selections and on Windows, choosing a chat copies the context for pasting. Add your request and press Send in Codex when ready.

Use a trusted local VS Code window and a Codex desktop installation with a project-aware CLI. IntelliGit checks the installed protocol before opening a chat. If discovery fails, set `intelligit.codex.executablePath` in User Settings to the CLI binary (`codex.exe` on Windows).

### Declaration Insights and TODO

- Function, method, type, constant and package-variable declarations show reference counts and Git authors above the declaration, using native CodeLens. Go follows GoLand's package-level scope: fields and local variables are excluded; `main`, `init` and test entry points omit usage counts. Zero usage counts are hidden. Click a count to peek references, or an author to toggle the file's Git blame annotations. The first author owns the most currently attributed lines; `+N` counts other authors. Unsaved text is used without saving or staging it. This requires a language extension that provides document symbols and references, such as Go/gopls. Disable with `intelligit.symbolInsights.enabled`. VS Code’s `editor.codeLens` must be enabled.
- Go declarations also show compact, clickable JetBrains-style CodeLens icons for interface implementation, embedded-method shadowing (both directions), and direct recursive calls. The row above a declaration is ordered as relationship icons, usages, then author. Interface implementation counts appear in full at the right end of the declaration line; Cmd/Ctrl-click a count to peek its targets. A lone matching implementation icon is hidden while counts are enabled. The extension supplies Go-specific defaults of 11px and UI font for native inlay hints (including other Go hints); explicit user settings take precedence; all relationship actions above the declaration show only icons. Hover an icon for its name and target count; single-click to peek targets. No extra gutter marks are added. Counts reflect distinct navigation targets. Shared promoted methods are deduplicated. Disable with `intelligit.goRelationships.enabled` to restore the original inline implementation counts. The feature queries visible declarations through gopls, with at most four requests in flight. Each refresh bounds analysis to 64 visible declarations, 32 related types, 48 files and 200 references per type; files over 1 MiB / 20,000 lines are skipped. In unusually large hierarchies only confirmed links within these bounds are shown. Run `npm run test:go-relationships` with `INTELLIGIT_GO_EXTENSION`, `GOROOT`, and `GOPLS_PATH` to validate against a real Go language server in an isolated profile.
- Go Swagger annotations (`@Param`, `@Success`, `@Failure`, `@Response`) support Cmd/Ctrl-click and F12 on type references, including nested response overrides, arrays, import aliases and blank imports. Requires Go/gopls; package-qualified names follow the actual imports. Lookups run on demand within the target package, with bounded file reads and cancellation, rather than scanning the workspace. Validate with `npm run test:go-swagger` using `INTELLIGIT_GO_EXTENSION`, `GOROOT` and `GOPLS_PATH`.
- **IntelliGit: Show TODO** opens the bottom TODO panel, grouping TODO/FIXME comments by file. Choose Project or Current File; unsaved edits are included. Single-click to preview nearby code; double-click or press Enter to open the source. The editor also highlights these comments (`intelligit.todo.highlight`). Common Go, JS/TS, C-family, Python, GDScript, Handlebars, shell, configuration, HTML/XML and SQL comment forms are supported; this is a lightweight comment scanner, not a full language parser.
- Project scans respect Git ignore rules and skip dependency/build directories. Source files are read in 64 KiB chunks, yielding between batches. Binary files, files over 16 MiB and lines over 512 KiB are skipped with a visible count and reasons; unsaved buffers are limited to 1 MiB. Scans are asynchronous and cancellable, capped at 30,000 candidate files and 5,000 results; the result list is virtualized. Declaration insights skip documents over 20,000 lines or 1 MiB of text and share one bounded blame query per file snapshot.

### Large JSON Preview

Opening a `.json` file defaults to **IntelliGit JSON 预览**, a readonly custom editor that reads the file directly without creating VS Code's full text model first. You can also right-click a file and select **IntelliGit: JSON 格式化预览**. It works without a Git repository or an open workspace. To edit the original text, use **Reopen Editor With → Text Editor**. An existing explicit editor association takes precedence; set `"workbench.editorAssociations": { "*.json": "intelligit.jsonPreview" }` to select this preview explicitly while preserving your other associations.

- Opens in **Code** by default for the formatted view with syntax colors and 2/4-space indentation. UTF-8 JSON is read incrementally in 64 KB chunks, with up to 1,000 display lines per page. Scrolling loads the next or previous page.
- Switch to the read-only **Structure** view with independently expandable objects/arrays, collapse-all, and node selection. The first direct child opens automatically if it is an object or array; deeper nodes stay collapsed. Selected scalar values appear in a selectable text box (up to 16 KB); larger values are explicitly marked as partial.
- Structure view reads only a batch of direct children at a time, with **Previous/Next batch** navigation. Headers appear before scanning large values. Locating later siblings may require a sequential scan past the preceding value; collapsing the parent cancels that scan. It does not build a complete object tree or pre-count children. The view limits retained nodes to keep memory bounded.
- Both views render only visible rows. Code view keeps at most three pages in the webview; earlier pages are cached on temporary disk storage and removed when the preview closes. Switching views also releases the previous view's reader and cache.
- Long strings/numbers are split into bounded display segments marked **↪**, preserving the original text and number precision. Line numbers refer to the formatted preview.
- Both views are read-only and leave the source file unchanged. Field editing/addition/deletion are not enabled in this version.
- Invalid JSON reports an error at the point reached; unvisited content has not been fully validated. Save unsaved edits before previewing; refresh after the source file changes. Nesting beyond 512 levels in a scanned value is reported rather than expanded indefinitely.

### 1) Commit and Shelf Workflow (Sidebar)

- Commit tab with file tree, commit selection checkboxes (section/folder/file), diff open on click, and commit message area
- Toolbar actions: Refresh, Rollback, Group by Directory, Shelve, Show Diff Preview, Expand All, Collapse All
- Commit, Commit and Push, and Amend support
- Shelf tab for stash-based "shelf" workflow: save full or partial changes, then Apply, Pop, or Delete

Why this helps:
- You can build clean commits quickly, even in large change sets.
- You can park unfinished work safely and come back later without losing flow.

### 2) Commit Graph and History (Bottom Panel)

- Three-pane layout: branch column, commit list/graph, and commit detail pane
- Use **All branches** above the graph to search local and remote branches. Clicking a branch in the left column locates its tip in the full graph.
- Combine **Author**, **Date** and **Path** with a text or hash search. **Me** uses each repository’s Git author email. Choose **Select multiple…** to include several authors.
- Date ranges include both dates in local time and use the commit timestamp shown in the graph. Enter a repository-relative file or folder to include historical paths, or browse for an existing path. The same relative path applies to all selected repositories.
- Click **×** to clear a single filter. Jumping to a commit outside the filtered results clears the filters needed to reveal the history.
- Canvas-based lane graph with infinite scroll pagination for large histories
- Selected commit shows changed files, file stats, and commit metadata

By default, history includes local branches, remote branches, tags, and HEAD.
Enable `intelligit.log.showAllRefs` in Settings to also show internal Git references,
such as Copilot/Agent checkpoints, when viewing all branches. The graph refreshes
automatically when this setting changes.

Why this helps:
- You can understand branch history and merge paths faster.
- You can inspect any commit without leaving the graph context.

### 3) Branch Management (From Branch Column Context Menu)

Available actions:

| Action | Applies To |
|--------|------------|
| Checkout | Local, Remote |
| New Branch from... | Current, Local, Remote |
| Checkout and Rebase onto Current | Local, Remote |
| Rebase Current onto Selected | Local, Remote |
| Merge into Current | Local, Remote |
| Update | Current, Local |
| Push | Current, Local |
| Rename... | Current, Local |
| Delete | Local, Remote |

Why this helps:
- Most branch operations are available directly where you browse history.
- Less command-line overhead for common branch maintenance tasks.

### 4) Commit Context Actions (From Commit Row Context Menu)

- Copy Revision Number
- Create Patch
- Cherry-Pick
- Checkout Revision
- Reset Current Branch to Here
- Revert Commit
- Undo Commit (unpushed, non-merge)
- Edit Commit Message (unpushed, non-merge)
- Drop Commit (unpushed, non-merge)
- Interactively Rebase from Here (unpushed, non-merge)
- New Branch
- New Tag

Why this helps:
- Advanced history editing is available in-place, with safer availability rules.

### 5) Workspace Change Badge

- Activity bar badge shows current changed-file count in the workspace

Why this helps:
- You always know if your working tree is clean before pushing or switching context.

## Quick Start

1. Open a Git repository in VS Code.
2. Open IntelliGit from the activity bar.
3. Use the `Commit` tab to select files, write a message, and commit.
4. Open the bottom IntelliGit panel to inspect graph history, filter by branch, and review commit details.
5. Use branch or commit context menus for advanced operations.

## Diff Review Overlay

### Selected code history

Select a function or a block of code in a working source file, then right-click
**IntelliGit > 查看选中代码的历史**. The overlay lists commits that affected that
fragment on the left and shows its historical before/after text on the right.
The newest matching change opens automatically; **再加载 100 条** loads older results.
Without a selection, IntelliGit uses the enclosing function when the language
provider supplies symbols, otherwise the current line. History is pinned to the
HEAD captured when opened.

Saved and unsaved local edits are mapped back to HEAD without saving the buffer
or changing the Git index. New uncommitted code has no Git history. Ambiguous
partial replacements and paths absent from HEAD are reported instead of showing
history for the wrong lines. Git's line-history tracking follows historical
renames, but does not promise semantic tracking across arbitrary refactors or
code moved between files. The source-file button returns to the original selection.

### Changes introduced by the current branch

The existing **Compare Working Tree with Branch...** and **Compare Current
Branch with Branch...** flows now ask for the comparison mode after you select
a branch: **直接比较** uses that branch's tip; **从共同祖先比较** uses its common
ancestor with HEAD. Working-tree comparisons include uncommitted changes in
either mode; current-branch comparisons include only committed changes.
Cancelling either picker leaves the current editors alone.

**查看本分支引入的改动…** is also available from the Explorer context menu
and Command Palette, with a target-branch picker. This shortcut
opens the committed common-ancestor comparison directly.

This compares the common ancestor with the current committed HEAD. It excludes
uncommitted edits and changes made only on the target branch. The file list,
individual diffs and compact **Open All Changes** view use the same pinned
commits; Refresh resolves the endpoints again and reloads the selected file.
Unrelated histories or multiple merge bases are reported without guessing.
The existing direct branch and working-tree comparisons remain available.

### Overlay navigation

In a Commit panel review, **Next File** and **Previous File** remember the
working-side position for each file in that review. If you scroll past the
cursor, returning brings the visible section back into view. Starting a new
review resets these positions. This also works in regular diff tabs.

Opening a native file diff automatically shows it in a large overlay inside the
current project window. This includes IntelliGit and VS Code Source Control file
diffs. Press **Escape** or close the overlay to return; the Git Log stays behind it.
The native editor keeps the real document, including unsaved changes and saving.
Use **在编辑器中打开源文件** in the overlay toolbar to open the working file at the
current position in the main editor. The native **Open Modal Editor in Main
Window** button docks the diff without automatically popping it back out.

When reviewing a **HEAD ↔ Working Tree** diff from the Commit panel, jumping to
a definition on the working side opens the source in the main editor, even if
the definition is just a few lines away. Use your usual **Go Back** shortcut to
return to the call in the diff, and **Go Forward** to revisit the definition.
With `workbench.editor.useModal: "all"`, VS Code manages the navigation itself.

Project/branch comparisons show their file tree on the left and the native diff on
the right inside one overlay. Selecting another file reuses the right-hand pane.
Opening a source file keeps this comparison in background tabs; **返回比较** in the
editor toolbar restores the tree's filter, expansion and selection, and the last
diff position and tree scroll position. The comparison's **Open All Changes**
button shows the compact multi-file diff in the right-hand pane. Closing the
comparison itself ends that session. Ordinary files and other multi-file changes
summaries keep their existing presentation.

Set `intelligit.diff.openInOverlay` to `false` to use regular diff tabs.
The feature respects `workbench.editor.useModal: "off"` and falls back to normal
tabs on hosts without modal editors. It uses VS Code's internal modal-group command
because the public extension API does not expose this placement yet; host updates
may require compatibility adjustments. It has been exercised in VS Code 1.144.1.

Run `npm run test:diff-overlay` for the isolated native-host smoke test. On platforms
other than macOS, set `VSCODE_EXECUTABLE_PATH` to the installed VS Code executable.
The test creates its own temporary profile and example files.

## Copilot Request Performance (Status Bar)

The Copilot status bar is hidden by default. Enable
`intelligit.copilotPerformance.enabled` in Settings to show it. The right status
bar shows the last completed Copilot LLM request, for example
`⚡ 45.0 tok/s · TTFT 2.3s · gpt-6.1`. Hover for output tokens, request duration,
completion time and the completed requests in the same user turn. The value stays
visible while the next request is running. Missing metrics show `—`.

Some third-party model providers, including the observed Codex Bridge request
path, do not produce `llm_request` entries in Copilot's debug log. Completed tool
turns alone contain no token throughput or TTFT. In that case the item reports
**日志缺少请求指标** instead of continuing to display **等待请求**; the provider
must supply request metrics before throughput can be calculated.

Run **IntelliGit: 管理 Copilot 调试日志** from the Command Palette (also available
while the status bar is hidden), or click the item. Choose **启用 Copilot 文件日志** to enable
`github.copilot.chat.agentDebugLog.fileLogging.enabled`, then reload the window.
This also limits each JSONL file to 5 MB and retains 10 sessions per storage
location through Copilot's own settings, preserving any stricter existing limits.
IntelliGit reads the current VS Code profile's global and workspace debug logs;
it does not upload them or keep another copy. Copilot normally flushes logs every
4 seconds; IntelliGit updates when the completed request reaches disk.

Choose **关闭 Copilot 文件日志** in the same menu to disable file logging globally.
Each already-open window needs to reload before it stops writing logs. Existing
logs remain available for manual cleanup. Hiding the status bar does not change
Copilot's file logging setting.

Speed is approximately `outputTokens / ((dur - ttft) / 1000)`. Output tokens may
include hidden reasoning, and TTFT measures the first response chunk rather than
the first visible character.

While `intelligit.copilotPerformance.enabled` is enabled, IntelliGit
cleans historical debug logs on startup and hourly, retaining 7 days with a
100 MB total target. It counts each session's JSONL and auxiliary files. The
newest session in each storage location and sessions updated within 24 hours are
protected, so the target can temporarily be exceeded. Copilot's native per-file
limit does not cover auxiliary files. Run **IntelliGit: 清理 Copilot 历史调试日志**
or use the status bar menu to remove all eligible historical logs immediately.
Cleanup removes debug log directories only; chat history is preserved.

## JetBrains Merge Tool Setup (Optional)

IntelliGit can open merge conflicts in a JetBrains IDE merge tool (PyCharm, IntelliJ IDEA, WebStorm, etc.).

1. Open VS Code Settings and search for `IntelliGit: JetBrains Merge Tool Path`.
2. Set `intelligit.jetbrainsMergeTool.path` to your JetBrains app path.
3. On macOS, you can paste the `.app` path directly (IntelliGit auto-resolves the internal executable).
4. Keep `intelligit.jetbrainsMergeTool.preferExternal` enabled (default) if you want IntelliGit to use JetBrains first.

Examples (macOS):

- `/Applications/PyCharm.app`
- `/Applications/IntelliJ IDEA.app`
- `/Applications/WebStorm.app`
- `/Users/<your-user>/Applications/PyCharm.app`

Examples (Windows):

- `C:\\Program Files\\JetBrains\\PyCharm 2025.1\\bin\\pycharm64.exe`
- `C:\\Program Files\\JetBrains\\IntelliJ IDEA 2025.1\\bin\\idea64.exe`
- `C:\\Program Files\\JetBrains\\WebStorm 2025.1\\bin\\webstorm64.exe`

Helpful command:

- Run `IntelliGit: Detect JetBrains Merge Tool` from the Command Palette to auto-detect installed JetBrains IDEs and save the path.

If no JetBrains IDE path is configured, IntelliGit falls back to the VS Code internal merge editor.


## Requirements

- VS Code `1.96.0` or later
- Git installed and available on `PATH`
- Node.js `20+` recommended for packaging with `vsce`

## Installation

### From Marketplace

Search for **IntelliGit** in VS Code Extensions, or install from:

- [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=MaheshKok.intelligit)
- [Open VSX Registry](https://open-vsx.org/extension/MaheshKok/intelligit)




## Development

```bash
# Install dependencies
bun install

# Build (development)
bun run build

# Watch mode
bun run watch

# Run linter
bun run lint

# Type check
bun run typecheck

# Run tests
bun run test

# Format code
bun run format
```

### Manually test the changes 

```bash
# Use Node 20+ (Node 22 recommended)
nvm use 22

# Install dependencies
pnpm install

# Build production bundles
node scripts/build.js --production

# Package VSIX
pnpm exec vsce package --no-dependencies

# Install locally
code --install-extension intelligit-*.vsix
```

### Packaging

```bash
# Use Node 20+ (Node 22 recommended)
nvm use 22

pnpm install
node scripts/build.js --production
pnpm exec vsce package --no-dependencies
```

The packaged VSIX is written to the repository root, for example:

```bash
/Users/wnz/goProject/IntelliGit/intelligit-0.6.2.vsix
```

### Running the Test Suite

```bash
# Run all unit and integration tests
bun run test

# Run tests in watch mode (re-runs on file changes)
bun run test -- --watch

# Run a specific test file
bun run test -- tests/unit/gitops.test.ts

# Run tests matching a pattern
bun run test -- -t "CommitPanelApp"
```

## Architecture (High Level)

```text
GitExecutor (simple-git wrapper)
    |
GitOps (operations layer)
    |
View Providers (extension host orchestration)
    |
Webviews (React apps for commit panel + commit graph panel)
```

Data flow highlights:

1. Commit selection in graph requests commit details from extension host and updates detail pane.
2. Branch selection filters the graph and clears stale commit detail state.
3. Commit panel file count updates the activity badge.
4. Refresh reloads branch state, history, and commit panel data together.

## Tech Stack

| Component | Technology |
|-----------|------------|
| Extension host | TypeScript (strict), ES2022 |
| Git operations | simple-git v3 |
| Webviews | React 18 |
| Graph rendering | HTML5 Canvas |
| Bundler | esbuild |
| Package manager | pnpm / Bun |
| Testing | Vitest |
| Linting | ESLint |
| Formatting | Prettier |

## License

[MIT](LICENSE)
