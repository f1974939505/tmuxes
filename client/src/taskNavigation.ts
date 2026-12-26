import { taskSection, type BriefTask } from './briefing';
export { isSelectedMember } from './briefing';

export const navSections = ['focused', 'attention', 'review', 'active', 'paused', 'done'] as const;
export type NavSection = typeof navSections[number];

/** Each live task appears once. Even when focused or paused, an alert stays
 * visible. Closing the sidebar tab never changes which projects are watched. */
export function navigationGroups(tasks: BriefTask[], focusMode: boolean) {
  const groups = new Map<NavSection, BriefTask[]>();
  for (const task of tasks) {
    const section = taskSection(task);
    if (!task.members.length || section === 'history' || section === 'other' ||
        task.status === 'archived' || task.status === 'offline') continue;
    const group = task.focused ? 'focused' : section;
    if (focusMode && group !== 'focused' && group !== 'attention') continue;
    const list = groups.get(group);
    if (list) list.push(task);
    else groups.set(group, [task]);
  }
  // Keep click targets stable when a new progress update arrives.
  for (const list of groups.values()) {
    list.sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      a.projectName.localeCompare(b.projectName) || a.id.localeCompare(b.id));
  }
  return groups;
}
