/**
 * Panel and settings-menu copy, bundled with the mini tool.
 *
 * `ctx.i18n` only resolves the fields a manifest declares (name, description,
 * appView/appPanel/settingsMenu overrides) — custom keys such as `panel.save`
 * never resolve on a real host and silently render as the raw key. So this
 * copy travels with the code: the backend picks a catalog from
 * `ctx.i18n.locale`, the panel picks one from the `locale` in its init payload.
 */

export type Locale = 'en' | 'zh';

/** Maps any Finch locale (zh-CN, zh-HK, en-US…) onto a catalog we ship. */
export function resolveLocale(locale: string | undefined): Locale {
  return locale && /^zh/i.test(locale) ? 'zh' : 'en';
}

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

const EN: Record<string, string> = {
  "dialog.cancel": "Cancel",
  "dialog.root.body": "Absolute path to the folder that holds your tables. Point it at a project directory to keep the notes in git.",
  "dialog.root.changed": "Tables folder: {path}",
  "dialog.root.field": "Folder path",
  "dialog.root.save": "Switch folder",
  "dialog.root.title": "Tables folder",
  "menu.changeRoot": "Change folder",
  "menu.rescan": "Rescan all tables",
  "menu.rescanned": "Rescanned {count} table(s).",
  "menu.root": "Tables folder",
  "panel.appTitle": "Data Tables",
  "panel.back": "Back",
  "panel.conflict.body": "Your draft is still here. Choose which version to keep.",
  "panel.conflict.diff": "Show differences",
  "panel.conflict.dismiss": "Keep editing",
  "panel.conflict.mine": "Keep mine",
  "panel.conflict.theirs": "Use the AI version",
  "panel.conflict.title": "The AI just changed this record",
  "panel.dialog.cancel": "Cancel",
  "panel.dialog.confirmDelete": "Move this record to .trash?",
  "panel.dialog.create": "Create",
  "panel.dialog.export.title": "Export CSV",
  "panel.dialog.import.body": "Paste CSV text. The first row becomes the column set; the id or title column names the record file.",
  "panel.dialog.import.field": "CSV",
  "panel.dialog.import.submit": "Import",
  "panel.dialog.import.title": "Import CSV",
  "panel.dialog.newTable.columns": "Columns (one per line: key | label | type)",
  "panel.dialog.newTable.description": "Description",
  "panel.dialog.newTable.name": "Table name",
  "panel.dialog.newTable.title": "New table",
  "panel.dialog.root.body": "Absolute path to the folder that holds your tables. Point it at a project directory to keep the notes in git.",
  "panel.dialog.root.browse": "Pick a file inside the folder",
  "panel.dialog.root.browseHint": "Finch has no folder picker here yet — choose any file inside the folder and its parent folder becomes the tables root.",
  "panel.dialog.root.field": "Folder path",
  "panel.dialog.root.save": "Switch folder",
  "panel.dialog.root.title": "Tables folder",
  "panel.home.changeRoot": "Change folder",
  "panel.home.columns": "{count} columns",
  "panel.home.emptyBody": "Create a table to start turning notes into records.",
  "panel.home.emptyTitle": "No tables yet",
  "panel.home.newTable": "New table",
  "panel.home.records": "{count} records",
  "panel.home.root": "Folder",
  "panel.home.tagline": "Every record is a Markdown file. Edit here or ask the AI — both write the same notes.",
  "panel.home.title": "Data Tables",
  "panel.home.updated": "Updated {date}",
  "panel.record.body": "Body",
  "panel.record.bodyPlaceholder": "Notes about this record…",
  "panel.record.delete": "Move to .trash",
  "panel.record.deleteHint": "The file moves to <tablesRoot>/.trash/. Nothing is permanently deleted.",
  "panel.record.empty": "Add at least one field (or some body text) before saving.",
  "panel.record.discard": "Discard changes",
  "panel.record.id": "Record id",
  "panel.record.idHint": "The file name. Renaming breaks links from other notes.",
  "panel.record.inline": "Inline fields (read-only)",
  "panel.record.inlineEmpty": "No Key:: Value fields in the body.",
  "panel.record.newTitle": "New record",
  "panel.record.save": "Save",
  "panel.record.saved": "Saved",
  "panel.record.unsavedBody": "Leaving this record now discards your draft.",
  "panel.record.unsavedTitle": "You have unsaved changes",
  "panel.record.updated": "Updated",
  "panel.table.allRecords": "All records",
  "panel.table.columns": "Columns",
  "panel.table.empty": "No records yet. Add the first one.",
  "panel.table.emptyFiltered": "No record matches this view.",
  "panel.table.newRecord": "New record",
  "panel.table.refresh": "Rescan files",
  "panel.table.search": "Filter records…",
  "panel.table.view": "View",
  "panel.toast.deleted": "Moved to .trash",
  "panel.toast.exported": "CSV copied to the clipboard",
  "panel.toast.imported": "Imported {count} records",
};

