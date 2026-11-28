/**
 * Checks every metaobject in the store and cleans up the schema.
 *
 *   node scripts/clean-metaobjects.mjs                  report only, changes nothing
 *   node scripts/clean-metaobjects.mjs --apply          + the changes that are safe any time
 *   node scripts/clean-metaobjects.mjs --apply --after-deploy
 *                                                       + the changes that need the
 *                                                         `metaobject-cleanup` code live
 *
 * Any time (--apply):
 *   - deletes Website Text entries that a Page Section field (or Site Settings)
 *     already overrides — only when that field is filled, so the site keeps
 *     showing the same text
 *   - deletes the Website Text keys and the Page Section no page reads
 *   - deletes the Partner definition and its entries (section removed)
 *   - deletes fields no page reads
 *   - adds dropdown choices to Review `placement` and Page Section `key`
 *
 * After the new code is live on Oxygen (--after-deploy):
 *   - replaces the deposit / cancellation hours / group size typed in texts
 *     with {deposit} / {hours} / {max} (filled from Site Settings)
 *   - Camp Tier `price_value` "+€15" becomes "+€{delta}" (from the variant prices)
 *   - deletes Camp Tier `price_delta`
 *   Running these before the code is live shows "{deposit}" on the site.
 *
 * Read the report before passing --apply: every change is listed there first.
 * --apply first saves a full backup to backups/ (see backup-metaobjects.mjs).
 * Uses the store in .env (NEW_* pair when set, see store-env.mjs; --source forces
 * SHOPIFY_*). Needs an Admin token with read_/write_metaobjects,
 * read_/write_metaobject_definitions and read_products.
 */
import {readdirSync, readFileSync, statSync} from 'fs';
import {join, dirname} from 'path';
import {fileURLToPath} from 'url';
import {resolveStore, adminClient} from './store-env.mjs';
import {backupMetaobjects} from './backup-metaobjects.mjs';

const APPLY = process.argv.includes('--apply');
const AFTER_DEPLOY = process.argv.includes('--after-deploy');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const store = resolveStore({preferNew: true});
const gql = adminClient(store, '2026-07');

// ── What the code reads (keep in sync with app/) ────────────────────────────

/** Website Text key → the value that wins over it on the site. */
const OVERRIDDEN_TEXTS = {
  'about.values_eyebrow':    ['about.values', 'eyebrow'],
  'about.values_heading':    ['about.values', 'heading'],
  'about.hero_cta':          ['about.hero', 'label_primary'],
  'blog.heading':            ['blog.index', 'heading'],
  'blog.hero_subtext':       ['blog.index', 'subheading'],
  'blog.empty_body':         ['blog.index', 'body'],
  'blog.empty_cta':          ['blog.index', 'label_primary'],
  'booking.hero_heading':    ['booking.hero', 'heading'],
  'booking.hero_subtext':    ['booking.hero', 'subheading'],
  'reviews.heading':         ['reviews.index', 'heading'],
  'reviews.hero_heading':    ['reviews.hero', 'heading'],
  'reviews.hero_subtext':    ['reviews.hero', 'subheading'],
  'faq.hero_heading':        ['faq.hero', 'heading'],
  'faq.hero_subtext':        ['faq.hero', 'subheading'],
  'post.recent_eyebrow':     ['blog.post', 'eyebrow'],
  'post.recent_heading':     ['blog.post', 'heading'],
  'post.recent_subtitle':    ['blog.post', 'subheading'],
  'post.see_all':            ['blog.post', 'label_primary'],
  'contact.heading':         ['contact.hero', 'heading'],
  'contact.hero_subtext':    ['contact.hero', 'subheading'],
  'contact.whatsapp_heading':['contact.whatsapp', 'heading'],
  'contact.whatsapp_body':   ['contact.whatsapp', 'body'],
  'contact.whatsapp_cta':    ['contact.whatsapp', 'label_primary'],
  'contact.social_heading':  ['contact.social', 'heading'],
  'contact.form_heading':    ['contact.form', 'heading'],
  'contact.form_body':       ['contact.form', 'body'],
  'contact.form_cta':        ['contact.form', 'label_primary'],
  'about.stat_rating':       ['@site_settings', 'rating_count_label'],
};

