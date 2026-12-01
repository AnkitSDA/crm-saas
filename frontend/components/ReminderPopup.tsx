"use client";
import React from "react";
import { useRouter } from "next/navigation";
import { Icon, ic, initials } from "@/components/icons";

export interface ReminderItem {
  id: string; name: string | null; phone: string | null;
  follow_up_at: string | null; status: string; overdue?: boolean;
}

function waLink(phone: string) {
  const digits = phone.replace(/\D/g, "").replace(/^91/, "");
  return `https://wa.me/91${digits.slice(-10)}`;
}

function startOfDay(d: Date) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }

/** Human friendly due label + tone */
function dueInfo(due: Date | null, now: Date) {
  if (!due) return { label: "No time set", tone: "muted" as const };
  const days = Math.round((startOfDay(now).getTime() - startOfDay(due).getTime()) / 86400000);
  const time = due.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (due < now) {
    if (days <= 0) return { label: `Overdue · today ${time}`, tone: "late" as const };
    if (days === 1) return { label: `1 day overdue · ${time}`, tone: "late" as const };
    return { label: `${days} days overdue`, tone: "late" as const };
  }
  if (days === 0) return { label: `Today · ${time}`, tone: "soon" as const };
  if (days === -1) return { label: `Tomorrow · ${time}`, tone: "muted" as const };
  return { label: due.toLocaleDateString([], { day: "2-digit", month: "short" }) + ` · ${time}`, tone: "muted" as const };
}

export default function ReminderPopup({ reminders, onClose }: { reminders: ReminderItem[]; onClose: () => void }) {
  const router = useRouter();
  const now = new Date();
  const isOverdue = (r: ReminderItem) => !!(r.follow_up_at && new Date(r.follow_up_at) < now);
  const sorted = [...reminders].sort((a, b) => {
    const ao = isOverdue(a) ? 0 : 1, bo = isOverdue(b) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    const at = a.follow_up_at ? new Date(a.follow_up_at).getTime() : 0;
    const bt = b.follow_up_at ? new Date(b.follow_up_at).getTime() : 0;
    return at - bt;
  });
  const overdueCount = reminders.filter(isOverdue).length;
  const todayCount = reminders.filter((r) => {
    if (!r.follow_up_at) return false;
    const d = new Date(r.follow_up_at);
    return !isOverdue(r) && startOfDay(d).getTime() === startOfDay(now).getTime();
  }).length;

  const toneClass = {
    late: "text-red-600",
    soon: "text-amber-600",
    muted: "text-zinc-500",
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[88vh] overflow-hidden border border-zinc-200 flex flex-col">
        {/* Header */}
        <div className="px-6 pt-5 pb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
              <Icon d={ic.bell} size={18} />
            </div>
            <div>
              <h2 className="text-[16px] font-semibold text-zinc-900 leading-tight">Follow-ups pending</h2>
              <p className="text-[12px] text-zinc-500 mt-0.5">{reminders.length} lead{reminders.length !== 1 ? "s" : ""} need your attention</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="h-8 w-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 transition">
            <Icon d={ic.x} size={16} />
          </button>
        </div>

        {/* Summary chips */}
        <div className="px-6 pb-4 flex flex-wrap gap-2">
          {overdueCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-red-700 bg-red-50 border border-red-100 rounded-full px-3 py-1">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />{overdueCount} overdue · pehle call karo
            </span>
          )}
          {todayCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-amber-700 bg-amber-50 border border-amber-100 rounded-full px-3 py-1">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{todayCount} due today
            </span>
          )}
        </div>

        {/* List */}
        <div className="px-4 pb-2 space-y-2 overflow-y-auto border-t border-zinc-100 pt-3">
          {sorted.map((r) => {
            const due = r.follow_up_at ? new Date(r.follow_up_at) : null;
            const overdue = isOverdue(r);
            const info = dueInfo(due, now);
            return (
              <div key={r.id}
                className={`flex items-center gap-3 px-3 py-3 rounded-xl border transition ${overdue ? "bg-red-50/60 border-red-100" : "bg-zinc-50 border-zinc-100"}`}>
                <div className={`h-10 w-10 rounded-full flex items-center justify-center text-[13px] font-semibold shrink-0 ${overdue ? "bg-red-100 text-red-700" : "bg-zinc-200 text-zinc-700"}`}>
                  {initials(r.name)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium text-zinc-900 truncate">{r.name || "Unknown"}</p>
                  <p className="text-[12px] text-zinc-500 tabular-nums">{r.phone || "No phone"}</p>
                </div>
                <div className="text-right shrink-0 hidden sm:block">
                  <p className={`text-[12px] font-medium ${toneClass[info.tone]}`}>{info.label}</p>
                  <p className="text-[11px] text-zinc-400 capitalize">{r.status}</p>
                </div>
                {r.phone && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <a href={`tel:${r.phone}`} title="Call" aria-label="Call"
                      className="h-9 w-9 rounded-lg bg-zinc-900 text-white hover:bg-zinc-700 flex items-center justify-center transition">
                      <Icon d={ic.phone} size={15} />
                    </a>
                    <a href={waLink(r.phone)} target="_blank" rel="noreferrer" title="WhatsApp" aria-label="WhatsApp"
                      className="h-9 w-9 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 flex items-center justify-center transition">
                      <Icon d={ic.chat} size={15} />
                    </a>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-zinc-100 flex items-center justify-between gap-3">
          <button onClick={() => { onClose(); router.push("/leads"); }}
            className="text-[13px] font-medium text-zinc-600 hover:text-primary transition">
            Open Leads →
          </button>
          <button onClick={onClose}
            className="text-[13px] font-semibold bg-primary hover:bg-primary/90 text-white rounded-lg px-5 py-2.5 shadow-sm transition">
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
