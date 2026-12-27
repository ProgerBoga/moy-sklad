import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownLeft, ArrowUpRight, Box, CheckCircle2, ChevronDown, ChevronRight, CircleAlert,
  ClipboardList, ContactRound, FileText, HandCoins, PackageCheck, PackagePlus, Plus,
  ReceiptText, Search, SlidersHorizontal, Truck, Wallet, type LucideIcon,
} from "lucide-react";
import {
  type Order, type Section, type stock, purchases as demoPurchases, money, match, orderNumber, states,
} from "@/lib/demo";
import { MAX_PURCHASE, restockPlan } from "@/lib/restock";
import { SalesChart } from "./charts";
import { OrderTable, Status } from "./orders";
import { EmptyState } from "./ui/empty-state";
import type { Navigate } from "./overview";
import { Button } from "./ui/button";
import "./sections.css";

type ViewProps = {
  section: Section;
  selectedId?: number;
  items: Order[];
  show: (o: Order) => void;
  filter: string;
  lowOnly?: boolean;
  go: Navigate;
  date: Date;
  inventory: typeof stock;
  received: number[];
  live?: boolean;
  purchases?: { title: string; product: number; count: number; date: string; status: string }[];
  adjust?: () => void;
  createProduct?: (data: { sku: string; title: string; price: number; min: number; onHand: number }) => Promise<string>;
  createPurchase?: (data: { title: string; product: number; count: number }) => Promise<string>;
  receive: (index: number) => Promise<string>;
  expenses: { title: string; amount: number }[];
  addExpense: (title: string, amount: number) => Promise<string>;
  openTasks: { title: string; text: string; owner: string; ref: number | "purchases" }[];
};

