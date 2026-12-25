import type { JournalSubmissionInput } from '../../agent-session-journal/journal-store-contracts'
import { clientTargetFields } from '../../agent-session-journal/journal-sql-turn-pick'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'

type QueuedTarget = QueuedMessageRow['targetSelection']

/** The journal submission a manual Send of a queued card writes. */
export function queuedSendSubmission(
  clientMessageId: string,
  row: Pick<QueuedMessageRow, 'fingerprint' | 'body' | 'defaultTarget' | 'targetSelection'>,
  prepared: {
    options?: Record<string, string>
    targetSelection?: QueuedTarget
    pick?: QueuedTarget
  },
  provider: string | undefined,
  fence: JournalSubmissionInput['fence']
): JournalSubmissionInput {
  return {
    clientMessageId,
    origin: 'client',
    payloadFingerprint: row.fingerprint,
    body: row.body,
    ...(prepared.options ? { options: prepared.options } : {}),
    ...clientTargetFields(
      prepared.targetSelection,
      provider,
      prepared.pick,
      // A staged retarget replaced the queued pick, so the queue-time pin no longer applies.
      row.defaultTarget === true && prepared.pick === row.targetSelection
    ),
    fence,
    handoverRecorded: true
  }
}
