import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

import {
  atomicWriteJson,
  BROWSER_PROFILE_CLEANUP_SCHEMA_VERSION,
  BROWSER_PROFILE_STALENESS_SCHEMA_VERSION,
  BROWSER_SESSION_SCHEMA_VERSION,
  BrowserProfileCleanupV1Schema,
  BrowserProfileStalenessV1Schema,
  BrowserSessionV1Schema,
  canonicalMemoryJson,
  readJsonFile,
  redactText,
  type BrowserCheckpointLedgerV1,
  type BrowserProfileCleanupV1,
  type BrowserProfileStalenessV1,
  type BrowserSessionV1,
} from "@testradius/core";

import { buildBrowserCheckpointLedger } from "./checkpoint-ledger.js";

export const BROWSER_PROFILE_PREFIX = "lemma-cdp-session-" as const;
export const BROWSER_SESSION_MARKER_FILE = "lemma-browser-session.json" as const;

const ZERO_SHA = "0".repeat(64);
const TERMINATE_WAIT_MS = 80;
const KILL_WAIT_MS = 120;

export interface BrowserSessionCleanupDeps {
  now?: (() => string) | undefined;
  isAlive?: ((pid: number) => boolean) | undefined;
  terminate?: ((pid: number, signal: "SIGTERM" | "SIGKILL") => boolean) | undefined;
  wait?: ((ms: number) => Promise<void>) | undefined;
  listProfileDirs?: ((profileRoot: string) => Promise<string[]>) | undefined;
  readMarker?: ((profileDir: string) => Promise<unknown>) | undefined;
  writeMarker?: ((profileDir: string, marker: BrowserSessionV1) => Promise<void>) | undefined;
  removeProfileDir?: ((profileDir: string) => Promise<void>) | undefined;
}

export interface WriteBrowserSessionMarkerInput {
  run_id: string;
  session_id: string;
  pid: number;
  seed_digest: string;
  scope_digest: string;
  status?: BrowserSessionV1["status"] | undefined;
  created_at?: string | undefined;
  updated_at?: string | undefined;
}

export interface DetectStaleBrowserProfilesOptions {
  /** Lemma root used to derive the LEM-243 checkpoint ledger. */
  root?: string | undefined;
  generatedAt?: string | undefined;
  deps?: BrowserSessionCleanupDeps | undefined;
  /** Injected ledger for deterministic tests; omitted means read verified memory. */
  ledger?: BrowserCheckpointLedgerV1 | null | undefined;
}

export function browserSessionDigest(value: unknown): string {
  return createHash("sha256").update(canonicalMemoryJson(value), "utf8").digest("hex");
}

export function browserSessionTextDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function defaultIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function defaultTerminate(pid: number, signal: "SIGTERM" | "SIGKILL"): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertOwnedProfile(profileRoot: string, profileName: string): string {
  if (profileName !== path.basename(profileName) || !profileName.startsWith(BROWSER_PROFILE_PREFIX)) {
    throw new Error("Profile path is outside the browser profile root");
  }
  const root = path.resolve(profileRoot);
  const dir = path.resolve(root, profileName);
  if (path.dirname(dir) !== root) throw new Error("Profile path is outside the browser profile root");
  return dir;
}

function profileRootDigest(profileRoot: string): string {
  return browserSessionDigest({ profile_root_name: path.basename(path.resolve(profileRoot)) });
}

function buildMarker(input: WriteBrowserSessionMarkerInput, deps: BrowserSessionCleanupDeps, profileDir: string): BrowserSessionV1 {
  const at = deps.now?.() ?? new Date().toISOString();
  const body = {
    schema_version: BROWSER_SESSION_SCHEMA_VERSION,
    run_id: redactText(input.run_id),
    profile_name: path.basename(profileDir),
    session_id: `cdp-${browserSessionTextDigest(redactText(input.session_id)).slice(0, 12)}`,
    pid: input.pid,
    seed_digest: input.seed_digest,
    scope_digest: input.scope_digest,
    status: input.status ?? "active",
    created_at: input.created_at ?? at,
    updated_at: input.updated_at ?? at,
  };
  return BrowserSessionV1Schema.parse({ ...body, marker_digest: browserSessionDigest(body) });
}

/** Write a redacted session marker inside a browser-owned profile directory. */
export async function writeBrowserSessionMarker(
  profileDir: string,
  input: WriteBrowserSessionMarkerInput,
  deps: BrowserSessionCleanupDeps = {},
): Promise<BrowserSessionV1> {
  const marker = buildMarker(input, deps, profileDir);
  if (!marker.profile_name.startsWith(BROWSER_PROFILE_PREFIX)) {
    throw new Error("Session marker requires a browser-owned profile directory");
  }
  if (deps.writeMarker) await deps.writeMarker(profileDir, marker);
  else await atomicWriteJson(path.join(profileDir, BROWSER_SESSION_MARKER_FILE), marker);
  return marker;
}

