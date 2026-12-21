"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import api from "@/lib/api";
import useClientAdmin from "@/lib/useClientAdmin";
import AppShell from "@/components/AppShell";
import { Plus_Jakarta_Sans } from "next/font/google";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"], display: "swap" });

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */
const STATUSES = ["new", "contacted", "qualified", "won", "lost"];

const statusColors: Record<string, string> = {
  new: "bg-blue-50 text-blue-700 border border-blue-200",
  contacted: "bg-amber-50 text-amber-700 border border-amber-200",
  qualified: "bg-violet-50 text-violet-700 border border-violet-200",
  won: "bg-emerald-50 text-emerald-700 border border-emerald-200",
  lost: "bg-red-50 text-red-700 border border-red-200",
};

const SOURCE_TABS = [
  { id: "", label: "All" },
  { id: "google_ads", label: "Google Ads", dot: "#059669" },
  { id: "meta_ads", label: "Meta Ads", dot: "#2563eb" },
  { id: "website", label: "Website", dot: "#64748b" },
  { id: "manual", label: "Manual", dot: "#d97706" },
];
const ALWAYS_TABS = ["", "manual"];

const QUICK_NOTES = ["Call not picked", "Interested, call back", "Details sent on WhatsApp", "Not interested"];

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/*
  Responsive grid (div based, table nahi) -> kabhi container se bahar nahi jayega.
  Screen chhoti ho to kam columns dikhte hain, baaki info expand karne par milti hai.
  md:  Lead | Phone | Status
  lg:  + City, Quantity
  xl:  + Source
  2xl: + Email
*/
const GRID =
  "grid items-center gap-3 grid-cols-[minmax(0,1fr)_136px] " +
  "md:grid-cols-[minmax(0,1.6fr)_minmax(150px,1.1fr)_136px] " +
  "lg:grid-cols-[minmax(0,1.5fr)_minmax(150px,1.1fr)_minmax(0,.9fr)_minmax(0,1fr)_136px] " +
  "xl:grid-cols-[minmax(0,1.5fr)_minmax(150px,1.1fr)_minmax(0,.9fr)_minmax(0,1fr)_minmax(0,.8fr)_136px] " +
  "2xl:grid-cols-[minmax(0,1.5fr)_minmax(150px,1.1fr)_minmax(0,1.4fr)_minmax(0,.9fr)_minmax(0,1fr)_minmax(0,.8fr)_136px]";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */
interface Employee { id: string; full_name: string; email: string; role: string; is_active: boolean }
interface Lead {
  assigned_to: string | null;
  form_label: string | null;
  intake_id: string | null;
  answers: Record<string, string> | null;
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  source: string;
  status: string;
  notes: string | null;
  utm_source: string | null;
  utm_campaign: string | null;
  gclid: string | null;
  fbclid?: string | null;
  follow_up_at?: string | null;
  created_at: string;
}

interface Activity {
  id: string;
  note: string;
  activity_type: string;
  created_by: string | null;
  created_at: string | null;
}

interface Reminder {
  id: string;
  name: string | null;
  phone: string | null;
  follow_up_at: string | null;
  status: string;
  overdue: boolean;
}

interface RangeSel { start: Date; end: Date; label: string; }

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */
function parseNotes(notes: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!notes) return result;
  const text = notes.replace(/\s+/g, " ").trim();
  const knownKeys = ["Form", "Message", "Quantity", "Requirement", "City"];
  const keyAlt = knownKeys.join("|");
  const regex = new RegExp(`(${keyAlt})\\s*:\\s*(.+?)(?=\\s+(?:${keyAlt})\\s*:|$)`, "gi");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    result[match[1].toLowerCase()] = match[2].trim();
  }
  return result;
}

function normalizePhone(phone: string | null): string | null {
  if (!phone) return null;
  let digits = phone.replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length >= 10) return digits.slice(-10);
  return digits || null;
}

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function startOfDay(d: Date): Date { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d: Date, n: number): Date { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function sameDay(a: Date, b: Date): boolean { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
function fmtShort(d: Date): string { return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }); }
function allTimeRange(): RangeSel { return { start: new Date(2000, 0, 1), end: addDays(startOfDay(new Date()), 1), label: "All time" }; }

