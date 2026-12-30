"use client";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import api from "@/lib/api";
import AppShell from "@/components/AppShell";
import { Icon, ic, initials } from "@/components/icons";

function errorText(error: unknown, fallback: string) {
  const detail = (
    error as {
      response?: {
        data?: { detail?: unknown }
      }
    } | null
  )?.response?.data?.detail;

  return typeof detail === "string" && detail.trim()
    ? detail
    : fallback;
}

type Brand = {
  name: string;
  logo: string;
  color: string;
};

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);

  return () => {
    window.removeEventListener("storage", notify);
  };
}

function useCache<T>(key: string) {
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      try {
        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (
          !token ||
          role === "super_admin" ||
          (key === "teamCache" && role === "member")
        ) return null;

        return key === "brandCache"
          ? localStorage.getItem(key)
          : sessionStorage.getItem(
              key + ":" + token.slice(-16)
            );
      } catch {
        return null;
      }
    },
    () => null
  );

  return useMemo(() => {
    try {
      return raw ? JSON.parse(raw) as T : null;
    } catch {
      return null;
    }
  }, [raw]);
}

type AssignmentRules = { enabled: boolean; version: number; web: string[]; meta: string[] };

interface Member {
  id: string;
  full_name: string | null;
  email: string;
  role: string;
  is_active: boolean;
  owned: number;
  created_at: string | null;
}

