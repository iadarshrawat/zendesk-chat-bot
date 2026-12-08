import { getConversationHistory, sendSunshineMessage, sendTypingIndicator } from '../messages/index.js';
import { generateReplyWithClaude, getBrandFromWidgetId } from '../../rag/replies/index.js';
import { customerMessages } from '../../../lib/message/index.js';
import { RAG_CONFIG } from '../../../config/rag/index.js';
import { loadConversationState, saveConversationState } from '../../../models/conversationState/index.js';
import { updateConversationState } from '../../../common/messaging/context/index.js';
import { isAgentActive } from '../../../common/messaging/ownership/index.js';
import { prepareHandoffReply, confirmHandoffReply } from '../../escalation/index.js';
import { logStage, measureStage, measureSyncStage, safeErrorMetadata } from '../../../common/utils/timingLogger/index.js';
import {
  createResponseBudget,
  runWithResponseBudget,
  runWithDeadline,
  isResponseTimeout
} from '../../../common/utils/responseBudget/index.js';
import { formatCustomerReply } from '../../../common/messaging/replyFormat/index.js';
import { prepareCustomerInput } from '../../warranty/index.js';
import { contextualFallback } from '../../../common/messaging/fallback/index.js';
import { getInboxDelivery } from '../../../common/messaging/delivery/index.js';
import { hasMessageAttachment } from '../../../common/messaging/attachments/index.js';
import { normalizeWarranty, warrantyCandidate } from '../../../common/messaging/warranty/index.js';
import { applyDialogGuard } from '../../../common/messaging/dialog/index.js';
import { prepareOrderReply, noteOrderNumberRequest } from '../../orders/index.js';
import { createThinkingStatus } from '../thinkingStatus/index.js';
import { thinkingStatusText } from '../../../common/messaging/thinking/index.js';
import { combineUnansweredMessages } from '../../../common/messaging/burst/index.js';

const ignoreBestEffortFailure = () => undefined;

/**
 * Start independent history and case reads only after validating the conversation's brand mapping.
 * @param {Object} event - Current authenticated customer event.
 * @param {string} conversationId - Conversation owning both reads.
 * @returns {Promise<Array>} Earlier conversation text and saved case state.
 */
export async function loadCustomerContext(event, conversationId) {
  getBrandFromWidgetId(event.payload.conversation.brandId);
  return measureStage('turn.history_and_state', async () => {
    let stateReadError;
    const [history, state] = await Promise.all([
      getConversationHistory(conversationId, { beforeMessageId: event.payload.message.id }),
      loadConversationState(conversationId, { onDegraded: error => { stateReadError = error; } })
    ]);
    return [history, state, stateReadError];
  });
}

/**
 * Choose the existing safe customer reply for a deadline, unavailable generation, or missing evidence.
 * @param {Error} error - Original failure to inspect or handle.
 * @returns {Object} The fallback reply and existing status metadata.
 */
export function generationFallback(error, { question = '', state = {}, partialResult = null } = {}) {
  if (error.code === 'SUPPORT_BRAND_NOT_CONFIGURED') {
    return {
      reason: 'brand_not_configured',
      timeoutStage: undefined,
      result: {
        status: 'insufficient',
        offerAgent: true,
        reply: customerMessages.brandUnknown
      }
    };
  }

  if (partialResult?.reply && !partialResult.validationReason &&
    ['answered', 'clarify', 'insufficient'].includes(partialResult.status)) {
    return { reason: 'useful_reply_preserved', timeoutStage: error.timeoutStage,
      result: { ...partialResult, offerAgent: partialResult.status === 'clarify' ? false : true } };
  }

  if (isResponseTimeout(error)) {
    return {
      reason: 'response_deadline',
      timeoutStage: error.timeoutStage || 'operation',
      result: {
        status: 'insufficient',
        offerAgent: true,
        reply: contextualFallback(question, state, { timeout: true })
      }
    };
  }

  return {
    reason: 'generation_unavailable',
    timeoutStage: undefined,
    result: {
      status: 'insufficient',
      offerAgent: true,
      reply: contextualFallback(question, state, { unavailable: true })
    }
  };
}

/**
 * Process one customer turn with saved context, grounded generation, delivery, and state persistence.
 * @param {Object} event - Sunshine webhook event.
 * @param {string} conversationId - Sunshine conversation ID.
 * @param {Object|string} activeSwitchboardIntegration - Integration currently owning the conversation.
 * @param {Object} queueContext - Optional shared response budget and observed prefetched context result.
 * @returns {Promise<void>} Resolves after processing; propagates failures according to the existing inbox policy.
 */
