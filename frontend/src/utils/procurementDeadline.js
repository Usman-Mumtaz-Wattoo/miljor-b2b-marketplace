import { parseDeadline } from './parseDeadline.js';

/**
 * Formats an API deadline (ISO UTC string, MySQL UTC DATETIME string, epoch ms, or Date)
 * into a browser-compatible local `YYYY-MM-DDTHH:mm` string for `<input type="datetime-local">`.
 * Returns '' for empty or invalid values.
 */
export function toLocalDateTimeInput(value) {
  if (value === null || value === undefined || value === '') return '';
  const ts = parseDeadline(value);
  if (!Number.isFinite(ts)) return '';
  const local = new Date(ts - new Date(ts).getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

/**
 * Validates and serializes a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm`)
 * into an explicit UTC ISO-8601 string (`...Z`) matching `procurementRequestPolicy.js`.
 * Returns `null` when empty; throws a clear user-facing Error when malformed.
 */
export function serializeLocalDeadlineToIso(value, fieldLabel = 'quotation closing date and time') {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`Please enter a valid ${fieldLabel}.`);
  }
  return parsed.toISOString();
}
