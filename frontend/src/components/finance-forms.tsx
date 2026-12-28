import { useState, type ReactNode } from "react";
import { parseRub, rub, type Allocation, type CashKind, type Entry } from "@/lib/finance";
import { orderNumber } from "@/lib/demo";
import { Button } from "./ui/button";
import { accountName, date, Field, names, Parties, partyName, shortId, title, useFinance, type Cash, type Panel, type Side } from "./finance-ui";

type Preview = {summary: ReactNode; entry: object; physical?: boolean};
function field(data: FormData, name: string) { return String(data.get(name) ?? "").trim(); }
function money(data: FormData, key = "amount", allowZero = false) {
  const value = parseRub(field(data, key));
  if (value === null || (!allowZero && value <= 0))
    throw new Error("Укажите сумму в рублях, например 2500,50. Допустимо до двух знаков после запятой.");
  return value;
}
function inputMoney(amount?: number) {
  if (amount == null) return "";
  return String(Math.trunc(amount / 100)) + (amount % 100 ? "," + String(amount % 100).padStart(2,"0") : "");
}

function Form({children, preview, draft, action}: {
  children?: ReactNode; preview: (fields: FormData, saveDraft: boolean) => Preview;
  draft?: boolean; action?: string;
}) {
  const {account, busy, setBusy, saved, can} = useFinance();
  const [review, setReview] = useState<Preview>();
  const [error, setError] = useState("");
  async function commit(plan: Preview) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const problem = await account.send(plan.physical ? {kind:"return", ...plan.entry} : {kind:"finance",entry:plan.entry});
      if (problem) setError(problem);
      else saved("Изменения сохранены.");
    } finally { setBusy(false); }
  }
  return <form className="order-form fin-form" aria-busy={busy} onSubmit={event => {
    event.preventDefault();
    if (busy || review) return;
    setError("");
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    try {
      const plan = preview(new FormData(event.currentTarget), submitter?.getAttribute("value") === "draft");
      if (action) void commit(plan);
      else setReview(plan);
    } catch (e) { setError(e instanceof Error ? e.message : "Проверьте заполненные поля."); }
  }}>
    <fieldset hidden={!!review} disabled={busy || !!review}>
      {children}
      <div className="fin-actions">
        {(!draft || can("post")) && <Button type="submit">{action ?? "Продолжить"}</Button>}
        {draft && <Button type="submit" value="draft" variant="outline">Сохранить черновик</Button>}
      </div>
    </fieldset>
    {review && <div className="fin-stack" tabIndex={-1} ref={node => {node?.focus();}}>
      <h3>Проверьте перед сохранением</h3>
      <div className="fin-note">{review.summary}</div>
      <div className="fin-actions">
        <Button type="button" disabled={busy} onClick={() => commit(review)}>{busy ? "Сохраняем…" : "Подтвердить"}</Button>
        <Button type="button" disabled={busy} variant="outline" onClick={() => {setReview(undefined); setError("");}}>Изменить</Button>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
  </form>;
}

function Amount({label = "Сумма, ₽", initial, onAmount}: {label?:string; initial?:number; onAmount?:(value:number)=>void}) {
  return <label>{label}<input name="amount" required inputMode="decimal" placeholder="Например, 2500,50"
    defaultValue={inputMoney(initial)} onChange={event => onAmount?.(parseRub(event.target.value) ?? 0)}/></label>;
}
function Note({required = false}: {required?: boolean}) {
  return <label>{required ? "Причина" : "Комментарий"}<input name="comment" maxLength={120} required={required}
    placeholder={required ? "Например, ошибка при вводе" : "Необязательно"}/></label>;
}
function Due() {
  const {account} = useFinance();
  return <label>Оплатить до<input name="due" type="date" defaultValue={account.data.today} required/></label>;
}
function PickParty({side, selected, change}: {side:Side; selected?:string; change?:(v:string)=>void}) {
  const {book, owner, open} = useFinance();
  if (!book.parties.some(p => p[side])) return <div className="fin-warning">
    Сначала добавьте {side === "buyer" ? "покупателя" : "поставщика"}.
    {owner && <Button type="button" size="sm" variant="link" onClick={() => open({kind:"party"})}>Добавить контрагента</Button>}
  </div>;
  return <label>Контрагент<select name="party" required defaultValue={selected || ""}
    onChange={e => change?.(e.target.value)}>
    <option value="">Выберите из списка</option><Parties side={side}/>
  </select></label>;
}