function leadInitials(name: string | null): string {
  const parts = (name || "").replace(/\([^)]*\)/g, " ").split(/\s+/).map((w) => w.replace(/[^A-Za-z\u0900-\u097F]/g, "")).filter(Boolean);
  if (!parts.length) return "?";
  return ((parts[0][0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function timeAgo(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "2-digit", month: "short" });
}

// +919673450146 -> +91 96734 50146
function formatPhone(phone: string | null): string {
  if (!phone) return "";
  const d = phone.replace(/\D/g, "");
  if (d.length === 10) return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
  if (d.length === 12 && d.startsWith("91")) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return phone;
}

const AVATAR_TONES = [
  "bg-rose-100 text-rose-700", "bg-amber-100 text-amber-700", "bg-emerald-100 text-emerald-700", "bg-sky-100 text-sky-700",
  "bg-violet-100 text-violet-700", "bg-teal-100 text-teal-700", "bg-orange-100 text-orange-700", "bg-indigo-100 text-indigo-700",
];
function avatarTone(seed: string | null): string {
  let h = 0;
  for (const c of seed || "?") h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}
const STATUS_STRIPE: Record<string, string> = {
  new: "border-l-blue-500", contacted: "border-l-amber-500", qualified: "border-l-violet-500", won: "border-l-emerald-500", lost: "border-l-red-400",
};
const STATUS_DOT: Record<string, string> = {
  new: "bg-blue-500", contacted: "bg-amber-500", qualified: "bg-violet-500", won: "bg-emerald-500", lost: "bg-red-400",
};

// UTC ISO (Z ke saath) bhejo. DB timestamps timezone-aware hain, isliye IST ka "aaj" 18:30Z (pichhle din) se shuru hota hai.
function toApiIso(d: Date): string {
  return d.toISOString();
}

async function copyText(t: string) {
  try { await navigator.clipboard.writeText(t); toast.success("Copied"); }
  catch { toast.error("Copy nahi hua"); }
}

/* ------------------------------------------------------------------ */
/*  Icons                                                              */
/* ------------------------------------------------------------------ */
const ic = {
  bell: <><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></>,
  calendar: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  clock: <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>,
  phone: <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />,
  mail: <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" /></>,
  chat: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
  trash: <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />,
  note: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" /></>,
  copy: <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
  chevron: <path d="m6 9 6 6 6-6" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
};
function Icon({ d, size = 15, className = "" }: { d: React.ReactNode; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" className={className}>{d}</svg>
  );
}

/* ------------------------------------------------------------------ */
/*  Small components                                                   */
/* ------------------------------------------------------------------ */
function Field({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium text-zinc-400 mb-0.5">{label}</div>
      <div className="text-[13px] font-semibold text-zinc-800 break-words">{value || "-"}</div>
    </div>
  );
}

// Status badge hi dropdown hai -> alag "Action" column ki zarurat nahi
function StatusSelect({ value, onChange }: { value: string; onChange: (s: string) => void }) {
  return (
    <div className="relative w-full" onClick={(e) => e.stopPropagation()}>
      <span className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-1.5 w-1.5 rounded-full ${value === "new" ? "bg-white" : STATUS_DOT[value] || "bg-zinc-400"}`} />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Change status"
        className={`w-full appearance-none cursor-pointer rounded-full pl-6 pr-7 py-1.5 text-[12px] font-semibold capitalize outline-none focus:ring-2 focus:ring-zinc-300 transition ${value === "new" ? "bg-blue-600 text-white border border-blue-600 shadow-sm" : statusColors[value] || "bg-zinc-100 text-zinc-700 border border-zinc-200"}`}
      >
        {STATUSES.map((s) => (
          <option key={s} value={s} className="bg-white text-zinc-800 capitalize">{s.charAt(0).toUpperCase() + s.slice(1)}</option>
        ))}
      </select>
      <Icon d={ic.chevron} size={12} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 opacity-60" />
    </div>
  );
}

// Calendar date-range picker
function DateRangePicker({ range, onChange }: { range: RangeSel; onChange: (r: RangeSel) => void }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => new Date(range.start.getFullYear(), range.start.getMonth(), 1));
  const [tStart, setTStart] = useState<Date | null>(null);
  const [tEnd, setTEnd] = useState<Date | null>(null);
  const [hover, setHover] = useState<Date | null>(null);
  const today = startOfDay(new Date());
  function openPicker() {
    setTStart(null); setTEnd(null); setHover(null);
    const base = range.start.getFullYear() > 2001 ? range.start : today;
    setView(new Date(base.getFullYear(), base.getMonth(), 1));
    setOpen(true);
  }
  function applyRange(s: Date, eInc: Date, label?: string) {
    const start = startOfDay(s), end = addDays(startOfDay(eInc), 1);
    onChange({ start, end, label: label || `${fmtShort(start)} - ${fmtShort(startOfDay(eInc))}` });
    setOpen(false);
  }
  function pickPreset(id: string) {
    const n = new Date();
    if (id === "today") applyRange(today, today, "Today");
    else if (id === "yesterday") { const y = addDays(today, -1); applyRange(y, y, "Yesterday"); }
    else if (id === "7d") applyRange(addDays(today, -6), today, "Last 7 days");
    else if (id === "14d") applyRange(addDays(today, -13), today, "Last 14 days");
    else if (id === "30d") applyRange(addDays(today, -29), today, "Last 30 days");
    else if (id === "90d") applyRange(addDays(today, -89), today, "Last 90 days");
    else if (id === "this") applyRange(new Date(n.getFullYear(), n.getMonth(), 1), today, "This Month");
    else if (id === "last") applyRange(new Date(n.getFullYear(), n.getMonth() - 1, 1), new Date(n.getFullYear(), n.getMonth(), 0), "Last Month");
    else if (id === "all") { onChange(allTimeRange()); setOpen(false); }
  }
  function clickDay(d: Date) {
    if (d > today) return;
    if (!tStart || (tStart && tEnd)) { setTStart(d); setTEnd(null); return; }
    if (d < tStart) { setTStart(d); return; }
    setTEnd(d); applyRange(tStart, d);
  }
  const presets = [
    { id: "today", label: "Today" }, { id: "yesterday", label: "Yesterday" },
    { id: "7d", label: "Last 7 days" }, { id: "14d", label: "Last 14 days" },
    { id: "30d", label: "Last 30 days" }, { id: "90d", label: "Last 90 days" },
    { id: "this", label: "This month" }, { id: "last", label: "Last month" }, { id: "all", label: "All time" },
  ];
  const y = view.getFullYear(), mo = view.getMonth();
  const startWd = new Date(y, mo, 1).getDay(), dim = new Date(y, mo + 1, 0).getDate();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < startWd; i++) cells.push(null);
  for (let dn = 1; dn <= dim; dn++) cells.push(new Date(y, mo, dn));
  const effEnd = tEnd || hover;
  function inR(d: Date) { if (!tStart || !effEnd) return false; const lo = tStart < effEnd ? tStart : effEnd, hi = tStart < effEnd ? effEnd : tStart; return d > lo && d < hi; }
  return (
    <div className="relative inline-block">
      <button onClick={openPicker} className="flex items-center gap-2 border border-zinc-300 rounded px-3 py-1.5 text-[13px] bg-white font-medium text-zinc-700 hover:border-zinc-400 transition">
        <Icon d={ic.calendar} size={13} className="text-zinc-500" /><span>{range.label}</span><span className="text-zinc-400 text-[10px]">▾</span>
      </button>
      {open && (<>
        <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
        <div className="absolute left-0 z-50 mt-1 bg-white border border-zinc-200 rounded-lg shadow-xl flex flex-col sm:flex-row overflow-hidden w-[min(480px,calc(100vw-2rem))]">
          <div className="sm:w-40 border-b sm:border-b-0 sm:border-r border-zinc-100 py-2 grid grid-cols-3 sm:block sm:max-h-[340px] sm:overflow-y-auto">
            {presets.map((p) => (
              <button key={p.id} onClick={() => pickPreset(p.id)}
                className={`w-full text-left px-3 sm:px-4 py-1.5 text-[12px] sm:text-[13px] hover:bg-zinc-50 transition ${range.label === p.label ? "bg-zinc-100 text-zinc-900 font-medium" : "text-zinc-600"}`}>{p.label}</button>
            ))}
          </div>
          <div className="p-4 flex-1 min-w-0">
            <div className="flex items-center justify-between mb-3">
              <button onClick={() => setView(new Date(y, mo - 1, 1))} className="w-7 h-7 rounded hover:bg-zinc-100 text-zinc-600">‹</button>
              <span className="text-[13px] font-semibold text-zinc-800">{MONTHS[mo]} {y}</span>
              <button onClick={() => setView(new Date(y, mo + 1, 1))} className="w-7 h-7 rounded hover:bg-zinc-100 text-zinc-600">›</button>
            </div>
            <div className="grid grid-cols-7 gap-y-1 text-center">
              {WEEKDAYS.map((w, i) => (<div key={i} className="text-[10px] text-zinc-400 font-medium pb-1">{w}</div>))}
              {cells.map((d, i) => {
                if (!d) return <div key={i} />;
                const isStart = tStart && sameDay(d, tStart), isEnd = tEnd && sameDay(d, tEnd);
                const future = d > today, between = inR(d);
                let cls = "text-zinc-700 hover:bg-zinc-100";
                if (future) cls = "text-zinc-300 cursor-default";
                else if (isStart || isEnd) cls = "bg-zinc-900 text-white font-semibold";
                else if (between) cls = "bg-zinc-100 text-zinc-800";
                return (<button key={i} disabled={future} onClick={() => clickDay(d)} onMouseEnter={() => setHover(d)}
                  className={`mx-auto w-8 h-8 rounded text-xs flex items-center justify-center transition ${cls}`}>{d.getDate()}</button>);
              })}
            </div>
            {tStart && !tEnd && <p className="text-[10px] text-zinc-400 mt-3 text-center">Select end date</p>}
          </div>
        </div>
      </>)}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Page                                                               */
/* ------------------------------------------------------------------ */
export default function LeadsPage() {
  const router = useRouter();
  const isAdmin = useClientAdmin();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [sourceCounts, setSourceCounts] = useState<Record<string, number>>({});
  const [rangeTotal, setRangeTotal] = useState(0);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [showReminders, setShowReminders] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", phone: "", email: "", notes: "" });

  const [enabledSources, setEnabledSources] = useState<string[]>(["google_ads", "meta_ads", "website"]);
  const [brand, setBrand] = useState<{ name: string; logo: string; color: string }>({ name: "", logo: "", color: "#111827" });

  const [activities, setActivities] = useState<Activity[]>([]);
  const [newNote, setNewNote] = useState("");
  const [followUpInput, setFollowUpInput] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const [staff, setStaff] = useState<Employee[]>([]);
  const [forms, setForms] = useState<{id: string; label: string}[]>([]);
  const [intake, setIntake] = useState("");
  const [owner, setOwner] = useState("");
  const [firstColumn, setFirstColumn] = useState("");
  const [secondColumn, setSecondColumn] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [range, setRange] = useState<RangeSel>(() => allTimeRange());

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) { router.push("/login"); return; }
    if (localStorage.getItem("role") === "super_admin") { router.push("/agency"); return; }
    fetchTenant();
    fetchForms();
    if (localStorage.getItem("role") === "tenant_admin") {
      api.get("/leads/team").then(r => setStaff(r.data.filter((m: Employee) => m.role === "member" && m.is_active)))
        .catch(() => toast.error("Could not load the team"));
    }
    fetchReminders();
  }, []);

  useEffect(() => {
    const id = setTimeout(fetchLeads, search ? 350 : 0);
    return () => clearTimeout(id);
  }, [search, statusFilter, sourceFilter, range, intake, owner]);

  useEffect(() => { fetchSourceCounts(); }, [range, intake, owner]);

  useEffect(() => {
    const id = setTimeout(fetchStatusCounts, search ? 350 : 0);
    return () => clearTimeout(id);
  }, [search, sourceFilter, range, intake, owner]);

  // Esc se expanded row / reminders band
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setExpandedRow(null); setShowReminders(false); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  async function fetchTenant() {
    try {
      const res = await api.get("/tenant/me");
      const raw = (res.data && res.data.enabled_sources) || "google_ads,meta_ads,website";
      const srcList = String(raw).split(",").map((s: string) => s.trim()).filter(Boolean);
      setEnabledSources(srcList);
      const b = { name: res.data.brand_name || res.data.name || "", logo: res.data.logo_url || "", color: res.data.accent_color || "#111827" };
      setBrand(b);
    } catch {}
  }

  function fetchForms() {
    api.get("/leads/forms").then(r => setForms(r.data)).catch(() => toast.error("Could not load form options"));
  }

  useEffect(() => {
    function refresh() {
      if (document.visibilityState !== "visible") return;
      fetchForms(); fetchLeads(); fetchStatusCounts(); fetchSourceCounts(); fetchReminders();
    }
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => { window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [search, statusFilter, sourceFilter, range, intake, owner]);

  function scope() {
    const query: Record<string,string> = {start: toApiIso(range.start), end: toApiIso(range.end)};
    if (intake) query.intake_id = intake;
    if (owner) query.owner = owner;
    return query;
  }

  async function reassign(lead: Lead, employee: string) {
    try {
      await api.patch(`/leads/${lead.id}`, { assigned_to: employee || null });
      toast.success("Lead owner updated");
      fetchLeads(); fetchStatusCounts(); fetchSourceCounts();
    } catch { toast.error("Could not update the owner. Check that the employee is active."); }
  }

  async function fetchLeads() {
    try {
      const params: Record<string, string> = {
        limit: "5000",
        ...scope(),
      };
      if (search) params.search = search;
      if (statusFilter) params.status = statusFilter;
      if (sourceFilter) params.source = sourceFilter;
      const res = await api.get("/leads/", { params });
      setLeads(res.data.items);
      setTotal(res.data.total);
    } catch (error) {
      const status = (error as {response?: {status: number}}).response?.status;
      if (status === 401 || status === 403) {
        setLeads([]); setReminders([]); setActivities([]);
        router.push("/login");
      } else toast.error("Could not refresh leads. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function fetchSourceCounts() {
    try {
      const res = await api.get("/leads/stats/sources", {
        params: scope(),
      });
      const counts: Record<string, number> = {};
      let totalCount = 0;
      (res.data as Array<{ source: string; count: number }>).forEach((row) => {
        counts[row.source] = row.count;
        totalCount += row.count;
      });
      setSourceCounts(counts);
      setRangeTotal(totalCount);
    } catch {}
  }

  async function fetchStatusCounts() {
    try {
      // Ek hi call mein saare status counts (backend: /leads/stats/status)
      const params = scope();
      if (search) params.search = search;
      if (sourceFilter) params.source = sourceFilter;
      const res = await api.get("/leads/stats/status", { params });
      const c: Record<string, number> = {};
      STATUSES.forEach((st) => { c[st] = Number((res.data || {})[st] || 0); });
      setStatusCounts(c);
    } catch {}
  }

  async function fetchReminders() {
    try {
      const res = await api.get("/leads/reminders/list");
      setReminders(res.data.items || []);
    } catch {}
  }

  async function fetchActivities(leadId: string) {
    try {
      const res = await api.get(`/leads/${leadId}/activities`);
      setActivities(res.data || []);
    } catch {
      setActivities([]);
    }
  }

  function openRow(lead: Lead) {
    if (expandedRow === lead.id) { setExpandedRow(null); return; }
    setExpandedRow(lead.id);
    setNewNote("");
    setFollowUpInput(toLocalInput(lead.follow_up_at));
    fetchActivities(lead.id);
  }

  // Reminder list se seedha us lead par jump
  function jumpToLead(r: Reminder) {
    setShowReminders(false);
    if (!leads.some((l) => l.id === r.id)) {
      setSearch(""); setStatusFilter(""); setSourceFilter(""); setIntake(""); setOwner(""); setFirstColumn(""); setSecondColumn(""); setRange(allTimeRange());
    }
    setExpandedRow(r.id);
    setNewNote("");
    setFollowUpInput(toLocalInput(r.follow_up_at));
    fetchActivities(r.id);
    setTimeout(() => document.getElementById(`lead-${r.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 450);
  }

  async function createLead() {
    try {
      const saved = await api.post("/leads/", { ...form, source: "manual" });
      toast.success(saved.data.routed ? "Lead added and routed to a teammate" : "Lead added");
      fetchStatusCounts();
      setForm({ name: "", phone: "", email: "", notes: "" });
      setShowForm(false);
      fetchLeads();
      fetchSourceCounts();
    } catch {
      toast.error("Failed to add lead");
    }
  }

  // Optimistic update: UI turant badal jata hai, fail hua to wapas
  async function updateStatus(id: string, status: string) {
    setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, status } : l)));
    try {
      await api.patch(`/leads/${id}`, { status });
      toast.success(`Marked ${status}`);
      fetchStatusCounts();
      fetchReminders();
    } catch {
      toast.error("Update failed");
      fetchLeads();
    }
  }

  // override: "Clear" aur presets ke liye (stale state bug fix)
  async function saveFollowUp(leadId: string, override?: string) {
    try {
      const input = override !== undefined ? override : followUpInput;
      const val = input ? input + ":00" : null;
      if (override !== undefined) setFollowUpInput(override);
      await api.patch(`/leads/${leadId}`, { follow_up_at: val });
      toast.success(val ? "Reminder set" : "Reminder cleared");
      fetchLeads();
      fetchReminders();
    } catch {
      toast.error("Could not save reminder");
    }
  }

  async function clearReminder(id: string) {
    setReminders((prev) => prev.filter((r) => r.id !== id));
    try {
      await api.patch(`/leads/${id}`, { follow_up_at: null });
      toast.success("Reminder removed");
      fetchLeads();
    } catch {
      toast.error("Could not remove reminder");
      fetchReminders();
    }
  }

  async function clearAllOverdue() {
    const ids = reminders.filter((r) => isReminderOverdue(r)).map((r) => r.id);
    if (!ids.length) return;
    if (!confirm(`${ids.length} overdue reminders hata du? Leads delete nahi hongi, sirf reminder hatega.`)) return;
    setReminders((prev) => prev.filter((r) => !ids.includes(r.id)));
    try {
      await Promise.all(ids.map((id) => api.patch(`/leads/${id}`, { follow_up_at: null })));
      toast.success("Overdue reminders removed");
      fetchLeads();
    } catch {
      toast.error("Kuch reminders nahi hate");
      fetchReminders();
    }
  }

  function presetReminder(leadId: string, kind: "1h" | "tom" | "3d" | "week") {
    const d = new Date();
    if (kind === "1h") d.setHours(d.getHours() + 1);
    else {
      d.setDate(d.getDate() + (kind === "tom" ? 1 : kind === "3d" ? 3 : 7));
      d.setHours(10, 0, 0, 0);
    }
    saveFollowUp(leadId, toLocalInput(d.toISOString()));
  }

  async function addNote(leadId: string, text?: string) {
    const body = (text ?? newNote).trim();
    if (!body) return;
    setSavingNote(true);
    try {
      await api.post(`/leads/${leadId}/activities`, { note: body, activity_type: "note" });
      setNewNote("");
      fetchActivities(leadId);
      toast.success("Note added");
    } catch {
      toast.error("Could not add note");
    } finally {
      setSavingNote(false);
    }
  }

  async function deleteLead(id: string, name: string | null) {
    const label = name || "this lead";
    if (!confirm(`Delete ${label}? This cannot be undone.`)) return;
    setDeletingId(id);
    try {
      await api.delete(`/leads/${id}`);
      toast.success("Lead deleted");
      fetchStatusCounts();
      setExpandedRow(null);
      fetchLeads();
      fetchSourceCounts();
      fetchReminders();
    } catch {
      toast.error("Delete failed");
    } finally {
      setDeletingId(null);
    }
  }

  function buildDuplicateMap(): Set<string> {
    const phoneToCount: Record<string, number> = {};
    leads.forEach((l) => {
      const np = normalizePhone(l.phone);
      if (np) phoneToCount[np] = (phoneToCount[np] || 0) + 1;
    });
    const dupIds = new Set<string>();
    leads.forEach((l) => {
      const np = normalizePhone(l.phone);
      if (np && phoneToCount[np] > 1) dupIds.add(l.id);
    });
    return dupIds;
  }

  const ownerName = (id: string | null) => {
    const employee = staff.find(m => m.id === id);
    return employee?.full_name || employee?.email || (id ? "Former member" : "Unassigned");
  };
  const answerKeys = Array.from(new Set(leads.flatMap(l => Object.keys(l.answers || {})))).sort();

  function exportCsv() {
    const slug = range.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "all";
    const rows = [
      ["Date", "Name", "Phone", "Email", "City", "Quantity", "Source", "UTM Campaign", "Status", "Follow-up", "Notes", "Form", "Assigned employee", ...answerKeys.map(k => "Form · " + k)],
      ...displayLeads.map((l) => {
        const p = parseNotes(l.notes);
        return [
          new Date(l.created_at).toLocaleString(),
          l.name || "", l.phone || "", l.email || "",
          p.city || "", p.quantity || p.message || p.requirement || "",
          l.source, l.utm_campaign || "", l.status,
          l.follow_up_at ? new Date(l.follow_up_at).toLocaleString() : "",
          (l.notes || "").replace(/\n/g, " | "), l.form_label || "", ownerName(l.assigned_to),
          ...answerKeys.map(k => l.answers?.[k] || ""),
        ];
      }),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/^([\s]*[=+@-])/, "'$1").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `leads-${sourceFilter || "all"}-${slug}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function waLink(phone: string | null) {
    if (!phone) return "#";
    const digits = phone.replace(/\D/g, "").replace(/^91/, "");
    return `https://wa.me/91${digits.slice(-10)}`;
  }

  function getTabCount(tabId: string) {
    if (tabId === "") return rangeTotal;
    return sourceCounts[tabId] || 0;
  }

  const visibleTabs = SOURCE_TABS.filter((t) => ALWAYS_TABS.includes(t.id) || enabledSources.includes(t.id));

  function followUpBadge(lead: Lead) {
    if (!lead.follow_up_at) return null;
    if (lead.status === "won" || lead.status === "lost") return null;
    const due = new Date(lead.follow_up_at);
    const now = new Date();
    let cls = "bg-zinc-100 text-zinc-600";
    let label = due.toLocaleDateString();
    if (due < now) { cls = "bg-red-50 text-red-700 border border-red-200"; label = "Overdue"; }
    else if (due.toDateString() === now.toDateString()) { cls = "bg-amber-50 text-amber-800 border border-amber-200"; label = "Due today"; }
    return <span className={`inline-block text-[10px] px-1.5 py-0.5 rounded ${cls}`}>{label}</span>;
  }

  const nowTs = new Date();
  function isReminderOverdue(r: Reminder) {
    return !!(r.follow_up_at && new Date(r.follow_up_at) < nowTs);
  }
  const overdueCount = reminders.filter((r) => isReminderOverdue(r)).length;
  const todayCount = reminders.filter((r) => {
    if (!r.follow_up_at || isReminderOverdue(r)) return false;
    return new Date(r.follow_up_at).toDateString() === nowTs.toDateString();
  }).length;

  
  const duplicateIds = buildDuplicateMap();

  const _today0 = startOfDay(new Date());
  const _yest0 = addDays(_today0, -1);

  function inRange(iso: string): boolean {
    const d = new Date(iso);
    return d >= range.start && d < range.end;
  }

  function dayLabel(iso: string): string {
    const c0 = startOfDay(new Date(iso));
    if (c0.getTime() === _today0.getTime()) return "Today";
    if (c0.getTime() === _yest0.getTime()) return "Yesterday";
    return new Date(iso).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
  }

  const displayLeads = [...leads]
    .filter((l) => inRange(l.created_at))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const isAllTime = range.label === "All time";
  const groupCounts: Record<string, number> = {};
  displayLeads.forEach((l) => { const g = dayLabel(l.created_at); groupCounts[g] = (groupCounts[g] || 0) + 1; });
  let lastDayLabel: string | null = null;

  const logout = () => { sessionStorage.removeItem("reminderPopupShown"); localStorage.clear(); router.push("/login"); };

  return (
    <AppShell brand={brand} active="/leads" onLogout={logout} isAdmin={isAdmin}
      mobileActions={
        <button onClick={() => setShowReminders((v) => !v)} className="relative text-zinc-300 hover:text-white" aria-label="Follow-ups">
          <Icon d={ic.bell} size={17} />
          {reminders.length > 0 && (
            <span className={`absolute -top-2 -right-2 text-[9px] text-white rounded-full px-1 py-0.5 min-w-[15px] text-center ${overdueCount > 0 ? "bg-red-600" : "bg-amber-500"}`}>{reminders.length}</span>
          )}
        </button>
      }>
      <style>{`@keyframes leadOpen{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}.lead-open{animation:leadOpen .18s ease-out}@media (prefers-reduced-motion:reduce){.lead-open{animation:none}}`}</style>

      {/* min-w-0 = flex parent ke andar content ko phailne se rokta hai (main fix) */}
      <div className={`min-w-0 w-full max-w-full ${jakarta.className}`}>
        {/* Top bar */}
        <div className="bg-white/90 backdrop-blur border-b border-zinc-200/70 px-4 sm:px-6 py-3 flex flex-wrap items-center gap-3 sticky top-0 z-20">
          <h1 className="text-[22px] font-extrabold tracking-tight text-zinc-900 mr-2">{isAdmin ? "Leads" : "My leads"}</h1>
          <div className="flex items-center gap-1.5 flex-wrap">
            {visibleTabs.map((tab) => {
              const isActive = sourceFilter === tab.id;
              return (
                <button key={tab.id} onClick={() => setSourceFilter(tab.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium border transition ${isActive ? "bg-zinc-900 text-white border-zinc-900" : "bg-white text-zinc-600 border-zinc-300 hover:border-zinc-400"}`}>
                  {tab.dot && <span className="w-1.5 h-1.5 rounded-full" style={{ background: isActive ? "#fff" : tab.dot }} />}
                  <span>{tab.label}</span>
                  <span className={`tabular-nums ${isActive ? "text-white/70" : "text-zinc-400"}`}>{getTabCount(tab.id)}</span>
                </button>
              );
            })}
          </div>
          <div className="ml-auto hidden lg:block">
            <button onClick={() => setShowReminders((v) => !v)} className="relative text-zinc-500 hover:text-zinc-800 p-1" title="Follow-up reminders">
              <Icon d={ic.bell} size={17} />
              {reminders.length > 0 && (
                <span className={`absolute -top-1 -right-1 text-[9px] text-white rounded-full px-1 py-0.5 min-w-[15px] text-center ${overdueCount > 0 ? "bg-red-600" : "bg-amber-500"}`}>{reminders.length}</span>
              )}
            </button>
          </div>
        </div>

        <div className="px-4 sm:px-6 py-5 max-w-[1600px] w-full mx-auto">
          {/* Reminder banner */}
          {(overdueCount > 0 || todayCount > 0) && (
            <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 cursor-pointer flex items-center gap-2 hover:bg-amber-100/60 transition"
              onClick={() => setShowReminders((v) => !v)}>
              <Icon d={ic.clock} size={14} className="text-amber-700 shrink-0" />
              <span className="text-[13px] text-amber-900 font-medium">
                {overdueCount > 0 && <span className="text-red-700">{overdueCount} overdue</span>}
                {overdueCount > 0 && todayCount > 0 && " · "}
                {todayCount > 0 && <span>{todayCount} due today</span>}
                {" "}— click to view follow-ups
              </span>
            </div>
          )}

          {/* Reminder panel */}
          {showReminders && (
            <div className="mb-3 rounded-md border border-zinc-200 bg-white p-4 lead-open">
              <div className="flex justify-between items-center mb-2">
                <h3 className="font-semibold text-[13px] text-zinc-800">Pending Follow-ups ({reminders.length})</h3>
                <div className="flex items-center gap-3">{overdueCount > 0 && <button onClick={clearAllOverdue} className="text-xs font-medium text-red-600 hover:underline">Clear all overdue ({overdueCount})</button>}<button onClick={() => setShowReminders(false)} className="text-xs text-zinc-500 hover:underline">Close</button></div>
              </div>
              {reminders.length === 0 ? (
                <p className="text-[13px] text-zinc-400 py-2">No follow-ups scheduled. Set one from any lead's detail view.</p>
              ) : (
                <div className="space-y-1 max-h-72 overflow-y-auto">
                  {reminders.map((r) => {
                    const due = r.follow_up_at ? new Date(r.follow_up_at) : null;
                    const overdue = isReminderOverdue(r);
                    return (
                      <div key={r.id} onClick={() => jumpToLead(r)}
                        className={`flex items-center justify-between gap-3 text-[13px] px-3 py-2 rounded cursor-pointer transition ${overdue ? "bg-red-50 hover:bg-red-100/70" : "bg-zinc-50 hover:bg-zinc-100"}`}>
                        <div className="min-w-0 truncate">
                          <span className="font-medium">{r.name || "Unknown"}</span>
                          <span className="text-zinc-500 ml-2">{r.phone}</span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className={`text-xs ${overdue ? "text-red-700 font-medium" : "text-zinc-600"}`}>
                            {due ? due.toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}
                            {overdue && " (overdue)"}
                          </span>
                          {r.phone && (
                            <a href={`tel:${r.phone}`} onClick={(e) => e.stopPropagation()} className="text-white bg-zinc-700 hover:bg-zinc-600 p-1.5 rounded transition"><Icon d={ic.phone} size={11} /></a>
                          )}
                          <button onClick={(e) => { e.stopPropagation(); clearReminder(r.id); }} title="Remove reminder" aria-label="Remove reminder" className="text-zinc-400 hover:text-red-600 hover:bg-white p-1.5 rounded transition"><Icon d={ic.x} size={12} /></button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Filter bar */}
          <div className="bg-white border border-zinc-200/70 rounded-xl shadow-[0_1px_2px_rgba(16,16,16,0.04)] p-2.5 mb-3 flex flex-wrap gap-2 items-center">
            <DateRangePicker range={range} onChange={(r) => setRange(r)} />
            <div className="h-5 w-px bg-zinc-200 hidden sm:block" />
            {forms.length > 0 && <select className="text-[13px] rounded border border-zinc-200 py-1.5 px-2 max-w-48" aria-label="Filter by form" value={intake} onChange={e => { setIntake(e.target.value); setFirstColumn(""); setSecondColumn(""); }}>
              <option value="">All forms</option>
              {forms.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>}
            {isAdmin && <select className="text-[13px] rounded border border-zinc-200 py-1.5 px-2 max-w-48" aria-label="Filter by owner" value={owner} onChange={e => setOwner(e.target.value)}>
              <option value="">All owners</option><option value="none">Unassigned</option>
              {staff.map(m => <option key={m.id} value={m.id}>{m.full_name || m.email}</option>)}
            </select>}
            <Input placeholder="Search name, phone, email..." value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs h-8 text-[13px] min-w-[160px] flex-1" />
                        <div className="ml-auto flex gap-2">
              {isAdmin && <Button variant="outline" onClick={exportCsv} className="h-8 text-[13px]">Export CSV</Button>}
              <Button onClick={() => setShowForm(!showForm)} className="h-8 text-[13px]">+ Add Lead</Button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-3">
            {STATUSES.map((st) => {
              const active = statusFilter === st;
              return (
                <button key={st} onClick={() => setStatusFilter(active ? "" : st)}
                  className={`text-left rounded-xl border px-4 py-3 transition ${active ? "bg-zinc-900 border-zinc-900 text-white shadow-md" : "bg-white border-zinc-200/70 hover:border-zinc-300 hover:shadow-sm"}`}>
                  <div className={`flex items-center gap-1.5 text-[12px] font-semibold capitalize ${active ? "text-white/80" : "text-zinc-500"}`}>
                    <span className={`h-2 w-2 rounded-full ${STATUS_DOT[st]}`} />{st}
                  </div>
                  <div className="text-[24px] font-extrabold tracking-tight tabular-nums leading-tight mt-0.5">{statusCounts[st] ?? "–"}</div>
                </button>
              );
            })}
          </div>

          <p className="text-zinc-500 text-[12px] mb-2">
            Showing {displayLeads.length} of {total} leads
            {sourceFilter ? <span className="ml-2 text-zinc-700 font-medium">· {SOURCE_TABS.find((t) => t.id === sourceFilter)?.label}</span> : null}
            <span className="ml-2 text-zinc-700 font-medium">· {range.label}</span>
            {duplicateIds.size > 0 && <span className="ml-2 text-amber-700">· {duplicateIds.size} possible duplicate{duplicateIds.size > 1 ? "s" : ""}</span>}
          </p>

          {showForm && (
            <div className="bg-white border border-zinc-200/70 rounded-xl shadow-[0_1px_2px_rgba(16,16,16,0.04)] p-4 mb-3 grid grid-cols-1 sm:grid-cols-2 gap-3 lead-open">
              <Input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <Input placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              <Input placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <Input placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              <Button onClick={createLead}>Save Lead</Button>
              <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          )}

          {/* ---------- Leads list (grid, no horizontal scroll) ---------- */}
          <div className="bg-white rounded-2xl border border-zinc-200/70 shadow-[0_8px_30px_-14px_rgba(16,16,16,0.18)] overflow-hidden text-[13px]">
            {/* Header */}
            <div className={`${GRID} px-5 py-3 bg-zinc-50/80 border-b border-zinc-200 text-[12px] font-semibold text-zinc-400`}>
              <div>Lead</div>
              <div className="hidden md:block">Phone</div>
              <div className="hidden 2xl:block">Email</div>
              {[firstColumn, secondColumn].map((col,i) => (
                <div key={i} className="hidden lg:block">
                  {intake ? <select aria-label={`Display field ${i+1}`} className="w-full bg-transparent text-xs" value={col} onChange={e => (i ? setSecondColumn : setFirstColumn)(e.target.value)}>
                    <option value="">{i ? "Quantity" : "City"}</option>
                    {answerKeys.map(k => <option key={k} value={k}>{k}</option>)}
                  </select> : (i ? "Quantity" : "City")}
                </div>
              ))}
              <div className="hidden xl:block">Source</div>
              <div>Status</div>
            </div>

            {loading && displayLeads.length === 0 && (
              <div>
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="flex items-center gap-3 px-5 py-4 border-b border-zinc-100 animate-pulse">
                    <div className="h-9 w-9 rounded-full bg-zinc-100" />
                    <div className="flex-1 space-y-2"><div className="h-3 w-40 rounded bg-zinc-100" /><div className="h-2.5 w-24 rounded bg-zinc-100" /></div>
                    <div className="h-6 w-28 rounded-full bg-zinc-100" />
                  </div>
                ))}
              </div>
            )}

            {!loading && displayLeads.length === 0 && (
              <div className="text-center py-12 text-zinc-400 text-[13px]">
                {!isAllTime ? "No leads in this period" : (sourceFilter === "meta_ads" ? "No Meta Ads leads yet" : "No leads match these filters")}
              </div>
            )}

            {displayLeads.map((lead) => {
              const parsed = parseNotes(lead.notes);
              const quantity = parsed.quantity || parsed.message || parsed.requirement || "";
              const isExpanded = expandedRow === lead.id;
              const isDuplicate = duplicateIds.has(lead.id);
              const grpLabel = dayLabel(lead.created_at);
              const showGroup = grpLabel !== lastDayLabel;
              lastDayLabel = grpLabel;
              const firstValue = firstColumn ? lead.answers?.[firstColumn] : parsed.city;
              const secondValue = secondColumn ? lead.answers?.[secondColumn] : quantity;
              const srcDot = SOURCE_TABS.find((t) => t.id === lead.source)?.dot;
              const created = new Date(lead.created_at);

              return (
                <div key={lead.id}>
                  {showGroup && (
                    <div className="px-5 py-2 bg-white border-b border-zinc-100 text-[12.5px] font-bold text-zinc-800 flex items-center gap-2">{grpLabel}<span className="text-[11px] font-medium text-zinc-400">{groupCounts[grpLabel]} leads</span></div>
                  )}
                  <div id={`lead-${lead.id}`} className={`border-b border-zinc-100 ${isExpanded ? "bg-zinc-50/70" : ""}`}>
                    {/* Row */}
                    <div
                      className={`${GRID} group px-5 py-3 cursor-pointer transition hover:bg-zinc-50/80 border-l-[3px] ${STATUS_STRIPE[lead.status] || "border-l-zinc-300"} ${isDuplicate && !isExpanded ? "bg-amber-50/40" : ""} ${isExpanded ? "bg-zinc-50" : ""}`}
                      onClick={() => openRow(lead)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => { if (e.key === "Enter") openRow(lead); }}
                    >
                      {/* Lead */}
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={`h-9 w-9 rounded-full ${avatarTone(lead.name)} text-[12px] font-bold flex items-center justify-center shrink-0`}>{leadInitials(lead.name)}</span>
                        <div className="min-w-0">
                          <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[14px] font-bold text-zinc-900">
                            <span className="truncate max-w-full">{lead.name || "-"}</span>
                            {lead.gclid && <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] px-1.5 py-0.5 rounded">gclid</span>}
                            {lead.fbclid && <span className="bg-blue-50 text-blue-700 border border-blue-200 text-[10px] px-1.5 py-0.5 rounded">fbclid</span>}
                            {followUpBadge(lead)}
                            {isDuplicate && <span className="bg-amber-50 text-amber-800 border border-amber-200 text-[10px] px-1.5 py-0.5 rounded">duplicate</span>}
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate">
                            {isAdmin && <span className="text-zinc-600">{ownerName(lead.assigned_to)} · </span>}
                            {timeAgo(lead.created_at)} · {created.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                            
                            <span className="md:hidden">{lead.phone ? ` · ${lead.phone}` : ""}</span>
                          </div>
                        </div>
                      </div>

                      {/* Phone + quick actions (hover) */}
                      <div className="hidden md:flex items-center gap-1.5 min-w-0" onClick={(e) => e.stopPropagation()}>
                        {lead.phone ? (
                          <>
                            <a href={`tel:${lead.phone}`} className="font-semibold text-zinc-800 hover:underline whitespace-nowrap tabular-nums">{formatPhone(lead.phone)}</a>
                            <span className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition shrink-0">
                              <a href={waLink(lead.phone)} target="_blank" rel="noreferrer" title="WhatsApp" className="p-1 rounded text-emerald-700 hover:bg-emerald-50"><Icon d={ic.chat} size={13} /></a>
                              <button onClick={() => copyText(lead.phone as string)} title="Copy number" className="p-1 rounded text-zinc-500 hover:bg-zinc-100"><Icon d={ic.copy} size={13} /></button>
                            </span>
                          </>
                        ) : "-"}
                      </div>

                      {/* Email (2xl) */}
                      <div className="hidden 2xl:block text-xs text-zinc-600 truncate" title={lead.email || ""}>{lead.email || "-"}</div>

                      {/* City (lg) */}
                      <div className="hidden lg:block text-zinc-700 truncate" title={firstValue || ""}>{firstValue || "-"}</div>

                      {/* Quantity (lg) */}
                      <div className="hidden lg:block text-xs min-w-0">
                        {secondValue ? <span className="inline-block max-w-full truncate align-middle bg-primary/10 text-primary px-2.5 py-0.5 rounded-full font-semibold" title={secondValue}>{secondValue}</span> : "-"}
                      </div>

                      {/* Source (xl) */}
                      <div className="hidden xl:flex items-center gap-1.5 text-xs text-zinc-600 capitalize min-w-0">
                        {srcDot && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: srcDot }} />}
                        <span className="truncate">{lead.source.replace("_", " ")}</span>
                      </div>

                      {/* Status = dropdown (Status + Action merged) */}
                      <StatusSelect value={lead.status} onChange={(s) => updateStatus(lead.id, s)} />
                    </div>

                    {/* Expanded panel */}
                    {isExpanded && (
                      <div className="px-4 sm:px-6 pb-5 pt-1 lead-open" onClick={(e) => e.stopPropagation()}>
                        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 min-w-0">
                          {/* Left */}
                          <div className="lg:col-span-2 space-y-3 min-w-0">
                            {/* Stage stepper */}
                            <div className="bg-zinc-100/80 rounded-full p-1 flex flex-wrap gap-0.5">
                              {STATUSES.map((s) => (
                                <button key={s} onClick={() => updateStatus(lead.id, s)}
                                  className={`flex-1 px-3 py-1.5 rounded-full text-[12px] font-semibold capitalize transition ${lead.status === s ? "bg-white shadow-sm text-zinc-900" : "text-zinc-500 hover:text-zinc-800"}`}>
                                  <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1.5 align-middle ${lead.status === s ? STATUS_DOT[s] : "bg-zinc-300"}`} />
                                  {s}
                                </button>
                              ))}
                            </div>

                            {/* Details */}
                            <div className="grid grid-cols-2 gap-x-4 gap-y-4 text-xs bg-white border border-zinc-200/70 rounded-2xl p-5">
                              <Field label="Submitted" value={created.toLocaleString()} />
                              <Field label="Form" value={lead.form_label || parsed.form} />
                              {isAdmin && <label className="col-span-2 text-zinc-500">Assigned employee
                                <select className="w-full mt-1 rounded-lg border p-2 font-medium text-zinc-900" value={lead.assigned_to || ""} onChange={e => reassign(lead, e.target.value)}>
                                  <option value="">Unassigned</option>
                                  {staff.map(m => <option key={m.id} value={m.id}>{m.full_name || m.email}</option>)}
                                </select>
                              </label>}
                              {lead.answers && <div className="col-span-2 border-y border-zinc-100 py-3">
                                <div className="font-semibold mb-2">Form answers</div>
                                {Object.entries(lead.answers).map(([k,v]) => <div key={k} className="grid grid-cols-2 gap-3 py-1 break-words">
                                  <span className="text-zinc-500">{k}</span><span className="whitespace-pre-wrap font-medium">{v}</span>
                                </div>)}
                              </div>}
                              <Field label="Email" value={lead.email} />
                              <Field label="City" value={parsed.city} />
                              <Field label="Quantity" value={quantity} />
                              <Field label="Source" value={lead.source.replace("_", " ")} />
                              <Field label="UTM Source" value={lead.utm_source} />
                              <Field label="UTM Campaign" value={lead.utm_campaign} />
                              <div className="col-span-2 min-w-0">
                                <div className="text-[11px] font-medium text-zinc-400 mb-0.5">Notes (raw)</div>
                                <div className="text-[11px] leading-relaxed text-zinc-600 whitespace-pre-line break-words bg-zinc-50 border border-zinc-200 rounded-lg p-2.5 max-h-28 overflow-y-auto">{lead.notes || "-"}</div>
                              </div>
                            </div>

                            {/* Contact buttons */}
                            <div className="flex gap-2 flex-wrap items-center">
                              {lead.phone && <a href={`tel:${lead.phone}`} className="flex items-center gap-1.5 text-xs bg-zinc-900 text-white px-3 py-1.5 rounded hover:bg-zinc-700 transition"><Icon d={ic.phone} size={12} />Call</a>}
                              {lead.phone && <a href={waLink(lead.phone)} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-xs bg-emerald-700 text-white px-3 py-1.5 rounded hover:bg-emerald-600 transition"><Icon d={ic.chat} size={12} />WhatsApp</a>}
                              {lead.email && <a href={`mailto:${lead.email}`} className="flex items-center gap-1.5 text-xs bg-zinc-600 text-white px-3 py-1.5 rounded hover:bg-zinc-500 transition"><Icon d={ic.mail} size={12} />Email</a>}
                              {isAdmin && (
                                <div className="ml-auto">
                                  <button onClick={() => deleteLead(lead.id, lead.name)} disabled={deletingId === lead.id} className="flex items-center gap-1.5 text-xs bg-white border border-red-300 text-red-700 px-3 py-1.5 rounded hover:bg-red-50 disabled:opacity-50 transition">
                                    <Icon d={ic.trash} size={12} />{deletingId === lead.id ? "Deleting..." : "Delete"}
                                  </button>
                                </div>
                              )}
                            </div>

                            {/* Follow-up */}
                            <div className="bg-white border border-zinc-200/70 rounded-xl p-4">
                              <div className="text-[13px] font-bold text-zinc-800 mb-3 flex items-center gap-2"><span className="h-6 w-6 rounded-lg bg-zinc-100 flex items-center justify-center"><Icon d={ic.clock} size={13} className="text-zinc-500" /></span>Follow-up Reminder</div>
                              <div className="flex flex-wrap gap-1.5 mb-2">
                                {([["1h", "In 1 hour"], ["tom", "Tomorrow 10am"], ["3d", "In 3 days"], ["week", "Next week"]] as const).map(([k, label]) => (
                                  <button key={k} onClick={() => presetReminder(lead.id, k)} className="text-[11px] px-2.5 py-1 rounded-full border border-zinc-200 text-zinc-600 hover:bg-zinc-100 transition">{label}</button>
                                ))}
                              </div>
                              <div className="flex flex-wrap gap-2 items-center">
                                <input type="datetime-local" value={followUpInput} onChange={(e) => setFollowUpInput(e.target.value)} className="border border-zinc-300 rounded px-2 py-1.5 text-xs max-w-full" />
                                <button onClick={() => saveFollowUp(lead.id)} className="text-xs bg-primary text-white px-3.5 py-1.5 rounded-lg hover:bg-primary/90 transition font-medium">Set reminder</button>
                                {lead.follow_up_at && (
                                  <button onClick={() => saveFollowUp(lead.id, "")} className="text-xs text-red-600 hover:underline">Clear</button>
                                )}
                              </div>
                              {lead.follow_up_at && (
                                <div className="text-[11px] text-zinc-500 mt-2">Current: {new Date(lead.follow_up_at).toLocaleString()}</div>
                              )}
                            </div>
                          </div>

                          {/* Right: Notes */}
                          <div className="lg:col-span-3 min-w-0">
                            <div className="bg-white border border-zinc-200/70 rounded-xl p-4 h-full">
                              <div className="text-[13px] font-bold text-zinc-800 mb-3 flex items-center gap-2"><span className="h-6 w-6 rounded-lg bg-zinc-100 flex items-center justify-center"><Icon d={ic.note} size={13} className="text-zinc-500" /></span>Notes & Activity</div>
                              <div className="flex gap-2 mb-2">
                                <input
                                  type="text"
                                  placeholder="What was discussed? e.g. Called, interested in 500 pcs..."
                                  value={newNote}
                                  onChange={(e) => setNewNote(e.target.value)}
                                  onKeyDown={(e) => { if (e.key === "Enter") addNote(lead.id); }}
                                  className="flex-1 min-w-0 border border-zinc-300 rounded px-2 py-1.5 text-xs"
                                />
                                <button onClick={() => addNote(lead.id)} disabled={savingNote || !newNote.trim()} className="text-xs bg-primary text-white px-4 py-1.5 rounded-lg hover:bg-primary/90 disabled:opacity-50 transition font-medium">
                                  {savingNote ? "..." : "Add"}
                                </button>
                              </div>
                              <div className="flex flex-wrap gap-1.5 mb-3">
                                {QUICK_NOTES.map((q) => (
                                  <button key={q} onClick={() => addNote(lead.id, q)} disabled={savingNote} className="text-[11px] px-2.5 py-1 rounded-full border border-zinc-200 text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 transition">+ {q}</button>
                                ))}
                              </div>
                              {activities.length === 0 ? (
                                <p className="text-xs text-zinc-400">No notes yet. Add what was discussed with this lead.</p>
                              ) : (
                                <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                                  {activities.map((a) => (
                                    <div key={a.id} className="text-[13px] border-l-2 border-primary/30 pl-3 py-0.5">
                                      <div className="text-zinc-800 font-medium break-words">{a.note}</div>
                                      <div className="text-[10px] text-zinc-400">
                                        {a.created_by ? <span className="font-medium text-zinc-500">{a.created_by}</span> : null}
                                        {a.created_by && a.created_at ? " · " : ""}
                                        {a.created_at ? new Date(a.created_at).toLocaleString() : ""}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="text-center text-[11px] text-zinc-400 py-5">Powered by <span className="font-medium text-zinc-500">Brandbanalo</span></div>
        </div>
      </div>
    </AppShell>
  );
}