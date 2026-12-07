import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import * as inbox from '../../../models/inbox/index.js';
import { processMessageEvent } from '../dispatch/index.js';
import { sendWelcomeMessage } from '../messages/index.js';
import { logStage, safeErrorMetadata } from '../../../common/utils/timingLogger/index.js';
import { runWithInboxDelivery } from '../../../common/messaging/delivery/index.js';
import { burstSettleMs, isSupersedableMessage } from '../../../common/messaging/burst/index.js';

const { claimNext, renewLease, markDeliveryStarted, finishJob } = inbox;
const LEASE_RENEWAL_INTERVAL_MS = 30_000;

/**
 * Let a quick burst of customer messages settle, then skip a plain text message
 * that a newer queued message will answer together (it reads this one as unanswered history).
 * @param {Object} job - Claimed inbox job.
 * @returns {Promise<boolean>} Whether this message is superseded by a newer one.
 */
async function supersededByNewerMessage(job) {
  if (job.event_type !== 'conversation:message' || typeof inbox.hasNewerConversationMessage !== 'function') return false;
  if (!isSupersedableMessage(job.payload?.payload?.message)) return false;
  const settleMs = burstSettleMs();
  const createdAt = job.created_at instanceof Date ? job.created_at.getTime() : Date.parse(job.created_at);
  const waitMs = Number.isFinite(createdAt) ? Math.min(settleMs, Math.max(0, settleMs - (Date.now() - createdAt))) : settleMs;
  if (waitMs > 0) await sleep(waitMs);
  try {
    return await inbox.hasNewerConversationMessage(job) === true;
  } catch (error) {
    // Answering every message is the safe default when the check is unavailable.
    logStage('inbox.burst_check_failed', safeErrorMetadata(error));
    return false;
  }
}

/**
 * Dispatch one claimed create or message event and preserve its queue-delay trace metadata.
 * @param {Object} job - Claimed create or customer-message job.
 * @returns {Promise<Object|void>} The delivered welcome response or completed customer-message processing result.
 */
async function processInboxJob(job) {
  const event = job.payload;
  const createdAt = job.created_at instanceof Date ? job.created_at.getTime() : Date.parse(job.created_at);
  const queueDelayMs = Number.isFinite(createdAt) ? Math.max(0, Date.now() - createdAt) : undefined;

  logStage('inbox.claimed', { queueDelayMs, attempt: job.attempts });

  if (job.event_type === 'conversation:create') {
    return sendWelcomeMessage(event);
  }

  if (job.event_type === 'conversation:message') {
    event._receivedAt = Date.now();
    event._queueDelayMs = queueDelayMs;

    return processMessageEvent(event);
  }
}

/**
 * Claim a durable job and record each customer-visible send before it can leave the process.
 * @param {string} workerId - Worker owning the job lease.
 * @returns {Promise<boolean>} Whether a job was claimed and processed.
 */
export async function processOneInboxJob(workerId = randomUUID()) {
  const job = await claimNext(workerId);
  if (!job) {
    return false;
  }

  const leaseRenewalTimer = setInterval(() => {
    renewLease(job, workerId).catch(error => {
      console.error('Lease renewal failed', error.message);
    });
  }, LEASE_RENEWAL_INTERVAL_MS);
  leaseRenewalTimer.unref();

  let processingError;
  try {
    if (await supersededByNewerMessage(job)) {
      clearInterval(leaseRenewalTimer);
      logStage('inbox.superseded', { reason: 'newer_customer_message', attempt: job.attempts });
      await finishJob(job, workerId);
      return true;
    }
  } catch (error) {
    clearInterval(leaseRenewalTimer);
    throw error;
  }
  const delivery = {
    beforeSend: signal => markDeliveryStarted(job, workerId, signal),
    async beforeStateWrite() {
      if (!await renewLease(job, workerId)) {
        throw Object.assign(new Error('Inbox lease was lost before saving state'), { code: 'INBOX_LEASE_LOST' });
      }
    },
    sent: false
  };
  try {
    await runWithInboxDelivery(delivery, () => processInboxJob(job));
  } catch (error) {
    processingError = error;
    // An earlier send in this job (for example the prompt preceding a form)
    // can succeed before a later step fails. Do not replay the whole turn.
    if (delivery.sent) processingError.deliveryUncertain = true;
  } finally {
    clearInterval(leaseRenewalTimer);
  }

  const status = await finishJob(job, workerId, processingError);
  if (processingError) {
    console.error('Inbox job failed', {
      sequenceId: job.sequence_id,
      status,
      attempts: job.attempts,
      ...safeErrorMetadata(processingError)
    });
  }

  return true;
}
