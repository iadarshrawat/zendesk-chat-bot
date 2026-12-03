import 'dotenv/config';
import sql from 'mssql';
import { sqlServerConfig } from '../../src/loaders/database/sql/index.js';
import {
  applyIssueTypeSchema,
  applyIntentSchema,
  applyHandoffSchema,
  applyHandoffTransferSchema,
  applyMessagingSchema,
  applyMonitoringScoresSchema,
  databaseTarget,
  initializeCoreSchema
} from '../../src/models/schema/index.js';
import { safeErrorMetadata } from '../../src/common/utils/timingLogger/index.js';

const config = sqlServerConfig();
const target = databaseTarget(config.database);
const [flag, confirmedTarget] = process.argv.slice(2);
if (flag !== '--confirm-target' || confirmedTarget !== target || process.argv.length !== 4) {
  throw new Error(`Migration requires --confirm-target ${target}; no database connection was made`);
}

const pool = new sql.ConnectionPool(config);
pool.on('error', error => {
  console.error('SQL Server migration pool error', safeErrorMetadata(error));
});

try {
  await pool.connect();
  await initializeCoreSchema(pool, process.env.DB_SCHEMA);
  await applyIssueTypeSchema(pool, process.env.DB_SCHEMA);
  await applyIntentSchema(pool, process.env.DB_SCHEMA);
  await applyHandoffSchema(pool, process.env.DB_SCHEMA);
  await applyHandoffTransferSchema(pool, process.env.DB_SCHEMA);
  await applyMessagingSchema(pool, process.env.DB_SCHEMA);
  const reclassified = await applyMonitoringScoresSchema(pool, process.env.DB_SCHEMA);
  console.log(`SQL Server migration complete for ${target}. Monitoring sessions reclassified as satisfied: ${reclassified}.`);
} catch (error) {
  console.error('SQL Server migration failed', safeErrorMetadata(error));
  process.exitCode = 1;
} finally {
  await pool.close();
}
