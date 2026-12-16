/**
 * Permanent redirects Next serves from next.config.ts. Auth aliases keep the
 * sign-in URLs canonical. /terms and /privacy are the addresses people type;
 * the pages live under /legal. The Looks help page became Styles (4 Dec): its
 * old address, in the app and on the public docs, goes to the new one.
 */
export const appRedirects = [
  { source: "/login", destination: "/sign-in", permanent: true },
  { source: "/signin", destination: "/sign-in", permanent: true },
  { source: "/signup", destination: "/sign-up", permanent: true },
  { source: "/register", destination: "/sign-up", permanent: true },
  { source: "/logout", destination: "/sign-in", permanent: true },
  { source: "/signout", destination: "/sign-in", permanent: true },
  { source: "/terms", destination: "/legal/terms", permanent: true },
  { source: "/privacy", destination: "/legal/privacy", permanent: true },
  { source: "/help/looks", destination: "/help/styles", permanent: true },
  { source: "/docs/looks", destination: "/docs/styles", permanent: true },
] as const;
