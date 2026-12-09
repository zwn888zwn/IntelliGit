import React, { useRef, useState } from "react";
import { Box, Button, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select } from "@chakra-ui/react";
import { sanitizeWorktreeNamePart } from "../../../../utils/worktreeBranch";
import type { BatchWorktreeRepo, BatchWorktreeRequest, BatchWorktreeResult } from "../../commitGraphTypes";

interface Props {
    repos: BatchWorktreeRepo[];
    busy: boolean;
    result?: BatchWorktreeResult;
    submit: (branch: string, targets: BatchWorktreeRequest["targets"]) => void;
    close: () => void;
}

export function BatchWorktreeDialog({ repos, busy, result, submit, close }: Props) {
    const input = useRef<HTMLInputElement>(null);
    const [branch, setBranch] = useState("");
    const [selected, setSelected] = useState(() => new Set(repos.filter(repo => repo.branches.length).map(repo => repo.root)));
    const [bases, setBases] = useState(() => Object.fromEntries(repos.map(repo =>
        [repo.root, (repo.branches.find(b => b.isCurrent) ?? repo.branches.find(b => !b.isRemote) ?? repo.branches[0])?.name ?? ""])));
    const created = result?.created ?? {};
    const hasCreated = Object.keys(created).length > 0;
    const targets = repos.filter(repo => selected.has(repo.root) && !created[repo.root])
        .map(repo => ({ root: repo.root, base: bases[repo.root] }));
    const name = branch.trim();
    const action = hasCreated ? "Retry" : "Create";
    return <Modal isOpen onClose={busy ? () => {} : close} initialFocusRef={input} isCentered motionPreset="none" scrollBehavior="inside">
        <ModalOverlay />
        <ModalContent maxH="calc(100vh - 12px)" maxW="min(680px, 96vw)" my="6px" bg="var(--vscode-editor-background)" color="var(--vscode-editor-foreground)">
            <ModalHeader fontSize="sm" py={2}>New Worktrees</ModalHeader>
            <ModalBody fontSize="sm" px={4}>
                <label>New branch
                    <Input ref={input} value={branch} onChange={event => setBranch(event.target.value)} isDisabled={busy || hasCreated}
                        size="sm" placeholder="feat/drawing" mb={2} bg="var(--vscode-input-background)" />
                </label>
                {repos.map(repo => <Box key={repo.root} py={1} borderTop="1px solid var(--vscode-panel-border)">
                    <Box display="flex" alignItems="center" gap={3}>
                        <label style={{ flex: 1, overflowWrap: "anywhere" }}>
                            <input type="checkbox" checked={selected.has(repo.root)} disabled={busy || !!created[repo.root] || !repo.branches.length}
                                onChange={event => {
                                    const next = new Set(selected);
                                    if (event.target.checked) next.add(repo.root);
                                    else next.delete(repo.root);
                                    setSelected(next);
                                }} /> {repo.name}
                        </label>
                        {created[repo.root] ? <span>✓ Created</span> :
                            <Select aria-label={repo.name + " base branch"} size="sm" w="48%" value={bases[repo.root]}
                                isDisabled={busy || !selected.has(repo.root)} onChange={event => setBases({ ...bases, [repo.root]: event.target.value })}>
                                {!repo.branches.length && <option>No branches</option>}
                                {repo.branches.map(b => <option key={b.name + b.isRemote} value={b.name}>{b.name}</option>)}
                            </Select>}
                    </Box>
                    {selected.has(repo.root) && name && <Box fontSize="xs" color="var(--vscode-descriptionForeground)" overflowWrap="anywhere">
                        {created[repo.root] ?? repo.targetPrefix + sanitizeWorktreeNamePart(name)}
                    </Box>}
                    {selected.has(repo.root) && result?.errors[repo.root] && <Box role="alert" color="var(--vscode-errorForeground)">{result.errors[repo.root]}</Box>}
                </Box>)}
                {result?.message && <Box role="alert" color="var(--vscode-errorForeground)">{result.message}</Box>}
            </ModalBody>
            <ModalFooter gap={2} py={2}>
                <Button size="sm" variant="secondary" onClick={close} isDisabled={busy}>Close</Button>
                {hasCreated && <Button size="sm" variant="secondary" onClick={() => submit(name, [])} isDisabled={busy}>Open created workspace</Button>}
                {(!hasCreated || targets.length > 0) && <Button size="sm" variant="primary" onClick={() => submit(name, targets)}
                    isLoading={busy} isDisabled={!name || !targets.length || busy}>{action} {targets.length} {targets.length === 1 ? "worktree" : "worktrees"}</Button>}
            </ModalFooter>
        </ModalContent>
    </Modal>;
}
