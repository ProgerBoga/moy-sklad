import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { usePathname } from "next/navigation";
import { sections, type Section } from "@/lib/demo";
import type { Navigate } from "./overview";

type Page = {
  section: Section;
  filter: string;
  lowOnly: boolean;
  revision: number;
  motion?: "intro" | "enter";
  top: number;
  visit: number;
};
type Pages = { current: Page; next: Page | null };

function sectionAt(path: string, fallback: Section) {
  const key = path.slice(1).replace(/\/$/, "") || "today";
  return Object.hasOwn(sections, key) ? key as Section : fallback;
}

export function useWorkspaceNavigation(initial: Section, closePanel: () => void) {
  const active = sectionAt(usePathname(), initial);
  const main = useRef<HTMLElement>(null);
  const positions = useRef(new Map<number, number>());
  const sequence = useRef(0);
  const visibleVisit = useRef(0);
  const [pages, setPages] = useState<Pages>(() => ({
    current: { section: active, motion: "intro", filter: "", lowOnly: false, revision: 0, top: 0, visit: 0 },
    next: null,
  }));
  const { current, next } = pages;

  const navigate = useCallback((section: Section, visit: number, selection?: { filter: string; lowOnly: boolean }) => {
    closePanel();
    const top = selection ? 0 : positions.current.get(visit) ?? 0;
    positions.current.set(visibleVisit.current, window.scrollY);
    const animate = !!main.current?.getAnimations &&
      window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
    setPages(({ current }) => {
      // Following the skip link and going back must preserve an edited filter.
      if (section === current.section && !selection) {
        return { current: { ...current, visit, top, motion: undefined }, next: null };
      }
      const target: Page = {
        section, visit, top, revision: current.revision + 1,
        filter: selection?.filter ?? "", lowOnly: selection?.lowOnly ?? false,
      };
      if (animate && section !== current.section) target.motion = "enter";
      // Only the latest destination survives a burst of clicks. Keep just one page mounted.
      return target.motion
        ? { current, next: target }
        : { current: target, next: null };
    });
  }, [closePanel]);

  useLayoutEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    sequence.current = Date.now();
    visibleVisit.current = history.state?.skladVisit ?? 0;
    function restore(event: PopStateEvent) {
      const visit = event.state?.skladVisit ?? 0;
      const section = sectionAt(location.pathname, initial);
      navigate(section, visit);
    }
    window.addEventListener("popstate", restore);
    return () => {
      window.removeEventListener("popstate", restore);
      history.scrollRestoration = previous;
    };
  }, [initial, navigate]);

  useLayoutEffect(() => {
    if (!next) return;
    // Wait for the actual CSS exit, never for a timer. Missing or cancelled effects
    // (including a change to reduced motion) must still commit the new page.
    const exit = main.current?.getAnimations?.().find(a =>
      "animationName" in a && a.animationName === "workspace-out");
    let latest = true;
    const finish = () => {
      if (latest) setPages(state => state.next === next ? { current: next, next: null } : state);
    };
    (exit?.finished ?? Promise.resolve()).then(finish, finish);
    return () => { latest = false; };
  }, [next]);

  useLayoutEffect(() => {
    if (current.motion === "intro") return;
    visibleVisit.current = current.visit;
    window.scrollTo({ top: current.top, behavior: "instant" });
    main.current?.focus({ preventScroll: true });
  }, [current]);

  const go: Navigate = (to, filter = "", lowOnly = false) => {
    // Next schedules usePathname in a transition. location is already current on a second click.
    const same = sectionAt(location.pathname, initial) === to;
    const visit = same ? history.state?.skladVisit ?? 0 : ++sequence.current;
    if (!same) history.pushState({ skladVisit: visit }, "", to === "today" ? "/" : "/" + to);
    navigate(to, visit, { filter, lowOnly });
  };

  function skip(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (!main.current || next) return;
    // A native fragment entry has no Next router state. Give it its own scroll position.
    if (location.hash !== "#workspace") {
      positions.current.set(visibleVisit.current, window.scrollY);
      visibleVisit.current = ++sequence.current;
      history.pushState({ skladVisit: visibleVisit.current }, "", "#workspace");
    }
    main.current.focus({ preventScroll: true });
    main.current.scrollIntoView();
  }

  return { active, main, go, skip, page: current, leaving: !!next };
}
