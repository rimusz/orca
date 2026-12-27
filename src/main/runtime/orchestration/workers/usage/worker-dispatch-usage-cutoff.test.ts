import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  DISPATCH_MAX_COST_USD_ENV,
  DISPATCH_MAX_TOKENS_ENV,
  dispatchUsageBreach,
  readDispatchUsageCutoffConfig,
  readRunningWorkerDispatchesForUsageCutoff,
  recordUsageCutoffStopReason,
  runWorkerDispatchUsageCutoffPass,
  usageCutoffStopReason,
  type DispatchUsageCutoffConfig
} from './worker-dispatch-usage-cutoff'

const NOW = Date.parse('2026-06-01T12:00:00Z')
const coordinator = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')

const dbs: OrchestrationDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  vi.useRealTimers()
})

function known(overrides: Partial<AutomationRunUsage> = {}): AutomationRunUsage {
  return {
    status: 'known',
    provider: 'claude',
    model: null,
    inputTokens: 1_000,
    outputTokens: 200,
    cacheReadTokens: 40_000,
    cacheWriteTokens: 5_000,
    reasoningOutputTokens: null,
    totalTokens: 46_200,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: 'provider-session',
    attribution: 'provider_session_time_window',
    collectedAt: NOW,
    unavailableReason: null,
    unavailableMessage: null,
    ...overrides
  }
}

/** A worker Dispatch currently running on this host (status 'dispatched', worker state 'ready'). */
function runningDispatch(db: OrchestrationDb, startOptions: object = { agent: 'claude' }): string {
  const taskId = db.createTask({ runId: 'run_legacy_local', spec: 'run away' }).id
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: coordinator },
    maxDepth: 10,
    taskId,
    startOptions
  })
  db.db
    .prepare(`UPDATE worker_dispatches SET worktree_id = 'wt-1' WHERE dispatch_id = ?`)
    .run(dispatch.id)
  db.markWorkerDispatchReady(dispatch.id)
  return dispatch.id
}

describe('per-Dispatch usage cutoff config', () => {
  it('is off by default, and on once either threshold is set', () => {
    expect(readDispatchUsageCutoffConfig({})).toMatchObject({
      maxTokens: null,
      maxCostUsd: null,
      enabled: false
    })
    expect(readDispatchUsageCutoffConfig({ [DISPATCH_MAX_TOKENS_ENV]: '100000' })).toMatchObject({
      maxTokens: 100_000,
      enabled: true
    })
    expect(readDispatchUsageCutoffConfig({ [DISPATCH_MAX_COST_USD_ENV]: '1.5' })).toMatchObject({
      maxCostUsd: 1.5,
      enabled: true
    })
  })

  it('ignores unparsable or non-positive thresholds', () => {
    expect(
      readDispatchUsageCutoffConfig({
        [DISPATCH_MAX_TOKENS_ENV]: 'abc',
        [DISPATCH_MAX_COST_USD_ENV]: '-3'
      })
    ).toMatchObject({ maxTokens: null, maxCostUsd: null, enabled: false })
  })
})

describe('dispatchUsageBreach', () => {
  const tokensOnly: DispatchUsageCutoffConfig = {
    maxTokens: 50_000,
    maxCostUsd: null,
    pollMs: 60_000,
    enabled: true
  }

  it('halts a Dispatch whose accumulated tokens cross the limit', () => {
    expect(dispatchUsageBreach(tokensOnly, known({ totalTokens: 60_000 }))).toBe('max_tokens')
  })

  it('does not halt below the limit', () => {
    expect(dispatchUsageBreach(tokensOnly, known({ totalTokens: 30_000 }))).toBeNull()
  })

  it('halts a Dispatch whose estimated cost crosses the limit', () => {
    const costOnly: DispatchUsageCutoffConfig = {
      maxTokens: null,
      maxCostUsd: 2,
      pollMs: 60_000,
      enabled: true
    }
    expect(dispatchUsageBreach(costOnly, known({ estimatedCostUsd: 3 }))).toBe('max_cost')
  })

  it('never halts on unmeasured usage: it would spend the kill-switch on a guess', () => {
    const unknown: AutomationRunUsage = {
      ...known(),
      status: 'unavailable',
      totalTokens: null,
      estimatedCostUsd: null,
      unavailableReason: 'scan_failed',
      unavailableMessage: 'usage store unavailable'
    }
    expect(dispatchUsageBreach(tokensOnly, unknown)).toBeNull()
  })

  it('prefers the token halt when both thresholds are crossed', () => {
    const both: DispatchUsageCutoffConfig = {
      maxTokens: 10_000,
      maxCostUsd: 1,
      pollMs: 60_000,
      enabled: true
    }
    expect(dispatchUsageBreach(both, known({ totalTokens: 20_000, estimatedCostUsd: 2 }))).toBe(
      'max_tokens'
    )
  })
})