function Allocations({party, side, total, initial, target}: {party:string; side:Side; total:number; initial?:Allocation[]; target?:string}) {
  const {current} = useFinance();
  const [values,setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((initial ?? []).map(a => [a.doc,inputMoney(a.amount)])));
  const docs = current.docs.filter(d => d.party === party && d.side === side && d.debt > 0);
  const value = (d: typeof docs[number]) => values[d.id] ?? (target === d.id && total > 0 ? inputMoney(Math.min(d.debt,total)) : "");
  const rest = total - docs.reduce((sum,d) => sum + (parseRub(value(d)) ?? 0),0);
  return <div className="fin-stack">
    <h3>Распределение по документам</h3>
    {!docs.length && <small>Открытых долгов нет. Платёж останется авансом.</small>}
    {docs.map(doc => <div key={doc.id} className="fin-allocation">
      <label>{title(doc)} · {date(doc.date)} · {shortId(doc.id)}
        <input name={"part-" + doc.id} inputMode="decimal" value={value(doc)}
          placeholder={"Долг " + rub(doc.debt)} onChange={e => setValues({...values,[doc.id]:e.target.value})}/>
      </label>
      <Button type="button" variant="link" size="sm" disabled={rest <= 0}
        onClick={() => setValues({...values,[doc.id]:inputMoney(Math.min(doc.debt, rest + (parseRub(value(doc)) ?? 0)))})}>
        Зачесть</Button>
    </div>)}
    {rest < 0 ? <p role="alert">Распределено больше платежа на {rub(-rest)}</p> :
      <small>Останется авансом {rub(rest)}. Оставьте распределение пустым для аванса на всю сумму.</small>}
  </div>;
}

function readAllocations(data: FormData, docs: (Entry & {debt:number})[], total: number) {
  const allocations = docs.filter(d => field(data,"part-" + d.id)).map(doc => {
    const amount = money(data,"part-" + doc.id,true);
    if (amount > doc.debt) throw new Error(title(doc) + " · доступно не более " + rub(doc.debt));
    return {doc:doc.id,amount};
  }).filter(a => a.amount > 0);
  if (allocations.reduce((sum,a) => sum + a.amount,0) > total) throw new Error("Распределено больше доступной суммы.");
  return allocations;
}

function CashPreview({cash}: {cash:Cash}) {
  const {book} = useFinance();
  return <>
    <Field label={names[cash.kind]} value={rub(cash.amount)}/>
    <Field label="Дата" value={date(cash.date)}/>
    <Field label="Счёт" value={accountName(book,cash.account)}/>
    {cash.to && <Field label="Куда" value={accountName(book,cash.to)}/>}
    {cash.party && <Field label="Контрагент" value={partyName(book,cash.party) + " · " + shortId(cash.party)}/>}
    {cash.category && <Field label="Категория" value={cash.category}/>}
    {cash.source && <Field label="Платёж" value={shortId(cash.source)}/>}
    {cash.allocations?.map(a => <Field key={a.doc} label={"Документ " + shortId(a.doc)} value={rub(a.amount)}/>)}
    {["customer","supplier"].includes(cash.kind) && <Field label="В аванс" value={rub(cash.amount - (cash.allocations ?? []).reduce((s,a) => s+a.amount,0))}/>}
    {cash.comment && <small>{cash.comment}</small>}
  </>;
}

