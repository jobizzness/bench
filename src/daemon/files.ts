import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ACCEPTED_MEDIA_TYPES, MAX_IMAGE_BYTES } from "./attachments.js";
import type { Attachment, FileRef } from "../shared/types.js";

/**
 * Files attached through Firebase Storage. The cockpit uploads them and sends
 * only their links; the daemon fetches each into the specialist's own folder,
 * so the agent works from a local copy rather than having to download a link
 * it might not. Images also go to the model as images, as before.
 */

/** Only Bench's own bucket. A link anywhere else is refused: otherwise the
 * daemon would fetch any URL a message named, from inside this machine. */
export const STORAGE_PREFIX = "https://firebasestorage.googleapis.com/v0/b/bench-cockpit.firebasestorage.app/o/";
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILE_COUNT = 10;

export interface FetchedFile { ref: FileRef; path: string | null; error?: string }

/** The `files` field of a message, checked. Null when it is not a list of
 * links into Bench's bucket within the limits. */
export function readFiles(raw: unknown): FileRef[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_FILE_COUNT) return null;
  const files: FileRef[] = [];
  for (const item of raw) {
    const f = item as Partial<FileRef> | null;
    if (!f || typeof f.url !== "string" || !f.url.startsWith(STORAGE_PREFIX)) return null;
    if (typeof f.name !== "string" || f.name.trim() === "") return null;
    const size = Number(f.size);
    if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) return null;
    files.push({ name: f.name.slice(0, 200), url: f.url, size, contentType: String(f.contentType ?? "application/octet-stream").slice(0, 100) });
  }
  return files;
}

/** A file name safe to put on disk: no directories, nothing hidden. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.replace(/[^\w.\- ()]+/g, "_").replace(/^\.+/, "").trim();
  return cleaned === "" ? "file" : cleaned.slice(0, 120);
}

/**
 * Fetches every file into `<reportsDir>/files/`, once each with one retry -
 * this machine's path out drops now and then. A file that cannot be fetched
 * is reported, not fatal: the agent still gets its link.
 */
export async function fetchFiles(
  files: FileRef[], reportsDir: string, fetchImpl: typeof fetch = fetch,
): Promise<{ fetched: FetchedFile[]; images: Attachment[] }> {
  const fetched: FetchedFile[] = [];
  const images: Attachment[] = [];
  if (files.length === 0) return { fetched, images };
  const dir = join(reportsDir, "files");
  await mkdir(dir, { recursive: true });

  for (const ref of files) {
    let bytes: Buffer | null = null;
    let error = "";
    for (let attempt = 0; attempt < 2 && bytes === null; attempt++) {
      try {
        const res = await fetchImpl(ref.url);
        if (!res.ok) { error = `download failed (${res.status})`; continue; }
        const body = Buffer.from(await res.arrayBuffer());
        if (body.length > MAX_FILE_BYTES) { error = "larger than 25 MB"; break; }
        bytes = body;
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
    }
    if (bytes === null) { fetched.push({ ref, path: null, error }); continue; }

    const path = join(dir, `${Date.now().toString(36)}-${safeName(ref.name)}`);
    await writeFile(path, bytes);
    fetched.push({ ref, path });
    if (ACCEPTED_MEDIA_TYPES.includes(ref.contentType) && bytes.length <= MAX_IMAGE_BYTES) {
      images.push({ mediaType: ref.contentType, data: bytes.toString("base64") });
    }
  }
  return { fetched, images };
}

/** The lines the agent reads under the message, naming each file's local
 * copy and its link. */
export function filesNote(fetched: FetchedFile[]): string {
  if (fetched.length === 0) return "";
  const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const lines = fetched.map(({ ref, path, error }) => (path
    ? `- ${ref.name} (${kb(ref.size)}) - saved at ${path}\n  link: ${ref.url}`
    : `- ${ref.name} (${kb(ref.size)}) - could not be downloaded here (${error}); fetch it yourself:\n  link: ${ref.url}`));
  return `[attached files]\n${lines.join("\n")}`;
}
