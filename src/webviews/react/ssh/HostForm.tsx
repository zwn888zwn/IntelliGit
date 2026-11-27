import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { getVsCodeApi } from "../shared/vscodeApi";
import type { HostFields } from "../../../services/ssh/hostCredentials";
import "./hostForm.css";

const api = getVsCodeApi<{ type: "ready" | "cancel" | "save"; fields?: HostFields }>();
function HostForm() {
    const [fields, set] = useState<HostFields>();
    const [groups, setGroups] = useState<string[]>([]);
    const [editing, setEditing] = useState(false);
    const [saved, setSaved] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        const receive = ({ data }: MessageEvent) => {
            if (data.type === "init") {
                set(data.fields);
                setGroups(data.groups);
                setEditing(data.editing);
                setSaved(data.saved);
            } else if (data.type === "error") {
                setBusy(false);
                setError(data.text);
            }
        };
        window.addEventListener("message", receive);
        api.postMessage({ type: "ready" });
        return () => window.removeEventListener("message", receive);
    }, []);
    if (!fields) return null;
    const field = (key: keyof HostFields, value: string) => {
        set({ ...fields, [key]: value });
        setError("");
    };
    return (
        <main>
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    setBusy(true);
                    api.postMessage({ type: "save", fields });
                }}
            >
                <h1>{editing ? "编辑 SSH 主机" : "添加 SSH 主机"}</h1>
                <fieldset disabled={busy}>
                    <label>
                        主机地址
                        <input
                            autoFocus
                            required
                            value={fields.target}
                            placeholder="user@host:port"
                            onChange={(e) => field("target", e.target.value)}
                            onBlur={() => {
                                if (!editing && !fields.name) {
                                    const candidate = fields.target
                                        .trim()
                                        .replace(/^ssh\s+/, "")
                                        .split("@")
                                        .pop()
                                        ?.split(":")[0];
                                    if (
                                        candidate &&
                                        /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(candidate)
                                    )
                                        field("name", candidate);
                                }
                            }}
                        />
                    </label>
                    <div className="pair">
                        <label>
                            主机别名
                            <input
                                required
                                value={fields.name}
                                onChange={(e) => field("name", e.target.value)}
                            />
                        </label>
                        <label>
                            分组
                            <input
                                list="groups"
                                value={fields.group}
                                onChange={(e) => field("group", e.target.value)}
                            />
                        </label>
                    </div>
                    <datalist id="groups">
                        {groups.map((g) => (
                            <option key={g} value={g} />
                        ))}
                    </datalist>
                    <label>
                        认证方式
                        <select value={fields.auth} onChange={(e) => field("auth", e.target.value)}>
                            <option value="system">系统 OpenSSH（密钥 / agent）</option>
                            <option value="password">登录密码</option>
                        </select>
                    </label>
                    {fields.auth === "password" && (
                        <>
                            <label>
                                密码保存方式
                                <select
                                    value={fields.storage}
                                    onChange={(e) => field("storage", e.target.value)}
                                >
                                    <option value="ask">连接时输入</option>
                                    <option value="local">保存在本机</option>
                                    <option value="sync">加密同步到其他电脑</option>
                                </select>
                            </label>
                            {fields.storage !== "ask" && (
                                <label>
                                    登录密码
                                    <input
                                        type="password"
                                        autoComplete="new-password"
                                        maxLength={8192}
                                        placeholder={
                                            saved ? "留空沿用已有密码" : "输入服务器登录密码"
                                        }
                                        value={fields.password}
                                        onChange={(e) => field("password", e.target.value)}
                                    />
                                </label>
                            )}
                            {fields.storage === "sync" && (
                                <p>其他电脑首次使用时需要输入同步口令。</p>
                            )}
                        </>
                    )}
                    {error && <p role="alert">{error}</p>}
                    <footer>
                        <button type="submit">{busy ? "正在保存…" : "保存"}</button>
                        <button
                            className="secondary"
                            type="button"
                            onClick={() => api.postMessage({ type: "cancel" })}
                        >
                            取消
                        </button>
                    </footer>
                </fieldset>
            </form>
        </main>
    );
}
createRoot(document.getElementById("root")!).render(<HostForm />);
