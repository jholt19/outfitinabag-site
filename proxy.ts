import { clerkMiddleware } from "@clerk/nextjs/server";

export default clerkMiddleware();

export const config = {
  matcher: [
    // Stripe POSTs authenticate in the route handlers using the raw body and signature.
    "/((?!api/stripe/(?:webhook|connect-webhook)/?$|_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/api/((?!stripe/(?:webhook|connect-webhook)/?$).*)",
    "/trpc(.*)",
  ],
};
