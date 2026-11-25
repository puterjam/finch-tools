/**
 * Real scan timings for the "几千文件" question in design doc §11.
 *
 * No estimates: this writes actual Markdown files to a temp directory, runs the
 * real `query` action, and prints measured milliseconds for
 *   · cold scan    — empty index, every file parsed
 *   · warm scan    — index cache loaded from disk, nothing parsed
 *   · one edit     — cache valid, a single file touched
 *
 * Run with: npm run perf
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeHost } from './fake-host.mjs';
import { __test__ } from '../dist/index.js';

const { clearState } = __test__;

const COUNTS = [1000, 3000];
const rows = [];

function recordSource(index) {
  return [
    '---',
    `title: Record ${index}`,
    `status: ${['Draft', 'Published', 'Archived'][index % 3]}`,
    `version: 0.${index % 20}.${index % 7}`,
    `stars: ${index % 500}`,
    `category: group-${index % 12}`,
    'created: 2026-01-01',
    'updated: 2026-11-25',
    '---',
    '',
    `Notes for record ${index}.`,
    '',
    `notes:: inline value ${index}`,
    '',
  ].join('\n');
}

async function measure(label, fn) {
  const started = performance.now();
  const value = await fn();
  return { label, ms: performance.now() - started, value };
}

const host = makeHost();
try {
  await host.run({
    action: 'create',
    table: 'bench',
    name: 'Benchmark',
    columns: [
      { key: 'title', label: 'Title', type: 'text' },
      { key: 'status', label: 'Status', type: 'select' },
      { key: 'version', label: 'Version', type: 'text' },
      { key: 'stars', label: 'Stars', type: 'number' },
      { key: 'category', label: 'Category', type: 'text' },
    ],
    views: [{ id: 'published', name: 'Published', filter: { status: 'Published' } }],
  });

  const dir = join(host.tablesRoot, 'bench');
  let written = 0;

  for (const count of COUNTS) {
    for (let index = written; index < count; index += 1) {
      writeFileSync(join(dir, `record-${String(index).padStart(5, '0')}.md`), recordSource(index));
    }
    written = count;

    clearState();
    const cold = await measure('cold', async () => {
      const result = await host.run({ action: 'query', table: 'bench', view: 'published', limit: 5 });
      return JSON.parse(host.text(result));
    });

    const memoryWarm = await measure('memory-warm', async () => {
      const result = await host.run({ action: 'query', table: 'bench', view: 'published', limit: 5 });
      return JSON.parse(host.text(result));
    });

    // Drop the in-memory index but keep the on-disk cache: this is what a
    // fresh Finch session sees when the panel is reopened.
    clearState();
    const diskWarm = await measure('disk-warm', async () => {
      const result = await host.run({ action: 'query', table: 'bench', view: 'published', limit: 5 });
      return JSON.parse(host.text(result));
    });

    // Touch one file, then rescan: only that one entry should be re-parsed.
    writeFileSync(join(dir, 'record-00000.md'), recordSource(0));
    const singleEdit = await measure('single-edit', async () => {
      const result = await host.run({ action: 'scan', table: 'bench' });
      return host.text(result);
    });

    const scanLine = cold.value.total;
    rows.push({
      files: count,
      matched: scanLine,
      coldMs: cold.ms,
      memoryWarmMs: memoryWarm.ms,
      diskWarmMs: diskWarm.ms,
      singleEditMs: singleEdit.ms,
    });
    console.log(
      `${count} files · matched ${scanLine}\n` +
        `  cold       ${cold.ms.toFixed(1)} ms\n` +
        `  warm (mem) ${memoryWarm.ms.toFixed(1)} ms\n` +
        `  warm (disk)${String(diskWarm.ms.toFixed(1)).padStart(6)} ms\n` +
        `  one edit   ${singleEdit.ms.toFixed(1)} ms`,
    );
  }

  console.log('\nmarkdown:');
  console.log('| files | records matched | cold scan | warm (in-memory) | warm (cache on disk) | after 1 edit |');
  console.log('|---|---|---|---|---|---|');
  for (const row of rows) {
    console.log(
      `| ${row.files} | ${row.matched} | ${row.coldMs.toFixed(1)} ms | ${row.memoryWarmMs.toFixed(1)} ms | ${row.diskWarmMs.toFixed(1)} ms | ${row.singleEditMs.toFixed(1)} ms |`,
    );
  }

  // Opening the panel lists every table. With 3000 records already in `bench`,
  // add six more tables so the listing is the dominant cost, not one table.
  const tables = 6;
  const perTable = 300;
  for (let index = 0; index < tables; index += 1) {
    const name = `side-${index}`;
    await host.run({ action: 'create', table: name, name: `Side ${index}`, columns: [{ key: 'title', type: 'text' }] });
    const dir = join(host.tablesRoot, name);
    for (let record = 0; record < perTable; record += 1) {
      writeFileSync(join(dir, `r-${String(record).padStart(4, '0')}.md`), recordSource(record));
    }
  }

  clearState();
  const panel = host.openPanel('appView');
  const coldInit = await measure('init-cold', () => panel.send({ type: 'requestInit', requestId: 'perf-1' }));
  const warmInit = await measure('init-warm', () => panel.send({ type: 'requestInit', requestId: 'perf-2' }));

  console.log(
    `\npanel listing · ${tables + 1} tables / ${COUNTS.at(-1) + tables * perTable} records\n` +
      `  first open (cold cache) ${coldInit.ms.toFixed(1)} ms (${coldInit.value.data.tables.length} tables)\n` +
      `  second open            ${warmInit.ms.toFixed(1)} ms`,
  );
} finally {
  host.cleanup();
}