function LineItem({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return <span className="ledger-item">
    <Icon aria-hidden="true" size={18}/><span>{children}</span>
  </span>;
}

function Total({ icon: Icon, label, amount, tone }: {
  icon: LucideIcon;
  label: string;
  amount: number;
  tone?: "ledger-good" | "ledger-low" | "ledger-overdue";
}) {
  const value = money(amount);
  return <div data-long={value.length > 11 || undefined}>
    <dt><Icon aria-hidden="true" size={17}/>{label}</dt>
    <dd className={tone}>{value}</dd>
  </div>;
}

function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(send: () => Promise<string>) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const message = await send();
      setError(message);
      return !message;
    } catch {
      setError("Нет ответа от сервера. Проверьте соединение и список операций перед повтором.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, save };
}

function Entry({ label, submit, onSave, children }: {
  label: string;
  submit: string;
  onSave: (fields: FormData) => Promise<string>;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const { busy, error, setError, save } = useSave();
  if (!editing) return <Button onClick={() => setEditing(true)}><Plus size={17}/>{label}</Button>;
  return <form className="order-form ledger-entry" aria-label={label} aria-busy={busy} onSubmit={async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (await save(() => onSave(data))) setEditing(false);
  }}>
    <fieldset disabled={busy}>{children}</fieldset>
    {error && <p role="alert">{error}</p>}
    <div>
      <Button type="submit" disabled={busy}>{busy ? "Сохраняем…" : submit}</Button>
      <Button type="button" disabled={busy} variant="outline" onClick={() => {
        setEditing(false);
        setError("");
      }}>Отмена</Button>
    </div>
  </form>;
}

function Restock({ inventory, received, purchases, createPurchase }: Required<
  Pick<ViewProps, "inventory" | "received" | "purchases" | "createPurchase">
>) {
  const rows = useMemo(() => restockPlan(inventory, purchases, received), [inventory, purchases, received]);
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState<{product: number; needed: number} | null>(null);
  const editing = selection && rows.some(row => row.product === selection.product && row.needed === selection.needed)
    ? selection.product : null;
  if (selection && editing === null) setSelection(null);
  const [saved, setSaved] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { busy, error, setError, save } = useSave();
  if (!rows.length) return null;
  const missing = rows.filter(row => row.needed > 0).length;

  function closeForm() {
    setSelection(null);
    setError("");
    requestAnimationFrame(() => (trigger.current?.isConnected ? trigger.current : toggle.current)?.focus());
  }

  return <section className="restock" aria-label="Пополнение запаса">
    <button className="restock-toggle" ref={toggle} aria-label="Что докупить"
      aria-controls="restock-list" aria-expanded={expanded} disabled={busy}
      onClick={() => setExpanded(!expanded)}>
      <PackagePlus size={19}/><strong>Что докупить</strong>
      <small>{missing ? "Позиций для закупки · " + missing : "Всё нужное уже в пути"}</small>
      <ChevronDown size={18}/>
    </button>
    <div id="restock-list" hidden={!expanded}>
      <p className="ledger-hint">По всему складу. Из минимального запаса вычитаем свободный остаток и товары в пути.</p>
      {saved && <Notice text={saved}/>}
      {rows.map(({ product, available, inTransit, needed, quantity }) => {
        const p = inventory[product];
        const active = editing === product;
        return <div key={p.sku} className="restock-item">
          <div className="restock-line">
            <div><strong>{p.title}</strong><small>{p.sku}</small></div>
            <div className="restock-counts">
              <span>Минимум {p.min} шт.</span><span>Доступно {available} шт.</span><span>В пути {inTransit} шт.</span>
            </div>
            {needed ? <>
              <strong className="ledger-low"><CircleAlert aria-hidden="true" size={16}/>Докупить {needed} шт.</strong>
              <Button variant="outline" aria-expanded={active} disabled={busy || (editing !== null && !active)}
                onClick={event => {
                  if (active) return closeForm();
                  trigger.current = event.currentTarget;
                  setSaved("");
                  setSelection({product, needed});
                }}>Оформить закупку</Button>
            </> : <strong className="ledger-good"><CheckCircle2 aria-hidden="true" size={16}/>Поставки хватит</strong>}
          </div>
          {active && <form className="order-form ledger-entry" aria-label={"Закупка товара " + p.title}
            aria-busy={busy} onSubmit={async event => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const title = String(fields.get("title")).trim();
              const count = Number(fields.get("count"));
              if (!title) return setError("Укажите имя поставщика или название организации.");
              if (!Number.isInteger(count) || count < 1 || count > MAX_PURCHASE)
                return setError("Укажите целое количество от 1 до 99 999 штук.");
              if (await save(() => createPurchase({ product, title, count }))) {
                setSaved("Закупка сохранена · " + p.title + " · " + count + " шт.");
                closeForm();
              }
            }}>
            <strong>Закупка · {p.title} · {p.sku}</strong>
            <fieldset disabled={busy}>
              <label>Поставщик<input name="title" autoFocus placeholder="Имя или организация" maxLength={120} required/></label>
              <label>Количество, шт.<input name="count" type="number" inputMode="numeric"
                min={1} max={MAX_PURCHASE} defaultValue={quantity} required/></label>
              <p>{needed > MAX_PURCHASE && "Разбейте закупку на партии до 99 999 шт. "}
                Количество можно изменить. После сохранения подтвердите приёмку в «Закупках», когда товар поступит.</p>
            </fieldset>
            {error && <p role="alert">{error}</p>}
            <div>
              <Button type="submit" disabled={busy}>{busy ? "Сохраняем…" : "Сохранить закупку"}</Button>
              <Button type="button" disabled={busy} variant="outline" onClick={closeForm}>Отмена</Button>
            </div>
          </form>}
        </div>;
      })}
    </div>
  </section>;
}

