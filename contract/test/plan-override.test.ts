// The operator's plan override requests (POST /ops/plan-override and /ops/plan-override-end,
// docs/admin.md#overrides): what the contract takes and refuses before the api reads anything.
import { describe, expect, it } from "vitest";
import {
  EndPlanOverride,
  PLAN_OVERRIDE_MOST,
  PLAN_OVERRIDE_REASON_MAX,
  SetPlanOverride,
} from "../src/index.ts";

const ID = "3f0c9a52-7d1e-4b6a-9c3d-2e8f1a6b5c4d";
const OTHER = "9b2e7c41-0a5d-4f3e-8b6c-1d2e3f4a5b6c";

const set = (over: Record<string, unknown> = {}) => ({
  tenant_id: "acme",
  jurisdiction: "eu",
  override_id: ID,
  replaces: null,
  hosted_tokens: 1_000_000,
  ends_on: "2027-01-31",
  reason: "Our own business, held at Free until billing goes live",
  ...over,
});

describe("SetPlanOverride", () => {
  it("takes an override that raises one limit, or several", () => {
    expect(SetPlanOverride.safeParse(set()).success).toBe(true);
    expect(
      SetPlanOverride.safeParse(
        set({ own_key_tokens: 30_000_000, writes_per_minute: 120, replaces: OTHER }),
      ).success,
    ).toBe(true);
    const { hosted_tokens: _hosted, ...ownOnly } = set({ own_key_tokens: 6_000_000 });
    expect(SetPlanOverride.safeParse(ownOnly).success).toBe(true);
  });

  it("refuses one that raises nothing", () => {
    const { hosted_tokens: _hosted, ...none } = set();
    expect(SetPlanOverride.safeParse(none).success).toBe(false);
  });

  it.each([
    ["zero", 0],
    ["a negative number", -1],
    ["a fraction", 1.5],
    ["a string", "1000000"],
    ["null, as a stand-in for unlimited", null],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["past the most", PLAN_OVERRIDE_MOST.hosted_tokens + 1],
  ])("refuses hosted tokens that are %s", (_what, value) => {
    expect(SetPlanOverride.safeParse(set({ hosted_tokens: value })).success).toBe(false);
  });

  it("takes each limit up to its most, and no further", () => {
    for (const [field, most] of Object.entries(PLAN_OVERRIDE_MOST)) {
      expect(SetPlanOverride.safeParse(set({ [field]: most })).success, field).toBe(true);
      expect(SetPlanOverride.safeParse(set({ [field]: most + 1 })).success, field).toBe(false);
    }
  });

  it("refuses a field nobody defined, so a misspelt one changes nothing by being ignored", () => {
    expect(SetPlanOverride.safeParse(set({ hosted_token: 5 })).success).toBe(false);
    expect(SetPlanOverride.safeParse(set({ unlimited: true })).success).toBe(false);
  });

  it.each(["2027-1-31", "2027-13-01", "31/01/2027", "2027-01-31T00:00:00Z", ""])(
    "refuses an end day of no form: %j",
    (day) => {
      expect(SetPlanOverride.safeParse(set({ ends_on: day })).success).toBe(false);
    },
  );

  it("needs an end day and a reason", () => {
    const { ends_on: _end, ...noEnd } = set();
    const { reason: _reason, ...noReason } = set();
    expect(SetPlanOverride.safeParse(noEnd).success).toBe(false);
    expect(SetPlanOverride.safeParse(noReason).success).toBe(false);
    expect(SetPlanOverride.safeParse(set({ reason: "" })).success).toBe(false);
    expect(
      SetPlanOverride.safeParse(set({ reason: "x".repeat(PLAN_OVERRIDE_REASON_MAX + 1) })).success,
    ).toBe(false);
  });

  it.each([
    ["an at sign", "Asked by ops@example.com"],
    ["a full-width at sign", "Asked by ops＠example.com"],
    ["a new line", "Our own business\nuntil billing"],
    ["a space before it", " Our own business"],
    ["a space after it", "Our own business "],
    ["spaces alone", "   "],
    ["a no-break space", "Our\u00a0own business"],
  ])("refuses a reason with %s, one line the trail keeps for good", (_what, reason) => {
    expect(SetPlanOverride.safeParse(set({ reason })).success).toBe(false);
    expect(
      EndPlanOverride.safeParse({ tenant_id: "acme", jurisdiction: "eu", override_id: ID, reason })
        .success,
    ).toBe(false);
  });

  it("takes a reason of the most characters, counted as characters", () => {
    expect(
      SetPlanOverride.safeParse(set({ reason: "é".repeat(PLAN_OVERRIDE_REASON_MAX) })).success,
    ).toBe(true);
  });

  it("needs its own ID and what it replaces, each a version 4 UUID", () => {
    expect(SetPlanOverride.safeParse(set({ override_id: "1" })).success).toBe(false);
    expect(SetPlanOverride.safeParse(set({ replaces: "none" })).success).toBe(false);
    const { replaces: _replaces, ...unsaid } = set();
    expect(SetPlanOverride.safeParse(unsaid).success).toBe(false);
  });

  it("refuses a jurisdiction with no keys bucket", () => {
    expect(SetPlanOverride.safeParse(set({ jurisdiction: "apac" })).success).toBe(false);
  });
});

describe("EndPlanOverride", () => {
  const end = { tenant_id: "acme", jurisdiction: "eu", override_id: ID, reason: "Billing is live" };

  it("takes the override's ID and a reason", () => {
    expect(EndPlanOverride.safeParse(end).success).toBe(true);
  });

  it("refuses anything else", () => {
    expect(EndPlanOverride.safeParse({ ...end, hosted_tokens: 1 }).success).toBe(false);
    expect(EndPlanOverride.safeParse({ ...end, reason: "" }).success).toBe(false);
    expect(EndPlanOverride.safeParse({ ...end, override_id: "latest" }).success).toBe(false);
  });
});
