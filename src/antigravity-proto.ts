import { UnionError } from './errors.js';

export const maxHistoryBlob = 8 * 1024 * 1024;
const invalid = () => new UnionError('HISTORY_FORMAT_ERROR', 'The local history contains an unsupported public payload.');
type Value = number | Uint8Array;
const empty = new Uint8Array();

function* fields(data: Uint8Array): Generator<[number, Value]> {
  if (data.length > maxHistoryBlob) throw invalid();
  let offset = 0, count = 0;
  const varint = (): number => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (offset >= data.length) throw invalid();
      const byte = data[offset++];
      value |= BigInt(byte & 127) << shift;
      if (!(byte & 128)) {
        if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid();
        return Number(value);
      }
    }
    throw invalid();
  };
  while (offset < data.length) {
    if (++count > 100000) throw invalid();
    const key = varint(), number = Math.floor(key / 8), wire = key % 8;
    if (number <= 0 || number >= 2 ** 29) throw invalid();
    if (wire === 0) yield [number, varint()];
    else if (wire === 1 || wire === 2 || wire === 5) {
      const size = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (size > data.length - offset) throw invalid();
      yield [number, data.subarray(offset, offset + size)];
      offset += size;
    } else throw invalid();
  }
}

function first(data: Uint8Array, number: number, fallback: Value = empty): Value {
  for (const [field, value] of fields(data)) if (field === number) return value;
  return fallback;
}
function bytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw invalid();
  return value;
}
function text(data: Uint8Array, number: number): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes(first(data, number))); }
  catch { throw invalid(); }
}

export function historyCreatedAt(metadata: unknown): string | null {
  if (metadata === null) return null;
  const timestamp = bytes(first(bytes(metadata), 1));
  if (!timestamp.length) return null;
  const seconds = first(timestamp, 1, 0);
  if (typeof seconds !== 'number' || !Number.isFinite(new Date(seconds * 1000).getTime())) throw invalid();
  return new Date(seconds * 1000).toISOString();
}

export function historyPublicText(payload: unknown, kind: number): string {
  const data = bytes(payload);
  if (first(data, 1, 0) !== kind) throw invalid();
  const branch = bytes(first(data, kind === 14 ? 19 : kind === 15 ? 20 : 94));
  // Only these observed public fields are decoded; hidden/tool/configuration fields remain opaque.
  if (kind === 15) return text(branch, 8) || text(branch, 1);
  if (kind === 82) return text(branch, 2);
  const query = text(branch, 1);
  if (query) return query;
  const fallback = text(branch, 2);
  if (fallback) return fallback;
  let chunks = '';
  for (const [number, value] of fields(branch)) if (number === 3) chunks += text(bytes(value), 1);
  return chunks;
}

export function historyTextPage(text: string, offset: number, budget: number, verifiedPosition?: number) {
  let start = verifiedPosition ?? 0, points = 0;
  if (verifiedPosition === undefined) {
    while (start < text.length && points < offset) { start += text.codePointAt(start)! > 0xffff ? 2 : 1; points++; }
    if (points !== offset) throw invalid();
  } else if (!Number.isSafeInteger(start) || start < 0 || start > text.length) throw invalid();
  let end = start, count = 0;
  while (end < text.length && count < budget) { end += text.codePointAt(end)! > 0xffff ? 2 : 1; count++; }
  return { text: text.slice(start, end), count, truncated: end < text.length, utf16_end: end };
}
