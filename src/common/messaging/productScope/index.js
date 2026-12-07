import { getExclusiveProductManufacturer } from '../../../config/brands/index.js';
import { canonicalManufacturer } from '../../../config/productPortfolio/index.js';

/** Missing identity needs clarification/research, not a false scope rejection. */
export function isOutsideProductManufacturer(brand, manufacturer) {
  const exclusive = getExclusiveProductManufacturer(brand);
  return Boolean(exclusive && typeof manufacturer === 'string' && manufacturer.trim() &&
    canonicalManufacturer(manufacturer) !== canonicalManufacturer(exclusive));
}

export function outsideProductScopeReply(brand) {
  const exclusive = getExclusiveProductManufacturer(brand);
  if (!exclusive) return null;
  return {
    status: 'out_of_scope',
    reply: `This chat provides product support for ${exclusive} only. I can help with your ${exclusive} product, its documents, troubleshooting or warranty steps. For another brand's product, please contact that manufacturer's support.`,
    sourceLabels: [], pendingQuestion: null, informationNeeded: 'none', offerAgent: false,
    backendWorkflow: 'product_scope'
  };
}

// Comfort Zone model numbers start with CZ (CZ230ER, CZ40EBK-EC, CZ2062c).
const OWN_MODEL_PREFIX = { comfortzone: /^cz[\s-]?\d/i };

function ownModelReference(exclusive, plan) {
  const pattern = OWN_MODEL_PREFIX[String(exclusive).toLowerCase().replace(/[^a-z0-9]/g, '')];
  return Boolean(pattern && pattern.test(String(plan.filters?.productName || '').trim()));
}

export function outsidePlannedProductScope(brand, plan = {}) {
  const exclusive = getExclusiveProductManufacturer(brand);
  if (!exclusive) return false;
  const namedOtherManufacturer = isOutsideProductManufacturer(brand, plan.filters?.manufacturerBrand);
  // A planner out_of_scope guess cannot override our own model prefix unless
  // another manufacturer is actually named (an air purifier CZ model stays ours).
  if (plan.productScope === 'out_of_scope' && !namedOtherManufacturer && ownModelReference(exclusive, plan)) return false;
  return plan.productScope === 'out_of_scope' || (plan.supportGoal !== 'company' && namedOtherManufacturer);
}
