import { afterEach, describe, expect, it, vi } from "vitest";

// Every read names its owner in the query, so it does not depend on the database policy alone.
const query = vi.hoisted(() => vi.fn<(sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }>>(async () => ({ rows: [] })));
vi.mock("server-only", () => ({}));
vi.mock("../src/lib/sync/db", () => ({ withPrincipal: async (_principal: string, work: (client: unknown) => Promise<unknown>) => work({ query }) }));

import { pullEncounters, pullTemplates } from "../src/lib/sync/store";

afterEach(() => { query.mockClear(); });

describe("sync store reads", () => {
  it.each([["encounters", pullEncounters], ["templates", pullTemplates]] as const)("asks only for the caller's own %s", async (_name, pull) => {
    await pull("user-a");
    const [sql, values] = query.mock.calls[0];
    expect(sql).toContain("where user_id = $1");
    expect(values?.[0]).toBe("user-a");
  });
});
