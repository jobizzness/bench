/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from "vitest";
import { groupRows, hitIn, rowMatches } from "../src/client/find.js";
import { row } from "./helpers/cockpit.js";

const one = row({ label: "cs-manager", project: "/w/anda", detail: "Edit src/inbox/router.ts" });

describe("matching what was typed", () => {
  it("finds by project, by name and by what they are doing", () => {
    for (const query of ["anda", "manager", "INBOX", "  cs "]) expect(rowMatches(one, query)).toBe(true);
    expect(rowMatches(one, "realpeep")).toBe(false);
  });
  it("wants every word, wherever each one lands", () => {
    expect(rowMatches(one, "anda inbox")).toBe(true);
    expect(rowMatches(one, "anda billing")).toBe(false);
  });
  it("does not care how a name was punctuated", () => {
    for (const query of ["csmanager", "cs manager", "cs-man", "cs_manager"]) expect(rowMatches(one, query)).toBe(true);
  });
  it("marks the part of the name that matched, and nothing when it was elsewhere", () => {
    expect(hitIn("cs-manager", "man")).toEqual([3, 6]);
    expect(hitIn("cs-manager", "inbox")).toBeNull();
  });
});

describe("the order projects are in", () => {
  const rows = [
    row({ id: "1", project: "/w/realpeep", label: "banda" }), row({ id: "2", project: "/w/Zed", label: "x" }),
    row({ id: "3", project: "/w/anda", label: "x" }), row({ id: "4", project: "/w/realpeep", label: "y" }),
  ];
  it("is by name, whatever order the machines reported in", () => {
    expect(groupRows(rows).map(([p]) => p)).toEqual(["/w/anda", "/w/realpeep", "/w/Zed"]);
    expect(groupRows([...rows].reverse()).map(([p]) => p)).toEqual(["/w/anda", "/w/realpeep", "/w/Zed"]);
  });
  it("puts the project that was named first when somebody is looking", () => {
    expect(groupRows([row({ id: "5", project: "/w/aaa", label: "panda" }), ...rows], "anda")[0][0]).toBe("/w/anda");
  });
  it("sinks a folded project below the open ones, each half still by name (#220)", () => {
    expect(groupRows(rows, "", new Set(["/w/anda"])).map(([p]) => p)).toEqual(["/w/realpeep", "/w/Zed", "/w/anda"]);
    expect(groupRows(rows, "", new Set(["/w/Zed", "/w/anda"])).map(([p]) => p)).toEqual(["/w/realpeep", "/w/anda", "/w/Zed"]);
  });
  it("is plain name order when everything or nothing is folded", () => {
    const all = new Set(["/w/anda", "/w/realpeep", "/w/Zed"]);
    expect(groupRows(rows, "", all).map(([p]) => p)).toEqual(["/w/anda", "/w/realpeep", "/w/Zed"]);
    expect(groupRows(rows, "", new Set()).map(([p]) => p)).toEqual(["/w/anda", "/w/realpeep", "/w/Zed"]);
  });
});