export type MarkerReadResult =
  | { status: "ok"; marker: BrowserSessionV1 }
  | { status: "missing" | "invalid" | "tampered"; marker: null };

/** Read and verify a session marker; untrusted values never become passes. */
export async function readBrowserSessionMarker(
  profileDir: string,
  deps: BrowserSessionCleanupDeps = {},
): Promise<MarkerReadResult> {
  let raw: unknown;
  try {
    raw = deps.readMarker
      ? await deps.readMarker(profileDir)
      : await readJsonFile(path.join(profileDir, BROWSER_SESSION_MARKER_FILE));
  } catch {
    return { status: "missing", marker: null };
  }
  const parsed = BrowserSessionV1Schema.safeParse(raw);
  if (!parsed.success) return { status: "invalid", marker: null };
  const { marker_digest, ...body } = parsed.data;
  if (browserSessionDigest(body) !== marker_digest) return { status: "tampered", marker: null };
  return { status: "ok", marker: parsed.data };
}

async function updateMarkerStatus(
  profileDir: string,
  previous: BrowserSessionV1,
  status: BrowserSessionV1["status"],
  deps: BrowserSessionCleanupDeps,
): Promise<void> {
  const at = deps.now?.() ?? new Date().toISOString();
  const body = {
    schema_version: previous.schema_version,
    run_id: previous.run_id,
    profile_name: previous.profile_name,
    session_id: previous.session_id,
    pid: previous.pid,
    seed_digest: previous.seed_digest,
    scope_digest: previous.scope_digest,
    status,
    created_at: previous.created_at,
    updated_at: at,
  };
  const marker = BrowserSessionV1Schema.parse({ ...body, marker_digest: browserSessionDigest(body) });
  if (deps.writeMarker) await deps.writeMarker(profileDir, marker);
  else await atomicWriteJson(path.join(profileDir, BROWSER_SESSION_MARKER_FILE), marker);
}

export interface CloseCdpSessionResourcesInput {
  profileDir: string;
  pid: number;
  closeTransport: () => void | Promise<void>;
  deps?: BrowserSessionCleanupDeps | undefined;
}

/** Close CDP transport, confirm process exit, then remove only an owned profile. */
export async function closeCdpSessionResources(
  input: CloseCdpSessionResourcesInput,
): Promise<{ confirmed: boolean; removed: boolean }> {
  const deps = input.deps ?? {};
  const marker = await readBrowserSessionMarker(input.profileDir, deps);
  if (marker.status === "ok") {
    await updateMarkerStatus(input.profileDir, marker.marker, "closing", deps);
  }
  await input.closeTransport();

  const isAlive = deps.isAlive ?? defaultIsAlive;
  const terminate = deps.terminate ?? defaultTerminate;
  const wait = deps.wait ?? defaultWait;
  let alive = isAlive(input.pid);
  if (alive) {
    terminate(input.pid, "SIGTERM");
    await wait(TERMINATE_WAIT_MS);
    alive = isAlive(input.pid);
  }
  if (alive) {
    terminate(input.pid, "SIGKILL");
    await wait(KILL_WAIT_MS);
    alive = isAlive(input.pid);
  }
  if (alive) {
    if (marker.status === "ok") {
      await updateMarkerStatus(input.profileDir, marker.marker, "failed", deps);
    }
    return { confirmed: false, removed: false };
  }

  const dir = assertOwnedProfile(path.dirname(input.profileDir), path.basename(input.profileDir));
  if (deps.removeProfileDir) await deps.removeProfileDir(dir);
  else await rm(dir, { recursive: true, force: true });
  return { confirmed: true, removed: true };
}

async function defaultProfileDirs(profileRoot: string): Promise<string[]> {
  const entries = await readdir(profileRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(BROWSER_PROFILE_PREFIX))
    .map((entry) => entry.name)
    .sort();
}

function resolveLedger(options: DetectStaleBrowserProfilesOptions, generatedAt: string): BrowserCheckpointLedgerV1 | null {
  if (options.ledger !== undefined) return options.ledger;
  if (!options.root) return null;
  try {
    return buildBrowserCheckpointLedger(options.root, { generatedAt });
  } catch {
    return null;
  }
}

