import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { readFolders, type FolderPayload } from '../foldersStore.js';
import { runTargetCommand } from '../targetCommand.js';
import type { Target } from '../targets.js';
import { commandArgv, sshQuote } from '../tmux/builder.js';
import type { SessionInfo } from '../tmux/formats.js';
import type { BriefTask } from './types.js';

export const hash = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export type Project = Pick<BriefTask, 'projectName' | 'projectKind'> & { projectId: string };

// One read for the whole target. list-sessions resolves pane_current_path in
// the current window of each session, without attaching or switching panes.
// Use numeric identity and creation time, never session order or name alone.
const folderLimit = 500_000;
const cwdLimit = 512 * 1024;
const separator = '\nTMUXES_PROJECT_PATHS\n';
const command = [
  'file="$HOME/.config/tmuxes/folders.json"',
  'if [ -f "$file" ]; then head -c ' + (folderLimit + 1) + ' "$file" || exit 1; fi',
  'printf ' + sshQuote('\\nTMUXES_PROJECT_PATHS\\n'),
  "tmux list-sessions -F '#{pid}:#{session_id}|#{session_created}|#{pane_current_path}' 2>/dev/null | head -c " + (cwdLimit + 1),
].join('; ');

type Metadata = { folders?: FolderPayload; paths?: string };
async function metadata(target: Target): Promise<Metadata> {
  // ConPTY has no reliable CWD in the session inventory. Preserve explicit
  // folder assignments but leave unassigned shells independent.
  if (target.kind === 'winlocal') return { folders: await readFolders(target) };
  const reply = await runTargetCommand(target, opts => commandArgv(target,
    ['sh', '-c', command, 'tmuxes-projects'], opts), {
    priority: 'bulk', memoryOnly: true, maxBytes: folderLimit + cwdLimit + 128, timeoutMs: 15_000,
  });
  const boundary = reply.stdout.indexOf(separator);
  if (reply.code !== 0 || boundary < 0) return {};
  const raw = reply.stdout.slice(0, boundary);
  if (Buffer.byteLength(raw) > folderLimit) return {};
  const folders = raw.trim() ? JSON.parse(raw) as FolderPayload : undefined;
  if (folders && (!Array.isArray(folders.folders) || !folders.assign || typeof folders.assign !== 'object')) return {};
  const paths = reply.stdout.slice(boundary + separator.length);
  return { folders, paths: Buffer.byteLength(paths) <= cwdLimit ? paths : undefined };
}

const label = (s: unknown): s is string => typeof s === 'string' && s.length <= 256 && !!s.trim() && !/\p{Cc}/u.test(s);

export function groupSessions(target: Target, sessions: SessionInfo[], { folders, paths }: Metadata) {
  const scope = [target.kind, target.id, target.host, target.port, target.user, target.distro];
  const groups = new Map<string, Project>();
  const byFolder = new Map<string, string>();
  for (const item of folders?.folders ?? []) {
    const folder = item as { id?: unknown; name?: unknown } | null;
    if (label(folder?.id) && label(folder.name)) byFolder.set(folder.id, folder.name);
  }
  const directories = new Map<string, string>();
  for (const line of paths?.split('\n') ?? []) {
    const match = /^(\d+:\$\d+\|\d+)\|(\/.*)$/.exec(line);
    if (match && !match[2].includes('\uFFFD')) directories.set(match[1], match[2]);
  }
  for (const session of sessions) {
    const assignment = folders?.assign[session.name];
    const folder = typeof assignment === 'string' && byFolder.get(assignment);
    const directory = session.identity && directories.get(session.identity + '|' + session.created);
    if (folder) {
      // The direct parent is the project. Renaming or reparenting the
      // folder must not orphan the user's task line or merge equal names.
      groups.set(session.name, { projectKind: 'folder', projectName: folder, projectId: hash(scope, 'folder', assignment) });
    } else if (directory && label(posix.basename(directory) || '/')) {
      groups.set(session.name, { projectKind: 'directory', projectName: posix.basename(directory) || '/',
        projectId: hash(scope, 'directory', directory) });
    } else {
      groups.set(session.name, { projectKind: 'session', projectName: session.name,
        projectId: hash(scope, 'session', session.identity ?? session.name, session.created) });
    }
  }
  return groups;
}

// listSessionSnapshot already coalesces browsers, gates SSH and invalidates
// its array on folder edits and SSH generation changes. Only the basename
// and opaque ID survive here; raw paths never enter a board or model request.
const bySnapshot = new WeakMap<SessionInfo[], Promise<Map<string, Project>>>();
export function sessionProjects(target: Target, sessions: SessionInfo[]) {
  const cached = bySnapshot.get(sessions);
  if (cached) return cached;
  const work = sessions.length
    ? metadata(target).then(data => groupSessions(target, sessions, data)).catch(() => groupSessions(target, sessions, {}))
    : Promise.resolve(new Map<string, Project>());
  bySnapshot.set(sessions, work);
  return work;
}
