/**
 * A turn that stopped or failed: record the charge, then say that amount on the done line.
 * The line must not be saved first. A reload in between would show a cost that was never written,
 * or a line with no cost for work that was about to be charged.
 */
export async function chargeThenSay(
  charge: () => Promise<void>,
  say: () => Promise<void>
): Promise<void> {
  await charge();
  await say();
}
