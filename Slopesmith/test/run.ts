/**
 * The Slopesmith test runner: focused validation and complete on-demand diagnostics.
 *
 *   npx tsx test/run.ts --tier fast # short feedback loop used by `npm test`
 *   npx tsx test/run.ts --tier integration # server/browser/heavy checks without the fast tier
 *   npx tsx test/run.ts --tier full # every discovered check, including slow browser diagnostics
 *   npx tsx test/run.ts --tier full --local # adds checks needing extracted Maps data on this machine
 *   npx tsx test/run.ts --only ride # substring filter, for iterating on one area
 *   npx tsx test/run.ts --jobs 1    # one at a time, for readable output when something is failing
 *   npx tsx test/run.ts --list      # print what would run and exit
 *
 * SLOPESMITH_TEST_JOBS sets concurrency for callers such as the repository gate;
 * an explicit --jobs takes precedence.
 *
 * The suite is DISCOVERED, not listed. `test/*.test.ts` is the whole set (this runner is `run.ts`, so it
 * is not swept up by its own glob), so a new check joins the
 * diagnostic by existing — there is no second place to remember to append to. That is deliberate: this file
 * replaced ~50 hand-written `test:*` npm scripts of which only five were reachable from `npm test`, which is
 * how four real regressions sat green in the tree (a room snapshot that silently dropped edits, a retopology
 * interface that swallowed the mountain rim, and two fixtures left behind by moves they should have followed).
 *
 * The tier is read off the check too, not off a list here: a file whose first lines carry `// tier: fast` is
 * in the short loop `npm test` runs, and a file with no marker is in the integration tier. So a new check
 * cannot slow the edit-time loop by accident, and there is still nothing in this file to keep in step with the
 * directory. The only names written down below are the few with a constraint the file itself cannot express
 * (needs disc data, must not overlap a sibling, must run alone), and a stale one fails the run rather than
 * silently doing nothing.
 *
 * Checks run CONCURRENTLY, longest-first. Two things make that safe, and both are properties of the checks
 * rather than of this file: anything with state on disk redirects its roots into its own `mkdtemp` through
 * `SLOPESMITH_*_ROOT`, and anything that stands up a service binds `port: 0`. Nothing shares a fixed path or a
 * fixed port, so nothing collides. Keep it that way — a check that writes to a hardcoded location is a check
 * that fails only when the machine is busy, which is the worst kind. The timing ratios in `rebuild.test.ts`
 * compare operations measured in separate batches. Run that benchmark alone so competing checks cannot
 * distort their relative costs; its assertions and measurement batches stay unchanged.
 *
 * Each check is spawned as `node --import tsx <file>` rather than `npx tsx <file>`. Same resolution, same
 * loader, but `npx` costs an extra ~0.75s of process startup per check — a minute across the suite, spent
 * entirely on resolving a binary that is sitting in `node_modules`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { stopProcessTree } from '../../tools/run-process.mjs';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import {
  browserSmoke,
  matchesEnvironment,
  matchesFilter,
  testEnvironment,
  type EnvironmentSelection,
  unfinishedTests,
  type TestRunRecord,
} from './test-selection';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/** Where the last run's durations are remembered, so this one can start the long poles first. Ignored by git. */
const TIMINGS = join(root, 'temp', process.env.NODE_V8_COVERAGE ? 'test-timings-covered.json' : 'test-timings.json');
/** What an unseen check is assumed to cost when ordering: about the median, so a new file lands mid-pack. */
const UNKNOWN_MS = 1_500;

/**
 * Checks that read a level this repository does not ship. They need `Maps/` populated by `snowknife` from the
 * user's own disc, so they cannot run on a clean clone and are out of the default gate — `--local` adds them.
 * Everything else builds its own fixtures and runs anywhere; keep it that way, and this list at two.
 */
const NEEDS_LOCAL_DATA = new Set([
  'collision-lab.test.ts', // grades the collision lab against retail AUTOTEST geometry
  'race-music.test.ts', // reads a shipped level's extracted music bank
  'sky.test.ts', // measures every shipped level's sky ring off its own meshes
]);

