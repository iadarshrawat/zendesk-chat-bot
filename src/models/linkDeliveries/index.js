import sql from 'mssql';
import { getPool } from '../../loaders/database/sql/index.js';
import { executeBoundedSql } from '../../common/utils/boundedSql/index.js';
import { sqlTable } from '../schema/index.js';

/** Store only official link actions included in an acknowledged bot message. */
export async function saveDeliveredLinks(messageId, links) {
  if (typeof messageId !== 'string' || !messageId || messageId.length > 128 || !links.length) return;
  const table = sqlTable('bot_message_link_deliveries');
  await executeBoundedSql(getPool(),
    `INSERT INTO ${table} (message_id, links_json, created_at)
      SELECT @messageId, @links, SYSUTCDATETIME()
      WHERE NOT EXISTS (SELECT 1 FROM ${table} WITH (UPDLOCK, HOLDLOCK) WHERE message_id = @messageId)`,
    { messageId, links: JSON.stringify(links) },
    { timeoutMs: 1_500, stage: 'mssql.link_delivery_save',
      parameterTypes: { messageId: sql.NVarChar(128), links: sql.NVarChar(sql.MAX) } });
}

/** Resolve preserved buttons by the message IDs supplied by the ticket log. */
export async function deliveredLinksByMessageId(db, messageIds) {
  if (!messageIds.length) return new Map();
  const result = await executeBoundedSql(db,
    `SELECT message_id, links_json FROM ${sqlTable('bot_message_link_deliveries')}
      WHERE message_id IN (SELECT value FROM OPENJSON(@messageIds))`,
    { messageIds: JSON.stringify([...new Set(messageIds)]) },
    { timeoutMs: 5_000, retryRead: true, stage: 'mssql.link_delivery_load',
      parameterTypes: { messageIds: sql.NVarChar(sql.MAX) } });
  return new Map((result.recordset || []).map(row => [row.message_id, JSON.parse(row.links_json)]));
}
