#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/2760d04624947a5e53afc1b9cdd9b92c98a3c5afa8029da1f849ef515115a00e/contract';
import startContract from '../../snapshots/2760d04624947a5e53afc1b9cdd9b92c98a3c5afa8029da1f849ef515115a00e/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/347b70aab21915a3f404dff0ae25d17ac5044ae7d79a5e7dc23c49cd71ef7f3d/contract';
import endContract from '../../snapshots/347b70aab21915a3f404dff0ae25d17ac5044ae7d79a5e7dc23c49cd71ef7f3d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'Newer',
        columns: [
          col('id', 'uuid', { notNull: true, codecRef: { codecId: 'pg/uuid@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
