/** How the golden test runs a D1 deck: inside a run of the Board paper deck type, as the job runs it. */
import { resolveDeckType, withDeckType } from "../bench/catalogue.js";

export const inD1 = <T>(fn: () => T): T => withDeckType(resolveDeckType("board-paper"), fn);
