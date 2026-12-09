import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname, resolve, sep } from "node:path";
import { artifactPage } from "./artifact-page.js";
import { safeName, type StorageAuth } from "./files.js";

/**
 * `bench publish <file>`: put a file somewhere the developer can open - or
 * hand on - from any device, and get its link back.
 *
 * Deliberately apart from attachments. Those are private (storage.rules, and
 * stripDownloadToken removes the link Firebase mints). This is the one place
 * a link is the point: the file goes to users/<uid>/shared/, keeps the
 * download token Firebase mints on upload, and the link that token makes
 * opens it for anyone who has it - unguessable, not listed anywhere, and gone
 * when the bucket's 30-day rule deletes the file.
 */

const BUCKET = "bench-cockpit.firebasestorage.app";
export const MAX_PUBLISH_BYTES = 25 * 1024 * 1024;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".csv": "text/csv; charset=utf-8",
  ".json": "application/json", ".zip": "application/zip", ".mp4": "video/mp4",
};

export function contentTypeFor(name: string): string {
  return TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
}

/**
 * What to upload for a path. A report or answer page is a fragment the
 * cockpit frames - published on its own it would be unstyled text - so it
 * goes up as the same complete page the cockpit shows.
 */
export async function readForPublish(
  path: string, reportDirs: string[],
): Promise<{ bytes: Buffer; name: string; contentType: string }> {
  const full = resolve(path);
  const info = await stat(full);
  if (!info.isFile()) throw new Error(`${path} is not a file`);
  if (info.size > MAX_PUBLISH_BYTES) throw new Error(`${path} is over 25 MB`);

  const isArtifact = /^(report|reply)\.html$/.test(basename(full))
    && reportDirs.some((dir) => full.startsWith(resolve(dir) + sep));
  if (isArtifact) {
    const page = artifactPage(await readFile(full, "utf8"));
    return { bytes: Buffer.from(page, "utf8"), name: basename(full), contentType: "text/html; charset=utf-8" };
  }
  return { bytes: await readFile(full), name: basename(full), contentType: contentTypeFor(full) };
}

/** Uploads as the developer and returns the shareable link. */
export async function publishBytes(
  file: { bytes: Buffer; name: string; contentType: string },
  auth: StorageAuth,
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string; path: string }> {
  const path = `users/${auth.uid}/shared/${randomUUID()}/${safeName(file.name)}`;
  const res = await fetchImpl(
    `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(path)}`,
    { method: "POST", headers: { Authorization: `Firebase ${auth.idToken}`, "Content-Type": file.contentType }, body: new Uint8Array(file.bytes) },
  );
  if (!res.ok) throw new Error(`Storage refused the upload (${res.status})`);
  const meta = await res.json() as { downloadTokens?: string };
  const token = (meta.downloadTokens ?? "").split(",")[0];
  if (!token) throw new Error("Storage returned no download token");
  return {
    path,
    url: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=${token}`,
  };
}
