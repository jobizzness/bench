import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentTypeFor, publishBytes, readForPublish } from "../src/daemon/publish.js";
import { isLoopbackOnlyPath } from "../src/daemon/loopback-only.js";

describe("what bench publish uploads", () => {
  it("sends a report up as the full styled page, not the bare fragment", async () => {
    const reports = await mkdtemp(join(tmpdir(), "bench-pub-"));
    await mkdir(join(reports, "3"));
    await writeFile(join(reports, "3", "report.html"), "<p data-bench=\"verdict\"><strong>Ready.</strong></p>");
    const file = await readForPublish(join(reports, "3", "report.html"), [reports]);
    const page = file.bytes.toString("utf8");
    expect(file.contentType).toBe("text/html; charset=utf-8");
    expect(page).toMatch(/^<!doctype html>/i);
    expect(page).toContain("<strong>Ready.</strong>");
    expect(page).toContain("<style");
  });

  it("sends any other file as it is, typed by its extension", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-pub-"));
    await writeFile(join(dir, "notes.pdf"), "%PDF-1.7");
    const file = await readForPublish(join(dir, "notes.pdf"), []);
    expect(file.bytes.toString()).toBe("%PDF-1.7");
    expect(file.contentType).toBe("application/pdf");
    expect(contentTypeFor("x.unknown")).toBe("application/octet-stream");
  });

  it("refuses a folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-pub-"));
    await expect(readForPublish(dir, [])).rejects.toThrow(/not a file/);
  });
});

describe("the link it hands back", () => {
  it("is the developer's own shared folder, uploaded signed in as them, opened by its token", async () => {
    let seen: { url: string; auth: string | null; type: string | null } | null = null;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      seen = { url, auth: h.get("authorization"), type: h.get("content-type") };
      return new Response(JSON.stringify({ downloadTokens: "tok-1" }));
    }) as unknown as typeof fetch;
    const { url, path } = await publishBytes(
      { bytes: Buffer.from("hi"), name: "../report.html", contentType: "text/html; charset=utf-8" },
      { uid: "u1", idToken: "id" }, fetchImpl,
    );
    expect(path).toMatch(/^users\/u1\/shared\/[0-9a-f-]{36}\/report\.html$/);
    expect(seen!.auth).toBe("Firebase id");
    expect(seen!.type).toBe("text/html; charset=utf-8");
    expect(url).toBe(`https://firebasestorage.googleapis.com/v0/b/bench-cockpit.firebasestorage.app/o/${encodeURIComponent(path)}?alt=media&token=tok-1`);
  });

  it("says so when Storage refuses", async () => {
    const fetchImpl = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    await expect(publishBytes({ bytes: Buffer.from("x"), name: "x", contentType: "text/plain" }, { uid: "u", idToken: "t" }, fetchImpl))
      .rejects.toThrow(/refused the upload \(403\)/);
  });

  it("can only be asked for from this machine, never through the web relay", () => {
    expect(isLoopbackOnlyPath("/api/publish")).toBe(true);
  });
});
