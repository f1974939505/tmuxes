import headless, { type ITerminalAddon } from '@xterm/headless';
import serialize from '@xterm/addon-serialize';
import unicode11 from '@xterm/addon-unicode11';
import type { PtyProcess } from './ptyProcess.js';

export interface ScreenSnapshot { cols: number; rows: number; data: string }

/** A terminal is a state machine, not a tail of a log file. */
export class TerminalScreen {
  private term: headless.Terminal;
  private serializer = new serialize.SerializeAddon();
  private disposed = false;
  private pendingBytes = 0;
  private paused = false;
  private waiting = new Set<() => void>();
  private pendingResize?: { cols: number; rows: number; applied: () => void };
  private resizing = false;

  constructor(cols: number, rows: number, private readonly flow?: (paused: boolean) => void) {
    this.term = new headless.Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true });
    this.term.loadAddon(this.serializer as unknown as ITerminalAddon);
    this.term.loadAddon(new unicode11.Unicode11Addon() as unknown as ITerminalAddon);
    this.term.unicode.activeVersion = '11';
    // Never wire onData back to the PTY: only the real browser answers queries.
  }

  write(data: string, forward: () => void): boolean {
    if (this.disposed) return false;
    const bytes = Buffer.byteLength(data);
    if (this.pendingBytes + bytes > 4 * 1024 * 1024) return false;
    this.pendingBytes += bytes;
    // Only throttle a saturated server parser, never a slow viewer.
    if (!this.paused && this.flow && this.pendingBytes >= 1024 * 1024) {
      this.paused = true;
      this.flow(true);
    }
    this.term.write(data, () => {
      this.pendingBytes -= bytes;
      if (this.disposed) return;
      if (this.paused && this.pendingBytes < 256 * 1024) {
        this.paused = false;
        this.flow?.(false);
      }
      forward();
      for (const check of [...this.waiting]) check();
    });
    return true;
  }

  resize(cols: number, rows: number, applied: () => void): void {
    this.term.write('', () => {
      if (this.disposed) return;
      this.term.resize(cols, rows);
      applied();
    });
  }

  resizePty(pty: Pick<PtyProcess, 'resize' | 'resizeOrdered'>, cols: number, rows: number, applied: () => void): void {
    this.pendingResize = { cols, rows, applied };
    this.flushResize(pty);
  }

  private flushResize(pty: Pick<PtyProcess, 'resize' | 'resizeOrdered'>): void {
    if (this.disposed || this.resizing || !this.pendingResize) return;
    const { cols, rows, applied } = this.pendingResize;
    this.pendingResize = undefined;
    if (this.term.cols === cols && this.term.rows === rows) return;
    this.resizing = true;
    const commit = () => this.resize(cols, rows, () => {
      applied();
      this.resizing = false;
      this.flushResize(pty);
    });
    try {
      if (pty.resizeOrdered) pty.resizeOrdered(cols, rows, commit);
      else {
        pty.resize(cols, rows);
        commit();
      }
    } catch {
      this.resizing = false; // The PTY may have just exited.
    }
  }

  snapshot(callback: (screen: ScreenSnapshot | null) => void): void {
    // These details are not covered by SerializeAddon (notably SGR mouse and
    // scroll margins). Keep private API usage here, pin xterm, and round-trip test.
    const core = (this.term as unknown as { _core: {
      _inputHandler: { _parser: { currentState: number } };
      coreMouseService: { activeEncoding: string };
      coreService: { isCursorHidden: boolean };
      _bufferService: { buffer: { scrollTop: number; scrollBottom: number } };
    } })._core;
    let armed = false, finished = false;
    const finish = (value: ScreenSnapshot | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer); this.waiting.delete(check); callback(value);
    };
    const check = () => {
      if (this.disposed) { finish(null); return; }
      if (!armed) return;
      // Do not split a CSI/OSC/DCS sequence between a snapshot and live bytes.
      if (core._inputHandler._parser.currentState !== 0) return;
      const buffer = this.term.buffer.active;
      const margins = core._bufferService.buffer;
      // SerializeAddon ends the normal buffer with the active SGR. Reset it
      // before DECSET 1049 fills the alternative buffer with that background.
      let data = '\x1bc' + this.serializer.serialize().replace('\x1b[?1049h', '\x1b[0m\x1b[?1049h');
      data += `\x1b[?1006${core.coreMouseService.activeEncoding === 'SGR' ? 'h' : 'l'}`;
      data += `\x1b[?25${core.coreService.isCursorHidden ? 'l' : 'h'}`;
      if (margins.scrollTop !== 0 || margins.scrollBottom !== this.term.rows - 1) {
        data += `\x1b[${margins.scrollTop + 1};${margins.scrollBottom + 1}r`;
      }
      if (this.term.modes.originMode || margins.scrollTop !== 0 || margins.scrollBottom !== this.term.rows - 1) {
        const row = buffer.cursorY - (this.term.modes.originMode ? margins.scrollTop : 0) + 1;
        data += `\x1b[${row};${buffer.cursorX + 1}H`;
      }
      finish({ cols: this.term.cols, rows: this.term.rows, data });
    };
    const timer = setTimeout(() => finish(null), 3000);
    this.waiting.add(check);
    this.term.write('', () => { armed = true; check(); });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const check of [...this.waiting]) check();
    this.term.dispose();
  }
}