/**
 * A check declares its own tier. `// tier: fast` in its first lines puts it in the edit-time loop `npm test`
 * runs; no marker means the integration tier. Full diagnostics stay discovery-based — every `*.test.ts` runs
 * in the full tier whatever its head says — so a new check joins diagnostics merely by existing, and it cannot make
 * `npm test` slower until someone writes the marker, which is the moment to know it is quick, deterministic
 * under load, and independent of a real service, browser, or external tool.
 *
 * The integration tier holds both conventional integration checks and CPU-heavy correctness/performance
 * checks, because both have the same workflow property: valuable in the required gate, too expensive or
 * load-sensitive for every browser-edit iteration.
 */
const TIER_MARKER = /^\/\/\s*tier:\s*(\S+)\s*$/;
/** How far into a file the marker is looked for: its head, beside the file's own description, never its code. */
const MARKER_WINDOW = 20;

/** The tier a check's head declares. A misspelt tier is an error, not a silent demotion to integration. */
function declaredTier(name: string): Exclude<Tier, 'full'> {
  const head = readFileSync(join(here, name), 'utf8').split(/\r?\n/, MARKER_WINDOW);
  for (const line of head) {
    const declared = TIER_MARKER.exec(line)?.[1];
    if (declared === undefined) continue;
    if (declared === 'fast' || declared === 'integration') return declared;
    throw new Error(`test/${name} declares tier "${declared}"; a check is fast or integration`);
  }
  return 'integration';
}

/**
 * Checks assigned the same resource-group name may never run at the same time, regardless of `--jobs`.
 *
 * All three stand up the API service over the accounts store and the on-disk library cache. Run together they
 * fail on cache entries and token rows they did not write; run alone, each passes. That reproduced reliably
 * enough to be mistaken for a property of the machine, and it was cheaper to call it a known flake than to
 * find it — which is exactly the cost of leaving it. They still overlap unrelated checks, while checks in
 * RUN_ALONE hold the complete pool.
 *
 * Not the same thing as `sessions.test.ts`, which fails on a saturated machine EVEN RUN ALONE. That one is
 * about total load rather than about who else touches its state, and serialising cannot help it.
 */
const EXCLUSIVE_GROUP = new Map([
  ['access-tokens.test.ts', 'shared-service-state'],
  ['blender-routes.test.ts', 'shared-service-state'],
  ['hateoas-api.test.ts', 'shared-service-state'],
  ['library-cache.test.ts', 'shared-service-state'],
  // Each launches a full installed browser and software WebGL device. Sharing the machine rather than starting
  // several SwiftShader processes at once costs no wall time beside the long CPU checks and removes needless load.
  ['particle-blend-webgl.test.ts', 'browser-webgl'],
  ['prop-shader-webgl.test.ts', 'browser-webgl'],
  ['prop-thumbnails-browser.test.ts', 'browser-webgl'],
  ['snowfall-webgl.test.ts', 'browser-webgl'],
  ['stock-boards-webgl.test.ts', 'browser-webgl'],
  ['avalanche-browser.test.ts', 'browser-webgl'],
  ['public-environment.test.ts', 'browser-webgl'],
  ['sync-browser.test.ts', 'browser-webgl'],
  ['edit-prop-tools.test.ts', 'browser-webgl'],
  ['extrusion-toolbox-browser.test.ts', 'browser-webgl'],
  ['local-editor.test.ts', 'browser-webgl'],
  ['export-dialog-browser.test.ts', 'browser-webgl'],
  ['map-library-export.test.ts', 'browser-webgl'],
  ['private-fog-browser.test.ts', 'browser-webgl'],
  ['asset-migration-browser.test.ts', 'browser-webgl'],
  ['asset-upgrades-browser.test.ts', 'browser-webgl'],
  ['new-map-browser.test.ts', 'browser-webgl'],
  ['import-mountain-browser.test.ts', 'browser-webgl'],
  ['missing-assets-browser.test.ts', 'browser-webgl'],
  ['reference-loading-browser.test.ts', 'browser-webgl'],
  ['game-map-library-browser.test.ts', 'browser-webgl'],
  ['library-dock-browser.test.ts', 'browser-webgl'],
  ['ssx3-run-picker.test.ts', 'browser-webgl'],
  ['ssx3-beta-browser.test.ts', 'browser-webgl'],
  ['surface-object-browser.test.ts', 'browser-webgl'],
  ['surface-stitch-browser.test.ts', 'browser-webgl'],
  ['terrain-pixel-lighting-browser.test.ts', 'browser-webgl'],
  ['folder-workspace.test.ts', 'browser-webgl'],
  ['offline-browser.test.ts', 'browser-webgl'],
  ['maps-actions.test.ts', 'browser-webgl'],
]);

