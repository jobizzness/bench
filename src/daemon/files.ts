import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ACCEPTED_MEDIA_TYPES, MAX_IMAGE_BYTES } from "./attachments.js";
import type { Attachment, FileRef } from "../shared/types.js";

/**
 * Files attached through Firebase Storage, scoped to their owner. The cockpit
 * uploads them under users/<uid>/attachments/ and the message carries only
 * the object's path - never a shareable token link. The daemon downloads each
 * as the developer (their ID token, through storage.rules) into the
 * specialist's own folder, and only from the folder of the account it is
 * signed in as. Images also go to the model as images, as before.
 */

const BUCKET = "bench-cockpit.firebasestorage.app";
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILE_COUNT = 10;

export interface FetchedFile { ref: FileRef; path: string | null; error?: string }
export interface StorageAuth { uid: string; idToken: string }

/** The `files` field of a message, checked: attachment paths only, within
 * the limits. Whose folder they are in is checked at fetch time, against the
 * account the daemon is signed in as. */
export function readFiles(raw: unknown): FileRef[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_FILE_COUNT) return null;
  const files: FileRef[] = [];
  for (const item of raw) {
    const f = item as Partial<FileRef> | null;
    if (!f || typeof f.path !== "string" || !/^users\/[^/]+\/attachments\/[^?#]+$/.test(f.path) || f.path.includes("..")) return null;
    if (typeof f.name !== "string" || f.name.trim() === "") return null;
    const size = Number(f.size);
    if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) return null;
    files.push({ name: f.name.slice(0, 200), path: f.path, size, contentType: String(f.contentType ?? "application/octet-stream").slice(0, 100) });
  }
  return files;
}

/** A file name safe to put on disk: no directories, nothing hidden. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.replace(/[^\w.\- ()]+/g, "_").replace(/^\.+/, "").trim();
  return cleaned === "" ? "file" : cleaned.slice(0, 120);
}

export function objectUrl(path: string): string {
  return `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media`;
}

/**
 * Fetches every file into `<reportsDir>/files/`, signed in as the developer,
 * with one retry - this machine's path out drops now and then. A file that
 * cannot be fetched is reported to the agent, not fatal to the message.
 */
export async function fetchFiles(
  files: FileRef[], reportsDir: string, auth: StorageAuth | null, fetchImpl: typeof fetch = fetch,
): Promise<{ fetched: FetchedFile[]; images: Attachment[] }> {
  const fetched: FetchedFile[] = [];
  const images: Attachment[] = [];
  if (files.length === 0) return { fetched, images };
  const dir = join(reportsDir, "files");
  await mkdir(dir, { recursive: true });

  for (const ref of files) {
    if (!auth) { fetched.push({ ref, path: null, error: "remote is off on this machine, so it cannot sign in to Storage" }); continue; }
    if (!ref.path.startsWith(`users/${auth.uid}/attachments/`)) {
      fetched.push({ ref, path: null, error: "not in this account's files" });
      continue;
    }
    let bytes: Buffer | null = null;
    let error = "";
    for (let attempt = 0; attempt < 2 && bytes === null; attempt++) {
      try {
        const res = await fetchImpl(objectUrl(ref.path), { headers: { Authorization: `Firebase ${auth.idToken}` } });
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
 * copy. No link: the files are the developer's, not something to hand on. */
export function filesNote(fetched: FetchedFile[]): string {
  if (fetched.length === 0) return "";
  const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const lines = fetched.map(({ ref, path, error }) => (path
    ? `- ${ref.name} (${kb(ref.size)}) - saved at ${path}`
    : `- ${ref.name} (${kb(ref.size)}) - could not be downloaded (${error}). Ask the developer to attach it again.`));
  return `[attached files]\n${lines.join("\n")}`;
}
