import React, { useRef, useState } from "react";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, ModalOverlay } from "@chakra-ui/react";
import { LuChevronDown } from "react-icons/lu";
import { sanitizeWorktreeNamePart } from "../../../../utils/worktreeBranch";
import type { BatchWorktreeRepo, BatchWorktreeRequest, BatchWorktreeResult } from "../../commitGraphTypes";

interface Props {
    repos: BatchWorktreeRepo[];
    selectedRoots?: string[];
    busy: boolean;
    result?: BatchWorktreeResult;
    submit: (branch: string, targets: BatchWorktreeRequest["targets"], destination?: "codex") => void;
    close: () => void;
}

export function BatchWorktreeDialog({ repos, selectedRoots, busy, result, submit, close }: Props) {
    const input = useRef<HTMLInputElement>(null);
    const [branch, setBranch] = useState("");
    const [selected, setSelected] = useState(() => {
        const available = repos.filter(repo => repo.branches.length).map(repo => repo.root);
        const remembered = available.filter(root => selectedRoots?.includes(root));
        return new Set(remembered.length ? remembered : available);
    });
    const [bases, setBases] = useState(() => Object.fromEntries(repos.map(repo =>
        [repo.root, (repo.branches.find(b => b.isCurrent) ?? repo.branches.find(b => !b.isRemote) ?? repo.branches[0])?.name ?? ""])));
    const created = result?.created ?? {};
    const hasCreated = Object.keys(created).length > 0;
    const targets = repos.filter(repo => selected.has(repo.root) && !created[repo.root])
        .map(repo => ({ root: repo.root, base: bases[repo.root] }));
    const name = branch.trim();
    const action = hasCreated ? "Retry" : "Create";
    const canCreate = !!name && targets.length > 0 && !busy;
    return <Modal isOpen onClose={close} closeOnEsc={!busy} closeOnOverlayClick={!busy}
        initialFocusRef={input} isCentered motionPreset="none" scrollBehavior="inside">
        <style>{BATCH_DIALOG_CSS}</style>
        <ModalOverlay bg="transparent" />
        <ModalContent className="intelligit-menu-surface intelligit-batch-worktrees"
            w="calc(100% - 24px)" maxW="560px" maxH="calc(100dvh - 24px)" my="12px" fontSize="13px">
            <ModalHeader px={4} py={3} fontSize="16px" fontWeight={650}>New Worktrees</ModalHeader>
            <ModalBody className="intelligit-compact-scrollbar" px={4} pt={0} pb={2}>
                <label className="intelligit-batch-branch">
                    <span>New branch</span>
                    <input ref={input} value={branch} onChange={event => setBranch(event.target.value)} disabled={busy || hasCreated}
                        placeholder="feat/drawing" spellCheck={false} />
                </label>
                <div className="intelligit-batch-columns intelligit-batch-heading" aria-hidden="true">
                    <span>Repository</span><span>Base branch</span>
                </div>
                {repos.map(repo => <div className="intelligit-batch-repository" key={repo.root}>
                    <div className="intelligit-batch-columns">
                        <label className="intelligit-batch-repository-name">
                            <input type="checkbox" checked={selected.has(repo.root)} disabled={busy || !!created[repo.root] || !repo.branches.length}
                                onChange={event => {
                                    const next = new Set(selected);
                                    if (event.target.checked) next.add(repo.root);
                                    else next.delete(repo.root);
                                    setSelected(next);
                                }} />
                            <span>{repo.name}</span>
                        </label>
                        {created[repo.root] ? <span className="intelligit-batch-created">✓ Created</span> :
                            <div className="intelligit-batch-select">
                                <select aria-label={repo.name + " base branch"} value={bases[repo.root]}
                                    disabled={busy || !selected.has(repo.root) || !repo.branches.length}
                                    onChange={event => setBases({ ...bases, [repo.root]: event.target.value })}>
                                    {!repo.branches.length && <option>No branches</option>}
                                    {repo.branches.map(b => <option key={b.name + b.isRemote} value={b.name}>{b.name}</option>)}
                                </select>
                                <LuChevronDown size={14} aria-hidden="true" />
                            </div>}
                    </div>
                    {selected.has(repo.root) && name && <div className="intelligit-batch-path">
                        {created[repo.root] ?? repo.targetPrefix + sanitizeWorktreeNamePart(name)}
                    </div>}
                    {selected.has(repo.root) && result?.errors[repo.root] && <div role="alert">{result.errors[repo.root]}</div>}
                </div>)}
                {result?.message && <div role="alert">{result.message}</div>}
            </ModalBody>
            <ModalFooter className="intelligit-batch-footer" px={4} py={3} gap={2} flexWrap="wrap">
                <button type="button" onClick={close} disabled={busy}>Close</button>
                {hasCreated && <button type="button" onClick={() => submit(name, [])} disabled={busy}>Open created workspace</button>}
                {(!hasCreated || targets.length > 0) && <button type="button" className="intelligit-batch-primary"
                    onClick={() => submit(name, targets)} disabled={!canCreate}>
                    {busy ? "Creating…" : `${action} ${targets.length} ${targets.length === 1 ? "worktree" : "worktrees"}`}
                </button>}
                <button type="button" onClick={() => submit(name, targets, "codex")} disabled={busy || !name || (!targets.length && !hasCreated)}>
                    {targets.length ? action + " & Open in Codex" : "Open in Codex"}
                </button>
            </ModalFooter>
        </ModalContent>
    </Modal>;
}

