# Security Policy

## Reporting a vulnerability

Please report security issues **privately**. Do not open a public GitHub issue
for a suspected vulnerability.

Email: **security@simplesurface.ai**

Include as much of the following as you can:

- A description of the issue and its impact
- Steps to reproduce, or a proof of concept
- Affected product surface (web app, API, file-box, deploy tooling, etc.)
- Your preferred contact for follow-up

We aim to reply within **3 working days**.

## Scope

In scope:

- The Simplesurface web app and API as deployed or as runnable from this repo
- Authentication, authorisation, and tenant isolation (including RLS)
- File processing sandboxes and document pipelines that handle untrusted input
- Dependency or supply-chain issues in production dependencies of this repo

Out of scope (unless you can show a realistic path to production impact):

- Denial of service via volumetric traffic alone
- Issues that require a compromised admin account or physical access
- Findings limited to outdated browsers we do not support
- Social-engineering of individual users outside the product

## Safe harbour

We will not pursue legal action against researchers who make a good-faith effort
to follow this policy, avoid privacy violations and service disruption, and
give us a reasonable chance to fix issues before public disclosure.
