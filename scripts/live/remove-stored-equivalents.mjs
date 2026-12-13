#!/usr/bin/env node
// Offline live-document patch: removes the hand-typed MAD/USD equivalents from every product (the site now calculates
// them from the main price with the day's exchange rates). No network. Reads a document JSON, writes the patched JSON
// and the D1 SQL.
//
//   node scripts/live/remove-stored-equivalents.mjs <document.json> --out <patched.json> [--base N] [--sql-out apply.sql]
//        [--rollback-out rollback.sql] [--now ISO]
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { register } from 'tsx/esm/api';
register();
const { removeStoredEquivalentsFromDocument, buildRemoveEquivalentsSql, buildRollbackSql, LIVE_PATCH_ACTOR } = await import('../../src/cms/live-patches.ts');
const { validateCmsDocument, withinByteLimit } = await import('../../src/cms/schema.ts');
const { MAX_DOCUMENT_BYTES } = await import('../../worker/cms-store.ts');

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: 'string' }, base: { type: 'string' }, 'sql-out': { type: 'string' }, 'rollback-out': { type: 'string' }, now: { type: 'string' },
} });
const [input] = positionals;
if (!input || !values.out) { console.error('usage: remove-stored-equivalents.mjs <document.json> --out <patched.json> [--base N] [--sql-out file] [--rollback-out file] [--now ISO]'); process.exit(2); }
const parsed = JSON.parse(readFileSync(input, 'utf8'));
const envelope = parsed && typeof parsed === 'object' && 'document' in parsed && 'version' in parsed;
const document = envelope ? parsed.document : parsed;
const base = Number(values.base ?? (envelope ? parsed.version : NaN));
if (!Number.isSafeInteger(base) || base < 1) { console.error('Give the live revision with --base N.'); process.exit(2); }

const patched = removeStoredEquivalentsFromDocument(document);
const raw = JSON.stringify(patched);
const strict = validateCmsDocument(patched);
const asStored = validateCmsDocument(JSON.parse(raw), { parsedJson: true, sizeCheckedByCaller: true });
if (!strict.valid || !asStored.valid) { console.error(`Patched document is invalid:\n${[...strict.errors, ...asStored.errors].join('\n')}`); process.exit(1); }
if (!withinByteLimit(raw, MAX_DOCUMENT_BYTES)) { console.error(`Patched document exceeds ${MAX_DOCUMENT_BYTES} bytes`); process.exit(1); }
const sqlOptions = { base, now: values.now ?? new Date().toISOString() };
const apply = buildRemoveEquivalentsSql(document, sqlOptions);
writeFileSync(values.out, raw);
if (values['sql-out']) writeFileSync(values['sql-out'], `${apply}\n`);
if (values['rollback-out']) writeFileSync(values['rollback-out'], `${buildRollbackSql(sqlOptions)}\n`);
console.error(`Patched document written to ${values.out}. New revision ${base + 1} (publish, actor ${LIVE_PATCH_ACTOR}); rollback would be revision ${base + 2}.`);
