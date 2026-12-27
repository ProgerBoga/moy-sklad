import {
  ArrowDownRight, ArrowUpRight, Banknote, Box, ChevronRight,
  ClipboardList, CreditCard, PackageOpen, ShoppingCart, Truck, Wallet,
} from "lucide-react";
import { cash, debt, lowStock, money, orders, shipments, tasks, today, unpaid, type Section } from "@/lib/demo";
import { SalesChart, Spark } from "./charts";

export type Navigate = (to: Section, filter?: string) => void;

const overdue = unpaid.find(order => order.overdue)!;
const stats = [
  { title: "Продажи", value: money(today), change: "13,3%", up: true, tone: "blue",
    icon: Banknote, to: "reports", values: [4,9,8,19,12,16,24,20,23,33] },
  { title: "Заказы", value: orders.length, change: "14,3%", up: true, tone: "green",
    icon: ShoppingCart, to: "orders", values: [4,7,18,14,20,19,14,23,22,32] },
  { title: "К отгрузке", value: shipments.length, change: "33,3%", up: false, tone: "orange",
    icon: Truck, to: "deliveries", values: [10,18,13,22,27,17,14,21,23,14] },
  { title: "Нам должны", value: money(today - cash), change: "8,4%", up: false, tone: "purple",
    icon: Wallet, to: "money", values: [18,13,22,20,30,24,16,20,13,8] },
] as const;

export const alerts = [
  { title: "Просрочена оплата", text: overdue.customer + " · " + money(debt(overdue)), icon: CreditCard, tone: "red", to: "money" },
  { title: "Заканчиваются товары", text: lowStock.length + " позиции ниже минимума", icon: PackageOpen, tone: "orange", to: "stock" },
  { title: "Задержка поставки", text: "ООО «Тара» · на 1 день", icon: Box, tone: "purple", to: "purchases" },
  { title: "Поручения на сегодня", text: tasks.length + " открытых поручения", icon: ClipboardList, tone: "blue", to: "tasks" },
] as const;

export function Attention({ go }: { go: Navigate }) {
  return <div className="alert-list">{alerts.map(({ title, text, icon: Icon, tone, to }) =>
    <button className="alert" key={title} onClick={() => go(to, to === "stock" ? "low" : "")}>
      <span className={`glyph ${tone}`}><Icon size={19}/></span>
      <span className="min-w-0 flex-1"><strong>{title}</strong><small>{text}</small></span>
      <ChevronRight className="text-slate-400" size={17}/>
    </button>
  )}</div>;
}

export function Overview({ go, date }: { go: Navigate; date: Date }) {
  return <>
    <div className="stats">
      {stats.map(({ title, value, tone, icon: Icon, to, values, change, up }) =>
        <button key={title} className={`card metric ${tone}`} onClick={() => go(to)}>
          <span className="metric-name"><span className="glyph"><Icon size={19}/></span>{title}</span>
          <strong>{value}</strong>
          <span className="change"><b className={up ? "rising" : "falling"}>
            {up ? <ArrowUpRight size={15}/> : <ArrowDownRight size={15}/>}{change}</b>за день</span>
          <Spark values={[...values]} />
        </button>
      )}
    </div>
    <div className="insights">
      <SalesChart date={date}/>
      <section className="card attention">
        <h2>Требуют внимания <span className="counter">{alerts.length}</span></h2>
        <Attention go={go}/>
      </section>
    </div>
  </>;
}
