import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { CircleCheck, KeyRound, UserPlus } from "lucide-react";
import type { Live } from "./login";
import type { Right } from "@/lib/finance";
import { Button } from "./ui/button";
import { EmptyState } from "./ui/empty-state";
import "./team.css";

type Member = {
  id: string;
  login: string;
  displayName: string;
  state: "active" | "blocked";
  version: number;
};
type Page = { items: Member[]; nextCursor?: string };
type Action = { kind: "create" } | { kind: "password" | Member["state"]; member: Member };
const labels = {
  create: "Создать учётную запись", password: "Сохранить пароль",
  blocked: "Отключить доступ", active: "Вернуть доступ",
};
const effects = {
  create: "Сотрудник получит доступ к общему складу. Управлять пользователями сможет только администратор.",
  password: "Старый пароль перестанет действовать. На всех устройствах потребуется заново войти с новым паролем.",
  blocked: "Сотрудник сразу потеряет доступ на всех устройствах. Незавершённые поручения будут сняты. История сохранится.",
  active: "Сотрудник снова сможет войти с действующим паролем и работать с общим складом.",
};
const success = {
  create: "Учётная запись создана.", password: "Пароль изменён.",
  blocked: "Доступ отключён.", active: "Доступ восстановлен.",
};

export const rightLabels: Record<Right,string> = {
  view: "Видеть остатки денег, цены, долги и прибыль",
  create: "Создавать операции",
  post: "Проводить операции",
  correct: "Исправлять проведённые записи",
  export: "Выгружать данные для бухгалтерии",
};

function FinanceRights({member, account}:{member:Member; account:Live}) {
  const granted = account.data.financeGrants?.[member.id] ?? [];
  const [rights,setRights] = useState<Right[]>(granted);
  const [review,setReview] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const changed = granted.length !== rights.length || rights.some(r => !granted.includes(r));
  const view = rights.includes("view");
  return <details className="team-finance">
    <summary>Финансы · {granted.length ? "Права доступа ("+granted.length+")" : "Нет доступа"}</summary>
    <form onSubmit={async e=>{
      e.preventDefault();
      if (busy || !changed) return;
      if (!review) {setReview(true); return;}
      setBusy(true);
      setError("");
      const message = await account.send({kind:"finance",entry:{op:"rights",worker:member.id,rights}});
      setBusy(false);
      if (message) { setError(message); return; }
      setNotice("Права сохранены");
      setReview(false);
    }}>
      {(Object.keys(rightLabels) as Right[]).map(right=><label key={right}>
        <input type="checkbox" checked={rights.includes(right)}
          disabled={busy || review || (right !== "view" && !view) || (right === "correct" && !rights.includes("post"))} onChange={e=>{
            setNotice(""); setError("");
            setRights(e.target.checked ? [...rights,right] : right === "view" ? [] :
              rights.filter(r=>r!==right && !(right==="post" && r==="correct")));
          }}/>
        {rightLabels[right]}
      </label>)}
      {view && !review && <small>Для исправлений нужно право проведения. Без него сотрудник с правом создания может готовить черновики.</small>}
      {review && <p className="team-effect">{view
        ? "Разрешить сотруднику «"+member.displayName+"» видеть финансовую информацию и выполнять отмеченные действия?"
        : "Закрыть сотруднику «"+member.displayName+"» доступ ко всем финансовым данным?"}</p>}
      {notice && <small role="status">{notice}</small>}
      {error && <p role="alert">{error}</p>}
      {changed && <div className="team-actions">
        <Button type="submit" disabled={busy}>{busy ? "Сохраняем…" : review ? "Подтвердить права" : "Изменить права"}</Button>
        <Button type="button" disabled={busy} variant="outline" onClick={()=>{
          setRights(granted);setReview(false);setError("");
        }}>Отмена</Button>
      </div>}
    </form>
  </details>;
}

