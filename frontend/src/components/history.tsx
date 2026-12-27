import { useEffect, useState } from "react";
import { money, orderNumber } from "@/lib/demo";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import type { Live } from "./login";

type Event = {
  version:number; actor:string; at:string; assignee?:string;
  action:{kind:string;id:number; amount:number; title:string; product:number; index:number;
    reason:string; delta:number; target:string; ref:number; count:number; customer:string; sku:string; onHand:number};
};
type AccessEvent = {
  id:string; actor:string; at:string; worker:string; login:string; kind:"block"|"activate"|"create"|"password";
};
const changes={block:"Доступ отключён",activate:"Доступ возвращён",create:"Сотрудник добавлен",password:"Пароль изменён"};
type Page = { items:(Event | AccessEvent)[]; more:boolean };

function describe({action:a,assignee}:Event, {inventory,purchases}:Live["data"]) {
  const item=inventory[a.product];
  const product=item ? item.title+" · "+item.sku : "Товар № "+(a.product+1);
  const order=orderNumber(a.id);
  switch(a.kind) {
    case "product": return "Добавлен товар «"+a.title+"» · "+a.sku+" · "+a.onHand+" шт.";
    case "purchase": return "Закупка · "+a.title+" · "+product+" × "+a.count;
    case "receive": {
      const row=purchases[a.index];
      return row ? "Принято · "+inventory[row.product].title+" · "+inventory[row.product].sku+" × "+row.count+" · "+row.title : "Принята поставка № "+(a.index+1);
    }
    case "expense": return "Расход · "+a.title+" · "+money(a.amount);
    case "draft": return "Черновик · "+a.customer+" · "+product+" × "+a.count;
    case "delete": return "Удалён черновик "+order;
    case "reserve": return "Товар в резерве · "+order;
    case "pick": return "Начата сборка · "+order;
    case "ready": return "Заказ собран · "+order;
    case "ship": return "Выдано "+a.amount+" шт. · "+order;
    case "pay": return "Оплата "+money(a.amount)+" · "+order;
    case "adjust": return "Остаток · "+product+" · "+(a.delta>0?"+":"")+a.delta+" шт. · "+a.reason;
    case "revoke": return "Сняты незавершённые поручения · "+assignee;
    case "assign": return (a.target==="purchase"?"Поставка № "+(a.ref+1):"Заказ "+orderNumber(a.ref))+" · "+(assignee??"Назначение снято");
    default: return "Изменение склада";
  }
}

export function History({account}:{account:Live}) {
  const [staff,setStaff]=useState(false);
  return <div className="order-form">
    <div className="flex flex-wrap gap-2">
      <Button variant={staff?"outline":"default"} aria-pressed={!staff} onClick={()=>setStaff(false)}>Склад</Button>
      <Button variant={staff?"default":"outline"} aria-pressed={staff} onClick={()=>setStaff(true)}>Доступ</Button>
    </div>
    <Journal key={String(staff)} path={staff?"staff/history":"warehouse/history"} account={account}/>
  </div>;
}

function Journal({account,path}:{account:Live;path:string}) {
  const [page,setPage]=useState<Page>();
  const [context,setContext]=useState(account.data);
  const [error,setError]=useState("");
  const [more,setMore]=useState(false);
  const request = account.request;
  useEffect(()=>{
    let active=true;
    request<Page>(path).then(async data=>{
      if (!active) return;
      const top=data.items[0];
      const latest=top && "version" in top && top.version > account.data.version
        ? await request<Live["data"]>("warehouse") : account.data;
      if (active) {
        setContext(latest);
        setPage(data);
        setError("");
      }
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[request,path,account.data]);
  return <div className="order-form">
    {!page && !error && <p role="status">Загружаем историю…</p>}
    {page && !page.items.length && <EmptyState kind="documents" title="Операций пока нет"/>}
    {page?.items.map(event=><div key={"id" in event?event.id:event.version} className="event-line">
      <strong>{"id" in event ? changes[event.kind]+" · "+event.worker+" ("+event.login+")" : describe(event,context)}</strong>
      <small>{event.actor} · {new Date(event.at).toLocaleString("ru-RU")}</small>
    </div>)}
    {error && <div role="alert">{error}</div>}
    {page?.more && <Button disabled={more} variant="outline" onClick={async ()=>{
      setMore(true);setError("");
      try {
        const last=page.items[page.items.length-1];
        const next=await request<Page>(path+"?before="+("id" in last ? last.id : last.version));
        setPage({items:[...page.items,...next.items],more:next.more});
      } catch(e){setError((e as Error).message);}
      finally{setMore(false);}
    }}>Показать ещё</Button>}
  </div>;
}

export function Correction({account}:{account:Live}) {
  const {inventory}=account.data;
  const [index,setIndex]=useState(0);
  const [amount,setAmount]=useState("");
  const [reason,setReason]=useState("");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [review,setReview]=useState(false);
  const [busy,setBusy]=useState(false);
  const p=inventory[index];
  if (!p) return <EmptyState kind="stock" title="Добавьте товар в разделе «Товары и склад»"/>;
  const next=Number(amount);
  const delta=next-p.onHand;
  return <form className="order-form" onSubmit={async e=>{
    e.preventDefault();setError("");setNotice("");
    if (!/^\d+$/.test(amount)||!Number.isSafeInteger(next)||Math.abs(delta)>999999999)
      return setError("Введите целое количество. За один раз можно изменить не более 999 999 999 шт.");
    if (!delta) return setError("Количество совпадает с текущим остатком.");
    if (next<p.reserved) return setError("В резерве "+p.reserved+" шт. Их нельзя списать.");
    if (!reason.trim()) return setError("Укажите причину изменения.");
    if (!review) {setReview(true);return;}
    setBusy(true);
    const message=await account.send({kind:"adjust",product:index,delta,reason:reason.trim()});
    if (message) setError(message);
    else {setAmount("");setReason("");setReview(false);setNotice("Остаток изменён. На складе "+next+" шт.");}
    setBusy(false);
  }}>
    {notice && <strong role="status" className="ledger-good">{notice}</strong>}
    {review ? <>
      <h2>{p.title} · {p.sku}</h2>
      <strong>{delta<0?"Списать "+(-delta):"Добавить "+delta} шт.?</strong>
      <p>Было {p.onHand} шт. Станет {next} шт., из них {p.reserved} в резерве. Заказы и расчёты останутся прежними.</p>
      <p>Причина изменения — {reason}. Запись останется в истории.</p>
    </> : <>
      <label>Товар<select value={index} onChange={e=>{setIndex(Number(e.target.value));setNotice("");setError("");setAmount("");}}>
        {inventory.map((item,i)=><option value={i} key={item.sku}>{item.title} · {item.sku}</option>)}
      </select></label>
      <p>Сейчас на складе {p.onHand} шт., в резерве {p.reserved} шт.</p>
      <label>Фактический остаток, шт.<input inputMode="numeric" placeholder="Например, 12" value={amount} onChange={e=>{setAmount(e.target.value);setNotice("");}} required/></label>
      <label>Причина<input maxLength={120} required placeholder="Например, повреждение при хранении" value={reason} onChange={e=>setReason(e.target.value)}/></label>
    </>}
    {error && <div role="alert">{error}</div>}
    <Button disabled={busy}>{busy?"Сохраняем…":review?"Подтвердить изменение":"Проверить изменение"}</Button>
    {review && <Button type="button" disabled={busy} variant="outline" onClick={()=>{setReview(false);setError("");}}>Отмена</Button>}
  </form>;
}