const DEAD_TEXT_KEYS = [
  'about.network_eyebrow',
  'about.network_heading',
  'about.network_subtext',
  'post.back_to_journal',
  'booking.vehicle_one',   // "1 Vehicle" line removed from the booking summary
  'blog.eyebrow',
  'contact.eyebrow',
  'contact.form_disabled', // the contact form is always on now
];
const DEAD_SECTION_KEYS = ['about.network'];
const DEAD_TYPES = ['partner'];

/** Fields no page reads. Deleting a field deletes its value in every entry. */
const UNUSED_FIELDS = {
  tour_route: ['hero_image', 'seo_description', 'product'],
  review: ['verified'],
  site_settings: ['hero_video', 'hero_poster'],
};
const UNUSED_AFTER_DEPLOY = {camp_tier: ['price_delta']};

/** Page Section keys the site reads. */
const SECTION_KEYS = [
  'about.hero', 'about.partners', 'about.story', 'about.supports', 'about.values',
  'blog.index', 'blog.post', 'booking.hero',
  'contact.form', 'contact.hero', 'contact.social', 'contact.whatsapp', 'faq.hero',
  'home.camps', 'home.comparison', 'home.faq', 'home.gallery', 'home.included',
  'home.journey', 'home.routes', 'home.testimonials', 'home.trust', 'home.why_us',
  'reviews.hero', 'reviews.index',
];
const REVIEW_PLACEMENTS = ['home', 'reviews', 'booking', 'why_us', 'camp', 'included', 'journey'];

/** Allowed `icon` values per Value Prop group (why_us takes an emoji). */
const ICONS = {trust: ['check', 'star', 'heart'], about_values: ['minibus', 'landscape', 'card', 'heart']};

/** Fields whose text may contain the deposit / hours / group size. Reviews are
 * customers' words and stay as written. */
const NUMBER_FIELDS = {
  ui_string: ['value'],
  faq_item: ['question', 'answer'],
  value_prop: ['title', 'body'],
  comparison_row: ['usual', 'ours'],
  checklist_item: ['text', 'subtitle'],
  page_section: ['eyebrow', 'heading', 'subheading', 'body', 'body_secondary', 'statement', 'label_primary', 'label_secondary', 'heading_lines'],
  camp_tier: ['features', 'best_for_text'],
  tour_route: ['description_lines'],
  journey_day: ['paragraphs', 'highlights'],
};

/** Fields an entry is useless without. */
const REQUIRED = {
  faq_item: ['question', 'answer', 'group'],
  review: ['quote', 'author_name'],
  value_prop: ['title', 'group'],
  checklist_item: ['text', 'group'],
  tour_route: ['title', 'image'],
  camp_tier: ['name', 'image'],
  journey_day: ['title', 'route', 'review'],
  gallery_item: ['kind'],
  comparison_row: ['usual', 'ours'],
  page_section: ['key'],
  ui_string: ['key', 'value'],
};

// ── Admin API ───────────────────────────────────────────────────────────────

async function loadDefinitions() {
  const d = await gql(`#graphql
    query Defs {
      metaobjectDefinitions(first: 100) {
        nodes {
          id type name metaobjectsCount
          fieldDefinitions { key name required type { name } validations { name value } }
        }
      }
    }`);
  return d.metaobjectDefinitions.nodes;
}

async function loadEntries(type) {
  const out = [];
  let after = null;
  do {
    const d = await gql(`#graphql
      query Entries($type: String!, $after: String) {
        metaobjects(type: $type, first: 250, after: $after) {
          nodes { id handle fields { key value } }
          pageInfo { hasNextPage endCursor }
        }
      }`, {type, after});
    out.push(...d.metaobjects.nodes);
    after = d.metaobjects.pageInfo.hasNextPage ? d.metaobjects.pageInfo.endCursor : null;
  } while (after);
  return out.map((n) => ({...n, f: Object.fromEntries(n.fields.map((x) => [x.key, x.value]))}));
}

