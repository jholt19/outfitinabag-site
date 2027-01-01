"use client";

import { useActionState } from "react";
import { testConfirmation } from "./email-action";

export function EmailTest({ inbox }: { inbox: string }) {
  const [message, submit, pending] = useActionState(testConfirmation, "");
  return (
    <form action={submit} className="space-y-3 rounded-2xl border p-5">
      <h2 className="text-xl font-semibold">Preview email test</h2>
      <p className="break-all">Send a sample confirmation from orders@outfitinabag.com to {inbox}.</p>
      <p>This sends a real email. No order or payment is created.</p>
      <button disabled={pending || Boolean(message)} className="rounded-full border px-4 py-2 disabled:opacity-60">
        {pending ? "Sending…" : "Send test confirmation"}
      </button>
      <p role="status">{message}</p>
    </form>
  );
}
