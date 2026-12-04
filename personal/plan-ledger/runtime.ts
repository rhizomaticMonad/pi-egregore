/**
 * The narrow interface tools and review need from the extension's session state.
 * Kept in its own module so `tools.ts` and `review.ts` don't import `index.ts`.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { PlanSessionState } from "./state.ts";
import type { PlanState } from "./ledger.ts";

export interface ModelApplication {
	ok: boolean;
	switched?: string;
	error?: string;
	deferred?: boolean;
}

export interface PlanRuntime {
	state(): PlanSessionState;
	setState(next: PlanSessionState): void;
	/** Persist the session entry (cheap) and refresh derived state on disk if a doc exists. */
	save(): Promise<void>;
	doc(): Promise<string | null>;
	requireDoc(): Promise<string>;
	/** Return the document, creating a shell (using the hint as title/goal) when none exists. */
	ensureDoc(titleHint?: string): Promise<string>;
	/** Write the document and persist the session entry. */
	writeDoc(md: string): Promise<void>;
	/** Move the active document to a new path (slug rename), then repoint session state. */
	moveDoc(to: string): Promise<void>;
	/**
	 * Read-modify-write under a per-path lock. `transform` always receives the
	 * current on-disk text, so parallel tool calls cannot drop each other's
	 * entries. Returns the value the transform produced alongside the new text.
	 */
	mutateDoc<T>(transform: (md: string) => { doc: string; value: T }): Promise<{ value: T; doc: string }>;
	planState(): PlanState | null;
	now(): string;
	models(): { plan?: string; implement?: string };
	/** Refresh footer status + progress widget. */
	refreshUi(ctx?: Pick<ExtensionContext, "ui">): void;
	/** Announce an input-owning plan surface to other extensions. */
	interaction?(active: boolean): void;

	/** Activate plan mode: tool set, plan model, status. */
	enterPlanMode(ctx: Pick<ExtensionContext, "ui" | "isIdle">): Promise<void>;
	/** Leave plan mode: restore tools and (optionally) the pre-plan model. */
	exitPlanMode(ctx?: Pick<ExtensionContext, "ui">, options?: { restoreModel?: boolean }): void;
	/** Resolve and switch to a model spec, deferring to the turn boundary when streaming. */
	applyModel(ctx: Pick<ExtensionContext, "isIdle">, spec: string | null, reason: string): Promise<ModelApplication>;

	/** Ask index.ts to open the review screen at the end of the run. */
	flagReview(): void;
	/** A plan was proposed: the silent-turn counter starts over. */
	resetNudge(): void;
	takeReviewFlag(): boolean;
}

export function nowIso(): string {
	return new Date().toISOString();
}