const AVATAR_TONES = [
  "bg-orange-100 text-orange-700",
  "bg-sky-100 text-sky-700",
  "bg-emerald-100 text-emerald-700",
  "bg-violet-100 text-violet-700",
  "bg-rose-100 text-rose-700",
  "bg-amber-100 text-amber-700",
];
function toneFor(key: string) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}
function joined(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}
function randomPassword() {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 10; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export default function TeamPage() {
  const router = useRouter();

  const cachedMembers =
    useCache<Member[]>("teamCache");

  const [liveMembers, setMembers] =
    useState<Member[] | null>(null);

  const members = liveMembers ??
    (Array.isArray(cachedMembers) ? cachedMembers : []);

  const loading =
    liveMembers === null &&
    !Array.isArray(cachedMembers);


  const cachedBrand = useCache<Brand>("brandCache");

  const [liveBrand, setBrand] =
    useState<Brand | null>(null);

  const brand = liveBrand ?? cachedBrand ?? {
    name: "",
    logo: "",
    color: "#111827"
  };


  const [rules, setRules] = useState<AssignmentRules | null>(null);
  const [draft, setDraft] = useState<AssignmentRules | null>(null);
  const [rulesFailed, setRulesFailed] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [distributing, setDistributing] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [fName, setFName] = useState("");
  const [fEmail, setFEmail] = useState("");
  const [fPass, setFPass] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<{ name: string; email: string; pass: string } | null>(null);


  function loadTenant(signal: AbortSignal) {
    return api.get("/tenant/me", { signal }).then((r) => {
      if (signal.aborted) return;

      const b = {
        name: r.data.brand_name || r.data.name || "",
        logo: r.data.logo_url || "",
        color: r.data.accent_color || "#111827",
      };
      setBrand(b);
      try { localStorage.setItem("brandCache", JSON.stringify(b)); } catch {}
    }).catch(() => {});
  }

  const loadTeam = useCallback((signal?: AbortSignal) => {
    const token = localStorage.getItem("token");

    if (!token) return Promise.resolve();

    return api.get<Member[]>("/leads/team", { signal })
      .then((r) => {

        if (
          signal?.aborted ||
          localStorage.getItem("token") !== token
        ) return;

        const data = r.data || [];

        setMembers(data);

        try {
          sessionStorage.setItem(
            "teamCache:" + token.slice(-16),
            JSON.stringify(data)
          );
        } catch {}
      });

  }, []);


  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) { router.push("/login"); return; }
    const role = localStorage.getItem("role");
    if (role === "super_admin") { router.push("/agency"); return; }
    // staff (member) cannot manage team — send them to dashboard
    if (role === "member") { router.push("/dashboard"); return; }

    const controller = new AbortController();
    const { signal } = controller;

    void loadTenant(signal);
    void api.get<AssignmentRules>("/leads/team/routing", { signal }).then(({ data }) => {
      if (signal.aborted || localStorage.getItem("token") !== token) return;
      setRules(data);
      setRulesFailed(false);
    }).catch(() => { if (!signal.aborted) setRulesFailed(true); });

    void loadTeam(signal).catch(() => {
      if (!signal.aborted) router.push("/dashboard");
    });

    return () => controller.abort();

  }, [router, loadTeam]);


  async function distribute() {
    if (!rules || draft || savingRules) return;
    const scope = rules.enabled ? "Google Ads, Website and Meta Ads" : "all sources";
    if (!confirm(`Assign up to 1,000 open, unassigned leads from ${scope} using saved rules? Leads with owners and closed leads will stay unchanged.`)) return;
    setDistributing(true);
    try {
      const result = await api.post("/leads/distribute");
      toast.success(`Assigned ${result.data.assigned} leads`);
      await loadTeam();
    } catch (e) { toast.error(errorText(e, "Could not distribute leads. Refresh the team to check.")); }
    finally { setDistributing(false); }
  }

  function openAdd() {
    setCreated(null); setFName(""); setFEmail(""); setFPass(""); setShowPass(false);
    setShowAdd(true);
  }
  function closeAdd() { setShowAdd(false); setCreated(null); }

  async function addMember() {
    if (!fName.trim() || !fEmail.trim()) { toast.error("Name and email are required"); return; }
    if (fPass.length < 6) { toast.error("Password must be at least 6 characters"); return; }
    setSaving(true);
    try {
      await api.post("/leads/team", { full_name: fName.trim(), email: fEmail.trim(), password: fPass });
      setCreated({ name: fName.trim(), email: fEmail.trim().toLowerCase(), pass: fPass });
      setFName(""); setFEmail(""); setFPass("");
      toast.success("Team member added");
      loadTeam();
    } catch (e: unknown) {
      toast.error(errorText(e, "Add failed"));
    } finally { setSaving(false); }
  }

  async function removeMember(id: string, name: string | null) {
    if (!confirm(`Remove ${name || "this member"} from the team? Their leads will become unassigned and remain visible to admins.`)) return;
    const previous = members;
    setMembers((list) => (list ?? members).filter((m) => m.id !== id)); // instant UI, rolled back on failure
    try {
      await api.delete(`/leads/team/${id}`);
      toast.success("Member removed");
      loadTeam().catch(() => {});
    } catch (e: unknown) {
      setMembers(previous);
      toast.error(errorText(e, "Remove failed"));
    }
  }

  const copy = (t: string, l: string) => { navigator.clipboard.writeText(t); toast.success(l + " copied"); };
  const logout = () => { sessionStorage.removeItem("reminderPopupShown"); localStorage.clear(); router.push("/login"); };


  const admins = members.filter((m) => m.role === "tenant_admin");
  const staff = members.filter((m) => m.role === "member");
  const active = staff.filter(m => m.is_active);
  const config = draft ?? rules;
  const hasPool = (key: "web" | "meta") => active.some(m => config?.[key].includes(m.id));
  const editsLocked = savingRules || distributing || saving || !liveMembers || !rules;
  const canDistribute = !!rules && !draft && !editsLocked && active.length > 0 &&
    (!rules.enabled || hasPool("web") || hasPool("meta"));

  function togglePool(key: "web" | "meta", id: string) {
    if (!config) return;
    const ids = config[key];
    setDraft({ ...config, [key]: ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id] });
  }

  async function saveRules() {
    if (!draft || editsLocked) return;
    if (!draft.enabled && rules?.enabled &&
        !confirm("Use one rotation for all active staff again, including manual entries?")) return;
    const selected = (key: "web" | "meta") => active.filter(m => draft[key].includes(m.id)).map(m => m.id);
    const token = localStorage.getItem("token");
    setSavingRules(true);
    try {
      const { data } = await api.put<AssignmentRules>("/leads/team/routing", {
        ...draft, web: selected("web"), meta: selected("meta"),
      });
      if (token !== localStorage.getItem("token")) return;
      setRules(data);
      setDraft(null);
      toast.success("Assignment settings saved");
    } catch (e) { toast.error(errorText(e, "Could not save assignment settings.")); }
    finally { setSavingRules(false); }
  }

  const loginUrl = (typeof window !== "undefined" ? window.location.origin : "") + "/login";

  const showSkeleton = loading && members.length === 0;
  const stats = [
    { label: "Total members", value: members.length, icon: ic.team },
    { label: "Admins", value: admins.length, icon: ic.shield },
    { label: "Staff", value: staff.length, icon: ic.userPlus },
  ];

  const renderMember = (m: Member) => {
    const isAdminRole = m.role === "tenant_admin";
    return (
      <div key={m.id} className="flex items-center gap-4 px-5 py-3.5 border-t border-zinc-100 first:border-t-0 hover:bg-zinc-50/70 transition">
        <div className={`h-10 w-10 rounded-full flex items-center justify-center text-[13px] font-semibold shrink-0 ${toneFor(m.email)}`}>
          {initials(m.full_name || m.email)}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium text-zinc-900 truncate">{m.full_name || "—"}</p>
          <p className="text-[12px] text-zinc-500 truncate">{m.email}</p>
          {!isAdminRole && <p className="text-xs text-indigo-700">{m.owned} assigned · {m.is_active ? "Active" : "Inactive"}</p>}
        </div>
        <div className="hidden md:block text-[12px] text-zinc-400 w-32 text-right">Joined {joined(m.created_at)}</div>
        <span className={`inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-full border ${
          isAdminRole ? "bg-primary/10 text-primary border-primary/20" : "bg-zinc-100 text-zinc-600 border-zinc-200"}`}>
          {isAdminRole && <Icon d={ic.shield} size={11} />}{isAdminRole ? "Admin" : "Staff"}
        </span>
        <div className="w-24 text-right">
          {isAdminRole ? (
            <span className="text-[11px] text-zinc-300">Owner</span>
          ) : (
            <button disabled={editsLocked || !!draft} onClick={() => removeMember(m.id, m.full_name)}
              className="inline-flex items-center gap-1.5 text-[12px] font-medium text-red-600 hover:bg-red-50 px-2.5 py-1.5 rounded-lg transition">
              <Icon d={ic.trash} size={13} />Remove
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <AppShell brand={brand} active="/team" onLogout={logout} isAdmin={true}>
      {/* Top bar */}
      <div className="bg-white/90 backdrop-blur border-b border-zinc-200/70 px-4 sm:px-6 py-3 flex flex-wrap items-center gap-3 sticky top-0 z-20">
        <h1 className="text-[18px] font-semibold tracking-tight text-zinc-900">Team</h1>
        <span className="text-[12px] text-zinc-500 bg-zinc-100 rounded-full px-2.5 py-0.5">{members.length} member{members.length !== 1 ? "s" : ""}</span>
        <button disabled={editsLocked || !!draft} onClick={openAdd}
          className="ml-auto flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-white text-[13px] font-semibold px-4 py-2 rounded-lg shadow-sm transition">
          <Icon d={ic.plus} size={14} />Add Member
        </button>
      </div>

      <div className="px-4 sm:px-6 py-6 max-w-[1000px] w-full mx-auto flex-1 space-y-5">
        {/* Stats */}
        <div className="grid grid-cols-3 gap-3">
          {stats.map((s) => (
            <div key={s.label} className="bg-white border border-zinc-200/70 rounded-xl px-4 py-3.5 shadow-[0_1px_2px_rgba(16,16,16,0.04)] flex items-center gap-3">
              <span className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0"><Icon d={s.icon} size={18} /></span>
              <div>
                {showSkeleton ? <div className="h-[22px] w-8 rounded bg-zinc-200 animate-pulse" /> : <p className="text-[22px] leading-none font-semibold tabular-nums text-zinc-900">{s.value}</p>}
                <p className="text-[11px] uppercase tracking-wider text-zinc-500 mt-1.5">{s.label}</p>
              </div>
            </div>
          ))}
        </div>

        <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Lead assignment</h2>
            {rules && <span role="status" className="text-xs font-medium text-zinc-600">
              {draft ? "Unsaved changes" : rules.enabled ? "By source" : "All active staff"}
            </span>}
          </div>
          {!config ? <p role="status" className="text-sm">
            {rulesFailed ? "Could not load assignment rules. Refresh before making changes." : "Loading rules…"}
          </p> : <>
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={config.enabled} disabled={editsLocked}
                onChange={e => setDraft({ ...config, enabled: e.target.checked })} />
              Assign leads by source
            </label>
            {config.enabled ? <>
              <p className="text-xs text-zinc-600">Google Ads and website leads go to the same staff in turn. Meta leads rotate separately. Manual leads stay with the employee who adds them. Admin entries start unassigned.</p>
              {active.map(m => (
                <fieldset key={m.id} disabled={editsLocked} className="flex flex-wrap gap-x-6 gap-y-2 border-t border-zinc-100 pt-2 text-sm">
                  <legend className="font-medium break-all">{m.full_name || m.email} <span className="text-xs font-normal text-zinc-500">{m.full_name && m.email}</span></legend>
                  {(["web", "meta"] as const).map(key => (
                    <label key={key} className="flex items-center gap-2 py-1">
                      <input type="checkbox" checked={config[key].includes(m.id)} onChange={() => togglePool(key, m.id)} />
                      {key === "web" ? "Google Ads + Website" : "Meta Ads"}
                    </label>
                  ))}
                </fieldset>
              ))}
              {(!hasPool("web") || !hasPool("meta")) && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                {[!hasPool("web") && "Google Ads + Website", !hasPool("meta") && "Meta Ads"].filter(Boolean).join(" and ")} leads will stay unassigned until you select staff and save.
              </p>}
              <p className="text-xs text-zinc-600">Other sources stay unassigned. Adding a member does not change saved selections.</p>
            </> : <p className="text-xs text-zinc-600">All active staff receive new leads in turn, including manual entries. To set up separate groups, save source routing before adding employees.</p>}
            {draft && <div className="flex flex-wrap items-center gap-3 text-xs">
              <button disabled={editsLocked} onClick={saveRules} className="rounded-lg bg-primary px-4 py-2 font-semibold text-white disabled:opacity-50">{savingRules ? "Saving…" : "Save rules"}</button>
              <button disabled={savingRules} onClick={() => setDraft(null)} className="rounded-lg border px-4 py-2">Discard</button>
              <span>Save or discard before changing the team.</span>
            </div>}
          </>}
          <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4">
            <p className="min-w-48 flex-1 text-xs text-zinc-600">Use saved rules for up to 1,000 open leads without an owner. Existing owners and closed leads stay unchanged.</p>
            <button disabled={!canDistribute} onClick={distribute} className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">{distributing ? "Assigning…" : "Distribute unassigned leads"}</button>
          </div>
        </section>
        {/* Members */}
        <div className="bg-white border border-zinc-200/70 rounded-xl shadow-[0_1px_2px_rgba(16,16,16,0.04)] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-100 flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-zinc-900">Members</h2>
              <p className="text-[12px] text-zinc-500">People who can sign in to this CRM</p>
            </div>
          </div>
          <div>
            {showSkeleton && [0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-3.5 border-t border-zinc-100 first:border-t-0">
                <div className="h-10 w-10 rounded-full bg-zinc-200 animate-pulse" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-40 rounded bg-zinc-200 animate-pulse" />
                  <div className="h-3 w-56 rounded bg-zinc-100 animate-pulse" />
                </div>
                <div className="h-6 w-16 rounded-full bg-zinc-100 animate-pulse" />
              </div>
            ))}
            {admins.map((m) => renderMember(m))}
            {staff.map((m) => renderMember(m))}
          </div>

          {!loading && staff.length === 0 && (
            <div className="m-4 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/60 px-6 py-8 text-center">
              <div className="mx-auto h-12 w-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-3">
                <Icon d={ic.userPlus} size={22} />
              </div>
              <p className="text-[14px] font-medium text-zinc-900">No staff members yet</p>
              <p className="text-[12.5px] text-zinc-500 mt-1 max-w-sm mx-auto">
                Add employees, then check the assignment rules above. Employees see only their own leads.
              </p>
              <button disabled={editsLocked || !!draft} onClick={openAdd}
                className="mt-4 inline-flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-white text-[13px] font-semibold px-4 py-2 rounded-lg shadow-sm transition">
                <Icon d={ic.plus} size={14} />Add first member
              </button>
            </div>
          )}
        </div>

        {/* Permissions */}
        <div className="grid md:grid-cols-2 gap-3">
          <div className="bg-white border border-zinc-200/70 rounded-xl p-5 shadow-[0_1px_2px_rgba(16,16,16,0.04)]">
            <h3 className="text-[13px] font-semibold text-zinc-900 mb-3">What staff can do</h3>
            <ul className="space-y-2 text-[13px] text-zinc-600">
              {["View only leads assigned to them", "Call, WhatsApp and email leads", "Add notes and follow-up reminders", "Update lead status"].map((t) => (
                <li key={t} className="flex items-center gap-2.5">
                  <span className="h-5 w-5 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0"><Icon d={ic.check} size={12} /></span>{t}
                </li>
              ))}
            </ul>
          </div>
          <div className="bg-white border border-zinc-200/70 rounded-xl p-5 shadow-[0_1px_2px_rgba(16,16,16,0.04)]">
            <h3 className="text-[13px] font-semibold text-zinc-900 mb-3">Admin only</h3>
            <ul className="space-y-2 text-[13px] text-zinc-600">
              {["Delete leads", "Export leads to CSV", "Manage ROAS (ad spend and revenue)", "Team and integration settings"].map((t) => (
                <li key={t} className="flex items-center gap-2.5">
                  <span className="h-5 w-5 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0"><Icon d={ic.shield} size={11} /></span>{t}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Add member modal */}
      {showAdd && (
        <div className="fixed inset-0 bg-black/55 backdrop-blur-[2px] flex items-center justify-center z-50 p-4" onClick={closeAdd}>
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            {!created ? (
              <>
                <div className="px-6 pt-6 pb-4 flex items-start gap-3">
                  <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0"><Icon d={ic.userPlus} size={18} /></div>
                  <div className="flex-1">
                    <h2 className="text-[17px] font-semibold text-zinc-900 leading-tight">Add team member</h2>
                    <p className="text-[12.5px] text-zinc-500 mt-0.5">Create a login for a staff member. Share these details with them so they can sign in.</p>
                  </div>
                  <button onClick={closeAdd} aria-label="Close" className="h-8 w-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 transition"><Icon d={ic.x} size={16} /></button>
                </div>
                <div className="px-6 pb-2 space-y-3.5">
                  <div>
                    <label className="text-[12px] font-medium text-zinc-700">Full name</label>
                    <input className="mt-1 w-full border border-zinc-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition" value={fName} onChange={(e) => setFName(e.target.value)} placeholder="e.g. Rahul Sharma" />
                  </div>
                  <div>
                    <label className="text-[12px] font-medium text-zinc-700">Login email</label>
                    <input type="email" className="mt-1 w-full border border-zinc-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition" value={fEmail} onChange={(e) => setFEmail(e.target.value)} placeholder="rahul@example.com" />
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="text-[12px] font-medium text-zinc-700">Password <span className="text-zinc-400 font-normal">(min 6)</span></label>
                      <button type="button" onClick={() => { setFPass(randomPassword()); setShowPass(true); }} className="text-[12px] font-medium text-primary hover:underline">Generate</button>
                    </div>
                    <div className="relative mt-1">
                      <input type={showPass ? "text" : "password"} className="w-full border border-zinc-300 rounded-lg pl-3 pr-10 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition" value={fPass} onChange={(e) => setFPass(e.target.value)} placeholder="Set a password" />
                      <button type="button" onClick={() => setShowPass((v) => !v)} aria-label={showPass ? "Hide password" : "Show password"} className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700">
                        <Icon d={showPass ? ic.eyeOff : ic.eye} size={16} />
                      </button>
                    </div>
                  </div>
                </div>
                <div className="flex gap-2 px-6 py-5">
                  <button onClick={closeAdd} className="flex-1 border border-zinc-300 rounded-lg py-2.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 transition">Cancel</button>
                  <button onClick={addMember} disabled={saving}
                    className="flex-1 bg-primary hover:bg-primary/90 text-white rounded-lg py-2.5 text-sm font-semibold shadow-sm disabled:opacity-50 transition">
                    {saving ? "Adding…" : "Add Member"}</button>
                </div>
              </>
            ) : (
              <>
                <div className="px-6 pt-7 pb-3 text-center">
                  <div className="mx-auto h-12 w-12 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mb-3"><Icon d={ic.check} size={24} /></div>
                  <h2 className="text-[17px] font-semibold text-zinc-900">Member added!</h2>
                  <p className="text-[12.5px] text-zinc-500 mt-1">Share these details with {created.name} so they can sign in.</p>
                </div>
                <div className="px-6 space-y-2">
                  {[
                    ["Login URL", loginUrl],
                    ["Email", created.email],
                    ["Password", created.pass],
                  ].map(([label, val]) => (
                    <div key={label as string} className="bg-zinc-50 rounded-lg px-3.5 py-2.5 border border-zinc-200">
                      <div className="text-[11px] text-zinc-500">{label}</div>
                      <div className="flex gap-2 items-center">
                        <code className="text-[13px] text-zinc-800 truncate flex-1">{val}</code>
                        <button onClick={() => copy(String(val), label as string)} aria-label={`Copy ${label}`} className="text-zinc-400 hover:text-primary shrink-0 transition"><Icon d={ic.copy} size={14} /></button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2 px-6 py-5">
                  <button onClick={() => copy(`Login: ${loginUrl}\nEmail: ${created.email}\nPassword: ${created.pass}`, "Login details")}
                    className="flex-1 border border-zinc-300 rounded-lg py-2.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 transition">Copy all</button>
                  <button onClick={closeAdd} className="flex-1 bg-primary hover:bg-primary/90 text-white rounded-lg py-2.5 text-sm font-semibold shadow-sm transition">Done</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}