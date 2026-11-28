/**
 * Puts back what a backup has and the store no longer has.
 *
 *   node scripts/restore-metaobjects.mjs backups/metaobjects-….json          shows what it would restore
 *   node scripts/restore-metaobjects.mjs backups/metaobjects-….json --apply  restores it
 *
 * Restores:
 *   - deleted definitions (with their fields and dropdowns)
 *   - deleted fields on existing definitions
 *   - deleted entries, with all their values
 *   - values that are now empty but were filled in the backup
 * Never overwrites a value that is filled in the store today, so edits made
 * since the backup are kept.
 *
 * Must be run on the same store as the backup (file and product ids are
 * per store). A restored entry gets a new id, so a link from another entry to
 * it (e.g. Journey Day › review) has to be picked again in Admin; the script
 * lists those.
 */
import {readFileSync} from 'fs';
import {resolveStore, adminClient} from './store-env.mjs';

const APPLY = process.argv.includes('--apply');
const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) throw new Error('Give the backup file: node scripts/restore-metaobjects.mjs backups/metaobjects-….json');

const backup = JSON.parse(readFileSync(file, 'utf8'));
const store = resolveStore({preferNew: true});
if (backup.store !== store.domain) {
  throw new Error(`This backup is of ${backup.store}, but .env points at ${store.domain}. Restore it on the store it came from.`);
}
const gql = adminClient(store, '2026-07');

const filled = (v) => v != null && String(v).trim() !== '' && v !== '[]';
const fieldInput = (f) => ({
  key: f.key,
  name: f.name,
  description: f.description || undefined,
  required: f.required,
  type: f.type.name,
  validations: f.validations.map(({name, value}) => ({name, value})),
});

async function mutate(query, variables) {
  const d = await gql(query, variables);
  const errors = Object.values(d)[0]?.userErrors ?? [];
  if (errors.length) throw new Error(errors.map((e) => e.message).join('; '));
  return Object.values(d)[0];
}

const CREATE_DEFINITION = `#graphql
  mutation RestoreDefinition($definition: MetaobjectDefinitionCreateInput!) {
    metaobjectDefinitionCreate(definition: $definition) {
      metaobjectDefinition { id }
      userErrors { field message }
    }
  }`;
const ADD_FIELDS = `#graphql
  mutation RestoreFields($id: ID!, $definition: MetaobjectDefinitionUpdateInput!) {
    metaobjectDefinitionUpdate(id: $id, definition: $definition) {
      userErrors { field message }
    }
  }`;
const UPSERT = `#graphql
  mutation RestoreEntry($handle: MetaobjectHandleInput!, $metaobject: MetaobjectUpsertInput!) {
    metaobjectUpsert(handle: $handle, metaobject: $metaobject) {
      metaobject { id }
      userErrors { field message }
    }
  }`;

const live = await gql(`#graphql
  query RestoreCurrent {
    metaobjectDefinitions(first: 100) {
      nodes { id type fieldDefinitions { key } }
    }
  }`);
const liveDefs = Object.fromEntries(live.metaobjectDefinitions.nodes.map((d) => [d.type, d]));

async function liveEntries(type) {
  const out = {};
  let after = null;
  do {
    const d = await gql(`#graphql
      query RestoreEntries($type: String!, $after: String) {
        metaobjects(type: $type, first: 250, after: $after) {
          nodes { id handle fields { key value } }
          pageInfo { hasNextPage endCursor }
        }
      }`, {type, after});
    for (const n of d.metaobjects.nodes) out[n.handle] = Object.fromEntries(n.fields.map((x) => [x.key, x.value]));
    after = d.metaobjects.pageInfo.hasNextPage ? d.metaobjects.pageInfo.endCursor : null;
  } while (after);
  return out;
}

const steps = [];
const recreatedIds = {}; // old entry id → type/handle, for broken links

for (const def of backup.definitions) {
  const current = liveDefs[def.type];
  if (!current) {
    steps.push({label: `Recreate definition ${def.name} (${def.fieldDefinitions.length} fields)`, run: () => mutate(CREATE_DEFINITION, {
      definition: {
        type: def.type,
        name: def.name,
        description: def.description || undefined,
        displayNameKey: def.displayNameKey || undefined,
        access: {storefront: def.access?.storefront ?? 'PUBLIC_READ'},
        capabilities: {
          translatable: {enabled: Boolean(def.capabilities?.translatable?.enabled)},
          publishable: {enabled: Boolean(def.capabilities?.publishable?.enabled)},
        },
        fieldDefinitions: def.fieldDefinitions.map(fieldInput),
      },
    })});
  } else {
    const missing = def.fieldDefinitions.filter((f) => !current.fieldDefinitions.some((c) => c.key === f.key));
    if (missing.length) {
      steps.push({label: `Re-add ${def.name} fields: ${missing.map((f) => f.key).join(', ')}`, run: () => mutate(ADD_FIELDS, {
        id: current.id,
        definition: {fieldDefinitions: missing.map((f) => ({create: fieldInput(f)}))},
      })});
    }
  }

  const now = current ? await liveEntries(def.type) : {};
  for (const entry of backup.entries[def.type] ?? []) {
    const today = now[entry.handle];
    const fields = entry.fields
      .filter((f) => filled(f.value) && !(today && filled(today[f.key])))
      .map(({key, value}) => ({key, value}));
    if (!fields.length) continue;
    if (!today) recreatedIds[entry.id] = `${def.type}/${entry.handle}`;
    steps.push({
      label: today
        ? `Refill ${def.name} "${entry.handle}": ${fields.map((f) => f.key).join(', ')}`
        : `Recreate ${def.name} entry "${entry.handle}"`,
      run: () => mutate(UPSERT, {handle: {type: def.type, handle: entry.handle}, metaobject: {fields}}),
    });
  }
}

// Links from other entries to an entry that will get a new id.
const broken = [];
for (const [type, list] of Object.entries(backup.entries)) {
  for (const e of list) {
    for (const f of e.fields) {
      for (const [oldId, target] of Object.entries(recreatedIds)) {
        if (String(f.value ?? '').includes(oldId)) broken.push(`${type} "${e.handle}" › ${f.key} → ${target}`);
      }
    }
  }
}

console.log(`Backup: ${file}\n  of ${backup.store}, made ${backup.createdAt}\n`);
if (!steps.length) {
  console.log('Nothing to restore: the store has everything the backup has.');
  process.exit(0);
}
console.log(`TO RESTORE (${steps.length})`);
for (const s of steps) console.log(`  - ${s.label}`);
if (broken.length) {
  console.log('\nAfter restoring, pick these links again in Admin (the entry gets a new id):');
  for (const b of broken) console.log(`  - ${b}`);
}
if (!APPLY) {
  console.log('\nNothing was changed. Re-run with --apply to restore.');
  process.exit(0);
}
console.log('\nRestoring…');
let failed = 0;
for (const s of steps) {
  try {
    await s.run();
    console.log(`  ✓ ${s.label}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${s.label}\n      ${err.message}`);
  }
}
console.log(failed ? `\nDone with ${failed} failure(s).` : '\nDone.');
