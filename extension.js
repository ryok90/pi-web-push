import { createCompanionBackend } from '@jmfederico/pi-web/server-plugin-api';

// The same extension is loaded in the CLI. Only hosted sessions have a peer.
export default function pushExtension(pi) {
  const notify = async (ctx, kind) => {
    try {
      const sessionId = ctx.sessionManager.getSessionId();
      // Forks can inherit PI WEB's child marker without being tracked children.
      if (ctx.sessionManager.getEntries().some(entry => entry.type === 'custom' &&
          entry.customType === 'pi-web.subsession.spawned' && entry.data?.spawnedSessionId === sessionId)) return;
      const backend = createCompanionBackend(pi.events, 'pi-web-push');
      // Only Pi's session name, never a prompt, path or message fallback.
      const sessionName = ctx.sessionManager.getSessionName();
      await backend.forScope({ kind: 'machine' }).request('notify', {
        sessionId, kind,
        ...(sessionName ? { sessionName: sessionName.slice(0, 512) } : {}),
      });
    } catch {
      // No backend (CLI, plugin disabled, or session closing). Never fail a turn.
    }
  };

  let outcome;
  let promptTimer;
  const clearPrompt = () => clearTimeout(promptTimer);
  pi.on('ui_prompt_start', (_, ctx) => {
    clearPrompt();
    promptTimer = setTimeout(() => void notify(ctx, 'input'), 3000);
    promptTimer.unref();
  });
  pi.on('ui_prompt_end', clearPrompt);
  pi.on('session_shutdown', clearPrompt);

  // agent_end can be followed immediately by retries or queued follow-ups.
  // Only the last run before agent_settled determines the notification.
  pi.on('agent_start', () => { outcome = undefined; });
  pi.on('agent_end', ({ messages }) => {
    const last = messages.at(-1);
    const assistant = messages.findLast(m => m.role === 'assistant');
    if (last?.role === 'toolResult' && !last.isError) {
      if (last.details?.interventionRequired === true) {
        outcome = 'input';
        return;
      }
      if (['yield_to_subsessions', 'archive_self', 'dispatch_relay'].includes(last.toolName)) return;
    }
    if (!assistant || assistant.stopReason === 'aborted') return;
    outcome = assistant.stopReason === 'error' ? 'failed' : 'done';
  });
  pi.on('agent_settled', ({ aborted }, ctx) => {
    const kind = outcome;
    outcome = undefined;
    if (!aborted && kind) return notify(ctx, kind);
  });
}
