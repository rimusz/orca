import type { AutomationUsageClient } from '../../../shared/backend/backend-service-contract'
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunUsage
} from '../../../shared/automations/history/automation-run'
import type { Store } from '../../persistence/loading-store/store'
import { AutomationRunNotFoundError } from '../../persistence/scheduling-automations/automation-run-update-guard'
import type { AutomationRunWriter } from './run-writer'
import {
  agentUsageProvider,
  chatCreatedAt,
  chatProviderSessionId,
  collectAgentWindowUsage,
  unavailableAgentUsage
} from '../../usage/agent-window/agent-window-usage'

export async function collectAutomationRunUsage({
  automation,
  run,
  claudeUsage,
  codexUsage
}: {
  automation: Automation | undefined
  run: AutomationRun
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
}): Promise<AutomationRunUsage> {
  const collectedAt = Date.now()
  const provider = agentUsageProvider(automation?.agentId)
  if (!automation || run.status !== 'completed') {
    return unavailableAgentUsage(
      collectedAt,
      provider,
      'run_not_finished',
      'Usage is only collected for completed automation runs.'
    )
  }
  if (automation.executionTargetType === 'ssh') {
    return unavailableAgentUsage(
      collectedAt,
      provider,
      'remote_usage_unavailable',
      'Remote automation usage is not available from local usage logs.'
    )
  }
  const chatSessionId = run.sessionKind === 'chat' ? run.chatSessionId : null
  const chatCreated = chatCreatedAt(chatSessionId)
  const sharedChat = chatCreated !== null && chatCreated < run.createdAt
  // A bot's run in a chat that had turns before it is counted as that chat's turn, with the bot.
  if (sharedChat && automation.bot) {
    return unavailableAgentUsage(
      collectedAt,
      provider,
      'ambiguous_session',
      "This run went to a bot chat that had turns before it, so its tokens count with the bot's."
    )
  }
  // Grok and agy are read over a time window of the chat; in a chat that had turns before the run,
  // a turn queued ahead of the run's would fall inside it.
  if (sharedChat && (provider === 'grok' || provider === 'antigravity')) {
    return unavailableAgentUsage(
      collectedAt,
      provider,
      'ambiguous_session',
      "This run shared its chat with earlier turns, so its own tokens can't be told apart."
    )
  }
  const usage = await collectAgentWindowUsage(
    automation.agentId,
    {
      worktreeId: run.workspaceId,
      terminalSessionId: run.terminalSessionId,
      // The run's chat record names the provider's session id, which the usage index keys exactly (#55925).
      providerSessionId: chatProviderSessionId(chatSessionId, provider),
      startedAt: run.startedAt,
      completedAt: collectedAt,
      chatSessionId
    },
    { claudeUsage, codexUsage }
  )
  // A chat made for the run gave it a provider session of its own. A reused chat continued its
  // session (Claude and Codex live meters measure it), and a terminal run may have been sent to an
  // agent already running there, so the summary infers those from earlier runs.
  if (usage.status !== 'known' || run.sessionKind !== 'chat') {
    return usage
  }
  return sharedChat ? { ...usage, continuedSession: true } : { ...usage, continuedSession: false }
}

export async function writeAutomationRunUsage(input: {
  store: Store
  runs: AutomationRunWriter
  run: AutomationRun
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
}): Promise<AutomationRun> {
  const { store, run } = input
  const usage = await collectAutomationRunUsage({
    automation: store.listAutomations().find((entry) => entry.id === run.automationId),
    run,
    claudeUsage: input.claudeUsage,
    codexUsage: input.codexUsage
  })
  // Retention may prune the finalized run while usage collection awaits.
  try {
    return await input.runs.updateRun({
      runId: run.id,
      expectedAutomationId: run.automationId,
      status: run.status,
      workspaceId: run.workspaceId,
      terminalSessionId: run.terminalSessionId,
      usage,
      error: run.error
    })
  } catch (error) {
    if (error instanceof AutomationRunNotFoundError) {
      return run
    }
    throw error
  }
}
