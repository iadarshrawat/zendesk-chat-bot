// Shared message identity parsing; a substantive question is never identity-only.
export function findProductIdentifier(question) {
  const labeledIdentifier = String(question).match(
    /\b(?:model|item|sku)(?:\s+(?:number|no\.?|id))?\s*[:#]?\s*([a-z0-9][a-z0-9_-]{2,})\b/i
  )?.[1];
  const standaloneIdentifier = String(question).match(/\b(?:[a-z][a-z0-9]*[-_]?\d[a-z0-9_-]*|\d{5,})\b/i)?.[0];

  return labeledIdentifier && /\d/.test(labeledIdentifier) ? labeledIdentifier : standaloneIdentifier || null;
}

export function isIdentityOnly(question, reference) {
  if (!reference) return false;
  const remainder = String(question).replace(reference, '').replace(/[.,!?:#]/g, ' ').trim();
  return /^(?:(?:it(?:'s| is)|its|the|my|heater|fan|product|item|sku|model|number|no|is)\s*)*$/i.test(remainder);
}

