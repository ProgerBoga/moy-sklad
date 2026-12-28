type Balance = { onHand: number; reserved: number; min: number };
type Supply = { product: number; count: number; accepted?: number; status: string };

export const MAX_PURCHASE = 99_999;

export function restockPlan(
  inventory: readonly Balance[], purchases: readonly Supply[], received: readonly number[],
) {
  const done = new Set(received);
  const incoming = inventory.map(() => 0);
  purchases.forEach((supply, index) => {
    if (!done.has(index) && supply.status !== "Принято") {
      incoming[supply.product] += supply.count - (supply.accepted ?? 0);
    }
  });

  // Keep the original product index: the purchase API identifies goods by it.
  return inventory.flatMap(({ onHand, reserved, min }, product) => {
    const available = onHand - reserved;
    if (available >= min) return [];
    const inTransit = incoming[product];
    const needed = Math.max(0, min - available - inTransit);
    return [{ product, available, inTransit, needed, quantity: Math.min(needed, MAX_PURCHASE) }];
  });
}
