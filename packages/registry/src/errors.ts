/**
 * Thrown when a persona or tool file fails to load or validate.
 *
 * Behaviour depends on runtime mode: production hoists this to a
 * hard startup failure; development logs and continues.
 *
 * Sprint 16 §3.3 rename: errors previously named "Skill*" are now
 * "Persona*" because the underlying type renamed Skill→Persona to
 * free up the "Skill" name for the new analyst-facing typed
 * workflows in apps/api/src/skills/.
 */
export class RegistryLoadError extends Error {
  readonly sourcePath: string;
  readonly cause?: unknown;

  constructor(message: string, sourcePath: string, cause?: unknown) {
    super(`${message} (source: ${sourcePath})`);
    this.name = "RegistryLoadError";
    this.sourcePath = sourcePath;
    this.cause = cause;
  }
}

/** Requested persona does not exist in the registry. */
export class PersonaNotFoundError extends Error {
  constructor(name: string) {
    super(`persona not found: ${name}`);
    this.name = "PersonaNotFoundError";
  }
}

/**
 * Requested persona exists but the caller's org is not in its
 * `allowed_orgs` list. Separate from NotFound because the lookup
 * succeeded — only the policy gate refused.
 */
export class PersonaNotAllowedError extends Error {
  constructor(personaName: string, orgId: string) {
    super(`persona "${personaName}" is not allowed for org "${orgId}"`);
    this.name = "PersonaNotAllowedError";
  }
}

/** Requested tool does not exist in the registry. */
export class ToolNotFoundError extends Error {
  constructor(name: string) {
    super(`tool not found: ${name}`);
    this.name = "ToolNotFoundError";
  }
}

/**
 * Tool exists, but the persona in the request context does not have
 * it in its `allowed_tools` whitelist. Central policy gate — every
 * tool fetch from Moe should route through it.
 */
export class ToolNotAllowedError extends Error {
  constructor(toolName: string, personaName: string) {
    super(`tool "${toolName}" is not in allowed_tools for persona "${personaName}"`);
    this.name = "ToolNotAllowedError";
  }
}
