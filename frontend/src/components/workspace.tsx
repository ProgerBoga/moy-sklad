"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Image from "next/image";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowDownToLine, Bell, Boxes, ChartNoAxesCombined, ChevronDown, ChevronRight,
  ClipboardCheck, Ellipsis, FileText, Info, LayoutDashboard, Menu, PanelLeft,
  Plus, Search, ShoppingCart, Truck, Users, Wallet, Warehouse, X,
} from "lucide-react";
import { Button } from "./ui/button";
import { Attention, Overview, type Navigate } from "./overview";
import { Details, Empty, NewOrder, OrderTable } from "./orders";
import { SectionView } from "./sections";
import { match, orderNumber, orders, sections, stock, type Section, type Order } from "@/lib/demo";

const primary = [
  ["today", LayoutDashboard], ["stock", Boxes], ["purchases", ArrowDownToLine],
  ["orders", ShoppingCart], ["money", Wallet],
] as const;
const pinned = [["deliveries", Truck], ["tasks", ClipboardCheck], ["partners", Users]] as const;
const extra = [["documents", FileText], ["reports", ChartNoAxesCombined]] as const;
const titles = { search: "Поиск", profile: "Мой профиль", alerts: "Уведомления",
  create: "Новый заказ", menu: "Разделы", demo: "Деморежим" };
type Panel = keyof typeof titles | Order;

function Finder({ items, show, go }: { items: Order[]; show: (o: Order) => void; go: Navigate }) {
  const [q,setQ] = useState("");
  const found = items.filter(o => match(q, orderNumber(o.id), o.id, o.customer));
  const products = stock.filter(p => match(q, p.title, p.sku));
  return <div className="finder">
    <input aria-label="Поиск по складу" placeholder="Номер заказа, клиент или товар" value={q} onChange={e => setQ(e.target.value)}/>
    {!found.length && !products.length && <Empty/>}
    {found.length > 0 && <h3>Заказы</h3>}
    {found.map(o => <button key={o.id} onClick={() => show(o)}>{orderNumber(o.id)} · {o.customer}<ChevronRight size={16}/></button>)}
    {products.length > 0 && <h3>Товары</h3>}
    {products.map(p => <button key={p.sku} onClick={() => go("stock",p.sku)}>{p.title} · {p.sku}<ChevronRight size={16}/></button>)}
  </div>;
}

