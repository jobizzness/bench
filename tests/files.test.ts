import { describe, it, expect } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchFiles, filesNote, readFiles, safeName, STORAGE_PREFIX, MAX_FILE_BYTES } from "../src/daemon/files.js";

const url = (name: string) => `${STORAGE_PREFIX}users%2Fu%2Fattachments%2F${name}?alt=media&token=t`;
const ref = (name: string, contentType = "application/pdf", size = 10) => ({ name, url: url(name), size, contentType });

describe("reading a message's files", () => {
  it("accepts links into Bench's bucket", () => {
    expect(readFiles([ref("spec.pdf")])).toEqual([ref("spec.pdf")]);
    expect(readFiles(undefined)).toEqual([]);
  });

  it("refuses a link anywhere else - the daemon must not fetch arbitrary URLs", () => {
    expect(readFiles([{ ...ref("x"), url: "http://169.254.169.254/latest/meta-data" }])).toBeNull();
    expect(readFiles([{ ...ref("x"), url: "https://firebasestorage.googleapis.com/v0/b/someone-else/o/x" }])).toBeNull();
  });

  it("refuses too many or too big", () => {
    expect(readFiles(Array.from({ length: 11 }, (_, i) => ref(`f${i}`)))).toBeNull();
    expect(readFiles([ref("big", "video/mp4", MAX_FILE_BYTES + 1)])).toBeNull();
  });

  it("never lets a name climb out of the folder", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName(".hidden")).toBe("hidden");
    expect(safeName("report (final).pdf")).toBe("report (final).pdf");
  });
});

describe("fetching them", () => {
  it("saves each file, passes images on as images, and names both in the note", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-files-"));
    const png = Buffer.from("89504e47", "hex");
    const fetchImpl = (async (u: string) => new Response(u.includes("shot.png") ? png : "%PDF")) as unknown as typeof fetch;
    const { fetched, images } = await fetchFiles([ref("spec.pdf"), ref("shot.png", "image/png", 4)], dir, fetchImpl);

    expect(await readFile(fetched[0].path!, "utf8")).toBe("%PDF");
    expect(fetched[0].path).toMatch(/files\/[a-z0-9]+-spec\.pdf$/);
    expect(images).toEqual([{ mediaType: "image/png", data: png.toString("base64") }]);
    const note = filesNote(fetched);
    expect(note).toContain(`spec.pdf (1 KB) - saved at ${fetched[0].path}`);
    expect(note).toContain(`link: ${url("spec.pdf")}`);
  });

  it("retries once, then hands the agent the link instead of failing the message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bench-files-"));
    let calls = 0;
    const fetchImpl = (async () => { calls++; throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const { fetched } = await fetchFiles([ref("spec.pdf")], dir, fetchImpl);
    expect(calls).toBe(2);
    expect(fetched[0].path).toBeNull();
    expect(filesNote(fetched)).toContain("could not be downloaded here (fetch failed); fetch it yourself");
  });
});