function CashForm({draft,doc,refund}: Extract<Panel,{kind:"cash"}>) {
  const {current, account, owner, open} = useFinance();
  const original = draft?.cash;
  const [kind, setKind] = useState<CashKind>(original?.kind ?? (refund ?
    (refund.kind === "supplier" ? "supplierRefund" : "customerRefund") : doc?.side === "supplier" ? "supplier" : "customer"));
  const [party, setParty] = useState(original?.party ?? doc?.party ?? refund?.party ?? "");
  const debt = current.docs.find(d => d.id === doc?.id)?.debt;
  const initial = original?.amount ?? debt ?? current.payments.find(p => p.id === refund?.id)?.available;
  const [amount, setAmount] = useState(initial ?? 0);
  const side = kind === "customer" || kind === "customerRefund" ? "buyer" : "supplier";
  const payment = kind === "customer" || kind === "supplier";
  const isRefund = kind === "customerRefund" || kind === "supplierRefund";
  const accounts = current.accounts.filter(a => a.active);
  const options = accounts.map(a => <option key={a.id} value={a.id}>{a.name} · {rub(a.balance)}</option>);
  if (!accounts.length) return <div className="fin-stack">
    <p>Для операций нужен активный счёт. {owner ? "Добавьте кассу или банковский счёт." : "Обратитесь к администратору."}</p>
    {owner && <Button onClick={() => open({kind:"account"})}>Добавить счёт</Button>}</div>;
  return <Form draft preview={(data, saveDraft) => {
    const cash: Cash = {kind, account:field(data,"account"),date:account.data.today,amount:money(data),comment:field(data,"comment")};
    if (payment || isRefund) {
      if (!party) throw new Error("Укажите контрагента.");
      cash.party = party;
      if (payment) cash.allocations = readAllocations(data,current.docs,cash.amount);
      else {
        cash.source = field(data,"source");
        const available = current.payments.find(p => p.id === cash.source)?.available;
        if (!available || cash.amount > available) throw new Error("Можно вернуть только свободную часть платежа. Сначала проверьте зачёты.");
      }
    } else if (kind === "transfer") {
      cash.to = field(data,"to");
      if (cash.to === cash.account) throw new Error("Выберите два разных счёта.");
    } else cash.category = field(data,"category");
    return {entry:{op:"cash",...cash,draft:saveDraft,...(draft && {draftId:draft.id})},summary:<>
      <p>{saveDraft ? "Сохранится только черновик." : "Платёж будет записан в учёте. Банк не получит поручения."}</p>
      <CashPreview cash={cash}/></>};
  }}>
    <label>Вид операции<select value={kind} onChange={e => {setKind(e.target.value as CashKind); setParty("");}}>
      {Object.entries(names).map(([v,n]) => <option key={v} value={v}>{n}</option>)}
    </select></label>
    <div className="fin-cols">
      <label>Счёт<select name="account" required defaultValue={original?.account || ""}>
        <option value="">Выберите счёт</option>{options}</select></label>
      <label>Дата, МСК<input type="date" readOnly value={account.data.today}/></label>
    </div>
    {kind === "transfer" && <label>Куда перевести<select name="to" required defaultValue={original?.to || ""}>
      <option value="">Другой счёт</option>{options}</select></label>}
    {(payment || isRefund) && <PickParty key={kind} side={side} selected={party} change={setParty}/>}
    {isRefund && <label>Исходный платёж<select key={party} name="source" required defaultValue={original?.source ?? refund?.id ?? ""}>
      <option value="">Выберите свободный аванс</option>
      {current.payments.filter(p => p.party === party && p.side === side && p.available > 0).map(p =>
        <option key={p.id} value={p.id}>{date(p.date)} · {shortId(p.id)} · {rub(p.available)}</option>)}
    </select><small>Возврат денег не меняет остаток товара.</small></label>}
    {(kind === "income" || kind === "expense") &&
      <label>Категория<input name="category" required defaultValue={original?.category} maxLength={80}
        placeholder={kind === "expense" ? "Например, доставка закупки" : "Например, аренда"}/></label>}
    <Amount initial={initial} onAmount={setAmount}/>
    {payment && party && <Allocations key={kind+party} party={party} side={side} total={amount}
      initial={original?.allocations} target={doc?.id}/>}
    <label>Комментарий<input name="comment" defaultValue={original?.comment} placeholder="Необязательно" maxLength={120}/></label>
  </Form>;
}

function DebtForm() {
  const {book} = useFinance();
  const [side,setSide] = useState<Side>("buyer");
  return <Form preview={data => {
    const party = field(data,"party");
    if (!party) throw new Error("Сначала выберите контрагента.");
    const amount = money(data);
    const due = field(data,"due");
    return {entry:{op:"debt",side,party,amount,due,comment:field(data,"comment")},
      summary:<>{partyName(book,party)} · {side === "buyer" ? "нам должны" : "мы должны"} {rub(amount)} на {date(book.start)}. Срок оплаты до {date(due)}.</>};
  }}>
    <p>Укажите непогашенную сумму на начало {date(book.start)}. Не дублируйте долги из уже проведённых документов.</p>
    <label>Кто должен<select value={side} onChange={event => setSide(event.target.value as Side)}>
      <option value="buyer">Покупатель должен нам</option><option value="supplier">Мы должны поставщику</option>
    </select></label>
    <PickParty key={side} side={side}/><Amount/><Due/><Note/>
  </Form>;
}

