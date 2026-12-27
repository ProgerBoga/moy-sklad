import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { today, money } from "@/lib/demo";

function line(values: number[], width: number, height: number, max: number) {
  const step = width / (values.length - 1);
  const y = (v: number) => height * (1 - v / max);
  return values.map((v, i) => {
    if (!i) return "M0 " + y(v);
    const before = values[i - 1];
    // Horizontal tangents at extrema, through the actual values.
    const slope = (index: number) => {
      const current = values[index];
      const left = current - (values[index - 1] ?? current);
      const right = (values[index + 1] ?? current) - current;
      return left * right > 0 ? Math.sign(left) * Math.min(Math.abs(left), Math.abs(right)) : 0;
    };
    return `C${(i - .60)*step} ${y(before + .4*slope(i-1))} ${(i - .40)*step} ${y(v - .4*slope(i))} ${i*step} ${y(v)}`;
  }).join(" ");
}

export function Spark({ values }: { values: number[] }) {
  const id = useId();
  const path = line(values, 80, 36, 36);
  return <svg viewBox="-1 -2 82 40" className="spark" aria-hidden="true">
    <defs><linearGradient id={id} x2="0" y2="1">
      <stop stopColor="currentColor" stopOpacity=".23"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
    </linearGradient></defs>
    <path d={path + " V37 H0Z"} fill={`url(#${id})`}/>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
  </svg>;
}

const history = [
  44,85,76,108,97,145,102,88,124,94,105,126,60,55,77,
  99,122,140,110,93,119,155,60,85,105,112,159,85,114,80,
  101,142,169,123,136,82,112,137,156,102,95,119,151,121,109,66,
  53,82,113,74,108,85,151,76,134,103,179,128,174.6,today / 1000,
].map(n => Math.round(n * 1000));

export function SalesChart({ date, todayTotal = today }: { date: Date; todayTotal?: number }) {
  const [days, setDays] = useState(7);
  const [point, setPoint] = useState<number | null>(null);
  const current = [...history.slice(-days, -1), todayTotal];
  const previous = history.slice(-2 * days, -days);
  const step = Math.ceil(Math.max(...current, ...previous) / 40000) * 10000;
  const max = step * 4;
  const path = line(current, 600, 200, max);
  const index = point ?? days - 1;
  const x = index / (days - 1) * 100;
  const y = 100 - current[index] / max * 100;
  const label = (i: number) => {
    const d = new Date(date);
    d.setUTCDate(d.getUTCDate() + i + 1 - days);
    return d.toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" }).replace(".", "");
  };

  return <section className="card chart">
    <div className="flex items-center justify-between gap-2">
      <h2>Динамика продаж</h2>
      <label className="period">
        <select aria-label="Период продаж" value={days}
          onChange={e => { setDays(Number(e.target.value)); setPoint(null); }}>
          {[7,14,30].map(n => <option value={n} key={n}>{n} дней</option>)}
        </select>
        <ChevronDown size={15}/>
      </label>
    </div>
    <div className="legend"><span>Текущий период</span><span>Прошлый период</span></div>
    <div className="graph" key={days}>
      {[4,3,2,1,0].map((n, i) => <div key={n} className="gridline" style={{top: i * 25 + "%"}}>
        <span>{n ? n * step / 1000 + " тыс." : "0"}</span>
      </div>)}
      <svg viewBox="0 0 600 200" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="sales" x2="0" y2="1">
          <stop stopColor="var(--accent)" stopOpacity=".23"/><stop offset="1" stopColor="var(--accent)" stopOpacity=".012"/>
        </linearGradient></defs>
        <path d={path + " V200H0Z"} fill="url(#sales)" />
        <path d={line(previous, 600, 200, max)} fill="none" vectorEffect="non-scaling-stroke" stroke="var(--previous)" strokeWidth="2.2" strokeDasharray="5 6" strokeLinecap="round" />
        <path d={path} fill="none" vectorEffect="non-scaling-stroke" stroke="var(--plot)" strokeWidth="3" strokeLinecap="round" />
      </svg>
      {Array.from({ length: 7 }, (_, i) => {
        const pos = Math.round(i * (days - 1) / 6);
        return <span key={pos} className="x-label" style={{left: pos / (days-1) * 100 + "%"}}>{label(pos)}</span>;
      })}
      <div className="dot" style={{left:x + "%",top:y + "%"}}/>
      {point !== null && <div className="guide" style={{left: x+"%"}}>
        <div className="tip" style={{top: y+"%", transform: `translate(${-x}%, calc(-100% - 13px))`}}>
          <strong>{label(index)} · {money(current[index])}</strong>
          <span>Ранее {money(previous[index])}</span>
        </div>
      </div>}
      <input type="range" min={0} max={days-1} aria-label="Продажи по дням"
        aria-valuetext={label(index) + " — " + money(current[index])} value={index}
        onFocus={() => setPoint(index)} onBlur={() => setPoint(null)}
        onPointerMove={e => {
          const box = e.currentTarget.getBoundingClientRect();
          setPoint(Math.max(0, Math.min(days-1, Math.round((e.clientX - box.left) / box.width * (days-1)))));
        }}
        onPointerLeave={() => setPoint(null)} onChange={e => setPoint(Number(e.target.value))}/>
    </div>
  </section>;
}