/**
 * These real-socket checks have deadlines wide enough for an ordinary machine but can fail when unrelated
 * CPU-heavy checks saturate the event loop. The rebuild benchmark also needs the pool while measuring its
 * relative operation costs. Isolating these checks retains their deadlines, ratios and complete coverage.
 */
const RUN_ALONE = new Set([
  // Cold Chrome launches and service-worker installs must finish within the offline watchdog.
  'offline-browser.test.ts',
  // Covered browser compilation can consume the CLI help subprocess's startup budget.
  'cli-help.test.ts',
  'multiplayer.test.ts',
  'site-presence.test.ts',
  'chat-community.test.ts',
  'sessions.test.ts',
  'sync.test.ts',
  'public-home.test.ts',
  'rebuild.test.ts',
  'access-tokens.test.ts',
]);

/** A check spawned through the TypeScript loader, without paying for an `npx` resolution to find it. */
const tsx = (file: string, ...args: string[]): { command: string; args: string[] } => ({
  command: process.execPath,
  args: ['--import', 'tsx', file, ...args],
});

/**
 * Checks that take arguments, so a bare glob run would execute them without asserting anything. They are
 * declared here rather than left to a package.json chain, so this file remains the single answer to "what
 * does the gate run?".
 */
type Tier = 'fast' | 'integration' | 'full';

const WITH_ARGUMENTS: {
  label: string;
  command: string;
  args: string[];
  tier: Exclude<Tier, 'full'>;
  localOnly?: boolean;
}[] = [
  {
    label: 'release package integrity and rollback',
    command: 'python',
    tier: 'fast',
    args: ['deploy/test_release_manager.py'],
  },
  // Bank/file identifiers remain available offline, but live in one reviewed catalog rather than three copies.
  {
    label: 'external-sound banks (generated views)',
    command: 'python',
    tier: 'fast',
    args: ['tools/generate_audio_bank_catalog.py', '--check'],
  },
  // The ride contract is generated from one source and checked against the Slopesmith runtime views.
  {
    label: 'ride-contract (generated views)',
    command: 'python',
    tier: 'fast',
    args: ['tools/generate_ride_contract.py', '--check'],
  },
  // jump-trace is a diagnostic first (it prints a trace) and a check second (`assert` turns on the pins).
  // Both jump shapes, faceted and smooth, are contract surface for the ported ride model.
  ...['kicker', 'roller'].flatMap(shape => [
    {
      label: `jump-trace ${shape}`,
      tier: 'fast' as const,
      ...tsx('tools/ride-study/jump-trace.ts', shape, 'assert', 'quiet'),
    },
    {
      label: `jump-trace ${shape} faceted`,
      tier: 'fast' as const,
      ...tsx('tools/ride-study/jump-trace.ts', shape, 'faceted', 'assert', 'quiet'),
    },
  ]),
  // Race a retail level's own AI field and assert the run still completes in budget. Needs MEGAPLE extracted.
  {
    label: 'ai-course-run MEGAPLE',
    tier: 'integration',
    localOnly: true,
    ...tsx('scripts/ai-course-run.ts', 'MEGAPLE', '360', '--assert'),
  },
];

const argv = process.argv.slice(2);
const local = argv.includes('--local');
const listOnly = argv.includes('--list');
const tierAt = argv.indexOf('--tier');
const tierValue = tierAt < 0 ? 'full' : argv[tierAt + 1];
if (!['fast', 'integration', 'full'].includes(tierValue)) {
  throw new Error(`--tier must be fast, integration, or full (received ${tierValue ?? 'nothing'})`);
}
const tier = tierValue as Tier;
const only = argv[argv.indexOf('--only') + 1];
const filter = argv.includes('--only') && only && !only.startsWith('--') ? only : null;
if (argv.includes('--only') && !filter) throw new Error('--only requires a file or area name');
const retryArg = argv.includes('--retry') ? argv[argv.indexOf('--retry') + 1] : undefined;
if (argv.includes('--retry') && (!retryArg || retryArg.startsWith('--')))
  throw new Error('--retry requires a previous run directory or results.json');
