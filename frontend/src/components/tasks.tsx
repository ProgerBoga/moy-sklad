import { useEffect, useState } from "react";
import { ArrowDownToLine, PackageCheck, ClipboardCheck } from "lucide-react";
import { match, orderNumber } from "@/lib/demo";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import type { Live, Task } from "./login";

type Staff = { id:string; displayName:string; state:string; login:string };
type Page = { items:Staff[]; nextCursor?:string };
type Line = Task & { worker?:string };
const steps = {
  receive: {label:"Принять товар", confirm:"Подтвердить приёмку", icon:ArrowDownToLine},
  ready: {label:"Заказ собран", confirm:"Подтвердить сборку", icon:ClipboardCheck},
  ship: {label:"Выдать товар", confirm:"Подтвердить выдачу", icon:PackageCheck},
};

export function Assignments({account, team}:{account:Live; team:()=>void}) {
  const {inventory,items,purchases,received} = account.data;
  const [staff,setStaff] = useState<Staff[]>();
  const [error,setError] = useState("");
  const [query,setQuery] = useState("");
  const [saving,setSaving] = useState(false);
  const [notice,setNotice] = useState("");
  const user = account.user;
  const request = account.request;
  useEffect(() => {
    let active = true;
    async function load() {
      const people:Staff[] = [];
      let cursor = "";
      do {
        const page:Page = await request<Page>("staff?limit=100"+cursor);
        people.push(...page.items);
        cursor = page.nextCursor ? "&cursor="+page.nextCursor : "";
      } while(active && cursor);
      if (active) setStaff(people);
    }
    load().catch(e=>{if(active) setError(e.message);});
    return ()=>{active=false;};
  }, [user,request]);

  const lines:Line[] = [];
  purchases.forEach((p,ref)=>{
    if (!received.includes(ref)) lines.push({...inventory[p.product],worker:p.worker,ref,count:p.count-(p.accepted??0),target:"purchase",kind:"receive"});
  });
  for (const o of items) {
    if (["picking","ready","partial"].includes(o.status)) lines.push({...inventory[o.product],worker:o.worker,
      ref:o.id,count:o.count-o.sent,target:"order",kind:o.status==="picking"?"ready":"ship"});
  }
  const found = lines.filter(t=>match(query,t.sku,t.title,t.target==="order"?"Заказ "+orderNumber(t.ref):"Поставка № "+(t.ref+1)));
  return <div className="order-form">
    <p>Выберите, кому поручить приёмку или сборку и выдачу заказа. В поручениях нет цен и контактов. Доступ к финансам настраивается отдельно в разделе «Сотрудники».</p>
    {!staff && !error && <p role="status">Загружаем сотрудников…</p>}
    {error && <div role="alert">{error}</div>}
    {notice && <strong role="status" className="ledger-good">{notice}</strong>}
    {staff && !staff.some(s=>s.state==="active") && <Button onClick={team}>Открыть сотрудников</Button>}
    {!lines.length ? <EmptyState kind="tasks" title="Пока нечего назначить" description="Создайте закупку или зарезервируйте товар в заказе."/> :
    <input aria-label="Найти поручение" placeholder="Товар, артикул или номер" value={query} onChange={e=>setQuery(e.target.value)}/>}
    {lines.length>0 && !found.length && <EmptyState kind="search" title="Поручение не найдено"/>}
    {staff && found.map(t=><form className="order-form line-task" key={t.target+t.ref+t.worker} onSubmit={async e=>{
      e.preventDefault();
      const field = new FormData(e.currentTarget).get("worker");
      if (typeof field!=="string") {setError("Выберите исполнителя или снимите назначение.");return;}
      const worker=field;
      setNotice("");
      if ((t.worker??"")===worker) {setError("Выберите другого исполнителя.");return;}
      setSaving(true); setError("");
      const message=await account.send({kind:"assign",target:t.target,ref:t.ref,worker});
      if (message) setError(message);
      else setNotice("Поручение сохранено");
      setSaving(false);
    }}>
      <div><strong>{t.target==="purchase"?"Поставка № "+(t.ref+1):"Заказ "+orderNumber(t.ref)} · {t.kind==="ready"?"Собрать и выдать":steps[t.kind].label}</strong>
      <small>{t.title} · {t.sku} · {t.count} шт.</small></div>
      <label>Исполнитель<select name="worker" defaultValue={t.worker??""} disabled={saving}>
        <option value="">Без сотрудника</option>
        {staff.filter(s=>s.state==="active" || s.id===t.worker).map(s=>
          <option value={s.id} disabled={s.state!=="active"} key={s.id}>
            {s.displayName}{staff.some(x=>x.id!==s.id && x.displayName===s.displayName)?" · "+s.login:""}{s.state==="blocked"?" (доступ закрыт)":""}
          </option>)}
      </select></label>
      <Button type="submit" disabled={saving || (!t.worker && !staff.some(s=>s.state==="active"))}>{t.worker?"Изменить назначение":"Назначить"}</Button>
    </form>)}
  </div>;
}

