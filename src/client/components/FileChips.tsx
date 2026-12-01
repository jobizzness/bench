import type { FileRef } from "../../shared/types.js";

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Files attached to a message, each a link to its copy in Firebase Storage.
 * Images show as a thumbnail; anything else as its name and size. */
export function FileChips({ files }: { files: FileRef[] }) {
  return (
    <div className="entry-files">
      {files.map((file) => (
        <a key={file.url} className="entry-file" href={file.url} target="_blank" rel="noreferrer" title={file.name}>
          {file.contentType.startsWith("image/")
            ? <img src={file.url} alt={file.name} loading="lazy" />
            : <span className="entry-file-icon" aria-hidden="true">▤</span>}
          <span className="entry-file-name">{file.name}</span>
          <span className="entry-file-size">{size(file.size)}</span>
        </a>
      ))}
    </div>
  );
}
