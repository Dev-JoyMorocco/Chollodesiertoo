/**
 * The one text-field style, shared by every form (contact, booking pickup), so
 * inputs look the same everywhere. `aria-invalid` turns the border red.
 */
export const FIELD_CLASS =
  'rounded-xl border border-dark/15 bg-white px-4 py-3 text-base text-dark outline-none ' +
  'focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30 ' +
  'aria-invalid:border-error';
