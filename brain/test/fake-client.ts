// A fake of the few API calls an import makes, holding memories as the API does: a source ID
// with the same content changes nothing, and a forgotten one sent again with the same content
// changes nothing and stays forgotten. Other content is refused with `conflict`, unless it is
// sent with `replace` to a space that replaces: then it is the ID's next version, under a new
// memory ID, written before the version it replaces is forgotten.

import { createHash } from "node:crypto";
import type { Forget, ForgetRequest, Memory, MemoryList, WrittenMemory } from "@metaphorlabs/sdk";
import { MetaphorApiError } from "@metaphorlabs/sdk";
import type { BrainClient } from "../src/importer.ts";

export interface Kept {
  sourceId: string;
  content: string;
  id: string;
  forgotten: boolean;
  written: boolean;
  version: number;
}

/** The memory ID the fake gives a source ID's version. */
export const memoryIdOf = (sourceId: string, version = 1) =>
  createHash("sha256")
    .update(version === 1 ? sourceId : `${sourceId}\0${version}`)
    .digest("hex")
    .slice(0, 32);

const refusal = (
  status: number,
  code: string,
  details: { limit?: string; retryAfter?: number } = {},
) =>
  new MetaphorApiError(status, code, `Refused: ${code}.`, {
    retryAfter: details.retryAfter ?? null,
    freesAt: null,
    limit: details.limit ?? null,
    forget: null,
  });

export class FakeClient implements BrainClient {
  /** Each source ID's latest version. */
  readonly kept = new Map<string, Kept>();
  /** Versions a replace made older, kept forgotten. */
  readonly older: Kept[] = [];
  readonly calls: string[] = [];
  /** Whether the space replaces, as one with MEMORY_REPLACE on does. */
  replaces = false;
  /** Writes sent without `replace`. */
  sentWithoutReplace = 0;
  /** Forgets the fake takes before it answers `forgets-per-hour`. */
  forgetsLeft = Number.POSITIVE_INFINITY;
  /** Writes are left waiting, never written, while this is false. */
  writes = true;
  /** Memory IDs the space could not write, answered `not-saved`. */
  readonly dropped = new Set<string>();
  /** Answers each remember of a source ID with the error this gives it, if any. */
  failWhen: ((sourceId: string) => MetaphorApiError | null) | null = null;
  /** Source IDs whose memories the space could not write, answered `not-saved`. */
  dropWhen: ((sourceId: string) => boolean) | null = null;
  /** Answers the next remember with this, once. */
  failNext: MetaphorApiError | null = null;
  waiting = 0;
  mostWaiting = 0;
  /**
   * New memories the business keeps in a sliding minute, as the API's Free write rate does, or
   * null for none. Past it a remember keeps nothing and is refused `rate-limited` with `limit`
   * `writes-per-minute` and a Retry-After until the oldest place frees.
   */
  perMinute: number | null = null;
  /** The fake's clock, in milliseconds: moved on by the importer's sleeps in the tests. */
  now = 0;
  /** When each memory the rate let in was kept. */
  readonly keptAt: number[] = [];

  readonly source: string;

  constructor(source = "brain") {
    this.source = source;
  }

  live(): Kept[] {
    return [...this.kept.values()].filter((kept) => !kept.forgotten);
  }

  all(): Kept[] {
    return [...this.older, ...this.kept.values()];
  }

  async remember(input: {
    content: string;
    source?: { name: string; id: string };
    replace?: boolean;
  }): Promise<WrittenMemory> {
    const source = input.source;
    if (!source) throw new Error("The importer always names a source.");
    this.calls.push(`remember ${source.id}`);
    if (input.replace !== true) this.sentWithoutReplace++;
    const failure = this.failWhen?.(source.id);
    if (failure) throw failure;
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    if (source.name !== this.source) throw new Error(`Unexpected source ${source.name}`);
    const before = this.kept.get(source.id);
    if (before && before.content === input.content) return { id: before.id, status: "accepted" };
    if (before && !(input.replace && this.replaces)) throw refusal(409, "conflict");
    // The API refuses a new version while the latest is still waiting to be written.
    if (before && !before.written) throw refusal(503, "unavailable");
    if (this.perMinute !== null) {
      const inMinute = this.keptAt.filter((at) => at > this.now - 60_000);
      if (inMinute.length >= this.perMinute) {
        const frees = (inMinute[inMinute.length - this.perMinute] ?? this.now) + 60_000;
        const retryAfter = Math.max(1, Math.ceil((frees - this.now) / 1000));
        throw refusal(429, "rate-limited", { limit: "writes-per-minute", retryAfter });
      }
      this.keptAt.push(this.now);
    }
    const version = (before?.version ?? 0) + 1;
    const id = memoryIdOf(source.id, version);
    this.kept.set(source.id, {
      sourceId: source.id,
      content: input.content,
      id,
      forgotten: false,
      written: this.writes,
      version,
    });
    if (before) {
      this.older.push(before);
      // Forgotten once the new version is written: here, when it is read back written.
      if (this.writes) before.forgotten = true;
    }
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
    // A source names every version of its item.
    for (const kept of this.all()) {
      if (kept.sourceId === input.source.id) kept.forgotten = true;
    }
    return {
      id: "b7e04c2a9d3f18e6c5a0f29d4b81e7c3",
      state: "open",
      undo_until: "2027-03-02T09:30:00Z",
      erased_at: null,
    } as Forget;
  }

  /** Writes everything waiting, as the space would in time. */
  writeAll() {
    for (const kept of this.kept.values()) this.write(kept);
    this.waiting = 0;
  }

  private write(kept: Kept) {
    kept.written = true;
    for (const older of this.older) {
      if (older.sourceId === kept.sourceId && older.version < kept.version) older.forgotten = true;
    }
  }

  memories = {
    /** Written and live memories, two to a page, as the API lists them. */
    list: async (query: { after?: string; limit?: number } = {}): Promise<MemoryList> => {
      this.calls.push("list");
      const live = this.all().filter((kept) => !kept.forgotten && kept.written);
      const from = Number(query.after ?? 0);
      return {
        data: live.slice(from, from + 2).map(
          (kept) =>
            ({
              id: kept.id,
              content: kept.content,
              source: { name: this.source, id: kept.sourceId, url: null },
            }) as Memory,
        ),
        next: from + 2 < live.length ? String(from + 2) : null,
      };
    },
    waitUntilWritten: async (memoryId: string): Promise<Memory> => {
      this.calls.push(`read ${memoryId}`);
      if (this.dropped.has(memoryId)) throw refusal(404, "not-saved");
      const kept = this.all().find((each) => each.id === memoryId);
      if (kept && this.dropWhen?.(kept.sourceId)) throw refusal(404, "not-saved");
      if (!kept || kept.forgotten) throw refusal(404, "not-found");
      if (!kept.written) {
        // The space writes the oldest waiting memory when asked, as it would given time.
        this.write(kept);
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
