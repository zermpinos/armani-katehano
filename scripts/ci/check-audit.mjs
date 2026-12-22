#!/usr/bin/env node
// A production advisory may be accepted only when its exception says "scope": "production"
// and is reviewed within 30 days; a dev-only one may wait up to 90.
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const MAX_DAYS = 90;
const MAX_PRODUCTION_DAYS = 30;
const DAY_MS = 86_400_000;

function advisories(audit) {
  // Fail closed: a registry or npm error must not read as "no advisories".
  if (!audit || typeof audit.vulnerabilities !== "object" || audit.vulnerabilities === null) {
    throw new Error(`npm audit returned no report: ${JSON.stringify(audit?.error ?? audit).slice(0, 200)}`);
  }
  const found = new Map();
  for (const vuln of Object.values(audit.vulnerabilities)) {
    for (const via of vuln.via ?? []) {
      if (typeof via === "object") found.set(String(via.url ?? via.source).split("/").pop(), via.name);
    }
  }
  return found;
}

export function evaluate(audit, productionAudit, exceptions, today) {
  const found = advisories(audit);
  const inProduction = advisories(productionAudit);
  for (const [id, pkg] of inProduction) if (!found.has(id)) found.set(id, pkg);

  const daysOut = days => new Date(Date.parse(today) + days * DAY_MS).toISOString().slice(0, 10);
  const limit = daysOut(MAX_DAYS);
  const productionLimit = daysOut(MAX_PRODUCTION_DAYS);
  const result = { accepted: [], unlisted: [], expired: [], invalid: [], stale: [], unscoped: [] };
  for (const [id, entry] of Object.entries(exceptions)) {
    const date = entry?.review_by ?? "";
    const max = entry?.scope === "production" ? productionLimit : limit;
    if (!entry?.reason || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > max) result.invalid.push(id);
    else if (!found.has(id)) result.stale.push(id);
    else if (inProduction.has(id) && entry.scope !== "production") result.unscoped.push(`${id} (${found.get(id)})`);
    else if (date < today) result.expired.push(`${id} (${found.get(id)}, review_by ${date})`);
    else result.accepted.push(`${id} (${found.get(id)}, review_by ${date})`);
  }
  for (const [id, pkg] of found) if (!(id in exceptions)) result.unlisted.push(`${id} (${pkg})`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // npm audit exits 1 whenever it finds anything; the JSON is what gets judged.
  const audit = command => {
    try {
      return JSON.parse(execSync(command, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
    } catch (err) {
      return JSON.parse(err.stdout);
    }
  };
  const exceptions = JSON.parse(readFileSync(".github/audit-exceptions.json", "utf8"));
  const r = evaluate(audit("npm audit --json"), audit("npm audit --omit=dev --json"),
                     exceptions, new Date().toISOString().slice(0, 10));

  for (const a of r.accepted) console.log(`accepted: ${a}`);
  for (const s of r.stale) console.log(`::warning::stale exception ${s}: no longer reported, remove it from .github/audit-exceptions.json`);
  for (const i of r.invalid) console.log(`::error::invalid exception ${i}: needs a reason and a review_by date within ${MAX_DAYS} days, ${MAX_PRODUCTION_DAYS} for "scope": "production"`);
  for (const x of r.expired) console.log(`::error::exception past its review date: ${x}`);
  for (const u of r.unscoped) console.log(`::error::production advisory needs an exception with "scope": "production": ${u}`);
  for (const u of r.unlisted) console.log(`::error::advisory not accepted: ${u}`);
  process.exit(r.unlisted.length + r.expired.length + r.invalid.length + r.unscoped.length ? 1 : 0);
}
