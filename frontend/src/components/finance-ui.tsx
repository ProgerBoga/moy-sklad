import { createContext, useContext, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { orderNumber } from "@/lib/demo";
import { rub, type Book, type Entry, type Right, type report } from "@/lib/finance";
import type { Live } from "./login";
import { Button } from "./ui/button";

export type Side = "buyer" | "supplier";
export type Snapshot = ReturnType<typeof report>;
export type Cash = Book["drafts"][number]["cash"];
export type Panel =
  | { kind: "account" | "party" | "debt" | "package" }
  | { kind: "cash"; draft?: Book["drafts"][number]; doc?: Entry; refund?: Entry }
  | { kind: "toggle"; account: Book["accounts"][number] }
  | { kind: "value"; product: number }
  | { kind: "link"; index: number; side: Side }
  | { kind: "entry" | "allocate" | "adjustDebt" | "return" | "reverse"; entry: Entry }
  | { kind: "list"; title: string; events: Entry[]; hint?: string }
  | { kind: "postDraft"; draft: Book["drafts"][number] };

export const names = {
  customer: "Поступление от покупателя", supplier: "Оплата поставщику",
  income: "Прочее поступление", expense: "Прочая выплата", transfer: "Перевод между счетами",
  customerRefund: "Возврат покупателю", supplierRefund: "Возврат от поставщика",
};
const kinds: Record<string, string> = {
  ...names, opening: "Начальный остаток", debt: "Начальный долг", receipt: "Приёмка",
  shipment: "Отгрузка", return: "Возврат товара", writeoff: "Списание",
  stock: "Оценка запаса", allocate: "Зачёт аванса", reverse: "Отмена операции", adjustDebt: "Корректировка долга",
};
export const labels = {
  account: "Добавить счёт", toggle: "Статус счёта", party: "Добавить контрагента",
  debt: "Начальный долг", value: "Стоимость запаса", link: "Связать документ",
  cash: "Новая операция", allocate: "Зачесть аванс", reverse: "Отменить операцию",
  adjustDebt: "Исправить долг", return: "Вернуть товар", package: "Подготовить пакет",
  postDraft: "Провести черновик",
};
export type FinanceContext = {
  account: Live; book: Book; owner: boolean; can: (right: Right) => boolean;
  from: string; to: string; period: Snapshot; current: Snapshot; before: Snapshot;
  open: (panel: Panel) => void; busy: boolean; setBusy: (busy: boolean) => void;
  saved: (message: string) => void;
};
export const Context = createContext<FinanceContext | null>(null);
export function useFinance() {
  const value = useContext(Context);
  if (!value) throw new Error("Не удалось открыть финансы.");
  return value;
}
export function date(value: string) { return value.slice(0, 10).split("-").reverse().join("."); }
export const stamp = (value: string) => new Date(value).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });
export const shortId = (id: string) => id.slice(0, 8);
export function title(e: Entry) {
  const link = e.order != null ? " · заказ " + orderNumber(e.order)
    : e.purchase != null ? " · закупка № " + (e.purchase + 1) : "";
  return (kinds[e.kind] ?? e.kind) + link;
}
export const partyName = (book: Book, id?: string) => book.parties.find(p => p.id === id)?.name;
export const accountName = (book: Book, id?: string) => book.accounts.find(a => a.id === id)?.name;
export function Parties({side}: {side?: Side}) {
  const {book} = useFinance();
  return book.parties.filter(p => !side || p[side]).map(p =>
    <option key={p.id} value={p.id}>{p.name} · {shortId(p.id)}</option>);
}

export function Header({children, action}: {children: ReactNode; action?: ReactNode}) {
  return <div className="table-heading"><h2>{children}</h2>{action}</div>;
}

export function Stat({name, value, events, hint, note}: {
  name: string; value: number | string | null; events: Entry[]; hint?: string; note?: string;
}) {
  const {open} = useFinance();
  return <button type="button" className="card fin-stat" onClick={() => open({kind:"list", title:name, events, hint})}>
    <span>{name}<ArrowUpRight size={16}/></span>
    <strong>{typeof value === "string" ? value : value === null ? "Нет данных" : rub(value)}</strong>
    {note && <small>{note}</small>}
  </button>;
}

export function Events({items, empty = "Нет операций за выбранный период."}: {items: Entry[]; empty?: string}) {
  const {open, book} = useFinance();
  const [limit, setLimit] = useState(40);
  if (!items.length) return <p className="fin-empty">{empty}</p>;
  return <div className="fin-events">
    {items.slice(-limit).reverse().map(e => {
      const account = [accountName(book,e.account),accountName(book,e.to)].filter(Boolean).join(" → ");
      const detail = [date(e.date),partyName(book,e.party),e.category,account,e.title].filter(Boolean).join(" · ");
      const debt = "debt" in e && typeof e.debt === "number" ? e.debt : null;
      const advance = "available" in e && typeof e.available === "number" ? e.available : null;
      return <button className="data-row" type="button" key={e.id} onClick={() => open({kind:"entry", entry:e})}>
        <span><strong>{title(e)}</strong><small>{detail}</small></span>
        <strong>{rub(debt ?? advance ?? e.amount)}
          {debt !== null ? <small>Долг</small> : advance !== null ? <small>Аванс</small> : null}
        </strong>
        <ChevronRight size={16}/></button>;
    })}
    {items.length > limit && <Button variant="link" onClick={() => setLimit(limit + 40)}>Показать ещё</Button>}
  </div>;
}