describe('running local Dispatches the cutoff watches', () => {
  it('lists a live local Dispatch and skips settled, federated and remote-host ones', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const local = runningDispatch(db)
    // A settled Dispatch is not running anymore.
    const settledTask = db.createTask({ runId: 'run_legacy_local', spec: 'settled' }).id
    const settled = createRootDispatch(db, settledTask, 'term_settled')
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(settled.id)
    // A remote-host Dispatch keeps its usage logs on the paired server.
    const remote = runningDispatch(db)
    db.db
      .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
      .run(JSON.stringify({ kind: 'ssh', targetId: 'host-a' }), remote)
    const found = readRunningWorkerDispatchesForUsageCutoff(db)
    expect(found.map((entry) => entry.id)).toEqual([local])
  })
})

describe('runWorkerDispatchUsageCutoffPass', () => {
  it('halts a runaway Dispatch mid-run with a clear stop reason, and not again once stopped', async () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const dispatchId = runningDispatch(db)
    const config: DispatchUsageCutoffConfig = {
      maxTokens: 50_000,
      maxCostUsd: null,
      pollMs: 60_000,
      enabled: true
    }
    const halted: { id: string; reason: string }[] = []
    const halt = (id: string, reason: 'max_tokens' | 'max_cost') => {
      halted.push({ id, reason })
      // Stop is durable: it settles the row so the next pass does not re-read it into more spend.
      db.db.prepare(`UPDATE worker_dispatches SET state = 'stopping' WHERE dispatch_id = ?`).run(id)
    }
    const runaway = vi.fn(async () => known({ totalTokens: 60_000 }))

    await runWorkerDispatchUsageCutoffPass(db, config, runaway, halt)
    expect(runaway).toHaveBeenCalledWith(
      expect.objectContaining({ id: dispatchId, agent: 'claude', worktreeId: 'wt-1' })
    )
    expect(halted).toEqual([{ id: dispatchId, reason: 'max_tokens' }])

    // The next pass sees no running Dispatch (it is stopping), so it never retries into spend.
    await runWorkerDispatchUsageCutoffPass(db, config, runaway, halt)
    expect(halted).toHaveLength(1)
  })

  it('does not halt when the usage is under the limit or unmeasured', async () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    runningDispatch(db)
    const config: DispatchUsageCutoffConfig = {
      maxTokens: 50_000,
      maxCostUsd: null,
      pollMs: 60_000,
      enabled: true
    }
    const halted: string[] = []
    const unknown: AutomationRunUsage = {
      ...known(),
      status: 'unavailable',
      totalTokens: null,
      unavailableReason: 'scan_failed',
      unavailableMessage: 'keep retrying'
    }
    await runWorkerDispatchUsageCutoffPass(
      db,
      config,
      async () => known({ totalTokens: 10_000 }),
      (id) => halted.push(id)
    )
    await runWorkerDispatchUsageCutoffPass(
      db,
      config,
      async () => unknown,
      (id) => halted.push(id)
    )
    expect(halted).toEqual([])
  })

  it('is inert (off by default): nothing is read or halted with no threshold set', async () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    runningDispatch(db)
    const readUsage = vi.fn(async () => known({ totalTokens: 1_000_000 }))
    const halt = vi.fn()
    const off = readDispatchUsageCutoffConfig({})
    await runWorkerDispatchUsageCutoffPass(db, off, readUsage, halt)
    expect(readUsage).not.toHaveBeenCalled()
    expect(halt).not.toHaveBeenCalled()
  })
})

describe('usage cutoff stop reason', () => {
  it('writes an explicit, audible reason onto the worker row', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const dispatchId = runningDispatch(db)
    recordUsageCutoffStopReason(db, dispatchId, 'max_cost')
    const row = db.db
      .prepare('SELECT last_error FROM worker_dispatches WHERE dispatch_id = ?')
      .get(dispatchId)
    expect(row?.last_error).toBe('usage_kill_switch:max_cost')
    expect(usageCutoffStopReason('max_tokens')).toBe('usage_kill_switch:max_tokens')
  })
})
