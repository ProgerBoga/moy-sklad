"use client";

import { Brand, WarehouseArt } from "./ui/brand";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { Button } from "./ui/button";
import type { Order, stock, purchases } from "@/lib/demo";
import type { Book, Right } from "@/lib/finance";
import "./login.css";

type Session = { userId: string; displayName: string; role: "owner"|"worker"; csrfToken: string; expiresAt: string };
export type Task = { target:"purchase"|"order"; ref:number; kind:"receive"|"ready"|"ship"; sku:string; title:string; count:number; partial?:boolean };
type Assigned = {worker?:string};
export type Purchase = typeof purchases[number] & Assigned & { accepted?:number; party?:string; price?:number; due?:string };
type Data = { tasks?:Task[]; inventory: typeof stock; items: (Order & Assigned)[]; received: number[]; purchases: Purchase[];
  today:string; financeRights:Right[]; financeGrants?:Record<string,Right[]>; finance?:Book;
  version: number; expenses: {title:string; amount:number}[] };
type Account = { user: Session; data: Data };
type Command = {kind: string; [key:string]: unknown};
export type Live = Account & {
  send: (action: Command, done?: (data:Data)=>void) => Promise<string>;
  logout: () => Promise<void>;
  request: <T>(path:string, body?:object) => Promise<T>;
  notice: string;
};

class Failure extends Error {
  constructor(public status:number, message:string) { super(message); }
}

