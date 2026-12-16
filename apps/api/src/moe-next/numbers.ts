/**
 * One number reader for Moe (wave 1.1, point 69). The reader now lives in the shared package
 * (`@simplesurface/shared/figures`, wave 1 batch 1): the answer's claim check, the filing check, the voice's figure
 * rule, the settled-quote check and the calculator all keep importing it from here, and the slide maker and the
 * update guards read the same code.
 */
export * from "@simplesurface/shared/figures";
