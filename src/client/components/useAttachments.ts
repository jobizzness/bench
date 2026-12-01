import { useState } from "react";
import { tap } from "../haptics.js";
import type { Attachment, FileRef } from "../../shared/types.js";
import { canUpload, MAX_UPLOAD_COUNT, uploadFile } from "../storage-upload.js";

/** A file on its way to Firebase Storage, or there. */
export interface Upload {
  id: string;
  name: string;
  /** 0-1 while uploading. */
  progress: number;
  /** Set once it is up: what the message carries. */
  ref?: FileRef;
  /** A local preview for images, so the chip shows what was attached. */
  preview?: string;
}

export function useAttachments(sessionId: string | null = null) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [error, setError] = useState<string | null>(null);

  /**
   * Signed in, every file - any kind, up to 25 MB - goes to Firebase Storage
   * and the message carries its link; the daemon fetches it for the
   * specialist (files.ts). Not signed in, the old way: images only, inline.
   */
  const upload = (list: File[]) => {
    if (!sessionId) { setError("Pick a specialist first"); return; }
    if (uploads.length + list.length > MAX_UPLOAD_COUNT) {
      setError(`At most ${MAX_UPLOAD_COUNT} files per message`);
      return;
    }
    for (const file of list) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      setUploads((current) => [...current, { id, name: file.name, progress: 0, preview }]);
      uploadFile(file, sessionId, (progress) => {
        setUploads((current) => current.map((u) => (u.id === id ? { ...u, progress } : u)));
      }).then((ref) => {
        setUploads((current) => current.map((u) => (u.id === id ? { ...u, progress: 1, ref } : u)));
      }, (err: unknown) => {
        setUploads((current) => current.filter((u) => u.id !== id));
        setError(`${file.name}: ${err instanceof Error ? err.message : "upload failed"}`);
      });
    }
    tap();
  };

  const addFiles = async (files: FileList | File[]) => {
    setError(null);
    const list = Array.from(files);
    if (canUpload()) { upload(list); return; }
    // No guest attachments: a cockpit not signed in to Bench attaches
    // nothing at all, not even images straight to this machine.
    setError("Sign in to Bench to attach files.");
    return;
  };

  const removeAttachment = (index: number) => {
    setError(null);
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const removeUpload = (id: string) => {
    setError(null);
    setUploads((current) => current.filter((u) => u.id !== id));
  };

  const clearAttachments = () => {
    setError(null);
    setAttachments([]);
    setUploads([]);
  };

  /** Puts a set of already-processed attachments back, no re-reading or
   * re-scaling involved - but only into a box nobody has since attached
   * something new to. For one caller: a send that cleared these
   * optimistically and then failed - nothing typed or attached is lost
   * (#86), the same precedent #60 set for a failed decision answer, unless
   * the developer has already moved on to a new draft, in which case
   * putting a stale one back over it would be worse than the failure.
   * Reads the live count through the updater rather than whatever
   * `attachments` closed over at call time, since this runs from inside a
   * `catch` after an await - the same reason `App.tsx`'s `submit` does not
   * just re-check `attachments.length` directly. Not for new files, which
   * still want `addFiles`. */
  const restoreIfEmpty = (images: Attachment[], restoredUploads: Upload[] = []) => {
    setError(null);
    setAttachments((current) => (current.length === 0 ? images : current));
    setUploads((current) => (current.length === 0 ? restoredUploads : current));
  };

  /** The links ready to send, and whether any file is still on its way. */
  const files: FileRef[] = uploads.flatMap((u) => (u.ref ? [u.ref] : []));
  const uploading = uploads.some((u) => !u.ref);

  return {
    attachments,
    uploads,
    files,
    uploading,
    removeUpload,
    error,
    setError,
    addFiles,
    removeAttachment,
    clearAttachments,
    restoreIfEmpty,
  };
}
