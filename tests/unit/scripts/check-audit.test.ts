import { describe, it, expect } from "vitest";
import { evaluate } from "../../../scripts/ci/check-audit.mjs";

const BRACES = "GHSA-vfj7-8cjw-p6xm";
const TODAY  = "2026-10-15";

const report = {
  vulnerabilities: {
    braces:     { via: [{ name: "braces", url: `https://github.com/advisories/${BRACES}` }] },
    micromatch: { via: ["braces"] },
  },
};
const NO_PROD  = { vulnerabilities: {} };
const accepted = { [BRACES]: { package: "braces", reason: "dev-only", review_by: "2026-12-01" } };

describe("check-audit evaluate", () => {
  it("accepts a listed advisory before its review date", () => {
    const r = evaluate(report, NO_PROD, accepted, TODAY);
    expect(r.accepted).toEqual([`${BRACES} (braces, review_by 2026-12-01)`]);
    expect([...r.unlisted, ...r.expired, ...r.invalid, ...r.stale, ...r.unscoped]).toEqual([]);
  });

  it("fails an advisory that is not listed", () => {
    expect(evaluate(report, NO_PROD, {}, TODAY).unlisted).toEqual([`${BRACES} (braces)`]);
  });

  it("fails a listed advisory once its review date has passed", () => {
    const r = evaluate(report, NO_PROD, accepted, "2026-12-02");
    expect(r.expired).toHaveLength(1);
    expect(r.accepted).toEqual([]);
  });

  it("rejects an exception without a reason, or with a review date beyond 90 days", () => {
    expect(evaluate(report, NO_PROD, { [BRACES]: { review_by: "2026-12-01" } }, TODAY).invalid).toEqual([BRACES]);
    expect(evaluate(report, NO_PROD, { [BRACES]: { reason: "x", review_by: "2027-06-01" } }, TODAY).invalid).toEqual([BRACES]);
    expect(evaluate(report, NO_PROD, { [BRACES]: { reason: "x" } }, TODAY).invalid).toEqual([BRACES]);
  });

  it("flags an exception that no longer matches any advisory", () => {
    expect(evaluate({ vulnerabilities: {} }, NO_PROD, accepted, TODAY).stale).toEqual([BRACES]);
  });

  it("fails closed when npm audit returns an error instead of a report", () => {
    expect(() => evaluate({ error: { code: "ENOTFOUND" } }, NO_PROD, accepted, TODAY)).toThrow(/no report/);
  });

  describe("an advisory the production audit also reports", () => {
    const prodOnly = (entry: object) => ({ [BRACES]: { package: "braces", reason: "guarded", ...entry } });

    it("fails when its exception is not scoped to production", () => {
      const r = evaluate(report, report, accepted, TODAY);
      expect(r.unscoped).toEqual([`${BRACES} (braces)`]);
      expect(r.accepted).toEqual([]);
    });

    it("accepts a production-scoped exception reviewed within 30 days", () => {
      const r = evaluate(report, report, prodOnly({ scope: "production", review_by: "2026-11-14" }), TODAY);
      expect(r.accepted).toEqual([`${BRACES} (braces, review_by 2026-11-14)`]);
      expect([...r.unlisted, ...r.expired, ...r.invalid, ...r.stale, ...r.unscoped]).toEqual([]);
    });

    it("rejects a production-scoped exception reviewed more than 30 days out", () => {
      const r = evaluate(report, report, prodOnly({ scope: "production", review_by: "2026-11-15" }), TODAY);
      expect(r.invalid).toEqual([BRACES]);
      expect(r.accepted).toEqual([]);
    });

    it("fails closed when the production audit returns an error instead of a report", () => {
      expect(() => evaluate(report, { error: { code: "ENOTFOUND" } }, accepted, TODAY)).toThrow(/no report/);
    });
  });
});
