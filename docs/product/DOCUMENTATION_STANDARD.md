# Documentation standard

This lightweight standard keeps product documentation, implementation work, design, engineering, and QA aligned. Use it for a capability that changes what a customer can do, sees, or can rely on.

## Rules

1. **State status.** Separate released behaviour, product direction, and open decisions. Do not write planned work as available.
2. **Write for users first.** Explain outcome and ordinary workflow clearly; add technical detail only where it helps verification.
3. **Define boundaries.** State exclusions and context, format, permission, or destination limits.
4. **Make control visible.** For AI-assisted work, document review, acceptance, destination, and recovery choices.
5. **Keep claims testable.** Important behavioural statements need concise acceptance checks.
6. **Update together.** Public guidance, capability brief, implementation, and checks must agree.
7. **Name the roadmap item.** Every capability brief and pull request carries its roadmap ID.
8. **Link instead of duplicate.** Keep public guidance durable and link architecture decisions, runbooks, or implementation detail as needed.

## Capability brief template

Create a short Markdown brief alongside implementation work and link it from the relevant product page when user-visible.

```md
# <Capability name>

## Status

- Released behaviour:
- Product direction:
- Open decisions:

## User outcome

What can a person accomplish, and why does it matter?

## Scope and boundaries

- Included:
- Not included:
- Context, format, permission, or destination limits:

## Behavioural contract

Describe observable rules, including loading, empty, error, and recovery states.

## Acceptance checks

- Given ... when ... then ...
- Given ... when ... then ...

## Product surfaces and documentation

- Public product page:
- In-app guidance or copy:
- Design reference:
- Implementation area:
- Tests or QA evidence:

## Decisions and follow-up

- Decision records:
- Open questions:
```

## Acceptance-check guidance

Use observable checks naming actor, starting state, action, and expected result.

- Given Moe is open beside canvas, when the analyst switches to document, then document replaces canvas and Moe remains open.
- Given a user selects a grouped set of canvas items, when they duplicate it, then the duplicate preserves the group's members and original remains unchanged.

Avoid vague checks such as "works correctly."

## Definition of ready and done

Before implementation, identify outcome, status, boundaries, contract, and blocking open decisions.

Before work is complete:

- implementation and acceptance checks agree;
- product pages reflect released state rather than an earlier plan;
- in-app wording explains material scope, choice, or recovery behaviour;
- limitations and follow-ups are recorded; and
- QA evidence is linked or available.

## Ownership

Product owns outcome and status language. Design owns interaction clarity. Engineering owns an implementation satisfying the contract. QA verifies checks. Everyone changing a capability keeps its brief and public page aligned.
