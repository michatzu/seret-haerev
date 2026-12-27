"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { BottomSheet, SheetOption } from "./BottomSheet";
import { Caret, Locate, Pin } from "./Icons";
import { CITIES, PRECISE_LABEL, distanceKm, type Place } from "@/lib/geo";
import { currentPosition, gotPlace, locationPermission, remembered, savePlace } from "@/lib/placeStore";

/** Far enough from where the list thinks you are to be worth redrawing it. */
const MOVED_KM = 1.5;

/**
 * `label` is what the server could say about the place: a city picked from the list, the city of
 * the connection, or — for a position the device gave on an earlier visit — the area it fell in.
 * Only a position the device has given on this visit is called "my location", because only then
 * is it true: on most phones the permission lapses between visits, and a list drawn around where
 * somebody was yesterday should say so.
 */
export function LocationButton({ label, source, precise, here }: { label: string; source: "cookie" | "ip" | "default"; precise: boolean; here: { lat: number; lng: number } }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The device has confirmed where the viewer is, during this visit. */
  const [live, setLive] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const settled = useRef(false);

  /**
   * Once per load, before anybody has to think about it: ask the device where it is, so the list
   * follows the viewer from city to city instead of staying where they were last time.
   *
   * That is done whenever the permission is granted — and also whenever the viewer has given
   * their position here before and the browser merely will not say, or has let the permission
   * lapse, which phones do between visits. Asking again costs them at most the browser's own
   * question; not asking leaves them looking at yesterday's cinemas. Only an outright refusal is
   * respected. Failing that, a choice this browser remembers is written back as a cookie — the
   * home-screen app and Safari do not share one, and Safari throws away the kind a script writes.
   */
  useEffect(() => {
    if (settled.current) return;
    settled.current = true;
    let cancelled = false;
    (async () => {
      const permission = await locationPermission();
      const usedBefore = precise || remembered()?.label === PRECISE_LABEL;
      if (permission === "granted" || (permission !== "denied" && usedBefore)) {
        const p = await currentPosition();
        if (cancelled) return;
        if (gotPlace(p)) {
          // Somebody who has allowed this once means it: the device wins over a city picked before,
          // and over a guess made from the connection, however close either happens to be today.
          if (precise && distanceKm(p, here) <= MOVED_KM) return setLive(true);
          if (await savePlace(p)) {
            setLive(true);
            router.refresh();
          }
          return;
        }
      }
      if (source === "cookie" || cancelled) return;
      const kept = remembered();
      if (kept && (await savePlace(kept))) router.refresh();
    })();
    return () => { cancelled = true; };
  }, [here, source, precise, router]);

  const choose = (p: Place) => {
    setOpen(false);
    setLive(p.label === PRECISE_LABEL);
    void savePlace(p).then(() => router.refresh());
  };

  /** Asks the device for its position (this is what triggers the browser's permission prompt). */
  const locate = async () => {
    setBusy(true);
    setError(null);
    // The wait here covers the permission dialog too, which is why it is generous: the clock
    // starts when we ask, long before anybody has read the question.
    const p = await currentPosition();
    setBusy(false);
    if (gotPlace(p)) return choose(p);
    setError(
      p === "denied"
        ? "לא ניתנה הרשאת מיקום. אפשר לאשר אותה בהגדרות הדפדפן, או פשוט לבחור עיר מהרשימה."
        : p === "timeout"
          ? "הטלפון לא הספיק לאתר את המיקום. אפשר לנסות שוב, או לבחור עיר מהרשימה."
          : "לא הצלחנו לאתר את המיקום. אפשר לבחור עיר מהרשימה.",
    );
  };

  const onTheSpot = precise && live;
  const shown = onTheSpot ? PRECISE_LABEL : label;
  const title =
    source !== "cookie" ? `מיקום · כרגע ${label}, לפי חיבור האינטרנט`
      : precise && !live ? `מיקום · כרגע ${label}, לפי המיקום האחרון שנשמר`
        : "מיקום";

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="flex min-h-[44px] items-center gap-[5px] py-2 text-[14px] font-medium text-ink" aria-haspopup="dialog">
        <Pin width={15} height={15} className="text-accent" />
        <span>{shown}</span>
        <Caret width={12} height={12} className="text-muted" />
      </button>
      <BottomSheet open={open} onClose={close} title={title}>
        <button type="button" onClick={locate} disabled={busy} className={`flex min-h-[50px] w-full items-center gap-2 px-0.5 text-start text-[16px] font-medium ${onTheSpot ? "text-ink" : "text-accent"}`}>
          <Locate width={18} height={18} />
          <span>{busy ? "מאתר את המיקום…" : "המיקום המדויק שלי"}</span>
        </button>
        {error && <div className="px-0.5 pb-2 text-[13px] text-muted">{error}</div>}
        {CITIES.map((c) => (
          <SheetOption key={c.label} selected={!precise && label === c.label} onSelect={() => choose(c)}>{c.label}</SheetOption>
        ))}
      </BottomSheet>
    </>
  );
}