export async function processCustomerMessage(event, conversationId, activeSwitchboardIntegration, queueContext = {}) {
  if (isAgentActive(activeSwitchboardIntegration)) {
    logStage('turn.skipped', { reason: 'agent_active' });

    return;
  }

  const message = event.payload.message;
  let messageBody = message.content?.text || message.content?.markdownText || '';
  let supportBrand;
  const userId = message.author?.userId || null;
  let result;
  let state;
  let intakeState;
  let stateReadError;
  let retryStateRead;
  let timeoutStage;
  let generationFailed = false;
  let partialResult = null;
  let typingStarted = Promise.resolve();
  let stateSave = Promise.resolve();

  const budget =
    queueContext.responseBudget ||
    createResponseBudget({
      receivedAt: event._receivedAt || Date.now(),
      timeoutMs: RAG_CONFIG.conversation.responseHardTimeoutMs ?? RAG_CONFIG.conversation.responseTargetMs ?? 45_000,
      targetMs: RAG_CONFIG.conversation.responseTargetMs ?? 15_000,
      reserveMs: RAG_CONFIG.conversation.deliveryReserveMs ?? 12_000
    });
  const deliveryTimeout = timeoutMs => Math.min(timeoutMs, budget.deliveryRemaining());
  // A slow turn shows a short status and hides the composer until the reply arrives.
  const thinking = createThinkingStatus({
    conversationId,
    brandId: event.payload.conversation.brandId,
    message,
    sentAt: (event._receivedAt || budget.receivedAt) - (event._queueDelayMs || 0),
    describe: () => thinkingStatusText({ hasAttachment: hasMessageAttachment(message), text: messageBody })
  });

  logStage('turn.customer_input', {
    inputChars: typeof messageBody === 'string' ? messageBody.length : 0
  });
  logStage('turn.response_policy', {
    responseTargetMs: budget.responseTargetMs,
    responseHardTimeoutMs: budget.responseHardTimeoutMs,
    remainingMs: budget.remaining()
  });

  try {
    await runWithResponseBudget(budget, () =>
      runWithDeadline(
        async () => {
          budget.check();

          // Brand resolution must fail closed so one tenant never searches another tenant's data.
          const brand = measureSyncStage('brand.resolve', () => getBrandFromWidgetId(event.payload.conversation.brandId));
          supportBrand = brand;
          typingStarted = sendTypingIndicator(conversationId, 'start', userId, {
            signal: budget.signal,
            timeoutMs: Math.min(budget.remaining(), RAG_CONFIG.conversation.typingTimeoutMs ?? 1_250)
          }).catch(ignoreBestEffortFailure);

          // These reads are independent, so run them while the typing request is in flight.
          const prefetched = queueContext.preparedContext ? await queueContext.preparedContext : null;
          if (prefetched?.error) throw prefetched.error;
          const [loadedHistory, previousState, readError] = prefetched ? prefetched.value : await loadCustomerContext(event, conversationId);
          // Answer a quick burst of messages as one request instead of one reply each.
          const burst = hasMessageAttachment(message) ? { history: loadedHistory, question: messageBody, combined: 0 }
            : combineUnansweredMessages(loadedHistory, messageBody);
          const history = burst.history;
          messageBody = burst.question;
          if (burst.combined) logStage('turn.burst_combined', { messages: burst.combined + 1 });

          budget.check();
          logStage('turn.history_loaded', { historyChars: history.length });
          state = previousState;
          stateReadError = readError;
          if (readError && (hasMessageAttachment(message) || warrantyCandidate(messageBody, state))) {
            retryStateRead = readError;
            throw readError;
          }
          // Order tracking is answered from the shipment feed, not from generated text.
          const orderTurn = hasMessageAttachment(message) ? null : await prepareOrderReply({ text: messageBody, state });
          if (orderTurn) state = orderTurn.state;
          const prepared = orderTurn?.result
            ? { state, question: messageBody, result: orderTurn.result }
            : await prepareCustomerInput({ message, text: messageBody, history, state, brand });
          budget.check();
          state = prepared.state;
          if (state.warranty && JSON.stringify(state.warranty) !== JSON.stringify(normalizeWarranty(previousState.warranty))) {
            intakeState = state;
          }
          messageBody = prepared.question;
          result = prepared.result || await measureStage('rag.total', () =>
            generateReplyWithClaude(brand, history, messageBody, {
              conversationState: state,
              handoffStatus: event._handoff?.status || 'none',
              traceId: message.id,
              detailed: true,
              onProgress: candidate => { partialResult = candidate; }
            })
          );
          result.plan ||= { filters: {}, documentRequest: state.requestedDocument || 'none', turnType: 'follow_up', topicChanged: false };
          state = noteOrderNumberRequest(state, result);
          budget.check();
        },
        { signal: budget.signal, timeoutMs: budget.remaining() }
      )
    );
  } catch (error) {
    generationFailed = true;
    const fallback = generationFallback(error, { question: messageBody, state, partialResult });
    timeoutStage = fallback.timeoutStage;

    logStage('turn.generation_fallback', {
      reason: fallback.reason,
      timeoutStage: error.timeoutStage,
      remainingMs: budget.remaining()
    });
    console.error('Customer turn generation failed:', {
      messageId: message.id,
      error: error.message,
      timeoutStage: error.timeoutStage
    });
    result = fallback.result;
    if (state) result.plan ||= { filters: {}, documentRequest: state.requestedDocument || 'none', turnType: 'follow_up', topicChanged: false };
  } finally {
    budget.cancel(generationFailed ? 'generation_failed' : 'generation_completed');
  }

  // Do not blindly retry an ambiguous POST failure: it may already be delivered.
  let messageDelivered = false;
  try {
    // No status may appear after the reply: stop a pending one and let one in flight land first.
    await thinking.settle();
    if (retryStateRead) throw retryStateRead;
    if (intakeState && !stateReadError) {
      await getInboxDelivery()?.beforeStateWrite?.();
      // Receipt evidence must survive even if Sunshine accepts the reply and
      // the process exits before recording the rest of the turn.
      await saveConversationState(conversationId, intakeState, {
        timeoutMs: deliveryTimeout(RAG_CONFIG.conversation.stateSaveTimeoutMs ?? 1500)
      });
    }
    // Never answer a second time with the same dead end or the same question.
    const guard = applyDialogGuard(result, stateReadError ? {} : state || {});
    if (guard) logStage('turn.dialog_guard', { reason: guard });
    const outgoing = await prepareHandoffReply(event, result);
    const displayReply = measureSyncStage('turn.reply_format', () => formatCustomerReply(result.reply));
    const delivered = await sendSunshineMessage(
      conversationId,
      { ...outgoing, text: displayReply, brand: supportBrand, trackingLinks: result.trackingLinks },
      {
        brandId: event.payload.conversation.brandId,
        timeoutMs: deliveryTimeout(RAG_CONFIG.conversation.sendTimeoutMs ?? 10_000)
      }
    );
    messageDelivered = true;
    await thinking.afterReply();
    await confirmHandoffReply(event, delivered);
    logStage('turn.answer_sent', {
      outcome: result.status,
      replyChars: displayReply.length
    });

    const summary = {
      outcome: result.status,
      replyChars: displayReply.length,
      durationMs: Date.now() - budget.receivedAt,
      targetExceeded: budget.targetExceeded(),
      processingMs: Date.now() - (event._receivedAt || budget.receivedAt),
      sinceWebhookMs: Date.now() - budget.receivedAt + (event._queueDelayMs || 0),
      queueDelayMs: event._queueDelayMs,
      responseTargetMs: budget.responseTargetMs,
      responseHardTimeoutMs: budget.responseHardTimeoutMs,
      timeoutStage,
      ragElapsedMs: result.diagnostics?.elapsedMs,
      answerCalls: result.diagnostics?.answerCalls,
      answerAuditCalls: result.diagnostics?.answerAuditCalls,
      citationRepairCalls: result.diagnostics?.citationRepairCalls,
      webSearchCalls: result.diagnostics?.webSearchCalls,
      webSearchUsed: result.diagnostics?.webSearchUsed,
      backendWorkflow: result.backendWorkflow || null,
      handoffStatus: event._handoff?.status || 'none',
      agentOfferDelivered: event._outgoingAgentOffer === true,
      agentOfferStage: ['invitation', 'confirmation'].includes(event._handoff?.data.offerStage)
        ? event._handoff.data.offerStage : null
    };
    logStage('turn.summary', summary);

    // One compact record survives detailed-trace disabling and console limits.
    // It contains no customer question, answer, manual, credentials or vectors.
    try {
      console.log('BOT TURN SUMMARY', JSON.stringify({ messageId: message.id, ...summary }));
    } catch {
      // A failed log writer must not break an already delivered turn.
    }

    if (state && result.plan && !stateReadError) {
      stateSave = saveConversationState(conversationId, updateConversationState(state, messageBody, result.plan, result, message.id), {
        timeoutMs: deliveryTimeout(RAG_CONFIG.conversation.stateSaveTimeoutMs ?? 1500)
      }).catch(error => {
        logStage('turn.state_save_failed', {
          reason: 'state_persistence_unavailable',
          ...safeErrorMetadata(error)
        });
      });
    }
  } catch (error) {
    // A failed post-delivery state confirmation must never resend the message.
    if (messageDelivered) error.deliveryUncertain = true;
    logStage('turn.delivery_failed', {
      reason: messageDelivered ? 'post_delivery_state_unconfirmed' :
        error.code === 'SUNSHINE_SEND_TIMEOUT' || isResponseTimeout(error) ? 'delivery_timeout_or_ambiguous' : 'message_post_failed',
      ...safeErrorMetadata(error)
    });
    // The reply did not arrive (or may not have): never leave the composer hidden behind our status.
    if (!messageDelivered) await thinking.release();
    throw error;
  } finally {
    thinking.cancel();
    try {
      // Generation cancellation settles a pending typing-start. Stop cannot
      // overtake start, and cleanup runs even when delivery was uncertain.
      await typingStarted;
      await Promise.all([
        sendTypingIndicator(conversationId, 'stop', userId, {
          timeoutMs: deliveryTimeout(RAG_CONFIG.conversation.typingStopTimeoutMs ?? 1500)
        }).catch(ignoreBestEffortFailure),
        stateSave
      ]);
    } finally {
      if (!queueContext.responseBudget) budget.dispose();
    }
  }
}
