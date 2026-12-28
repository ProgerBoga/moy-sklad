import { useState } from "react";
import { ArrowDownToLine, FileJson, Plus } from "lucide-react";
import { rub, type Entry, type Package } from "@/lib/finance";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import {
  date, Events, Header, names, Parties, partyName, shortId, stamp, Stat, title, useFinance, type Side,
} from "./finance-ui";

export function CashJournal() {
  const {book, period, can, open, from, to, account:live, owner} = useFinance();
  const [account,setAccount] = useState("");
  const [party,setParty] = useState("");
  const [category,setCategory] = useState("");
  const [doc,setDoc] = useState("");
  const accounts = period.accounts.filter(a => !account || a.id === account);
  const rows = book.events.filter(e => e.account && e.date <= to && (!account || e.account === account || e.to === account));
  const opening = rows.filter(e => e.date < from || e.kind === "opening");
  const periodRows = rows.filter(e => e.date >= from);
  const turnover = periodRows.filter(e => e.kind !== "opening" && (account || (e.originalKind ?? e.kind) !== "transfer"));
  const incoming = (e: Entry) => {
    const positive = ["customer","income","supplierRefund"].includes(e.originalKind ?? e.kind) || (account && e.to === account);
    return positive ? e.amount > 0 : e.amount < 0;
  };
  const inflow = turnover.filter(incoming);
  const outflow = turnover.filter(e => !incoming(e));
  const received = inflow.reduce((s,e) => s + Math.abs(e.amount),0);
  const spent = outflow.reduce((s,e) => s + Math.abs(e.amount),0);
  const payments = new Set(book.events.filter(e => e.date <= to).flatMap(e =>
    (e.matches ?? []).filter(m => m.doc === doc).map(m => m.payment)));
  const filtered = periodRows.filter(e => (!category || e.category === category) && (!party || e.party === party)
    && (!doc || payments.has(e.id) || (!!e.source && payments.has(e.source))));
  const categories = [...new Set(book.events.map(e => e.category).filter(Boolean))];
  return <>
    <div className="fin-bar">
      <label>Счёт<select value={account} onChange={event => setAccount(event.target.value)}>
        <option value="">Все счета</option>
        {book.accounts.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}
      </select></label>
      <small>{account ? "Включая внутренние переводы" : "Переводы между своими счетами исключены из общего оборота"}</small>
    </div>
    <div className="fin-grid">
      <Stat name="На начало" value={accounts.reduce((s,a) => s+a.opening,0)} events={opening}/>
      <Stat name="Поступило" value={received} events={inflow}/>
      <Stat name="Выплачено" value={spent} events={outflow}/>
      <Stat name={account ? "Изменение" : "Денежный поток"} value={received-spent} events={turnover}/>
      <Stat name="На конец" value={accounts.reduce((s,a) => s+a.balance,0)} events={rows}/>
    </div>
    {!!book.drafts.length && <section className="card">
      <Header>Черновики · {book.drafts.length}</Header>
      {book.drafts.map(draft => <div key={draft.id} className="data-row fin-row">
        <span><strong>{names[draft.cash.kind]}</strong>
          <small>{date(draft.cash.date)} · {draft.actor} · {partyName(book,draft.cash.party)}</small></span>
        <strong>{rub(draft.cash.amount)}</strong>
        <div className="fin-actions">
          {can("create") && (owner || draft.actorId === live.user.userId) &&
            <Button variant="outline" size="sm" onClick={() => open({kind:"cash",draft})}>Изменить</Button>}
          {can("post") && <Button size="sm" onClick={() => open({kind:"postDraft",draft})}>Провести</Button>}
        </div>
      </div>)}
    </section>}
    <section className="card">
      <Header>Журнал · {filtered.length}</Header>
      <div className="fin-bar fin-filters">
        <label>Категория<select value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">Все категории</option>{categories.map(v => <option key={v}>{v}</option>)}
        </select></label>
        <label>Контрагент<select value={party} onChange={e => {setParty(e.target.value); setDoc("");}}>
          <option value="">Все контрагенты</option><Parties/>
        </select></label>
        <label>Документ<select value={doc} onChange={e => setDoc(e.target.value)}>
          <option value="">Все документы</option>
          {period.docs.filter(d => !party || d.party === party).map(d =>
            <option key={d.id} value={d.id}>{title(d)} · {shortId(d.id)}</option>)}
        </select></label>
      </div>
      {(category || party || doc) && <small className="fin-caption">Фильтры журнала не меняют сводку по счетам.</small>}
      <Events items={filtered} empty="Нет операций с такими условиями."/>
    </section>
  </>;
}