async function loadTourProduct(handle) {
  const d = await gql(`#graphql
    query Tour($query: String!) {
      products(first: 1, query: $query) {
        nodes {
          handle
          variants(first: 100) { nodes { price selectedOptions { name value } } }
        }
      }
    }`, {query: `handle:${handle}`});
  return d.products.nodes[0] ?? null;
}

const MUTATIONS = {
  update: `#graphql
    mutation Update($id: ID!, $metaobject: MetaobjectUpdateInput!) {
      metaobjectUpdate(id: $id, metaobject: $metaobject) { userErrors { field message } }
    }`,
  delete: `#graphql
    mutation Delete($id: ID!) {
      metaobjectDelete(id: $id) { userErrors { field message } }
    }`,
  deleteDefinition: `#graphql
    mutation DeleteDefinition($id: ID!) {
      metaobjectDefinitionDelete(id: $id) { userErrors { field message } }
    }`,
  updateDefinition: `#graphql
    mutation UpdateDefinition($id: ID!, $definition: MetaobjectDefinitionUpdateInput!) {
      metaobjectDefinitionUpdate(id: $id, definition: $definition) { userErrors { field message } }
    }`,
};

async function run(kind, variables) {
  const d = await gql(MUTATIONS[kind], variables);
  const errors = Object.values(d)[0]?.userErrors ?? [];
  if (errors.length) throw new Error(errors.map((e) => e.message).join('; '));
}

