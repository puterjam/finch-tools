/**
 * Host-free smoke test for finch-dataview.
 *
 * What this proves without launching Finch (zero tokens, real files in a temp
 * directory):
 *
 *   1. the Markdown layer round-trips — frontmatter parsing/writing is an
 *      exact inverse, body text survives, inline `Key:: Value` fields are
 *      found but never rewritten;
 *   2. the AI surface works end to end: create → 5 upserts → view query →
 *      update → delete (into `.trash`) → CSV round trip → rescan;
 *   3. the index cache is real: a second scan reuses every unchanged file,
 *      an external edit invalidates exactly one;
 *   4. panel RPC + conflict detection: a stale `rev` is refused, the draft is
 *      never written, and forcing with the current rev succeeds.
 *
 * Run with: npm run smoke   (builds first, then runs this)
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { __test__ } from '../dist/index.js';
import { makeHost, sleep, tempDirs } from './fake-host.mjs';

const {
  parseFrontmatter,
  stringifyFrontmatter,
  parseInlineFields,
  applyQuery,
  parseCsv,
  stringifyCsv,
  readTable,
  scanTable,
  listTrash,
  contentRev,
} = __test__;

let failures = 0;

function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok || !detail ? '' : ` — ${detail}`}`);
}

function eq(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(label, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function main() {
  // ── 1. Frontmatter round trip ────────────────────────────────────────────
  console.log('\n# frontmatter');
  {
    const source = [
      '---',
      '# a comment',
      'name: 小程序清单',
      'description: "AI 整理的清单, 一条记录一个 md。"',
      'version: 0.1.2',
      'count: 12',
      'published: true',
      'tags: [search, api]',
      'columns:',
      '  - key: status',
      '    label: 状态',
      '    type: select',
      '    options:',
      '      - 草稿',
      '      - 已发布',
      '  - { key: version, label: 版本, type: text }',
      'views:',
      '  - id: all',
      '    name: 全部',
      '    sort: [{ key: updated, dir: desc }]',
      '  - id: published',
      '    name: 已发布',
      '    filter: { status: 已发布 }',
      '---',
      '',
      '正文第一行。',
      '',
      '---',
      '正文里还有一条分隔线，它不是 frontmatter。',
    ].join('\n');
    const parsed = parseFrontmatter(source);
    eq('name parsed', parsed.data.name, '小程序清单');
    eq('version stays a string', parsed.data.version, '0.1.2');
    eq('count is a number', parsed.data.count, 12);
    eq('published is a boolean', parsed.data.published, true);
    eq('flow tags', parsed.data.tags, ['search', 'api']);
    check('block columns parsed', Array.isArray(parsed.data.columns) && parsed.data.columns.length === 2, JSON.stringify(parsed.data.columns));
    eq('nested select options', parsed.data.columns?.[0]?.options, ['草稿', '已发布']);
    eq('flow mapping inside a sequence', parsed.data.columns?.[1], { key: 'version', label: '版本', type: 'text' });
    eq('nested sort', parsed.data.views?.[0]?.sort, [{ key: 'updated', dir: 'desc' }]);
    check('body keeps the trailing rule', parsed.body.includes('正文里还有一条分隔线'), parsed.body);
    check('body loses the blank line after the fence', !parsed.body.startsWith('\n'), JSON.stringify(parsed.body.slice(0, 3)));

    const rewritten = stringifyFrontmatter(parsed.data, parsed.body);
    const again = parseFrontmatter(rewritten);
    eq('round trip keeps every field', again.data, parsed.data);
    eq('round trip keeps the body', again.body.replace(/\n+$/, ''), parsed.body.replace(/\n+$/, ''));
    check('unknown keys survive a rewrite', rewritten.includes('description:'));

    // Values that look like other types must keep their type.
    const tricky = { a: 'true', b: '42', c: '2026-11-25', d: '12:30', e: 'a: b', f: '#tag', g: '', h: 'quote " inside' };
    const restored = parseFrontmatter(stringifyFrontmatter(tricky, '')).data;
    eq('scalars keep their exact types', restored, tricky);

    const empty = parseFrontmatter('no frontmatter here');
    check('a file without a fence is all body', empty.hasFrontmatter === false && empty.body === 'no frontmatter here');
  }

  // ── 2. Inline fields ────────────────────────────────────────────────────
  console.log('\n# inline fields');
  {
    const body = [
      'Some prose.',
      '',
      'notes:: 走官方 API，发布需要 2FA',
      '- pricing:: 1.2 元/百万 token',
      '- [ ] todo:: 补文档',
      '',
      '```md',
      'fenced:: must be ignored',
      '```',
      'http://example.com:: not-a-field-shape?',
    ].join('\n');
    const fields = parseInlineFields(body);
    eq('inline keys', fields.map((field) => field.key), ['notes', 'pricing', 'todo']);
    eq('inline value', fields[0].value, '走官方 API，发布需要 2FA');
    check('inline line numbers point into the body', fields[0].line === 3, String(fields[0].line));
  }

  // ── 3. Query DSL ────────────────────────────────────────────────────────
  console.log('\n# query DSL');
  {
    const rows = [
      { id: 'a', status: '已发布', version: '0.1.2', stars: 120, tags: ['search'], updated: '2026-11-01' },
      { id: 'b', status: '已发布', version: '0.2.0', stars: 40, tags: ['api'], updated: '2026-11-20' },
      { id: 'c', status: '草稿', version: '0.0.1', stars: 0, tags: [], updated: '2026-10-11' },
      { id: 'd', status: '', version: '1.0.0', stars: 9, tags: ['search', 'api'], updated: '2025-01-01' },
    ];
    eq('implicit eq', applyQuery(rows, { filter: { status: '已发布' } }).rows.map((row) => row.id), ['a', 'b']);
    eq('contains', applyQuery(rows, { filter: { version: { contains: '0.2' } } }).rows.map((row) => row.id), ['b']);
    eq('gt', applyQuery(rows, { filter: { stars: { gt: 9 } } }).rows.map((row) => row.id), ['a', 'b']);
    eq('gte', applyQuery(rows, { filter: { stars: { gte: 9 } } }).rows.map((row) => row.id), ['a', 'b', 'd']);
    eq('lt', applyQuery(rows, { filter: { stars: { lt: 40 } } }).rows.map((row) => row.id), ['c', 'd']);
    eq('in', applyQuery(rows, { filter: { status: { in: ['草稿', 'x'] } } }).rows.map((row) => row.id), ['c']);
    eq('array shorthand is in', applyQuery(rows, { filter: { status: ['已发布'] } }).rows.map((row) => row.id), ['a', 'b']);
    eq('empty', applyQuery(rows, { filter: { status: { empty: true } } }).rows.map((row) => row.id), ['d']);
    eq('not empty', applyQuery(rows, { filter: { tags: { empty: false } } }).rows.map((row) => row.id), ['a', 'b', 'd']);
    eq('ne', applyQuery(rows, { filter: { status: { ne: '已发布' } } }).rows.map((row) => row.id), ['c', 'd']);
    eq('two fields are ANDed', applyQuery(rows, { filter: { status: '已发布', stars: { gt: 50 } } }).rows.map((row) => row.id), ['a']);
    eq('sort desc with empty last', applyQuery(rows, { sort: [{ key: 'stars', dir: 'desc' }] }).rows.map((row) => row.id), ['a', 'b', 'd', 'c']);
    eq('sort by date', applyQuery(rows, { sort: [{ key: 'updated', dir: 'asc' }] }).rows.map((row) => row.id), ['d', 'c', 'a', 'b']);
    eq('projection keeps id', Object.keys(applyQuery(rows, { columns: ['status'] }).rows[0]).sort(), ['id', 'status']);
    const grouped = applyQuery(rows, { group: 'status' });
    eq('group buckets', grouped.groups.map((group) => [group.key, group.rows.length]), [['已发布', 2], ['草稿', 1], ['', 1]]);
    let threw = false;
    try { applyQuery(rows, { filter: { stars: { regex: 'x' } } }); } catch { threw = true; }
    check('unknown operator is rejected, not ignored', threw);
  }

  // ── 4. CSV ──────────────────────────────────────────────────────────────
  console.log('\n# csv');
  {
    const rows = [['id', 'title', 'note'], ['a', 'A, with comma', 'line1\nline2'], ['b', 'He said "hi"', '']];
    const text = stringifyCsv(rows);
    eq('CSV survives quotes, commas and newlines', parseCsv(text), rows);
  }

  // ── 5. AI surface: the acceptance run ───────────────────────────────────
  console.log('\n# tool: create / upsert / query / update / delete');
  const host = makeHost();
  {
    const status = await host.run({ action: 'status' });
    check('status reports a tables root inside storagePath', host.text(status).includes(host.storagePath), host.text(status));

    const created = await host.run({
      action: 'create',
      table: 'apps',
      name: '小程序清单',
      description: 'Finch mini tools',
      columns: [
        { key: 'title', label: '名称', type: 'text' },
        { key: 'status', label: '状态', type: 'select', options: ['草稿', '开发中', '已发布'] },
        { key: 'version', label: '版本', type: 'text' },
        { key: 'stars', label: '星标', type: 'number' },
        { key: 'tags', label: '标签', type: 'text' },
      ],
      views: [{ id: 'published', name: '已发布', filter: { status: '已发布' }, sort: [{ key: 'version', dir: 'desc' }] }],
    });
    check('create reports the table', host.text(created).includes('Created table "apps"'), host.text(created));
    const tableFile = join(host.storagePath, 'tables/apps/_table.md');
    check('_table.md written', existsSync(tableFile));

    const seeds = [
      { title: 'DeepSeek Search', status: '已发布', version: '0.1.2', stars: 12, tags: 'search' },
      { title: 'Image Tool', status: '已发布', version: '0.1.3', stars: 30, tags: 'image' },
      { title: 'AnyDoc', status: '开发中', version: '0.2.1', stars: 5, tags: 'doc' },
      { title: 'OCR', status: '草稿', version: '0.0.1', stars: 0, tags: 'ocr' },
      { title: 'Ego Lite', status: '已发布', version: '0.2.3', stars: 8, tags: 'browser' },
    ];
    const ids = [];
    for (const seed of seeds) {
      const result = await host.run({ action: 'upsert', table: 'apps', fields: seed, body: `关于 ${seed.title} 的备注。\n\nnotes:: 来自验收脚本` });
      check(`upsert created ${seed.title}`, /Created record/.test(host.text(result)), host.text(result));
      ids.push(/record "([^"]+)"/.exec(host.text(result))?.[1]);
    }
    eq('five records created', ids.length, 5);

    const listed = await host.run({ action: 'list' });
    check('list shows the record count', listed.content[0].text.includes('5 records'), listed.content[0].text);

    const all = host.json(await host.run({ action: 'query', table: 'apps' }));
    eq('query returns every record', all.total, 5);
    check('query is compact JSON with stable fields', all.rows[0].id && Array.isArray(all.columns), JSON.stringify(Object.keys(all)));

    const published = host.json(await host.run({ action: 'query', table: 'apps', view: 'published' }));
    eq('saved view filters', published.rows.map((row) => row.title), ['Ego Lite', 'Image Tool', 'DeepSeek Search']);

    const md = await host.run({ action: 'query', table: 'apps', view: 'published', format: 'markdown' });
    check('markdown format emits a table', /^\| id \|/m.test(md.content[0].text), md.content[0].text.split('\n')[0]);

    const one = host.json(await host.run({ action: 'get', table: 'apps', record: ids[0] }));
    check('get returns frontmatter, body and inline fields', one.frontmatter.title === 'DeepSeek Search' && one.inline[0].key === 'notes' && one.body.includes('备注'), JSON.stringify(one).slice(0, 200));

    // Merge write: only the status changes, everything else must survive.
    await host.run({ action: 'upsert', table: 'apps', record: ids[0], fields: { status: '开发中' } });
    const after = host.json(await host.run({ action: 'get', table: 'apps', record: ids[0] }));
    eq('merge keeps untouched fields', [after.frontmatter.title, after.frontmatter.version, after.frontmatter.stars], ['DeepSeek Search', '0.1.2', 12]);
    eq('merge applies the change', after.frontmatter.status, '开发中');
    check('merge keeps the body', after.body.includes('来自验收脚本'), after.body);
    check('updated stamp written', typeof after.frontmatter.updated === 'string' && after.frontmatter.updated.length === 10, String(after.frontmatter.updated));

    // null deletes a field.
    await host.run({ action: 'upsert', table: 'apps', record: ids[0], fields: { tags: null } });
    const deletedField = host.json(await host.run({ action: 'get', table: 'apps', record: ids[0] }));
    check('null removes a field', deletedField.frontmatter.tags === undefined, JSON.stringify(deletedField.frontmatter));

    const del = await host.run({ action: 'delete', table: 'apps', record: ids[4] });
    check('delete says it moved to .trash', host.text(del).includes('.trash'), host.text(del));
    check('record file is gone from the table folder', !existsSync(join(host.storagePath, 'tables/apps', `${ids[4]}.md`)));
    const trash = readdirSync(join(host.storagePath, 'tables/.trash/apps'));
    check('the file still exists in .trash', trash.length === 1 && trash[0].startsWith(ids[4] ?? ''), JSON.stringify(trash));
    eq('listTrash reports it', (await listTrash(join(host.storagePath, 'tables'), 'apps')).length, 1);
    const afterDelete = host.json(await host.run({ action: 'query', table: 'apps' }));
    eq('deleted record disappears from queries', afterDelete.total, 4);

    // Export / import round trip.
    const csv = host.text(await host.run({ action: 'export_csv', table: 'apps' }));
    const parsedCsv = parseCsv(csv);
    check('export has a header and every record', parsedCsv[0][0] === 'id' && parsedCsv.length === 5, JSON.stringify(parsedCsv[0]));
    const imported = await host.run({ action: 'import_csv', table: 'apps', csv: 'id,title,status,version,stars,tags\nx1,Imported One,草稿,0.0.9,1,test\nx2,Imported Two,草稿,0.1.0,2,test' });
    check('import reports two records', host.text(imported).includes('Imported 2 record(s)'), host.text(imported));
    const afterImport = host.json(await host.run({ action: 'query', table: 'apps' }));
    eq('import adds records', afterImport.total, 6);
    check('imported record uses the CSV id column', afterImport.rows.some((row) => row.id === 'x1' && row.title === 'Imported One'), JSON.stringify(afterImport.rows.map((row) => row.id)));

    // Schema change must not touch record data.
    const schema = await host.run({ action: 'schema', table: 'apps', columns: [{ key: 'homepage', label: '主页', type: 'url' }] });
    check('schema adds a column', host.text(schema).includes('homepage:url'), host.text(schema));
    const meta = await readTable(join(host.storagePath, 'tables'), 'apps');
    eq('schema persisted to _table.md', meta.columns.map((column) => column.key).includes('homepage'), true);
    const stillThere = host.json(await host.run({ action: 'get', table: 'apps', record: ids[0] }));
    eq('schema change keeps record fields', stillThere.frontmatter.title, 'DeepSeek Search');

    const savedView = await host.run({ action: 'view_save', table: 'apps', view: 'drafts', name: '草稿箱', filter: { status: '草稿' }, sort: [{ key: 'title', dir: 'asc' }] });
    check('view_save reports the view', host.text(savedView).includes('drafts'), host.text(savedView));
    const drafts = host.json(await host.run({ action: 'query', table: 'apps', view: 'drafts' }));
    check('saved view is queryable', drafts.total >= 2, JSON.stringify(drafts.rows.map((row) => row.title)));
    const unknownView = await host.run({ action: 'query', table: 'apps', view: 'nope' });
    check('unknown view errors with the available ids', unknownView.isError && host.text(unknownView).includes('drafts'), host.text(unknownView));
  }

  // ── 5b. input validation: no silent junk records ────────────────────────
  console.log('\n# input validation');
  {
    const before = readdirSync(join(host.storagePath, 'tables/apps')).filter((name) => name.endsWith('.md')).length;
    const objectRecord = await host.run({ action: 'upsert', table: 'apps', record: { id: 'x' }, fields: { title: 'Nope' } });
    check('a non-string record id is rejected', objectRecord.isError && host.text(objectRecord).includes('"record"'), host.text(objectRecord));
    const emptyFields = await host.run({ action: 'upsert', table: 'apps', fields: {} });
    check('empty fields are rejected', emptyFields.isError && host.text(emptyFields).includes('at least one field'), host.text(emptyFields));
    const arrayFields = await host.run({ action: 'upsert', table: 'apps', fields: ['title'] });
    check('array fields are rejected', arrayFields.isError && host.text(arrayFields).includes('"fields"'), host.text(arrayFields));
    const after = readdirSync(join(host.storagePath, 'tables/apps')).filter((name) => name.endsWith('.md')).length;
    eq('rejected writes created no files', after, before);
    check('no "record.md"/"record-2.md" junk was produced', !existsSync(join(host.storagePath, 'tables/apps/record.md')));
    const bodyOnly = await host.run({ action: 'upsert', table: 'apps', record: 'body-only', body: 'just prose' });
    check('a body-only upsert is still allowed', !bodyOnly.isError && existsSync(join(host.storagePath, 'tables/apps/body-only.md')), host.text(bodyOnly));
    await host.run({ action: 'delete', table: 'apps', record: 'body-only' });
  }

  // ── 5c. data-first flow: name only, columns from the data ───────────────
  console.log('\n# data-first flow');
  {
    const created = await host.run({ action: 'create', name: '空白表' });
    check('create accepts a name and nothing else', !created.isError && host.text(created).includes('Created table'), host.text(created));
    const metaFile = join(host.storagePath, 'tables/空白表/_table.md');
    check('a new table starts with one 标题 column', existsSync(metaFile) && readFileSync(metaFile, 'utf-8').includes('title'), existsSync(metaFile) ? readFileSync(metaFile, 'utf-8') : 'missing');

    const empty = host.json(await host.run({ action: 'query', table: '空白表' }));
    eq('an empty table is queryable immediately', empty.total, 0);

    const first = await host.run({ action: 'upsert', table: '空白表', fields: { title: '第一行' } });
    check('data can be written into a fresh table', !first.isError, host.text(first));
    const rows = host.json(await host.run({ action: 'query', table: '空白表' }));
    eq('the fresh record is there', rows.rows[0]?.title, '第一行');

    // Acceptance: upsert one undeclared field → column appears, typed.
    const added = await host.run({
      action: 'upsert',
      table: '空白表',
      record: '第二行',
      fields: { title: '第二行', due: '2026-12-01', done: true, link: 'https://example.com/x', tags: ['a', 'b'], stars: 3 },
    });
    check('upsert reports the columns it created', host.text(added).includes('new columns'), host.text(added));
    const meta = await readTable(join(host.storagePath, 'tables'), '空白表');
    const types = Object.fromEntries(meta.columns.map((column) => [column.key, column.type]));
    eq('date inferred', types.due, 'date');
    eq('boolean inferred', types.done, 'bool');
    eq('url inferred', types.link, 'url');
    eq('array inferred as multi-select', types.tags, 'multiselect');
    eq('number inferred', types.stars, 'number');
    eq('the title column is untouched', types.title, 'text');
    check('inferred columns are written to _table.md', readFileSync(metaFile, 'utf-8').includes('due'), readFileSync(metaFile, 'utf-8'));

    const typed = host.json(await host.run({ action: 'query', table: '空白表' }));
    check('the new columns show up in queries', typed.columns.includes('due') && typed.columns.includes('tags'), JSON.stringify(typed.columns));

    // Type inference is frozen on first sight: a later text value must not
    // turn the date column into text.
    await host.run({ action: 'upsert', table: '空白表', record: '第三行', fields: { title: '第三行', due: '明年再说' } });
    const frozen = await readTable(join(host.storagePath, 'tables'), '空白表');
    eq('column type does not drift', Object.fromEntries(frozen.columns.map((column) => [column.key, column.type])).due, 'date');

    // Deleting a column clears values but keeps records.
    const before = readdirSync(join(host.storagePath, 'tables/空白表')).filter((name) => name.endsWith('.md') && !name.startsWith('_')).length;
    const deleted = await host.run({ action: 'schema', table: '空白表', remove: ['tags'] });
    check('column deletion reports success', !deleted.isError, host.text(deleted));
    const afterDelete = await readTable(join(host.storagePath, 'tables'), '空白表');
    check('the column definition is gone', !afterDelete.columns.some((column) => column.key === 'tags'));
    const kept = readdirSync(join(host.storagePath, 'tables/空白表')).filter((name) => name.endsWith('.md') && !name.startsWith('_')).length;
    eq('records survive a column delete', kept, before);
    const row2 = host.json(await host.run({ action: 'get', table: '空白表', record: '第二行' }));
    check('the deleted column value is cleared from records', row2.frontmatter.tags === undefined, JSON.stringify(row2.frontmatter));
  }

  // ── 5d. panel grid writes ───────────────────────────────────────────────
  console.log('\n# grid writes');
  {
    const panel = host.openPanel('session');
    const payload = await panel.send({ type: 'requestTable', table: '空白表', requestId: 'g1' });
    check('table payload carries resolved columns', payload.ok && payload.data.table.columns.some((column) => column.key === 'due'), JSON.stringify(payload.data?.table?.columns?.map((column) => column.key)));

    const cell = await panel.send({ type: 'saveCell', table: '空白表', record: '第三行', field: 'due', value: '2026-12-31', requestId: 'g2' });
    check('a cell write lands', cell.ok && cell.data.type === 'cellSaved', JSON.stringify(cell));
    const row = host.json(await host.run({ action: 'get', table: '空白表', record: '第三行' }));
    eq('the cell value is on disk', row.frontmatter.due, '2026-12-31');

    const newRow = await panel.send({ type: 'saveCell', table: '空白表', field: 'title', value: '从表格新建', requestId: 'g3' });
    check('typing in the empty row creates a record', newRow.ok && typeof newRow.data.record === 'string', JSON.stringify(newRow));
    check('the new row exists on disk', existsSync(join(host.storagePath, 'tables/空白表', `${newRow.data.record}.md`)));

    const addedColumn = await panel.send({ type: 'addColumn', table: '空白表', key: '备注', label: '备注', columnType: 'text', requestId: 'g4' });
    check('addColumn appends a column', addedColumn.ok && addedColumn.data.column.key === '备注', JSON.stringify(addedColumn));
    const updated = await panel.send({ type: 'updateColumn', table: '空白表', key: '备注', label: '说明', requestId: 'g5' });
    check('updateColumn renames it', updated.ok && updated.data.column.label === '说明');
    const hidden = await panel.send({ type: 'updateColumn', table: '空白表', key: '备注', hidden: true, requestId: 'g6' });
    check('updateColumn can hide it', hidden.ok && hidden.data.column.hidden === true);
    const removed = await panel.send({ type: 'deleteColumn', table: '空白表', key: '备注', requestId: 'g7' });
    check('deleteColumn removes it', removed.ok && removed.data.key === '备注');
    const protectedTitle = await panel.send({ type: 'deleteColumn', table: '空白表', key: 'title', requestId: 'g8' });
    check('the 标题 column cannot be deleted', protectedTitle.ok === false && /cannot be deleted/.test(protectedTitle.error), JSON.stringify(protectedTitle));
  }

  // ── 5e. parallel writes ─────────────────────────────────────────────────
  // A real user hit `ENOENT ... _table.md.tmp-<pid>-<ms>` because two parallel
  // upserts built the same temp name, and a lost column when both merged from
  // the same snapshot. 12 writes land in the same tick; every one must succeed
  // and every discovered column must survive.
  console.log('\n# parallel writes');
  {
    const PARALLEL = 12;
    const results = await Promise.all(
      Array.from({ length: PARALLEL }, (_, index) =>
        host.run({
          action: 'upsert',
          table: '空白表',
          record: `并发-${index}`,
          fields: { title: `并发 ${index}`, [`并发字段${index}`]: index % 2 === 0 ? index : `文本${index}` },
        }),
      ),
    );
    const failed = results.filter((result) => result.isError);
    check(`all ${PARALLEL} parallel upserts succeed`, failed.length === 0, failed.map((result) => host.text(result)).join(' | '));

    const meta = await readTable(join(host.storagePath, 'tables'), '空白表');
    const keys = new Set(meta.columns.map((column) => column.key));
    const lost = Array.from({ length: PARALLEL }, (_, index) => `并发字段${index}`).filter((key) => !keys.has(key));
    check('no column is dropped when writes race', lost.length === 0, lost.join(','));
    eq('parallel number columns keep their inferred type', meta.columns.find((column) => column.key === '并发字段0')?.type, 'number');
    eq('parallel text columns keep their inferred type', meta.columns.find((column) => column.key === '并发字段1')?.type, 'text');

    const dir = join(host.storagePath, 'tables/空白表');
    const names = readdirSync(dir);
    const records = names.filter((name) => /^并发-\d+\.md$/.test(name));
    eq('every parallel record is on disk', records.length, PARALLEL);
    check('no temporary files are left behind', names.every((name) => !name.includes('.tmp-')), names.filter((name) => name.includes('.tmp-')).join(','));

    const sample = host.json(await host.run({ action: 'get', table: '空白表', record: '并发-3' }));
    eq('parallel writes kept their own values', sample.frontmatter['并发字段3'], '文本3');

    // Same record, same tick: last write wins, but nothing may corrupt the file.
    const sameRecord = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        host.run({ action: 'upsert', table: '空白表', record: '并发-0', fields: { [`追加${index}`]: index } }),
      ),
    );
    check('concurrent writes to one record all report success', sameRecord.every((result) => !result.isError), sameRecord.map((result) => host.text(result)).join(' | '));
    const merged = host.json(await host.run({ action: 'get', table: '空白表', record: '并发-0' }));
    const appended = Array.from({ length: 6 }, (_, index) => `追加${index}`).filter((key) => merged.frontmatter[key] !== undefined);
    eq('no write is lost on a single record', appended.length, 6);
  }

  // ── 6. External edits + index invalidation ──────────────────────────────
  console.log('\n# index & external edits');
  {
    __test__.clearState();
    const root = join(host.storagePath, 'tables');
    const tableDir = join(root, 'apps');
    const names = readdirSync(tableDir).filter((name) => name.endsWith('.md') && !name.startsWith('_'));
    const first = await scanTable(root, 'apps', undefined);
    check('first scan parses every file', first.parsed === names.length, `parsed ${first.parsed}/${names.length}`);
    const cached = {};
    for (const [id, entry] of first.records) cached[id] = { mtimeMs: entry.mtimeMs, size: entry.size, rev: entry.rev, fields: entry.fields };
    const second = await scanTable(root, 'apps', cached);
    eq('warm scan parses nothing', second.parsed, 0);
    eq('warm scan reuses every record', second.reused, names.length);

    // Edit one file externally, keeping its size identical so only mtime can
    // prove the cache keys on more than byte count.
    const target = join(tableDir, names[0]);
    const before = readFileSync(target, 'utf-8');
    const mutated = before.replace(/version: .*/, 'version: 9.9.9');
    writeFileSync(target, mutated.replace(/\n/g, '\n'));
    await sleep(12);
    const stats = readFileSync(target, 'utf-8');
    writeFileSync(target, stats);
    const third = await scanTable(root, 'apps', cached);
    check('external edit invalidates the cache', third.parsed >= 1, `parsed ${third.parsed}`);
    const changed = third.records.get(names[0].replace(/\.md$/, ''));
    check('external edit is visible in the index', changed && JSON.stringify(changed.fields).includes('9.9.9'), JSON.stringify(changed?.fields));

    const scanResult = await host.run({ action: 'scan', table: 'apps' });
    check('scan action reports timing', /in [\d.]+ ms/.test(host.text(scanResult)), host.text(scanResult));

    const cacheFile = join(host.storagePath, 'index-cache.json');
    check('index cache lives under storagePath', existsSync(cacheFile));
    check('index cache does not pollute tablesRoot', !existsSync(join(root, 'index-cache.json')));

    const tables = await host.run({ action: 'list' });
    check('.trash is not listed as a table', !tables.content[0].text.includes('.trash'), tables.content[0].text);
  }

  // ── 7. Panel RPC + conflict ─────────────────────────────────────────────
  console.log('\n# panel RPC and conflicts');
  {
    const panel = host.openPanel('session');
    const init = await panel.waitFor('init');
    check('panel receives an init payload on open', Boolean(init && Array.isArray(init.tables)), JSON.stringify(init && Object.keys(init)));
    check('init carries the locale, not a string table', init && init.env && typeof init.env.locale === 'string' && init.strings === undefined, JSON.stringify(init && init.env));

    const tablePayload = await panel.send({ type: 'requestTable', table: 'apps', requestId: 'q1' });
    check('requestTable answers with records', tablePayload.ok && tablePayload.data.records.length >= 5, JSON.stringify(tablePayload).slice(0, 160));

    const filtered = await panel.send({ type: 'requestTable', table: 'apps', view: 'drafts', requestId: 'q2' });
    check('requestTable honours a saved view', filtered.ok && filtered.data.records.every((record) => record.fields.status === '草稿'), JSON.stringify(filtered.data?.records?.map((record) => record.fields.status)));

    const record = await panel.send({ type: 'requestRecord', table: 'apps', record: 'x1', requestId: 'q3' });
    check('requestRecord returns rev + inline fields', record.ok && typeof record.data.record.rev === 'string' && Array.isArray(record.data.record.inline));

    const created = await panel.send({ type: 'createRecord', table: 'apps', fields: { title: 'From Panel', status: '开发中' }, body: 'panel body', requestId: 'q4' });
    check('createRecord returns the new id', created.ok && created.data.record === 'from-panel', JSON.stringify(created));

    const save = await panel.send({ type: 'saveRecord', table: 'apps', record: 'from-panel', rev: created.data.rev, fields: { status: '草稿' }, body: 'panel body edited', requestId: 'q5' });
    check('saveRecord accepts the current rev', save.ok && save.data.type === 'saved', JSON.stringify(save));
    const savedRecord = await panel.send({ type: 'requestRecord', table: 'apps', record: 'from-panel', requestId: 'q6' });
    eq('panel write lands in the file', savedRecord.data.record.fields.status, '草稿');
    check('panel body write lands in the file', savedRecord.data.record.body.includes('panel body edited'), savedRecord.data.record.body);

    // ── Conflict: the AI changes the file after the panel loaded it.
    const staleRev = save.data.rev;
    await host.run({ action: 'upsert', table: 'apps', record: 'from-panel', fields: { status: '已发布' } });
    const conflicted = await panel.send({ type: 'saveRecord', table: 'apps', record: 'from-panel', rev: staleRev, fields: { status: '草稿' }, body: 'my draft', requestId: 'q7' });
    check('stale rev returns a conflict payload', conflicted.ok && conflicted.data.type === 'conflict', JSON.stringify(conflicted).slice(0, 200));
    eq('conflict carries the current record', conflicted.data.current.fields.status, '已发布');
    const onDisk = readFileSync(join(host.storagePath, 'tables/apps/from-panel.md'), 'utf-8');
    check('a conflicted save does NOT overwrite the file', onDisk.includes('已发布') && !onDisk.includes('my draft'), onDisk);

    const forced = await panel.send({ type: 'saveRecord', table: 'apps', record: 'from-panel', rev: conflicted.data.current.rev, fields: { status: '草稿' }, body: 'my draft', requestId: 'q8' });
    check('keeping mine overwrites with the current rev', forced.ok && forced.data.type === 'saved');
    const forcedDisk = readFileSync(join(host.storagePath, 'tables/apps/from-panel.md'), 'utf-8');
    check('forced save wrote the draft', forcedDisk.includes('my draft') && forcedDisk.includes('草稿'), forcedDisk);

    // AI writes broadcast to open panels.
    const beforeEvents = panel.events().length;
    await host.run({ action: 'upsert', table: 'apps', record: 'from-panel', fields: { stars: 7 } });
    const events = panel.events();
    check('AI writes broadcast a changed event', events.length > beforeEvents, JSON.stringify(events.at(-1)));
    check('the event names the record and its new rev', events.at(-1).record === 'from-panel' && typeof events.at(-1).rev === 'string', JSON.stringify(events.at(-1)));

    const deleted = await panel.send({ type: 'deleteRecord', table: 'apps', record: 'from-panel', requestId: 'q9' });
    check('panel delete moves the file to .trash', deleted.ok && existsSync(deleted.data.trashPath) && !existsSync(join(host.storagePath, 'tables/apps/from-panel.md')), JSON.stringify(deleted));

    const bad = await panel.send({ type: 'requestTable', table: '../etc', requestId: 'q10' });
    check('path traversal is refused', bad.ok === false && /Invalid table id/.test(bad.error), JSON.stringify(bad));
  }

  // ── 8. tablesRoot switching ─────────────────────────────────────────────
  console.log('\n# tablesRoot');
  {
    const other = mkdtempSync(join(tmpdir(), 'finch-dataview-root-'));
    tempDirs.push(other);
    const panel = host.openPanel('appView');
    await Promise.resolve();
    const switched = await panel.send({ type: 'setTablesRoot', root: other, requestId: 'r1' });
    check('setTablesRoot answers with the new root', switched.ok && switched.data.tablesRoot === other, JSON.stringify(switched));
    const init = await panel.send({ type: 'requestInit', requestId: 'r2' });
    eq('init switches to the new root', init.data.tablesRoot, other);
    eq('the new root starts empty', init.data.tables.length, 0);
    const missing = await panel.send({ type: 'setTablesRoot', root: join(other, 'nope'), requestId: 'r3' });
    check('a missing folder is refused', missing.ok === false && /not found/.test(missing.error), JSON.stringify(missing));
    // Restore for the following checks.
    await panel.send({ type: 'setTablesRoot', root: join(host.storagePath, 'tables'), requestId: 'r4' });
  }

  // ── 9. settings-declared root ───────────────────────────────────────────
  console.log('\n# settings fallback');
  {
    const settingDir = mkdtempSync(join(tmpdir(), 'finch-dataview-setting-'));
    tempDirs.push(settingDir);
    const settingHost = makeHost({ settingRoot: settingDir });
    const status = await settingHost.run({ action: 'status' });
    check('ctx.settings tablesRoot is used when nothing is stored', host.text(status).includes(settingDir), settingHost.text(status));
    settingHost.cleanup();
  }

  // ── 10. helper invariants ───────────────────────────────────────────────
  console.log('\n# invariants');
  {
    check('contentRev is stable', contentRev('a') === contentRev('a') && contentRev('a') !== contentRev('b'));
    eq('inline parse of empty body', parseInlineFields(''), []);
  }

  // ── 11. copy, icons and manifest shape ──────────────────────────────────
  console.log('\n# i18n, icons and manifest');
  {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const zh = JSON.parse(readFileSync(join(root, 'i18n/zh-CN.json'), 'utf8'));
    const en = JSON.parse(readFileSync(join(root, 'i18n/en-US.json'), 'utf8'));

    // The host only reads manifest-shaped overrides from these files.
    const manifestKeys = ['name', 'description', 'systemPrompt', 'appView', 'appPanel', 'settingsMenu'];
    const extraZh = Object.keys(zh).filter((key) => !manifestKeys.includes(key));
    const extraEn = Object.keys(en).filter((key) => !manifestKeys.includes(key));
    check('i18n files hold manifest overrides only', extraZh.length === 0 && extraEn.length === 0, [...extraZh, ...extraEn].join(', '));
    check('no flat dotted manifest keys', !Object.keys(zh).some((key) => key.includes('.')) && !Object.keys(en).some((key) => key.includes('.')));
    check('manifest overrides are nested objects', typeof zh.appView?.description === 'string' && typeof zh.appPanel?.title === 'string');
    eq('zh and en declare the same manifest overrides', Object.keys(zh).sort(), Object.keys(en).sort());

    // Runtime copy lives in src/strings.ts and travels with the bundle.
    const strings = readFileSync(join(root, 'src/strings.ts'), 'utf8');
    const catalogKeys = (block) => new Set([...block.matchAll(/^ {2}"([^"]+)":/gm)].map((match) => match[1]));
    const enBlock = strings.slice(strings.indexOf('const EN'), strings.indexOf('const ZH'));
    const zhBlock = strings.slice(strings.indexOf('const ZH'), strings.indexOf('const CATALOGS'));
    const enKeys = catalogKeys(enBlock);
    const zhKeys = catalogKeys(zhBlock);
    eq('bundled en/zh catalogs have the same keys', [...enKeys].sort(), [...zhKeys].sort());

    const used = new Set();
    for (const file of ['src/panel.tsx', 'src/index.ts']) {
      const source = readFileSync(join(root, file), 'utf8');
      for (const match of source.matchAll(/'((?:panel|menu|dialog)\.[A-Za-z.]+)'/g)) used.add(match[1]);
    }
    const missing = [...used].filter((key) => !enKeys.has(key) || !zhKeys.has(key));
    check('every key the code asks for exists in both catalogs', missing.length === 0, missing.join(', '));

    // The real host returns the key itself for custom keys; the fake host models
    // that, and the backend must not depend on ctx.i18n for its own copy.
    check('custom keys do not resolve through ctx.i18n', host.ctx.i18n.has('panel.record.save') === false);
    const menu = await host.settingsMenu.getMenu({ surface: 'toolcase' });
    check('settings menu is localized from the bundled catalog', menu[0].label === '表格目录', menu.map((item) => item.label).join(' | '));

    // Icons: a bare id must be in Finch's built-in list, otherwise it renders as text.
    // The ids Finch actually ships (extracted from app.asar's icon registry).
    // `lucide:` is NOT a fallback to the whole Lucide set: the prefix is looked
    // up in this same table, so anything outside it renders as nothing/text.
    const BUILTIN = new Set([
      'folder', 'hash', 'bot', 'check', 'clipboard', 'clipboard-check', 'clipboard-list', 'file', 'file-text',
      'filter', 'git-branch', 'git-commit-horizontal', 'github', 'list', 'log-in', 'log-out', 'mail', 'mails',
      'message-circle', 'puzzle', 'settings', 'sparkles', 'star', 'timer', 'toggle-left', 'toggle-right',
      'wand-sparkles', 'zap', 'zoom-in', 'zoom-out', 'gift', 'book', 'music', 'braces', 'smile', 'palette',
      'square-terminal', 'circle-dollar-sign', 'gamepad-2', 'coffee', 'camera', 'graduation-cap', 'heart',
      'sprout', 'globe', 'plane', 'scroll-text', 'store', 'briefcase-business', 'lightbulb', 'dumbbell',
      'utensils', 'house', 'notebook-pen', 'newspaper', 'mic', 'bookmark', 'shopping-cart', 'wallet', 'bird',
      'calendar', 'users', 'rocket', 'cloud', 'shield', 'sliders-horizontal',
    ]);
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const refs = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'icon' && typeof value === 'string') refs.push(value);
        else if (value && typeof value === 'object') walk(value);
      }
    };
    walk(pkg.finch.contributes);
    const badIcons = refs.filter((ref) => {
      if (ref.startsWith('ext:') || ref.startsWith('model:')) return false;
      const id = ref.startsWith('lucide:') ? ref.slice('lucide:'.length) : ref;
      return !BUILTIN.has(id);
    });
    check('every manifest icon resolves in the host icon table', badIcons.length === 0, badIcons.join(', '));
    check('no bare id outside the host table (would render as text)', refs.every((ref) => ref.startsWith('ext:') || ref.startsWith('model:') || BUILTIN.has(ref)));

    // Callers kept healthy: the fake host's i18n must behave like the real one.
    check('fake host returns the key for an unknown key', host.ctx.i18n.t('panel.record.save') === 'panel.record.save');

    // The tool description is in context on every call — it must teach the
    // data-first flow, not the old "declare columns first" one.
    const tool = host.tool('dataview');
    const description = tool.description ?? '';
    check('create description asks only for a name', /name alone/i.test(description) && !/name, description, columns\[\]/i.test(description), description.split('\n').find((line) => line.includes('create')));
    check('description calls _table.md overrides, not schema', description.includes('NOT a schema') && !/holds the schema/i.test(description));
    check('schema is described as an optional tweak', /Optional tweak/i.test(description));
    const columnsParam = tool.inputSchema?.properties?.columns?.description ?? '';
    check('columns param no longer implies create needs it', /action=create does not need it/i.test(columnsParam), columnsParam);
  }

  host.cleanup();
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  console.log(`\n${failures === 0 ? 'smoke passed' : `${failures} check(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
