import { randomUUID } from 'node:crypto';
import type { Billing, CallCharge, Charge } from './types.js';

const validNumber = (n: number) => Number.isFinite(n) && n >= 0;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const maxEntries = 200;

export function emptyBilling(): Billing { return { total: 0, calls: 0, unknown: 0, entries: [] }; }

export function parseCall(value: CallCharge): CallCharge {
  const { id, at, model, kind, projectName, basis, input, cached, output, cost } = value;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !count(at)
      || typeof model !== 'string' || !/^[\w.][\w.:/-]{0,159}$/.test(model)
      || !['test', 'summary'].includes(kind) || !['official','custom','reported','unknown'].includes(basis)
      || (projectName !== undefined && (typeof projectName !== 'string' || projectName.length > 512 || /\p{Cc}/u.test(projectName)))
      || [input,cached,output].some(n => n !== null && !count(n))
      || (cost !== null && !validNumber(cost))) throw new Error('Invalid billing entry');
  return Object.freeze({ id, at, model, kind, projectName, basis, input, cached, output, cost });
}

export function parseBilling(value?: Billing): Billing {
  if (value === undefined) return emptyBilling();
  const { total, calls, unknown, resetAt, entries } = value;
  if (!validNumber(total) || !count(calls) || !count(unknown) || unknown > calls ||
      (resetAt !== undefined && !count(resetAt)) || !Array.isArray(entries) || entries.length > maxEntries)
    throw new Error('Invalid billing data');
  return { total, calls, unknown, resetAt, entries: entries.map(parseCall) };
}

export function appendCharge(prev: Billing, charge: Charge, projectName?: string): Billing {
  const item = parseCall({ ...charge, id: randomUUID(), at: Date.now(),
    kind: projectName === undefined ? 'test' : 'summary', projectName });
  return { ...prev, total: Number((prev.total + (item.cost ?? 0)).toFixed(12)), calls: prev.calls + 1,
    unknown: prev.unknown + Number(item.cost === null), entries: [item, ...prev.entries.slice(0, maxEntries-1)] };
}