// ── Code scan ───────────────────────────────────────────────────────────────

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
  });
}
const source = walk(join(ROOT, 'app')).map((p) => readFileSync(p, 'utf8')).join('\n');
const inCode = (s) => source.includes(`'${s}'`) || source.includes(`"${s}"`) || source.includes(`\`${s}\``);
const codeTextKeys = new Set([
  ...[...source.matchAll(/\bt\(\s*['"]([a-z0-9_]+\.[a-z0-9_.]+)['"]/g)].map((m) => m[1]),
  ...[...source.matchAll(/\[\s*'([a-z]+\.[a-z0-9_.]+)'\s*,\s*'/g)].map((m) => m[1]),
]);

// ── Helpers ─────────────────────────────────────────────────────────────────

const filled = (v) => {
  if (v == null) return false;
  const s = String(v).trim();
  return s !== '' && s !== '[]' && s !== 'null';
};
const short = (v, n = 70) => {
  const s = String(v ?? '').replace(/\s+/g, ' ');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const slug = (s) => s.toLowerCase().replace(/\s+camp$/, '').trim().replace(/\s+/g, '-');

const report = {problems: [], info: []};
const problem = (t) => report.problems.push(t);
const info = (t) => report.info.push(t);
const plan = [];
const todo = (when, label, kind, variables) => plan.push({when, label, kind, variables});

// ── Load ────────────────────────────────────────────────────────────────────

console.log(`Store: ${store.domain}  (${store.which === 'new' ? 'NEW_* in .env' : 'SHOPIFY_* in .env'})`);
console.log(APPLY ? `Mode: APPLY${AFTER_DEPLOY ? ' + after-deploy' : ''}\n` : 'Mode: report only (nothing is changed)\n');

// `shopify--…` types belong to Shopify itself (e.g. Knowledge Base Facts for
// its AI features), not to this site — never report or touch them.
const defs = (await loadDefinitions()).filter((d) => !d.type.startsWith('shopify--'));
const defByType = Object.fromEntries(defs.map((d) => [d.type, d]));
const entries = {};
for (const d of defs) entries[d.type] = await loadEntries(d.type);

// ── 1. Overview ─────────────────────────────────────────────────────────────

console.log('METAOBJECTS');
for (const d of defs) {
  const used = inCode(d.type);
  console.log(`  ${d.name.padEnd(18)} ${d.type.padEnd(16)} ${String(entries[d.type].length).padStart(4)} entries${used ? '' : '   ← no page reads this type'}`);
  if (!used && !DEAD_TYPES.includes(d.type)) problem(`${d.name} (${d.type}) is not read by any page.`);
}
console.log('');

const site = entries.site_settings?.[0]?.f ?? {};
const num = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
const VARS = {deposit: num(site.deposit_percent, 20), hours: num(site.free_cancellation_hours, 48), max: num(site.max_group_size, 17)};
for (const [k, field] of [['deposit', 'deposit_percent'], ['hours', 'free_cancellation_hours'], ['max', 'max_group_size']]) {
  if (!filled(site[field])) problem(`Site Settings ${field} is blank — the site uses ${VARS[k]}.`);
}
if ((entries.site_settings ?? []).length > 1) problem(`There are ${entries.site_settings.length} Site Settings entries; the site only reads the first.`);

// ── 2. Duplicate texts ──────────────────────────────────────────────────────

const sectionsByKey = {};
for (const e of entries.page_section ?? []) {
  const k = e.f.key;
  if (!k) continue;
  if (sectionsByKey[k]) problem(`Two Page Sections have the key "${k}" (${sectionsByKey[k].handle}, ${e.handle}); only one is shown.`);
  else sectionsByKey[k] = e;
}
const textsByKey = {};
for (const e of entries.ui_string ?? []) {
  const k = e.f.key;
  if (!k) continue;
  if (textsByKey[k]) problem(`Two Website Text entries have the key "${k}" (${textsByKey[k].handle}, ${e.handle}).`);
  else textsByKey[k] = e;
}

for (const [key, [sectionKey, field]] of Object.entries(OVERRIDDEN_TEXTS)) {
  const text = textsByKey[key];
  if (!text) continue;
  const winner = sectionKey === '@site_settings' ? site[field] : sectionsByKey[sectionKey]?.f[field];
  const where = sectionKey === '@site_settings' ? `Site Settings › ${field}` : `Page Section ${sectionKey} › ${field}`;
  if (filled(winner)) {
    todo('now', `Delete Website Text "${key}" — ${where} is shown instead ("${short(winner, 40)}")`, 'delete', {id: text.id});
  } else {
    info(`Website Text "${key}" is what the site shows, because ${where} is empty. Kept. Copy it into ${where} if you want one place to edit.`);
  }
}

// ── 3. Unused entries, types and fields ─────────────────────────────────────

for (const key of DEAD_TEXT_KEYS) {
  if (textsByKey[key]) todo('now', `Delete Website Text "${key}" — no page uses it`, 'delete', {id: textsByKey[key].id});
}
for (const key of DEAD_SECTION_KEYS) {
  if (sectionsByKey[key]) todo('now', `Delete Page Section "${key}" — no page uses it`, 'delete', {id: sectionsByKey[key].id});
}
for (const type of DEAD_TYPES) {
  const def = defByType[type];
  if (!def) continue;
  for (const e of entries[type]) todo('now', `Delete ${def.name} entry "${e.handle}"`, 'delete', {id: e.id});
  todo('now', `Delete the ${def.name} definition — no page uses it`, 'deleteDefinition', {id: def.id});
}

const deleteFields = (group, when) => {
  for (const [type, keys] of Object.entries(group)) {
    const def = defByType[type];
    if (!def) continue;
    const present = keys.filter((k) => def.fieldDefinitions.some((f) => f.key === k));
    if (!present.length) continue;
    const withData = present.map((k) => `${k}${entries[type].some((e) => filled(e.f[k])) ? ' (has values)' : ''}`);
    todo(when, `Delete ${def.name} fields: ${withData.join(', ')}`, 'updateDefinition', {
      id: def.id,
      definition: {fieldDefinitions: present.map((key) => ({delete: {key}}))},
    });
  }
};
deleteFields(UNUSED_FIELDS, 'now');
deleteFields(UNUSED_AFTER_DEPLOY, 'after');

// Fields in Admin that nothing in the code mentions (beyond the known list).
const known = new Set([
  ...Object.entries({...UNUSED_FIELDS, ...UNUSED_AFTER_DEPLOY}).flatMap(([t, ks]) => ks.map((k) => `${t}.${k}`)),
  // Admin-only helpers set by organize-schema.mjs, never shown on the site.
  'ui_string.note', 'ui_string.label', 'ui_string.group',
]);
for (const d of defs) {
  if (DEAD_TYPES.includes(d.type)) continue;
  for (const f of d.fieldDefinitions) {
    if (!known.has(`${d.type}.${f.key}`) && !inCode(f.key)) problem(`${d.name} › ${f.key}: no page reads this field.`);
  }
}

// Website Text keys in the store that the code never asks for, and the reverse.
for (const key of Object.keys(textsByKey)) {
  if (!codeTextKeys.has(key) && !inCode(key) && !DEAD_TEXT_KEYS.includes(key)) {
    info(`Website Text "${key}" is not used in the code. Check it, then delete it with scripts/delete-orphan-strings.mjs.`);
  }
}
const missing = [...codeTextKeys].filter((k) => !textsByKey[k]);
if (missing.length) info(`${missing.length} texts used by the code have no Website Text entry yet (the site shows the English default): ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ', …' : ''}. Run scripts/organize-schema.mjs to create them.`);

// ── 4. Values that must match the code ──────────────────────────────────────

for (const e of entries.page_section ?? []) {
  if (e.f.key && !SECTION_KEYS.includes(e.f.key) && !DEAD_SECTION_KEYS.includes(e.f.key)) {
    problem(`Page Section "${e.handle}" has key "${e.f.key}", which no page reads (typo?).`);
  }
}
for (const key of SECTION_KEYS) {
  if (!sectionsByKey[key]) info(`No Page Section "${key}" — that section shows its English default.`);
}

const placementsInStore = new Set();
for (const e of entries.review ?? []) {
  let list = [];
  try { list = JSON.parse(e.f.placement || '[]'); } catch { list = [e.f.placement]; }
  for (const p of list) {
    placementsInStore.add(p);
    if (!REVIEW_PLACEMENTS.includes(p)) problem(`Review "${e.handle}" has placement "${p}", which no page reads (typo?).`);
  }
  if (e.f.rating && !(Number(e.f.rating) >= 1 && Number(e.f.rating) <= 5)) problem(`Review "${e.handle}" has rating ${e.f.rating} (must be 1–5).`);
}

for (const e of entries.value_prop ?? []) {
  const allowed = ICONS[e.f.group];
  if (allowed && filled(e.f.icon) && !allowed.includes(e.f.icon) && !filled(e.f.icon_image)) {
    problem(`Value Prop "${e.handle}" (${e.f.group}) has icon "${e.f.icon}"; allowed: ${allowed.join(', ')} — or upload icon_image. The site shows a default icon.`);
  }
}

// Required fields and same sort_order inside a group.
for (const [type, keys] of Object.entries(REQUIRED)) {
  for (const e of entries[type] ?? []) {
    const empty = keys.filter((k) => !filled(e.f[k]));
    if (empty.length) problem(`${defByType[type]?.name ?? type} "${e.handle}" is missing: ${empty.join(', ')}.`);
  }
}
for (const type of ['faq_item', 'value_prop', 'checklist_item', 'tour_route', 'camp_tier', 'gallery_item', 'comparison_row', 'journey_day']) {
  const seen = {};
  for (const e of entries[type] ?? []) {
    if (!filled(e.f.sort_order)) continue;
    const k = `${e.f.group ?? ''}#${e.f.sort_order}`;
    if (seen[k]) info(`${defByType[type].name} "${seen[k]}" and "${e.handle}" both have sort_order ${e.f.sort_order}${e.f.group ? ` in ${e.f.group}` : ''} — their order is random.`);
    else seen[k] = e.handle;
  }
}

// Dropdowns.
const addChoices = (type, field, values) => {
  const def = defByType[type];
  const fd = def?.fieldDefinitions.find((f) => f.key === field);
  if (!fd || fd.validations.some((v) => v.name === 'choices')) return;
  todo('now', `${def.name} › ${field}: dropdown with ${values.length} choices`, 'updateDefinition', {
    id: def.id,
    definition: {fieldDefinitions: [{update: {key: field, validations: [{name: 'choices', value: JSON.stringify(values)}]}}]},
  });
};
// Keep any value already in use, so no entry becomes invalid.
addChoices('review', 'placement', [...new Set([...REVIEW_PLACEMENTS, ...placementsInStore])].filter(Boolean));
addChoices('page_section', 'key', [...new Set([...SECTION_KEYS, ...Object.keys(sectionsByKey).filter((k) => !DEAD_SECTION_KEYS.includes(k))])]);

// ── 5. Camp prices against the product ──────────────────────────────────────

const tour = await loadTourProduct(site.tour_product_handle || '3-day-sahara-tour');
if (!tour) {
  problem(`Tour product "${site.tour_product_handle || '3-day-sahara-tour'}" not found — booking prices cannot load.`);
} else {
  const byRoute = {};
  for (const v of tour.variants.nodes) {
    const opt = (n) => v.selectedOptions.find((o) => o.name === n)?.value;
    if (!opt('Route') || !opt('Camp Tier')) continue;
    (byRoute[slug(opt('Route'))] ??= {})[slug(opt('Camp Tier'))] = Number(v.price);
  }
  if (!Object.keys(byRoute).length) problem('The tour product has no variants with options "Route" and "Camp Tier".');
  for (const route of Object.keys(byRoute)) {
    if (!(entries.tour_route ?? []).some((r) => r.handle === route)) problem(`Tour product route "${route}" has no Tour Route entry with that handle.`);
  }
  for (const camp of entries.camp_tier ?? []) {
    const surcharges = Object.entries(byRoute)
      .filter(([, prices]) => prices[camp.handle] !== undefined)
      .map(([route, prices]) => [route, prices[camp.handle] - Math.min(...Object.values(prices))]);
    if (!surcharges.length) {
      problem(`Camp Tier "${camp.handle}" matches no "Camp Tier" option on the tour product.`);
      continue;
    }
    const lowest = Math.min(...surcharges.map(([, s]) => s));
    if (new Set(surcharges.map(([, s]) => s)).size > 1) info(`Camp "${camp.handle}" costs a different extra per route (${surcharges.map(([r, s]) => `${r} +${s}`).join(', ')}). Booking uses each route's own; the home card shows the lowest.`);
    if (filled(camp.f.price_delta) && Number(camp.f.price_delta) !== lowest) problem(`Camp "${camp.handle}" price_delta is ${camp.f.price_delta} but the variants say +${lowest}. Today's booking summary uses ${camp.f.price_delta}; checkout charges +${lowest}.`);

    const pv = camp.f.price_value ?? '';
    const m = pv.match(/^(\D*?)(\d+(?:[.,]\d+)?)(\D*)$/);
    if (lowest > 0 && m && !pv.includes('{delta}')) {
      const next = `${m[1]}{delta}${m[3]}`;
      const note = Number(m[2].replace(',', '.')) === lowest ? '' : `  ⚠ card will show ${lowest} instead of ${m[2]}`;
      todo('after', `Camp Tier "${camp.handle}" price_value: "${pv}" → "${next}"${note}`, 'update', {id: camp.id, metaobject: {fields: [{key: 'price_value', value: next}]}});
    }
  }
}

// ── 6. Numbers typed in texts ───────────────────────────────────────────────

const B = '(?<![\\d.,€$£])';
const RULES = [
  [new RegExp(`${B}${VARS.deposit}(?=\\s?%)`, 'g'), '{deposit}'],
  [new RegExp(`${B}${VARS.hours}(?=\\s?(?:h\\b|hrs?\\b|hours?\\b|-hours?\\b|horas?\\b|heures?\\b|Stunden\\b|ore\\b))`, 'g'), '{hours}'],
  // Not a decimal ("17.5"), a percentage or a price ("17 €").
  [new RegExp(`${B}${VARS.max}(?![\\d%€]|[.,]\\d|\\s?€)`, 'g'), '{max}'],
];
const withPlaceholders = (s) => RULES.reduce((acc, [re, to]) => acc.replace(re, to), s);

for (const [type, fields] of Object.entries(NUMBER_FIELDS)) {
  for (const e of entries[type] ?? []) {
    const changes = [];
    for (const field of fields) {
      const before = e.f[field];
      if (!filled(before)) continue;
      const after = withPlaceholders(before);
      if (after !== before) changes.push({key: field, value: after, before});
    }
    if (!changes.length) continue;
    const name = type === 'ui_string' ? `Website Text "${e.f.key}"` : type === 'page_section' ? `Page Section "${e.f.key}"` : `${defByType[type].name} "${e.handle}"`;
    for (const c of changes) {
      todo('after', `${name} › ${c.key}:\n        "${short(c.before, 110)}"\n      → "${short(c.value, 110)}"`, 'update', {id: e.id, metaobject: {fields: [{key: c.key, value: c.value}]}});
    }
  }
}

// ── Report ──────────────────────────────────────────────────────────────────

const now = plan.filter((p) => p.when === 'now');
const after = plan.filter((p) => p.when === 'after');

console.log(`PROBLEMS (${report.problems.length})`);
for (const p of report.problems) console.log(`  ✗ ${p}`);
if (!report.problems.length) console.log('  none');
console.log(`\nNOTES (${report.info.length})`);
for (const p of report.info) console.log(`  · ${p}`);
console.log(`\nCHANGES SAFE ANY TIME — --apply (${now.length})`);
for (const p of now) console.log(`  - ${p.label}`);
console.log(`\nCHANGES AFTER THE NEW CODE IS LIVE — --apply --after-deploy (${after.length})`);
console.log(`  Numbers from Site Settings: deposit ${VARS.deposit}%, ${VARS.hours}h, max ${VARS.max}. Check each line below.`);
for (const p of after) console.log(`  - ${p.label}`);

if (!APPLY) {
  console.log('\nNothing was changed. Re-run with --apply (and later --after-deploy) to make the changes above.');
  process.exit(0);
}

const toRun = AFTER_DEPLOY ? [...now, ...after] : now;
if (!toRun.length) {
  console.log('\nNothing to change.');
  process.exit(0);
}

// A full backup before the first change; no backup, no changes.
let backup;
try {
  backup = await backupMetaobjects(gql, store.domain);
} catch (err) {
  console.log(`\nBackup failed, nothing was changed: ${err.message}`);
  process.exit(1);
}
console.log(`\nBackup saved: ${backup.file}\n  (${backup.definitions} definitions, ${backup.entries} entries — undo with: node scripts/restore-metaobjects.mjs <that file> --apply)`);
// Entries first (a definition with entries cannot be deleted, and about.network
// must be gone before Page Section key gets its dropdown), definitions last.
const ORDER = {delete: 0, update: 1, updateDefinition: 2, deleteDefinition: 3};
toRun.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
console.log(`\nApplying ${toRun.length} changes…`);
let failed = 0;
for (const p of toRun) {
  try {
    await run(p.kind, p.variables);
    console.log(`  ✓ ${p.label.split('\n')[0]}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${p.label.split('\n')[0]}\n      ${err.message}`);
  }
}
console.log(failed ? `\nDone with ${failed} failure(s).` : '\nDone.');
if (!AFTER_DEPLOY && after.length) console.log(`${after.length} changes wait for --after-deploy.`);
