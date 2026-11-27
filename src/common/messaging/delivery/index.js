import { AsyncLocalStorage } from 'node:async_hooks';

const context = new AsyncLocalStorage();

export function runWithInboxDelivery(delivery, operation) {
  return context.run(delivery, operation);
}

export function getInboxDelivery() {
  return context.getStore();
}
