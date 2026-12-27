import { useState } from "react";
import { ArrowRight, ChevronRight, ClipboardList, Search } from "lucide-react";
import { Button } from "./ui/button";
import { draft, debt, match, money, orderNumber, states, stock, total, type Order } from "@/lib/demo";

export function Empty() {
  return <div className="empty"><Search size={25}/><strong>Ничего не найдено</strong>
    <span>Попробуйте другое название или номер.</span></div>;
}

export function Status({ order }: { order: Order }) {
  return <span className={`status ${order.status}`}>{states[order.status]}</span>;
}

export function OrderTable({ items, show, more }: {
  items: Order[]; show: (o: Order) => void; more?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState("");
  const visible = more ? items.slice(0,5) : items.filter(o =>
    match(query, orderNumber(o.id), o.customer, o.id) && (!state || o.status === state));
  return <section className="card order-list">
    <div className="table-heading">
      <h2>{more ? "Последние заказы" : "Заказы клиентов"}</h2>
      {more ? <Button variant="link" size="sm" onClick={more}>Все заказы <ArrowRight size={16}/></Button> :
        <div className="filters">
          <input aria-label="Поиск по заказам" placeholder="Номер или клиент" value={query} onChange={e => setQuery(e.target.value)}/>
          <select aria-label="Статус заказа" value={state} onChange={e => setState(e.target.value)}>
            <option value="">Все статусы</option>
            {Object.entries(states).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>}
    </div>
    {visible.length ? <table>
      <thead><tr><th>Заказ</th><th>Клиент</th><th className="optional">Время</th><th>Статус</th><th className="amount">Сумма</th><th aria-label="Открыть"/></tr></thead>
      <tbody>{visible.map(o =>
        <tr key={o.id} onClick={() => show(o)}>
          <td><button className="order-link" aria-label={`Открыть заказ ${orderNumber(o.id)}`}>{orderNumber(o.id)}</button></td>
          <td>{o.customer}</td><td className="optional text-muted">{o.time}</td>
          <td><Status order={o}/></td><td className="amount">{money(total(o))}</td>
          <td><ChevronRight size={16} className="text-slate-400"/></td>
        </tr>)}</tbody>
    </table> : <Empty/>}
  </section>;
}

export function Details({ order, remove }: { order: Order; remove: () => void }) {
  const o = order;
  return <div className="details">
    <div className="flex items-center justify-between gap-2"><h2>{o.customer}</h2><Status order={o}/></div>
    <dl>
      <dt>Товар</dt><dd>{stock[o.product].title}</dd>
      <dt>В заказе</dt><dd>{o.count} шт. × {money(stock[o.product].price)}</dd>
      <dt>Сумма заказа</dt><dd>{money(total(o))}</dd>
      <dt>Ответственный</dt><dd>{o.owner}</dd>
    </dl>
    {o.status === "draft" ? <>
      <p>Демонстрационный черновик. Остатки и расчёты не изменились.</p>
      <Button variant="outline" onClick={remove}>Удалить черновик</Button>
    </> : <>
      <h3>Выдача и оплата</h3>
      <dl>
        <dt>Выдано</dt><dd>{o.sent} из {o.count} шт.</dd>
        <dt>Осталось выдать</dt><dd>{o.count - o.sent} шт.</dd>
        <dt>Стоимость выданного</dt><dd>{money(debt(o) + o.paid)}</dd>
        <dt>Получено</dt><dd>{money(o.paid)}</dd>
        <dt>Клиент должен</dt><dd>{money(debt(o))}</dd>
      </dl>
      {o.id === 41 && <p className="note flex items-start gap-2"><ClipboardList size={20} className="shrink-0"/>Оставшиеся 3 шт. в резерве. Ирина Волкова соберёт их к 16:00.</p>}
    </>}
  </div>;
}

export function NewOrder({ save, id }: { save: (o: Order) => void; id: number }) {
  const [product, setProduct] = useState(0);
  const [quantity, setQuantity] = useState("1");
  const [error, setError] = useState("");
  return <form className="order-form" onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    try { save(draft(String(data.get("customer")), product, Number(quantity), id)); }
    catch (err) {
      if (err instanceof Error) setError(err.message);
      e.currentTarget.querySelector("input")?.focus();
    }
  }}>
    <label>Клиент<input name="customer" required autoComplete="off" maxLength={70} placeholder="Имя или организация"/></label>
    <label>Товар<select value={product} onChange={e => setProduct(Number(e.target.value))}>
      {stock.map((p,i) => <option value={i} key={p.sku}>{p.title}</option>)}</select></label>
    <label>Количество, шт.<input value={quantity} type="number" min={1} max={99999} required onChange={e => setQuantity(e.target.value)}/></label>
    <h3>Итого <span className="float-right">{money(Math.max(0, Number(quantity)) * stock[product].price)}</span></h3>
    <p>Деморежим. Черновик виден до перезагрузки страницы. Используйте вымышленные данные.</p>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    <Button type="submit">Сохранить черновик</Button>
  </form>;
}
