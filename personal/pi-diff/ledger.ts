// The workbench activity ledger: one ordered record of what changed and who
// changed it. It is a projection held by the open surface — not a second state
// store and not an undo stack. Git owns undo; Pi owns the conversation; this is
// the readable record that tells the person what just happened.

export type LedgerActor = "agent" | "you" | "git" | "checkpoint";

export interface LedgerEvent {
  at: number;
  actor: LedgerActor;
  verb: string;
  target: string;
  detail?: string;
  status?: "ok" | "error";
}

const MAX_EVENTS = 400;

export class Ledger {
  private readonly events: LedgerEvent[] = [];

  add(event: LedgerEvent): void {
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  all(): readonly LedgerEvent[] {
    return this.events;
  }

  last(): LedgerEvent | undefined {
    return this.events[this.events.length - 1];
  }

  /** Newest first, which is how the drawer reads. */
  newestFirst(): LedgerEvent[] {
    return [...this.events].reverse();
  }
}

/** `14:02`, local time, fixed width. */
export function ledgerTime(at: number, date = new Date(at)): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** One readable line for the collapsed footer. */
export function ledgerLine(event: LedgerEvent): string {
  const detail = event.detail ? ` · ${event.detail}` : "";
  return `${ledgerTime(event.at)} ${event.actor} ${event.verb} ${event.target}${detail}`;
}
