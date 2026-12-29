/** Shared WebSocket control-message types. Terminal bytes travel as BINARY
 *  frames; everything below travels as TEXT (JSON) frames. */

export type SshState = 'hostkey' | 'authfail' | 'refused' | 'timeout';

export type ClientControl =
  | { type: 'lifecycle'; event: 'freeze' | 'resume' | 'pageshow' | 'pagehide'; persisted?: boolean }
  | { type: 'visibility'; hidden: boolean; focused?: boolean }
  | { type: 'restored' }
  | { type: 'resize'; cols: number; rows: number; claim?: boolean }
  | { type: 'switch'; session: string; seq: number; identity?: string }
  | { type: 'redraw' }
  | { type: 'parsed'; bytes: number }
  | { type: 'ping' };

export type ServerControl =
  | { type: 'restore'; cols: number; rows: number; data: string; acknowledge?: boolean }
  | { type: 'geometry'; cols: number; rows: number }
  | { type: 'ready'; target: string; session: string; seq?: number; clientPid?: number; serverPid?: number; identity?: string; displayTicket?: string }
  | { type: 'moved'; session: string; identity: string }
  | { type: 'inputAck'; bytes: number }
  | { type: 'switchFailed'; seq: number; reason: 'invalid' | 'changed' | 'dedicated' | 'unavailable'; message: string }
  | { type: 'ssh'; state: SshState; message: string }
  | { type: 'error'; message: string }
  | { type: 'exit'; code: number | null }
  | { type: 'pong' };
