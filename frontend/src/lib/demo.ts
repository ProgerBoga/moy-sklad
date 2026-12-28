// Синтетический рабочий день. Только для макета, без записи в складские регистры.
export const sections = {
  today: "Сегодня", stock: "Товары и склад", purchases: "Закупки", orders: "Продажи",
  money: "Деньги", deliveries: "Отгрузки", tasks: "Поручения", partners: "Контрагенты",
  reports: "Отчёты", documents: "Документы",
} as const;
export type Section = keyof typeof sections;

export const stock = [
  { sku: "BX-120", title: "Коробка 400 × 300 мм", price: 100, onHand: 85, reserved: 72, min: 30 },
  { sku: "PK-010", title: "Стрейч-плёнка 500 мм", price: 650, onHand: 64, reserved: 44, min: 25 },
  { sku: "SK-302", title: "Скотч упаковочный", price: 120, onHand: 580, reserved: 120, min: 100 },
  { sku: "PL-080", title: "Палета 1200 × 800 мм", price: 1200, onHand: 120, reserved: 116, min: 12 },
  { sku: "UP-240", title: "Пакет крафт", price: 35, onHand: 1200, reserved: 200, min: 350 },
  { sku: "BU-503", title: "Бумага упаковочная", price: 850, onHand: 42, reserved: 18, min: 15 },
];
export const lowStock = stock.filter(p => p.onHand - p.reserved < p.min);

export const states = {
  draft: "Черновик", new: "Новый", picking: "В сборке", ready: "К отгрузке",
  partial: "Выдан частично", shipped: "Отгружен",
} as const;

export type Order = {
  id: number;
  customer: string;
  time: string;
  status: keyof typeof states;
  product: number;
  count: number;
  sent: number;
  paid: number;
  owner: string;
  overdue?: boolean;
  // Existing orders and demo data use whole rubles. Finance stores new payments in kopecks.
  price?: number;
  party?: string;
  due?: string;
  returned?: number;
  legacySent?: number;
  legacyPaid?: number;
  paidKop?: number;
};

export const orders: Order[] = [
  { id: 48, customer: "ООО «Вектор»", time: "15:42", status: "new", product: 1, count: 40, sent: 0, paid: 0, owner: "Алексей Смирнов" },
  { id: 47, customer: "ИП Соколов А. В.", time: "14:28", status: "picking", product: 2, count: 100, sent: 0, paid: 0, owner: "Ирина Волкова" },
  { id: 46, customer: "ООО «Атлас»", time: "13:15", status: "ready", product: 3, count: 26, sent: 0, paid: 0, owner: "Ирина Волкова" },
  { id: 45, customer: "ООО «Север»", time: "12:04", status: "shipped", product: 4, count: 500, sent: 500, paid: 17500, owner: "Михаил Орлов" },
  { id: 44, customer: "ИП Иванова Е. С.", time: "11:35", status: "ready", product: 5, count: 16, sent: 0, paid: 0, owner: "Ирина Волкова" },
  { id: 43, customer: "ООО «Линия»", time: "10:12", status: "shipped", product: 3, count: 100, sent: 100, paid: 100000, owner: "Михаил Орлов", overdue: true },
  { id: 42, customer: "ООО «Горизонт»", time: "09:38", status: "shipped", product: 2, count: 500, sent: 500, paid: 60000, owner: "Михаил Орлов" },
  { id: 41, customer: "ИП Морозов Д. И.", time: "09:05", status: "partial", product: 0, count: 7, sent: 4, paid: 250, owner: "Ирина Волкова" },
];

export const total = (o: Order) => o.count * stock[o.product].price;
export const debt = (o: Order) => o.sent * stock[o.product].price - o.paid;
export const unpaid = orders.filter(o => debt(o) > 0);
export const shipments = orders.filter(o => o.status === "ready");
export const today = orders.reduce((sum,o) => sum + o.sent * stock[o.product].price, 0);
export const cash = orders.reduce((sum,o) => sum + o.paid, 0);
export const money = (value: number) => value.toLocaleString("ru-RU") + " ₽";
export const orderNumber = (id: number) => "№ " + String(id).padStart(4, "0");
export const match = (query: string, ...words: (string | number)[]) =>
  words.join(" ").toLowerCase().includes(query.toLowerCase().trim());

export const tasks = [
  { title: "Проверить срок поставки", text: "ООО «Тара» · опоздание на 1 день", owner: "Алексей Смирнов", ref: "purchases" },
  { title: "Собрать оставшиеся 3 коробки", text: "Заказ № 0041 · до 16:00", owner: "Ирина Волкова", ref: 41 },
  { title: "Подготовить палеты к выдаче", text: "Заказ № 0046 · до 17:00", owner: "Ирина Волкова", ref: 46 },
] as const;

export const purchases = [
  { title: "ООО «Тара»", product: 0, count: 300, date: "Вчера", status: "Задерживается" },
  { title: "ООО «УпакСервис»", product: 1, count: 120, date: "Завтра", status: "В пути" },
];

export function draft(customer: string, product: number, count: number, id: number): Order {
  if (!customer.trim() || !stock[product] || !Number.isInteger(count) || count < 1 || count > 99999)
    throw new Error("Укажите клиента, товар и целое количество от 1 до 99 999.");
  return { customer: customer.trim(), product, count, id, status: "draft", sent: 0, paid: 0,
    owner: "Алексей Смирнов", time: "Сейчас" };
}
