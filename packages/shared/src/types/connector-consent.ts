/**
 * Connector consent-gate wire shapes — Phase 5 / Inc 5.4.
 *
 * The connector leg of the egress/leak mandate. A custom agent in the Moe
 * chat can list a user's BYO connectors (`connector:<uuid>`) as callable
 * tools; until now a MODEL-INITIATED connector call fired silently —
 * decrypting the user's secret and POSTing conversation-derived data to a
 * third-party host with ZERO approval. That is the connector analog of the
 * web_search egress leak Phase 5 exists to close, and it is also the tail
 * of the injection chain (untrusted tool output → model calls a connector
 * with attacker-chosen inputs → silent exfil).
 *
 * The fix mirrors the Inc 6 skill plan-gate exactly: the FIRST
 * model-initiated call to a given connector in a conversation PAUSES with a
 * visible consent card showing the destination host and the exact inputs
 * that will be sent; the analyst approves once ("allow for this chat") and
 * the grant is remembered for the rest of the conversation (anti-fatigue —
 * see the plan-gate's "per-action confirmation is itself a failing
 * control"). User-INITIATED direct connector runs go through the separate
 * `/api/connectors/:id/test` endpoint (PR-B3) — the click IS the consent —
 * so they never reach this gate.
 *
 * Shared between the API (the orchestrator emits these on the connector
 * dispatch branch) and the web client (consent card render + approval
 * round-trip). Follows the {@link SkillPlanSseEvent} precedent in
 * skill-plan.ts: one typed module instead of API/web duplicate declarations.
 */

/**
 * One input the model proposed sending to the connector, surfaced on the
 * consent card so the analyst sees exactly what leaves the workspace.
 * Values are the model's tool-call arguments — NEVER the connector secret
 * (that is injected by the executor at request-build time and is never part
 * of the model's input), so this shape is safe to stream over SSE and
 * persist in `moe_messages.tool_calls`.
 */
export interface ConnectorConsentInput {
  name: string;
  value: string;
}

/**
 * The pending connector call awaiting approval. Carried (a) on the
 * `connector:consent` SSE event, (b) inside the connector tool output
 * (`kind: "consent_pending"`) persisted in `moe_messages.tool_calls` so the
 * card survives reload, and (c) referenced by the approval dispatch
 * (`connectorConsent: { connectorId, input }`).
 */
export interface ConnectorConsentRequest {
  /** Server-generated UUID identifying this consent prompt. */
  consentId: string;
  /** Bare connector UUID — the grant key (with the conversation). */
  connectorId: string;
  /** Anthropic-wire tool name (`connector_<uuid>`) the model emitted. */
  toolName: string;
  /** Human name of the connector (card title). */
  connectorName: string;
  /**
   * The external host the request will reach (e.g. `api.example.com`),
   * derived from the connector's rendered URL. Surfaced so the analyst sees
   * the destination, not just the connector's label. "an external service"
   * when the URL can't be parsed (never throws on a malformed template).
   */
  host: string;
  /** Exactly what the model proposed sending (key → value), for review. */
  inputs: ConnectorConsentInput[];
}

export const CONNECTOR_CONSENT_EVENT = "connector:consent" as const;

/**
 * In-stream SSE event announcing that a connector call paused for consent.
 * Emitted by the orchestrator's connector dispatch branch BEFORE any
 * external request is made. The run does NOT call the connector; the turn
 * ends with the consent card awaiting the analyst. `sessionId` /
 * `sourceMessageSequenceNum` mirror the skill:* lifecycle + skill:plan
 * origin fields so the chat client can anchor the card to its message.
 */
export interface ConnectorConsentSseEvent extends ConnectorConsentRequest {
  type: typeof CONNECTOR_CONSENT_EVENT;
  sessionId?: string;
  sourceMessageSequenceNum?: number;
}

/**
 * Discriminator for a connector tool output that paused for consent instead
 * of executing. Lives beside the connector runner's normal text result.
 */
export const CONSENT_PENDING_KIND = "consent_pending" as const;

/** Connector tool `output` envelope for a consent-first outcome. */
export interface ConnectorConsentPendingOutput {
  kind: typeof CONSENT_PENDING_KIND;
  consent: ConnectorConsentRequest;
}
