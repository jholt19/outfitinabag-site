export function notificationConfig(env = process.env) {
  const secret = env.NOTIFICATION_JOB_SECRET;
  const credentialsReady = Boolean(secret && secret !== env.CRON_SECRET);
  const enabled = env.MARKETPLACE_NOTIFICATION_JOB === "enabled";
  const providerConfigured = Boolean(env.RESEND_API_KEY);
  return {
    credentialsReady, enabled, providerConfigured,
    canRun: credentialsReady && enabled && providerConfigured,
    confirmationRetries: env.VERCEL_ENV === "preview" && env.MARKETPLACE_CONFIRMATION_RETRIES === "enabled",
  };
}
