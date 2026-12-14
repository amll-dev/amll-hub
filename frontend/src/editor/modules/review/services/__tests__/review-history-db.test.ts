import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewHistoryRecord } from '../review-history-db';

const DB_NAME = 'amll-review-history-db';

/** 旧版本（v2 及更早）落盘的 structure 形状：带着元素图 */
const legacyRecord = {
  id: 'legacy-1',
  prNumber: 7,
  prTitle: '旧记录',
  fileName: 'legacy.ttml',
  source: 'pr',
  createdAt: 1,
  contentHash: 'HASH',
  data: { lyricLines: [], metadata: [], vocalTags: [], agents: [] },
  structure: {
    schemaVersion: 2,
    contentHash: 'HASH',
    documentId: 'doc-1',
    elementIds: ['e:1'],
    elements: [{ id: 'e:1', kind: 'line' }],
    lines: [{ lineIndex: 0, sourceLineId: 'l-1' }],
  },
};

/** 按 v2 的 schema 建库并写入旧记录，模拟升级前的用户库 */
async function seedLegacyDB() {
  const db = await openDB(DB_NAME, 2, {
    upgrade(database) {
      const store = database.createObjectStore('sessions', { keyPath: 'id' });
      store.createIndex('by-pr', 'prNumber');
      store.createIndex('by-pr-date', ['prNumber', 'createdAt']);
      store.createIndex('by-created-at', 'createdAt');
      store.createIndex('by-content-hash', 'contentHash');
    },
  });
  await db.put('sessions', legacyRecord as unknown as ReviewHistoryRecord);
  db.close();
}

describe('审核历史库 v1/v2 → v3 迁移', () => {
  beforeEach(async () => {
    // deleteDB 必须在任何模块连接建立之前执行，否则会被打开的连接阻塞
    await deleteDB(DB_NAME);
    vi.resetModules();
  });

  it('升级时收窄旧 structure，丢掉元素图但保留行映射，且迁移后仍可写入', async () => {
    await seedLegacyDB();

    const mod = await import('../review-history-db');

    const migrated = await mod.getReviewHistoryByPr(7);
    expect(migrated).toHaveLength(1);
    const structure = migrated[0]?.structure as unknown as Record<string, unknown>;
    expect(structure.schemaVersion).toBe(2);
    expect(structure.contentHash).toBe('HASH');
    expect(structure.lines).toEqual([{ lineIndex: 0, sourceLineId: 'l-1' }]);
    expect(structure.documentId).toBeUndefined();
    expect(structure.elementIds).toBeUndefined();
    expect(structure.elements).toBeUndefined();

    // 迁移没有破坏写入路径：新记录按 v3 形状原样保存
    const fresh = {
      ...legacyRecord,
      id: 'fresh-1',
      structure: {
        schemaVersion: 2,
        contentHash: 'HASH',
        lines: [{ lineIndex: 3, sourceLineId: 'l-9' }],
      },
    } as unknown as ReviewHistoryRecord;
    await mod.saveReviewHistory(fresh);

    const records = await mod.getReviewHistoryByPr(7);
    expect(records.map((item) => item.id).sort()).toEqual(['fresh-1', 'legacy-1']);
    expect(records.find((item) => item.id === 'fresh-1')?.structure.lines).toEqual([
      { lineIndex: 3, sourceLineId: 'l-9' },
    ]);
  });
});
