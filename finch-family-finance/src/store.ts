// Store：对上层保持和 JSON 版一致的接口，底层换成 SQLite。
// 数据文件在小程序私有存储目录，用户不需要选路径。
import { Db, slugOf } from './db';
import type { Rates, Snapshot } from './types';

export { slugOf };

export class Store {
  readonly db: Db;

  constructor(dir: string) {
    this.db = new Db(dir);
  }

  get file(): string {
    return this.db.file;
  }

  ensureDirs(): void {
    // 建库即建目录，保留同名方法兼容旧调用
    void this.db;
  }

  list(): string[] {
    return this.db.listMonths();
  }

  exists(month: string): boolean {
    return this.db.exists(month);
  }

  read(month: string): Snapshot {
    const s = this.db.readSnapshot(month);
    if (!s) throw new Error(`快照不存在：${month}`);
    return s;
  }

  readAll(): Snapshot[] {
    return this.list()
      .map((m) => {
        try {
          return this.db.readSnapshot(m);
        } catch {
          return undefined;
        }
      })
      .filter((s): s is Snapshot => !!s);
  }

  write(snap: Snapshot): string {
    this.db.writeSnapshot(snap);
    return this.file;
  }

  /** SQLite 里直接删；调用方若要留档，先自行导出 */
  remove(month: string): string {
    if (!this.db.exists(month)) throw new Error(`快照不存在：${month}`);
    this.db.removeSnapshot(month);
    return `${month} 已从数据库删除`;
  }

  readRates(): Rates {
    return this.db.readRates();
  }
}
