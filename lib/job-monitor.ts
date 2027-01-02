type Job = "notifications" | "checkout" | "returns" | "settlement" | "reconciliation";

// Only emit bounded operational metadata. Never log requests or provider payloads.
export async function monitorJob(job: Job, work: () => Promise<Response>) {
  const started = Date.now();
  let status = 500;
  let attention = true;
  try {
    const response = await work();
    status = response.status;
    if (response.ok) {
      const data = await response.clone().json().catch(() => null);
      attention = !data || data.transfers === "policy_disabled" ||
        [data, data?.outcomes, data?.confirmations].some(group =>
          Object.entries(group ?? {}).some(([key, count]) =>
            /retry|review|errors|unmatched|failed/i.test(key) && Number(count) > 0));
    }
    return response;
  } finally {
    if (status !== 401) {
      console.info(JSON.stringify({ event: "marketplace_job", job, status, attention,
        finishedAt: new Date().toISOString(), durationMs: Date.now() - started }));
    }
  }
}
