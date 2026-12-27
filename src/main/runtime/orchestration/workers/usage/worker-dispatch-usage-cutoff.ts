// Optional per-dispatch token/cost kill-switch for running workers (lab feature, off by default).
// While a worker Dispatch runs, a pass reads its accumulated usage and, when it crosses a configured
// threshold, halts the Dispatch mid-run with an explicit stop reason. Halts via worker-stop, which
// settles the Dispatch as stopped (never a breaker failure) and does not retry it into more spend.

import type { OrchestrationDb } from '../../db/orchestration-db'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'
import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'

/** Environment variables for the per-Dispatch usage kill-switch. */
export const DISPATCH_MAX_TOKENS_ENV = 'DISPATCH_MAX_TOKENS'
export const DISPATCH_MAX_COST_USD_ENV = 'DISPATCH_MAX_COST'
export const DISPATCH_USAGE_CUTOFF_POLL_MS_ENV = 'DISPATCH_USAGE_CUTOFF_POLL_MS'

/** How often a live Dispatch's usage is re-checked while it runs. */
const DEFAULT_POLL_MS = 60_000

/** The thresholds a Dispatch must stay under while it runs; all unset means off. */
export type DispatchUsageCutoffConfig = {
  /** A Dispatch is halted once its accumulated tokens pass this; null = no token cutoff. */
  maxTokens: number | null
  /** A Dispatch is halted once its accumulated cost (USD) passes this; null = no cost cutoff. */
  maxCostUsd: number | null
  /** How often a running Dispatch is re-checked, milliseconds. */
  pollMs: number
  enabled: boolean
}

