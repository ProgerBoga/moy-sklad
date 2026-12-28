"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceNavigation } from "./use-workspace-navigation";
import { Brand } from "./ui/brand";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowDownToLine, Bell, BookOpen, Boxes, ChartNoAxesCombined, ChevronDown, ChevronRight,
  ClipboardCheck, Ellipsis, FileText, Info, LayoutDashboard, Menu, PanelLeft,
  History as HistoryIcon, ListChecks, LogOut, Plus, RefreshCw, Search, ShoppingCart, UserRoundCog, Truck, Users, Wallet, Warehouse, X,
} from "lucide-react";
import { Button } from "./ui/button";
import { Attention, Overview, hasAlerts, type Navigate } from "./overview";
import { Details, Empty, NewOrder, OrderTable } from "./orders";
import { SectionView } from "./sections";
import { Finance } from "./finance";
import { report } from "@/lib/finance";
import { match, orderNumber, sections, stock, type Section, type Order } from "@/lib/demo";

import { replay, remainingTasks, type Operation } from "@/lib/day";

import { Login, type Live } from "./login";
import { Team } from "./team";
import { Guide } from "./guide";
import { Assignments, MyTasks } from "./tasks";
import { Correction, History } from "./history";
import "./work.css";
const storageKey = "warehouse-demo-v1";
const primary = [
  ["today", LayoutDashboard], ["stock", Boxes], ["purchases", ArrowDownToLine],
  ["orders", ShoppingCart], ["money", Wallet],
] as const;
const pinned = [["deliveries", Truck], ["tasks", ClipboardCheck], ["partners", Users]] as const;
const extra = [["documents", FileText], ["reports", ChartNoAxesCombined]] as const;
const titles = { search: "Поиск", profile: "Мой профиль", alerts: "Уведомления",
  team: "Сотрудники", guide: "Как пользоваться", history: "История операций", adjust: "Исправить остаток", assign:"Поручения",
  create: "Новый заказ", menu: "Разделы", demo: "Деморежим" };
type Panel = keyof typeof titles | Order;

function Finder({ items, show, go, inventory }: { inventory: typeof stock; items: Order[]; show: (o: Order) => void; go: Navigate }) {
  const [q,setQ] = useState("");
  const found = items.filter(o => match(q, orderNumber(o.id), o.id, o.customer));
  const products = inventory.filter(p => match(q, p.title, p.sku));
  return <div className="finder">
    <input aria-label="Поиск по складу" placeholder="Номер заказа, клиент или товар" value={q} onChange={e => setQ(e.target.value)}/>
    {!found.length && !products.length && <Empty/>}
    {found.length > 0 && <h3>Заказы</h3>}
    {found.map(o => <button key={o.id} onClick={() => show(o)}>{orderNumber(o.id)} · {o.customer}<ChevronRight size={16}/></button>)}
    {products.length > 0 && <h3>Товары</h3>}
    {products.map(p => <button key={p.sku} onClick={() => go("stock",p.sku)}>{p.title} · {p.sku}<ChevronRight size={16}/></button>)}
  </div>;
}

type PageProps = {section: Section; day: string};
export function Workspace(props: PageProps) {
  return process.env.NEXT_PUBLIC_SKLAD_DEMO !== "1" || process.env.NEXT_PUBLIC_SKLAD_LIVE === "1"
    ? <Login<PageProps> page={props} screen={WorkspaceBody}/>
    : <WorkspaceBody {...props}/>;
}

function Updates({account}:{account:Live}) {
  if (!account.notice) return null;
  return <div className="update-bar" role="status">{account.notice}
    <Button size="sm" variant="outline" onClick={()=>location.reload()}><RefreshCw size={16}/>Обновить</Button>
  </div>;
}

function Employee({account, section}:{account:Live; section:Section}) {
  const { page, go, main, leaving } = useWorkspaceNavigation(section, useCallback(() => {}, []));
  const canView = account.data.financeRights?.includes("view") && !!account.data.finance;
  const showFinance = canView && page.section === "money";
  return <div className="worker-shell">
    <header><Brand/><strong>{account.user.displayName}<small>Сотрудник</small></strong>
      <Button variant="outline" onClick={account.logout}><LogOut size={17}/>Выйти</Button>
    </header>
    <main id="workspace" tabIndex={-1} ref={main} key={page.section}
      inert={leaving} data-exiting={leaving || undefined} data-motion={page.motion} data-section={page.section}>
      <div className="heading"><h1>{showFinance ? "Финансы" : "Мои поручения"}</h1>
        {canView && <Button onClick={()=>go(showFinance ? "tasks" : "money")}>
          {showFinance ? "Мои поручения" : "Финансы"}
        </Button>}
        <Button variant="outline" onClick={()=>location.reload()}><RefreshCw size={16}/>Обновить список</Button>
      </div>
      <div className="view">
        <Updates account={account}/>
        {showFinance ? <Finance account={account}/> : <MyTasks account={account}/>}
        <Dialog.Root>
          <Dialog.Trigger asChild><Button variant="link"><BookOpen size={18}/>Как пользоваться</Button></Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="overlay"/>
            <Dialog.Content className="sheet" aria-describedby={undefined}>
              <div className="sheet-head"><Dialog.Title>Как пользоваться</Dialog.Title>
                <Dialog.Close asChild><Button variant="ghost" size="icon" aria-label="Закрыть"><X size={21}/></Button></Dialog.Close>
              </div>
              <Guide worker/>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </main>
  </div>;
}

