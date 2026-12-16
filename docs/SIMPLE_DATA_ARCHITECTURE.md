# simple.data architecture

## First production slice

`simple.data` reads public indicators through the existing API Cloud Run
service. The browser never calls a provider directly. The first adapter is
World Bank World Development Indicators, which is public and free to query.

The canonical series identity is:

`provider_id : dataset_id : indicator_code`

For example, `world-bank:2:SP.POP.TOTL`. A bare indicator code is display
metadata only. This prevents two providers' estimates for the same named
indicator from silently overwriting or being merged with each other.

## Existing GCP and data assets

| Need                                  | Existing asset                      | Use                                                                                     |
| ------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------- |
| API gateway                           | Cloud Run API service               | Auth, provider calls, input validation, response shaping                                |
| Hot cache                             | Memorystore Redis                   | 12-hour series cache keyed by full composite identity + country + date range            |
| Durable source registry and snapshots | Cloud SQL PostgreSQL                | Later source configuration, refresh history, availability status, and audited overrides |
| Operations                            | Cloud Logging / existing monitoring | Provider latency, cache hit rate, partial-response alerts                               |

No new managed service, worker, bucket, or paid data API is required for the
first provider. Cloud SQL is deliberately not written on the hot read path at
this stage; Redis makes common requests fast, while a future owner-approved
refresh pipeline can persist snapshots only where durability is worth it.

## Admin-ready shape

The first route is read-only. The next migration should add a global
`data_sources` registry and a versioned `data_source_series` catalog in Cloud
SQL, owned by platform admins. Client organizations should receive a separate
workspace/org-scoped enablement surface, never direct edits to the global
provider configuration.

Owner-side capabilities: source enable/disable, dataset metadata, refresh
health, cache invalidation, identity aliases, and audit history.

Client-side capabilities: choose from owner-approved sources, set workspace
defaults, save collections, and view provenance. Clients must not be allowed
to rewrite provider identity, alter a snapshot, or affect other tenants.

## Performance rules

- Read-through Redis cache before a provider request; cache failures fail open.
- Fetch the starter series in parallel, returning a marked partial response if
  one series is slow rather than blocking all useful data.
- Hard outbound timeout; provider is never allowed to hold a Cloud Run request
  indefinitely.
- Keep the browser payload chart-ready and compact; it should not transform a
  provider's raw, large response.
