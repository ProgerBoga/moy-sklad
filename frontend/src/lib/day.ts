import { debt, draft, orders, stock, purchases, tasks, type Order } from "./demo.ts";

export type Operation =
  | { kind: "reserve"; id: number; product: number; customer: string; amount: number }
  | { kind: "pick" | "ready" | "ship" | "pay"; id: number; amount: number }
  | { kind: "receive"; index: number }
  | { kind: "expense"; title: string; amount: number };

export function replay(log: Operation[]) {
  const inventory = stock.map(p => ({ ...p }));
  const items = orders.map(o => ({ ...o }));
  const expenses: { title: string; amount: number }[] = [];
  const received: number[] = [];
  for (const event of log) {
    if (event.kind === "receive") {
      const p = purchases[event.index];
      if (!Number.isInteger(event.index) || !p || received.includes(event.index))
        throw new Error("Поставка уже принята или не найдена.");
      inventory[p.product].onHand += p.count;
      received.push(event.index);
      continue;
    }
    const amount = event.amount;
    if (event.kind === "expense") {
      if (!event.title.trim() || !Number.isSafeInteger(amount) || amount <= 0 || amount > 999999999)
        throw new Error("Проверьте назначение и сумму расхода.");
      expenses.unshift({ title: event.title.trim(), amount });
      continue;
    }
    if (event.kind === "reserve") {
      const o = draft(event.customer, event.product, amount, event.id);
      if (!Number.isSafeInteger(o.id) || o.id < 49 || items.some(i => i.id === o.id))
        throw new Error("Этот заказ уже существует.");
      const product = inventory[o.product];
      if (product.onHand - product.reserved < amount) throw new Error("Недостаточно свободного товара.");
      product.reserved += amount;
      o.status = "picking";
      items.unshift(o);
      continue;
    }
    const o = items.find(item => item.id === event.id);
    if (!o) throw new Error("Заказ не найден.");
    if (event.kind === "pick" && o.status === "new") o.status = "picking";
    else if (event.kind === "ready" && o.status === "picking") o.status = "ready";
    else if (event.kind === "ship" && (o.status === "ready" || o.status === "partial")) {
      const product = inventory[o.product];
      if (!Number.isInteger(amount) || amount <= 0 || amount > o.count - o.sent ||
          amount > product.reserved || amount > product.onHand)
        throw new Error("Проверьте количество к выдаче.");
      product.onHand -= amount;
      product.reserved -= amount;
      o.sent += amount;
      o.status = o.sent === o.count ? "shipped" : "partial";
    } else if (event.kind === "pay") {
      if (!Number.isInteger(amount) || amount <= 0 || amount > debt(o))
        throw new Error("Сумма должна быть в пределах долга за выданный товар.");
      o.paid += amount;
      if (!debt(o)) o.overdue = false;
    } else throw new Error("Обновите карточку заказа и проверьте его статус.");
  }
  return { inventory, items, expenses, received };
}

export function remainingTasks(items: Order[], received: number[]) {
  return tasks.flatMap<{ref: number | "purchases"; title: string; text: string; owner: string}>(task => {
    if (task.ref === "purchases") return received.includes(0) ? [] : [task];
    const order = items.find(o => o.id === task.ref);
    if (!order || order.status === "shipped") return [];
    return [{ ...task, title: order.id === 41 ? "Выдать коробки · осталось " + (order.count - order.sent) + " шт." : task.title }];
  });
}
