"use client";

import { useSyncExternalStore } from "react";
import { ShareIos } from "./Icons";
import { alreadyInstalled, subscribeInstall } from "@/lib/install";

/**
 * A plain explanation, at the foot of the schedule, of how to keep the site on a home screen —
 * for whoever never meets the offer on the lists page. It asks for nothing and stays closed until
 * opened; once the site is running from a home screen it has nothing left to say.
 */
export function HomeScreenHowTo() {
  const installed = useSyncExternalStore(subscribeInstall, alreadyInstalled, () => true);
  if (installed) return null;

  return (
    <details className="group w-full max-w-[420px] self-center rounded-xl border border-line bg-card px-4 py-3 text-[13px] leading-[1.7] text-muted">
      <summary className="cursor-pointer list-none text-center font-medium text-ink [&::-webkit-details-marker]:hidden">
        איך שומרים את סרט הערב במסך הבית
      </summary>
      <div className="flex flex-col gap-2.5 pt-2.5">
        <p>
          <span className="font-medium text-ink">באייפון (ספארי): </span>
          לוחצים על כפתור השיתוף <ShareIos width={14} height={14} className="inline-block align-[-2px] text-ink" /> שבתחתית המסך, גוללים ובוחרים ״הוספה למסך הבית״, ואז ״הוספה״.
        </p>
        <p>
          <span className="font-medium text-ink">באנדרואיד (כרום): </span>
          לוחצים על שלוש הנקודות בפינה, ובוחרים ״הוספה למסך הבית״ או ״התקנת אפליקציה״.
        </p>
        <p>מכאן האתר נפתח בלחיצה אחת, כמו אפליקציה.</p>
      </div>
    </details>
  );
}
