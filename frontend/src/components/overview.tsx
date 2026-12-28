import {
  ArrowRight, ArrowUpRight, Banknote, Box, CalendarDays, ChevronRight, ClipboardList, CreditCard, Plus,
  HandCoins, Search, PackageCheck, PackageOpen, PackagePlus, Truck, Wallet,
} from "lucide-react";
import { money, purchases, type Order, type Section, type stock } from "@/lib/demo";
import { rub, type Book, type report } from "@/lib/finance";
import { WarehouseArt } from "./ui/brand";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import { SalesChart } from "./charts";
import "./overview.css";

export type Navigate = (to: Section, filter?: string, lowOnly?: boolean) => void;
export type FinanceSnapshot = { book:Book; today:string; totals:ReturnType<typeof report> };

type Day = {
  live:boolean; go: Navigate;
  items: Order[];
  inventory: typeof stock;
  received: number[];
  taskCount: number;
  expense: number;
  finance?: FinanceSnapshot;
};

const shortcuts = [
  { title: "Выдать товар", icon: PackageCheck, to: "deliveries" },
  { title: "Принять оплату", icon: HandCoins, to: "money" },
  { title: "Принять поставку", icon: PackagePlus, to: "purchases" },
] as const;

function pending({ live, items, inventory, received, taskCount, finance }: Omit<Day, "go">) {
  const alerts: { title: string; text: string; icon: typeof Box; tone: string; to: Section }[] = [];
  const overdue = finance ? [] : items.filter(o => o.overdue && (o.sent * (o.price ?? inventory[o.product].price) - o.paid) > 0);
  const low = inventory.filter(p => p.onHand - p.reserved < p.min);
  const delayed = live ? [] : purchases.filter((p, i) => p.status === "Задерживается" && !received.includes(i));

  if (finance) {
    for (const side of ["buyer","supplier"] as const) {
      const late = finance.totals.docs.filter(d => d.side === side && d.overdue);
      if (late.length) alerts.push({
        title: side === "buyer" ? "Покупатели просрочили оплату" : "Просрочена оплата поставщикам",
        text: rub(late.reduce((sum,d) => sum + d.debt, 0)) + " · документов " + late.length,
        icon: CreditCard, tone:"red", to:"money",
      });
    }
  }
  for (const order of overdue) {
    alerts.push({ title: "Просрочена оплата", text: order.customer + " · " + money((order.sent * (order.price ?? inventory[order.product].price) - order.paid)),
      icon: CreditCard, tone: "red", to: "money" });
  }
  if (low.length) alerts.push({ title: "Заканчиваются товары", text: "Ниже минимума: " + low.length,
    icon: PackageOpen, tone: "orange", to: "stock" });
  for (const supplier of delayed) {
    alerts.push({ title: "Задержка поставки", text: supplier.title + " · ждали " + supplier.date.toLowerCase(),
      icon: Box, tone: "purple", to: "purchases" });
  }
  if (taskCount) alerts.push({ title: "Поручения на сегодня", text: "Осталось выполнить: " + taskCount,
    icon: ClipboardList, tone: "blue", to: "tasks" });
  return alerts;
}

export function hasAlerts(props: Omit<Day, "go">) {
  return pending(props).length > 0;
}

function AlertList({ go, alerts }: { go: Navigate; alerts: ReturnType<typeof pending> }) {
  if (!alerts.length) return <EmptyState kind="tasks" title="Срочных дел нет"/>;
  return <div className="alert-list day-alerts">{alerts.map(({ title, text, icon: Icon, tone, to }) =>
    <button className="alert" key={title + text} onClick={() => go(to, to === "money" ? "party" : "", to === "stock")}>
      <span className={`glyph ${tone}`}><Icon size={19}/></span>
      <span className="min-w-0 flex-1"><strong>{title}</strong><small>{text}</small></span>
      <ChevronRight className="text-muted" size={17}/>
    </button>
  )}</div>;
}

export function Attention(props: Day) {
  return <AlertList go={props.go} alerts={pending(props)}/>;
}

function DayHeader({go, live, date, empty, createOrder}:Pick<Day, "go"|"live"> & {
  date:Date; empty:boolean; createOrder:()=>void;
}) {
  return <section className="command-deck">
    <div className="deck-body">
      <div className="deck-title">
        <h1>Сегодня</h1>
        <time dateTime={date.toISOString()}>
          <CalendarDays size={16}/>
          <span>{date.toLocaleDateString("ru-RU", {weekday:"long", day:"numeric", month:"long", timeZone:live ? "Europe/Moscow" : "UTC"})}</span>
        </time>
      </div>
      {empty ? <div className="first-item">
        <h2>Начните с первого товара</h2>
        <p>Укажите название, цену и остаток на складе. Затем можно оформить заказ или принять поставку.</p>
        <Button onClick={() => go("stock")}>Открыть товары <ArrowRight size={17}/></Button>
      </div> : <>
        {live && <form className="quick-search order-form" role="search" onSubmit={e=>{
          e.preventDefault();
          go("stock",String(new FormData(e.currentTarget).get("product")).trim());
        }}>
          <label><Search size={18}/><input name="product" aria-label="Поиск товара" placeholder="Товар или артикул"/></label>
          <Button type="submit" variant="link" aria-label="Найти товар">Найти<span> товар</span></Button>
        </form>}
        <div role="group" aria-label="Быстрые действия" className="day-shortcuts">
          <Button className="new-order" onClick={createOrder}><Plus size={18}/>Новый заказ</Button>
          {shortcuts.map(({title, icon:Icon, to}) =>
            <Button key={to} variant="outline" onClick={()=>go(to, to === "money" ? "cash" : "")}>
              <Icon size={18}/>{live && to==="purchases" ? "Принять товар" : title}
            </Button>)}
        </div>
      </>}
    </div>
    <div className="deck-model" onPointerMove={e=>{
      if (e.pointerType !== "mouse" || !matchMedia("(min-width: 1000px) and (hover:hover) and (prefers-reduced-motion:no-preference)").matches) return;
      const zone=e.currentTarget, rect=zone.getBoundingClientRect();
      zone.style.setProperty("--yaw", ((e.clientX-rect.left)/rect.width*6-3)+"deg");
      zone.style.setProperty("--pitch", (2-(e.clientY-rect.top)/rect.height*4)+"deg");
    }} onPointerLeave={e=>{
      e.currentTarget.style.removeProperty("--yaw");
      e.currentTarget.style.removeProperty("--pitch");
    }}>
      <WarehouseArt/>
    </div>
  </section>;
}

