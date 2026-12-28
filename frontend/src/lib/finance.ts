export type Right = "view" | "create" | "post" | "correct" | "export";
export type Side = "buyer" | "supplier";
export type Account = { id: string; name: string; type: "cash" | "bank"; active: boolean };
export type Party = { id: string; name: string; buyer: boolean; supplier: boolean; details: string; contacts: string };
export type Valuation = { sku: string; title: string; count: number; value: number | null };
export type Allocation = { doc: string; amount: number };
export type CashKind = "customer" | "supplier" | "income" | "expense" | "customerRefund" | "supplierRefund" | "transfer";
export type Kind = CashKind | "opening" | "debt" | "receipt" | "shipment" | "return" | "writeoff" | "stock" | "allocate" | "reverse" | "adjustDebt";
export type Cash = {
  kind: CashKind; date: string; account: string; amount: number; comment: string;
  party?: string; allocations?: Allocation[]; to?: string; source?: string; category?: string;
};
export type Draft = { id: string; actor: string; actorId: string; cash: Cash };
export type Entry = {
  id: string; kind: Kind; date: string; actor: string; created: string; amount: number; comment: string;
  account?: string; to?: string; party?: string; side?: Side; due?: string; category?: string;
  order?: number; purchase?: number; source?: string; originalKind?: Kind; originalSource?: string;
  allocations?: Allocation[]; cost?: number | null; sku?: string; title?: string; count?: number;
  price?: number; damaged?: boolean;
  matches?: { doc: string; payment: string; amount: number }[];
};
export type Package = {
  id: string; created: string; actor: string; from: string; to: string; ids: string[];
  attempts: {created: string; actor: string; status: "exported" | "error"; error: string}[];
  status: "prepared" | "exported" | "error" | "confirmed"; error: string;
};
export type Book = {
  start: string; accounts: Account[]; parties: Party[]; events: Entry[];
  drafts: Draft[]; packages: Package[]; stock: Valuation[];
};

export function parseRub(text: string): number | null {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text.trim().replace(/[ \u00a0\u202f]/g, ""));
  if (!match) return null;
  const amount = Number(match[1] + (match[2] || "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) ? amount : null;
}

export function rub(kopecks: number | null): string {
  if (kopecks == null || !Number.isSafeInteger(kopecks)) return "Нет оценки";
  const abs = Math.abs(kopecks);
  const fraction = abs % 100;
  return (kopecks < 0 ? "−" : "") + Math.trunc(abs / 100).toLocaleString("ru-RU") +
    (fraction ? "," + String(fraction).padStart(2, "0") : "") + " ₽";
}

export type DocumentBalance = Entry & { total: number; paid: number; debt: number; overdue: boolean };
export type PaymentBalance = Entry & { available: number };

export function report(book: Book, from: string, to: string) {
  const accounts = book.accounts.map(a => ({...a, opening: 0, inflow: 0, outflow: 0, balance: 0}));
  const index = new Map(accounts.map(a => [a.id, a]));
  const docs = new Map<string, DocumentBalance>();
  const payments = new Map<string, PaymentBalance>();
  const events: Entry[] = [];
  let revenue = 0, cost = 0, expenses = 0, otherIncome = 0, flow = 0;
  let unknownCost = false, unknownExpenses = false;
  for (const e of book.events) {
    if (e.date > to) continue;
    const inPeriod = e.date >= from;
    if (inPeriod) events.push(e);
    const kind = e.originalKind ?? e.kind;
    const source = e.originalSource ?? e.source;
    const amount = e.amount;
    if (e.account) {
      const incoming = ["opening","customer","supplierRefund","income"].includes(kind);
      const delta = incoming ? amount : -amount;
      const move = (id: string, value: number) => {
        const a = index.get(id)!;
        if (!inPeriod || kind === "opening") a.opening += value;
        else if (value > 0) a.inflow += value;
        else a.outflow -= value;
        a.balance += value;
      };
      move(e.account, delta);
      if (e.to) move(e.to, -delta);
      if (inPeriod && kind !== "transfer" && kind !== "opening") flow += delta;
    }
    if (["shipment", "receipt", "debt"].includes(kind)) {
      docs.set(e.id, {...e, total: amount, debt: amount, paid: 0, overdue: false});
    } else if (kind === "return" || kind === "adjustDebt") {
      const doc = docs.get(source!)!;
      doc.total += kind === "return" ? -amount : amount;
    } else if (kind === "customer" || kind === "supplier") {
      if (e.kind === "reverse") payments.delete(e.source!);
      else payments.set(e.id, {...e, available: amount});
    } else if (kind === "customerRefund" || kind === "supplierRefund") {
      payments.get(source!)!.available -= amount;
    }
    // The server records exact signed links, including releases following a return.
    for (const m of e.matches ?? []) {
      docs.get(m.doc)!.paid += m.amount;
      const payment = payments.get(m.payment);
      if (payment) payment.available -= m.amount;
    }
    if (!inPeriod) continue;
    if (kind === "shipment" || kind === "return") {
      const sign = kind === "shipment" ? 1 : -1;
      revenue += sign * amount;
      if (e.cost == null) unknownCost = true;
      else cost += sign * e.cost;
    }
    if (kind === "writeoff" || (kind === "return" && e.damaged)) {
      if (e.cost == null) unknownExpenses = true;
      else expenses += e.cost;
    }
    if (kind === "expense") expenses += amount;
    if (kind === "income") otherIncome += amount;
  }
  for (const d of docs.values()) {
    d.debt = d.total - d.paid;
    d.overdue = d.debt > 0 && !!d.due && d.due < to;
  }
  const gross = unknownCost ? null : revenue - cost;
  return {
    accounts, docs: [...docs.values()], payments: [...payments.values()], events, revenue, flow, otherIncome,
    cost: unknownCost ? null : cost, gross, expenses: unknownExpenses ? null : expenses,
    margin: gross == null || !revenue ? null : gross / revenue * 100,
    result: gross == null || unknownExpenses ? null : gross + otherIncome - expenses,
  };
}
