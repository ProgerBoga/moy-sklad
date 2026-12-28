"use client";

import { useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, ArrowLeftRight, BookOpen, ChartNoAxesCombined, FileJson, Landmark, LayoutGrid, Plus, Wallet, X } from "lucide-react";
import { orderNumber } from "@/lib/demo";
import { report, rub, type Book, type Right } from "@/lib/finance";
import type { Live } from "./login";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import {
  Context, date, EntryDetails, Events, Header, labels, Stat, title, useFinance, type Panel,
} from "./finance-ui";
import { FinanceForm } from "./finance-forms";
import { CashJournal, Exchange, Result, Settlements } from "./finance-reports";
import "./finance.css";

const tabs = [
  ["overview","Обзор",LayoutGrid],
  ["cash","Денежные операции",ArrowLeftRight],
  ["party","Взаиморасчёты",BookOpen],
  ["report","Финансовый результат",ChartNoAxesCombined],
  ["exchange","Обмен с бухгалтерией",FileJson],
] as const;
type Page = (typeof tabs)[number][0];
type Props = {account:Live; initial?:"cash"|"party"|"report"|"link"; initialDoc?:string};

function Start({account}: Props) {
  const [confirm,setConfirm] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  async function activate() {
    if (busy) return;
    setBusy(true);
    const failed = await account.send({kind:"finance",entry:{op:"start"}});
    if (failed) setError(failed);
    setBusy(false);
  }
  if (account.user.role !== "owner") return <p>Финансовый учёт пока не включён.</p>;
  return <section className="card fin-start">
    <span className="fin-icon"><Wallet size={25}/></span>
    <div><h2>Начните управленческий учёт</h2>
      <p>Деньги, долги и прибыль будут считаться отдельно с {date(account.data.today)}. Старые документы останутся в истории.</p>
      {confirm && <div className="fin-warning" role="status">
        Вернуться к прежнему режиму нельзя. После включения все платежи и расходы проводятся в «Финансах».
        Введите остатки денег, долги и стоимость товаров на начало учёта. Свяжите открытые документы с контрагентами.
      </div>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="fin-actions">
      {confirm ? <>
        <Button disabled={busy} onClick={activate}>Подтвердить</Button>
        <Button disabled={busy} variant="outline" onClick={() => setConfirm(false)}>Отмена</Button>
      </> : <Button onClick={() => setConfirm(true)}>Начать учёт</Button>}
    </div>
  </section>;
}

function Legacy() {
  const {account:{data},owner,open} = useFinance();
  if (!owner) return null;
  const orders = data.items.filter(o => !o.party && o.sent < o.count);
  const purchases = data.purchases.map((row,index) => ({row,index})).filter(({row,index}) => !row.party && !data.received.includes(index));
  if (!orders.length && !purchases.length) return null;
  return <section className="card">
    <Header>Нужно связать с контрагентами</Header>
    <p className="fin-caption">Укажите сторону сделки и цену для следующих отгрузок и приёмок. Старые суммы останутся без изменений.</p>
    {orders.map(o => <div key={o.id} className="data-row">
      <span>Заказ {orderNumber(o.id)} · {o.customer}<small>{data.inventory[o.product].title}</small></span>
      <Button variant="outline" size="sm" onClick={() => open({kind:"link",side:"buyer",index:o.id})}>Связать</Button>
    </div>)}
    {purchases.map(({row,index}) => <div key={index} className="data-row">
      <span>Закупка № {index + 1} · {row.title}<small>{data.inventory[row.product].title}</small></span>
      <Button variant="outline" size="sm" onClick={() => open({kind:"link",side:"supplier",index})}>Связать</Button>
    </div>)}
  </section>;
}

function Overview() {
  const {book,current,open,owner} = useFinance();
  const buyers = current.docs.filter(d => d.side === "buyer" && d.debt > 0);
  const suppliers = current.docs.filter(d => d.side === "supplier" && d.debt > 0);
  const overdue = current.docs.filter(d => d.overdue);
  const advances = current.payments.filter(e => e.available > 0);
  const received = advances.filter(e => e.side === "buyer");
  const paid = advances.filter(e => e.side === "supplier");
  const unknown = book.stock.some(p => p.count && p.value == null);
  const valuation = unknown ? null : book.stock.reduce((sum,p) => sum+(p.value ?? 0),0);
  const stockEvents = book.events.filter(e => e.sku);
  return <>
    {owner && <div className="fin-actions">
      <Button variant="outline" onClick={() => open({kind:"account"})}><Plus size={16}/>Добавить счёт</Button>
      <Button variant="outline" onClick={() => open({kind:"party"})}><Plus size={16}/>Добавить контрагента</Button>
      <Button variant="outline" onClick={() => open({kind:"debt"})}>Начальный долг</Button>
    </div>}
    {(!book.accounts.length || unknown) && <div className="fin-warning">
      {!book.accounts.length && <p>Добавьте кассу или банковский счёт с начальным остатком.</p>}
      {unknown && <p>Для части товаров неизвестна себестоимость. Укажите подтверждённые суммы в блоке «Запасы».</p>}
    </div>}
    <Legacy/>
    <div className="fin-grid fin-overview">
      <Stat name="Деньги на счетах" value={current.accounts.length ? current.accounts.reduce((s,a) => s+a.balance,0) : null}
        events={book.events.filter(e => e.account)}/>
      <Stat name="Покупатели должны" value={buyers.reduce((s,d) => s+d.debt,0)} events={buyers}/>
      <Stat name="Долг поставщикам" value={suppliers.reduce((s,d) => s+d.debt,0)} events={suppliers}/>
      <Stat name="Всего просрочено" value={overdue.reduce((s,d) => s+d.debt,0)} events={overdue}
        note="По обоим направлениям, без взаимозачёта"/>
      <Stat name="Авансы покупателей" value={received.reduce((s,p) => s+p.available,0)} events={received}/>
      <Stat name="Авансы поставщикам" value={paid.reduce((s,p) => s+p.available,0)} events={paid}/>
    </div>
    <section className="card">
      <Header>Кассы и банковские счета</Header>
      {!current.accounts.length && <EmptyState kind="money" title="Счетов пока нет"/>}
      {current.accounts.map(a => {
        const Icon = a.type === "cash" ? Wallet : Landmark;
        return <div key={a.id} className="data-row fin-row">
          <button className="fin-link" onClick={() => open({kind:"list",title:a.name,events:book.events.filter(e => e.account === a.id || e.to === a.id)})}>
            <Icon size={18}/>{a.name}
            <small>{a.type === "cash" ? "Касса" : "Банк"} · {a.active ? "Активен" : "Закрыт"}</small>
          </button>
          <strong>{rub(a.balance)}</strong>
          {owner && (!a.active || !a.balance) && <Button size="sm" variant="outline" onClick={() => open({kind:"toggle",account:a})}>
            {a.active ? "Закрыть счёт" : "Активировать"}
          </Button>}
        </div>;
      })}
    </section>
    <section className="card">
      <Header action={<Button variant="link" onClick={() => open({kind:"list",title:"Стоимость запасов",events:stockEvents})}>{rub(valuation)}</Button>}>Запасы</Header>
      {!book.stock.length && <p className="fin-empty">На складе пока нет товаров.</p>}
      {book.stock.map((p,product) => <div className="data-row fin-row" key={p.sku}>
        <button className="fin-link" onClick={() => open({kind:"list",title:p.title,events:stockEvents.filter(e => e.sku === p.sku)})}>
          {p.title}<small>{p.sku} · {p.count} шт.</small>
        </button>
        <strong>{rub(p.value)}</strong>
        {owner && p.value == null && p.count > 0 && <Button variant="outline" size="sm" onClick={() => open({kind:"value",product})}>Указать стоимость</Button>}
      </div>)}
    </section>
    <section className="card"><Header>Все учётные события</Header><Events items={book.events} empty="Событий пока нет."/></section>
  </>;
}

function Ledger({account,initial,initialDoc,book}: Props & {book: Book}) {
  const today = account.data.today;
  const [tab,setTab] = useState<Page>(initial === "link" ? "overview" : initial ?? "overview");
  const [from,setFrom] = useState(book.start);
  const [to,setTo] = useState(today);
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const [stack,setStack] = useState<Panel[]>(() => {
    const doc = initialDoc && book.events.find(e => e.id === initialDoc);
    return doc && account.data.financeRights.includes("create") ? [{kind:"cash",doc}] : [];
  });
  const [visible,setVisible] = useState(stack.length > 0);
  const trigger = useRef<HTMLElement|null>(null);
  const panel = stack.at(-1);
  const owner = account.user.role === "owner";
  const can = (right: Right) => account.data.financeRights.includes(right);
  const valid = from >= book.start && from <= to && to <= today;
  const current = useMemo(() => report(book,book.start,today), [book,today]);
  const period = useMemo(() => valid && (from !== book.start || to !== today) ? report(book,from,to) : current,
    [valid,from,to,book,today,current]);
  const before = useMemo(() => {
    const until = from > book.start && valid ? new Date(Date.parse(from)-86400000).toISOString().slice(0,10) : "";
    return report(book,"",until);
  }, [book,valid,from]);
  function open(next: Panel) {
    if (busy) return;
    if (!visible && document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
    setStack(visible ? [...stack,next] : [next]);
    setVisible(true); setNotice("");
  }
  function saved(message:string) {
    setVisible(false); setNotice(message);
  }
  const component = {overview:Overview,cash:CashJournal,party:Settlements,report:Result,exchange:Exchange};
  const PageContent = component[tab];
  return <Context.Provider value={{book,current,period,before,account,from,to,open,can,owner,saved,busy,setBusy}}>
    <div className="finance">
      <div className="fin-tabs" role="group" aria-label="Финансы">
        {tabs.map(([id,label,Icon]) => <button key={id} disabled={busy} aria-pressed={tab === id}
          onClick={() => {setTab(id); setNotice("");}}><Icon size={17}/>{label}</button>)}
      </div>
      <div className="fin-bar">
        {tab !== "overview" && <>
          <label>С<input type="date" min={book.start} max={today} value={from} onChange={e => setFrom(e.target.value)}/></label>
          <label>По<input type="date" min={book.start} max={today} value={to} onChange={e => setTo(e.target.value)}/></label>
          <Button size="sm" variant="link" onClick={() => {setFrom(book.start); setTo(today);}}>Весь период</Button>
        </>}
        <small>{tab === "overview" ? "На "+date(today)+". " : ""}Учёт с {date(book.start)} · МСК · ₽</small>
        {can("create") && tab !== "exchange" && <Button disabled={busy} onClick={() => open({kind:"cash"})}>
          <Plus size={18}/>Новая операция
        </Button>}
      </div>
      {notice && <p role="status" className="fin-note">{notice}</p>}
      {valid || tab === "overview" ? <PageContent/> : <p role="alert">Укажите период от {date(book.start)} до {date(today)}. Начало должно быть не позже конца.</p>}
      <small>Даты операций по Москве. Учёт ведётся в рублях без выделения НДС. Налоговая отчётность не формируется.
        Итоги зависят от полноты начальных данных. Старые операции автоматически не включены.</small>
    </div>
    <Dialog.Root open={visible} onOpenChange={v => {if (!v && !busy) setVisible(false);}}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay"/>
        <Dialog.Content className="sheet finance-sheet" inert={!visible} aria-describedby={undefined}
          onCloseAutoFocus={e => {
            e.preventDefault(); setStack([]);
            const el = trigger.current;
            if (el?.isConnected && el !== document.body) el.focus({preventScroll:true});
            else document.querySelector<HTMLElement>(".finance .fin-tabs [aria-pressed=true]")?.focus({preventScroll:true});
          }}>
          <div className="sheet-head">
            {stack.length > 1 && <Button size="icon" variant="ghost" aria-label="Назад" disabled={busy}
              onClick={() => setStack(stack.slice(0,-1))}><ArrowLeft size={18}/></Button>}
            <Dialog.Title>{panel && (panel.kind === "entry" ? title(panel.entry) : panel.kind === "list" ? panel.title : labels[panel.kind])}</Dialog.Title>
            <Dialog.Close asChild><Button disabled={busy} variant="ghost" size="icon" aria-label="Закрыть"><X size={21}/></Button></Dialog.Close>
          </div>
          {panel && <div key={stack.length} className="fin-stack">
            {panel.kind === "entry" ? <EntryDetails entry={panel.entry}/> :
             panel.kind === "list" ? <>{panel.hint && <p className="fin-note">{panel.hint}</p>}<Events items={panel.events}/></> :
             <FinanceForm panel={panel}/>}
          </div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </Context.Provider>;
}

export function Finance(props: Props) {
  const {finance,financeRights} = props.account.data;
  if (!financeRights?.includes("view")) return null;
  return finance ? <Ledger {...props} book={finance}/> : <Start {...props}/>;
}
