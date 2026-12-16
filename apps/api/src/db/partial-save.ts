/**
 * A batch of rows that went in one by one after the batch failed, where some still did not go in. The rows that could be
 * saved are saved; this is thrown afterwards, so the caller still hears of the loss. `cause` is the first row's error
 * (a Postgres error code is found through it, see pg-error.ts).
 */
export class PartialSaveError extends Error {
  constructor(
    what: string,
    /** The source ids of the rows that were not saved. */
    readonly failed: string[],
    cause: unknown
  ) {
    super(`${what}: ${failed.length} row(s) not saved (${failed.join(", ")})`, { cause });
    this.name = "PartialSaveError";
  }
}