function Inventory({ filter: initial, lowOnly = false, inventory, live, createProduct, adjust, purchases, received, createPurchase }: ViewProps) {
  const [query, setQuery] = useState(initial);
  const [low, setLow] = useState(lowOnly);
  const [saved, setSaved] = useState("");
  const items = inventory.filter(p => (!low || p.onHand - p.reserved < p.min) && match(query, p.sku, p.title));
  return <section className="card ledger-stock">
    <div className="table-heading">
      <h2>Остатки</h2>
      {inventory.length > 0 && <div className="filters" role="group" aria-label="Фильтры остатков">
        <label className="order-filter">
          <Search size={16} aria-hidden="true"/>
          <input aria-label="Поиск товаров" placeholder="Название или артикул" value={query} onChange={e => setQuery(e.target.value)}/>
        </label>
        <label className="ledger-filter"><input type="checkbox" checked={low} onChange={e => setLow(e.target.checked)}/>Ниже минимума</label>
      </div>}
      {adjust && !!inventory.length && <Button variant="outline" onClick={adjust}><SlidersHorizontal aria-hidden="true" size={16}/>Исправить остаток</Button>}
      {live && createProduct && <Entry label="Добавить товар" submit="Сохранить товар" onSave={async fields => {
        const title = String(fields.get("title")).trim();
        const sku = String(fields.get("sku")).trim();
        if (!title || !sku) return "Заполните название и артикул товара.";
        const message = await createProduct({ title, sku, price: Number(fields.get("price")),
          min: Number(fields.get("min")), onHand: Number(fields.get("onHand")) });
        if (!message) {
          setQuery("");
          setLow(false);
          setSaved("Добавлен товар «" + title + "»");
        }
        return message;
      }}>
        <label>Название товара<input name="title" placeholder="Например, коробка 40 × 30" autoFocus maxLength={120} required/></label>
        <label>Артикул<input name="sku" placeholder="Например, КР-40" maxLength={64} required/></label>
        <label>Цена продажи, ₽<input name="price" type="number" min={1} max={999999999} required/></label>
        <label>Сейчас на складе, шт.<input name="onHand" type="number" min={0} max={999999999} defaultValue={0} required/></label>
        <label>Минимальный запас, шт.<input name="min" type="number" min={0} max={999999999} defaultValue={0} required/></label>
        <p>Если свободный остаток станет ниже минимума, в списке «Что докупить» появится подсказка о количестве.</p>
      </Entry>}
    </div>
    {saved && <Notice text={saved}/>}
    {live && createPurchase && purchases && <Restock inventory={inventory} received={received}
      purchases={purchases} createPurchase={createPurchase}/>}
    {!inventory.length ? <EmptyState kind="stock" title="На складе пока нет товаров" description="Добавьте товар и укажите, сколько штук уже есть на складе."/> :
      !items.length ? low && !query ? <Notice text="У всех товаров достаточно запаса."/> :
      <EmptyState kind="search" title="Ничего не найдено" description="Проверьте артикул, название или фильтр остатков."/> :
      <div className="divide-y divide-line">{items.map(p => {
        const available = p.onHand - p.reserved;
        const belowMinimum = available < p.min;
        return <div className="data-row ledger-product" key={p.sku}>
          <LineItem icon={Box}><strong>{p.title}</strong><small>{p.sku}</small></LineItem>
          <div>
            <span>На складе {p.onHand} · В резерве {p.reserved}</span>
            {live && <small>{money(p.price)} / шт.</small>}
          </div>
          <div className="ledger-balance">
            <strong className={belowMinimum ? "ledger-low" : "ledger-good"}>
              {belowMinimum ? <CircleAlert aria-hidden="true" size={16}/> : <CheckCircle2 aria-hidden="true" size={16}/>}
              Доступно {available} шт.
            </strong>
            <small>Минимум {p.min} шт.</small>
          </div>
        </div>;
      })}</div>}
  </section>;
}

function Notice({ text }: { text: string }) {
  return <p className="ledger-notice" role="status"><CheckCircle2 size={18}/>{text}</p>;
}