function WorkspaceBody(props:PageProps & {account?:Live}) {
  return props.account?.user.role==="worker"?<Employee account={props.account} section={props.section}/>:<Dashboard {...props}/>;
}

function Dashboard({section, day, account}:PageProps & {account?:Live}) {
  const live = !!account;
  const name = account?.user.displayName ?? "Алексей Смирнов";
  // Radix keeps the portal mounted through the exit. Keep the same title, side and form too.
  const [sheet, setSheet] = useState<{ panel: Panel; open: boolean } | null>(null);
  const panel = sheet?.panel;
  const closePanel = useCallback(() => {
    setSheet(current => current?.open ? { ...current, open: false } : current);
  }, []);
  const trigger = useRef<HTMLElement | null>(null);
  const closeForNavigation = useCallback(() => {
    trigger.current = null;
    closePanel();
  }, [closePanel]);
  const { active, page, main, go, skip, leaving } = useWorkspaceNavigation(section, closeForNavigation);
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState(extra.some(([id]) => id === active));
  const [drafts,setDrafts] = useState<Order[]>([]);
  const [seen,setSeen] = useState("");
  const [log, setLog] = useState<Operation[]>([]);
  const [warning, setWarning] = useState("");
  const [reset, setReset] = useState(false);
  const demo = useMemo(() => live ? null : replay(log), [log,live]);
  const { inventory, items: saved, received, expenses } = account?.data ?? demo!;
  const book = account?.data.finance;
  const today = account?.data.today;
  const finance = useMemo(() => book && today ? {
    book, today, totals: report(book, book.start, today),
  } : undefined, [book, today]);
  const labels = live ? {...sections, money: "Финансы"} : sections;
  const items = [...drafts, ...saved];
  const openTasks = live ? [] : remainingTasks(saved, received);
  const alertKey = JSON.stringify([inventory.filter(p => p.onHand-p.reserved < p.min).map(p => [p.sku,p.onHand-p.reserved]),
    finance?.totals.docs.filter(doc => doc.overdue).map(doc => [doc.id,doc.debt])]);
  const summary = { live, items, inventory, received, finance, taskCount: openTasks.length,
    expense: expenses.reduce((sum, e) => sum + e.amount, 0) };
  // A deleted draft disappears from the list before the panel has finished closing.
  const selected = typeof panel === "object"
    ? items.find(o => o.id === panel.id) ?? (sheet?.open ? null : panel)
    : null;

  useEffect(() => {
    if (live) return;
    const restoreDay = () => {
      try {
        const history = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
        if (!Array.isArray(history)) throw new Error();
        replay(history);
        setLog(history);
      } catch {
        setWarning("Не удалось восстановить учебный день. Открыты исходные примеры.");
      }
    };
    restoreDay();
  }, [live]);

  function saveDay(next: Operation[]) {
    setLog(next);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(next));
      setWarning("");
    } catch {
      setWarning("Браузер запретил сохранение. При обновлении изменения могут исчезнуть.");
    }
  }

  async function record(operation: Operation) {
    if (account) {
      switch (operation.kind) {
        case "reserve": case "pick": case "ready":
          return account.send({kind:operation.kind,id:operation.id});
        default: return account.send(operation);
      }
    }
    const next = [...log, operation];
    try {
      replay(next);
      saveDay(next);
      if (operation.kind === "reserve") setDrafts(drafts.filter(o => o.id !== operation.id));
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : "Проверьте данные.";
    }
  }
  const date = live ? new Date() : new Date(day);
  function open(p: Panel) {
    if (!sheet?.open && document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
    setReset(false); setSheet({ panel: p, open: true });
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "k" || e.code === "KeyK")) {
        e.preventDefault();
        if (document.querySelector('[role="dialog"]')) return;
        if (document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
        setSheet({ panel: "search", open: true });
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  function navLink([to,Icon]: readonly [Section, typeof Boxes]) {
    return <a key={to} href={to === "today" ? "/" : "/" + to} title={labels[to]} aria-label={labels[to]}
      onClick={e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault(); go(to);
      }} aria-current={active === to ? "page" : undefined}>
      <Icon/><span>{labels[to]}</span>{to === "tasks" && openTasks.length > 0 && <b>{openTasks.length}</b>}
    </a>;
  }
  function tool(id:"team"|"guide"|"assign"|"history"|"adjust",Icon:typeof Boxes) {
    return <button aria-label={titles[id]} title={titles[id]} onClick={()=>open(id)}><Icon/><span>{titles[id]}</span></button>;
  }
  const nav = <nav aria-label="Разделы">
    <h3>Основное</h3>
    {primary.map(navLink)}
    <button className="more" aria-expanded={expanded} onClick={() => {
      if (compact) setCompact(false);
      setExpanded(!expanded);
    }} aria-label="Ещё" title="Ещё"><Ellipsis/><span>Ещё</span><ChevronDown/></button>
    {expanded && extra.map(navLink)}
    {live && expanded && tool("adjust",ListChecks)}
    <hr/><h3>Быстрый доступ</h3>
    {pinned.filter(([id]) => !live || id !== "tasks").map(navLink)}
    {live && <>
      {tool("assign",ClipboardCheck)}
      {tool("history",HistoryIcon)}
      <hr/><h3>Управление</h3>
      {tool("team",UserRoundCog)}
      {tool("guide",BookOpen)}
    </>}
  </nav>;
  const show = (o: Order) => open(o);
  return <div className={compact ? "shell compact" : "shell"}>
    <a className="skip" href="#workspace" onClick={skip}>К содержимому</a>
    <aside className="rail">
      <Brand/>
      {nav}
      {!live && <div className="rail-bottom">

        <button className="demo-link" aria-label="Демо-данные" onClick={() => open("demo")} title="О деморежиме">
          <span className="demo-dot"/><span>Демо-данные</span><Info size={15}/>
        </button>
      </div>}
    </aside>
    <div className="body">
      <header className="top">
        <Button size="icon" variant="ghost" className="toggle" aria-expanded={!compact} aria-label="Свернуть или развернуть меню" onClick={() => setCompact(!compact)}><PanelLeft size={20}/></Button>
        <Button size="icon" variant="ghost" className="mobile-menu" aria-label="Открыть меню" onClick={() => open("menu")}><Menu size={23}/></Button>
        <div className="location"><Warehouse size={19}/>Основной склад</div>
        {!live && <button className="demo-badge" onClick={()=>open("demo")}>Деморежим</button>}
        <button className="global-search" aria-label="Поиск" aria-keyshortcuts="Control+k Meta+k" onClick={() => open("search")}><Search size={18}/><span>Поиск по складу</span><kbd>Ctrl K</kbd></button>
        <Button className="bell" variant="ghost" size="icon" aria-label="Уведомления" onClick={() => { setSeen(alertKey); open("alerts"); }}>
          <Bell size={21}/>{seen !== alertKey && hasAlerts(summary) && <i/>}
        </Button>
        <button className="profile" aria-label="Мой профиль" onClick={() => open("profile")}>
          <span className="avatar" aria-hidden="true">{name.split(" ").slice(0,2).map(s => s[0]).join("").toUpperCase()}</span><span><strong>{name}</strong><small>{live?"Администратор":"Владелец"}</small></span><ChevronDown size={16}/>
        </button>
        {account && <Button className="exit" variant="outline" onClick={account.logout}><LogOut size={16}/>Выйти</Button>}
      </header>
      <main id="workspace" tabIndex={-1} ref={main} key={page.section}
        inert={leaving} data-exiting={leaving || undefined} data-motion={page.motion} data-section={page.section}>
        {page.section !== "today" && <div className="heading">
          <div className="title"><h1>{labels[page.section]}</h1>
          </div>
          {inventory.length ? <Button className="new-order" onClick={() => open("create")}>
            <Plus size={18}/>Новый заказ
          </Button> : page.section !== "stock" &&
            <Button className="new-order" onClick={() => go("stock")}><Boxes size={18}/>К товарам</Button>}
        </div>}
        {account && <Updates account={account}/>}
        {warning && <p role="alert" className="note">{warning}</p>}<div className="view">
          {page.section === "today" ? <>
            <Overview {...summary} go={go} date={date} createOrder={()=>open("create")}/>
            {items.length > 0 && <OrderTable finance={finance} selectedId={selected?.id} inventory={inventory} items={items} show={show} more={() => go("orders")}/>}
          </> : account && page.section==="tasks" ? <section className="card task-card">
            <Assignments account={account} team={()=>open("team")}/>
          </section> : <SectionView selectedId={selected?.id} inventory={inventory} live={live} account={account} finance={finance} purchases={account?.data.purchases}
            adjust={account && (()=>open("adjust"))}
            createProduct={account && (data => account.send({kind:"product", ...data}))}
            createPurchase={account && (data => account.send({kind:"purchase", ...data}))} received={received} expenses={expenses} openTasks={openTasks}
            receive={(index,count) => account && count !== undefined
              ? account.send({ kind: "receive", index, count }) : record({ kind: "receive", index })}
            addExpense={(title, amount) => record({ kind: "expense", title, amount })} key={page.revision} section={page.section} items={items} show={show} filter={page.filter} lowOnly={page.lowOnly} go={go} date={date}/>}
        </div>
      </main>
    </div>
    <Dialog.Root open={!!sheet?.open} onOpenChange={v => { if (!v) closePanel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay"/>
        <Dialog.Content className={panel === "menu" ? "sheet menu-sheet" : "sheet"} aria-describedby={undefined} inert={!sheet?.open}
          onOpenAutoFocus={e => {
            const input = document.querySelector<HTMLElement>(".sheet input:enabled, .sheet select:enabled");
            if (input) { e.preventDefault(); input.focus(); }
          }}
          onCloseAutoFocus={e => {
            e.preventDefault();
            setSheet(current => current?.open ? current : null);
            const target = trigger.current;
            if (!target) return; // Navigation moves focus to the new workspace.
            if (target.isConnected && target !== document.body && target.getClientRects().length) target.focus({preventScroll:true});
            else document.querySelector<HTMLElement>(".global-search")?.focus({preventScroll:true});
          }}>
          <div className="sheet-head">
            <Dialog.Title>{panel && (typeof panel === "object" ? "Заказ " + orderNumber(panel.id) : titles[panel])}</Dialog.Title>
            <Dialog.Close asChild><Button variant="ghost" size="icon" aria-label="Закрыть"><X size={21}/></Button></Dialog.Close>
          </div>
          {panel === "menu" && nav}
          {account && panel==="team" && <Team account={account}/>}
          {account && panel==="assign" && <Assignments account={account} team={()=>open("team")}/>}
          {account && panel==="history" && <History account={account}/>}
          {account && panel==="adjust" && <Correction account={account}/>}
          {panel==="guide" && <Guide/>}
          {panel === "search" && <Finder inventory={inventory} items={items} show={show} go={go}/>}
          {panel === "alerts" && <Attention {...summary} go={go}/>}
          {panel === "create" && <NewOrder inventory={inventory} live={live} finance={finance} go={go}
            id={Math.max(0,...items.map(o => o.id)) + 1} save={async o => {
            if (account) return account.send({kind:"draft",customer:o.customer,product:o.product,count:o.count,
              ...(o.party && {party:o.party,due:o.due})},
              result => show(result.items[0]));
            setDrafts([o,...drafts]); show(o); return "";
          }}/>}
          {selected && <Details inventory={inventory} live={live} key={selected.id} order={selected} finance={finance} go={go}
            available={inventory[selected.product].onHand - inventory[selected.product].reserved}
            act={(kind, amount) => kind === "reserve"
              ? record({ kind, amount, id: selected.id, product: selected.product, customer: selected.customer })
              : record({ kind, amount, id: selected.id })}
            remove={async () => {
            if (account) return account.send({kind:"delete",id:selected.id}, closePanel);
            setDrafts(drafts.filter(o => o.id !== selected.id)); closePanel(); return "";
          }}/>}
          {panel === "profile" && <div className="details"><h2>{name}</h2><p>{live?"Администратор":"Владелец"} · Основной склад</p>{account && <Button variant="outline" onClick={account.logout}>Выйти</Button>}</div>}
          {!live && (panel === "demo" || panel === "profile" || panel === "menu") &&
            <p className="note">Учебный склад. Используйте вымышленные данные. Подтверждённые действия сохраняются в этой вкладке до её закрытия. Черновики исчезают при обновлении страницы.</p>}
          {!live && (panel === "demo" || panel === "profile" || panel === "menu") && <div className="details">
            {reset ? <>
              <p>Вернуть исходные примеры? Все ваши учебные операции и черновики в этой вкладке исчезнут.</p>
              <Button onClick={() => { saveDay([]); setDrafts([]); setSeen(""); go("today"); }}>Вернуть исходные примеры</Button>
              <Button variant="outline" onClick={() => setReset(false)}>Отмена</Button>
            </> : <Button variant="outline" onClick={() => setReset(true)}>Начать учебный день заново</Button>}
          </div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </div>;
}