function positiveFiniteNumber(value: string | undefined): number | null {
  if (value === undefined || value === '') {
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/** Reads the kill-switch config from the environment; off unless a threshold is set. */
export function readDispatchUsageCutoffConfig(
  env: Record<string, string | undefined> = process.env
): DispatchUsageCutoffConfig {
  const maxTokens = positiveFiniteNumber(env[DISPATCH_MAX_TOKENS_ENV])
  const maxCostUsd = positiveFiniteNumber(env[DISPATCH_MAX_COST_USD_ENV])
  return {
    maxTokens,
    maxCostUsd,
    pollMs: positiveFiniteNumber(env[DISPATCH_USAGE_CUTOFF_POLL_MS_ENV]) ?? DEFAULT_POLL_MS,
    enabled: maxTokens !== null || maxCostUsd !== null
  }
}

/** Which threshold a Dispatch's running usage crossed, when any is set and usage is known. */
export type DispatchUsageBreach = 'max_tokens' | 'max_cost'

/** The cutoff a Dispatch's running usage crosses; null when usage is unmeasured or under the limits. */
export function dispatchUsageBreach(
  config: DispatchUsageCutoffConfig,
  usage: AutomationRunUsage
): DispatchUsageBreach | null {
  // Unknown usage means we could not measure it, so it must not spend the kill-switch on a guess.
  if (usage.status !== 'known') {
    return null
  }
  if (
    config.maxTokens !== null &&
    usage.totalTokens !== null &&
    usage.totalTokens > config.maxTokens
  ) {
    return 'max_tokens'
  }
  if (
    config.maxCostUsd !== null &&
    usage.estimatedCostUsd !== null &&
    usage.estimatedCostUsd > config.maxCostUsd
  ) {
    return 'max_cost'
  }
  return null
}

/** A worker Dispatch running on this host: usage can be read and a stop reached. */
export type RunningWorkerDispatchForCutoff = {
  id: string
  agent: string | null
  worktreeId: string | null
  orcaSessionId: string | null
  startedAt: number
}

type StartOptionRow = {
  agent?: unknown
  launch?: { effective?: unknown } | null
}

function isStartOptionRow(value: unknown): value is StartOptionRow {
  return typeof value === 'object' && value !== null
}

function startOptionsAgent(startOptions: string | null): string | null {
  if (!startOptions) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(startOptions)
    if (!isStartOptionRow(parsed)) {
      return null
    }
    const launch = isStartOptionRow(parsed.launch) ? parsed.launch : null
    const agent = launch?.effective ?? parsed.agent
    return typeof agent === 'string' ? agent : null
  } catch {
    return null
  }
}

/** Running local Dispatch workers this host can read usage for and halt. Federated (paired-server)
 *  workers and remote-host workers are left out: their usage lives on the host that runs them. */
export function readRunningWorkerDispatchesForUsageCutoff(
  db: OrchestrationDb
): RunningWorkerDispatchForCutoff[] {
  const rows: Record<string, unknown>[] = db.db
    .prepare(
      `SELECT d.id, d.dispatched_at, d.assignee_orca_session_id, d.host_scope,
              w.worktree_id, w.start_options
         FROM dispatch_contexts d
         JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.status = 'dispatched' AND w.state = 'ready' AND w.worktree_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id)
        ORDER BY d.rowid`
    )
    .all()
  return rows.flatMap((row) => {
    const id = typeof row.id === 'string' ? row.id : null
    const dispatchedAt = typeof row.dispatched_at === 'string' ? row.dispatched_at : null
    const startedAt = dispatchedAt ? Date.parse(dispatchedAt) : Number.NaN
    if (!id || !Number.isFinite(startedAt)) {
      return []
    }
    const scope =
      typeof row.host_scope === 'string' ? readWorkerTerminalHostScope(row.host_scope) : null
    // Remote and unreadable scopes are not this host's logs to read or its process to stop.
    if (scope?.kind === 'remote' || scope?.kind === 'unreadable') {
      return []
    }
    return [
      {
        id,
        agent: startOptionsAgent(typeof row.start_options === 'string' ? row.start_options : null),
        worktreeId: typeof row.worktree_id === 'string' ? row.worktree_id : null,
        orcaSessionId:
          typeof row.assignee_orca_session_id === 'string' ? row.assignee_orca_session_id : null,
        startedAt
      }
    ]
  })
}

/** The readable reason a kill-switch halt names on the worker's row, so it is explicit and auditable. */
export function usageCutoffStopReason(reason: DispatchUsageBreach): string {
  return `usage_kill_switch:${reason}`
}

/** Records the kill-switch stop reason on a worker Dispatch's row. */
export function recordUsageCutoffStopReason(
  db: OrchestrationDb,
  dispatchId: string,
  reason: DispatchUsageBreach
): void {
  db.db
    .prepare('UPDATE worker_dispatches SET last_error = ? WHERE dispatch_id = ?')
    .run(usageCutoffStopReason(reason), dispatchId)
}

/** Reads one running Dispatch's accumulated usage (its window is open, so this is a point-in-time read). */
export type RunningDispatchUsageRead = (
  dispatch: RunningWorkerDispatchForCutoff
) => Promise<AutomationRunUsage>

/** Halts a Dispatch that crossed a cutoff; must move it out of the running set so it is not retried. */
export type DispatchUsageCutoffHalt = (dispatchId: string, reason: DispatchUsageBreach) => void

/** One pass over running local Dispatches: halt any that crossed a configured threshold. */
export async function runWorkerDispatchUsageCutoffPass(
  db: OrchestrationDb,
  config: DispatchUsageCutoffConfig,
  readUsage: RunningDispatchUsageRead,
  halt: DispatchUsageCutoffHalt
): Promise<void> {
  if (!config.enabled) {
    return
  }
  for (const dispatch of readRunningWorkerDispatchesForUsageCutoff(db)) {
    const usage = await readUsage(dispatch)
    const breach = dispatchUsageBreach(config, usage)
    if (breach) {
      halt(dispatch.id, breach)
    }
  }
}

/** A timed loop that keeps halting runaway local Dispatches while the kill-switch is enabled.
 *  When no threshold is set it arms nothing, so an off-by-default build changes nothing. */
export function watchWorkerDispatchUsageCutoff(
  db: OrchestrationDb,
  opts: {
    readConfig?: () => DispatchUsageCutoffConfig
    readUsage: RunningDispatchUsageRead
    halt: DispatchUsageCutoffHalt
  }
): void {
  const readConfig = opts.readConfig ?? readDispatchUsageCutoffConfig
  if (!readConfig().enabled) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const stop = (): void => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const arm = (delayMs: number): void => {
    if (timer || stopped) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      if (isHostShuttingDown()) {
        stop()
        return
      }
      const config = readConfig()
      void runWorkerDispatchUsageCutoffPass(db, config, opts.readUsage, opts.halt)
        .catch((error: unknown) => {
          console.warn('[orchestration] per-dispatch usage cutoff pass failed', error)
        })
        .finally(() => arm(config.pollMs))
    }, delayMs)
    timer.unref?.()
  }
  db.onClose(stop)
  arm(readConfig().pollMs)
}
