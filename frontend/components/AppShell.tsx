"use client";
import React, { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Icon, ic } from "@/components/icons";

export interface Brand { name: string; logo: string; color: string }

export default function AppShell({
  brand, onLogout, isAdmin, children, active, mobileActions,
}: {
  brand: Brand;
  onLogout: () => void;
  isAdmin: boolean;
  children: React.ReactNode;
  active?: string;
  mobileActions?: React.ReactNode;
  /** kept optional so older call sites do not break */
  router?: unknown;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const current = active || pathname || "";
  // If the client logo cannot load, fall back to a letter tile instead of an empty gap
  const [logoFailed, setLogoFailed] = useState(false);
const [previousLogo, setPreviousLogo] = useState(brand.logo);

if (brand.logo !== previousLogo) {
  setPreviousLogo(brand.logo);
  setLogoFailed(false);
}
  const nav = [
    { label: "Dashboard", path: "/dashboard", icon: ic.dashboard },
    { label: "Leads", path: "/leads", icon: ic.leads },
    ...(isAdmin ? [{ label: "Team", path: "/team", icon: ic.team }] : []),
    { label: "Settings", path: "/settings", icon: ic.settings },
  ];

  const logoEl = brand.logo && !logoFailed ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={brand.logo} alt="" className="h-9 w-9 rounded-xl object-cover shrink-0 ring-1 ring-white/15 bg-white"
      onError={() => setLogoFailed(true)} />
  ) : (
    <div className="h-9 w-9 rounded-xl bg-primary text-white flex items-center justify-center text-sm font-bold shrink-0">
      {(brand.name || "C").charAt(0).toUpperCase()}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#f6f6f7] flex">
      {/* Sidebar — desktop */}
      <aside className="hidden lg:flex flex-col w-60 shrink-0 bg-[#0b0b0c] text-zinc-300 sticky top-0 h-screen border-r border-white/5">
        <div className="px-5 pt-5 pb-4 flex items-center gap-3">
          {logoEl}
          <div className="min-w-0">
            <p className="text-[14px] font-semibold text-white truncate leading-tight">{brand.name || "CRM"}</p>
            <p className="text-[11px] text-zinc-500 leading-tight mt-0.5">Lead workspace</p>
          </div>
        </div>
        <div className="mx-5 h-px bg-white/5" />

        <p className="px-5 pt-5 pb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-600">Menu</p>
        <nav className="flex-1 px-3 space-y-1">
          {nav.map((n) => {
            const isActive = current === n.path || current.startsWith(n.path + "/");
            return (
              <button key={n.path} onClick={() => router.push(n.path)}
                className={`group relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13px] font-medium transition ${
                  isActive ? "bg-white/[0.08] text-white" : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                }`}>
                {isActive && <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-primary" />}
                <Icon d={n.icon} size={17} className={isActive ? "text-primary" : "text-zinc-500 group-hover:text-zinc-300"} />
                {n.label}
              </button>
            );
          })}
        </nav>

        <div className="p-3">
          <button onClick={onLogout}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13px] font-medium text-zinc-400 hover:text-white hover:bg-white/[0.06] transition">
            <Icon d={ic.logout} size={17} className="text-zinc-500" />Sign out
          </button>
          <div className="mt-3 px-3 py-3 rounded-lg bg-white/[0.04] border border-white/5">
            <p className="text-[10px] uppercase tracking-wider text-zinc-600 mb-1.5">Powered by</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brandbanalo-logo-white.webp" alt="Brandbanalo" className="w-full max-w-[170px] h-auto mix-blend-screen" />
          </div>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobile header */}
        <header className="lg:hidden bg-[#0b0b0c] text-white sticky top-0 z-30">
          <div className="px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              {logoEl}
              <span className="text-sm font-semibold truncate">{brand.name || "CRM"}</span>
            </div>
            <div className="flex items-center gap-4">
              {mobileActions}
              <button onClick={onLogout} className="text-zinc-300 hover:text-white" aria-label="Sign out"><Icon d={ic.logout} size={17} /></button>
            </div>
          </div>
          <nav className="px-2 flex gap-1 overflow-x-auto border-t border-white/10">
            {nav.map((n) => {
              const isActive = current === n.path || current.startsWith(n.path + "/");
              return (
                <button key={n.path} onClick={() => router.push(n.path)}
                  className={`px-3 py-2.5 text-[13px] font-medium whitespace-nowrap border-b-2 transition ${isActive ? "border-primary text-white" : "border-transparent text-zinc-400"}`}>
                  {n.label}
                </button>
              );
            })}
          </nav>
        </header>
        {children}
      </div>
    </div>
  );
}