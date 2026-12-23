import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    LuCalendar, LuCheck, LuChevronDown, LuFile, LuFolder, LuGitBranch, LuSearch, LuStar, LuUser, LuX,
} from "react-icons/lu";
import type { Branch, HistoryFilters } from "../../../types";
import type { CommitGraphOutbound } from "../commitGraphTypes";
import { FILTER_CSS } from "./historyFilterStyles";

const presets = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "1y": "Last year" };
const icons = { branch: LuGitBranch, author: LuUser, date: LuCalendar, path: LuFolder };
type Kind = keyof typeof icons;

export interface HistoryFilterProps {
    branches: Branch[];
    branch: string | null;
    filters: HistoryFilters;
    authors?: string[];
    error?: string;
    send: (message: CommitGraphOutbound) => void;
}

export function HistoryFilterBar({ branches, branch, filters, authors, error, send }: HistoryFilterProps) {
    const [menu, setMenu] = useState<Kind>();
    const [position, setPosition] = useState<React.CSSProperties>({});
    const [query, setQuery] = useState("");
    const [custom, setCustom] = useState(false);
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [checked, setChecked] = useState<string[]>([]);
    const popup = useRef<HTMLDivElement>(null);
    const bar = useRef<HTMLDivElement>(null);
    const anchor = useRef<HTMLButtonElement | null>(null);
    const { authors: selected, date, path } = filters;
    const dates = typeof date === "object" ? date : undefined;
    const labels = {
        branch: branch || "All branches",
        author: selected === "me" ? "Me" : selected?.length === 1 ? selected[0].split(" <")[0]
            : selected?.length ? `${selected.length} authors` : "Author",
        date: typeof date === "string" ? presets[date] : dates ? `${dates.from || "…"} – ${dates.to || "…"}` : "Date",
        path: path || "Path",
    };
    const active = { branch, author: selected, date, path };
    const close = () => {
        setMenu(undefined);
        anchor.current?.focus({ preventScroll: true });
    };
    const apply = (change: HistoryFilters) => {
        close();
        send({ type: "filterHistory", filters: { ...filters, ...change } });
    };
    const chooseBranch = (name: string | null) => {
        close();
        send({ type: "filterBranch", branch: name });
    };
    const open = (kind: Kind, button: HTMLButtonElement) => {
        anchor.current = button;
        if (menu === kind) return close();
        setMenu(kind);
        setQuery(kind === "path" ? path ?? "" : "");
        setCustom(kind === "date" && Boolean(dates));
        setChecked(Array.isArray(selected) ? selected : []);
        setFrom(dates?.from ?? "");
        setTo(dates?.to ?? "");
        if (kind === "author") send({ type: "getHistoryAuthors" });
    };

    const clear = (kind: Kind) => {
        if (kind === "branch") chooseBranch(null);
        else apply({ [kind === "author" ? "authors" : kind]: undefined });
    };

    useLayoutEffect(() => {
        if (!menu) return;
        const place = () => {
            const rect = anchor.current!.getBoundingClientRect();
            const width = menu === "date" && !custom ? 184 : menu === "branch" ? 330 : 370;
            setPosition({
                width, top: rect.bottom + 4,
                left: Math.max(5, Math.min(rect.left, window.innerWidth - width - 6)),
                maxHeight: Math.min(360, window.innerHeight - rect.bottom - 10),
            });
        };
        place();
        window.addEventListener("resize", place);
        const observer = new ResizeObserver(place);
        observer.observe(bar.current!);
        return () => {
            window.removeEventListener("resize", place);
            observer.disconnect();
        };
    }, [menu, custom]);

    useEffect(() => {
        if (!menu) return;
        const outside = (event: MouseEvent) => {
            const node = event.target as Node;
            if (!popup.current?.contains(node) && !bar.current?.contains(node)) setMenu(undefined);
        };
        const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
        document.addEventListener("mousedown", outside);
        document.addEventListener("keydown", escape);
        return () => {
            document.removeEventListener("mousedown", outside);
            document.removeEventListener("keydown", escape);
        };
    }, [menu]);

    const needle = query.trim().toLowerCase();
    const matches = (text: string) => text.toLowerCase().includes(needle);
    const search = (placeholder: string) => (
        <label className="ig-log-search">
            <LuSearch size={14} />
            <input autoFocus aria-label={placeholder} placeholder={placeholder} value={query}
                onChange={event => setQuery(event.target.value)} />
        </label>
    );
    const option = (title: string, onClick: () => void, chosen = false, icon?: React.ReactNode) => (
        <button key={title} type="button" className="ig-log-option" aria-pressed={chosen} onClick={onClick} title={title}>
            {chosen ? <LuCheck size={14} /> : icon ?? <span style={{ width: 14 }} />}
            <span>{title}</span>
        </button>
    );
    const actions = (disabled: boolean, confirm: () => void) => (
        <div className="ig-log-actions">
            <button type="button" onClick={close}>Cancel</button>
            <button type="button" disabled={disabled} onClick={confirm}>Apply</button>
        </div>
    );
    function content() {
        switch (menu) {
            case "branch": {
                const head = branches.find(item => item.isCurrent);
                const list = branches.filter(item => matches(item.name));
                const favorite = (item: Branch) => /^(?:[^/]+\/)?(?:main|master)$/.test(item.name);
                const row = (item: Branch) => option(item.name, () => chooseBranch(item.name), item.name === branch,
                    favorite(item) ? <LuStar size={14} color="var(--vscode-charts-yellow)" /> : <LuGitBranch size={14} />);
                return <>
                    {search("Search branches")}
                    <div className="ig-log-items">
                        {!needle && option("All branches", () => chooseBranch(null), !branch)}
                        {!needle && head && option(`HEAD · ${head.name}`, () => chooseBranch(head.name), branch === head.name, <LuGitBranch size={14} />)}
                        {!needle && list.filter(favorite).map(row)}
                        {["Local", "Remote"].map((title, i) => {
                            const group = list.filter(item => item.isRemote === Boolean(i));
                            return group.length > 0 && <details key={title} open={Boolean(needle)}>
                                <summary>{title} · {group.length}</summary>{group.map(row)}
                            </details>;
                        })}
                        {!list.length && needle && <p>No matching branches</p>}
                    </div>
                    {option("Choose…", () => { close(); send({ type: "chooseBranchFilter" }); })}
                </>;
            }
            case "author": {
                const list = authors?.filter(matches);
                return <>
                    {search("Search name or email")}
                    <div className="ig-log-items">
                        {!custom && matches("Me") && option("Me", () => apply({ authors: "me" }), selected === "me", <LuUser size={14} />)}
                        {error ? <p>{error}</p> : !list ? <p>Loading authors…</p> : !list.length ? <p>No matching authors</p> :
                            list.map(name => option(name, () => {
                                if (!custom) return apply({ authors: [name] });
                                setChecked(checked.includes(name) ? checked.filter(item => item !== name) : [...checked, name]);
                            }, checked.includes(name)))}
                    </div>
                    {custom ? actions(!checked.length, () => apply({ authors: checked }))
                        : option("Select multiple…", () => setCustom(true))}
                </>;
            }
            case "date":
                if (!custom) return <>
                    {Object.entries(presets).map(([key, title]) =>
                        option(title, () => apply({ date: key as keyof typeof presets }), date === key))}
                    {option("Custom range…", () => setCustom(true))}
                </>;
                return <>
                    <div className="ig-log-dates">
                        <label>From<input autoFocus type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
                        <label>To<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
                    </div>
                    {from && to && from > to && <p>End date must be on or after start date.</p>}
                    {actions((!from && !to) || Boolean(from && to && from > to), () => apply({ date: { from, to } }))}
                    {option("Back to presets", () => setCustom(false))}
                </>;
            case "path": {
                const relative = query.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
                const invalid = !relative || /^(\/|[a-z]:\/)/i.test(relative) || relative.split("/").some(p => p === ".." || p === ".");
                return <>
                    {search("Repository-relative file or folder")}
                    {option("Choose file…", () => { close(); send({ type: "chooseHistoryPath", folder: false }); }, false, <LuFile size={14} />)}
                    {option("Choose folder…", () => { close(); send({ type: "chooseHistoryPath", folder: true }); }, false, <LuFolder size={14} />)}
                    {actions(invalid, () => apply({ path: relative }))}
                </>;
            }
        }
    }

    return <div ref={bar} className="ig-log-filters">
        <style>{FILTER_CSS}</style>
        {(Object.keys(icons) as Kind[]).map(kind => {
            const Icon = icons[kind];
            return <div key={kind} className="ig-log-chip" data-active={Boolean(active[kind])}>
                <button type="button" aria-label={`Filter commits by ${kind}`} aria-expanded={menu === kind}
                    title={`Filter commits by ${kind}: ${labels[kind]}`} onClick={e => open(kind, e.currentTarget)}>
                    <Icon size={14} /><span>{labels[kind]}</span><LuChevronDown size={12} />
                </button>
                {active[kind] && <button type="button" aria-label={`Clear ${kind} filter`} title={`Clear ${kind} filter`}
                    onClick={() => clear(kind)}>
                    <LuX size={13} />
                </button>}
            </div>;
        })}
        {menu && createPortal(
            <div key={menu} ref={popup} role="dialog" aria-label={`Filter by ${menu}`}
                className="intelligit-menu-surface ig-log-popup intelligit-compact-scrollbar"
                style={position}
                onKeyDown={e => {
                    const node = e.target as HTMLElement;
                    if (node.matches('input[type="date"]')) return;
                    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
                        .filter(button => !button.closest("details:not([open])"));
                    if (e.key === "Enter" && node.tagName === "INPUT") {
                        e.preventDefault();
                        if (menu === "path") e.currentTarget.querySelector<HTMLButtonElement>(".ig-log-actions button:last-child")?.click();
                        else e.currentTarget.querySelector<HTMLButtonElement>(".ig-log-items button")?.click();
                    }
                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                        e.preventDefault();
                        const i = buttons.indexOf(node as HTMLButtonElement);
                        buttons[e.key === "ArrowDown" ? i + 1 : i - 1]?.focus();
                    }
                }}>
                {content()}
                {menu !== "branch" && active[menu] && option(`Clear ${menu} filter`, () => clear(menu), false, <LuX size={14} />)}
            </div>, document.body)}
    </div>;
}
