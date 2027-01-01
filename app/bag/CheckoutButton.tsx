"use client";

import { useEffect, useRef, useState } from "react";

export default function CheckoutButton() {
  const ref = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    let submitting = false;
    function reset() {
      submitting = false;
      setPending(false);
    }
    function submit(event: SubmitEvent) {
      if (event.defaultPrevented) return;
      if (submitting) {
        event.preventDefault();
        return;
      }
      submitting = true;
      setPending(true);
      queueMicrotask(() => { if (event.defaultPrevented) reset(); });
    }
    form.addEventListener("submit", submit);
    window.addEventListener("pageshow", reset);
    return () => {
      form.removeEventListener("submit", submit);
      window.removeEventListener("pageshow", reset);
    };
  }, []);

  return (
    <button ref={ref} type="submit" disabled={pending} aria-busy={pending}
      className="inline-flex w-full justify-center rounded-full bg-black px-6 py-4 text-sm font-semibold text-white transition hover:opacity-90 disabled:cursor-wait disabled:opacity-70">
      <span aria-live="polite">{pending ? "Opening checkout…" : "Checkout Securely"}</span>
    </button>
  );
}
