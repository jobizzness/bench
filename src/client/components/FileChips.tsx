import { useEffect, useState } from "react";
import type { FileRef } from "../../shared/types.js";
import { readFile } from "../storage-upload.js";

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * Files attached to a message. They are yours alone: each is read from
 * Storage signed in as you (storage.rules), never through a shareable link -
 * so a signed-out cockpit shows the name and size and nothing more.
 */
export function FileChips({ files }: { files: FileRef[] }) {
  return (
    <div className="entry-files">
      {files.map((file) => <FileChip key={file.path ?? file.url} file={file} />)}
    </div>
  );
}

function FileChip({ file }: { file: FileRef }) {
  const isImage = file.contentType.startsWith("image/");
  const [thumb, setThumb] = useState<string | null>(null);

  useEffect(() => {
    if (!isImage || !file.path) return;
    let url: string | null = null;
    let live = true;
    void readFile(file.path).then((blob) => {
      if (!live || !blob) return;
      url = URL.createObjectURL(blob);
      setThumb(url);
    });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [file.path, isImage]);

  const open = async () => {
    // Opened first, filled in once the bytes arrive: a window opened after
    // an await is a popup the browser blocks.
    const target = window.open("", "_blank");
    const blob = file.path ? await readFile(file.path) : null;
    if (!blob) { target?.close(); return; }
    const url = URL.createObjectURL(blob);
    if (target) target.location.href = url; else window.location.href = url;
  };

  return (
    <button type="button" className="entry-file" title={file.name} onClick={() => { void open(); }}>
      {isImage && thumb
        ? <img src={thumb} alt={file.name} />
        : <span className="entry-file-icon" aria-hidden="true">▤</span>}
      <span className="entry-file-name">{file.name}</span>
      <span className="entry-file-size">{size(file.size)}</span>
    </button>
  );
}