function Supplies({ inventory, received, receive, go, live, purchases: supplied, createPurchase }: ViewProps) {
  const purchases = live ? supplied ?? [] : demoPurchases;
  const [pending, setPending] = useState<number | null>(null);
  const { busy, error, setError, save } = useSave();
  return <section className="card divide-y divide-line">
    <div className="table-heading">
      <h2>Поставки на склад</h2>
      {live && createPurchase && inventory.length > 0 && <Entry label="Новая закупка" submit="Сохранить закупку" onSave={fields => {
        const title = String(fields.get("title")).trim();
        if (!title) return Promise.resolve("Укажите поставщика.");
        return createPurchase({ title, product: Number(fields.get("product")), count: Number(fields.get("count")) });
      }}>
        <label>Поставщик<input name="title" placeholder="Имя или организация" autoFocus maxLength={120} required/></label>
        <label>Товар<select name="product" required>
          {inventory.map((p, index) => <option key={p.sku} value={index}>{p.title} · {p.sku}</option>)}
        </select></label>
        <label>Количество, шт.<input name="count" type="number" min={1} max={99999} required/></label>
        <p>После сохранения поставка появится в списке. Остатки изменятся, когда вы подтвердите приёмку.</p>
      </Entry>}
    </div>
    {!inventory.length ? <div className="data-row"><span>Сначала добавьте товар на склад.</span>
      <Button variant="outline" onClick={() => go("stock")}><PackagePlus size={18}/>К товарам</Button>
    </div> : !purchases.length && <EmptyState kind="delivery" title="Поставок пока нет" description="Создайте закупку, когда договоритесь с поставщиком."/>}
    {purchases.map((p, index) => {
      const product = inventory[p.product];
      const done = received.includes(index) || p.status === "Принято";
      return <div key={index}>
        <div className="data-row ledger-supply">
          <LineItem icon={done ? PackageCheck : Truck}>
            <strong>{p.title}</strong><small>{product.title} · {p.count} шт.</small>
            {live && <small>Поставка № {index + 1} · {product.sku}</small>}
          </LineItem>
          {done ? <>
            <span className="ledger-good status shipped" role="status">Принято {p.count} шт.</span>
            <Button variant="link" onClick={() => go("stock", product.sku)}>Проверить остаток <ChevronRight size={16}/></Button>
          </> : <>
            <span>
              <span className={p.status === "В пути" ? "status new" : "status picking"}>{p.status}</span>
              <small>{live ? "Дата заказа" : "Срок поставки"} · {p.date.toLowerCase()}</small>
            </span>
            <Button variant="outline" disabled={busy} aria-expanded={pending === index}
              onClick={() => { setError(""); setPending(pending === index ? null : index); }}>Принять поставку</Button>
          </>}
        </div>
        {!done && pending === index && <div className="ledger-confirm">
          <strong>Получили все {p.count} шт.?</strong>
          {live && <p>{product.title} · {product.sku} · Поставка № {index + 1}</p>}
          <p>На складе будет {(BigInt(product.onHand) + BigInt(p.count)).toString()} шт. Если количество не совпадает, отмените приёмку.</p>
          {error && <p role="alert">{error}</p>}
          <div><Button disabled={busy} onClick={async () => {
            if (await save(() => receive(index))) setPending(null);
          }}>{busy ? "Сохраняем…" : "Подтвердить приёмку"}</Button>
            <Button variant="outline" disabled={busy} onClick={() => setPending(null)}>Отмена</Button></div>
        </div>}
      </div>;
    })}
  </section>;
}

function Spending({ expenses, addExpense }: Pick<ViewProps, "expenses" | "addExpense">) {
  const [editing, setEditing] = useState(false);
  const [preview,setPreview] = useState("");
  const { busy, error, setError, save } = useSave();
  const [saved, setSaved] = useState("");
  return <section className="card divide-y divide-line">
    <div className="table-heading">
      <h2>Расходы</h2>
      {!editing && <Button variant="outline" onClick={() => { setEditing(true); setSaved(""); }}>
        <Plus size={17}/>Добавить расход
      </Button>}
    </div>
    {editing && <form className="order-form ledger-expense" onChange={()=>{setPreview("");setError("");}} aria-busy={busy} noValidate onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      const title = String(fields.get("title")).trim();
      const amount = String(fields.get("amount")).trim();
      if (!title || !/^\d{1,9}$/.test(amount) || Number(amount) < 1) {
        setError(!title ? "Укажите, на что ушли деньги." : "Введите целую сумму от 1 до 999 999 999 ₽.");
        form.querySelector<HTMLInputElement>(!title ? "[name=title]" : "[name=amount]")?.focus();
        return;
      }
      const summary="Записать расход «"+title+"»? Расходы увеличатся на "+money(Number(amount))+".";
      if (preview!==summary) {setPreview(summary);return;}
      if (!await save(() => addExpense(title, Number(amount)))) return;
      setEditing(false);
      setError("");
      setPreview("");
      setSaved("Записан расход на " + money(Number(amount)));
    }}>
      <label>На что потратили<input name="title" placeholder="Например, доставка" autoFocus disabled={busy} maxLength={120} required/></label>
      <label>Сумма, ₽<input name="amount" disabled={busy} inputMode="numeric" placeholder="0" required/></label>
      {preview && <p role="status" className="col-span-full">{preview}</p>}
      <div>
        <Button type="submit" disabled={busy}>{busy ? "Сохраняем…" : preview ? "Подтвердить расход" : "Записать расход"}</Button>
        <Button type="button" disabled={busy} variant="ghost" onClick={() => { setEditing(false); setError(""); setPreview(""); }}>Отмена</Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>}
    {saved && <Notice text={saved}/>}
    {!expenses.length && !editing && <p className="ledger-hint">Здесь можно записать, сколько ушло на доставку, упаковку и другие нужды.</p>}
    {expenses.map((e, i) => <div key={i} className="data-row ledger-spent">
      <LineItem icon={ReceiptText}>{e.title}</LineItem><strong>−{money(e.amount)}</strong>
    </div>)}
  </section>;
}