const ZH: Record<string, string> = {
  "dialog.cancel": "取消",
  "dialog.root.body": "存放所有表格的绝对路径。指向项目目录就能让这些笔记进 git。",
  "dialog.root.changed": "表格目录：{path}",
  "dialog.root.field": "目录路径",
  "dialog.root.save": "切换目录",
  "dialog.root.title": "表格目录",
  "menu.changeRoot": "切换目录",
  "menu.rescan": "重新扫描所有表格",
  "menu.rescanned": "已重新扫描 {count} 张表。",
  "menu.root": "表格目录",
  "panel.appTitle": "数据表",
  "panel.back": "返回",
  "panel.conflict.body": "你的草稿还在，选择保留哪一版。",
  "panel.conflict.diff": "看差异",
  "panel.conflict.dismiss": "继续编辑",
  "panel.conflict.mine": "用我的",
  "panel.conflict.theirs": "用 AI 版",
  "panel.conflict.title": "AI 刚改过这条记录",
  "panel.dialog.cancel": "取消",
  "panel.dialog.confirmDelete": "把这条记录移到 .trash？",
  "panel.dialog.create": "创建",
  "panel.dialog.export.title": "导出 CSV",
  "panel.dialog.import.body": "粘贴 CSV 文本。第一行作为列，id 或 title 列决定记录文件名。",
  "panel.dialog.import.field": "CSV",
  "panel.dialog.import.submit": "导入",
  "panel.dialog.import.title": "导入 CSV",
  "panel.dialog.newTable.columns": "列（每行一个：key | 名称 | 类型）",
  "panel.dialog.newTable.description": "说明",
  "panel.dialog.newTable.name": "表格名称",
  "panel.dialog.newTable.title": "新建表格",
  "panel.dialog.root.body": "存放所有表格的绝对路径。指向项目目录就能让这些笔记进 git。",
  "panel.dialog.root.browse": "选目录里的一个文件",
  "panel.dialog.root.browseHint": "Finch 目前没有目录选择器：选中目录里的任意一个文件，它所在的目录就会成为表格目录。",
  "panel.dialog.root.field": "目录路径",
  "panel.dialog.root.save": "切换目录",
  "panel.dialog.root.title": "表格目录",
  "panel.home.changeRoot": "切换目录",
  "panel.home.columns": "{count} 列",
  "panel.home.emptyBody": "建一张表，就能开始把笔记变成记录。",
  "panel.home.emptyTitle": "还没有表格",
  "panel.home.newTable": "新建表格",
  "panel.home.records": "{count} 条记录",
  "panel.home.root": "目录",
  "panel.home.tagline": "每条记录都是一个 Markdown 文件。你在这里改，或者让 AI 改——写的是同一份笔记。",
  "panel.home.title": "数据表",
  "panel.home.updated": "更新于 {date}",
  "panel.record.body": "正文",
  "panel.record.bodyPlaceholder": "关于这条记录的说明…",
  "panel.record.delete": "移到 .trash",
  "panel.record.deleteHint": "文件会移进 <tablesRoot>/.trash/，不会真的删除。",
  "panel.record.empty": "先填至少一个字段（或写点正文）再保存。",
  "panel.record.discard": "放弃修改",
  "panel.record.id": "记录 id",
  "panel.record.idHint": "就是文件名。改名会让其它笔记里的链接断掉。",
  "panel.record.inline": "行内字段（只读）",
  "panel.record.inlineEmpty": "正文里没有 Key:: Value 字段。",
  "panel.record.newTitle": "新建记录",
  "panel.record.save": "保存",
  "panel.record.saved": "已保存",
  "panel.record.unsavedBody": "现在离开这条记录，草稿就会丢掉。",
  "panel.record.unsavedTitle": "还有未保存的修改",
  "panel.record.updated": "更新于",
  "panel.table.allRecords": "全部记录",
  "panel.table.columns": "列",
  "panel.table.empty": "还没有记录，先加一条。",
  "panel.table.emptyFiltered": "这个视图下没有匹配的记录。",
  "panel.table.newRecord": "新建记录",
  "panel.table.refresh": "重新扫描文件",
  "panel.table.search": "筛选记录…",
  "panel.table.view": "视图",
  "panel.toast.deleted": "已移到 .trash",
  "panel.toast.exported": "CSV 已复制到剪贴板",
  "panel.toast.imported": "已导入 {count} 条记录",
};

const CATALOGS: Record<Locale, Record<string, string>> = { en: EN, zh: ZH };

/**
 * Translator for one locale. A missing key falls back to English and then to
 * the key itself, which the UI tests treat as a failure — never a silent blank.
 */
export function translator(locale: string | undefined): Translate {
  const table = CATALOGS[resolveLocale(locale)];
  return (key, vars) => {
    let template = table[key] ?? EN[key] ?? key;
    if (vars) {
      template = template.replace(/\{(\w+)\}/g, (match, name: string) =>
        vars[name] === undefined ? match : String(vars[name]),
      );
    }
    return template;
  };
}

export function catalogKeys(locale: Locale): string[] {
  return Object.keys(CATALOGS[locale]).sort();
}
