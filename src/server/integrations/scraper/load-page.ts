import "@/server/_internal/node-only";
import * as cheerio from "cheerio";

// Real pages nest under 40 levels and hold under 8,000 nodes. Past these limits a
// selector can cost time out of all proportion to the page, so nothing reads it.
const MAX_DEPTH = 256;
const MAX_NODES = 50_000;

type TreeNode = { children?: TreeNode[] };

export function loadPage(markup: string, options: { xml?: boolean } = {}): cheerio.CheerioAPI {
  const $ = cheerio.load(markup, options.xml ? { xml: true } : undefined);
  const stack: [TreeNode, number][] = [[$.root()[0] as unknown as TreeNode, 0]];
  let nodes = 0;
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (depth > MAX_DEPTH)
      throw new Error(`Page structure is outside the expected limits (deeper than ${MAX_DEPTH} levels)`);
    if (++nodes > MAX_NODES)
      throw new Error(`Page structure is outside the expected limits (more than ${MAX_NODES} nodes)`);
    for (const child of node.children ?? []) stack.push([child, depth + 1]);
  }
  return $;
}
