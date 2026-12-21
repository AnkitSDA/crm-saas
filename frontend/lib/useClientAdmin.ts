"use client";
import { useSyncExternalStore } from "react";

function subscribe(check: () => void) {
  window.addEventListener("storage", check);
  return () => window.removeEventListener("storage", check);
}

// Display only. The API decides authorization using the current account.
export default function useClientAdmin() {
  return useSyncExternalStore(subscribe, () => localStorage.getItem("role") === "tenant_admin", () => false);
}