function RecordForm({entry:e, kind}: Extract<Panel,{entry:Entry}>) {
  const {current, book} = useFinance();
  const payment = current.payments.find(p => p.id === e.id);
  const doc = current.docs.find(d => d.id === e.id);
  if (kind === "allocate" && payment && payment.party && payment.side) {
    return <Form preview={data => {
      const allocations = readAllocations(data,current.docs,payment.available);
      if (!allocations.length) throw new Error("Укажите сумму зачёта хотя бы для одного документа.");
      return {entry:{op:kind,source:e.id,allocations},summary:<>
        <p>Зачесть по платежу {shortId(e.id)}</p>
        {allocations.map(a => <Field key={a.doc} label={"Документ " + shortId(a.doc)} value={rub(a.amount)}/>)}</>};
    }}>
      <Field label={partyName(book,payment.party) ?? "Свободный аванс"} value={rub(payment.available)}/>
      <Allocations party={payment.party} side={payment.side} total={payment.available}/>
    </Form>;
  }
  if (kind === "return") {
    const left = (e.count ?? 0) - book.events.filter(x => x.kind === "return" && x.source === e.id)
      .reduce((n,x) => n + (x.count ?? 0),0);
    return <Form preview={data => {
      const count = Number(field(data,"count"));
      const damaged = field(data,"condition") === "damaged";
      return {physical:true,entry:{source:e.id,count,damaged,reason:field(data,"comment")},summary:<>
        <Field label={title(e)} value={count + " шт."}/>
        <Field label="Уменьшение выручки" value={e.price == null ? "Не указано" : rub(e.price * count)}/>
        <p>{damaged ? "Повреждённый товар спишется в расходы." : "Годный товар вернётся в доступный остаток."} Деньги возвращаются отдельной операцией.</p></>};
    }}>
      <p>{title(e)} · {e.title} · {e.sku}. Можно вернуть до {left} шт.</p>
      <label>Количество<input type="number" name="count" required min={1} max={left} step={1} inputMode="numeric"/></label>
      <label>Состояние товара<select name="condition">
        <option value="good">Годный · вернуть на склад</option><option value="damaged">Повреждённый · списать</option>
      </select></label><Note required/>
    </Form>;
  }
  if (kind === "adjustDebt" && doc) return <Form preview={data => {
    const amount = (field(data,"direction") === "plus" ? 1 : -1) * money(data);
    if (doc.total + amount < 0) throw new Error("Сумма превышает стоимость документа с учётом исправлений.");
    return {entry:{op:kind,source:e.id,amount,comment:field(data,"comment")},summary:<>
      <Field label={title(doc)} value={rub(amount)}/>
      <Field label="Останется долг" value={rub(Math.max(0,doc.debt + amount))}/>
      <small>Высвободившаяся оплата останется авансом. Склад и выручка не изменятся.</small></>};
  }}>
    <Field label={title(doc)} value={rub(doc.debt)}/>
    <label>Изменение<select name="direction"><option value="minus">Уменьшить долг</option><option value="plus">Увеличить долг</option></select></label>
    <Amount/><Note required/>
  </Form>;
  if (kind !== "reverse") return <p role="alert">Запись изменилась. Сверьте актуальный остаток.</p>;
  return <Form action="Подтвердить" preview={data => ({
    entry:{op:"reverse",source:e.id,comment:field(data,"comment")},summary:null,
  })}>
    <Field label={title(e)} value={rub(e.amount)}/>
    <p>{date(e.date)} · {shortId(e.id)} · {partyName(book,e.party) ?? accountName(book,e.account)}</p>
    <p>Система запишет обратную операцию на {rub(-e.amount)} текущей датой. Исходная запись останется в истории.</p>
    <Note required/>
  </Form>;
}

