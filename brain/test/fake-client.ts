// A fake of the few API calls an import makes, holding memories as the API does: a source ID
// with the same content changes nothing, with other content is refused with `conflict`, and a
// forgotten one sent again with the same content changes nothing and stays forgotten.

import { createHash } from "node:crypto";
import type { Forget, ForgetRequest, Memory, WrittenMemory } from "@metaphorlabs/sdk";
import { MetaphorApiError } from "@metaphorlabs/sdk";
import type { BrainClient } from "../src/importer.ts";

export interface Kept {
  sourceId: string;
  content: string;
  id: string;
  forgotten: boolean;
  written: boolean;
}

/** The memory ID the fake gives a source ID. */
export const memoryIdOf = (sourceId: string) =>
  createHash("sha256").update(sourceId).digest("hex").slice(0, 32);

const refusal = (status: number, code: string, details: { limit?: string } = {}) =>
  new MetaphorApiError(status, code, `Refused: ${code}.`, {
    retryAfter: null,
    freesAt: null,
    limit: details.limit ?? null,
    forget: null,
  });

export class FakeClient implements BrainClient {
  readonly kept = new Map<string, Kept>();
  readonly calls: string[] = [];
  /** Forgets the fake takes before it answers `forgets-per-hour`. */
  forgetsLeft = Number.POSITIVE_INFINITY;
  /** Writes are left waiting, never written, while this is false. */
  writes = true;
  /** Memory IDs the space could not write, answered `not-saved`. */
  readonly dropped = new Set<string>();
  /** Answers the next remember with this, once. */
  failNext: MetaphorApiError | null = null;
  waiting = 0;
  mostWaiting = 0;

  readonly source: string;

  constructor(source = "brain") {
    this.source = source;
  }

  live(): Kept[] {
    return [...this.kept.values()].filter((kept) => !kept.forgotten);
  }

  async remember(input: {
    content: string;
    source?: { name: string; id: string };
  }): Promise<WrittenMemory> {
    const source = input.source;
    if (!source) throw new Error("The importer always names a source.");
    this.calls.push(`remember ${source.id}`);
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    if (source.name !== this.source) throw new Error(`Unexpected source ${source.name}`);
    const before = this.kept.get(source.id);
    if (before) {
      if (before.content !== input.content) throw refusal(409, "conflict");
      return { id: before.id, status: "accepted" };
    }
    const id = memoryIdOf(source.id);
    this.kept.set(source.id, {
      sourceId: source.id,
      content: input.content,
      id,
      forgotten: false,
      written: this.writes,
    });
    if (!this.writes) {
      this.waiting++;
      this.mostWaiting = Math.max(this.mostWaiting, this.waiting);
    }
    return { id, status: "accepted" };
  }

  async forget(input: ForgetRequest): Promise<Forget> {
    if (!("source" in input)) throw new Error("The importer forgets by source.");
    this.calls.push(`forget ${input.source.id}`);
    if (this.forgetsLeft <= 0) throw refusal(429, "rate-limited", { limit: "forgets-per-hour" });
    this.forgetsLeft--;
    const kept = this.kept.get(input.source.id);
    if (kept) kept.forgotten = true;
    return {
      id: "b7e04c2a9d3f18e6c5a0f29d4b81e7c3",
      state: "open",
      undo_until: "2027-03-02T09:30:00Z",
      erased_at: null,
    } as Forget;
  }

  /** Writes everything waiting, as the space would in time. */
  writeAll() {
    for (const kept of this.kept.values()) kept.written = true;
    this.waiting = 0;
  }

  memories = {
    waitUntilWritten: async (memoryId: string): Promise<Memory> => {
      this.calls.push(`read ${memoryId}`);
      if (this.dropped.has(memoryId)) throw refusal(404, "not-saved");
      const kept = [...this.kept.values()].find((each) => each.id === memoryId);
      if (!kept || kept.forgotten) throw refusal(404, "not-found");
      if (!kept.written) {
        // The space writes the oldest waiting memory when asked, as it would given time.
        kept.written = true;
        this.waiting--;
      }
      return {
        id: kept.id,
        content: kept.content,
        source: { name: this.source, id: kept.sourceId, url: null },
      } as Memory;
    },
  };
}
