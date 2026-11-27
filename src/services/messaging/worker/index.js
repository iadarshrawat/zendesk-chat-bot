import { randomUUID } from 'node:crypto';
import { claimNext, renewLease, markDeliveryStarted, finishJob } from '../../../models/inbox/index.js';
import { processMessageEvent } from '../dispatch/index.js';
import { sendWelcomeMessage } from '../messages/index.js';
import { logStage, safeErrorMetadata } from '../../../common/utils/timingLogger/index.js';
import { runWithInboxDelivery } from '../../../common/messaging/delivery/index.js';

const LEASE_RENEWAL_INTERVAL_MS = 30_000;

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