function Money({ items, show, expenses, addExpense, inventory, selectedId }: ViewProps) {
  const debt = (o: Order) => o.sent * inventory[o.product].price - o.paid;
  const unpaid = items.filter(o => debt(o) > 0);
  const incoming = items.reduce((sum, o) => sum + o.paid, 0);
  const spent = expenses.reduce((sum, e) => sum + e.amount, 0);
  return <>
    <dl className="card ledger-totals">
      <Total icon={ArrowDownLeft} label="Получено от клиентов" amount={incoming} tone="ledger-good"/>
      <Total icon={ArrowUpRight} label="Потрачено" amount={spent}/>
      <Total icon={Wallet} label="Приход минус расходы" amount={incoming - spent} tone={spent > incoming ? "ledger-overdue" : undefined}/>
      <Total icon={HandCoins} label="Нам должны" amount={unpaid.reduce((sum, o) => sum + debt(o), 0)} tone="ledger-low"/>
    </dl>
    <section className="card divide-y divide-line">
      <div className="table-heading"><h2>Кто должен за выданный товар</h2></div>
      {!items.some(o => o.sent) ? <EmptyState kind="money" title="Долгов пока нет" description="После выдачи здесь появятся заказы, за которые ещё не заплатили."/>
        : !unpaid.length && <Notice text="Все выданные товары оплачены."/>}
      {unpaid.map(o => <button key={o.id} className="data-row ledger-debt" data-selected={o.id === selectedId || undefined} onClick={() => show(o)}>
        <LineItem icon={ContactRound}><strong>{o.customer}</strong><small>Заказ {orderNumber(o.id)}</small></LineItem>
        <strong className={o.overdue ? "ledger-overdue" : ""}>{o.overdue && "Просрочено · "}{money(debt(o))}</strong>
        <span className="ledger-action">Принять оплату <ChevronRight size={16}/></span>
      </button>)}
    </section>
    <Spending expenses={expenses} addExpense={addExpense}/>
  </>;
}

function Dispatch({ items, show, inventory, selectedId }: ViewProps) {
  const ready = items.filter(o => o.status === "ready" || o.status === "partial");
  const preparing = items.filter(o => o.status === "new" || o.status === "picking");
  if (!ready.length && !preparing.length) return <section className="card">
    <EmptyState kind="delivery" title="Нет заказов к отгрузке" description="Здесь появятся заказы, которые нужно собрать или выдать."/>
  </section>;
  return <>{[ready, preparing].map((orders, index) =>
    <section key={index} className="card divide-y divide-line">
      <div className="table-heading"><h2>{index ? "Нужно собрать" : "Можно выдать"} · {orders.length}</h2></div>
      {!orders.length && <p className="ledger-hint">{index ? "Все заказы собраны." : "Сейчас нет заказов к выдаче."}</p>}
      {orders.map(o => <button key={o.id} className="data-row ledger-dispatch" data-selected={o.id === selectedId || undefined} onClick={() => show(o)}>
        <LineItem icon={index ? ClipboardList : PackageCheck}>
          <strong>{o.customer}</strong><small>Заказ {orderNumber(o.id)} · {states[o.status]}</small>
        </LineItem>
        <span>{inventory[o.product].title} · {inventory[o.product].sku}<small>Осталось выдать {o.count - o.sent} шт.</small></span>
        <span className="ledger-action">{index ? "Открыть заказ" : "Выдать товар"} <ChevronRight size={16}/></span>
      </button>)}
    </section>)}</>;
}

