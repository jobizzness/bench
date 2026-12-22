import { useRef, useState, type ReactNode } from "react";
import type { RosterRow } from "../../shared/types.js";
import { elapsedSince, phoneActivity, projectName } from "../format.js";
import { useHiddenProjects } from "../hidden.js";
import { waitingKey, wantsAttention } from "../waiting.js";
import { Ask } from "./Ask.js";
import { useBenchActions, useBenchState } from "./context.js";
import { useTick } from "./useTick.js";
import type { Waiting } from "./useQueue.js";
import { WorkingMark } from "./WorkingMark.js";

const BROKEN = new Set(["crashed", "provisioning_failed"]);
const BUSY = new Set(["working", "provisioning"]);

/** Idle is the group you came here least for, and the one that grows. */
const IDLE = 6;

/**
 * Where Bench opens: what needs you, answered here, and under it what
 * everybody else is doing.
 *
 * The roster is grouped by project because that is how you find somebody.
 * This is grouped by what you would do about them, which is the other
 * question, and the one you arrive with.
 */
export function Now({ items, isRead, onReport, onAnswered, onNew }: {
  /** Waiting reports with their decisions, as far as they have arrived. */
  items: Waiting[];
  isRead: (row: RosterRow) => boolean;
  onReport: (item: Waiting) => void;
  onAnswered: (row: RosterRow) => void;
  onNew: () => void;
}) {
  const { rows, live, justAnswered } = useBenchState();
  const { select } = useBenchActions();
  const hidden = useHiddenProjects();
  const [picked, setPicked] = useState<string | null>(null);
  const [allIdle, setAllIdle] = useState(false);

  const settled = (row: RosterRow) => justAnswered.has(waitingKey(row));
  const wants = rows.filter((row) => wantsAttention(row) && !settled(row));
  const decisions = new Map(items.map((item) => [waitingKey(item.row), item]));
  const asks = wants.map((row): Waiting | null =>
    row.status === "awaiting_dispatch" ? { row, decision: null } : decisions.get(waitingKey(row)) ?? null);

  // Hidden projects are only hidden from a list you scan. Somebody in one who
  // wants you, or has broken, is still said - see hidden.ts.
  const rest = rows.filter((row) => !wants.includes(row));
  const broken = rest.filter((row) => BROKEN.has(row.status));
  const shown = rest.filter((row) => !hidden.has(row.project) && !BROKEN.has(row.status));
  const busy = shown.filter((row) => BUSY.has(row.status) || (settled(row) && row.status === "awaiting_decision"));
  const idle = shown.filter((row) => !busy.includes(row));

  // The open card stays open until it is answered or another is picked. The
  // list is in roster order, so somebody new can land above the one you are
  // reading - and "whichever is first" would then hand the number you were
  // about to press to a different specialist.
  const lastOpen = useRef<string | null>(null);
  const stillWants = (id: string | null) => wants.some((row) => row.id === id);
  const openId = stillWants(picked) ? picked : stillWants(lastOpen.current) ? lastOpen.current : wants[0]?.id ?? null;
  lastOpen.current = openId;

  if (rows.length === 0) {
    return (
      <section id="now">
        <div className="page">
          <h2 className="page-title">{live === null ? "Finding your specialists" : "No specialists yet"}</h2>
          <p className="page-note">Give one a job and it will tell you here when it needs a decision.</p>
          <button type="button" className="ask-send" onClick={onNew}>New specialist</button>
        </div>
      </section>
    );
  }

  return (
    <section id="now">
      <div className="page">
        <h2 className="page-title" key={wants.length}>
          {wants.length === 0
            ? "You are all caught up"
            : wants.length === 1 ? "1 specialist needs you" : `${wants.length} specialists need you`}
        </h2>
        <p className="page-note">
          {wants.length === 0
            ? "The next question will open here."
            : <><kbd>↵</kbd> opens the report, then a number picks an answer and <kbd>↵</kbd> sends it.</>}
        </p>

        {wants.length > 0 && (
          <ol id="asks">
            {wants.map((row, index) => {
              const item = asks[index];
              return item === null
                ? <li key={waitingKey(row)} className="ask skeleton ask-loading" aria-label={`Fetching what ${row.label} wants`} />
                : (
                  <Ask
                    key={waitingKey(row)}
                    item={item}
                    open={row.id === openId}
                    read={isRead(row)}
                    onOpen={() => setPicked(row.id)}
                    onReport={() => onReport(item)}
                    onSpecialist={() => select(row.id)}
                    onAnswered={() => onAnswered(row)}
                  />
                );
            })}
          </ol>
        )}

        {broken.length > 0 && (
          <Group name="Stopped" tone="broken">
            {broken.map((row) => <Line key={row.id} row={row} onOpen={() => select(row.id)}>{row.detail}</Line>)}
          </Group>
        )}
        {busy.length > 0 && (
          <Group name="Working" tone="busy" mark={<WorkingMark />}>
            {busy.map((row) => (
              <Line key={row.id} row={row} onOpen={() => select(row.id)}>
                {row.status === "awaiting_decision" ? "Reading your answer" : phoneActivity(row.detail)}
                {row.startedAt && <Elapsed since={row.startedAt} />}
              </Line>
            ))}
          </Group>
        )}
        {idle.length > 0 && (
          <Group name="Nothing needed" tone="idle">
            {(allIdle ? idle : idle.slice(0, IDLE)).map((row) => (
              <Line key={row.id} row={row} onOpen={() => select(row.id)}>{row.detail}</Line>
            ))}
            {!allIdle && idle.length > IDLE && (
              <li><button type="button" className="now-more" onClick={() => setAllIdle(true)}>{idle.length - IDLE} more</button></li>
            )}
          </Group>
        )}
      </div>
    </section>
  );
}

function Group({ name, tone, mark, children }: {
  name: string; tone: "broken" | "busy" | "idle"; mark?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="now-group" data-tone={tone}>
      <h3>{mark}{name}</h3>
      <ul>{children}</ul>
    </section>
  );
}

function Line({ row, onOpen, children }: { row: RosterRow; onOpen: () => void; children: ReactNode }) {
  return (
    <li>
      <button type="button" className="now-line" onClick={onOpen}>
        <span className="now-name">{row.label}</span>
        <span className="now-detail">{children}</span>
        <span className="now-project">{projectName(row.project)}</span>
      </button>
    </li>
  );
}

/** Its own component so the clock re-renders one word, not the page. */
function Elapsed({ since }: { since: string }) {
  useTick(1000);
  return <span className="now-elapsed">{elapsedSince(since)}</span>;
}
