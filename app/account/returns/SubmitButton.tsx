"use client";

import { useFormStatus } from "react-dom";

export default function SubmitButton({ tracking = false }: { tracking?: boolean }) {
  const { pending } = useFormStatus();
  const label = tracking ? "Save tracking" : "Request return";
  const style = tracking ? "border px-3" : "bg-black px-4 py-2 text-white";
  return (
    <button type="submit" disabled={pending} aria-busy={pending}
      className={`w-fit rounded-full disabled:cursor-wait disabled:opacity-65 ${style}`}>
      <span aria-live="polite">{pending ? (tracking ? "Saving…" : "Submitting…") : label}</span>
    </button>
  );
}