export function Settlements() {
  const {book, period, before, from, to, open, owner, can, account} = useFinance();
  const [side,setSide] = useState<Side>("buyer");
  const [party,setParty] = useState("");
  const [onlyDue,setOnlyDue] = useState(false);
  const selected = book.parties.find(p => p.id === party);
  const own = (e: Entry) => e.side === side && (!party || e.party === party);
  const journal = period.events.filter(own);
  const history = book.events.filter(e => own(e) && e.date <= to);
  const docs = period.docs.filter(own);
  const advances = period.payments.filter(e => own(e) && e.available > 0);
  const initial = history.filter(e => e.date < from || e.kind === "debt");
  const opening = before.docs.filter(own).reduce((s,d) => s + d.debt,0)
    + journal.filter(e => e.kind === "debt").reduce((s,e) => s+e.amount,0);
  const closing = docs.reduce((s,d) => s+d.debt,0);
  const advanceBefore = before.payments.filter(own).reduce((s,p) => s+p.available,0);
  const advanceAfter = advances.reduce((s,p) => s+p.available,0);
  const balanceBefore = opening - advanceBefore;
  const balanceAfter = closing - advanceAfter;
  const direction = side === "buyer" ? "покупатель должен нам" : "мы должны поставщику";
  const current = to === account.data.today;
  const filtered = docs.filter(d => !onlyDue || d.overdue).reverse();
  return <>
    <div className="fin-bar">
      <div className="fin-tabs" role="group" aria-label="Роль контрагента">
        {(["buyer","supplier"] as const).map(s =>
          <button key={s} aria-pressed={side === s} onClick={() => {setSide(s); setParty(""); setOnlyDue(false);}}>
            {s === "buyer" ? "Покупатели" : "Поставщики"}
          </button>)}
      </div>
      <label>Контрагент<select value={party} onChange={e => setParty(e.target.value)}>
        <option value="">Все контрагенты</option><Parties side={side}/>
      </select></label>
      {owner && <div className="fin-actions">
        <Button size="sm" variant="outline" onClick={() => open({kind:"party"})}><Plus size={16}/>Добавить контрагента</Button>
        <Button size="sm" variant="outline" onClick={() => open({kind:"debt"})}>Начальный долг</Button>
      </div>}
    </div>
    {selected && <div className="card fin-pad"><h2>{selected.name}</h2>
      <small>{selected.id}</small>{selected.details && <p>{selected.details}</p>}{selected.contacts && <p>{selected.contacts}</p>}</div>}
    <div className="fin-grid">
      <Stat name="Долг на начало" value={opening} events={initial}/>
      <Stat name="Изменение долга" value={closing-opening} events={journal.filter(e => e.kind !== "debt")}
        hint="Документы увеличивают долг. Зачёты и возвраты товара уменьшают его. Свободные авансы считаются отдельно."/>
      <Stat name="Долг на конец" value={closing} events={history}/>
      <Stat name="Просрочено" value={docs.filter(d => d.overdue).reduce((s,d) => s+d.debt,0)} events={docs.filter(d => d.overdue)}/>
      <Stat name="Свободные авансы" value={advanceAfter} events={advances}/>
    </div>
    {selected && <section className="card fin-pad">
      <h2>Сальдо по роли «{side === "buyer" ? "Покупатель" : "Поставщик"}»</h2>
      <p>Плюс означает, что {direction}. Минус означает превышение авансов над долгом. Зачёт проводится отдельно.</p>
      <div className="fin-grid">
        <Stat name="На начало" value={balanceBefore} events={initial}
          hint={"Долг " + rub(opening) + " за вычетом авансов " + rub(advanceBefore)}/>
        <Stat name="За период" value={balanceAfter - balanceBefore} events={journal.filter(e => e.kind !== "debt")}/>
        <Stat name="На конец" value={balanceAfter} events={history}
          hint={"Долг " + rub(closing) + " за вычетом авансов " + rub(advanceAfter)}/>
      </div>
    </section>}
    <section className="card">
      <Header action={<label className="fin-check"><input type="checkbox" checked={onlyDue} onChange={e => setOnlyDue(e.target.checked)}/>Только просрочка</label>}>
        Документы на {date(to)}
      </Header>
      {!filtered.length && <p className="fin-empty">Подходящих документов нет.</p>}
      {filtered.map(doc => <div className="data-row fin-row" key={doc.id}>
        <button className="fin-link" onClick={() => open({kind:"entry",entry:doc})}>
          {title(doc)} · {partyName(book,doc.party)}
          <small>{date(doc.date)} · {shortId(doc.id)}{doc.due && " · оплатить до " + date(doc.due)}</small>
        </button>
        <span><small>Сумма {rub(doc.total)}</small><small>Зачтено {rub(doc.paid)}</small></span>
        <strong className={doc.overdue ? "fin-red" : undefined}>
          {doc.debt ? rub(doc.debt) : "Погашено"}<small>{doc.overdue ? "Просрочено" : "Долг"}</small>
        </strong>
        {can("create") && current && doc.debt > 0 &&
          <Button size="sm" variant="outline" onClick={() => open({kind:"cash",doc})}>
            {side === "buyer" ? "Принять оплату" : "Оплатить"}
          </Button>}
      </div>)}
    </section>
    {!!advances.length && <section className="card">
      <Header>Авансы и переплаты</Header>
      {advances.map(entry => <div className="data-row fin-row" key={entry.id}>
        <button className="fin-link" onClick={() => open({kind:"entry",entry})}>
          {partyName(book,entry.party)}<small>{date(entry.date)} · {shortId(entry.id)}</small>
        </button>
        <strong>{rub(entry.available)}</strong>
        {can("create") && current && <div className="fin-actions">
          {can("post") && <Button size="sm" variant="outline" onClick={() => open({kind:"allocate",entry})}>Зачесть аванс</Button>}
          <Button size="sm" variant="link" onClick={() => open({kind:"cash",refund:entry})}>Вернуть деньги</Button>
        </div>}
      </div>)}
    </section>}
    <section className="card"><Header>История расчётов за период</Header><Events items={journal}/></section>
  </>;
}

