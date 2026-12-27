import { notFound } from "next/navigation";
import { sections, type Section } from "@/lib/demo";
import { Workspace } from "@/components/workspace";

export function generateStaticParams() {
  return Object.keys(sections).map(key => ({ section: key === "today" ? [] : [key] }));
}

export default async function Page({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section = [] } = await params;
  const key = section[0] ?? "today";
  if (section.length > 1 || !Object.hasOwn(sections, key)) notFound();
  return <Workspace section={key as Section} day={new Date().toISOString()} />;
}
