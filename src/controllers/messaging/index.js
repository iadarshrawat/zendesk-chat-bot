import { enqueueEvents, getInboxSnapshot } from '../../models/inbox/index.js';
import { notifyInbox } from '../../common/cron/index.js';
import { safeErrorMetadata } from '../../common/utils/timingLogger/index.js';

/**
 * Acknowledge only after SQL has committed the batch and wake the worker.
 * @param {Object} req - Express request.
 * @param {Object} res - Express response.
 * @returns {Promise<void>} Sends the existing acceptance, validation, or queue-unavailable response.
 */
export async function handleSunshineMessage(req, res) {
  try {
    const { accepted } = await enqueueEvents(req.body?.events, process.env.SUNSHINE_APP_ID);
    res.status(200).json({ received: true });
    if (accepted) {
      notifyInbox();
    }
  } catch (error) {
    if (error.code === 'INVALID_WEBHOOK_EVENTS') {
      return res.status(400).json({ error: error.message });
    }

    console.error('Webhook queue failed', safeErrorMetadata(error));
    res.status(503).json({ error: 'Webhook could not be queued' });
  }
}

/**
 * Return the shared inbox counts for an authenticated report caller.
 * @param {Object} _req - Express request; authentication runs before this handler.
 * @param {Object} res - Express response.
 * @returns {Object} The JSON response containing counts without message payloads.
 */
export async function getInboxDiagnostics(_req, res) {
  try {
    return res.json(await getInboxSnapshot());
  } catch {
    return res.status(503).json({ error: 'Inbox counts are temporarily unavailable' });
  }
}
