# Terminal views in 0.2

A browser tab holds a random view identifier. A view keeps one WebSocket and PTY while switching between eligible sessions on a target. A parked PTY can be reused after navigating away. Concurrent tabs use independent tmux clients. The browser never supplies a client tty or PID for control.

On Linux, the PTY starts an existing exact session with a private launch marker in the client environment. A management job checks that marker against the processes reported by tmux, resolves the exact destination, verifies the tmux server and session ID when available, and checks the current session's detach policy. The destination is confirmed again after switching. An ambiguous or protected transition stops input until another successful selection or an explicit reconnect. The fallback uses independent exact attachments.

The client drains accepted paste frames before switching and coalesces pending selections. Input remains gated until the matching ready message. Output acknowledgements are batched after xterm parsing. A slow viewer can resynchronize from a complete snapshot. Parser backpressure is separate from viewer demand. Only an explicit redraw or a switch needs tmux client control. Existing session refreshes can report changes made inside tmux.

Management commands share the existing per-destination queue, with a bounded backlog, age-based priority and cancellation before dispatch. An in-flight command is never interrupted to switch sessions. The single conditional recovery of a previously established management transport is independent of terminal attachments.

## Regression checks

Run `npm test` and `npm run build`. On Linux or WSL, run `node scripts/test-terminal-views.mjs` from the workspace. The integration test creates a temporary home, a private tmux socket, twenty disposable sessions and a loopback HTTP server. A local executable stands in for SSH. The test fails if that executable is not selected. No cluster, credentials or external agent is needed.
