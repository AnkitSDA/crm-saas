"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import api from "@/lib/api";
import AppShell from "@/components/AppShell";
import { Icon, ic, initials } from "@/components/icons";

interface Member {
  id: string;
  full_name: string | null;
  email: string;
  role: string;
  is_active: boolean;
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
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [brand, setBrand] = useState<{ name: string; logo: string; color: string }>({ name: "", logo: "", color: "#111827" });

  const [showAdd, setShowAdd] = useState(false);
  const [fName, setFName] = useState("");
  const [fEmail, setFEmail] = useState("");
  const [fPass, setFPass] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<{ name: string; email: string; pass: string } | null>(null);

  function loadTenant() {
    return api.get("/tenant/me").then((r) => {
      setBrand({
        name: r.data.brand_name || r.data.name || "",
        logo: r.data.logo_url || "",
        color: r.data.accent_color || "#111827",
      });
    }).catch(() => {});
  }
  function loadTeam() {
    return api.get("/leads/team").then((r) => setMembers(r.data || []));
  }

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) { router.push("/login"); return; }
    const role = localStorage.getItem("role");
    if (role === "super_admin") { router.push("/agency"); return; }
    // staff (member) cannot manage team — send them to dashboard
    if (role === "member") { router.push("/dashboard"); return; }
    loadTenant();
    loadTeam().catch(() => router.push("/dashboard")).finally(() => setLoading(false));
  }, []);

  function openAdd() {
    setCreated(null); setFName(""); setFEmail(""); setFPass(""); setShowPass(false);
    setShowAdd(true);
  }
  function closeAdd() { setShowAdd(false); setCreated(null); }

  async function addMember() {
    if (!fName.trim() || !fEmail.trim()) { toast.error("Naam aur email dono zaroori hain"); return; }
    if (fPass.length < 6) { toast.error("Password kam se kam 6 characters ka ho"); return; }
    setSaving(true);
    try {
      await api.post("/leads/team", { full_name: fName.trim(), email: fEmail.trim(), password: fPass });
      setCreated({ name: fName.trim(), email: fEmail.trim().toLowerCase(), pass: fPass });
      setFName(""); setFEmail(""); setFPass("");
      toast.success("Team member add ho gaya");
      loadTeam();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Add failed");
    } finally { setSaving(false); }
  }

  async function removeMember(id: string, name: string | null) {
    if (!confirm(`${name || "Is member"} ko team se hata dein? Iska login band ho jayega.`)) return;
    try {
      await api.delete(`/leads/team/${id}`);
      toast.success("Member removed");
      loadTeam();
    } catch (e: any) {
      toast.error(e?.response?.data?.detail || "Remove failed");
    }
  }

  const copy = (t: string, l: string) => { navigator.clipboard.writeText(t); toast.success(l + " copied"); };
  const logout = () => { sessionStorage.removeItem("reminderPopupShown"); localStorage.clear(); router.push("/login"); };

  if (loading)
    return <div className="flex items-center justify-center min-h-screen text-zinc-400 text-sm bg-[#f6f6f7]">Loading…</div>;

  const admins = members.filter((m) => m.role === "tenant_admin");
  const staff = members.filter((m) => m.role === "member");
  const loginUrl = (typeof window !== "undefined" ? window.location.origin : "") + "/login";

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
            <button onClick={() => removeMember(m.id, m.full_name)}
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
        <button onClick={openAdd}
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
                <p className="text-[22px] leading-none font-semibold tabular-nums text-zinc-900">{s.value}</p>
                <p className="text-[11px] uppercase tracking-wider text-zinc-500 mt-1.5">{s.label}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Members */}
        <div className="bg-white border border-zinc-200/70 rounded-xl shadow-[0_1px_2px_rgba(16,16,16,0.04)] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-100 flex items-center justify-between">
            <div>
              <h2 className="text-[14px] font-semibold text-zinc-900">Members</h2>
              <p className="text-[12px] text-zinc-500">Jo log is CRM mein login kar sakte hain</p>
            </div>
          </div>
          <div>
            {admins.map((m) => renderMember(m))}
            {staff.map((m) => renderMember(m))}
          </div>

          {staff.length === 0 && (
            <div className="m-4 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/60 px-6 py-8 text-center">
              <div className="mx-auto h-12 w-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-3">
                <Icon d={ic.userPlus} size={22} />
              </div>
              <p className="text-[14px] font-medium text-zinc-900">Abhi koi staff nahi</p>
              <p className="text-[12.5px] text-zinc-500 mt-1 max-w-sm mx-auto">
                Apni team ke logon ko add karo — wo apne login se saari leads dekh aur manage kar sakenge.
              </p>
              <button onClick={openAdd}
                className="mt-4 inline-flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-white text-[13px] font-semibold px-4 py-2 rounded-lg shadow-sm transition">
                <Icon d={ic.plus} size={14} />Add first member
              </button>
            </div>
          )}
        </div>

        {/* Permissions */}
        <div className="grid md:grid-cols-2 gap-3">
          <div className="bg-white border border-zinc-200/70 rounded-xl p-5 shadow-[0_1px_2px_rgba(16,16,16,0.04)]">
            <h3 className="text-[13px] font-semibold text-zinc-900 mb-3">Staff kya kar sakte hain</h3>
            <ul className="space-y-2 text-[13px] text-zinc-600">
              {["Saari leads dekhna", "Call, WhatsApp aur email", "Notes aur follow-up reminders", "Lead status badalna"].map((t) => (
                <li key={t} className="flex items-center gap-2.5">
                  <span className="h-5 w-5 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0"><Icon d={ic.check} size={12} /></span>{t}
                </li>
              ))}
            </ul>
          </div>
          <div className="bg-white border border-zinc-200/70 rounded-xl p-5 shadow-[0_1px_2px_rgba(16,16,16,0.04)]">
            <h3 className="text-[13px] font-semibold text-zinc-900 mb-3">Sirf Admin (aap) kar sakte hain</h3>
            <ul className="space-y-2 text-[13px] text-zinc-600">
              {["Lead delete karna", "CSV export", "Manage ROAS (spend & revenue)", "Team aur integration settings"].map((t) => (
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
                    <p className="text-[12.5px] text-zinc-500 mt-0.5">Staff ka login banao. Ye details unhe de dena — wo isse login karenge.</p>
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
                  <p className="text-[12.5px] text-zinc-500 mt-1">Ye details {created.name} ko de do — inse wo login karenge.</p>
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