export function Result() {
  const {period:p,open} = useFinance();
  const sales = p.events.filter(e => ["shipment","return"].includes(e.kind));
  const expenses = p.events.filter(e => ["expense","writeoff"].includes(e.originalKind ?? e.kind) || e.damaged);
  const income = p.events.filter(e => (e.originalKind ?? e.kind) === "income");
  const all = p.events.filter(e => ["shipment","return","income","expense","writeoff"].includes(e.originalKind ?? e.kind));
  const rows: [string,string | number | null,Entry[],string][] = [
    ["Выручка",p.revenue,sales,"Стоимость отгрузок за вычетом возвратов"],
    ["Себестоимость продаж",p.cost,sales,"По скользящей средней на дату отгрузки за вычетом возвращённых товаров"],
    ["Валовая прибыль",p.gross,sales,"Выручка минус себестоимость продаж"],
    ["Маржинальность",p.margin == null ? "—" : p.margin.toLocaleString("ru-RU",{maximumFractionDigits:2})+" %",sales,
      "Валовая прибыль ÷ выручка × 100 %. При нулевой выручке не рассчитывается."],
    ["Прочие поступления",p.otherIncome,income,"Доходы вне продаж товаров"],
    ["Расходы периода",p.expenses,expenses,"Прочие выплаты, списания и повреждённые возвраты. Доставку закупки учитывайте отдельной выплатой."],
    ["Управленческий результат",p.result,all,"Валовая прибыль плюс прочие поступления минус расходы периода"],
  ];
  return <>
    {p.result == null && <p className="fin-warning">Не для всех движений известна себестоимость. Недостоверные итоги скрыты.</p>}
    <section className="card">
      <Header>Финансовый результат</Header>
      {rows.map(([name,value,events,hint]) => <button key={name}
        className={"data-row fin-result" + (name === "Управленческий результат" ? " fin-total" : "")}
        onClick={() => open({kind:"list",title:name,events,hint})}>
        <span>{name}<small>{hint}</small></span>
        <strong>{typeof value === "string" ? value : value === null ? "Нет данных" : rub(value)}</strong>
      </button>)}
    </section>
    <section className="card"><Header>Основания расчёта</Header>
      <Events items={all} empty="За этот период нет отгрузок, возвратов, прочих доходов или расходов."/>
    </section>
  </>;
}

