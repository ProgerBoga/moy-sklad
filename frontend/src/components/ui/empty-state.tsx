import { useId } from "react";
import { Box, ClipboardCheck, FileText, ListChecks, Search, Truck, Users, Wallet } from "lucide-react";

const symbols = {
  documents: FileText, tasks: ListChecks, orders: ClipboardCheck,
  people: Users, money: Wallet, delivery: Truck, search: Search,
};

type Props = {
  kind: "stock" | keyof typeof symbols;
  title: string;
  description?: string;
};

export function EmptyState({kind, title, description}: Props) {
  const Icon = kind === "stock" ? Box : symbols[kind];
  const id = useId();
  return <div className="empty" role="status">
    <div className="empty-art" aria-hidden="true">
      <svg width="108" height="80" viewBox="0 0 108 80" fill="none">
        <defs>
          <linearGradient id={id} x2=".28" y2="1">
            <stop stopColor="#f1f6ff"/><stop offset="1" stopColor="#d6e5ff"/>
          </linearGradient>
          <linearGradient id={id+"b"} x2=".7" y2="1">
            <stop stopColor="#79afff"/><stop offset="1" stopColor="#225bdd"/>
          </linearGradient>
        </defs>
        <path fill="#edf3ff" d="M1 54 51 31l55 24-54 24Z"/>
        <path fill="#c6d9fc" d="M17 53 53 37l38 16-37 18Z"/>
        <path d="M14 48v6l39 18V65Z" fill="#85aaf1"/>
        <path d="M94 48v6L53 72v-7Z" fill="#5483df"/>
        <path d="M14 48 53 31l41 17-41 18Z" fill={`url(#${id})`}/>
        <path d="m23 47 27 13 34-12-29-12Z" fill="#a2bcf0"/>
        <path d="m30 30 24-11 24 11-24 13Z" fill="#1644b1"/>
        <rect x="39" y="6" width="32" height="40" rx="6" transform="rotate(8 39 6)" fill="#a8c6ff"/>
        <rect x="37" y="7" width="32" height="40" rx="6" transform="rotate(8 37 7)" fill="white" stroke="#bfd3fe"/>
        <g transform="rotate(8 52 24)"><Icon x={41} y={14} size={21} stroke="#2563eb" strokeWidth={2}/></g>
        <path d="m30 30 24 12v18L30 48Z" fill={`url(#${id+"b"})`}/>
        <path d="M54 42 78 30v18L54 60Z" fill="#174cc9"/>
        <path d="m30 30 24 12-9 5-24-12ZM54 42l24-12 9 5-24 12Z" fill="#8bb9ff"/>
        <path d="m34 43 7 3v4l-7-3Z" fill="white"/>
        <path d="M18 18h6m-3-3v6m61 0h6m-3-3v6" stroke="#75a9ff" strokeWidth="1.7" strokeLinecap="round"/>
      </svg>
    </div>
    <strong>{title}</strong>
    {description && <span>{description}</span>}
  </div>;
}