export function Workspace({ section, day }: { section: Section; day: string }) {
  const path = usePathname();
  const key = path.slice(1).replace(/\/$/, "") || "today";
  const active = Object.hasOwn(sections, key) ? key as Section : section;
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState(extra.some(([id]) => id === active));
  const [panel,setPanel] = useState<Panel | null>(null);
  const [drafts,setDrafts] = useState<Order[]>([]);
  const [selection,setSelection] = useState({ filter: "", revision: 0 });
  const [seen,setSeen] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const items = [...drafts, ...orders];
  const date = new Date(day);
  function open(p: Panel) {
    if (!panel && document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
    setPanel(p);
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (document.activeElement instanceof HTMLElement && !document.querySelector('[role="dialog"]'))
          trigger.current = document.activeElement;
        setPanel(current => current ?? "search");
      }
    }
    const restore = () => {
      setPanel(null);
      setSelection(prev => ({ filter: "", revision: prev.revision + 1 }));
    };
    window.addEventListener("keydown", shortcut);
    window.addEventListener("popstate", restore);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("popstate", restore);
    };
  }, []);
  const go: Navigate = (to, q = "") => {
    if (active !== to) window.history.pushState(null, "", to === "today" ? "/" : "/" + to);
    // Reopen the result even if the user manually changed the same stock filter.
    setSelection(prev => ({ filter: q, revision: prev.revision + 1 }));
    setPanel(null);
    window.scrollTo(0,0);
  };
  function navLink([to,Icon]: readonly [Section, typeof Boxes]) {
    return <a key={to} href={to === "today" ? "/" : "/" + to} title={sections[to]}
      onClick={e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault(); go(to);
      }} aria-current={active === to ? "page" : undefined}>
      <Icon/><span>{sections[to]}</span>{to === "tasks" && <b>3</b>}
    </a>;
  }
  const nav = <nav aria-label="Разделы">
    {primary.map(navLink)}
    <button className="more" aria-expanded={expanded} onClick={() => {
      if (compact) setCompact(false);
      setExpanded(!expanded);
    }} title="Ещё"><Ellipsis/><span>Ещё</span><ChevronDown/></button>
    {expanded && extra.map(navLink)}
    <hr/><h3>Быстрый доступ</h3>
    {pinned.map(navLink)}
  </nav>;
  const show = (o: Order) => open(o);
  return <div className={compact ? "shell compact" : "shell"}>
    <aside className="rail">
      <div className="brand"><Image width={34} height={34} src="/mark.svg" alt="" priority/><span>Мой склад</span></div>
      {nav}
      <div className="rail-bottom">
        <Image src="/warehouse.svg" width={208} height={130} alt="" className="drawing"/>
        <button className="demo-link" onClick={() => open("demo")} title="О деморежиме">
          <span className="demo-dot"/><span>Демо-данные</span><Info size={15}/>
        </button>
      </div>
    </aside>
    <div className="body">
      <header className="top">
        <Button size="icon" variant="ghost" className="toggle" aria-label="Свернуть или развернуть меню" onClick={() => setCompact(!compact)}><PanelLeft size={20}/></Button>
        <Button size="icon" variant="ghost" className="mobile-menu" aria-label="Открыть меню" onClick={() => open("menu")}><Menu size={23}/></Button>
        <div className="location"><Warehouse size={19}/>Основной склад</div>
        <button className="global-search" aria-label="Поиск" onClick={() => open("search")}><Search size={18}/><span>Поиск</span><kbd>Ctrl K</kbd></button>
        <Button className="bell" variant="ghost" size="icon" aria-label="Уведомления" onClick={() => { setSeen(true); open("alerts"); }}>
          <Bell size={21}/>{!seen && <i/>}
        </Button>
        <button className="profile" aria-label="Мой профиль" onClick={() => open("profile")}>
          <span className="avatar">АС</span><span>Алексей Смирнов<small>Владелец</small></span><ChevronDown size={16}/>
        </button>
      </header>
      <main>
        <div className="heading">
          <div className="title"><h1>{sections[active]}</h1>
            {active === "today" && <time dateTime={day}>{date.toLocaleDateString("ru-RU", {weekday:"long", day:"numeric", month:"long", timeZone:"UTC"})}</time>}
          </div>
          <Button className="new-order" onClick={() => open("create")}><Plus size={19}/>Новый заказ</Button>
        </div>
        <div className="view" key={active}>
          {active === "today" ? <>
            <Overview go={go} date={date}/>
            <OrderTable items={items} show={show} more={() => go("orders")}/>
          </> : <SectionView key={selection.revision} section={active} items={items} show={show} filter={selection.filter} go={go} date={date}/>}
        </div>
      </main>
    </div>
    <Dialog.Root open={panel !== null} onOpenChange={v => { if (!v) setPanel(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay"/>
        <Dialog.Content className="sheet" aria-describedby={undefined}
          onOpenAutoFocus={e => {
            const input = document.querySelector<HTMLInputElement>(".sheet input");
            if (input) { e.preventDefault(); input.focus(); }
          }}
          onCloseAutoFocus={e => { e.preventDefault(); trigger.current?.focus({preventScroll:true}); }}>
          <div className="sheet-head">
            <Dialog.Title>{panel && (typeof panel === "object" ? "Заказ " + orderNumber(panel.id) : titles[panel])}</Dialog.Title>
            <Dialog.Close asChild><Button variant="ghost" size="icon" aria-label="Закрыть"><X size={21}/></Button></Dialog.Close>
          </div>
          {panel === "menu" && nav}
          {panel === "search" && <Finder items={items} show={show} go={go}/>}
          {panel === "alerts" && <Attention go={go}/>}
          {panel === "create" && <NewOrder id={items[0].id + 1} save={o => { setDrafts([o,...drafts]); show(o); }}/>}
          {panel && typeof panel === "object" && <Details order={panel} remove={() => {
            setDrafts(drafts.filter(o => o.id !== panel.id)); setPanel(null);
          }}/>}
          {panel === "profile" && <div className="details"><h2>Алексей Смирнов</h2><p>Владелец · Основной склад</p></div>}
          {(panel === "demo" || panel === "profile" || panel === "menu") &&
            <p className="note">Демо-данные. Все имена и операции вымышлены. Черновики хранятся до перезагрузки страницы. Обмена с базой склада пока нет.</p>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </div>;
}