async function api<T>(path:string, body?:object, user?:Session, key?:string):Promise<T> {
  const response = await fetch("/api/v1/" + path, {
    method: body ? "POST" : "GET", credentials:"same-origin", cache:"no-store",
    signal: AbortSignal.timeout(15000),
    headers: {
      ...(body && {"Content-Type":"application/json"}),
      ...(user && {"X-CSRF-Token":user.csrfToken}),
      ...(key && {"Idempotency-Key":key}),
    },
    body:body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Failure(response.status, result.message || "Не удалось выполнить действие.");
  return result;
}

export function Login<T extends object>({screen:Screen, page}:{screen:ComponentType<T & {account:Live}>;page:T}) {
  const [account,setAccount] = useState<Account|null>(null);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [syncRevision,setSyncRevision] = useState(0);
  const pending = useRef(false);
  const retry = useRef({payload:"",key:""});

  async function connect(credentials?:{login:string;password:string}) {
    setBusy(true);
    setError("");
    try {
      const user = await api<Session>("session", credentials);
      if (!["owner","worker"].includes(user.role)) throw new Failure(403,"Нет доступа к складу.");
      const data = await api<Data>("warehouse",undefined,user);
      if ((user.role==="worker") !== Array.isArray(data.tasks)) throw new Failure(403,"Сеанс изменился. Войдите снова.");
      setAccount({user,data});
      setNotice("");
      if (credentials) {
        const channel = new BroadcastChannel("sklad.session");
        channel.postMessage("login"); channel.close();
      }
    } catch (e) {
      setAccount(null);
      if (credentials || !(e instanceof Failure && e.status === 401)) {
        setError(e instanceof Failure ? (e.status===401 ? "Не удалось войти. Проверьте логин и пароль или обратитесь к администратору." : e.message) : "Нет связи с сервером. Проверьте запуск склада.");
      }
    } finally {setBusy(false);setLoading(false);}
  }
  useEffect(() => {
    const start = setTimeout(() => void connect(), 0);
    const refresh = (evt:PageTransitionEvent) => {if(evt.persisted) location.reload();};
    window.addEventListener("pageshow",refresh);
    return () => {clearTimeout(start); window.removeEventListener("pageshow",refresh);};
  }, []);
  const expires = account?.user.expiresAt;
  useEffect(() => {
    if (!expires) return;
    const timer = window.setTimeout(() => {
      setAccount(null); setError("Сеанс завершён. Войдите снова.");
    },Math.max(0,Date.parse(expires)-Date.now()));
    const channel = new BroadcastChannel("sklad.session");
    channel.onmessage = () => location.reload();
    return () => {clearTimeout(timer);channel.close();};
  }, [expires]);

  useEffect(() => {
    if (!account) return;
    let active = true;
    const {user,data} = account;
    async function check() {
      if (document.hidden || pending.current) return;
      try {
        const result = await api<{version:number;userId:string}>("warehouse/version",undefined,user);
        if (!active || pending.current) return;
        if (result.userId !== user.userId) { location.reload(); return; }
        // A permission change may have removed financial reports from this employee's view.
        if (result.version !== data.version && user.role === "worker" && data.finance) {
          const current = await api<Data>("warehouse",undefined,user);
          if (!active || pending.current) return;
          if (!current.finance || data.financeRights.some(right => !current.financeRights.includes(right))) {
            setAccount({user, data:current});
            setSyncRevision(n => n + 1);
            setNotice("Права на финансы изменились. Доступные действия обновлены.");
            return;
          }
        }
        setNotice(result.version !== data.version
          ? "Склад изменился. Обновите данные перед следующей операцией." : "");
      } catch (e) {
        if (!active) return;
        if (e instanceof Failure && (e.status===401 || e.status===403)) {
          setAccount(null); setError("Сеанс завершён. Обратитесь к администратору или войдите снова.");
        } else setNotice("Нет связи с сервером. Данные могут устареть.");
      }
    }
    const timer = window.setInterval(check,15000);
    document.addEventListener("visibilitychange",check);
    return () => {active=false;clearInterval(timer);document.removeEventListener("visibilitychange",check);};
  }, [account]);

  if (account) {
    const {user,data} = account;
    async function logout() {
      try {
        await api("session/logout",{},user);
      } catch(e) {
        if (!(e instanceof Failure && e.status === 401)) {
          window.alert("Не удалось завершить сеанс на сервере. Проверьте соединение и повторите выход.");
          return;
        }
      }
      setAccount(null);
      const channel = new BroadcastChannel("sklad.session");
      channel.postMessage("logout"); channel.close();
      history.replaceState(null,"","/");
    }
    async function request<T>(path:string, body?:object) {
      try {
        const response=await api<T>(path,body,user);
        if (body && "state" in body && body.state==="blocked") {
          setNotice("Проверьте поручения после отключения сотрудника. Обновите список.");
        }
        return response;
      }
      catch(e) {
        if (e instanceof Failure && e.status===401) {
          setAccount(null); setError("Сеанс завершён. Войдите снова.");
        }
        throw e instanceof Failure ? e : new Error("Сервер не ответил. Сверьте данные перед повтором.");
      }
    }
    const send:Live["send"] = async (action, done) => {
      if (pending.current) return "Дождитесь сохранения.";
      pending.current=true;
      const body={version:data.version,action};
      const payload=JSON.stringify([user.userId,body]);
      if (payload!==retry.current.payload) retry.current={payload,key:crypto.randomUUID()};
      try {
        const updated=await api<Data>("warehouse",body,user,retry.current.key);
        setAccount(previous=>previous?.user === user ? {user,data:updated} : previous);
        retry.current={payload:"",key:""};
        // A replay can return a newer snapshot. Its first order may belong to a different operation.
        if (updated.version !== body.version + 1) {
          const message = "Операция ранее сохранена. После неё склад изменился. Проверьте обновлённые данные.";
          setNotice(message);
          setSyncRevision(n => n + 1);
          return message;
        }
        setNotice("");
        done?.(updated);
        return "";
      } catch(e) {
        if (e instanceof Failure && e.status===401) {
          setAccount(null);setError("Сеанс изменился. Войдите снова.");
        }
        if (e instanceof Failure && e.status===409) {
          setNotice("Данные изменились. Обновите склад и сверьте остатки.");
          return e.message;
        }
        return e instanceof Failure ? e.message : "Ответ не получен. Проверьте связь и повторите действие с теми же данными.";
      } finally {pending.current=false;}
    };
    return <Screen key={syncRevision} {...page} account={{data,user,send,logout,request,notice}}/>;
  }

  return <div className="login-bg">
    <section className="login-box" data-motion={loading ? undefined : "intro"}>
      <div className="login-art">
        <Brand/>
        <WarehouseArt/>
        <div className="login-caption" aria-hidden="true"><span/>Склад под контролем</div>
      </div>
      {loading && <div role="status">Проверяем сеанс…</div>}
      <form className="order-form" inert={loading} aria-busy={busy} onSubmit={event=>{
        event.preventDefault();
        if (loading || busy) return;
        const fields=new FormData(event.currentTarget);
        void connect({login:String(fields.get("login")),password:String(fields.get("password"))});
      }}>
        <h1>Вход в систему</h1>
        {process.env.NEXT_PUBLIC_SKLAD_TRIAL === "1" &&
          <p className="trial-note">Пробный склад. Используйте только тестовые данные и отдельный пароль.</p>}
        <label>Логин
          <input placeholder="Введите логин" name="login" autoComplete="username"
            readOnly={busy} required maxLength={1000}/>
        </label>
        <label>Пароль
          <input placeholder="Введите пароль" type="password" name="password" autoComplete="current-password"
            readOnly={busy} required maxLength={1000}/>
        </label>
        {error && <p role="alert">{error}</p>}
        <Button type="submit" disabled={loading || busy}>{busy?"Проверяем…":"Войти"}<ArrowRight size={17}/></Button>
        <small><LockKeyhole size={17}/>Для входа нужен личный логин. Если забыли пароль, попросите администратора склада задать новый.</small>
      </form>
    </section>
  </div>;
}
