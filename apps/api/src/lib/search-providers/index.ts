/**
 * Shared search provider entry point. Exa is the sole search and page-content
 * backend so chat search, deep reads, Moe Next, and source snapshots all use
 * one transport and one provider-reported cost source.
 */

import type { RegistryLogger } from "@simplesurface/registry";
import type { SearchProvider } from "./types.js";
import { providerKey } from "../../moe-next/keys.js";
import { createExaProvider } from "./exa.js";

export type SearchProviderName = "exa";

/** Exa is the product default and the only configured search provider. */
export function getSearchProviderName(): SearchProviderName {
  return "exa";
}

export function createSearchProvider(_logger?: RegistryLogger): SearchProvider {
  if (!providerKey("exa")) {
    throw new Error("web_search_not_configured");
  }
  return createExaProvider();
}

export type { SearchProvider, SearchOutcome, DeepReadOutcome, RawSearchResult } from "./types.js";
