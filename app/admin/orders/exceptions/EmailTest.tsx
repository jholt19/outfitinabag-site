"use client";

import { useActionState } from "react";
import { testApprovals, testConfirmation, testNotifications } from "./email-action";

export function EmailTest({ inbox }: { inbox: string }) {
  const [message, submit, pending] = useActionState(testConfirmation, "");
  const [result, sendBatch, sending] = useActionState(testNotifications, "");
  const [approval, sendApprovals, testing] = useActionState(testApprovals, "");
  return (
    <>
      <form action={submit} className="space-y-3 rounded-2xl border p-5">
        <h2 className="text-xl font-semibold">Preview email test</h2>
        <p className="break-all">Send a sample confirmation from orders@outfitinabag.com to {inbox}.</p>
        <p>This sends a real email. No order or payment is created.</p>
        <button disabled={pending || Boolean(message)} className="rounded-full border px-4 py-2 disabled:opacity-60">
          {pending ? "Sending…" : "Send test confirmation"}
        </button>
        <p role="status">{message}</p>
      </form>
      <form action={sendApprovals} className="space-y-3 rounded-2xl border p-5">
        <h2 className="text-xl font-semibold">Approval email retest</h2>
        <p className="break-all">Send only the return and vendor approval samples to {inbox}. No return or account changes.</p>
        <button disabled={testing || sending || Boolean(approval || result)} className="rounded-full bg-black px-4 py-2 text-white active:translate-y-0.5 disabled:opacity-60">
          {testing ? "Sending…" : "Send 2 approval tests"}
        </button>
        <p role="status">{approval}</p>
      </form>
      <form action={sendBatch} className="space-y-3 rounded-2xl border p-5">
        <h2 className="text-xl font-semibold">Preview notification tests</h2>
        <p className="break-all">Send five real emails from orders@outfitinabag.com to {inbox}.</p>
        <p>Shipping, delivery, return approval, refund confirmation and vendor approval. These samples use fictional details and leave the queue unchanged.</p>
        <button disabled={testing || sending || Boolean(approval || result)} className="rounded-full bg-black px-4 py-2 text-white active:translate-y-0.5 disabled:opacity-60">
          {sending ? "Sending…" : "Send 5 test notifications"}
        </button>
        <p role="status">{result}</p>
      </form>
    </>
  );
}
