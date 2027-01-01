import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { withoutBotLaunchChoicesOffHost } from './worker-bot-launch-defaults'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'
import { resolveWorkerLaunchPreferences } from './launch/worker-launch-preferences'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

type LaunchPreferences = { model: string | null; effort: string | null }
type RetryFlags = {
  agent?: string
  model?: string
  effort?: string
  modelFromBotChat?: true
  effortFromBotChat?: true
}

const NOTHING_REQUESTED: LaunchPreferences = { model: null, effort: null }
const OPUS_MAX: LaunchPreferences = { model: 'opus', effort: 'max' }

function startChatWorker(
  requested: LaunchPreferences,
  effective: LaunchPreferences,
  followUpOf?: string,
  recorded: object = {}
) {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Continue the work' })
  return db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    followUpOf,
    startOptions: {
      agent: 'claude',
      ...recorded,
      launch: {
        requested: { agent: 'claude', ...requested },
        effective: { agent: 'claude', ...effective }
      }
    }
  }).dispatch
}

function startFollowUp(requested: LaunchPreferences, effective = OPUS_MAX) {
  return startChatWorker(requested, effective, startChatWorker(NOTHING_REQUESTED, effective).id)
}

function retryDefaults(prior: { id: string; task_id: string }, flags: RetryFlags = {}) {
  const parts = {
    orchestration: {
      resolveOrchestrationWorkerServer: () => Promise.reject(new Error('no paired server'))
    },
    workers: { resolveOrchestrationAgentLauncher: () => undefined }
  }
  return withRetryWorkerLaunchDefaults({ parts }, db, prior.task_id, {
    retryOf: prior.id,
    worktree: 'current',
    ...flags
  })
}

describe('withRetryWorkerLaunchDefaults', () => {
  it('inherits the effective model and effort of a follow-up that requested neither', async () => {
    expect(await retryDefaults(startFollowUp(NOTHING_REQUESTED))).toMatchObject({
      agent: 'claude',
      model: 'opus',
      effort: 'max',
      inheritedLaunchPreferences: true
    })
  })

  it("drops a bot chat's model and effort together when its worker is retried on another host", async () => {
    const opusHigh = { model: 'opus', effort: 'high' }
    const params = await retryDefaults(
      startChatWorker(opusHigh, opusHigh, undefined, {
        modelFromBotChat: true,
        effortFromBotChat: true
      })
    )
    const launch = await withoutBotLaunchChoicesOffHost({
      workers: { startsOrchestrationAgentOnNativeHost: async () => false },
      params,
      agent: 'claude',
      launch: resolveWorkerLaunchPreferences({ agent: 'claude', ...opusHigh }),
      target: {}
    })
    expect(launch.preferences).toBeUndefined()
  })

  it('never pins the defaults a first Dispatch started with', async () => {
    const params = await retryDefaults(startChatWorker(NOTHING_REQUESTED, OPUS_MAX))
    expect(params.agent).toBe('claude')
    expect(params.model).toBeUndefined()
    expect(params.effort).toBeUndefined()
    expect(params.inheritedLaunchPreferences).toBeUndefined()
  })

  it('never adds an effective effort to a requested model', async () => {
    const params = await retryDefaults(startFollowUp({ model: 'sonnet', effort: null }))
    expect(params.model).toBe('sonnet')
    expect(params.effort).toBeUndefined()
  })

  it('never inherits an effective effort that has no model', async () => {
    const params = await retryDefaults(
      startFollowUp(NOTHING_REQUESTED, { model: null, effort: 'high' })
    )
    expect(params.effort).toBeUndefined()
    expect(params.inheritedLaunchPreferences).toBeUndefined()
  })

  it.each([{ model: 'sonnet' }, { agent: 'codex' }])(
    'inherits nothing from the effective launch when the retry passes %o',
    async (flags) => {
      const params = await retryDefaults(startFollowUp(NOTHING_REQUESTED), flags)
      expect(params.model).toBe(flags.model)
      expect(params.effort).toBeUndefined()
      expect(params.inheritedLaunchPreferences).toBeUndefined()
    }
  )
})
