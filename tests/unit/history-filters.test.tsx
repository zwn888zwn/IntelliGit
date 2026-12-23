// @vitest-environment jsdom
import React, { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { HistoryFilterBar } from "../../src/webviews/react/commit-list/HistoryFilters";
import type { HistoryFilters } from "../../src/types";
import { initReactDomTestEnvironment, mount } from "./utils/reactDomTestUtils";

initReactDomTestEnvironment();

const authors = ["Alex <alex@example.org>", "王小明 <wang@example.org>"];
function setup(filters: HistoryFilters = {}) {
    const send = vi.fn();
    const branches = ["main", "origin/topic"].map((name, i) =>
        ({ name, isCurrent: i === 0, isRemote: i === 1, hash: "abcdef", ahead: 0, behind: 0 }));
    mount(<HistoryFilterBar branches={branches} branch={null} authors={authors} filters={filters} send={send} />);
    return send;
}
function button(text: string) {
    return Array.from(document.querySelectorAll("button")).find(item =>
        (item.getAttribute("aria-label") || item.textContent) === text)!;
}
function click(text: string) {
    act(() => button(text).click());
}
function input(value: string, index = 0) {
    const field = document.querySelectorAll("input")[index];
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

describe("commit history filters", () => {
    it("searches remote refs and selects HEAD without a checkout", () => {
        const send = setup();
        click("Filter commits by branch");
        input("TOPIC");
        click("origin/topic");
        expect(send).toHaveBeenLastCalledWith({ type: "filterBranch", branch: "origin/topic" });
        click("Filter commits by branch");
        click("HEAD · main");
        expect(send).toHaveBeenLastCalledWith({ type: "filterBranch", branch: "main" });
    });

    it("loads authors on demand and keeps selections across email searches", () => {
        const send = setup({ path: "lib" });
        expect(send).not.toHaveBeenCalled();
        click("Filter commits by author");
        expect(send).toHaveBeenCalledWith({ type: "getHistoryAuthors" });
        click("Select multiple…");
        click(authors[0]);
        input("wang@");
        expect(button(authors[0])).toBeUndefined();
        click(authors[1]);
        click("Apply");
        expect(send).toHaveBeenLastCalledWith({ type: "filterHistory", filters: { path: "lib", authors } });
        click("Filter commits by author");
        click("Me");
        expect(send).toHaveBeenLastCalledWith({ type: "filterHistory", filters: { path: "lib", authors: "me" } });
    });

    it("rejects reversed dates, allows a one-sided range and clears one filter at a time", () => {
        const send = setup({ authors: "me", date: "7d" });
        click("Filter commits by date");
        click("Custom range…");
        input("2026-12-23");
        input("2026-12-20", 1);
        expect(button("Apply").disabled).toBe(true);
        input("", 1);
        click("Apply");
        expect(send).toHaveBeenLastCalledWith({ type: "filterHistory",
            filters: { authors: "me", date: { from: "2026-12-23", to: "" } } });
        click("Clear date filter");
        expect(send).toHaveBeenLastCalledWith({ type: "filterHistory", filters: { authors: "me" } });
        click("Filter commits by date");
        click("Last 24 hours");
        expect(send).toHaveBeenLastCalledWith({ type: "filterHistory", filters: { authors: "me", date: "24h" } });
    });

    it("accepts relative paths only, with cancel leaving all filters intact", () => {
        const send = setup({ date: "30d" });
        click("Filter commits by path");
        input("../outside");
        expect(button("Apply").disabled).toBe(true);
        input("C:\\outside");
        expect(button("Apply").disabled).toBe(true);
        click("Cancel");
        expect(send).not.toHaveBeenCalled();
        click("Filter commits by path");
        input("src/api handler.go");
        click("Apply");
        expect(send).toHaveBeenLastCalledWith({ type: "filterHistory",
            filters: { date: "30d", path: "src/api handler.go" } });
    });
});
