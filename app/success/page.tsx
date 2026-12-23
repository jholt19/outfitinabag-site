"use client";

import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

type OrderStatus = "checking" | "confirmed" | "review" | "pending" | "unavailable";

function SuccessInner() {
  const sessionId = useSearchParams().get("session_id");
  const { isLoaded, isSignedIn, userId } = useAuth();
  const [attempt, setAttempt] = useState(0);
  const lookup = JSON.stringify([userId, sessionId, attempt]);
  const [lastResult, setLastResult] = useState<{ lookup: string; status: OrderStatus; orderNumber?: number }>();
  const result = lastResult?.lookup === lookup ? lastResult : { status: "checking" as const };

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !sessionId) return;
    const controller = new AbortController();

    async function check() {
      try {
        const response = await fetch("/api/save-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ session_id: sessionId }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (controller.signal.aborted) return;

        if (response.status === 202) {
          setLastResult({ lookup, status: "pending" });
        } else if (!response.ok || data.ok !== true) {
          setLastResult({ lookup, status: "unavailable" });
        } else if (data.needsReview) {
          setLastResult({ lookup, status: "review" });
        } else {
          setLastResult({ lookup, status: "confirmed", orderNumber: data.orderNumber });
        }
      } catch {
        if (!controller.signal.aborted) setLastResult({ lookup, status: "unavailable" });
      }
    }

    void check();
    return () => controller.abort();
  }, [isLoaded, isSignedIn, lookup, sessionId]);

  const confirmed = isSignedIn && result.status === "confirmed" && Boolean(sessionId);
  const review = isSignedIn && result.status === "review" && Boolean(sessionId);
  const retry = isSignedIn && sessionId && ["pending", "unavailable"].includes(result.status);
  const heading = confirmed ? "Order confirmed." : review ? "Order needs review." : "Checkout status";
  const message = !sessionId ? "Open My Orders to check whether your purchase was recorded."
    : !isLoaded ? "Checking your account…"
    : !isSignedIn ? "Sign in with the account you used at checkout to see your order."
    : confirmed ? `Your payment was received. ${result.orderNumber ? `Order #${result.orderNumber} is ready to view.` : "Your order is ready to view."}`
    : review ? "Your payment was recorded. We’re reviewing your order. Please do not pay again."
    : result.status === "checking" ? "Checking your order…"
    : "We can’t confirm your order yet. Check again or visit My Orders. Please do not pay again.";

  return (
    <main className="mx-auto max-w-5xl px-4 pb-14 pt-6 lg:px-8">
      <section className="rounded-[32px] border border-black/10 bg-[#f7f5f2] p-6 sm:p-8 lg:p-10">
        <h1 className="text-[clamp(2.5rem,7vw,5rem)] font-semibold leading-[0.92] tracking-[-0.06em] text-black">
          {heading}
        </h1>
        <p role="status" className="mt-4 max-w-2xl text-base leading-7 text-neutral-600 sm:text-lg">
          {message}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          {retry && (
            <button type="button" className="rounded-full border border-black/15 px-6 py-3 text-sm font-semibold"
              onClick={() => setAttempt((value) => value + 1)}>
              Check order status
            </button>
          )}
          <Link href="/account/orders"
            className="rounded-full bg-black px-6 py-3 text-center text-sm font-semibold text-white transition hover:opacity-90">
            View My Orders
          </Link>
        </div>
      </section>
    </main>
  );
}

export default function SuccessPage() {
  return (
    <Suspense fallback={<main className="p-6 text-black">Checking checkout status…</main>}>
      <SuccessInner />
    </Suspense>
  );
}