export function Field({label, value}: {label: string; value: ReactNode}) {
  return <div className="fin-line"><span>{label}</span><strong>{value}</strong></div>;
}

export function EntryDetails({entry: e}: {entry: Entry}) {
  const {account, book, current, owner, can, open} = useFinance();
  const linked = (row: Entry, id: string) => row.source === id || row.matches?.some(m => m.doc === id || m.payment === id);
  const related = book.events.filter(x => x.id !== e.id && linked(x,e.id));
  const sources = book.events.filter(x => x.id !== e.id && linked(e,x.id));
  const doc = current.docs.find(x => x.id === e.id);
  const payment = current.payments.find(x => x.id === e.id);
  const returned = related.reduce((sum,x) => sum + (x.kind === "return" ? x.count ?? 0 : 0),0);
  const reversed = related.some(x => x.kind === "reverse" && x.source === e.id);
  return <div className="fin-stack">
    <div>
      <Field label="Дата операции" value={date(e.date)}/>
      <Field label="Сумма" value={rub(e.amount)}/>
      {e.party && <Field label="Контрагент" value={partyName(book,e.party) + " · " + shortId(e.party)}/>}
      {e.account && <Field label="Счёт" value={accountName(book,e.account)}/>}
      {e.to && <Field label="Куда" value={accountName(book,e.to)}/>}
      {e.category && <Field label="Категория" value={e.category}/>}
      {e.sku && <Field label="Товар" value={[e.title,e.sku].filter(Boolean).join(" · ")}/>}
      {e.count != null && <Field label="Количество" value={e.count + " шт."}/>}
      {e.price != null && <Field label="Цена за единицу" value={rub(e.price)}/>}
      {e.cost !== undefined && <Field label="Себестоимость" value={e.cost === null ? "Неизвестна" : rub(e.cost)}/>}
      {e.kind === "return" && <Field label="Возврат" value={e.damaged ? "Повреждение и списание" : "На склад"}/>}
      {e.due && <Field label="Оплатить до" value={date(e.due)}/>}
      {doc && <>
        <Field label="С учётом исправлений и возвратов" value={rub(doc.total)}/>
        <Field label="Зачтено оплат" value={rub(doc.paid)}/>
        <Field label="Текущий долг" value={rub(doc.debt)}/>
      </>}
      {payment && <Field label="Свободно сейчас" value={rub(payment.available)}/>}
      {e.comment && <Field label="Комментарий" value={e.comment}/>}
      <Field label="Автор" value={e.actor}/>
      <Field label="Создано, МСК" value={stamp(e.created)}/>
      <small>ID · {e.id}</small>
    </div>
    {!!e.matches?.length && <div><h3>Изменения зачётов</h3>
      {e.matches.map((a,i) => <Field key={i} label={"Платёж " + shortId(a.payment) + " → документ " + shortId(a.doc)} value={rub(a.amount)}/>)}</div>}
    {reversed && <p className="fin-warning">Операция отменена. Ниже сохранена запись об отмене.</p>}
    <div className="fin-actions">
      {can("create") && doc && doc.debt > 0 &&
        <Button onClick={() => open({kind:"cash",doc})}>{doc.side === "buyer" ? "Принять оплату" : "Оплатить поставщику"}</Button>}
      {can("create") && payment && payment.available > 0 && <>
        {can("post") && <Button onClick={() => open({kind:"allocate",entry:e})}>Зачесть аванс</Button>}
        <Button variant="outline" onClick={() => open({kind:"cash",refund:e})}>Вернуть деньги</Button>
      </>}
      {owner && e.kind === "shipment" && (e.count ?? 0) > returned &&
        <Button variant="outline" onClick={() => open({kind:"return",entry:e})}>Вернуть товар</Button>}
      {can("correct") && can("post") && doc &&
        <Button variant="outline" onClick={() => open({kind:"adjustDebt",entry:e})}>Исправить долг</Button>}
      {can("correct") && can("post") && !reversed && (e.kind in names || ["allocate","adjustDebt"].includes(e.kind)) &&
        <Button variant="outline" onClick={() => open({kind:"reverse",entry:e})}>Отменить операцию</Button>}
    </div>
    {!!sources.length && <div><h3>Основание</h3><Events items={sources}/></div>}
    {!!related.length && <div><h3>Связанные записи и исправления</h3><Events items={related}/></div>}
    <small>Текущие остатки приведены на {date(account.data.today)}.</small>
  </div>;
}