const statuses = {prepared:"Подготовлен", exported:"Выгружен", confirmed:"Подтверждён внешней системой", error:"Ошибка"};

export function Exchange() {
  const {account, book, open, busy, setBusy, can} = useFinance();
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  async function download(pkg: Package) {
    if (busy) return;
    setError(""); setNotice(""); setBusy(true);
    try {
      const file = await account.request<object>("finance/packages/"+pkg.id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file,null,2)], {type:"application/json"}));
      const link = document.createElement("a");
      link.href = url; link.download = "warehouse-" + pkg.id + ".json";
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Не удалось сформировать файл.";
      const failure = await account.send({kind:"finance",entry:{op:"failed",source:pkg.id,comment:"Ошибка получения файла"}});
      setError([message,failure].filter(Boolean).join(" ")); setBusy(false); return;
    }
    const failure = await account.send({kind:"finance",entry:{op:"exported",source:pkg.id}});
    if (failure) setError("Скачивание запущено, статус обновить не удалось. " + failure);
    else setNotice("Скачивание запущено. Проверьте файл в загрузках браузера.");
    setBusy(false);
  }
  if (!can("export")) return <section className="card"><EmptyState kind="documents" title="Нет права выгрузки" description="Обратитесь к администратору."/></section>;
  return <section className="card">
    <Header action={<Button disabled={busy} onClick={() => open({kind:"package"})}><Plus size={16}/>Подготовить пакет</Button>}>Пакеты JSON</Header>
    <p className="fin-caption">Выбранные даты относятся к подготовке нового пакета. В историю входят все пакеты.
      Повторно скачивайте тот же файл. Выгрузка не подтверждает приём бухгалтерией. Автоматическая отправка отключена.</p>
    {error && <p className="fin-caption" role="alert">{error}</p>}
    {notice && <p className="fin-caption" role="status">{notice}</p>}
    {!book.packages.length && <EmptyState kind="documents" title="Выгрузок пока нет" description="Подготовьте пакет за выбранный период."/>}
    {book.packages.slice().reverse().map(pkg => <div key={pkg.id} className="fin-package">
      <div className="fin-bar">
        <FileJson size={20}/>
        <span><strong>{date(pkg.from)} — {date(pkg.to)}</strong>
          <small>{stamp(pkg.created)} · {pkg.actor}</small></span>
        <span className={"status " + (pkg.status === "error" ? "picking" : pkg.status === "prepared" ? "draft" : "shipped")}>
          {statuses[pkg.status]}
        </span>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => download(pkg)}>
          <ArrowDownToLine size={16}/>{pkg.status === "error" ? "Повторить выгрузку" : "Скачать JSON"}
        </Button>
      </div>
      {pkg.error && <p role="alert">{pkg.error}</p>}
      <details>
        <summary>Состав пакета · {pkg.ids.length}</summary>
        <small>ID · {pkg.id}</small>
        {pkg.attempts.map((attempt,index) => <small key={index}>
          {stamp(attempt.created)} · {attempt.actor} · {statuses[attempt.status]} {attempt.error}
        </small>)}
        <Events items={book.events.filter(e => pkg.ids.includes(e.id))}/>
      </details>
    </div>)}
  </section>;
}
