import { deleteDoc, doc, onSnapshot, setDoc } from "firebase/firestore";
import { firestore } from "./firebase-app.js";
import { encode, decode } from "../shared/remote-codec.js";
import { randomId } from "./uuid.js";

/**
 * The relayed half of the transport: a command written, a result listened
 * for, both against a *machine other than the one that served this page*.
 * The direct half - `fetch`/`WebSocket` in `api.ts` - never touches this
 * file, and this file never touches a session's HTTP verbs; it only carries
 * whatever `api.ts` hands it there and back. See "The seam" in the design.
 */

export interface RemoteResult {
  status: number;
  contentType: string;
  text: string;
}

/**
 * How long the phone waits for a machine to answer before saying it did not.
 * A daemon on its push listener (`firestore-listen.ts`) answers in well under
 * a second. This stays sized for the polling fallback the daemon drops to
 * when that stream is down: an idle daemon notices a new viewer on its 60s
 * presence poll, then runs commands on its 2s tick (see `bridge.ts`).
 * Anything past this is a daemon that is not listening at all.
 */
export const COMMAND_TIMEOUT_MS = 90_000;

/**
 * One request-and-reply over Firestore: write `commands/{id}`, listen for
 * `results/{id}`, delete the result once read - the phone's half of "both
 * documents are then deleted" (the daemon deletes the command; see
 * `command-runner.ts`).
 */
export function sendCommand(
  uid: string, machineId: string, method: string, path: string, body: unknown,
): Promise<RemoteResult> {
  const database = firestore();
  const id = randomId();
  const commandRef = doc(database, `users/${uid}/machines/${machineId}/commands/${id}`);
  const resultRef = doc(database, `users/${uid}/machines/${machineId}/results/${id}`);

  return new Promise<RemoteResult>((resolve, reject) => {
    const deadline = setTimeout(() => {
      unsubscribe();
      // Withdrawn rather than left waiting: the developer is about to be told
      // this failed, so a daemon that wakes later must not quietly do it.
      void deleteDoc(commandRef).catch(() => {});
      reject(new Error(`this machine did not answer in ${COMMAND_TIMEOUT_MS / 1000}s - is its daemon running with remote on?`));
    }, COMMAND_TIMEOUT_MS);

    const unsubscribe = onSnapshot(resultRef, (snapshot) => {
      if (!snapshot.exists()) return;
      const data = snapshot.data() as { status: number; contentType: string; body: string };
      clearTimeout(deadline);
      unsubscribe();
      void deleteDoc(resultRef).catch(() => {
        // Nothing the caller needs to know - an orphaned result is cleaned
        // up by the daemon after a few minutes, and by `bench remote off`.
      });
      resolve({ status: Number(data.status), contentType: String(data.contentType), text: decode(data.body) });
    }, (error) => { clearTimeout(deadline); unsubscribe(); reject(error); });

    void setDoc(commandRef, {
      method,
      path,
      body: body === undefined ? "" : encode(body),
      at: Date.now(),
    }).catch((error: unknown) => { clearTimeout(deadline); unsubscribe(); reject(error); });
  });
}
