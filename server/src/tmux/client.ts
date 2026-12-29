import { commandArgv } from './builder.js';
import { runTargetCommand } from '../targetCommand.js';
import type { Target } from '../targets.js';

// The token is private to this PTY. Never trust a tty or PID sent by the browser.
// Test ownership on the target, in the same management job as switch-client.
// Neither the token nor another client's environment is returned by the target.
const CONTROL = [
  'set -eu',
  'nonce=$1; name=$2; identity=$3; operation=$4',
  'fmt="#{client_pid} #{client_tty} #{pid} #{session_id} #{destroy-unattached}"',
  'clients=$(tmux list-clients -F "$fmt") || exit 69',
  'found=',
  'while read -r pid tty server sid protect; do',
  '  case "$pid" in ""|*[!0-9]*) continue;; esac',
  '  [ -z "$5" ] || [ "$pid" = "$5" ] || continue',
  '  case "$tty" in /dev/*) ;; *) continue;; esac',
  '  grep -Fxzq "TMUXES_VIEW=$nonce" "/proc/$pid/environ" 2>/dev/null || continue',
  '  [ -z "$found" ] || exit 69',
  '  found=$tty; owner=$pid; instance=$server; old=$sid; policy=$protect',
  'done <<EOF',
  '$clients',
  'EOF',
  '[ -n "$found" ] || exit 69',
  'if [ "$operation" != redraw ]; then',
  '  dest=$(tmux display-message -p -t "=$name:" "#{pid}:#{session_id}") || exit 66',
  '  [ -z "$identity" ] || [ "$dest" = "$identity" ] || exit 66',
  '  case "$dest" in "$instance":\\$[0-9]*) ;; *) exit 66;; esac',
  '  next=${dest#*:}',
  '  if [ "$old" != "$next" ]; then',
  '    [ "$operation" = switch ] && [ "$policy" = off ] || exit 68',
  '    tmux switch-client -c "$found" -t "$next" || exit 66',
  '  fi',
  'else next=$old; fi',
  // display-message -c may format the invoking command's default session
  // instead of the attached client's session. Use the actual client table.
  'actual="$owner:$instance:$next"',
  'tmux list-clients -F "#{client_pid}:#{pid}:#{session_id}:#{client_tty}" | grep -Fxq "$actual:$found" || exit 72',
  'if [ "$operation" = redraw ] || [ "$operation" = switch ] && [ "$old" = "$next" ]; then tmux refresh-client -t "$found"; fi',
  'printf "%s\\n" "$actual"',
].join('\n');

export class ClientSwitchError extends Error {
  constructor(readonly reason: 'changed' | 'dedicated' | 'unavailable', message: string) { super(message); }
}

export async function controlClient(target: Target, token: string, name: string, identity: string,
  operation: 'switch' | 'verify' | 'redraw', signal: AbortSignal, knownPid?: number) {
  const result = await runTargetCommand(target, opts => commandArgv(target,
    ['sh', '-c', CONTROL, 'tmuxes-client', token, name, identity, operation, knownPid ? String(knownPid) : ''], opts),
    { timeoutMs: 8000, priority: 'control', memoryOnly: true, signal });
  const match = /^(\d+):(\d+):(\$\d+)$/.exec(result.stdout.trim());
  if (result.code === 66) throw new ClientSwitchError('changed', 'Session changed. Refresh the session list.');
  if (result.code === 68 || result.code === 69 || result.code === 72)
    throw new ClientSwitchError('dedicated', 'Cannot safely switch this client. Reopen manually in dedicated mode.');
  if (result.code !== 0 || !match)
    throw new ClientSwitchError('unavailable', 'Terminal control unavailable. Check the target connection.');
  return { clientPid: Number(match[1]), serverPid: Number(match[2]), identity: match[2] + ':' + match[3] };
}