const BATCH_DIALOG_CSS = `
    .intelligit-batch-worktrees {
        font-family: var(--vscode-font-family, system-ui);
    }
    .intelligit-batch-branch, .intelligit-batch-columns {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
        align-items: center;
        gap: 10px;
    }
    .intelligit-batch-branch {
        grid-template-columns: 92px minmax(0, 1fr);
        margin-bottom: 14px;
        font-weight: 600;
    }
    .intelligit-batch-worktrees :where(input:not([type="checkbox"]), select) {
        width: 100%;
        min-width: 0;
        height: 30px;
        padding: 0 8px;
        border: 1px solid var(--vscode-input-border, rgba(127,127,127,0.32));
        border-radius: 5px;
        background: var(--vscode-input-background, #2f3136);
        color: var(--vscode-input-foreground, #d7d7d7);
        font: inherit;
        font-weight: 400;
    }
    .intelligit-batch-worktrees input::placeholder {
        color: var(--vscode-input-placeholderForeground, #8d929b);
    }
    .intelligit-batch-worktrees :is(input, select, button):focus-visible {
        outline: 1px solid var(--vscode-focusBorder, #007fd4);
        outline-offset: 1px;
    }
    .intelligit-batch-select { position: relative; min-width: 0; }
    .intelligit-batch-select select { appearance: none; padding-right: 27px; text-overflow: ellipsis; }
    .intelligit-batch-select svg { position: absolute; inset: 8px 8px auto auto; pointer-events: none; }
    .intelligit-batch-heading, .intelligit-batch-path {
        font-size: 12px;
        color: var(--vscode-descriptionForeground, #a7a7a7);
    }
    .intelligit-batch-heading { padding-bottom: 5px; }
    .intelligit-batch-repository, .intelligit-batch-footer {
        border-top: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.25));
    }
    .intelligit-batch-repository { padding: 6px 0; }
    .intelligit-batch-repository-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .intelligit-batch-repository-name > span, .intelligit-batch-path, .intelligit-batch-worktrees [role="alert"] {
        overflow-wrap: anywhere;
    }
    .intelligit-batch-repository-name input {
        width: 14px;
        height: 14px;
        flex: none;
        accent-color: var(--vscode-button-background, #3478f6);
    }
    .intelligit-batch-path { margin: 4px 0 0 22px; }
    .intelligit-batch-created { color: var(--vscode-testing-iconPassed, #73c991); font-size: 12px; }
    .intelligit-batch-worktrees [role="alert"] {
        margin-top: 5px;
        font-size: 12px;
        color: var(--vscode-errorForeground, #f48771);
    }
    .intelligit-batch-footer button {
        padding: 5px 10px;
        min-height: 28px;
        max-width: 100%;
        border-radius: 5px;
        border: 1px solid var(--vscode-button-secondaryBorder, rgba(127,127,127,0.32));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        background: var(--vscode-button-secondaryBackground, transparent);
        font-size: 12px;
        cursor: pointer;
    }
    .intelligit-batch-footer .intelligit-batch-primary {
        color: var(--vscode-button-foreground, #fff);
        background: var(--vscode-button-background, #3478f6);
        border-color: var(--vscode-button-border, transparent);
    }
    .intelligit-batch-footer button:not(:disabled):hover { background: var(--vscode-button-secondaryHoverBackground, rgba(127,127,127,0.2)); }
    .intelligit-batch-footer .intelligit-batch-primary:not(:disabled):hover {
        background: var(--vscode-button-hoverBackground, var(--vscode-button-background, #3478f6));
    }
    .intelligit-batch-worktrees :is(button, select, input):disabled { opacity: 0.54; cursor: default; }
    @media (max-width: 390px) {
        .intelligit-batch-repository .intelligit-batch-columns { grid-template-columns: minmax(0, 1fr); gap: 5px; }
        .intelligit-batch-heading { display: none; }
    }
`;