function InventorySummary({inventory,go}:Pick<Day,"inventory"|"go">) {
  const available=inventory.reduce((n,p) => n+BigInt(p.onHand-p.reserved),0n);
  const reserved=inventory.reduce((n,p) => n+BigInt(p.reserved),0n);
  return <section className="card warehouse">
    <div className="warehouse-copy">
      <div className="stock-heading">
        <h2>На складе</h2>
        <Button variant="link" size="sm" onClick={() => go("stock")}>Посмотреть остатки <ArrowRight size={16}/></Button>
      </div>
      <dl>
        <div><dt>Наименований</dt><dd>{inventory.length}</dd></div>
        <div><dt>Свободно</dt><dd>{available.toString()} шт.</dd></div>
        <div><dt>В резерве</dt><dd>{reserved.toString()} шт.</dd></div>
      </dl>
      <div className="stock-ratio" aria-hidden="true">
        {available>0n && <span style={{flexGrow:Number(available)}}/>}
        {reserved>0n && <span className="held" style={{flexGrow:Number(reserved)}}/>}
      </div>
    </div>
  </section>;
}

export function Overview(props: Day & { date: Date; createOrder:()=>void }) {
  const { go, items, expense, date, inventory, finance } = props;
  const alerts = pending(props);
  const totals = finance?.totals;
  const sales = totals ? 0 : items.reduce((sum, o) => sum + o.sent * (o.price ?? inventory[o.product].price), 0);
  const cash = totals ? 0 : items.reduce((sum, o) => sum + o.paid, 0);
  const debt = (o:Order) => o.sent * (o.price ?? inventory[o.product].price) - o.paid;
  const unpaid = totals ? [] : items.filter(o => debt(o) > 0);
  const buyerDebt = totals?.docs.filter(d => d.side === "buyer" && d.debt > 0);
  const ready = items.filter(o => o.status === "ready" || o.status === "partial");
  const stats = [
    { title: totals ? "Выручка" : "Продажи", value: totals ? rub(totals.revenue) : money(sales),
      hint: totals ? "За вычетом возвратов" : "По выданным товарам", icon: Banknote, tone: "blue",
      to: totals ? "money" : "reports", filter: "report" },
    { title: totals ? "Деньги на счетах" : "Получено",
      value: totals ? totals.accounts.length ? rub(totals.accounts.reduce((sum,a) => sum+a.balance,0)) : "—" : money(cash),
      hint: totals ? totals.accounts.length ? "Кассы и банки" : "Добавьте первый счёт" : "Расходы: " + money(expense),
      icon: Wallet, tone: "green", to: "money", filter: "" },
    { title: "К выдаче", value: ready.length, hint: "Осталось " + ready.reduce((sum, o) => sum + o.count - o.sent, 0) + " шт.",
      icon: Truck, tone: "purple", to: "deliveries", filter: "" },
    { title: "Нам должны", value: buyerDebt ? rub(buyerDebt.reduce((sum,d) => sum+d.debt,0)) : money(unpaid.reduce((sum, o) => sum + debt(o), 0)),
      hint: buyerDebt ? "Документов с долгом · " + buyerDebt.length : unpaid.length ? "Заказов с долгом: " + unpaid.length : "Всё оплачено",
      icon: CreditCard, tone: "orange", to: "money", filter: "party" },
  ] as const;

  const empty=props.live && !inventory.length;
  const header=<DayHeader go={go} live={props.live} empty={empty} date={date} createOrder={props.createOrder}/>;
  if (empty && !expense && !finance) return header;
  return <>
    {header}
    {props.live && <h2 className="totals-title">{finance ? "Итоги с " + finance.book.start.split("-").reverse().join(".") : "Итоги за всё время"}</h2>}
    <div className="stats day-stats">
      {stats.map(({ title, value, tone, icon: Icon, to, hint, filter }) =>
        <button key={title} className={`card metric ${tone}`} onClick={() => go(to, filter)}>
          <span className="metric-name"><span className="glyph"><Icon size={19}/></span>{title}<ArrowUpRight size={17}/></span>
          <strong>{value}</strong>
          <small>{hint}</small>
        </button>
      )}
    </div>
    <div className="insights">
      {props.live ? <InventorySummary go={go} inventory={inventory}/> : <SalesChart date={date} todayTotal={sales}/>}
      <section className="card attention">
        <h2>Требуют внимания <span className="counter">{alerts.length}</span></h2>
        <AlertList go={go} alerts={alerts}/>
      </section>
    </div>
  </>;
}
