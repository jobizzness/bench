import { getAuth } from "firebase/auth";
import { getDownloadURL, getStorage, ref, uploadBytesResumable } from "firebase/storage";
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
 * rules only you can write past (storage.rules), and returns its download
 * link - which the daemon fetches into the specialist's folder.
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
      () => { void getDownloadURL(target).then((url) => resolve({ name: file.name, url, size: file.size, contentType }), reject); });
  });
}
