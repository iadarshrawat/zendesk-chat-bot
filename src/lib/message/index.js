// Customer-visible wording and button labels live here. Factual answers stay
// in the grounded answer pipeline; these are operational messages only.
export const customerMessages = Object.freeze({
  welcome: brand => `Welcome to ${brand} Support. How may I help you today?`,
  brandUnknown: "I couldn't identify the support brand for this conversation. Please ask to connect to an agent.",
  timeout: "I couldn't confirm a reliable answer in time. Please try again, or ask to connect to an agent.",
  answerUnavailable: "I'm having trouble preparing a response. Please try again, or ask to connect to an agent.",
  supportHere: 'You can request help from our support team here in this chat.',
  missingAccessoryProductQuestion: 'Which product or model is the missing part or accessory for?',
  missingAccessoryReview: product =>
    `For the missing part or accessory for ${product}, our support team needs to review replacement options and verify any applicable warranty coverage. Availability, coverage and any cost still need confirmation.`,
  agentSuggestion: "If you'd like, I can help you connect with our support team here. Just reply “yes” and I'll share a short request form.",
  followUpAgentSuggestion:
    "If you'd like, I can help request an agent follow-up for you here. Just reply “yes” and I'll share a short request form.",
  agentOffer: "Would you like to continue with an agent request? Please choose Yes or Cancel below. I'll ask for the details needed to request support.",
  followUpAgentOffer: "Would you like to continue with an agent follow-up request? Please choose Yes or Cancel below. I'll ask for the details needed to request support.",
  formPrompt: 'To request help from an agent, complete and submit the form below. Sending a chat message does not submit the form.',
  followUpFormPrompt:
    'To request follow-up from an agent, complete and submit the form below. Sending a chat message does not submit the form.',
  formReminder:
    'I have not recorded a completed form for this agent request. Please complete and submit the latest form above. If you cannot see it, say “show the form again”. You can also cancel the request or continue asking product questions.',
  formInvalid:
    'I could not validate that submission. Please use the latest form and complete your name, a valid email address, category, and issue description. Say “show the form again” if you need a new form.',
  formDeliveryUnknown:
    'I could not confirm that the form was delivered. Say “show the form again” to reopen it. I have not confirmed a new agent request.',
  handoff:
    'Your conversation has been transferred to the support team. Please wait for an agent’s reply here; I do not have a wait-time estimate.',
  afterHoursHandoff:
    'Your conversation has been transferred to the support team outside scheduled business hours. An agent’s reply may wait until business hours; I do not have a wait-time estimate.',
  followUpHandoff: hours =>
    `Your request has been sent to our support team. An agent will contact you by email within ${hours} ${hours === 1 ? 'hour' : 'hours'}. You do not need to wait in this chat.`,
  handoffFailed: 'The transfer did not complete. Your submitted details are saved. Say “try again” to retry, or cancel the agent request.',
  handoffUnknown:
    'I cannot confirm the transfer status right now. I have not confirmed that an agent has joined. Please ask for a status update rather than submitting another request.',
  handoffNotConfirmed: 'I do not have a confirmed transfer to the support team for this request.',
  handoffUnavailable:
    'I cannot verify your agent-request status right now. I have not confirmed a new submission or transfer. Please try again shortly.',
  handoffCancelled: 'Your pending agent request is cancelled. What else can I help you with?',
  caseSummaryHeading: '**Summary for our support team** (so you will not need to repeat yourself)',
  outsideHours: 'Our live agents are unavailable outside business hours. Please try again during business hours.',
  supportHours: (timeZone, hours) => `**Our regular support hours**\n\n${hours}\n\nTimes are shown in ${timeZone}.`,
  supportHoursUnavailable: "I couldn't confirm our support hours right now. You can still ask for help here.",
  evidenceGap: "I couldn't verify enough information to give reliable guidance on that request.",
  documentUnavailable: 'I could not find a verified public link for the requested document.',
  invalidAnswer: "I'm having trouble preparing a reliable response. Please try again, or ask to connect to an agent.",
  knowledgeUnavailable: "I couldn't access the information needed to verify the next step right now. Please try again shortly.",
  confirmationButtons: ['✅ Yes, Connect me to Agent', '❌ No, Cancel'],
  followUpConfirmationButtons: ['✅ Yes, Request agent follow-up', '❌ No, Cancel']
});
