import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RuntimeTerminalWaitBlockedReason } from '#shared/terminal/runtime/runtime-terminal-contracts'

/** The screen only a person can answer that the pane still shows, else null: one tail read, no
 *  waiter kept. */
export async function stillBlocked(
  runtime: Pick<OrcaRuntimeService, 'waitForTerminal'>,
  terminalHandle: string
): Promise<RuntimeTerminalWaitBlockedReason | null> {
  const probe = await runtime
    .waitForTerminal(terminalHandle, { condition: 'tui-idle', launchReadiness: true, timeoutMs: 1 })
    .catch(() => null)
  return probe?.satisfied === false && probe.blockedReason !== undefined
    ? probe.blockedReason
    : null
}

/** Resolves on the pane's next output, its exit or an abort, whichever is first. */
export function nextOutput(
  runtime: Pick<OrcaRuntimeService, 'subscribeToTerminalData' | 'waitForTerminal'>,
  handle: string,
  ptyId: string | null,
  signal: AbortSignal
): Promise<void> {
  const stop = new AbortController()
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const unsubscribe = ptyId ? runtime.subscribeToTerminalData(ptyId, () => resolve()) : () => {}
    signal.addEventListener('abort', () => resolve(), { once: true, signal: stop.signal })
    runtime.waitForTerminal(handle, { condition: 'exit', signal: stop.signal }).then(
      () => resolve(),
      () => resolve()
    )
    stop.signal.addEventListener('abort', () => unsubscribe())
  }).finally(() => stop.abort())
}
