import { createHash } from 'node:crypto';
import sql from 'mssql';
import { getPool } from '../../loaders/database/sql/index.js';
import { executeBoundedSql } from '../../common/utils/boundedSql/index.js';
import { sqlTable } from '../schema/index.js';

const SUPPORTED_EVENT_TYPES = ['conversation:create', 'conversation:message'];
const MAX_WEBHOOK_EVENTS = 100;
const MAX_JOB_ATTEMPTS = 5;
const LEASE_MS = 120_000;
const MAX_ACTIVE_JOBS = 1_000;
const INBOX_STATUSES = ['pending', 'processing', 'done', 'failed', 'delivery_uncertain'];
const CAPACITY_ERROR = 51011;

export function eventKey(event, appId) {
  const conversationId = String(event.payload.conversation.id);
  const stableId = event.payload.message?.id || event.id || event;
  return createHash('sha256').update(JSON.stringify([appId, conversationId, event.type, stableId])).digest('hex');
}

/** Validate the input batch before removing events that have no inbox handler. */
export function eligibleEvents(events) {
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_WEBHOOK_EVENTS) {
    throw invalidEvents('Expected 1 to 100 webhook events');
  }
  return events.filter(event => {
    if (!SUPPORTED_EVENT_TYPES.includes(event?.type)) return false;
    const conversationId = event.payload?.conversation?.id;
    if (typeof conversationId !== 'string' || !conversationId.trim() || conversationId.length > 128) {
      throw invalidEvents('Invalid conversation id');
    }
    if (event.type === 'conversation:message' && (
      !event.payload.message || typeof event.payload.message !== 'object' || Array.isArray(event.payload.message)
    )) throw invalidEvents('Invalid message');
    return true;
  });
}

function invalidEvents(message) {
  return Object.assign(new TypeError(message), { code: 'INVALID_WEBHOOK_EVENTS' });
}

/** Keep an accepted batch and its order atomic across webhook processes. */
function lockedBatch(statement) {
  return `SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRY
      BEGIN TRANSACTION;
      DECLARE @acquired int;
      EXEC @acquired = sys.sp_getapplock @Resource = @lock, @LockMode = 'Exclusive',
        @LockOwner = 'Transaction', @LockTimeout = 2000;
      IF @acquired < 0 THROW 51012, 'Inbox queue lock unavailable', 1;
      ${statement}
      COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
      IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
      THROW;
    END CATCH;`;
}

function completionStatus(job, error) {
  if (!error) return 'done';
  if (error.deliveryUncertain === true) return 'delivery_uncertain';
  return job.attempts >= MAX_JOB_ATTEMPTS ? 'failed' : 'pending';
}

