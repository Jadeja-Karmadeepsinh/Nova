#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/34f6f10190efa2bc591150aab6cf82abe295c880489c5e83698886a743ee56b6/contract';
import endContract from '../../snapshots/34f6f10190efa2bc591150aab6cf82abe295c880489c5e83698886a743ee56b6/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/9af3fe4349c8cb02de6baace56d51d431a3730b7ab3d73cabc2101de747a14e4/contract';
import startContract from '../../snapshots/9af3fe4349c8cb02de6baace56d51d431a3730b7ab3d73cabc2101de747a14e4/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'Fragment',
        column: col('trafficAccessToken', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
