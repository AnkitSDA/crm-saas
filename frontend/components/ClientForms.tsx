"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import api from "@/lib/api";

const keys = ["name", "phone", "email", "city", "quantity", "message"] as const;
const examples = ["your-name", "mobile_number", "work_email", "location", "qty", "your-message"];
type Mapping = Partial<Record<typeof keys[number], string>>;
interface Entry {
  id: string;
  label: string;
  kind: "website" | "meta";
  page_id: string | null;
  meta_form_id: string | null;
  active: boolean;
  field_map: Mapping;
  leads: number;
  failed?: number;
  pending?: number;
  error?: string;
  token_set: boolean;
}
const input = "block w-full mt-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal text-zinc-900";
const btn = "rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-indigo-400 disabled:opacity-50";
const primary = "rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";

function errorText(error: unknown) {
  const detail = (error as {response?: {data?: {detail?: unknown}}})?.response?.data?.detail;
  return typeof detail === "string" ? detail : "Check the form details and try again.";
}
function empty(kind: Entry["kind"]): Entry {
  return {id: "", kind, label: "", active: true, field_map: {}, page_id: null, meta_form_id: null, leads: 0, token_set: false};
}

export default function ClientForms({ client, name }: { client: string; name: string }) {
  const url = `/admin/clients/${client}/forms`;
  const base = String(api.defaults.baseURL || "").replace(/\/$/, "");
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [draft, setDraft] = useState<Entry | null>(null);
  const [busy, setBusy] = useState(false);
 const reload = useCallback((signal?: AbortSignal) => {
  return api.get<Entry[]>(url, { signal })
    .then(({ data }) => {
      if (!signal?.aborted) {
        setRows(data);
      }
    })
    .catch(() => {
      if (!signal?.aborted) {
        toast.error("Could not load the forms for this client.");
      }
    });
}, [url]);

useEffect(() => {
  const controller = new AbortController();

  void reload(controller.signal);

  return () => {
    controller.abort();
  };
}, [reload]);
  async function save(row: Entry) {
    if (!row.label.trim()) { toast.error("Enter a form name."); return; }
    if (row.kind === "meta" && ![row.page_id, row.meta_form_id].every(n => /^[0-9]{1,40}$/.test(n || ""))) {
      toast.error("Enter the numeric Page and Instant Form IDs."); return;
    }
    const body = { active: row.active, field_map: row.field_map, label: row.label.trim() };
    setBusy(true);
    try {
      if (row.id) await api.put(`${url}/${row.id}`, body);
      else await api.post(url, {...body, kind: row.kind, page_id: row.page_id, meta_form_id: row.meta_form_id});
      setDraft(null);
      await reload();
      toast.success("Saved for " + name);
    } catch (error) { toast.error(errorText(error)); }
    finally { setBusy(false); }
  }
  async function action(row: Entry, op: "subscribe" | "retry") {
    if (op === "subscribe" && !confirm(`Subscribe this app to leadgen on Page ${row.page_id} for ${name}? Use a dedicated CRM app if you also subscribe to other Page fields.`)) return;
    setBusy(true);
    try {
      const result = await api.post(`${url}/${row.id}/${op}`);
      toast.success(op === "retry" ? `Queued ${result.data.queued} imports` : "Page subscribed. Send a test lead from Meta.");
      await reload();
    } catch (error) { toast.error(errorText(error)); }
    finally { setBusy(false); }
  }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); toast.success("Copied"); }
    catch { toast.error("Select and copy the text manually."); }
  }
  return (
    <section className="space-y-4 text-[13px] text-zinc-700 whitespace-normal">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h3 className="font-semibold text-zinc-900 text-base">{name} · Connected forms</h3>
          <p className="text-xs text-zinc-500 mt-1">Each form sends leads to this client’s team.</p>
        </div>
        <button className={btn} onClick={() => void reload()}>Refresh</button>
        <button className={btn} disabled={!!draft} onClick={() => setDraft(empty("website"))}>+ Website form</button>
        <button className={primary} disabled={!!draft} onClick={() => setDraft(empty("meta"))}>+ Meta Instant Form</button>
      </div>
      {draft && <form className="space-y-4 rounded-xl border border-indigo-200 bg-white p-5" onSubmit={e => { e.preventDefault(); void save(draft); }}>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="font-medium">Form name
            <input autoFocus required maxLength={120} className={input} placeholder="Dealer enquiry" value={draft.label} onChange={e => setDraft({...draft, label: e.target.value})} />
          </label>
          {draft.kind === "meta" && <>
            <label className="font-medium">Facebook Page ID
              <input required inputMode="numeric" readOnly={!!draft.id} className={input} value={draft.page_id || ""} onChange={e => setDraft({...draft, page_id: e.target.value.trim()})} />
            </label>
            <label className="font-medium">Instant Form ID
              <input required inputMode="numeric" readOnly={!!draft.id} className={input} value={draft.meta_form_id || ""} onChange={e => setDraft({...draft, meta_form_id: e.target.value.trim()})} />
            </label>
          </>}
        </div>
        <div className="border-t border-zinc-100 pt-3">
          <h4 className="font-semibold">Map incoming fields</h4>
          <p className="mt-1 mb-3 text-xs text-zinc-500">Enter the exact field key from the form. Leave it blank for automatic matching. All other answers appear in the lead details.</p>
          <div className="grid gap-3 md:grid-cols-3">
            {keys.map((k,i) => <label key={k} className="capitalize font-medium">{k}
              <input className={input + " normal-case"} maxLength={250} placeholder={`Auto · ${examples[i]}`} value={draft.field_map[k] || ""}
                     onChange={e => setDraft({...draft, field_map: {...draft.field_map, [k]: e.target.value}})} />
            </label>)}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label className="mr-auto flex items-center gap-2"><input type="checkbox" checked={draft.active} onChange={e => setDraft({...draft, active: e.target.checked})} />Accept new leads</label>
          <button type="button" className={btn} onClick={() => setDraft(null)}>Cancel</button>
          <button disabled={busy} className={primary}>{busy ? "Saving…" : "Save form"}</button>
        </div>
      </form>}
      {!rows ? <p>Loading forms…</p> : rows.length === 0 && !draft ? <p className="rounded-xl bg-white border p-6 text-zinc-500">Add a website or Meta form above. Existing integrations keep their current URL.</p> : null}
      {rows?.map(row => {
        const website = row.kind === "website";
        const endpoint = website ? `${base}/webhooks/forms/${row.id}` : `${base}/webhooks/meta`;
        return <div key={row.id} className="rounded-xl bg-white border border-zinc-200 p-4 space-y-3">
          <div className="flex items-center flex-wrap gap-3">
            <span className="font-semibold text-zinc-900">{row.label}</span>
            <span className="text-zinc-500">{website ? "Website" : "Meta"} · {row.leads} leads</span>
            <span className={row.active ? "text-emerald-700" : "text-amber-700"}>{row.active ? "Enabled" : "Paused"}</span>
            <div className="ml-auto"><button className={btn} disabled={busy || !!draft} onClick={() => setDraft(row)}>Edit mapping</button></div>
          </div>
          <div className="flex gap-2 items-center flex-wrap rounded-lg bg-zinc-50 p-3">
            <code className="break-all mr-auto text-xs">{endpoint}</code>
            <button className={btn} onClick={() => copy(endpoint)}>{website ? "Copy URL" : "Copy callback"}</button>
            {website && <button className={btn} onClick={() => copy(row.id)}>Copy form ID</button>}
          </div>
          {website ? <p className="text-xs text-zinc-500">Send JSON from your server with the client API key in X-CRM-Key. Use the WordPress connector or the example below.</p> :
            <div className="space-y-2 text-xs">
              <p>Page {row.page_id} · Instant Form {row.meta_form_id}</p>
              <p>Server variable <code>META_PAGE_TOKEN_{row.page_id}</code> · {row.token_set ? "Present" : "Missing"}</p>
              <div className="flex flex-wrap items-center gap-3">
                <button className={primary} disabled={busy || !row.active || !row.token_set} onClick={() => action(row,"subscribe")}>Subscribe Page</button>
                <span>{row.pending || 0} pending · {row.failed || 0} failed</span>
                {!!row.failed && <button className={btn} disabled={busy || !row.active} onClick={() => action(row,"retry")}>Retry failed leads</button>}
              </div>
              {row.error && <p className="text-red-700">{row.error}</p>}
            </div>}
          {website && <details><summary className="text-indigo-700 cursor-pointer">Example POST body</summary>
            <pre className="p-3 text-xs bg-zinc-50 whitespace-pre-wrap break-all">{JSON.stringify({ submission_id: "unique-id-from-your-site", fields: {
              [row.field_map.name || "name"]: "Sample enquiry", [row.field_map.phone || "phone"]: "0000000000", product: "Industrial pump"
            }}, null, 2)}</pre></details>}
        </div>;
      })}
    </section>
  );
}
