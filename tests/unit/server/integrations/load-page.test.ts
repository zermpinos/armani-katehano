import { describe, it, expect } from "vitest";
import { loadPage } from "@/server/integrations/scraper/load-page";

const nested = (depth: number) => "<a>".repeat(depth) + "</a>".repeat(depth);
const wide   = (children: number) => "<r>" + "<x/>".repeat(children) + "</r>";

// XML mode adds no implied elements, so the counts are exact: the document root
// is level 0 and the first node, <r> the second.
describe("loadPage limits", () => {
  it("accepts a tree 256 levels deep", () => {
    expect(loadPage(nested(256), { xml: true })("a").length).toBe(256);
  });

  it("refuses a tree 257 levels deep", () => {
    expect(() => loadPage(nested(257), { xml: true })).toThrow(/outside the expected limits/);
  });

  it("accepts 50,000 nodes", () => {
    expect(loadPage(wide(49_998), { xml: true })("x").length).toBe(49_998);
  });

  it("refuses 50,001 nodes", () => {
    expect(() => loadPage(wide(49_999), { xml: true })).toThrow(/outside the expected limits/);
  });
});
