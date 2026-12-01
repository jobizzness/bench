import { describe, it, expect } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchFiles, filesNote, objectUrl, readFiles, safeName, MAX_FILE_BYTES } from "../src/daemon/files.js";

const UID = "u1";
const path = (name: string, uid = UID) => `users/${uid}/attachments/tab/r/${name}`;
const ref = (name: string, contentType = "application/pdf", size = 10, uid = UID) => ({ name, path: path(name, uid), size, contentType });
const auth = { uid: UID, idToken: "id-tok" };

describe("reading a message's files", () => {
  it("accepts attachment paths", () => {
    expect(readFiles([ref("spec.pdf")])).toEqual([ref("spec.pdf")]);
    expect(readFiles(undefined)).toEqual([]);
  });

  it("refuses links and anything outside attachments - files are never fetched from an arbitrary address", () => {
    expect(readFiles([{ ...ref("x"), path: "https://example.com/x" }])).toBeNull();
    expect(readFiles([{ ...ref("x"), path: "users/u1/other/x" }])).toBeNull();
    expect(readFiles([{ ...ref("x"), path: "users/u1/attachments/../../x" }])).toBeNull();
  });

  it("refuses too many or too big", () => {
    expect(readFiles(Array.from({ length: 11 }, (_, i) => ref(`f${i}`)))).toBeNull();
    expect(readFiles([ref("big", "video/mp4", MAX_FILE_BYTES + 1)])).toBeNull();
  });

  it("never lets a name climb out of the folder", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName(".hidden")).toBe("hidden");
  });
});

describe("fetching them", () => {
  it("downloads signed in as the developer, saves each, passes images on, and gives no link", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-files-"));
    const png = Buffer.from("89504e47", "hex");
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fetchImpl = (async (u: string, init?: RequestInit) => {
      seen.push({ url: u, auth: new Headers(init?.headers).get("authorization") });
      return new Response(u.includes("shot.png") ? png : "%PDF");
    }) as unknown as typeof fetch;
    const { fetched, images } = await fetchFiles([ref("spec.pdf"), ref("shot.png", "image/png", 4)], dir, auth, fetchImpl);

    expect(seen[0]).toEqual({ url: objectUrl(path("spec.pdf")), auth: "Firebase id-tok" });
    expect(await readFile(fetched[0].path!, "utf8")).toBe("%PDF");
    expect(images).toEqual([{ mediaType: "image/png", data: png.toString("base64") }]);
    const note = filesNote(fetched);
    expect(note).toContain(`spec.pdf (1 KB) - saved at ${fetched[0].path}`);
    expect(note).not.toMatch(/https?:\/\//);
  });

  it("will not fetch another account's files, even if a message names them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-files-"));
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response("x"); }) as unknown as typeof fetch;
    const { fetched } = await fetchFiles([ref("theirs.pdf", "application/pdf", 10, "someone-else")], dir, auth, fetchImpl);
    expect(calls).toBe(0);
    expect(fetched[0]).toMatchObject({ path: null, error: "not in this account's files" });
  });

  it("with remote off, says it cannot sign in rather than failing the message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-files-"));
    const { fetched } = await fetchFiles([ref("spec.pdf")], dir, null);
    expect(fetched[0].path).toBeNull();
    expect(filesNote(fetched)).toContain("remote is off on this machine");
  });

  it("retries once, then tells the agent to ask again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-files-"));
    let calls = 0;
    const fetchImpl = (async () => { calls++; throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const { fetched } = await fetchFiles([ref("spec.pdf")], dir, auth, fetchImpl);
    expect(calls).toBe(2);
    expect(filesNote(fetched)).toContain("could not be downloaded (fetch failed). Ask the developer to attach it again.");
  });
});
