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

export function outsidePlannedProductScope(brand, plan = {}) {
  return Boolean(getExclusiveProductManufacturer(brand) && (plan.productScope === 'out_of_scope' ||
    (plan.supportGoal !== 'company' && isOutsideProductManufacturer(brand, plan.filters?.manufacturerBrand))));
}
