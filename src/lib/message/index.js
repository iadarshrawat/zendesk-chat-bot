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
  phoneFormPrompt:
    'To have an agent contact you by phone, complete and submit the form below with your phone number. Sending a chat message does not submit the form.',
  followUpPhoneFormPrompt:
    'To request a call back from our support team, complete and submit the form below with your phone number. Sending a chat message does not submit the form.',
  noEmailLine: 'No problem, you can use a phone number instead of an email address.',
  phoneFormNoEmailNeeded:
    "That's fine. The form above asks for your phone number, not an email address. Please complete and submit it so our team can call you.",
  callUsLine: phone => `You can also call our support team at ${phone}.`,
  formAcknowledged: contact => contact === 'phone'
    ? 'Great. Please complete and submit the form above with your phone number so our team can call you. Sending a chat message does not submit the form.'
    : 'Great. Please complete and submit the form above so our support team can follow up. Sending a chat message does not submit the form.',
  formFieldsHelp: contact =>
    `The form asks for your name, your ${contact === 'phone' ? 'phone number' : 'email address'}, an issue category and a short description of the problem. If you have them, include the product model and order number in the description. Please complete and submit the form above; sending a chat message does not submit it.`,
  requestNotSentYet: 'Not yet. Our support team only receives this chat after you send a request.',
  formInvalidPhone:
    'I could not validate that submission. Please use the latest form and complete your name, a valid phone number, category, and issue description. Say “show the form again” if you need a new form.',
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
  followUpPhoneHandoff: hours =>
    `Your request has been sent to our support team. An agent will contact you at the phone number you provided within ${hours} ${hours === 1 ? 'hour' : 'hours'}. You do not need to wait in this chat.`,
  handoffFailed: 'The transfer did not complete. Your submitted details are saved. Say “try again” to retry, or cancel the agent request.',
  handoffUnknown:
    'I cannot confirm the transfer status right now. I have not confirmed that an agent has joined. Please ask for a status update rather than submitting another request.',
  handoffNotConfirmed: 'I do not have a confirmed transfer to the support team for this request.',
  handoffUnavailable:
    'I cannot verify your agent-request status right now. I have not confirmed a new submission or transfer. Please try again shortly.',
  handoffCancelled: 'Your pending agent request is cancelled. What else can I help you with?',
  caseSummaryHeading: '**Summary for our support team** (so you will not need to repeat yourself)',
  orderNumberRequest:
    'I can check the shipping status for you. What is your order or PO number? It is usually shown on your order confirmation.',
  orderNumberRetry: 'Please send just the order or PO number (for example: 12345678), and I will look up its tracking.',
  orderNumberUnavailable: 'No problem. Our support team can help locate your order without the number.',
  orderNumberCorrection: 'No problem. Please send the correct order, PO or tracking number, and I will check it.',
  orderFound: (reference, lines, { buttons, total }) => [
    `**Tracking for order ${reference}**`,
    total > 1 ? `This order has ${total} tracking numbers.` : '',
    lines.join('\n'),
    buttons === 0
      ? "Enter the tracking number on the carrier's website for the latest delivery status."
      : buttons < total
        ? "Tap a tracking button below for the latest delivery status. You can enter the other tracking numbers on the carrier's website."
        : `Tap ${buttons === 1 ? 'the tracking button' : 'a tracking button'} below for the latest delivery status from the carrier.`
  ].filter(Boolean).join('\n\n'),
  orderNotFound: (reference, canRetry, kind = 'order') => [
    `I couldn't find ${kind === 'order' ? 'tracking for order' : 'tracking number'} **${reference}** in our shipment records. This can mean the order has not shipped yet, or the number is different from the one in our records. If you bought it from a store or an online retailer, that retailer can give you its tracking.`,
    canRetry ? 'If your confirmation shows a different number, send it here and I will check it.' : ''
  ].filter(Boolean).join('\n\n'),
  orderLookupUnavailable: "I can't check order tracking right now.",
  orderLookupLimit: 'I have already checked several order numbers in this chat.',
  partPurchaseRequest:
    "Understood, you'd like to buy the part rather than make a warranty claim. I can't check part availability or prices in this chat, but our support team can tell you whether that part is available for your model.",
  warrantySummaryReady:
    'The summary above already includes everything you shared, so you will not need to repeat it to our support team.',
  photoDetailsUnreadable:
    'Thanks for the photo. I could not read a model number or product details from it. Please type the model number from the product label, or send a closer, well-lit photo of the whole label.',
  thinkingDefault: 'Looking into that for you…',
  thinkingDocument: 'Finding that document for you…',
  thinkingFile: 'Taking a look at your file…',
  thinkingRelease: "Sorry, my reply is delayed. If it doesn't appear shortly, please send your message again.",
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
