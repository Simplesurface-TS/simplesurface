# North Star

The _why_ behind Simplesurface. Use it to make decisions, and above all when something breaks or a path is blocked
and a workaround is needed. A workaround that breaks one of the four non-negotiables is the wrong workaround.

Owner: Joshua (product) with Claude (CTPO and builder). Agreed 16 September 2026.

## Who we serve

Firms and analysts whose product is the report: research firms, consultancies, strategy and equity analysts. There is
no geography focus. Their deliverables are information-dense PowerPoint, Excel and Word documents. The work recurs, is
often built on a house template, and is judged on two things: being right and looking professional.

## Their problem

Most of their hours go to finding, extracting, assembling, citing and formatting. That work is spread across Office,
chat assistants, browsers and local folders, and context and sources are lost at every handoff. Too little time is
left for the thinking they are paid for.

## What we promise

Turn research and judgement into client-ready PowerPoint, Excel and Word, much faster, while the analyst stays the
author. Simplesurface multiplies the analyst's output; it does not replace their insight.

## Four non-negotiables

1. **Defensible.** Every claim traces to a source. Numbers are exact: code carries numbers, AI writes words. Moe never
   claims work it did not do.
2. **Native and editable.** Real Office files the analyst keeps working in, with native charts and real masters. Few
   products are both good-looking and genuinely editable; that combination is the gap we fill.
3. **The analyst stays in control.** Moe proposes; the analyst decides where results go. Nothing changes silently, and
   any past state can be recovered.
4. **Cheap enough to use on everything.** Research must cost cents, as decks do. Open-source models are the default:
   cost first, then speed, with quality as a given.

## How the product is shaped

- **One Moe, one run surface.** Moe can be invoked from anywhere in the product, but every run happens in a Moe chat
  thread with shared context, where the analyst can steer, question and troubleshoot. Entry points compose a prompt
  and open the thread; they never run an agent of their own.
- **Meet analysts where they already work.** Office formats, comments, the document in front of them. No new surface
  where an existing one serves.
- **Research is the source; documents are renderings of it.** Creation runs research → a published simple.doc → the
  deliverable.
- **Trust in ordinary work comes first.** Canvas, restore and images must be dependable before automation is worth
  anything.
- **Simple mechanisms; replace, don't add.** "We look for simplicity in solutions, which facilitates complexity in
  outcomes." A graft from the lab repo is judged by what it deletes.
- **Honest over complete.** Flag, don't block. Fail safe.

## The one sanctioned exception

**simple.data** is a self-contained feature: a search over public indicators whose results appear in its own panel,
deliberately separate from the Moe pathway. Plain search for now; any inference added there later stays separate
from Moe. Moe will later be able to surface simple.data figures in its own results.

## The test

> Does this help an analyst ship a defensible, native report faster, with them still in control?

If a fix trades away a non-negotiable for speed or scope, it is the wrong fix. Escalate instead.

## The measure

Office documents created and exported per active workspace per week.

## Where things live

- **V3** (this repository) is the product.
- **An internal lab repository** is the lab. New capabilities are proven there with a clean slate, then brought into V3
  as replacements. It holds the deck engine (simple.slides) and the open-model Moe. The older
  earlier repository is retired and is not an integration source.