if (retryArg && filter) throw new Error('Choose --retry or --only');
const retrySelection = retryArg
  ? unfinishedTests(
      JSON.parse(
        readFileSync(resolve(root, retryArg, ...(retryArg.endsWith('.json') ? [] : ['results.json'])), 'utf8'),
      ) as TestRunRecord,
    )
  : null;
const environment = (
  argv.includes('--environment') ? argv[argv.indexOf('--environment') + 1] : 'all'
) as EnvironmentSelection;
if (!['node', 'dom', 'api', 'browser', 'non-browser', 'all'].includes(environment))
  throw new Error('Invalid --environment');
const smokeOnly = argv.includes('--browser-smoke');
const selectionLabel = `${retryArg ? `focused retry of ${retryArg}` : filter ? `filter ${JSON.stringify(filter)}` : `${tier} tier`}; ${environment}${smokeOnly ? ' smoke' : ''}`;
const askedJobs = Number(argv.includes('--jobs') ? argv[argv.indexOf('--jobs') + 1] : process.env.SLOPESMITH_TEST_JOBS);
/**
 * Deliberately well under the core count. The ordinary checks share a bounded pool; timing benchmarks and
 * load-sensitive socket checks hold it alone. Leave headroom for browser processes, worker threads and
 * deadlines rather than assuming one test process consumes one core. `--jobs` can tune throughput for the
 * machine without changing discovery, assertions or the isolation rules.
 */
const jobs =
  Number.isFinite(askedJobs) && askedJobs > 0
    ? Math.max(1, Math.floor(askedJobs))
    : Math.max(1, Math.min(6, availableParallelism() - 1));

const allDiscovered = readdirSync(here)
  .filter(name => name.endsWith('.test.ts'))
  .sort();
if (retrySelection) {
  const labels = new Set([...allDiscovered.map(name => `test/${name}`), ...WITH_ARGUMENTS.map(job => job.label)]);
  const missing = [...retrySelection].filter(label => !labels.has(label));
  if (missing.length)
    console.warn(
      `Previous checks were removed or renamed; select their replacements explicitly: ${missing.join(', ')}`,
    );
}
const listedHere = [...NEEDS_LOCAL_DATA, ...EXCLUSIVE_GROUP.keys(), ...RUN_ALONE];
const missingListed = listedHere.filter(name => !allDiscovered.includes(name));
if (missingListed.length) {
  throw new Error(`run.ts names checks that no longer exist: ${missingListed.join(', ')}`);
}
const tierOf = new Map(allDiscovered.map(name => [name, declaredTier(name)] as const));
const sourceOf = new Map(allDiscovered.map(name => [name, readFileSync(join(here, name), 'utf8')]));
const inEnvironment = (name: string) =>
  matchesEnvironment(testEnvironment(sourceOf.get(name)!), environment) &&
  (!smokeOnly || browserSmoke(sourceOf.get(name)!));
const inTier = (name: string): boolean => tier === 'full' || tierOf.get(name) === tier;
const requested = (name: string): boolean =>
  filter ? matchesFilter(name, filter) : retrySelection ? retrySelection.has(`test/${name}`) : inTier(name);
const discovered = allDiscovered
  .filter(name => local || !NEEDS_LOCAL_DATA.has(name))
  // An explicit area filter is an iteration request and may reach any tier. This keeps
  // `npm test -- --only sync` useful even though the unfiltered `npm test` is the fast tier.
  .filter(requested)
  .filter(inEnvironment)
  .sort();

const includeExtras = !filter && !smokeOnly && ['all', 'non-browser', 'node'].includes(environment);
const extra = !includeExtras
  ? []
  : WITH_ARGUMENTS.filter(one =>
      retrySelection ? retrySelection.has(one.label) : tier === 'full' || one.tier === tier,
    ).filter(one => local || !one.localOnly);
const skipped = local
  ? []
  : [
      ...[...NEEDS_LOCAL_DATA].filter(name => inEnvironment(name) && requested(name)),
      ...(!includeExtras
        ? []
        : WITH_ARGUMENTS.filter(
            one =>
              one.localOnly && (retrySelection ? retrySelection.has(one.label) : tier === 'full' || one.tier === tier),
          ).map(one => one.label)),
    ].sort();
const tierOmitted =
  filter || retrySelection || tier === 'full'
    ? []
    : [
        ...allDiscovered
          .filter(name => inEnvironment(name) && !NEEDS_LOCAL_DATA.has(name) && !inTier(name))
          .map(name => `test/${name}`),
        ...(includeExtras
          ? WITH_ARGUMENTS.filter(one => !one.localOnly && one.tier !== tier).map(one => one.label)
          : []),
      ].sort();