/** Multiple instances share the same DB queue, leases and deduplication keys. */
export function createSqlInbox({ pool = getPool, execute = executeBoundedSql } = {}) {
  const table = () => sqlTable('bot_webhook_inbox');
  const lockName = () => `zendesk-webhook-inbox:${table()}`;
  const read = (statement, parameters, parameterTypes, stage, signal) =>
    execute(pool(), statement, parameters, { timeoutMs: 5_000, signal, parameterTypes, stage: `mssql.inbox_${stage}` });
  const leaseParameters = (job, workerId) => ({ id: job.event_id, attempts: job.attempts, workerId });
  const leaseTypes = { id: sql.Char(64), attempts: sql.Int, workerId: sql.NVarChar(128) };
  const hasLease = `event_id = @id AND status = 'processing' AND locked_by = @workerId
    AND attempts = @attempts AND lease_until > SYSUTCDATETIME()`;

  return {
    async enqueueEvents(events, appId) {
      const valid = eligibleEvents(events);
      if (!valid.length) return { accepted: 0, duplicates: 0 };
      const batch = new Map();
      for (const event of valid) {
        const id = eventKey(event, appId);
        if (!batch.has(id)) batch.set(id, { id, conversationId: event.payload.conversation.id, type: event.type, event });
      }
      try {
        const result = await read(lockedBatch(`
          DECLARE @now datetime2(3) = SYSUTCDATETIME();
          DECLARE @new table (ordinal int, event_id char(64), conversation_id nvarchar(128), event_type varchar(32), payload nvarchar(max));
          INSERT INTO @new
          SELECT CONVERT(int, item.[key]), incoming.id, incoming.conversation_id, incoming.event_type, incoming.payload
            FROM OPENJSON(@batch) AS item
            CROSS APPLY OPENJSON(item.value) WITH (
              id char(64) '$.id', conversation_id nvarchar(128) '$.conversationId',
              event_type varchar(32) '$.type', payload nvarchar(max) '$.event' AS JSON
            ) AS incoming
            WHERE NOT EXISTS (SELECT 1 FROM ${table()} WHERE event_id = incoming.id);
          DECLARE @accepted int = @@ROWCOUNT;
          IF @accepted > 0 AND @accepted + (
            SELECT COUNT_BIG(*) FROM ${table()} WHERE status IN ('pending', 'processing')
          ) > @capacity THROW ${CAPACITY_ERROR}, 'Inbox queue is full', 1;
          INSERT INTO ${table()} (event_id, conversation_id, event_type, payload_json, status, attempts, available_at, delivery_started, created_at)
            SELECT TOP (100) event_id, conversation_id, event_type, payload, 'pending', 0, @now, 0, @now
              FROM @new ORDER BY ordinal;
          DELETE TOP (100) FROM ${table()} WHERE completed_at < DATEADD(day, -30, @now);
          SELECT @accepted AS accepted;`),
        { batch: JSON.stringify([...batch.values()]), capacity: MAX_ACTIVE_JOBS, lock: lockName() },
        { batch: sql.NVarChar(sql.MAX), capacity: sql.Int, lock: sql.NVarChar(255) }, 'enqueue');
        const accepted = result.recordset?.[0]?.accepted;
        if (!Number.isInteger(accepted) || accepted < 0 || accepted > batch.size) throw new Error('Inbox commit was not confirmed');
        return { accepted, duplicates: valid.length - accepted };
      } catch (error) {
        if (error.number === CAPACITY_ERROR) error.code = 'INBOX_FULL';
        throw error;
      }
    },

    async claimNext(workerId) {
      const result = await read(lockedBatch(`
        DECLARE @now datetime2(3) = SYSUTCDATETIME();
        UPDATE ${table()} SET
          status = CASE WHEN delivery_started = 1 THEN 'delivery_uncertain' ELSE 'failed' END,
          payload_json = NULL, locked_by = NULL, lease_until = NULL, completed_at = @now
          WHERE status = 'processing' AND lease_until <= @now
            AND (delivery_started = 1 OR attempts >= @maxAttempts);

        DECLARE @next char(64);
        SELECT TOP (1) @next = job.event_id FROM ${table()} AS job
          WHERE ((job.status = 'pending' AND job.available_at <= @now)
              OR (job.status = 'processing' AND job.lease_until <= @now))
            AND NOT EXISTS (SELECT 1 FROM ${table()} AS earlier
              WHERE earlier.conversation_id = job.conversation_id AND earlier.sequence_id < job.sequence_id
                AND earlier.status IN ('pending', 'processing'))
          ORDER BY job.sequence_id;
        UPDATE ${table()} SET status = 'processing', attempts = attempts + 1, delivery_started = 0,
          locked_by = @workerId, lease_until = DATEADD(millisecond, @lease, @now)
          OUTPUT inserted.sequence_id, inserted.event_id, inserted.event_type, inserted.conversation_id,
            inserted.payload_json, inserted.attempts, inserted.created_at
          WHERE event_id = @next;`),
      { workerId, maxAttempts: MAX_JOB_ATTEMPTS, lease: LEASE_MS, lock: lockName() },
      { workerId: sql.NVarChar(128), maxAttempts: sql.Int, lease: sql.Int, lock: sql.NVarChar(255) }, 'claim');
      const job = result.recordset?.[0];
      if (!job) return null;
      const { payload_json: payloadJson, ...fields } = job;
      return { ...fields, payload: JSON.parse(payloadJson) };
    },

    async renewLease(job, workerId) {
      const result = await read(`UPDATE ${table()} SET lease_until = DATEADD(millisecond, @lease, SYSUTCDATETIME())
        OUTPUT inserted.event_id WHERE ${hasLease}`,
      { ...leaseParameters(job, workerId), lease: LEASE_MS }, { ...leaseTypes, lease: sql.Int }, 'renew');
      return Boolean(result.recordset?.length);
    },

    /** Whether the same customer already sent a later message that is still queued. */
    async hasNewerConversationMessage(job) {
      const result = await read(`SELECT TOP (1) 1 AS newer FROM ${table()}
        WHERE conversation_id = @conversationId AND sequence_id > @sequenceId
          AND event_type = 'conversation:message' AND status IN ('pending', 'processing')`,
      { conversationId: job.conversation_id, sequenceId: job.sequence_id },
      { conversationId: sql.NVarChar(128), sequenceId: sql.BigInt }, 'newer');
      return Boolean(result.recordset?.length);
    },

    async markDeliveryStarted(job, workerId, signal) {
      const result = await read(`UPDATE ${table()} SET delivery_started = 1
        OUTPUT inserted.event_id WHERE ${hasLease}`,
      leaseParameters(job, workerId), leaseTypes, 'fence', signal);
      if (!result.recordset?.length) throw Object.assign(new Error('Inbox lease was lost before delivery'), { code: 'INBOX_LEASE_LOST' });
    },

    async finishJob(job, workerId, error) {
      const status = completionStatus(job, error);
      const result = await read(`UPDATE ${table()} SET
          status = @status, locked_by = NULL, lease_until = NULL,
          available_at = DATEADD(second, @delay, SYSUTCDATETIME()),
          delivery_started = CASE WHEN @status = 'pending' THEN 0 ELSE delivery_started END,
          payload_json = CASE WHEN @status = 'pending' THEN payload_json ELSE NULL END,
          completed_at = CASE WHEN @status = 'pending' THEN NULL ELSE SYSUTCDATETIME() END
        OUTPUT inserted.status WHERE ${hasLease}`,
      { ...leaseParameters(job, workerId), status, delay: Math.min(300, 2 ** job.attempts * 5) },
      { ...leaseTypes, status: sql.VarChar(24), delay: sql.Int }, 'finish');
      if (!result.recordset?.length) throw new Error('Inbox lease was lost before completion');
      return result.recordset[0].status;
    },

    async snapshot() {
      const result = await read(`SELECT status, COUNT_BIG(*) AS count FROM ${table()} GROUP BY status`,
        {}, {}, 'snapshot');
      const counts = Object.fromEntries(INBOX_STATUSES.map(status => [status, 0]));
      for (const row of result.recordset || []) counts[row.status] = Number(row.count);
      const active = counts.pending + counts.processing;
      return { counts, active, capacity: MAX_ACTIVE_JOBS, recent: counts.done + counts.failed + counts.delivery_uncertain };
    }
  };
}

const inbox = createSqlInbox();
export const {
  enqueueEvents, claimNext, renewLease, markDeliveryStarted, finishJob, hasNewerConversationMessage, snapshot: getInboxSnapshot
} = inbox;
