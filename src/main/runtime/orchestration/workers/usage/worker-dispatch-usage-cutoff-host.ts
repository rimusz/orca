// Host-side wiring for the per-Dispatch usage kill-switch: reads a running worker's accumulated
// usage and halts it via the orchestration worker-stop when a configured threshold is crossed.

import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  agentUsageProvider,
  chatProviderSessionId,
  collectAgentWindowUsage,
  unavailableAgentUsage,
  type AgentUsageClients
} from '../../../../usage/agent-window/agent-window-usage'
import { stopWorkerAndHelpers } from '../../../rpc/methods/orchestration/worker/worker-stop'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'
import {
  watchWorkerDispatchUsageCutoff,
  recordUsageCutoffStopReason,
  type RunningWorkerDispatchForCutoff
} from './worker-dispatch-usage-cutoff'

/** Starts the cutoff watch for a runtime and its usage stores; arms nothing unless a threshold is set. */
export function hostWorkerDispatchUsageCutoff(
  runtime: { getOrchestrationDb(): OrchestrationDb },
  clients: () => AgentUsageClients | null
): void {
  const db = runtime.getOrchestrationDb()
  watchWorkerDispatchUsageCutoff(db, {
    readUsage: (dispatch) => readRunningDispatchUsage(clients, dispatch),
    halt: (dispatchId, reason) => {
      // Stop is durable and never auto-restarts the Dispatch into more spend; then record the reason.
      void stopWorkerAndHelpers(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's abstract bases are only ever instantiated as OrcaRuntimeService, their sole concrete subclass.
        runtime as OrcaRuntimeService,
        dispatchId,
        undefined
      )
        .then(() => recordUsageCutoffStopReason(db, dispatchId, reason))
        .catch((error: unknown) => {
          console.warn('[orchestration] per-dispatch usage cutoff stop failed', dispatchId, error)
        })
    }
  })
}

/** A running local Dispatch's accumulated usage this host can read; its window is still open. */
async function readRunningDispatchUsage(
  clients: () => AgentUsageClients | null,
  dispatch: RunningWorkerDispatchForCutoff
): Promise<AutomationRunUsage> {
  const usageClients = clients()
  if (!usageClients) {
    return unavailableAgentUsage(
      Date.now(),
      null,
      'scan_failed',
      'Usage stores are not ready, so the cutoff cannot measure this Dispatch.'
    )
  }
  const provider = dispatch.agent ? agentUsageProvider(dispatch.agent) : null
  return collectAgentWindowUsage(
    dispatch.agent,
    {
      worktreeId: dispatch.worktreeId,
      terminalSessionId: null,
      providerSessionId:
        dispatch.agent && provider ? chatProviderSessionId(dispatch.orcaSessionId, provider) : null,
      startedAt: dispatch.startedAt,
      completedAt: Date.now(),
      chatSessionId: dispatch.orcaSessionId,
      nextStartedAt: null
    },
    usageClients
  )
}
