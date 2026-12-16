export { Registry, loadRegistry } from "./registry.js";
export { startWatcher, type WatcherHandle } from "./hot-reload.js";
export {
  RegistryLoadError,
  PersonaNotAllowedError,
  PersonaNotFoundError,
  ToolNotAllowedError,
  ToolNotFoundError,
} from "./errors.js";
export {
  scanDirectories,
  loadPersonaFile,
  loadPersonasFromDir,
  loadToolFile,
  loadToolsFromDir,
} from "./loader.js";
export { personaFrontmatterSchema, toolManifestSchema } from "./validators.js";
export type {
  LoadOptions,
  RegistryLogger,
  RegistryMode,
  Persona,
  PersonaContext,
  Tool,
  ToolMetadata,
  ToolExecutionContext,
} from "./types.js";
