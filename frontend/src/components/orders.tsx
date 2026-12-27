import { useEffect, useRef, useState } from "react";
import {
  ArrowRight, ChevronRight, CircleCheck, FilePenLine, Info, ListFilter, Package,
  PackageCheck, Search, Trash2, Truck, UserRound, Wallet,
} from "lucide-react";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import { match, money, orderNumber, states, type stock, type Order } from "@/lib/demo";
import "./order-flow.css";

type Inventory = typeof stock;

function useSubmission() {
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  async function run(operation: () => Promise<string>) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    try {
      return await operation();
    } catch {
      return "Не удалось получить ответ. Проверьте заказ перед повтором.";
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return { pending, run };
}

export function Empty() {
  return <EmptyState kind="search" title="Ничего не найдено" description="Проверьте название, номер или фильтр."/>;
}

export function Status({ order }: { order: Order }) {
  return <span className={`status ${order.status}`}>{states[order.status]}</span>;
}

export function OrderTable({ items, show, more, inventory, selectedId, issuedOnly = false }: {
  inventory: Inventory; items: Order[]; show: (o: Order) => void; more?: () => void; selectedId?: number; issuedOnly?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState("");
  const visible = more ? items.slice(0,5) : items.filter(o =>
    match(query, orderNumber(o.id), o.customer, o.id) && (!state || o.status === state));
  const title = more ? "Последние заказы" : "Заказы клиентов";
  return <section className="card order-list">
    <div className="table-heading">
      <h2>{title}</h2>
      {more ? <Button variant="link" size="sm" onClick={more}>Все заказы <ArrowRight size={16}/></Button> :
        <div className="filters" role="group" aria-label="Фильтры заказов">
          <label className="order-filter">
            <Search size={16} aria-hidden="true"/>
            <input aria-label="Поиск по заказам" placeholder="Номер или клиент" value={query} onChange={e => setQuery(e.target.value)}/>
          </label>
          <label className="order-filter">
            <ListFilter size={16} aria-hidden="true"/>
            <select aria-label="Статус заказа" value={state} onChange={e => setState(e.target.value)}>
              <option value="">Все статусы</option>
              {Object.entries(states).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>}
    </div>
    {visible.length ? <table aria-label={title}>
      <thead><tr>
        <th scope="col">Заказ</th><th scope="col">Клиент</th><th scope="col" className="optional">Время</th>
        <th scope="col">Статус</th><th scope="col" className="amount">{issuedOnly ? "Выдано на" : "Сумма"}</th><th scope="col" aria-label="Открыть"/>
      </tr></thead>
      <tbody>{visible.map(o =>
        <tr key={o.id} data-selected={o.id === selectedId || undefined} onClick={event => {
          // Give the dialog the same return target for a row click and a keyboard activation.
          event.currentTarget.querySelector<HTMLButtonElement>(".order-link")?.focus({preventScroll:true});
          show(o);
        }}>
          <td><button type="button" className="order-link" aria-haspopup="dialog"
            aria-label={`Открыть заказ ${orderNumber(o.id)}`}>{orderNumber(o.id)}</button></td>
          <td>{o.customer}</td><td className="optional text-muted tabular-nums">{o.time}</td>
          <td><Status order={o}/></td><td className="amount">{money((issuedOnly ? o.sent : o.count) * inventory[o.product].price)}</td>
          <td><ChevronRight size={16} className="text-muted" aria-hidden="true"/></td>
        </tr>)}</tbody>
    </table> : items.length ? <Empty/> : <EmptyState kind="orders" title="Здесь пока нет заказов"
      description={inventory.length ? "Нажмите «Новый заказ», чтобы добавить первый." : "Сначала добавьте товар на склад."}/>}
  </section>;
}

type Action = "reserve" | "pick" | "ready" | "ship" | "pay";
type DetailsProps = {
  order: Order;
  inventory: Inventory; live: boolean; remove: () => Promise<string>;
  available: number;
  act: (kind: Action, amount: number) => Promise<string>;
};

function NextStep({ order: o, available, act, inventory }: Omit<DetailsProps, "remove" | "live">) {
  const [mode, setMode] = useState<"ship" | "pay" | null>(null);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const remaining = o.count - o.sent;
  const due = o.sent * inventory[o.product].price - o.paid;
  const shipping = mode === "ship";
  const max = shipping ? remaining : due;
  const value = Number(amount);
  const valid = /^\d+$/.test(amount) && value >= 1 && value <= max;
  const done = remaining === 0 && due === 0;
  const canShip = o.status === "ready" || o.status === "partial";
  const canPay = due > 0 && (o.status === "partial" || o.status === "shipped");
  const shortage = o.count > available;
  const StepIcon = done ? CircleCheck : shipping ? Truck : mode === "pay" ? Wallet : ArrowRight;

  function choose(next: typeof mode) {
    setError("");
    setFeedback("");
    setMode(next);
    setAmount(String(next === "ship" ? remaining : due));
    requestAnimationFrame(() => {
      if (next) {
        input.current?.focus();
        input.current?.select();
      } else heading.current?.focus();
    });
  }

  async function apply(kind: Action, quantity: number) {
    const message = await act(kind, quantity);
    if (message) {
      setError(message);
      setFeedback("");
      input.current?.focus();
      return;
    }
    choose(null);
    setFeedback({
      reserve: `В резерве ${quantity} шт. Можно собирать заказ.`,
      pick: "Сборка началась.",
      ready: "Заказ готов к выдаче.",
      ship: `Выдано ${quantity} шт. Осталось выдать ${remaining - quantity} шт.`,
      pay: `Получено ${money(quantity)}. Остаток долга ${money(due - quantity)}.`,
    }[kind]);
  }

  return <section className={done ? "order-next finished" : "order-next"}>
    <h3 ref={heading} tabIndex={-1}>
      <StepIcon size={18} aria-hidden="true"/>
      {done ? "Заказ выдан и оплачен" : mode ? shipping ? "Выдача товара" : "Приём оплаты" : "Что дальше"}
    </h3>
    <div role="status">{feedback && <span className="order-feedback"><CircleCheck size={17}/>{feedback}</span>}</div>
    {mode ? <form className="order-form" noValidate onSubmit={e => {
      e.preventDefault();
      if (!valid) {
        setError(`Введите целое число от 1 до ${max} ${shipping ? "шт." : "₽"}`);
        input.current?.focus();
        return;
      }
      apply(mode, value);
    }}>
      {shipping && <p>{inventory[o.product].title} · {inventory[o.product].sku} · {money(inventory[o.product].price)} за шт.</p>}
      <label>{shipping ? "Количество, шт." : "Сумма, ₽"}
        <input ref={input} type="number" inputMode="numeric" min={1} max={max} step={1} required
          value={amount} aria-invalid={!!error} aria-describedby={error ? "order-error" : "order-preview"}
          onChange={e => { setAmount(e.target.value); setError(""); }}/>
      </label>
      <p id="order-preview">{valid
        ? shipping
          ? `Останется выдать ${remaining - value} шт. Долг после выдачи составит ${money(due + value * inventory[o.product].price)}.`
          : `Запишите только уже полученные деньги. Останется к оплате ${money(due - value)}.`
        : shipping ? `Можно выдать до ${max} шт.` : `Клиент должен ${money(max)}.`}</p>
      <div className="order-buttons">
        <Button type="submit">{shipping ? "Подтвердить выдачу" : "Подтвердить оплату"}</Button>
        <Button type="button" variant="ghost" onClick={() => choose(null)}>Отмена</Button>
      </div>
    </form> : <>
      {o.status === "draft" && <>
        <p>{shortage ? `Свободно ${available} шт. Не хватает ${o.count - available} шт. Уменьшите количество в новом заказе или дождитесь поставки.`
          : `Свободно ${available} шт. Если отложить ${o.count} шт. для клиента, останется ${available - o.count} шт. для других заказов.`}</p>
        <Button disabled={shortage} onClick={() => apply("reserve", o.count)}>Зарезервировать товар</Button>
      </>}
      {o.status === "new" && <>
        <p>Пора собрать {remaining} шт. для клиента. Отметьте начало работы.</p>
        <Button onClick={() => apply("pick", remaining)}>Начать сборку</Button>
      </>}
      {o.status === "picking" && <>
        <p>Проверьте товар и количество ({remaining} шт.). Когда всё готово, отметьте сборку.</p>
        <Button onClick={() => apply("ready", remaining)}><PackageCheck size={18}/>Заказ собран</Button>
      </>}
      {canShip && <p>В резерве {remaining} шт. Можно выдать весь остаток или часть.</p>}
      {canPay && <p>За выданный товар осталось получить <strong>{money(due)}</strong>.</p>}
      {(canShip || canPay) && <div className="order-buttons">
        {canShip && <Button onClick={() => choose("ship")}><PackageCheck size={18}/>Выдать товар</Button>}
        {canPay && <Button variant={canShip ? "outline" : "default"} onClick={() => choose("pay")}><Wallet size={18}/>Принять оплату</Button>}
      </div>}
    </>}
    {error && <p role="alert" id="order-error">{error}</p>}
  </section>;
}

export function Details({ order: o, remove, available, act, inventory, live }: DetailsProps) {
  const { pending, run } = useSubmission();
  const [confirmDelete,setConfirmDelete]=useState(false);
  const [removeError, setRemoveError] = useState("");
  const customerHeading = useRef<HTMLHeadingElement>(null);
  const deleteFocus = useRef<HTMLButtonElement>(null);
  const product = inventory[o.product];
  const due = o.sent * product.price - o.paid;

  useEffect(() => {
    // Search and draft creation replace the content of an already open dialog.
    if (document.activeElement === document.body) customerHeading.current?.focus();
  }, [o.id]);

  function toggleDelete(open: boolean) {
    setConfirmDelete(open);
    requestAnimationFrame(() => deleteFocus.current?.focus());
  }

  return <fieldset className="details order-details" aria-label={o.customer} disabled={pending} aria-busy={pending}>
    <div className="order-customer">
      <h2 tabIndex={-1} ref={customerHeading}>{o.customer}</h2>
      <Status order={o}/>
    </div>
    <NextStep key={o.id} order={o} available={available} inventory={inventory}
      act={async (kind, amount) => {
        setRemoveError("");
        return (await run(() => act(kind, amount))) ?? "Операция уже выполняется.";
      }}/>
    {pending && <p role="status">Сохраняем изменения…</p>}
    <section className="order-section">
      <h3><Package size={18} aria-hidden="true"/>Состав заказа</h3>
      <dl>
        <dt>Товар</dt><dd>{product.title}</dd>
        {live && <><dt>Артикул</dt><dd>{product.sku}</dd></>}
        <dt>В заказе</dt><dd>{o.count} шт. × {money(product.price)}</dd>
        <dt>Сумма заказа</dt><dd className="order-amount">{money(o.count * product.price)}</dd>
        <dt>{live ? "Создал заказ" : "Ответственный"}</dt><dd>{o.owner}</dd>
      </dl>
    </section>
    {o.status === "draft" ? <section className="order-draft">
      <p>{live ? "Черновик сохранён." : "Демонстрационный черновик."} Остатки и расчёты не изменились.</p>
      {confirmDelete ? <div className="order-form">
        <p role="status">Удалить черновик {orderNumber(o.id)} для «{o.customer}»? Заказ исчезнет из списка. Остатки и деньги не изменятся.</p>
        <div className="order-buttons">
          <Button className="order-remove" onClick={async () => {
            const message = await run(remove);
            if (message !== undefined) setRemoveError(message);
          }}>Подтвердить удаление</Button>
          <Button ref={deleteFocus} variant="outline" onClick={()=>toggleDelete(false)}>Отмена</Button>
        </div>
      </div> : <Button ref={deleteFocus} variant="outline" className="order-remove" onClick={()=>toggleDelete(true)}>
        <Trash2 size={16} aria-hidden="true"/>Удалить черновик
      </Button>}
      {removeError && <p role="alert">{removeError}</p>}
    </section> : <section className="order-section">
      <h3><Truck size={18} aria-hidden="true"/>Выдача и оплата</h3>
      <dl className="order-units">
        <div><dt>Выдано</dt><dd>{o.sent} из {o.count} шт.</dd></div>
        <div><dt>Осталось выдать</dt><dd>{o.count - o.sent} шт.</dd></div>
      </dl>
      <div className="order-progress" aria-hidden="true"><span style={{ scale: 100 * o.sent / o.count + "% 100%" }}/></div>
      <dl>
        <dt>Стоимость выданного</dt><dd>{money(o.sent * product.price)}</dd>
        <dt>Получено</dt><dd className="order-paid">{money(o.paid)}</dd>
      </dl>
      <dl className="order-balance" data-due={due > 0}>
        <dt><Wallet size={17} aria-hidden="true"/>Клиент должен</dt><dd>{money(due)}</dd>
      </dl>
      <p className="order-summary">Долг считаем только за выданный товар.</p>
    </section>}
  </fieldset>;
}

export function NewOrder({ save, id, inventory, live }: {
  save: (o: Order) => Promise<string>; id: number; inventory: Inventory; live: boolean;
}) {
  const [product, setProduct] = useState(0);
  const [quantity, setQuantity] = useState("1");
  const [error, setError] = useState("");
  const { pending, run } = useSubmission();
  const count = Number(quantity);
  const selected = inventory[product];
  return <form className="order-form order-create" aria-busy={pending} onSubmit={async e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const customer = String(data.get("customer") ?? "").trim();
    if (!customer || !selected || !Number.isInteger(count) || count < 1 || count > 99999) {
      setError("Укажите клиента, товар и целое количество от 1 до 99 999.");
      e.currentTarget.querySelector("input")?.focus();
      return;
    }
    setError("");
    const message = await run(() => save({
      customer, product, count, id, status: "draft", sent: 0, paid: 0,
      owner: live ? "Владелец" : "Алексей Смирнов", time: "Сейчас",
    }));
    if (message) setError(message);
  }}>
    <label>
      <span><UserRound size={16} aria-hidden="true"/>Клиент</span>
      <input disabled={pending} name="customer" required autoComplete="off" maxLength={70} placeholder="Имя или организация"/>
    </label>
    <label>
      <span><Package size={16} aria-hidden="true"/>Товар</span>
      <select disabled={pending} value={product} onChange={e => setProduct(Number(e.target.value))}>
        {inventory.map((p,i) => <option value={i} key={p.sku}>{p.title} · {p.sku}</option>)}
      </select>
    </label>
    <div className="order-pricing">
      <label>Количество, шт.
        <input disabled={pending} value={quantity} type="number" inputMode="numeric" min={1} max={99999} required onChange={e => setQuantity(e.target.value)}/>
      </label>
      {selected && <div>Цена за штуку<strong>{money(selected.price)}</strong></div>}
    </div>
    {selected && <h3 className="order-total" aria-live="polite">Итого <span>{Number.isInteger(count) && count >= 1 && count <= 99999 ? money(count * selected.price) : "—"}</span></h3>}
    <p className="order-hint"><Info size={16} aria-hidden="true"/>{live ? "Сначала сохраним черновик. Зарезервировать товар можно будет в карточке заказа."
      : "Деморежим. Черновик виден до перезагрузки страницы. Используйте вымышленные данные."}</p>
    {error && <p role="alert">{error}</p>}
    <Button type="submit" disabled={pending || !selected}><FilePenLine size={17} aria-hidden="true"/>{pending ? "Сохраняем…" : "Сохранить черновик"}</Button>
  </form>;
}