interface Job {
  label: string;
  command: string;
  args: string[];
  exclusiveGroup?: string;
  runAlone?: boolean;
}
const queue: Job[] = [
  ...discovered.map(name => ({
    label: `test/${name}`,
    exclusiveGroup: EXCLUSIVE_GROUP.get(name),
    runAlone: RUN_ALONE.has(name),
    ...tsx(relative(root, join(here, name)).replace(/\\/g, '/')),
  })),
  ...extra.map(one => ({ label: one.label, command: one.command, args: one.args })),
];
if (!queue.length) throw new Error(`No tests selected (${selectionLabel})`);

if (listOnly) {
  console.log(`${selectionLabel} (${queue.length} checks):`);
  for (const job of queue) console.log(job.label);
  if (skipped.length) console.log(`\nnot run without --local: ${skipped.join(', ')}`);
  if (tierOmitted.length) {
    console.log(`\nnot run in the ${tier} tier (${tierOmitted.length}; use --tier full for all diagnostics):`);
    for (const label of tierOmitted) console.log(label);
  }
  process.exit(0);
}

/** Last run's durations. A miss is not a problem — it only costs a worse starting order this once. */
let known: Record<string, number> = {};
try {
  known = JSON.parse(readFileSync(TIMINGS, 'utf8'));
} catch {
  /* first run on this machine */
}

// Longest-first. With a 74s pole in the set, starting it last would leave the whole gate waiting on it alone.
queue.sort((a, b) => (known[b.label] ?? UNKNOWN_MS) - (known[a.label] ?? UNKNOWN_MS));

interface Outcome {
  label: string;
  ok: boolean;
  ms: number;
  status?: number | null;
}
const outcomes: Outcome[] = [];
const started = Date.now();
mkdirSync(join(root, 'temp'), { recursive: true });
const runDir = mkdtempSync(join(root, 'temp', 'test-run-'));
const running = new Map<ChildProcess, string>();
let interrupted = false;
const save = () => {
  writeFileSync(
    join(runDir, 'results.json'),
    JSON.stringify(
      {
        selection: selectionLabel,
        started,
        interrupted,
        running: [...running.values()],
        pending: queue.slice(next).map(job => job.label),
        outcomes,
      },
      null,
      2,
    ),
  );
  writeFileSync(TIMINGS, JSON.stringify(known, null, 2));
};
console.log(`Results and live logs: ${relative(root, runDir)}`);
let next = 0;

function stopChild(child: ChildProcess) {
  const error = stopProcessTree(child);
  if (error) console.error(error.message);
}
function stopRun() {
  if (interrupted) return;
  interrupted = true;
  save();
  for (const child of running.keys()) stopChild(child);
}
process.on('SIGINT', stopRun);
process.on('SIGTERM', stopRun);
const heartbeat = setInterval(() => {
  console.log(`RUNNING (${Math.round((Date.now() - started) / 1000)}s): ${[...running.values()].join(', ')}`);
}, 30_000);
heartbeat.unref();

// Each Vite optimizer renames its deps directory. Workers have isolated caches and reuse them sequentially.
const viteCacheRoot = mkdtempSync(join(tmpdir(), 'slopesmith-test-vite-'));

/**
 * Run one check to completion, holding its output. Concurrent checks interleave their writes, so a check's
 * output is buffered and printed as one block under its own banner — the same thing a serial run shows, just
 * ordered by when each finished rather than when each started.
 */
