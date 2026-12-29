"use client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import api from "@/lib/api";
import useClientAdmin from "@/lib/useClientAdmin";
import AppShell from "@/components/AppShell";
import { Icon, ic } from "@/components/icons";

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

interface Tenant {
  id: string;
  name: string;
  slug: string;
  plan: string;
  api_key?: string;
  brand_name?: string;
  logo_url?: string;
  accent_color?: string;
}

function SectionCard({ icon, title, desc, children, tone = "default" }: {
  icon: React.ReactNode; title: string; desc?: string; children: React.ReactNode; tone?: "default" | "danger";
}) {
  const danger = tone === "danger";
  return (
    <section className={`bg-white rounded-xl border shadow-[0_1px_2px_rgba(16,16,16,0.04)] overflow-hidden ${danger ? "border-red-200" : "border-zinc-200/70"}`}>
      <div className={`flex items-center gap-3 px-5 py-4 border-b ${danger ? "border-red-100 bg-red-50/50" : "border-zinc-100"}`}>
        <span className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${danger ? "bg-red-100 text-red-600" : "bg-primary/10 text-primary"}`}>
          <Icon d={icon} size={17} />
        </span>
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold text-zinc-900 leading-tight">{title}</h2>
          {desc && <p className="text-[12px] text-zinc-500 mt-0.5">{desc}</p>}
        </div>
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const isAdmin = useClientAdmin();

  const cachedTenant =
    useCache<Tenant>("settingsCache");

  const [liveTenant, setTenant] =
    useState<Tenant | null>(null);

  const tenant = liveTenant ?? cachedTenant;

  const [loading, setLoading] = useState(true);
  const [revealKey, setRevealKey] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [cleaningDuplicates, setCleaningDuplicates] = useState(false);
  const [showWipe, setShowWipe] = useState(false);
  const [wipeText, setWipeText] = useState("");
  const [wipeSpends, setWipeSpends] = useState(false);
  const [wiping, setWiping] = useState(false);

  const cachedBrand = useCache<Brand>("brandCache");

  const [liveBrand, setBrand] =
    useState<Brand | null>(null);

  const brand = liveBrand ?? cachedBrand ?? {
    name: "",
    logo: "",
    color: "#111827"
  };


  const webhookUrl =
    (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000") + "/webhooks/form";


  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) { router.push("/login"); return; }
    if (localStorage.getItem("role") === "super_admin") { router.push("/agency"); return; }

    const key = "settingsCache:" + token.slice(-16);

    const controller = new AbortController();
    const { signal } = controller;

    api.get<Tenant>("/tenant/me", { signal })
      .then((r) => {
        if (
          signal.aborted ||
          localStorage.getItem("token") !== token
        ) return;

        setTenant(r.data);
        const b = {
          name: r.data.brand_name || r.data.name || "",
          logo: r.data.logo_url || "",
          color: r.data.accent_color || "#111827",
        };
        setBrand(b);
        try {
          localStorage.setItem("brandCache", JSON.stringify(b));
          const safe = { ...r.data };
          delete safe.api_key;
          sessionStorage.setItem(key, JSON.stringify(safe));
        } catch {}
      })
      .catch((e) => {
        if (signal.aborted) return;
        if (e?.response?.status === 401) router.push("/login");
        else toast.error("Could not load settings. Please refresh the page.");
      })

      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });

    return () => controller.abort();

  }, [router]);


  async function regenerate() {
    if (!confirm("Regenerate API key? Your WordPress integration will stop working until you update the key there."))
      return;
    setRegenerating(true);
    try {
      const r = await api.post("/tenant/regenerate-key");
      setTenant((t) => (t ? { ...t, api_key: r.data.api_key } : t));
      toast.success("API key regenerated. Update your WordPress site now.");
    } catch {
      toast.error("Failed to regenerate key");
    } finally {
      setRegenerating(false);
    }
  }


  async function cleanupDuplicates() {
    if (!confirm("Scan all leads for duplicates (same phone number) and merge them?\n\nThe most worked lead is kept, notes move to it, other copies are deleted. This cannot be undone."))
      return;
    setCleaningDuplicates(true);
    try {
      const r = await api.post("/leads/cleanup/duplicates");
      const { deleted, kept } = r.data;
      if (deleted === 0) {
        toast.success("No duplicates found. Your leads are clean!");
      } else {
        toast.success(`Removed ${deleted} duplicate${deleted > 1 ? "s" : ""}. ${kept} unique leads kept.`);
      }
    } catch {
      toast.error("Cleanup failed. Try again.");
    } finally {
      setCleaningDuplicates(false);
    }
  }

  async function wipeAllLeads() {
    setWiping(true);
    try {
      const r = await api.post("/leads/delete-all", { confirm: wipeText, include_spends: wipeSpends });
      const { deleted_leads, deleted_spends } = r.data;
      toast.success(
        `Deleted ${deleted_leads} lead${deleted_leads !== 1 ? "s" : ""}` +
        (wipeSpends ? ` and ${deleted_spends} ad spend entr${deleted_spends !== 1 ? "ies" : "y"}` : "") + "."
      );
      // Clear saved dashboard copies so old numbers do not flash on the next visit
      try {
        Object.keys(sessionStorage)
          .filter((k) => k.startsWith("dashLeads:") || k.startsWith("dashSpends:"))
          .forEach((k) => sessionStorage.removeItem(k));
      } catch {}
      setShowWipe(false); setWipeText(""); setWipeSpends(false);
    } catch (e: unknown) {
      toast.error(errorText(e, "Could not delete leads. Please try again."));
    } finally {
      setWiping(false);
    }
  }

  function copy(text: string, label: string) {
    navigator.clipboard.writeText(text);
    toast.success(label + " copied");
  }

  const logout = () => { sessionStorage.removeItem("reminderPopupShown"); localStorage.clear(); router.push("/login"); };

  if (!tenant) {
    return (
      <AppShell brand={brand} active="/settings" onLogout={logout} isAdmin={isAdmin}>
        <div className="bg-white/90 backdrop-blur border-b border-zinc-200/70 px-4 sm:px-6 py-3 sticky top-0 z-20">
          <h1 className="text-[18px] font-semibold tracking-tight text-zinc-900">Settings</h1>
        </div>
        <div className="px-4 sm:px-6 py-6 max-w-[860px] w-full mx-auto flex-1 space-y-5">
          {loading ? (
            <>
              <div className="h-44 rounded-xl bg-white border border-zinc-200/70 animate-pulse" />
              <div className="h-56 rounded-xl bg-white border border-zinc-200/70 animate-pulse" />
              <div className="h-40 rounded-xl bg-white border border-zinc-200/70 animate-pulse" />
            </>
          ) : (
            <p className="text-sm text-zinc-500">Settings could not be loaded. Please refresh the page.</p>
          )}
        </div>
      </AppShell>
    );
  }

  const isActivePlan = (tenant.plan || "").toLowerCase() === "active";
  const steps = [
    <>Ask your agency for a separate CRM form ID for each website form.</>,
    <>Install the BrandBanalo CRM Forms plugin. Disable any old forwarding snippet for the same form before switching.</>,
    <>Set the backend URL and client key in wp-config.php. Keep this key private.</>,
    <>In WordPress Settings → BrandBanalo CRM, pair the Contact Form 7 ID or Elementor form name with its CRM form ID and list the allowed fields.</>,
    <>Send a test enquiry and confirm its form name, answers and assigned employee on the Leads page.</>,
  ];

  const ghostBtn = "text-[13px] font-medium border border-zinc-300 rounded-lg px-3.5 py-2 text-zinc-700 hover:bg-zinc-50 transition inline-flex items-center gap-1.5";

  return (
    <AppShell brand={brand} active="/settings" onLogout={logout} isAdmin={isAdmin}>
      <div className="bg-white/90 backdrop-blur border-b border-zinc-200/70 px-4 sm:px-6 py-3 sticky top-0 z-20">
        <h1 className="text-[18px] font-semibold tracking-tight text-zinc-900">Settings</h1>
      </div>

      <div className="px-4 sm:px-6 py-6 max-w-[860px] w-full mx-auto flex-1 space-y-5">
        {/* Business */}
        <SectionCard icon={ic.building} title="Business" desc="Your workspace details">
          <div className="flex items-center gap-4 mb-5">
            {brand.logo ? (
              <Image key={brand.logo} unoptimized width={56} height={56} src={brand.logo} alt="" className="h-14 w-14 rounded-xl object-cover border border-zinc-200 bg-white"
                onError={(e) => { e.currentTarget.style.display = "none"; }} />
            ) : (
              <div className="h-14 w-14 rounded-xl bg-primary text-white flex items-center justify-center text-xl font-bold">
                {(tenant.name || "C").charAt(0).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-[17px] font-semibold text-zinc-900 truncate">{tenant.name}</p>
              <span className={`mt-1 inline-flex items-center gap-1.5 text-[11px] font-medium rounded-full px-2.5 py-0.5 border capitalize ${
                isActivePlan ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-zinc-100 text-zinc-600 border-zinc-200"}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${isActivePlan ? "bg-emerald-500" : "bg-zinc-400"}`} />
                {(tenant.plan || "").toLowerCase()} plan
              </span>
            </div>
          </div>
          <div className="rounded-lg bg-zinc-50 border border-zinc-200 px-3.5 py-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] text-zinc-500">Tenant ID</p>
              <p className="font-mono text-[12px] text-zinc-700 truncate">{tenant.id}</p>
            </div>
            <button onClick={() => copy(tenant.id, "Tenant ID")} aria-label="Copy tenant ID" className="text-zinc-400 hover:text-primary transition shrink-0"><Icon d={ic.copy} size={15} /></button>
          </div>
        </SectionCard>

        {/* Integration — admin only */}
        {isAdmin && (
          <SectionCard icon={ic.key} title="Website Integration" desc="Website form submissions arrive directly in your CRM. Treat the key like a password.">
            <div className="space-y-4">
              {!tenant.api_key && loading && <div className="h-[66px] rounded-lg bg-zinc-100 animate-pulse" />}
              {tenant.api_key && (
                <div>
                  <label className="text-[12px] font-medium text-zinc-700 block mb-1.5">API key</label>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={revealKey ? tenant.api_key : "•".repeat(Math.min(tenant.api_key.length, 32))}
                      className="flex-1 min-w-0 border border-zinc-300 rounded-lg px-3 py-2.5 font-mono text-xs bg-zinc-50 text-zinc-800"
                    />
                    <button onClick={() => setRevealKey((v) => !v)} className={ghostBtn}>
                      <Icon d={revealKey ? ic.eyeOff : ic.eye} size={14} />{revealKey ? "Hide" : "Reveal"}
                    </button>
                    <button onClick={() => copy(tenant.api_key!, "API key")} className={ghostBtn}><Icon d={ic.copy} size={14} />Copy</button>
                  </div>
                </div>
              )}

              <div>
                <label className="text-[12px] font-medium text-zinc-700 block mb-1.5">Legacy webhook URL for existing sites and Apps Script</label>
                <div className="flex gap-2">
                  <input readOnly value={webhookUrl} className="flex-1 min-w-0 border border-zinc-300 rounded-lg px-3 py-2.5 text-xs bg-zinc-50 text-zinc-800" />
                  <button onClick={() => copy(webhookUrl, "Webhook URL")} className={ghostBtn}><Icon d={ic.copy} size={14} />Copy</button>
                </div>
              </div>
            </div>
          </SectionCard>
        )}

        {/* WordPress setup guide — admin only */}
        {isAdmin && (
          <SectionCard icon={ic.globe} title="Connect WordPress" desc="Connect your website to the CRM in five steps">
            <ol className="space-y-4">
              {steps.map((st, i) => (
                <li key={i} className="flex gap-3.5">
                  <span className="h-7 w-7 rounded-full bg-zinc-900 text-white text-[12px] font-semibold flex items-center justify-center shrink-0 mt-0.5">{i + 1}</span>
                  <p className="text-[13px] text-zinc-600 leading-relaxed pt-1">{st}</p>
                </li>
              ))}
            </ol>
          </SectionCard>
        )}

        {/* Cleanup — admin only */}
        {isAdmin && (
          <SectionCard icon={ic.sparkle} title="Lead Cleanup" desc="Remove duplicate leads that share a phone number">
            <p className="text-[13px] text-zinc-600">
              Merge duplicate leads that have the same phone number.
            </p>
            <div className="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-3.5 text-[12px] text-amber-900 leading-relaxed">
              <strong>How it works:</strong> Phones are matched after normalizing (so{" "}
              <code className="bg-amber-100 px-1 rounded">9711110147</code>, <code className="bg-amber-100 px-1 rounded">09711110147</code> and{" "}
              <code className="bg-amber-100 px-1 rounded">+91 9711 110147</code> are treated as the same number). Notes move to the retained lead. The other copies are deleted permanently.
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                onClick={cleanupDuplicates}
                disabled={cleaningDuplicates}
                className="text-[13px] font-semibold bg-zinc-900 hover:bg-zinc-800 text-white rounded-lg px-4 py-2.5 disabled:opacity-50 transition"
              >
                {cleaningDuplicates ? "Scanning…" : "Cleanup Duplicate Leads"}
              </button>
              <p className="text-[12px] text-zinc-500">New form submissions are auto-deduplicated within 1 hour. This button cleans up older duplicates.</p>
            </div>
          </SectionCard>
        )}

        {/* Danger zone — admin only */}
        {isAdmin && (
          <SectionCard icon={ic.alert} title="Danger zone" desc="These actions take effect immediately" tone="danger">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-[13px] font-medium text-zinc-900">Regenerate API key</p>
                <p className="text-[12px] text-zinc-500 mt-0.5 max-w-md">
                  Use this only if your key has leaked. The old key stops working immediately, so you will need to update it in WordPress.
                </p>
              </div>
              <button
                onClick={regenerate}
                disabled={regenerating}
                className="shrink-0 inline-flex items-center gap-1.5 text-[13px] font-medium border border-red-300 text-red-600 rounded-lg px-4 py-2.5 hover:bg-red-50 disabled:opacity-50 transition"
              >
                <Icon d={ic.refresh} size={14} />{regenerating ? "Regenerating…" : "Regenerate Key"}
              </button>
            </div>
            <div className="mt-5 pt-5 border-t border-red-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-[13px] font-medium text-zinc-900">Delete all leads</p>
                <p className="text-[12px] text-zinc-500 mt-0.5 max-w-md">
                  Permanently removes every lead with its notes and activity, so you can start with a clean dashboard. This cannot be undone.
                </p>
              </div>
              <button
                onClick={() => setShowWipe(true)}
                className="shrink-0 inline-flex items-center gap-1.5 text-[13px] font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg px-4 py-2.5 transition"
              >
                <Icon d={ic.trash} size={14} />Delete all leads
              </button>
            </div>
          </SectionCard>
        )}

        {/* Staff note */}
        {!isAdmin && (
          <div className="bg-white border border-zinc-200/70 rounded-xl p-5 shadow-[0_1px_2px_rgba(16,16,16,0.04)] flex items-start gap-3">
            <span className="h-9 w-9 rounded-lg bg-zinc-100 text-zinc-500 flex items-center justify-center shrink-0"><Icon d={ic.shield} size={17} /></span>
            <p className="text-[13px] text-zinc-600 leading-relaxed pt-1.5">
              Integration keys and settings are available to the account admin only. The Leads page shows only enquiries assigned to you.
            </p>
          </div>
        )}
      </div>

      {showWipe && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/55 backdrop-blur-[2px]" onClick={() => !wiping && setShowWipe(false)} />
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-zinc-200">
            <div className="px-6 pt-6 pb-4 flex items-start gap-3">
              <span className="h-10 w-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0"><Icon d={ic.alert} size={18} /></span>
              <div>
                <h2 className="text-[17px] font-semibold text-zinc-900 leading-tight">Delete all leads?</h2>
                <p className="text-[13px] text-zinc-600 mt-1 leading-relaxed">
                  Every lead of <span className="font-medium text-zinc-900">{tenant.name}</span> will be deleted permanently, together with all notes and activity. This cannot be undone.
                </p>
              </div>
            </div>
            <div className="px-6 pb-2 space-y-4">
              <label className="flex items-start gap-2.5 text-[13px] text-zinc-700 cursor-pointer">
                <input type="checkbox" checked={wipeSpends} onChange={(e) => setWipeSpends(e.target.checked)} className="mt-0.5 h-4 w-4 accent-red-600" />
                <span>Also delete ad spend and revenue entries (ROAS data)</span>
              </label>
              <div>
                <label className="text-[12px] font-medium text-zinc-700 block mb-1.5">
                  Type <span className="font-mono font-semibold text-red-600">DELETE</span> to confirm
                </label>
                <input
                  value={wipeText}
                  onChange={(e) => setWipeText(e.target.value)}
                  autoComplete="off"
                  placeholder="DELETE"
                  className="w-full border border-zinc-300 rounded-lg px-3 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-red-500/30 focus:border-red-500 transition"
                />
              </div>
            </div>
            <div className="flex gap-2 px-6 py-5">
              <button onClick={() => { setShowWipe(false); setWipeText(""); setWipeSpends(false); }} disabled={wiping}
                className="flex-1 border border-zinc-300 rounded-lg py-2.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 transition">Cancel</button>
              <button onClick={wipeAllLeads} disabled={wipeText !== "DELETE" || wiping}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white rounded-lg py-2.5 text-sm font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition">
                {wiping ? "Deleting…" : "Delete all leads"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}