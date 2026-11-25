/* finch-dataview panel — plain browser script, no build step.
 *
 * The page has no filesystem access: every read and write is an RPC to the
 * backend through `window.finch.postMessage`, and the backend's listener return
 * value is the reply. Keeping all data access in one `call()` helper is what
 * makes the conflict and live-update paths testable without a real host. */
(function () {
  'use strict';

  var api = window.finch || null;
  var states = {
    view: 'home',
    viewScope: '',
    tablesRoot: '',
    tables: [],
    strings: {},
    table: null,
    records: [],
    record: null,
    recordRev: '',
    recordDirty: false,
    recordOriginal: null,
    group: null,
    activeView: '',
    sort: [],
    conflictRev: '',
    conflictCurrent: null,
    columnsHidden: {},
    busy: false
  };

  var seq = 0;
  var pending = {};
  var toastTimer = null;

  // ── Transport ───────────────────────────────────────────────────────────

  function post(message) {
    if (api && typeof api.postMessage === 'function') {
      api.postMessage(message);
      return;
    }
    // Standalone (file://) preview: fail loudly instead of pretending to work.
    console.warn('dataview panel: no Finch bridge available', message);
  }

  function call(type, payload) {
    return new Promise(function (resolve, reject) {
      var requestId = 'r' + ++seq;
      var timer = setTimeout(function () {
        if (pending[requestId]) {
          delete pending[requestId];
          reject(new Error('The host did not answer in time.'));
        }
      }, 30000);
      pending[requestId] = {
        resolve: function (value) { clearTimeout(timer); resolve(value); },
        reject: function (err) { clearTimeout(timer); reject(err); }
      };
      post(Object.assign({ type: type, requestId: requestId }, payload || {}));
    });
  }

  function onMessage(handler) {
    if (api && typeof api.onMessage === 'function') api.onMessage(handler);
  }

  // ── DOM helpers ─────────────────────────────────────────────────────────

  function $(id) { return document.getElementById(id); }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'dataset') Object.keys(value).forEach(function (dataKey) { node.dataset[dataKey] = value[dataKey]; });
        else if (key.slice(0, 2) === 'on' && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else if (key in node && key !== 'list') node[key] = value;
        else node.setAttribute(key, value);
      });
    }
    if (children) {
      (Array.isArray(children) ? children : [children]).forEach(function (child) {
        if (child === null || child === undefined || child === false) return;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      });
    }
    return node;
  }

  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  function t(key, vars) {
    var template = states.strings[key] || key;
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, function (match, name) {
      return vars[name] === undefined ? match : String(vars[name]);
    });
  }

  function applyStaticI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (node) {
      node.textContent = t(node.getAttribute('data-i18n'));
    });
    document.querySelectorAll('[data-i18n-tooltip]').forEach(function (node) {
      var text = t(node.getAttribute('data-i18n-tooltip'));
      node.setAttribute('title', text);
      node.setAttribute('aria-label', text);
    });
    $('searchInput').setAttribute('placeholder', t('panel.table.search'));
    $('viewSelect').setAttribute('aria-label', t('panel.table.view'));
  }

  function formatValue(value) {
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) return value.map(formatValue).join(', ');
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  function formatDate(ms) {
    if (!ms) return '—';
    var date = new Date(ms);
    if (isNaN(date.getTime())) return '—';
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function toast(message) {
    var node = $('toast');
    node.textContent = message;
    node.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.hidden = true; }, 2400);
  }

  // ── Modal ───────────────────────────────────────────────────────────────

  var modalSubmitHandler = null;

  function openModal(options) {
    var dialog = $('modal');
    $('modalTitle').textContent = options.title || '';
    var body = $('modalBody');
    body.textContent = options.body || '';
    body.hidden = !options.body;
    $('modalCancel').textContent = options.cancelLabel || t('panel.dialog.cancel');
    $('modalSubmit').textContent = options.submitLabel || t('panel.dialog.create');
    var fields = $('modalFields');
    clear(fields);
    (options.fields || []).forEach(function (field) {
      var input;
      if (field.type === 'textarea') {
        input = el('textarea', { id: 'modal-' + field.key, value: field.value || '', placeholder: field.placeholder || '' });
      } else if (field.type === 'select') {
        input = el('select', { id: 'modal-' + field.key });
        (field.options || []).forEach(function (option) {
          input.appendChild(el('option', { value: option.value, text: option.label, selected: option.value === field.value }));
        });
      } else {
        input = el('input', { id: 'modal-' + field.key, type: 'text', value: field.value || '', placeholder: field.placeholder || '' });
      }
      fields.appendChild(el('div', { class: 'modal-field' }, [
        el('label', { for: 'modal-' + field.key, text: field.label || field.key }),
        input
      ]));
    });
    modalSubmitHandler = function () {
      var values = {};
      (options.fields || []).forEach(function (field) {
        var input = $('modal-' + field.key);
        values[field.key] = input ? input.value : '';
      });
      return values;
    };
    dialog.showModal();
    var first = fields.querySelector('input, textarea, select');
    if (first) setTimeout(function () { first.focus(); }, 0);
  }

  function closeModal() {
    var dialog = $('modal');
    if (dialog.open) dialog.close();
  }

  // ── Home (table list) ───────────────────────────────────────────────────

  function renderHome() {
    var view = $('homeView');
    var savedScroll = view.scrollTop;
    $('homeTagline').textContent = t('panel.home.tagline');
    $('rootPath').textContent = states.tablesRoot || '';
    $('rootPath').title = states.tablesRoot || '';
    var grid = $('homeGrid');
    clear(grid);
    states.tables.forEach(function (table) {
      var card = el('button', {
        class: 'doc-card',
        type: 'button',
        onclick: function () { openTable(table.slug); }
      }, [
        el('div', { class: 'doc-title', text: table.name }),
        el('div', { class: 'doc-sub', text: table.description || table.slug }),
        el('div', { class: 'doc-foot' }, [
          el('span', { class: 'doc-badge', text: t('panel.home.records', { count: table.recordCount }) }),
          el('span', { class: 'doc-badge', text: t('panel.home.columns', { count: table.columnCount }) }),
          el('span', { class: 'doc-foot-sep', text: t('panel.home.updated', { date: formatDate(table.updatedAt) }) })
        ])
      ]);
      grid.appendChild(card);
    });
    $('homeEmpty').hidden = states.tables.length > 0;
    view.scrollTop = savedScroll;
  }

  function openNewTable() {
    openModal({
      title: t('panel.dialog.newTable.title'),
      submitLabel: t('panel.dialog.create'),
      fields: [
        { key: 'name', label: t('panel.dialog.newTable.name'), value: '', placeholder: 'Mini apps' },
        { key: 'description', label: t('panel.dialog.newTable.description'), value: '' },
        {
          key: 'columns',
          label: t('panel.dialog.newTable.columns'),
          type: 'textarea',
          value: 'title | Title | text\nstatus | Status | select\nupdated | Updated | date\nnotes | Notes | text'
        }
      ],
      onSubmit: function (values) {
        var columns = String(values.columns || '').split('\n').map(function (line) {
          var parts = line.split('|').map(function (part) { return part.trim(); });
          if (!parts[0]) return null;
          var column = { key: parts[0], type: (parts[2] || 'text').toLowerCase() };
          if (parts[1]) column.label = parts[1];
          if (column.type === 'select') column.options = [];
          return column;
        }).filter(Boolean);
        return call('createTable', {
          name: values.name,
          description: values.description,
          columns: columns
        }).then(function () {
          return refreshAll(true);
        }).then(function () {
          closeModal();
          if (states.tables.length) openTable(states.tables[0].slug);
        });
      }
    });
  }

  // ── Table detail ────────────────────────────────────────────────────────

  function visibleColumns() {
    if (!states.table) return [];
    var hidden = states.columnsHidden[states.table.slug] || [];
    return states.table.columns.filter(function (column) { return hidden.indexOf(column.key) === -1; });
  }

  function openTable(slug) {
    states.view = 'table';
    states.activeView = '';
    states.sort = [];
    switchView();
    return call('requestTable', { table: slug }).then(function (payload) {
      applyTablePayload(payload);
      renderTable();
    }).catch(function (err) {
      toast(err.message);
    });
  }

  function applyTablePayload(payload) {
    states.table = payload.table;
    states.records = payload.records || [];
    if (!states.columnsHidden[payload.table.slug]) {
      try {
        var stored = localStorage.getItem('dataview.columns.' + payload.table.slug);
        states.columnsHidden[payload.table.slug] = stored ? JSON.parse(stored) : [];
      } catch (_) {
        states.columnsHidden[payload.table.slug] = [];
      }
    }
  }

  function renderTable() {
    var table = states.table;
    if (!table) return;
    var scroll = $('tableScroll');
    var savedScroll = scroll.scrollTop;

    $('tableName').textContent = table.name;
    $('tableSub').textContent = [table.slug, t('panel.home.records', { count: states.records.length })].join(' · ');

    var select = $('viewSelect');
    clear(select);
    select.appendChild(el('option', { value: '', text: t('panel.table.allRecords') }));
    (table.views || []).forEach(function (view) {
      select.appendChild(el('option', { value: view.id, text: view.name, selected: view.id === states.activeView }));
    });
    select.value = states.activeView;

    var head = $('recordsHead');
    clear(head);
    var columns = visibleColumns();
    head.appendChild(el('th', {}, [el('button', { type: 'button', onclick: function () { toggleSort('id'); } }, ['id', sortMark('id')])]));
    columns.forEach(function (column) {
      head.appendChild(el('th', { class: isSorted(column.key) ? 'is-sorted' : '' }, [
        el('button', { type: 'button', onclick: function () { toggleSort(column.key); } }, [column.label || column.key, sortMark(column.key)])
      ]));
    });

    renderRows();
    scroll.scrollTop = savedScroll;
    syncToolbar();
  }

  function sortMark(key) {
    var current = states.sort.find(function (item) { return item.key === key; });
    if (!current) return '';
    return current.dir === 'desc' ? ' ↓' : ' ↑';
  }

  function isSorted(key) {
    return states.sort.some(function (item) { return item.key === key; });
  }

  function toggleSort(key) {
    var current = states.sort.find(function (item) { return item.key === key; });
    if (!current) states.sort = [{ key: key, dir: 'asc' }];
    else if (current.dir === 'asc') states.sort = [{ key: key, dir: 'desc' }];
    else states.sort = [];
    reloadRows();
  }

  function renderRows() {
    var body = $('recordsBody');
    var scroll = $('tableScroll');
    var savedScroll = scroll.scrollTop;
    clear(body);
    var columns = visibleColumns();
    states.records.forEach(function (record) {
      body.appendChild(buildRow(record, columns));
    });
    $('tableEmpty').hidden = states.records.length > 0;
    $('tableEmpty').textContent = states.table && (states.records.length === 0)
      ? (states.activeView ? t('panel.table.emptyFiltered') : t('panel.table.empty'))
      : '';
    applySearchFilter();
    scroll.scrollTop = savedScroll;
  }

  function buildRow(record, columns) {
    var row = el('tr', { dataset: { id: record.id }, onclick: function () { openRecord(record.id); } });
    row.appendChild(el('td', { class: 'cell-id', text: record.id }));
    columns.forEach(function (column) {
      var value = record.fields[column.key];
      var cell = el('td');
      if (value === null || value === undefined || value === '') {
        cell.className = 'cell-empty';
        cell.textContent = '—';
      } else if (column.type === 'select') {
        cell.appendChild(el('span', { class: 'cell-tag', text: formatValue(value) }));
      } else if (column.type === 'bool') {
        cell.textContent = value === true || value === 'true' ? '✓' : '✗';
      } else {
        cell.textContent = formatValue(value);
        cell.title = formatValue(value);
      }
      row.appendChild(cell);
    });
    return row;
  }

  function applySearchFilter() {
    var needle = ($('searchInput').value || '').trim().toLowerCase();
    var rows = $('recordsBody').querySelectorAll('tr');
    var shown = 0;
    rows.forEach(function (row) {
      var match = !needle || row.textContent.toLowerCase().indexOf(needle) !== -1;
      row.hidden = !match;
      if (match) shown += 1;
    });
    var empty = $('tableEmpty');
    if (needle && shown === 0 && states.records.length > 0) {
      empty.hidden = false;
      empty.textContent = t('panel.table.emptyFiltered');
    } else if (!needle && states.records.length > 0) {
      empty.hidden = true;
    }
  }

  function reloadRows() {
    if (!states.table) return;
    return call('requestTable', {
      table: states.table.slug,
      view: states.activeView || undefined,
      sort: states.sort.length ? states.sort : undefined
    }).then(function (payload) {
      states.records = payload.records || [];
      states.table = payload.table;
      renderRows();
    }).catch(function (err) { toast(err.message); });
  }

  function toggleColumnMenu() {
    var menu = $('columnsMenu');
    if (!menu.hidden) { menu.hidden = true; return; }
    clear(menu);
    var table = states.table;
    if (!table) return;
    var hidden = states.columnsHidden[table.slug] || [];
    table.columns.forEach(function (column) {
      var box = el('input', {
        type: 'checkbox',
        checked: hidden.indexOf(column.key) === -1,
        onchange: function (event) {
          var next = (states.columnsHidden[table.slug] || []).filter(function (key) { return key !== column.key; });
          if (!event.target.checked) next.push(column.key);
          states.columnsHidden[table.slug] = next;
          try { localStorage.setItem('dataview.columns.' + table.slug, JSON.stringify(next)); } catch (_) {}
          renderTable();
        }
      });
      menu.appendChild(el('label', { class: 'menu-row' }, [box, el('span', { text: column.label || column.key })]));
    });
    menu.hidden = false;
  }

  function openNewRecord() {
    if (!states.table) return;
    states.view = 'record';
    states.record = { id: '', rev: '', fields: {}, body: '', inline: [] };
    states.recordRev = '';
    states.conflictRev = '';
    states.recordDirty = false;
    states.recordOriginal = { fields: {}, body: '' };
    switchView();
    renderRecord(true);
  }

  function openRecord(id) {
    return call('requestRecord', { table: states.table.slug, record: id }).then(function (payload) {
      states.view = 'record';
      states.record = payload.record;
      states.recordRev = payload.record.rev;
      states.conflictRev = '';
      states.recordDirty = false;
      states.recordOriginal = { fields: Object.assign({}, payload.record.fields), body: payload.record.body };
      switchView();
      renderRecord(false);
    }).catch(function (err) { toast(err.message); });
  }

  // ── Record detail ───────────────────────────────────────────────────────

  function renderRecord(isNew) {
    var record = states.record;
    if (!record || !states.table) return;
    var table = states.table;
    $('recordTitle').textContent = isNew
      ? t('panel.record.newTitle')
      : (formatValue(record.fields.title || record.fields.name || record.id) || record.id);
    $('recordMeta').textContent = isNew
      ? table.name
      : [record.id, t('panel.record.updated') + ' ' + formatDate(record.mtimeMs)].join(' · ');

    var form = $('recordForm');
    clear(form);

    if (isNew) {
      form.appendChild(field({
        key: '__id',
        label: t('panel.record.id'),
        hint: t('panel.record.idHint'),
        value: '',
        placeholder: 'my-record',
        oninput: markDirty
      }));
    }

    var seen = {};
    table.columns.forEach(function (column) {
      seen[column.key] = true;
      form.appendChild(fieldForColumn(column, record.fields[column.key], isNew));
    });
    // Frontmatter keys that are not in the schema still belong to the record:
    // hiding them would make "save" look like it deleted data.
    Object.keys(record.fields).forEach(function (key) {
      if (seen[key] || key === 'id' || key === 'created' || key === 'updated') return;
      form.appendChild(field({
        key: key,
        label: key,
        value: formatValue(record.fields[key]),
        oninput: markDirty
      }));
    });

    $('bodyEditor').value = record.body || '';
    $('bodyEditor').oninput = markDirty;
    $('bodyEditor').placeholder = t('panel.record.bodyPlaceholder');

    renderInline(record.inline || []);
    $('conflictBanner').hidden = true;
    $('conflictDiffView').hidden = true;
    $('recordDelete').hidden = isNew;
    syncToolbar();
  }

  function fieldForColumn(column, value, isNew) {
    var current = value === undefined || value === null ? '' : value;
    if (column.type === 'bool') {
      var box = el('input', { type: 'checkbox', checked: current === true || current === 'true', dataset: { key: column.key } });
      box.addEventListener('change', markDirty);
      return el('div', { class: 'field' }, [
        el('span', { class: 'field-label' }, [column.label || column.key, el('span', { class: 'field-key', text: column.key })]),
        el('label', { class: 'field-check' }, [box, el('span', { text: current === true ? 'true' : 'false' })])
      ]);
    }
    if (column.type === 'select') {
      var options = (column.options || []).slice();
      if (current && options.indexOf(String(current)) === -1) options.push(String(current));
      var select = el('select', { dataset: { key: column.key } });
      select.appendChild(el('option', { value: '', text: '—' }));
      options.forEach(function (option) {
        select.appendChild(el('option', { value: option, text: option, selected: option === String(current) }));
      });
      select.addEventListener('change', markDirty);
      return el('div', { class: 'field' }, [
        el('span', { class: 'field-label' }, [column.label || column.key, el('span', { class: 'field-key', text: column.key })]),
        select
      ]);
    }
    return field({
      key: column.key,
      label: column.label || column.key,
      hint: column.key !== (column.label || column.key) ? column.key : '',
      value: formatValue(current),
      type: column.type === 'number' ? 'number' : column.type === 'url' ? 'url' : 'text',
      placeholder: column.type === 'date' ? 'YYYY-MM-DD' : '',
      required: column.required === true,
      oninput: markDirty
    });
  }

  function field(options) {
    var input = el('input', {
      type: options.type || 'text',
      value: options.value === undefined ? '' : options.value,
      placeholder: options.placeholder || '',
      dataset: { key: options.key },
      required: options.required === true
    });
    input.addEventListener('input', options.oninput || function () {});
    return el('div', { class: 'field' }, [
      el('span', { class: 'field-label' }, [
        options.label,
        options.hint ? el('span', { class: 'field-key', text: options.hint }) : null
      ]),
      input
    ]);
  }

  function renderInline(inline) {
    var list = $('inlineList');
    clear(list);
    if (!inline.length) {
      list.appendChild(el('p', { class: 'inline-empty', text: t('panel.record.inlineEmpty') }));
      return;
    }
    inline.forEach(function (entry) {
      list.appendChild(el('div', { class: 'inline-row' }, [
        el('span', { class: 'inline-key', text: entry.key }),
        el('span', { class: 'inline-value', text: entry.value || '—' }),
        el('span', { class: 'inline-line', text: 'L' + entry.line })
      ]));
    });
  }

  function markDirty() {
    states.recordDirty = true;
  }

  function collectFields() {
    var fields = {};
    var inputs = $('recordForm').querySelectorAll('[data-key]');
    inputs.forEach(function (input) {
      var key = input.dataset.key;
      if (!key || key === '__id') return;
      if (input.type === 'checkbox') {
        fields[key] = input.checked;
        return;
      }
      var value = input.value;
      if (typeof value === 'string') value = value.trim();
      var original = states.record && states.record.fields ? states.record.fields[key] : undefined;
      if (value === '') {
        if (original !== undefined && original !== null) fields[key] = null;
        return;
      }
      if (input.type === 'number') {
        var num = Number(value);
        fields[key] = isNaN(num) ? value : num;
        return;
      }
      fields[key] = value;
    });
    return fields;
  }

  function saveRecord(forceRev) {
    if (!states.table || !states.record) return;
    if (states.busy) return;
    states.busy = true;
    var isNew = !states.record.id;
    var fields = collectFields();
    var body = $('bodyEditor').value;
    var idInput = $('recordForm').querySelector('[data-key="__id"]');
    if (idInput && idInput.value.trim()) states.record.id = idInput.value.trim();
    var request = isNew
      ? call('createRecord', { table: states.table.slug, id: states.record.id || undefined, fields: fields, body: body })
      : call('saveRecord', {
        table: states.table.slug,
        record: states.record.id,
        rev: forceRev || states.recordRev,
        fields: fields,
        body: body
      });
    request.then(function (result) {
      states.busy = false;
      if (result && result.type === 'conflict') {
        showConflict(result.current);
        return;
      }
      states.recordRev = result.rev;
      states.conflictRev = '';
      states.recordDirty = false;
      states.record = Object.assign({}, states.record, { id: result.record, rev: result.rev });
      states.recordOriginal = { fields: collectFields(), body: body };
      toast(t('panel.record.saved'));
      // Saving a new record turns the page into an existing record.
      return call('requestRecord', { table: states.table.slug, record: result.record }).then(function (payload) {
        states.record = payload.record;
        states.recordRev = payload.record.rev;
        states.recordDirty = false;
        states.recordOriginal = { fields: Object.assign({}, payload.record.fields), body: payload.record.body };
        renderRecord(false);
        return refreshTableQuietly();
      });
    }).catch(function (err) {
      states.busy = false;
      toast(err.message);
    });
  }

  function showConflict(current) {
    states.conflictRev = current.rev;
    states.conflictCurrent = current;
    var banner = $('conflictBanner');
    banner.hidden = false;
    $('conflictDiffView').hidden = true;
    $('conflictDiffView').textContent = '';
  }

  function conflictDiffText(a, b) {
    var left = String(a || '').split('\n');
    var right = String(b || '').split('\n');
    var out = [];
    var max = Math.max(left.length, right.length);
    for (var i = 0; i < max; i += 1) {
      if ((left[i] || '') !== (right[i] || '')) {
        if (left[i] !== undefined) out.push('- ' + left[i]);
        if (right[i] !== undefined) out.push('+ ' + right[i]);
      }
    }
    return out.join('\n') || '(no line-level difference)';
  }

  function refreshTableQuietly() {
    if (!states.table) return Promise.resolve();
    return call('requestTable', { table: states.table.slug }).then(function (payload) {
      states.records = payload.records || [];
      states.table = payload.table;
      return null;
    }).catch(function () { return null; });
  }

  function deleteRecordNow() {
    if (!states.record || !states.record.id || !states.table) return;
    call('deleteRecord', { table: states.table.slug, record: states.record.id }).then(function () {
      toast(t('panel.toast.deleted'));
      states.view = 'table';
      switchView();
      return call('requestTable', { table: states.table.slug }).then(function (payload) {
        applyTablePayload(payload);
        renderTable();
      });
    }).catch(function (err) { toast(err.message); });
  }

  // ── Level switching ─────────────────────────────────────────────────────

  function switchView() {
    $('homeView').hidden = states.view !== 'home';
    $('tableView').hidden = states.view !== 'table';
    $('recordView').hidden = states.view !== 'record';
    document.body.dataset.view = states.view;
    syncToolbar();
  }

  function goHome() {
    return guardLeave(function () {
      states.view = 'home';
      states.table = null;
      states.record = null;
      switchView();
      return refreshAll(false);
    });
  }

  /**
   * Leaving an edited record with unsaved changes must be a choice, not a
   * silent loss. `action` runs either immediately (nothing to lose) or after
   * the user explicitly discards the draft.
   */
  var pendingLeave = null;

  function guardLeave(action) {
    if (states.view !== 'record' || !states.recordDirty) return action();
    pendingLeave = action;
    openModal({
      title: t('panel.record.unsavedTitle'),
      body: t('panel.record.unsavedBody'),
      submitLabel: t('panel.record.discard'),
      fields: [],
      onSubmit: function () {
        closeModal();
        states.recordDirty = false;
        var next = pendingLeave;
        pendingLeave = null;
        if (next) next();
        return Promise.resolve();
      }
    });
    return undefined;
  }

  function refreshAll(force) {
    return call(force ? 'rescan' : 'requestTables').then(function (payload) {
      if (payload && payload.type === 'init') {
        applyInit(payload);
      } else if (payload && payload.tables) {
        states.tables = payload.tables;
        if (payload.tablesRoot) states.tablesRoot = payload.tablesRoot;
        renderHome();
      }
      return null;
    }).catch(function (err) { toast(err.message); });
  }

  function applyInit(payload) {
    states.tablesRoot = payload.tablesRoot || '';
    states.tables = payload.tables || [];
    states.strings = payload.strings || states.strings;
    states.viewScope = payload.env && payload.env.view ? payload.env.view : states.viewScope;
    var appView = states.viewScope === 'appView';
    $('appHeader').hidden = !appView;
    if (api && api.panel && appView) {
      try {
        Promise.resolve(api.panel.setTitle(t('panel.appTitle'))).catch(function () {});
      } catch (_) {}
    }
    applyStaticI18n();
    if (states.view === 'home') renderHome();
    else if (states.view === 'table' && states.table) renderTable();
    syncToolbar();
  }

  // ── Live updates from the AI ────────────────────────────────────────────

  function handleEvent(event) {
    if (!event || !event.event) return;
    if (event.kind === 'tables' || event.event === 'tables') {
      refreshAll(false);
      return;
    }
    if (event.event === 'table') {
      if (states.view === 'table' && states.table && states.table.slug === event.table) {
        var scroll = $('tableScroll').scrollTop;
        call('requestTable', { table: event.table }).then(function (payload) {
          applyTablePayload(payload);
          renderTable();
          $('tableScroll').scrollTop = scroll;
        });
      }
      return;
    }
    if (event.event === 'record' && event.table) {
      if (states.view === 'table' && states.table && states.table.slug === event.table && event.record) {
        updateRowInPlace(event.table, event.record);
        return;
      }
      if (states.view === 'record' && states.table && states.table.slug === event.table && states.record && states.record.id === event.record) {
        if (event.origin === 'ai') {
          call('requestRecord', { table: event.table, record: event.record }).then(function (payload) {
            if (!states.recordDirty) {
              states.record = payload.record;
              states.recordRev = payload.record.rev;
              states.recordOriginal = { fields: Object.assign({}, payload.record.fields), body: payload.record.body };
              renderRecord(false);
            } else {
              // Never touch the draft: keep it on screen and let the user choose.
              showConflict(payload.record);
            }
          }).catch(function () {});
        }
      }
    }
  }

  function updateRowInPlace(table, id) {
    call('requestRecord', { table: table, record: id }).then(function (payload) {
      var index = states.records.findIndex(function (record) { return record.id === id; });
      if (index === -1) {
        // The AI created a record we do not have yet: reload the list, but
        // keep the scroll position so the reader does not lose their place.
        var scroll = $('tableScroll').scrollTop;
        reloadRows().then(function () { $('tableScroll').scrollTop = scroll; });
        return;
      }
      states.records[index] = payload.record;
      var row = $('recordsBody').querySelector('tr[data-id="' + id.replace(/"/g, '\\"') + '"]');
      if (!row) return;
      var replacement = buildRow(payload.record, visibleColumns());
      row.replaceWith(replacement);
    }).catch(function () {});
  }

  // ── Toolbar ─────────────────────────────────────────────────────────────

  function syncToolbar() {
    if (!api || !api.panel) return;
    var state = {
      back: states.view !== 'home',
      'new-record': states.view === 'table'
    };
    try {
      if (api.panel.updateToolbarItem) {
        Promise.resolve(api.panel.updateToolbarItem('back', { disabled: !state.back })).catch(function () {});
        Promise.resolve(api.panel.updateToolbarItem('new-record', { disabled: !state['new-record'] })).catch(function () {});
      }
    } catch (_) {}
  }

  function handleToolbar(itemId) {
    if (itemId === 'back') {
      if (states.view === 'record') {
        guardLeave(function () {
          states.view = 'table';
          switchView();
          refreshTableQuietly().then(function () { renderTable(); });
        });
      } else if (states.view === 'table') {
        goHome();
      }
      return;
    }
    if (itemId === 'new-table') { openNewTable(); return; }
    if (itemId === 'new-record') {
      if (states.view === 'home') return;
      if (states.view === 'record' && states.table) {
        states.view = 'table';
        switchView();
      }
      openNewRecord();
      return;
    }
    if (itemId === 'import') { openImport(); return; }
    if (itemId === 'export') { openExport(); return; }
    if (itemId === 'refresh') {
      states.view === 'home' ? refreshAll(true) : openTable(states.table.slug);
    }
  }

  // ── CSV ─────────────────────────────────────────────────────────────────

  function openImport() {
    if (!states.table) { toast(t('panel.table.newRecord')); return; }
    openModal({
      title: t('panel.dialog.import.title'),
      body: t('panel.dialog.import.body'),
      submitLabel: t('panel.dialog.import.submit'),
      fields: [{ key: 'csv', label: t('panel.dialog.import.field'), type: 'textarea', value: '' }],
      onSubmit: function (values) {
        return call('importCsv', { table: states.table.slug, csv: values.csv }).then(function (result) {
          closeModal();
          toast(t('panel.toast.imported', { count: result.count }));
          return reloadRows();
        });
      }
    });
  }

  function openExport() {
    if (!states.table) return;
    call('exportCsv', { table: states.table.slug, view: states.activeView || undefined }).then(function (result) {
      openModal({
        title: t('panel.dialog.export.title'),
        body: result.table + ' · ' + t('panel.home.records', { count: result.count }),
        submitLabel: t('panel.toast.exported'),
        fields: [{ key: 'csv', label: 'CSV', type: 'textarea', value: result.csv }],
        onSubmit: function (values) {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(values.csv).then(function () {
              closeModal();
              toast(t('panel.toast.exported'));
            }).catch(function () { closeModal(); });
          } else {
            closeModal();
          }
          return Promise.resolve();
        }
      });
    }).catch(function (err) { toast(err.message); });
  }

  function openRootDialog() {
    openModal({
      title: t('panel.dialog.root.title'),
      body: t('panel.dialog.root.body'),
      submitLabel: t('panel.dialog.root.save'),
      fields: [{ key: 'root', label: t('panel.dialog.root.field'), value: states.tablesRoot }],
      onSubmit: function (values) {
        return call('setTablesRoot', { root: values.root }).then(function () {
          closeModal();
          return goHome();
        });
      }
    });
  }

  // ── Boot ────────────────────────────────────────────────────────────────

  function bind() {
    $('newTable').addEventListener('click', openNewTable);
    $('tableBack').addEventListener('click', goHome);
    $('recordBack').addEventListener('click', function () {
      guardLeave(function () {
        states.view = 'table';
        switchView();
        refreshTableQuietly().then(function () { renderTable(); });
      });
    });
    $('newRecord').addEventListener('click', openNewRecord);
    $('searchInput').addEventListener('input', applySearchFilter);
    $('columnsBtn').addEventListener('click', function (event) {
      event.stopPropagation();
      toggleColumnMenu();
    });
    document.addEventListener('click', function (event) {
      var menu = $('columnsMenu');
      if (!menu.hidden && !menu.contains(event.target) && event.target !== $('columnsBtn')) menu.hidden = true;
    });
    $('viewSelect').addEventListener('change', function () {
      states.activeView = $('viewSelect').value;
      reloadRows();
    });
    $('recordSave').addEventListener('click', function () { saveRecord(''); });
    $('recordDelete').addEventListener('click', function () {
      // A native confirm() is blocked in the webview and impossible to drive
      // from the smoke test; the shared modal is both.
      openModal({
        title: t('panel.dialog.confirmDelete'),
        body: t('panel.record.deleteHint'),
        submitLabel: t('panel.record.delete'),
        fields: [],
        onSubmit: function () {
          closeModal();
          deleteRecordNow();
          return Promise.resolve();
        }
      });
    });
    $('conflictMine').addEventListener('click', function () {
      $('conflictBanner').hidden = true;
      saveRecord(states.conflictRev);
    });
    $('conflictTheirs').addEventListener('click', function () {
      var current = states.conflictCurrent;
      if (!current) return;
      states.record = current;
      states.recordRev = current.rev;
      states.recordDirty = false;
      states.recordOriginal = { fields: Object.assign({}, current.fields), body: current.body };
      $('conflictBanner').hidden = true;
      renderRecord(false);
    });
    $('conflictDiff').addEventListener('click', function () {
      var view = $('conflictDiffView');
      if (!view.hidden) { view.hidden = true; return; }
      var current = states.conflictCurrent;
      if (!current) return;
      var mine = $('bodyEditor').value;
      view.textContent = conflictDiffText(states.recordOriginal ? states.recordOriginal.body : '', (current.body || '') + '\n--- mine ---\n' + mine);
      view.hidden = false;
    });
    $('conflictDismiss').addEventListener('click', function () {
      $('conflictBanner').hidden = true;
    });
    $('changeRoot').addEventListener('click', openRootDialog);
    $('modalCancel').addEventListener('click', function (event) {
      event.preventDefault();
      closeModal();
    });
    $('modalForm').addEventListener('submit', function (event) {
      event.preventDefault();
      if (!modalSubmitHandler) { closeModal(); return; }
      var values = modalSubmitHandler();
      var button = $('modalSubmit');
      button.disabled = true;
      Promise.resolve(values).then(function (result) {
        return currentModalHandler ? currentModalHandler(result) : result;
      }).catch(function (err) {
        toast(err && err.message ? err.message : String(err));
      }).then(function () {
        button.disabled = false;
      });
    });
    document.addEventListener('keydown', function (event) {
      var meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === 's' && states.view === 'record') {
        event.preventDefault();
        saveRecord('');
      }
    });
  }

  var currentModalHandler = null;

  // The modal form's submit path is shared by every dialog; `openModal` swaps
  // the handler so a stale one can never fire.
  var originalOpenModal = openModal;
  openModal = function (options) {
    currentModalHandler = options.onSubmit || null;
    originalOpenModal(options);
  };

  onMessage(function (message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'response') {
      var entry = pending[message.requestId];
      if (!entry) return;
      delete pending[message.requestId];
      if (message.ok) entry.resolve(message.data);
      else entry.reject(new Error(message.error || 'The host rejected the request.'));
      return;
    }
    if (message.type === 'init') { applyInit(message); return; }
    if (message.type === 'event') { handleEvent(message); return; }
    if (message.type === 'error') { if (message.message) toast(message.message); return; }
    if (message.type === 'finch:env') {
      states.viewScope = message.view || states.viewScope;
      $('appHeader').hidden = states.viewScope !== 'appView';
      // Both AppView and AppPanel can be re-bound; ask for a fresh snapshot
      // instead of trusting what this page already has.
      refreshAll(false);
      return;
    }
    if (message.type === 'finch:menu') { handleToolbar(message.itemId); return; }
  });

  bind();
  switchView();
  // Handshake: the host may have pushed `init` before this listener existed,
  // so ask once. A duplicate push is harmless — applyInit only re-renders.
  call('requestInit').then(applyInit).catch(function () {});
})();
