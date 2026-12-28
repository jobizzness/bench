import type { FirestoreClient } from "./firestore-rest.js";

/** How long an answer waits to be collected. Every asker gives up well
 * before this. */
export const RESULT_TTL_MS = 5 * 60_000;

/**
 * Answers this daemon has written that the asker may never delete, because it
 * died or lost its connection first (#241).
 */
export class UncollectedResults {
  private readonly written = new Map<string, number>();

  constructor(private readonly client: FirestoreClient, private readonly now: () => number) {}

  add(path: string): void {
    this.written.set(path, this.now());
  }

  /** Take on whatever is already in `collection`, left by a daemon before
   * this one. Its age is unknown, so it gets the full time from now. */
  async adopt(collection: string): Promise<void> {
    for (const { id } of await this.client.list(collection)) {
      const path = `${collection}/${id}`;
      if (!this.written.has(path)) this.add(path);
    }
  }

  /** Delete the ones that have waited long enough. A delete that fails is
   * kept for the next call. */
  async sweep(): Promise<void> {
    const due = [...this.written].filter(([, at]) => this.now() - at >= RESULT_TTL_MS);
    await Promise.all(due.map(async ([path]) => {
      await this.client.remove(path);
      this.written.delete(path);
    }));
  }
}
