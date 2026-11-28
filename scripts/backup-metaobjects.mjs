/**
 * Full backup of the store's metaobjects: every definition (fields, types,
 * descriptions, dropdown choices) and every entry, Website Text included.
 *
 *   node scripts/backup-metaobjects.mjs
 *
 * Writes backups/metaobjects-<store>-<date>.json (git-ignored). Restore with
 * scripts/restore-metaobjects.mjs. clean-metaobjects.mjs calls this
 * automatically before it changes anything.
 *
 * Files (images, videos) are not copied: entries keep their file ids, and the
 * files themselves stay in Admin › Content › Files.
 */
import {mkdirSync, writeFileSync} from 'fs';
import {join, dirname} from 'path';
import {fileURLToPath} from 'url';
import {resolveStore, adminClient} from './store-env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function backupMetaobjects(gql, domain) {
  const defs = await gql(`#graphql
    query BackupDefinitions {
      metaobjectDefinitions(first: 100) {
        nodes {
          id type name description displayNameKey
          access { storefront }
          capabilities { translatable { enabled } publishable { enabled } }
          fieldDefinitions {
            key name description required
            type { name }
            validations { name value }
          }
        }
      }
    }`);
  const definitions = defs.metaobjectDefinitions.nodes.filter((d) => !d.type.startsWith('shopify--'));

  const entries = {};
  for (const d of definitions) {
    entries[d.type] = [];
    let after = null;
    do {
      const page = await gql(`#graphql
        query BackupEntries($type: String!, $after: String) {
          metaobjects(type: $type, first: 250, after: $after) {
            nodes { id handle updatedAt fields { key type value } }
            pageInfo { hasNextPage endCursor }
          }
        }`, {type: d.type, after});
      entries[d.type].push(...page.metaobjects.nodes);
      after = page.metaobjects.pageInfo.hasNextPage ? page.metaobjects.pageInfo.endCursor : null;
    } while (after);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = join(ROOT, 'backups');
  mkdirSync(dir, {recursive: true});
  const file = join(dir, `metaobjects-${domain.replace('.myshopify.com', '')}-${stamp}.json`);
  writeFileSync(file, JSON.stringify({store: domain, createdAt: new Date().toISOString(), definitions, entries}, null, 2));

  const count = Object.values(entries).reduce((n, list) => n + list.length, 0);
  return {file, definitions: definitions.length, entries: count};
}

// Run directly: `node scripts/backup-metaobjects.mjs`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const store = resolveStore({preferNew: true});
  const result = await backupMetaobjects(adminClient(store, '2026-07'), store.domain);
  console.log(`Backup of ${store.domain}: ${result.definitions} definitions, ${result.entries} entries`);
  console.log(`Saved to ${result.file}`);
}
