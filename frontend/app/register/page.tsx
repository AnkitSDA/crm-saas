import { redirect } from "next/navigation";

// Public signup band hai. Naya client sirf agency panel se banta hai.
export default function RegisterPage() {
  redirect("/login");
}