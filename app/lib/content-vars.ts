/**
 * Numbers that appear inside texts, kept once in Admin › Site Settings.
 *
 * Any text from Shopify (Website Text, FAQ answers, Value Props, comparison
 * rows, Page Sections) can write `{deposit}`, `{hours}` or `{max}` instead of
 * typing the number, e.g. "Book your spot with {deposit}%". Changing the Site
 * Settings field then updates every text at once. Texts that still contain the
 * number itself keep working unchanged.
 */

/** Used when the Site Settings field is blank — today's values. */
export const DEFAULT_DEPOSIT_PERCENT = 20;
export const DEFAULT_FREE_CANCELLATION_HOURS = 48;
export const DEFAULT_MAX_GROUP_SIZE = 17;

export type ContentVars = {deposit: number; hours: number; max: number};

type SettingsNumbers = {
  depositPercent?: number | null;
  freeCancellationHours?: number | null;
  maxGroupSize?: number | null;
} | null | undefined;

/** A positive whole number from Admin, or the default when blank or invalid. */
function positive(value: number | null | undefined, fallback: number) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

export function contentVars(settings: SettingsNumbers): ContentVars {
  return {
    deposit: positive(settings?.depositPercent, DEFAULT_DEPOSIT_PERCENT),
    hours: positive(settings?.freeCancellationHours, DEFAULT_FREE_CANCELLATION_HOURS),
    max: positive(settings?.maxGroupSize, DEFAULT_MAX_GROUP_SIZE),
  };
}

const PLACEHOLDER = /\{(deposit|hours|max)\}/g;

export function fillText(text: string, vars: ContentVars): string {
  return text.includes('{') ? text.replace(PLACEHOLDER, (_, name: keyof ContentVars) => String(vars[name])) : text;
}

/**
 * Fills the placeholders in every string of a loader's data (plain objects and
 * arrays only). Image URLs and ids never contain them, so they pass through.
 */
export function fillContentVars<T>(data: T, vars: ContentVars): T {
  if (typeof data === 'string') return fillText(data, vars) as T;
  if (Array.isArray(data)) return data.map((item) => fillContentVars(item, vars)) as T;
  if (data && typeof data === 'object') {
    const proto = Object.getPrototypeOf(data);
    if (proto !== Object.prototype && proto !== null) return data;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) out[key] = fillContentVars(value, vars);
    return out as T;
  }
  return data;
}
