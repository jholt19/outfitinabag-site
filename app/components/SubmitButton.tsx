"use client";

import { useFormStatus } from "react-dom";

export default function SubmitButton({ children, pendingLabel = "Saving…", className = "border px-3" }: {
  children: React.ReactNode;
  pendingLabel?: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} aria-busy={pending}
      className={`w-fit rounded-full disabled:cursor-wait disabled:opacity-65 ${className}`}>
      <span aria-live="polite">{pending ? pendingLabel : children}</span>
    </button>
  );
}