export function SectionView(props: ViewProps) {
  const { section, items, show, go, date, inventory, openTasks, live, expenses, selectedId } = props;
  if (section === "orders") return items.length ? <OrderTable items={items} inventory={inventory} show={show} selectedId={selectedId}/> :
    <section className="card"><EmptyState kind="orders" title="Заказов пока нет" description={inventory.length?"Нажмите «Новый заказ», чтобы добавить первый.":"Сначала добавьте товар в разделе «Товары и склад»."}/></section>;
  if (section === "stock") return <Inventory {...props}/>;
  if (section === "money") return <Money {...props}/>;
  if (section === "purchases") return <Supplies {...props}/>;
  if (section === "deliveries") return <Dispatch {...props}/>;
  if (section === "reports") {
    const issued = items.filter(o => o.sent);
    const total = issued.reduce((sum, o) => sum + o.sent * inventory[o.product].price, 0);
    const paid = items.reduce((sum, o) => sum + o.paid, 0);
    const spent = expenses.reduce((sum, e) => sum + e.amount, 0);
    return <>
      {live ? <section className="card">
        <div className="table-heading"><h2>Итоги за всё время</h2></div>
        <dl className="ledger-totals">
          <Total icon={PackageCheck} label="Выдано товаров на" amount={total}/>
          <Total icon={ArrowDownLeft} label="Получено от клиентов" amount={paid} tone="ledger-good"/>
          <Total icon={HandCoins} label="Нам должны" amount={total - paid} tone="ledger-low"/>
          <Total icon={ArrowUpRight} label="Расходы" amount={spent}/>
        </dl>
      </section> : <>
        <div className="card data-row ledger-day"><h2>Выдано за день</h2><h2>{money(total)}</h2></div>
        <SalesChart date={date} todayTotal={total}/>
      </>}
      {issued.length ? <OrderTable issuedOnly items={issued} show={show} inventory={inventory} selectedId={selectedId}/> :
        <section className="card"><EmptyState kind="orders" title="Выдач пока нет" description="После первой выдачи здесь появятся заказы клиентов."/></section>}
    </>;
  }
  if (section === "tasks") return <section className="card divide-y divide-line">
    {!openTasks.length && <EmptyState kind="tasks" title="Нет открытых поручений" description="Сейчас на складе нет задач, которые требуют внимания."/>}
    {openTasks.map(({title,text,owner,ref}, i) =>
      <button key={i} className="data-row ledger-link" data-selected={ref === selectedId || undefined} onClick={() => {
        if (ref === "purchases") return go(ref);
        const order = items.find(o => o.id === ref);
        if (order) show(order);
      }}>
        <LineItem icon={ref === "purchases" ? Truck : ClipboardList}><strong>{title}</strong><small>{text}</small></LineItem>
        <span className="ledger-owner">{owner}</span><ChevronRight aria-hidden="true" size={17}/>
      </button>)}
  </section>;
  const documents = section === "documents";
  const placed = items.filter(o => o.status !== "draft");
  return <section className="card divide-y divide-line">
    {!placed.length && <EmptyState kind={documents ? "documents" : "people"}
      title={documents ? "Документов пока нет" : "Нет покупателей"}
      description={documents ? "Можете открыть заказ здесь после подтверждения." : "Подтвердите первый заказ, чтобы увидеть его покупателя."}/>}
    {placed.map(o =>
      <button key={o.id} className="data-row ledger-link" data-selected={o.id === selectedId || undefined} onClick={() => show(o)}>
        <LineItem icon={documents ? FileText : ContactRound}>
          <strong>{documents ? "Заказ клиента " + orderNumber(o.id) : o.customer}</strong>
          <small>{documents ? o.customer : "Заказ " + orderNumber(o.id)}</small>
        </LineItem>
        <Status order={o}/><ChevronRight aria-hidden="true" size={17}/>
      </button>)}
  </section>;
}
