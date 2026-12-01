import { getAuth } from "firebase/auth";
import { getBlob, getStorage, ref, uploadBytesResumable } from "firebase/storage";
import { firebaseApp } from "./firebase-app.js";
import { randomId } from "./uuid.js";
import type { FileRef } from "../shared/types.js";

/** Bench's bucket. The daemon only fetches links into this one (files.ts). */
const BUCKET = "gs://bench-cockpit.firebasestorage.app";
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_COUNT = 10;

/** Whether this page can upload at all: Storage writes are signed in as you. */
export function canUpload(): boolean {
  return getAuth(firebaseApp()).currentUser !== null;
}

/**
 * Uploads one file to users/<you>/attachments/<tab>/<random>/<name>, under
 * rules only you can write past (storage.rules), and returns its path - which
 * the daemon downloads, signed in as you, into the specialist's folder.
 */
export function uploadFile(file: File, sessionId: string, onProgress: (fraction: number) => void): Promise<FileRef> {
  const uid = getAuth(firebaseApp()).currentUser?.uid;
  if (!uid) return Promise.reject(new Error("sign in to attach files"));
  if (file.size > MAX_UPLOAD_BYTES) return Promise.reject(new Error(`${file.name} is over 25 MB`));
  const name = file.name.replace(/[\\/]/g, "_") || "file";
  const contentType = file.type || "application/octet-stream";
  const target = ref(getStorage(firebaseApp(), BUCKET), `users/${uid}/attachments/${sessionId}/${randomId()}/${name}`);
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(target, file, { contentType });
    task.on("state_changed",
      (snap) => onProgress(snap.totalBytes ? snap.bytesTransferred / snap.totalBytes : 0),
      reject,
      // No download link is ever asked for: a link carries a token anyone
      // holding it can use. The path is all a message carries; reads are
      // signed in, through storage.rules.
      () => resolve({ name: file.name, path: target.fullPath, size: file.size, contentType }));
  });
}

/** One of your attached files, read signed in as you. Null when signed out,
 * or when it is not yours to read. */
export async function readFile(path: string): Promise<Blob | null> {
  if (!canUpload()) return null;
  try {
    return await getBlob(ref(getStorage(firebaseApp(), BUCKET), path));
  } catch {
    return null;
  }
}