function runOne(job: Job, workerId: number): Promise<void> {
  return new Promise(resolve => {
    const at = Date.now();
    const chunks: Buffer[] = [];
    const child = spawn(job.command, job.args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, SLOPESMITH_TEST_VITE_CACHE_DIR: join(viteCacheRoot, String(workerId)) },
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    running.set(child, job.label);
    console.log(`START ${job.label}`);
    save();
    const log = join(runDir, job.label.replace(/[^a-zA-Z0-9.-]/g, '_') + '.log');
    const capture = (chunk: Buffer) => {
      chunks.push(chunk);
      appendFileSync(log, chunk);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    let finished = false;
    const deadline = setTimeout(() => {
      capture(Buffer.from('\nTest exceeded its 10 minute deadline; terminating its process tree.\n'));
      stopChild(child);
    }, 10 * 60_000);
    deadline.unref();
    const finish = (status: number | null, note?: string): void => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      const ms = Date.now() - at;
      const ok = status === 0;
      outcomes.push({ label: job.label, ok, ms, status });
      running.delete(child);
      known[job.label] = ms;
      save();
      process.stdout.write(`\n${'='.repeat(78)}\n  ${job.label}  (${(ms / 1000).toFixed(1)}s)\n${'='.repeat(78)}\n`);
      process.stdout.write(Buffer.concat(chunks).toString());
      if (note) process.stdout.write(`\n  ${note}\n`);
      if (!ok) process.stdout.write(`\n  ^ FAILED: ${job.label} (exit ${status})\n`);
      resolve();
    };
    child.on('error', error => finish(null, `could not spawn ${job.command}: ${(error as Error).message}`));
    child.on('close', status => finish(status));
  });
}

/** Mutually-exclusive resource groups currently held by a check. */
const busyGroups = new Set<string>();
let activeJobs = 0;
let aloneBusy = false;

/**
 * Claim the next runnable check, or null when nothing can start right now.
 *
 * Claimed jobs are swapped to the front of the unclaimed region so `next` still advances by one per claim and
 * no job can be taken twice — which is what lets a worker skip a constrained check it may not start yet and come
 * back to it, rather than blocking the whole pool behind it.
 */
function claim(): Job | null {
  if (aloneBusy || interrupted) return null;
  for (let i = next; i < queue.length; i++) {
    const job = queue[i];
    if (job.runAlone && activeJobs > 0) continue;
    if (job.exclusiveGroup && busyGroups.has(job.exclusiveGroup)) continue;
    queue[i] = queue[next];
    queue[next] = job;
    next++;
    if (job.exclusiveGroup) busyGroups.add(job.exclusiveGroup);
    activeJobs++;
    if (job.runAlone) aloneBusy = true;
    return job;
  }
  return null;
}

async function worker(_value: unknown, workerId: number): Promise<void> {
  for (;;) {
    const job = claim();
    if (!job) {
      if (next >= queue.length || interrupted) return;
      // Only constrained checks are left and another worker holds the needed slot. Idle rather than spinning;
      // this costs at most one poll interval on a queue that is already seconds wide.
      await new Promise(resolve => {
        setTimeout(resolve, 25);
      });
      continue;
    }
    await runOne(job, workerId);
    if (job.exclusiveGroup) busyGroups.delete(job.exclusiveGroup);
    activeJobs--;
    if (job.runAlone) aloneBusy = false;
  }
}

await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
clearInterval(heartbeat);
process.off('SIGINT', stopRun);
process.off('SIGTERM', stopRun);
save();

try {
  mkdirSync(dirname(TIMINGS), { recursive: true });
  writeFileSync(TIMINGS, JSON.stringify(known, null, 2));
} catch {
  /* the ordering hint is an optimisation; never fail the gate over it */
}

const failed = outcomes.filter(outcome => !outcome.ok);
process.stdout.write(`\n${'='.repeat(78)}\n`);
for (const outcome of [...outcomes].sort((a, b) => b.ms - a.ms).slice(0, 5)) {
  process.stdout.write(`  slowest: ${(outcome.ms / 1000).toFixed(1)}s  ${outcome.label}\n`);
}
if (skipped.length) {
  process.stdout.write(`\n  not run (needs extracted Maps data — use --local): ${skipped.join(', ')}\n`);
}
if (tierOmitted.length) {
  process.stdout.write(
    `\n  ${tierOmitted.length} checks belong to the other tier; npm run test:full runs all diagnostics\n`,
  );
}
const wall = (Date.now() - started) / 1000;
const work = outcomes.reduce((sum, outcome) => sum + outcome.ms, 0) / 1000;
process.stdout.write(
  `\n  ${outcomes.length - failed.length}/${outcomes.length} passed` +
    ` in ${wall.toFixed(0)}s (${selectionLabel}; ${jobs} at a time; ${work.toFixed(0)}s of work)\n`,
);
for (const outcome of failed) process.stdout.write(`  FAILED  ${outcome.label}\n`);
process.stdout.write('\n');
process.exit(interrupted ? 130 : failed.length ? 1 : 0);
