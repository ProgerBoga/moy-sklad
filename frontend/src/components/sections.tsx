import { useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  type Order, type Section, stock, lowStock, cash, purchases, shipments, unpaid, today,
  money, debt, match, tasks, orderNumber, states,
} from "@/lib/demo";
import { SalesChart } from "./charts";
import { Empty, OrderTable } from "./orders";
import type { Navigate } from "./overview";

function Inventory({ initial }: { initial: string }) {
  const [query, setQuery] = useState(initial === "low" ? "" : initial);
  const [low, setLow] = useState(initial === "low");
  const items = (low ? lowStock : stock).filter(p => match(query, p.sku, p.title));
  return <section className="card">
    <div className="table-heading">
      <h2>Остатки</h2>
      <div className="filters">
        <input aria-label="Поиск товаров" placeholder="Название или артикул" value={query} onChange={e => setQuery(e.target.value)}/>
        <label className="flex items-center gap-2"><input type="checkbox" checked={low} onChange={e => setLow(e.target.checked)}/>Ниже минимума</label>
      </div>
    </div>
    {!items.length ? <Empty/> : <div className="divide-y divide-line">{items.map(p =>
      <div className="data-row" key={p.sku}>
        <div><strong>{p.title}</strong><small>{p.sku}</small></div>
        <span>На складе {p.onHand} · В резерве {p.reserved}</span>
        <div className="text-right">
          <strong className={lowStock.includes(p) ? "text-orange-700" : "text-green-700"}>Доступно {p.onHand - p.reserved} шт.</strong>
          <small>Минимум {p.min} шт.</small>
        </div>
      </div>)}</div>}
  </section>;
}

export function SectionView({ section, items, show, filter, go, date }: {
  section: Section; items: Order[]; show: (o: Order) => void; filter: string; go: Navigate; date: Date;
}) {
  if (section === "orders") return <OrderTable items={items} show={show}/>;
  if (section === "stock") return <Inventory initial={filter}/>;
  if (section === "reports") return <>
    <div className="card data-row"><h2>Выдано за день</h2><h2>{money(today)}</h2></div>
    <SalesChart date={date}/>
    <OrderTable items={items.filter(o => o.sent)} show={show}/>
  </>;
  if (section === "purchases") return <section className="card divide-y divide-line">
    {purchases.map(p => <div key={p.title} className="data-row">
      <div><strong>{p.title}</strong><small>Срок поставки · {p.date.toLowerCase()}</small></div>
      <span>{stock[p.product].title} · {p.count} шт.</span>
      <span className={p.status === "В пути" ? "text-primary" : "text-orange-700"}>{p.status}</span>
    </div>)}
  </section>;
  if (section === "tasks") return <section className="card divide-y divide-line">
    {tasks.map(({title,text,owner,ref}) =>
      <button key={title} className="data-row" onClick={() => typeof ref === "number" ? show(items.find(o => o.id === ref)!) : go(ref)}>
        <span><strong>{title}</strong><small>{text}</small></span><span>{owner}</span><ChevronRight size={17}/>
      </button>)}
  </section>;
  if (section === "deliveries") return <OrderTable items={shipments} show={show}/>;
  const isMoney = section === "money";
  return <>
    {isMoney && <section className="card data-row"><h2>Нам должны · {money(today - cash)}</h2><span>Получено за день · {money(cash)}</span></section>}
    <section className="card divide-y divide-line">
      {(isMoney ? unpaid : items.filter(o => o.status !== "draft")).map(o =>
        <button key={o.id} className="data-row" onClick={() => show(o)}>
          <span><strong>{section === "documents" ? "Заказ клиента " + orderNumber(o.id) : o.customer}</strong>
            <small>{section === "documents" ? o.customer : "Заказ " + orderNumber(o.id)}</small></span>
          {isMoney ? <span className={o.overdue ? "text-red-600" : ""}>{o.overdue && "Просрочено · "}{money(debt(o))}</span> : <span>{states[o.status]}</span>}
          <ChevronRight size={17}/>
        </button>)}
    </section>
  </>;
}
