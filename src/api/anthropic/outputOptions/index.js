// One static, non-customer-specific schema: no per-question grammar compilation
// or private values in schema enums. Membership still gets checked locally.
const ANSWER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: {
      type: 'string',
      enum: ['answered', 'clarify', 'insufficient', 'out_of_scope', 'conversation']
    },
    reply: { type: 'string' },
    sourceLabels: {
      type: 'array',
      items: {
        type: 'string',
        pattern: '^((PRODUCT|SOURCE) [1-9][0-9]*|CATALOG SUMMARY|SERVICE POLICY)$'
      }
    },
    pendingQuestion: {
      description: 'The exact question in reply when status is clarify; null for answered, insufficient, out_of_scope or conversation.',
      anyOf: [{ type: 'string' }, { type: 'null' }]
    },
    offerAgent: {
      description: 'Request a plain-text backend invitation without buttons; customer interest triggers separate confirmation buttons before intake. Use for explicit human help, a concrete human-only action, or a referral to our support business (including its request form) or support contact by phone/portal. Our own intake uses this chat, never a website-form detour. False for essential clarify, document links alone, or a request already in progress. This never confirms consent or transfer.',
      type: 'boolean'
    },
    informationNeeded: {
      description: 'customer only for clarify with a visible pendingQuestion; knowledge for insufficient; none for all other statuses.',
      type: 'string', enum: ['none', 'customer', 'knowledge']
    }
  },
  required: ['status', 'reply', 'sourceLabels', 'pendingQuestion', 'offerAgent', 'informationNeeded']
};

/**
 * Choose supported effort and structured-output options for the configured model.
 * @param {string} model - Configured Claude model name.
 * @param {Object} options - Options: effort, structured.
 * @returns {Object} Provider output options, or an empty object for unsupported models.
 */
export function claudeOutputOptions(model, { effort = 'medium', structured = false } = {}) {
  const outputConfig = {};
  const supportsEffort = /^(claude-sonnet-(5|4-6)|claude-opus-(5|4-5|4-6|4-7|4-8)|claude-(fable|mythos)-5)(-|$)/.test(model || '');
  const supportsStructuredOutput = supportsEffort || /^claude-(sonnet|haiku)-4-5(-|$)/.test(model || '');

  if (supportsEffort && ['low', 'medium', 'high'].includes(effort)) {
    outputConfig.effort = effort;
  }
  if (structured && supportsStructuredOutput) {
    outputConfig.format = { type: 'json_schema', schema: ANSWER_SCHEMA };
  }

  return Object.keys(outputConfig).length ? { output_config: outputConfig } : {};
}