function MemberForm({ account, action, close }: {
  account: Live; action: Action; close: (updated?: Member) => void;
}) {
  const member = action.kind === "create" ? null : action.member;
  const needsPassword = action.kind === "create" || action.kind === "password";
  const [review, setReview] = useState<Pick<Member, "displayName" | "login"> | null>(needsPassword ? null : member);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (review) heading.current?.focus();
    else form.current?.querySelector("input")?.focus();
  }, [review]);

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (review) return;
    const fields = new FormData(event.currentTarget);
    const login = member?.login ?? String(fields.get("login")).trim();
    const displayName = member?.displayName ?? String(fields.get("displayName")).trim();
    const password = String(fields.get("password"));
    function invalid(name: string, message: string) {
      setError(message);
      form.current?.querySelector<HTMLInputElement>('[name="' + name + '"]')?.focus();
    }
    if (!member && (!displayName || [...displayName].length > 120))
      return invalid("displayName", "Введите имя сотрудника длиной до 120 символов.");
    if (!member && (!login || /\s/.test(login) || [...login].length > 64))
      return invalid("login", "Введите логин без пробелов длиной до 64 символов.");
    if (!password.trim() || [...password].length < 6 || [...password].length > 10)
      return invalid("password", "Введите от 6 до 10 символов. Пароль не может состоять только из пробелов.");
    setError("");
    setReview({ login, displayName });
  }

  async function save() {
    if (pending.current || !review || !form.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const change = needsPassword
        ? { password: new FormData(form.current).get("password") }
        : { state: action.kind };
      const updated = await account.request<Member>(member ? "staff/" + member.id : "staff",
        member ? { version: member.version, ...change } : { ...review, ...change });
      close(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось подтвердить изменения. Обновите список сотрудников.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <form ref={form} className="team-panel order-form" onSubmit={prepare} noValidate>
    <h3 ref={heading} tabIndex={-1}>{review ? labels[action.kind] + "?" : member ? "Сменить пароль" : "Новый сотрудник"}</h3>
    {(review || member) && <div className="team-identity">
      <strong>{(review ?? member)?.displayName}</strong><small>Логин · {(review ?? member)?.login}</small>
    </div>}
    {needsPassword && <div hidden={!!review}>
      <div className="order-form">
        {!member && <>
          <label>Имя и фамилия<input name="displayName" placeholder="Например, Анна Смирнова" required autoComplete="off"/></label>
          <label>Логин<input name="login" placeholder="Например, anna.s" required autoComplete="off" autoCapitalize="none" spellCheck={false}/></label>
        </>}
        <label>Пароль<input name="password" type="password" required placeholder="От 6 до 10 символов" autoComplete="new-password" aria-describedby="team-password-help"/></label>
        <p id="team-password-help">Выберите отдельный пароль из 6–10 символов и передайте его лично сотруднику.</p>
      </div>
    </div>}
    {review && <p className="team-effect">{effects[action.kind]}
      {action.kind === "password" && member?.state === "blocked" && " Доступ останется отключённым."}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="team-actions">
      {review ? <Button type="button" disabled={busy} onClick={save}>{busy ? "Сохраняем…" : labels[action.kind]}</Button>
        : <Button type="submit">Продолжить</Button>}
      {review && needsPassword && <Button type="button" variant="outline" disabled={busy} onClick={() => {setReview(null); setError("");}}>Изменить</Button>}
      <Button type="button" variant="ghost" disabled={busy} onClick={() => close()}>Отмена</Button>
    </div>
  </form>;
}

export function Team({ account }: {account: Live}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [next, setNext] = useState<string>();
  const [query, setQuery] = useState({cursor: ""});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const load = useEffectEvent((cursor: string) =>
    account.request<Page>("staff?limit=30" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")));

  useEffect(() => {
    if (account.user.role !== "owner") return;
    let stale = false;
    load(query.cursor).then(page => {
      if (stale) return;
      // A new employee may already be visible above the current page.
      setMembers(previous => query.cursor
        ? [...previous, ...page.items.filter(m => !previous.some(existing => existing.id === m.id))]
        : page.items);
      setNext(page.nextCursor);
    }).catch(e => {
      if (!stale) setError(e instanceof Error ? e.message : "Не удалось загрузить список сотрудников.");
    }).finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [query, account.user.role]);

  function refresh(cursor = "") {
    setLoading(true);
    setNotice("");
    setError("");
    setQuery({cursor});
  }

  if (account.user.role !== "owner") return <p role="alert">Управлять доступом может только администратор.</p>;
  if (action) return <MemberForm account={account} action={action} close={updated => {
    if (updated) setMembers(current => [updated, ...current.filter(m => m.id !== updated.id)]);
    setNotice(updated ? updated.displayName + " · " + success[action.kind] : "");
    setAction(null);
    const id = action.kind === "create" ? "add" : action.member.id;
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[data-member="' + id + '"]')?.focus());
  }}/>;

  return <div ref={list} className="team-panel">
    <small>У каждого сотрудника свой логин и пароль. Если сотрудник забыл пароль, выберите «Сменить пароль».</small>
    <div className="team-actions">
      <Button data-member="add" disabled={loading} onClick={() => setAction({kind: "create"})}><UserPlus size={17}/>Добавить сотрудника</Button>
      <Button variant="outline" disabled={loading} onClick={() => refresh()}>Обновить список</Button>
    </div>
    {notice && <p role="status" className="team-notice"><CircleCheck size={18}/>{notice}</p>}
    {!loading && !error && !members.length && <EmptyState kind="people" title="Сотрудников пока нет" description="Добавьте первого сотрудника, чтобы работать вместе на одном складе."/>}
    {members.map(m => {
      const active = m.state === "active";
      const change = active ? "blocked" : "active";
      return <section className="card team-member" key={m.id} tabIndex={-1} data-member={m.id} aria-label={m.displayName}>
        <div className="team-identity">
          <strong>{m.displayName}</strong>
          <span className={active ? "status shipped" : "status draft"}>{active ? "Есть доступ" : "Доступ отключён"}</span>
          <small>Логин · {m.login}</small>
        </div>
        {active && account.data.finance && <FinanceRights member={m} account={account}/>}
        <div className="team-actions">
          <Button variant="outline" disabled={loading} onClick={() => setAction({kind: "password", member: m})}><KeyRound size={16}/>Сменить пароль</Button>
          <Button variant="link" disabled={loading} onClick={() => setAction({kind: change, member: m})}>{labels[change]}</Button>
        </div>
      </section>;
    })}
    {loading && <p role="status">Загружаем сотрудников…</p>}
    {error && <p role="alert">{error}</p>}
    {next && !loading && <Button variant="outline" onClick={() => refresh(next)}>Показать ещё</Button>}
  </div>;
}
