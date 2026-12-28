import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One message taken from another machine. */
export interface Accepted {
  at: number;
  /** The sending machine. */
  machine: string;
  /** The tab here that took it. */
  tab: string;
  messageId: string;
}

const KEPT_MS = 60 * 60_000;

/**
 * The messages other machines got through in the last hour (#238): what the
 * hourly limits are counted from and repeats are recognised by. On disk, so a
 * restart - which another machine can ask for - forgets neither.
 *
 * Read and written synchronously: a limit checked, then awaited, then
 * recorded would let messages arriving together all pass.
 */
export class PeerLog {
  private readonly path: string;
  private entries: Accepted[] = [];

  constructor(private readonly home: string, private readonly now: () => number) {
    this.path = join(home, "peer-inbox.json");
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (Array.isArray(parsed)) this.entries = parsed as Accepted[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        process.stderr.write(`bench: could not read ${this.path}, so the hourly message limits start over: ${String(error)}\n`);
      }
    }
  }

  lastHour(): Accepted[] {
    this.entries = this.entries.filter((entry) => this.now() - entry.at < KEPT_MS);
    return this.entries;
  }

  /** Never throws: the message is already delivered by the time it is noted. */
  add(entry: Omit<Accepted, "at">): void {
    this.entries = [...this.lastHour(), { at: this.now(), ...entry }];
    try {
      mkdirSync(this.home, { recursive: true });
      writeFileSync(`${this.path}.tmp`, JSON.stringify(this.entries));
      renameSync(`${this.path}.tmp`, this.path);
    } catch (error) {
      process.stderr.write(`bench: could not write ${this.path}: ${String(error)}\n`);
    }
  }
}
