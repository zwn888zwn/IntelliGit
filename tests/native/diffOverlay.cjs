const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const vscode = require("vscode");
const { DiffOverlayController, openMergeInOverlay, showComparisonInOverlay } = require("../../src/services/DiffOverlayController");
const { registerDiffContentProvider, openCommitFileDiff, openBranchComparisonFileDiff, openWorkingTreeFileDiff } = require("../../src/services/diffService");

const { CommitPanelViewProvider } = require("../../src/views/CommitPanelViewProvider");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label) {
    for (let attempt = 0; attempt < 200; attempt++) {
        if (predicate()) return;
        await delay(25);
    }
    throw new Error(`Timed out: ${label}`);
}

exports.run = async () => {
    const workspace = path.join(process.env.INTELLIGIT_DIFF_TEST_ROOT, "workspace");
    const anchor = vscode.Uri.file(path.join(workspace, "anchor.txt"));
    const modified = vscode.Uri.file(path.join(workspace, "games.go"));
    const original = vscode.Uri.parse("diff-test:/games.go");
    await fs.writeFile(anchor.fsPath, "Return to this editor after reviewing.\n");
    await fs.writeFile(modified.fsPath, "package main\n// working tree\n");
    const provider = vscode.workspace.registerTextDocumentContentProvider("diff-test", {
        provideTextDocumentContent: () => "package main\n// committed version\n",
    });
    const subscriptions = [];
    registerDiffContentProvider(subscriptions);
    const controller = new DiffOverlayController();
    try {
        await vscode.window.showTextDocument(anchor, { preview: false });
        const main = vscode.window.tabGroups.activeTabGroup;
        const [base, incoming, current, output] = ["base", "incoming", "current", "result"].map(
            name => vscode.Uri.file(path.join(workspace, `merge-${name}.ts`)));
        await Promise.all([
            fs.writeFile(base.fsPath, "return add(1, 2);\n"),
            fs.writeFile(incoming.fsPath, "return add(8, 2);\n"),
            fs.writeFile(current.fsPath, "return add(1, 9);\n"),
            fs.writeFile(output.fsPath, "<<<<<<< incoming\nreturn add(8, 2);\n=======\nreturn add(1, 9);\n>>>>>>> current\n"),
        ]);
        await openMergeInOverlay(output, async () => {
            await vscode.commands.executeCommand("_open.mergeEditor", {
                base, input1: incoming, input2: current, output,
            });
        });
        const isMerge = tab => tab?.input?.result?.toString() === output.toString();
        await until(() => vscode.window.tabGroups.activeTabGroup !== main &&
            isMerge(vscode.window.tabGroups.activeTabGroup.activeTab), "native merge opens in the modal");
        assert.equal(main.activeTab.input.uri.toString(), anchor.toString());
        assert.equal(vscode.window.tabGroups.activeTabGroup.tabs.length, 1, "placeholder removed");
        await vscode.commands.executeCommand("mergeEditor.acceptAllCombination");
        await until(() => vscode.workspace.textDocuments.some(document =>
            document.uri.toString() === output.toString() &&
            document.getText() === "return add(8, 9);\n"), "All writes the merge result in the modal");
        assert((await vscode.commands.executeCommand("mergeEditor.acceptMerge")).successful);
        await until(() => vscode.window.tabGroups.all.length === 1 &&
            main.activeTab?.input?.uri?.toString() === anchor.toString(), "Complete Merge returns to the previous tab");
        assert.equal(await fs.readFile(output.fsPath, "utf8"), "return add(8, 9);\n");
        console.log("PASS: native Merge Editor in modal, Accept All Combination, and Complete Merge");

        // Changed Files in the commit graph compares two snapshots. Its toolbar
        // should return to the existing working file even before the diff is clicked.
        await vscode.window.showTextDocument(modified, { preview: false });
        const intermediateDiffs = [];
        const observer = vscode.window.tabGroups.onDidChangeTabs(({ opened }) => {
            intermediateDiffs.push(...opened.filter(tab => tab.group === main && tab.input instanceof vscode.TabInputTextDiff));
        });
        const snapshots = await openCommitFileDiff("faf6aded", "games.go", workspace,
            { getFileContentAtRef: async (_, ref) => `package main\n// ${ref}\n` }, {},
            { parentRef: "b4c20c4f" });
        await until(() => vscode.window.tabGroups.all.some(group => group !== main &&
            group.activeTab?.input?.modified?.toString() === snapshots.rightUri.toString()),
        "commit graph Changed Files overlay");
        observer.dispose();
        assert.equal(intermediateDiffs.length, 0, "history diff should only open in the modal");
        await vscode.commands.executeCommand("intelligit.openOverlaySource");
        await until(() => vscode.window.tabGroups.all.length === 1 &&
            main.activeTab?.input?.uri?.toString() === modified.toString(), "history toolbar returns to open Go file");
        await vscode.window.tabGroups.close(main.activeTab);
        const markdown = vscode.Uri.file(path.join(workspace, "notes.md"));
        await fs.writeFile(markdown.fsPath, "# Review notes\n");
        await openWorkingTreeFileDiff({ path: "notes.md", status: "?" }, workspace, {});
        await until(() => vscode.window.tabGroups.activeTabGroup !== main &&
            vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff,
        "Markdown opens directly as a modal text diff");
        assert.equal(main.tabs.length, 1, "no intermediate Markdown comparison in the main group");
        await vscode.commands.executeCommand("intelligit.openOverlaySource");
        await until(() => vscode.window.tabGroups.all.length === 1 &&
            main.activeTab?.input instanceof vscode.TabInputCustom &&
            main.activeTab.input.viewType === "vscode.markdown.preview.editor" &&
            main.activeTab.input.uri.toString() === markdown.toString(), "single-file Markdown preview");
        console.log("PASS: untracked Markdown opens in a diff overlay and exits to the rendered file");
        await vscode.window.tabGroups.close(main.activeTab);
        const rootUri = vscode.Uri.file(workspace);
        const files = ["a.go", "b.go", "games.go"];
        for (const file of files.slice(0, 2)) await fs.writeFile(path.join(workspace, file), "// working tree\n".repeat(90));
        const git = {
            getConflictOperation: async () => null,
            canAmendHead: async () => true,
            getStatus: async () => files.flatMap((file, i) => (i === 1 ? [false] : [true, false]).map(staged =>
                ({ repoRoot: workspace, path: file, staged, status: "M", additions: 1, deletions: 1 }))),
            getFileContentAtRef: async (_, ref) => "// " + ref,
            listShelved: async () => [], getPendingCommitMessage: async () => "",
        };
        const commitPanel = new CommitPanelViewProvider(rootUri, git, () => rootUri);
        try {
            commitPanel.setRepositoryContext({ root: workspace, name: "test", repoId: "." });
            await commitPanel.refresh();
            const checked = ["a.go", "games.go"].map(file => ({ repoRoot: workspace, path: file }));
            await commitPanel.openWorkingFileDiff(checked[0], checked);
            await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === path.join(workspace, "a.go"), "first checked diff");
            const reviewed = new vscode.Position(70, 7);
            const firstEditor = vscode.window.activeTextEditor;
            firstEditor.selection = new vscode.Selection(reviewed, reviewed);
            firstEditor.revealRange(firstEditor.selection, vscode.TextEditorRevealType.InCenter);
            await until(() => firstEditor.visibleRanges.some(range => range.contains(reviewed)), "reviewed line visible");
            await commitPanel.navigateFile("next", vscode.window.activeTextEditor);
            assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, "games.go (HEAD ↔ Working Tree) · 2/2");
            const checkedState = await commitPanel.getDiffNavigationState(vscode.window.activeTextEditor);
            assert.equal(checkedState.hasNext, false);
            assert.equal(checkedState.totalFiles, 2);
            await commitPanel.navigateFile("previous", vscode.window.activeTextEditor);
            assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, "a.go (HEAD ↔ Working Tree) · 1/2");
            await until(() => vscode.window.activeTextEditor?.selection.active.isEqual(reviewed) &&
                vscode.window.activeTextEditor.visibleRanges.some(range => range.contains(reviewed)), "Previous restores the reviewed line");
            const scrolled = vscode.window.activeTextEditor;
            scrolled.revealRange(new vscode.Range(0, 0, 0, 0), vscode.TextEditorRevealType.AtTop);
            await until(() => scrolled.visibleRanges[0].start.line === 0, "scroll to the start without moving the caret");
            const topSection = scrolled.visibleRanges[0];
            await commitPanel.navigateFile("next", scrolled);
            await commitPanel.navigateFile("previous", vscode.window.activeTextEditor);
            await until(() => topSection.contains(vscode.window.activeTextEditor.selection.active) &&
                vscode.window.activeTextEditor.visibleRanges.some(range => range.contains(topSection.start)), "Previous restores scroll-only reading");
            const normalRead = git.getFileContentAtRef;
            let finishRead;
            git.getFileContentAtRef = () => new Promise(resolve => { finishRead = resolve; });
            const pendingNavigation = commitPanel.navigateFile("next", vscode.window.activeTextEditor);
            await until(() => !!finishRead, "next diff reading HEAD");
            await vscode.commands.executeCommand("workbench.action.closeModalEditor");
            await until(() => vscode.window.tabGroups.all.length === 1, "close checked-file preview");
            git.getFileContentAtRef = normalRead;
            finishRead("// HEAD");
            await pendingNavigation;
            assert.equal(vscode.window.tabGroups.all.length, 1, "late HEAD read must not reopen a dismissed overlay");
            console.log("PASS: checked diff remembers the reviewed line and respects Escape during a slow read");
            await vscode.window.tabGroups.close(main.activeTab);
            const caller = vscode.Uri.file(path.join(workspace, "a.go"));
            const definition = vscode.Uri.file(path.join(workspace, "definition.go"));
            await fs.writeFile(caller.fsPath, "package demo\n" + "\n".repeat(10) +
                "func register() { handleRequest() }\nfunc local() { localRequest() }\n\n\nfunc localRequest() {}\n");
            await fs.writeFile(definition.fsPath, "package demo\n\nfunc handleRequest() {}\n");
            const definitions = vscode.languages.registerDefinitionProvider({ scheme: "file" }, {
                provideDefinition(document, position) {
                    if (document.uri.toString() === caller.toString() && position.line === 12) {
                        return new vscode.Location(caller, new vscode.Position(15, 5));
                    }
                    if (document.uri.toString() === caller.toString()) return new vscode.Location(definition, new vscode.Position(2, 6));
                },
            });
            try {
                await commitPanel.openWorkingFileDiff(checked[0], checked);
                await until(() => vscode.window.activeTextEditor?.document.uri.toString() === caller.toString(), "working diff focused");
                const call = new vscode.Position(11, 21);
                const editor = vscode.window.activeTextEditor;
                const left = vscode.window.tabGroups.activeTabGroup.activeTab.input.original;
                const baseline = (await vscode.workspace.openTextDocument(left)).getText();
                editor.selection = new vscode.Selection(call, call);
                await until(() => editor.selection.active.isEqual(call), "cursor on call");
                assert.equal(editor.document.lineAt(call).text.slice(18, 31), "handleRequest");
                await vscode.commands.executeCommand("editor.action.revealDefinition");
                await until(() => vscode.window.activeTextEditor?.document.uri.toString() === definition.toString(), "jump to definition");
                await vscode.commands.executeCommand("workbench.action.navigateBack");
                await until(() => vscode.window.activeTextEditor?.document.uri.toString() === caller.toString() &&
                    vscode.window.activeTextEditor.selection.active.isEqual(call), "Back returns to call site");
                assert.equal((await vscode.workspace.openTextDocument(main.activeTab.input.original)).getText(), baseline);
                assert.equal((await commitPanel.getDiffNavigationState(vscode.window.activeTextEditor)).totalFiles, 2);
                await vscode.commands.executeCommand("workbench.action.navigateForward");
                await until(() => vscode.window.activeTextEditor?.document.uri.toString() === definition.toString(), "Forward returns to definition");
                await vscode.window.tabGroups.close(main.tabs.filter(tab => tab.input instanceof vscode.TabInputTextDiff ||
                    tab.input.uri?.toString() === definition.toString()));
                await vscode.window.showTextDocument(anchor, { preview: false });
                await commitPanel.openWorkingFileDiff(checked[0], checked);
                await until(() => vscode.window.activeTextEditor?.document.uri.toString() === caller.toString(), "second working diff");
                const priorTabs = [...main.tabs];
                await vscode.commands.executeCommand("vscode.executeDefinitionProvider", caller, call);
                assert.deepEqual(main.tabs, priorTabs, "hover away from the cursor leaves the main area alone");
                await vscode.commands.executeCommand("workbench.action.closeModalEditor");
                await until(() => vscode.window.tabGroups.all.length === 1 &&
                    main.activeTab?.input?.uri?.toString() === anchor.toString(), "ordinary dismissal returns to the previous editor");
                console.log("PASS: native Back and Forward between a working diff call site and a definition");

                await commitPanel.openWorkingFileDiff(checked[0], checked);
                await until(() => vscode.window.activeTextEditor?.document.uri.toString() === caller.toString(), "local working diff");
                const localEditor = vscode.window.activeTextEditor;
                const localCall = new vscode.Position(12, 17);
                const localDefinition = new vscode.Position(15, 5);
                localEditor.selection = new vscode.Selection(localCall, localCall);
                await until(() => localEditor.selection.active.isEqual(localCall), "cursor on local call");
                // A lookup under the cursor followed by an unrelated cursor command
                // should neither jump to source nor keep a temporary tab around.
                await vscode.commands.executeCommand("vscode.executeDefinitionProvider", caller, localCall);
                const unrelated = new vscode.Position(11, 0);
                localEditor.selection = new vscode.Selection(unrelated, unrelated);
                await until(() => main.activeTab?.input?.uri?.toString() === anchor.toString(), "discard hover-only diff");
                assert.equal(vscode.window.activeTextEditor, localEditor);
                localEditor.selection = new vscode.Selection(localCall, localCall);
                await until(() => localEditor.selection.active.isEqual(localCall), "return to local call");
                const inSource = () => main.activeTab?.input instanceof vscode.TabInputText &&
                    main.activeTab.input.uri.toString() === caller.toString() &&
                    vscode.window.activeTextEditor?.selection.active.isEqual(localDefinition);
                const atCallSite = () => main.activeTab?.input instanceof vscode.TabInputTextDiff &&
                    main.activeTab.input.modified.toString() === caller.toString() &&
                    vscode.window.activeTextEditor?.selection.active.isEqual(localCall);
                await vscode.commands.executeCommand("editor.action.revealDefinition");
                await until(inSource, "nearby definition opens in source");
                await vscode.commands.executeCommand("workbench.action.navigateBack");
                await until(atCallSite, "Back from nearby definition");
                // Outlive the old modal cleanup that discarded the native history entry.
                await delay(400);
                assert(atCallSite(), "Back stays at the call even after modal teardown");
                assert.equal((await vscode.workspace.openTextDocument(main.activeTab.input.original)).getText(), baseline);
                assert.equal((await commitPanel.getDiffNavigationState(vscode.window.activeTextEditor)).totalFiles, 2);
                await vscode.commands.executeCommand("workbench.action.navigateForward");
                await until(inSource, "Forward to nearby definition");
                await vscode.commands.executeCommand("workbench.action.navigateBack");
                await until(atCallSite, "Back after Forward");
                await vscode.window.tabGroups.close(main.tabs.filter(tab => tab.input instanceof vscode.TabInputTextDiff ||
                    tab.input.uri?.toString() === caller.toString()));
                await until(() => main.activeTab?.input?.uri?.toString() === anchor.toString(), "return to anchor");
                console.log("PASS: nearby definition and Back/Forward preserve the checked diff and both positions");
            } finally {
                definitions.dispose();
            }
            await vscode.workspace.getConfiguration("workbench.editor").update("useModal", "off", true);
            await commitPanel.openWorkingFileDiff(checked[0], checked);
            await until(() => main.activeTab?.input?.modified?.toString() === caller.toString(), "docked working diff");
            const docked = vscode.window.activeTextEditor;
            const cursor = new vscode.Position(11, 22);
            docked.selection = new vscode.Selection(cursor, cursor);
            await until(() => docked.selection.active.isEqual(cursor), "cursor in docked diff");
            await commitPanel.navigateFile("next", docked);
            await until(() => main.activeTab?.input?.modified?.toString() === modified.toString(), "next docked file");
            await commitPanel.navigateFile("previous", vscode.window.activeTextEditor);
            await until(() => main.activeTab?.input?.modified?.toString() === caller.toString() &&
                vscode.window.activeTextEditor?.selection.active.isEqual(cursor), "restore docked diff position");
            await vscode.window.tabGroups.close(main.tabs.filter(tab => tab.input instanceof vscode.TabInputTextDiff));
            await vscode.workspace.getConfiguration("workbench.editor").update("useModal", "some", true);
            console.log("PASS: normal diff tabs restore positions with modal editors disabled");
            console.log("PASS: checked-file preview skips unchecked files in both directions");
        } finally {
            commitPanel.dispose();
        }
        const document = await vscode.workspace.openTextDocument(modified);
        const edit = new vscode.WorkspaceEdit();
        edit.insert(modified, new vscode.Position(0, 0), "// unsaved work\n");
        assert(await vscode.workspace.applyEdit(edit));
        assert(document.isDirty);

        await vscode.commands.executeCommand("vscode.diff", original, modified, "Review first file");
        await until(() => vscode.window.tabGroups.all.some((group) =>
            group !== main && group.activeTab?.label === "Review first file"), "automatic overlay");
        await until(() => !main.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff), "remove original diff tab");
        assert(document.isDirty, "moving the editor must not save or discard edits");
        assert(document.getText().startsWith("// unsaved work\n"));
        assert(!String(await fs.readFile(modified.fsPath)).includes("unsaved work"));
        assert(await document.save());
        assert(String(await fs.readFile(modified.fsPath)).startsWith("// unsaved work\n"));

        await vscode.commands.executeCommand("workbench.action.closeModalEditor");
        await until(() => vscode.window.tabGroups.all.length === 1, "close overlay");
        assert.equal(main.activeTab.label, "anchor.txt");

        // A second diff must reopen normally rather than being suppressed by the
        // controller's loop guard after the first overlay was destroyed.
        await vscode.commands.executeCommand("vscode.diff", original, modified, "Review next file");
        await until(() => vscode.window.tabGroups.all.some((group) =>
            group !== main && group.activeTab?.label === "Review next file"), "second overlay");
        await until(() => !main.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff), "second source removal");
        await vscode.commands.executeCommand("workbench.action.moveModalEditorToMain");
        await delay(200);
        assert.equal(vscode.window.tabGroups.all.length, 1, "the native dock button must not bounce back into the modal");
        assert(main.activeTab.input instanceof vscode.TabInputTextDiff);
        await vscode.window.tabGroups.close(main.activeTab);

        await vscode.commands.executeCommand("vscode.diff", original, modified, "Open source test");
        await until(() => vscode.window.tabGroups.all.length === 2, "source test overlay");
        await until(() => !main.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff), "source test ready");
        await until(() => !controller.moving, "source test routing complete");
        await vscode.commands.executeCommand("workbench.action.compareEditor.focusPrimarySide");
        await until(() => vscode.window.activeTextEditor?.document.uri.toString() === modified.toString(), "modified side focused");
        const modifiedEditor = vscode.window.activeTextEditor;
        assert(modifiedEditor);
        modifiedEditor.selection = new vscode.Selection(1, 2, 1, 2);
        await delay(50);
        await vscode.commands.executeCommand("intelligit.openOverlaySource");
        await until(() => vscode.window.tabGroups.all.length === 1, "open source closes the overlay");
        assert(main.activeTab.input instanceof vscode.TabInputText);
        assert.equal(main.activeTab.input.uri.toString(), modified.toString());
        await until(() => vscode.window.activeTextEditor?.selection.active.line === 1, "source cursor restored");

        await vscode.window.showTextDocument(modified, { preview: false });
        await delay(100);
        assert.equal(vscode.window.tabGroups.all.length, 1, "ordinary files stay in the main editor");

        let panel;
        let dimensions;
        const listeners = [];
        const createPanel = () => {
            const previous = panel;
            panel = vscode.window.createWebviewPanel("diff-test.files", "Comparison files",
                { viewColumn: vscode.ViewColumn.One, preserveFocus: Boolean(previous) }, {
                    enableScripts: true, retainContextWhenHidden: true,
                });
            dimensions = undefined;
            listeners.push(panel.webview.onDidReceiveMessage((message) => { dimensions = message; }));
            panel.webview.html = `<html><body><input value="keep-filter"><script>
                const vscode = acquireVsCodeApi();
                const report = () => vscode.postMessage({width: innerWidth, height: innerHeight});
                window.addEventListener('message', report);
                window.addEventListener('resize', report);
                report();
            </script></body></html>`;
            previous?.dispose();
            return panel;
        };
        const comparison = await showComparisonInOverlay(createPanel(), createPanel);
        assert(comparison?.isActive(), `file tree must live in a modal group: ${JSON.stringify({
            panelType: panel.viewType, supported: controller.supported, moving: controller.moving,
            groups: vscode.window.tabGroups.all.map(group => ({ column: group.viewColumn,
                tabs: group.tabs.map(tab => ({ label: tab.label, input: tab.input })) })),
        })}`);
        await comparison.openDiff(original, modified, "Compare games");
        assert.equal(vscode.window.tabGroups.all.length, 3, "main editor plus two modal groups");
        assert(vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview)));
        await until(() => dimensions?.height > 300, "webview fills its modal group instead of the unanchored 300x150 rectangle");

        const maximizedHeight = dimensions.height;
        await vscode.commands.executeCommand("workbench.action.toggleModalEditorMaximized");
        await until(() => dimensions?.height < maximizedHeight, "restoring the maximized overlay makes it smaller");
        console.log(`PASS: comparison overlay maximized ${maximizedHeight}px vs restored ${dimensions.height}px`);
        await vscode.commands.executeCommand("workbench.action.toggleModalEditorMaximized");
        await until(() => dimensions?.height === maximizedHeight, "maximize returns to the original overlay height");

        const another = vscode.Uri.file(path.join(workspace, "another.go"));
        await fs.writeFile(another.fsPath, "package main\n// another file\n");
        await comparison.openDiff(original, another, "Compare another");
        assert.equal(vscode.window.tabGroups.all.length, 3, "switching files must reuse the right-hand group");
        assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.modified.toString(), another.toString());
        const unsaved = new vscode.WorkspaceEdit();
        unsaved.insert(another, new vscode.Position(0, 0), "// retain unsaved\n");
        await vscode.workspace.applyEdit(unsaved);
        await vscode.commands.executeCommand("intelligit.openOverlaySource");
        await until(() => vscode.window.tabGroups.all.length === 1, "hide comparison for source editing");
        assert.equal(main.activeTab.input.uri.toString(), another.toString());
        assert(vscode.window.activeTextEditor.document.isDirty, "jumping out must retain unsaved work");
        await vscode.commands.executeCommand("intelligit.returnToComparison");
        await until(() => vscode.window.tabGroups.all.length === 3, "restore comparison");
        assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.modified.toString(), another.toString());
        await panel.webview.postMessage({ report: true });
        await until(() => dimensions?.height > 300, "restored tree has valid modal geometry");
        assert(await (await vscode.workspace.openTextDocument(another)).save());
        // Branch comparisons use two committed snapshots, not a file URI on the
        // right. Source navigation must still resolve the current (renamed) file.
        await openBranchComparisonFileDiff(
            { repoId: ".", repoRoot: workspace, path: "games.go", oldPath: "old-games.go",
                status: "R", additions: 1, deletions: 1 },
            "main", { kind: "current-branch", label: "Current Branch" }, workspace,
            { getFileContentAtRef: async (_, ref) => `package main\n// ${ref} snapshot\n` },
            undefined, undefined, "branch-comparison",
            (left, right, title) => comparison.openDiff(left, right, title),
        );
        const snapshot = vscode.window.tabGroups.activeTabGroup.activeTab.input.modified;
        assert.equal(snapshot.scheme, "intelligit-diff");
        await vscode.commands.executeCommand("intelligit.openOverlaySource");
        await until(() => vscode.window.tabGroups.all.length === 1, "branch comparison opens source");
        assert.equal(main.activeTab.input.uri.toString(), modified.toString());
        await vscode.commands.executeCommand("intelligit.returnToComparison");
        await until(() => vscode.window.tabGroups.all.length === 3, "restore branch comparison");
        assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.modified.toString(), snapshot.toString());

        await comparison.openChanges(() => vscode.commands.executeCommand("vscode.changes", "Compact comparison", [
            [modified, original, modified], [another, original, another],
        ]));
        await until(() => vscode.window.tabGroups.all.length === 3, "compact diff stays beside the file tree");
        assert(vscode.window.tabGroups.activeTabGroup.activeTab.label.startsWith("Compact comparison"));
        await until(() => dimensions?.height > 300, "compact diff preserves valid tree geometry");
        await comparison.openDiff(original, modified, "Compare games again");
        await comparison.openChanges(() => vscode.commands.executeCommand("vscode.changes", "Compact comparison", [
            [modified, original, modified], [another, original, another],
        ]));
        assert(vscode.window.tabGroups.activeTabGroup.activeTab.label.startsWith("Compact comparison"));
        assert.equal(vscode.window.tabGroups.all.length, 3);
        await until(() => dimensions?.height > 300, "repeated compact action preserves the tree");
        await vscode.commands.executeCommand("workbench.action.closeModalEditor");
        for (const listener of listeners) listener.dispose();
        await until(() => vscode.window.tabGroups.all.length === 1, "close comparison");

        await vscode.workspace.getConfiguration("workbench.editor").update("useModal", "off", true);
        await openMergeInOverlay(output, async () => {
            await vscode.commands.executeCommand("_open.mergeEditor", {
                base, input1: incoming, input2: current, output,
            });
        });
        await until(() => isMerge(main.activeTab), "native merge stays docked when modal editors are off");
        assert.equal(vscode.window.tabGroups.all.length, 1);
        await until(() => vscode.window.visibleTextEditors.some(editor =>
            editor.document.uri.toString() === output.toString()), "docked merge result is ready");
        await vscode.commands.executeCommand("mergeEditor.acceptAllCombination");
        assert((await vscode.commands.executeCommand("mergeEditor.acceptMerge")).successful);
        await vscode.commands.executeCommand("vscode.diff", original, modified, "Modal disabled");
        await delay(100);
        assert.equal(vscode.window.tabGroups.all.length, 1);
        assert.equal(main.activeTab.input.modified.toString(), modified.toString());
        console.log("PASS: automatic overlay, dirty content, source jump, native docking, split comparison, switching files, retained tree, return to comparison, branch snapshot source round-trip, modal opt-out");
    } finally {
        controller.dispose();
        provider.dispose();
        for (const subscription of subscriptions) subscription.dispose();
    }
};
