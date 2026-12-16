/**
 * Structured logger config for the Blitz API.
 *
 * Fastify ships with pino as its default logger, so we don't add
 * pino as a direct dependency — we just configure the logger
 * options that Fastify hands to pino internally.
 *
 * Design rules:
 *
 * - JSON output in production (Cloud Run / Cloud Logging parses
 *   it into structured fields automatically).
 * - Pretty-printed, human-readable output in development.
 * - Every request gets a correlation id (`reqId`) automatically
 *   attached by Fastify. We expose it to downstream services via
 *   the `x-request-id` response header so traces can hop between
 *   systems.
 * - Redact known-sensitive request headers so we don't leak
 *   bearer tokens into logs.
 * - Levels: LOG_LEVEL env overrides; defaults to "info" in prod,
 *   "debug" in dev.
 */

import { randomUUID } from "node:crypto";
import type { FastifyServerOptions } from "fastify";

const isProd = process.env.NODE_ENV === "production";

const defaultLevel = isProd ? "info" : "debug";

export const loggerOptions: FastifyServerOptions["logger"] = {
  level: process.env.LOG_LEVEL || defaultLevel,

  // Scrub authentication material and cookies before anything
  // hits the log sink. pino's redact accepts paths into the log
  // object; Fastify logs HTTP requests under `req.headers`.
  //
  // Sprint 17.x (CTPO backend audit §6) — added the four internal /
  // signature header paths. They aren't user secrets long-term, but
  // they're access tokens (test-cleanup gate, internal registry,
  // Clerk webhook signature) that would otherwise land verbatim in
  // Cloud Logging on any 5xx where Fastify emits the full request
  // headers serializer output.
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers['x-api-key']",
      "req.headers['x-internal-api-token']",
      "req.headers['x-internal-token']",
      "req.headers['x-test-user-id']",
      "req.headers['svix-signature']",
      "res.headers['set-cookie']",
    ],
    censor: "[redacted]",
  },

  // Trim request/response logs to the fields we actually reason
  // about. Default pino-fastify serializers include lots of noise.
  // We type `req` / `res` loosely because Fastify passes its own
  // `FastifyRequest` shape here, and locking to that shape creates
  // a circular dependency at the logger-config layer.
  serializers: {
    req(req: {
      id: string;
      method: string;
      url: string;
      headers: Record<string, string | string[] | undefined>;
      remoteAddress?: string;
    }) {
      const ua = req.headers["user-agent"];
      return {
        id: req.id,
        method: req.method,
        url: req.url,
        // User agent is cheap context for triaging bot traffic
        // vs real users; full headers are too noisy.
        userAgent: Array.isArray(ua) ? ua[0] : ua,
        remoteAddress: req.remoteAddress,
      };
    },
    res(res: { statusCode: number }) {
      return { statusCode: res.statusCode };
    },
  },

  // Pretty-print only in development. In production we leave
  // the raw JSON so Cloud Logging can parse fields natively.
  // pino-pretty is a devDependency so it never ships to prod.
  ...(isProd
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: {
            translateTime: "HH:MM:ss.l",
            ignore: "pid,hostname,reqId",
            singleLine: false,
          },
        },
      }),
};

/**
 * Request ID generator used by Fastify.
 *
 * We prefer the inbound `x-request-id` header when present so
 * distributed traces coming from Cloud Run's frontend load
 * balancer keep their IDs; otherwise mint a fresh UUID.
 */
export function generateReqId(req: { headers: Record<string, string | string[] | undefined> }) {
  const incoming = req.headers["x-request-id"];
  if (typeof incoming === "string" && incoming.length > 0 && incoming.length <= 128) {
    return incoming;
  }
  return randomUUID();
}