export function FinanceForm({panel:p}: {panel: Panel}) {
  const {book, account, from, to} = useFinance();
  switch (p.kind) {
    case "cash": return <CashForm {...p}/>;
    case "debt": return <DebtForm/>;
    case "account": return <Form preview={data => {
      const name = field(data,"name"), type = field(data,"type"), amount = money(data,"amount",true);
      return {entry:{op:p.kind,name,type,amount},summary:<>{type === "cash" ? "Касса" : "Банковский счёт"} «{name}» · {rub(amount)} на {date(book.start)}.</>};
    }}>
      <label>Название<input name="name" required maxLength={80} placeholder="Например, основная касса"/></label>
      <label>Тип счёта<select name="type"><option value="cash">Касса</option><option value="bank">Банковский счёт</option></select></label>
      <Amount label="Начальный остаток, ₽" initial={0}/>
      <p>На начало {date(book.start)}. Не добавляйте эту сумму повторно как поступление.</p>
    </Form>;
    case "toggle": return <Form action="Подтвердить" preview={() => ({
      entry:{op:p.kind,account:p.account.id,active:!p.account.active},summary:null,
    })}>
      <p>«{p.account.name}» · {p.account.active ? "Счёт станет недоступен для новых операций. История сохранится." : "Счёт снова будет доступен для новых операций."}</p>
    </Form>;
    case "party": return <Form preview={data => {
      const buyer = data.has("buyer"), supplier = data.has("supplier"), name = field(data,"name");
      if (!buyer && !supplier) throw new Error("Укажите хотя бы одну роль.");
      return {entry:{op:p.kind,name,buyer,supplier,details:field(data,"details"),contacts:field(data,"contacts")},
        summary:<>{name} · {[buyer && "покупатель",supplier && "поставщик"].filter(Boolean).join(" и ")}. Для каждой роли свой расчёт.</>};
    }}>
      <label>Название<input name="name" required placeholder="Компания или имя" maxLength={120}/></label>
      <div className="fin-actions">
        <label><input type="checkbox" name="buyer"/>Покупатель</label>
        <label><input type="checkbox" name="supplier"/>Поставщик</label>
      </div>
      <label>Реквизиты<input name="details" maxLength={240} placeholder="Например, ИНН и адрес"/></label>
      <label>Контакты<input name="contacts" maxLength={120} placeholder="Телефон или почта"/></label>
    </Form>;
    case "value": {
      const item = book.stock[p.product];
      return <Form preview={data => {
        const amount = money(data);
        return {entry:{op:p.kind,product:p.product,amount},summary:<>{item.title} · {item.count} шт. стоят {rub(amount)}. Историческая прибыль не пересчитается.</>};
      }}>
        <p>Укажите подтверждённую стоимость всего остатка по документам. {item.title} · {item.sku} · {item.count} шт.</p>
        <Amount label="Стоимость всего остатка, ₽"/>
      </Form>;
    }
    case "link": {
      const buyer = p.side === "buyer";
      const document = buyer ? "Заказ " + orderNumber(p.index) : "Закупка № " + (p.index + 1);
      const old = buyer ? account.data.items.find(o => o.id === p.index)?.customer : account.data.purchases[p.index]?.title;
      return <Form preview={data => {
        const price = money(data), due = field(data,"due"), party = field(data,"party");
        if (!party) throw new Error("Укажите контрагента.");
        if (buyer && price % 100) throw new Error("Продажи поддерживают цены в целых рублях.");
        return {entry:{op:p.kind,[buyer?"order":"purchase"]:p.index,party,due,price},summary:<>
          {document} · {partyName(book,party)} · {rub(price)} за единицу. Срок оплаты до {date(due)}.</>};
      }}>
        <h3>{document} · {old}</h3>
        <p>Связь действует только для будущих движений. Предыдущий долг вводится отдельно.</p>
        <PickParty side={p.side}/><Amount label={buyer ? "Цена продажи за единицу, ₽" : "Цена закупки за единицу, ₽"}/><Due/>
      </Form>;
    }
    case "package": return <Form action="Подтвердить" preview={() => ({entry:{op:p.kind,from,to},summary:null})}>
      <p>Создать пакет за {date(from)} — {date(to)}? В него войдут только новые версии документов. Данные не отправляются во внешнюю систему.</p>
    </Form>;
    case "postDraft": return <Form action="Подтвердить" preview={() => ({entry:{op:p.kind,source:p.draft.id},summary:null})}>
      <CashPreview cash={p.draft.cash}/><p>Провести этот черновик? Остатки изменятся сразу после сохранения.</p>
    </Form>;
    case "allocate": case "reverse": case "return": case "adjustDebt":
      return <RecordForm {...p}/>;
    default: return null;
  }
}