function TaskCard({task:t,account,done}:{task:Task;account:Live;done:(text:string)=>void}) {
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [amount,setAmount]=useState(String(t.count));
  const n=Number(amount);
  const valid=/^\d+$/.test(amount) && n>=1 && n<=t.count;
  const {icon:Icon,label,confirm}=steps[t.kind];
  return <section className="card task-card">
    <h2><Icon size={20}/>{t.target==="purchase"?"Поставка № "+(t.ref+1):"Заказ "+orderNumber(t.ref)}</h2>
    <div><strong>{t.title} · {t.count} шт.</strong><small>Артикул {t.sku}</small></div>
    {!open ? <Button onClick={()=>{done("");setOpen(true);}}>{label}</Button> :
    <form className="order-form" onSubmit={async e=>{
      e.preventDefault();
      if (!valid || busy) return;
      setBusy(true);
      const message=await account.send(t.kind==="receive" ? {kind:t.kind,index:t.ref,...(t.partial && {count:n})} :
        t.kind==="ready" ? {kind:t.kind,id:t.ref} : {kind:t.kind,id:t.ref,amount:n});
      if (message) setError(message);
      else done(t.kind==="receive"?"Принято "+n+" шт.":t.kind==="ready"?"Заказ собран. Проверьте его перед выдачей.":"Выдано "+n+" шт.");
      setBusy(false);
    }}>
      {(t.kind==="ship" || t.partial) && <label>Количество, шт.<input type="number" autoFocus min={1} max={t.count} required value={amount}
        onChange={e=>setAmount(e.target.value)} disabled={busy}/></label>}
      <p>{t.kind==="ship" ? valid ? "Со склада уйдёт "+n+" шт. Останется выдать "+(t.count-n)+" шт." : "Введите целое число от 1 до "+t.count+"." :
        t.kind==="receive" ? valid ? "Остаток увеличится на "+n+" шт. Останется принять "+(t.count-n)+" шт." : "Введите целое число от 1 до "+t.count+"." :
        "Проверьте все "+n+" шт. После сборки заказ можно будет выдать."}</p>
      {error && <div role="alert">{error}</div>}
      <Button disabled={!valid || busy}>{busy?"Сохраняем…":confirm}</Button>
      <Button type="button" disabled={busy} variant="outline" onClick={()=>{setOpen(false);setError("");}}>Отмена</Button>
    </form>}
  </section>;
}

export function MyTasks({account}:{account:Live}) {
  const [q,setQ]=useState("");
  const [notice,setNotice]=useState("");
  const tasks=account.data.tasks??[];
  const result=tasks.filter(t=>match(q,t.sku,t.title,t.target==="order"?"Заказ "+orderNumber(t.ref):"Поставка № "+(t.ref+1)));
  return <>
    <div className="order-form"><input aria-label="Поиск товара" placeholder="Название товара или артикул" value={q} onChange={e=>setQ(e.target.value)}/></div>
    {notice && <p className="ledger-notice" role="status">{notice}</p>}
    {result.length ? <div className="task-grid">{result.map(t=>
      <TaskCard task={t} key={t.target+t.ref+"-"+account.data.version} account={account} done={setNotice}/>)}</div> :
      <section className="card"><EmptyState kind={q?"search":"tasks"} title={q?"Товар не найден":"Поручений пока нет"}
        description={q?"Проверьте название или артикул.":"Когда администратор назначит вам поставку или заказ, обновите список."}/></section>}
  </>;
}