/** Read-only staleness view. Active processes and ambiguous markers are never stale. */
export async function detectStaleBrowserProfiles(
  profileRoot: string,
  options: DetectStaleBrowserProfilesOptions = {},
): Promise<BrowserProfileStalenessV1> {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const deps = options.deps ?? {};
  const ledger = resolveLedger(options, generatedAt);
  const names = deps.listProfileDirs
    ? await deps.listProfileDirs(profileRoot)
    : await defaultProfileDirs(profileRoot);
  const isAlive = deps.isAlive ?? defaultIsAlive;

  const entries: BrowserProfileStalenessV1["entries"] = [];
  for (const name of names.sort()) {
    let dir: string;
    try {
      dir = assertOwnedProfile(profileRoot, name);
    } catch {
      entries.push({
        profile_name: path.basename(name),
        run_id: "unknown",
        pid: 1,
        marker_digest: ZERO_SHA,
        disposition: "ambiguous",
        reason: "outside_root",
        remove_allowed: false,
        counts_as_pass: false,
      });
      continue;
    }

    const marker = await readBrowserSessionMarker(dir, deps);
    if (marker.status !== "ok") {
      entries.push({
        profile_name: name,
        run_id: "unknown",
        pid: 1,
        marker_digest: ZERO_SHA,
        disposition: "ambiguous",
        reason: marker.status === "tampered" ? "tampered_marker" : "invalid_marker",
        remove_allowed: false,
        counts_as_pass: false,
      });
      continue;
    }

    const base = {
      profile_name: name,
      run_id: marker.marker.run_id,
      pid: marker.marker.pid,
      marker_digest: marker.marker.marker_digest,
      counts_as_pass: false as const,
    };
    if (isAlive(marker.marker.pid)) {
      entries.push({ ...base, disposition: "active", reason: "active_process", remove_allowed: false });
      continue;
    }
    if (marker.marker.status === "closed") {
      entries.push({ ...base, disposition: "stale", reason: "closed_session", remove_allowed: true });
      continue;
    }
    if (!ledger) {
      entries.push({ ...base, disposition: "ambiguous", reason: "no_ledger", remove_allowed: false });
      continue;
    }
    if (ledger.run_id !== marker.marker.run_id) {
      entries.push({ ...base, disposition: "ambiguous", reason: "unknown_run", remove_allowed: false });
      continue;
    }
    const disposition = ledger.run_status === "halted" || ledger.run_status === "interrupted"
      ? "stale" as const
      : ledger.run_status === "completed"
        ? "stale" as const
        : "ambiguous" as const;
    const reason = ledger.run_status === "halted"
      ? "halted_run"
      : ledger.run_status === "interrupted"
        ? "interrupted_run"
        : ledger.run_status === "completed"
          ? "process_exited"
          : "unknown_run";
    entries.push({ ...base, disposition, reason, remove_allowed: disposition === "stale" });
  }

  return BrowserProfileStalenessV1Schema.parse({
    schema_version: BROWSER_PROFILE_STALENESS_SCHEMA_VERSION,
    generated_at: generatedAt,
    profile_root_digest: profileRootDigest(profileRoot),
    scanned: names.length,
    entries,
  });
}

/** Remove only confirmed stale, inactive, allowlisted profile directories. */
export async function cleanupStaleBrowserProfiles(
  profileRoot: string,
  options: DetectStaleBrowserProfilesOptions = {},
): Promise<BrowserProfileCleanupV1> {
  const staleness = await detectStaleBrowserProfiles(profileRoot, options);
  const deps = options.deps ?? {};
  const isAlive = deps.isAlive ?? defaultIsAlive;
  const removed: BrowserProfileCleanupV1["removed"] = [];
  const preserved: BrowserProfileCleanupV1["preserved"] = [];
  const skipped: BrowserProfileCleanupV1["skipped"] = [];

  for (const entry of staleness.entries) {
    const base = { profile_name: entry.profile_name, run_id: entry.run_id, reason: entry.reason };
    if (entry.disposition !== "stale" || !entry.remove_allowed) {
      const action = entry.disposition === "active" ? "preserved" : "skipped";
      (entry.disposition === "active" ? preserved : skipped).push({ ...base, action });
      continue;
    }
    if (isAlive(entry.pid)) {
      preserved.push({ ...base, action: "preserved", reason: "active_process" });
      continue;
    }
    const dir = assertOwnedProfile(profileRoot, entry.profile_name);
    if (deps.removeProfileDir) await deps.removeProfileDir(dir);
    else await rm(dir, { recursive: true, force: true });
    removed.push({ ...base, action: "removed" });
  }

  return BrowserProfileCleanupV1Schema.parse({
    schema_version: BROWSER_PROFILE_CLEANUP_SCHEMA_VERSION,
    generated_at: staleness.generated_at,
    profile_root_digest: staleness.profile_root_digest,
    scanned: staleness.scanned,
    removed,
    preserved,
    skipped,
  });
}
