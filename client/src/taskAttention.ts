import type { BriefTask } from './briefing';
import type { AttentionReason } from './types';

export const sessionKey = (targetId: string, session: string) => `${targetId}\u0000${session}`;

// A focus filter changes delivery only. Keep pending alerts until the user
// returns to the session or the agent starts another turn.
export function focusFilter(tasks?: BriefTask[]) {
  const members = tasks && new Set(tasks.filter(task => task.focused && task.status !== 'offline' &&
    task.status !== 'archived').flatMap(task => task.members.map(m => sessionKey(m.targetId, m.session))));
  return (key: string, reason: AttentionReason) => !members || reason !== 'done' || members.has(key);
}
