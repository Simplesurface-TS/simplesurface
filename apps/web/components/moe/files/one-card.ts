/**
 * Item 20: one card per job. A started job shows up in the chat twice over: the offer message turns into the job's card
 * in place, and the server keeps a `file_job` segment on a message of its own (apps/api/src/routes/moe/files.ts). Read
 * back from a saved chat, both messages would draw the card. The first message to name a job owns its card; a later
 * message that names the same job draws nothing for it.
 */

/** The parts of a chat message that name a file. */
export interface FileRefs {
  fileOfferIds?: readonly string[];
  fileJobId?: string;
}

/** The jobs a message names: those its offers started (once read), then its own job segment. */
function jobsOf(m: FileRefs, jobOfOffer: (offerId: string) => string | null | undefined): string[] {
  const jobs = (m.fileOfferIds ?? []).flatMap((id) => {
    const job = jobOfOffer(id);
    return job ? [job] : [];
  });
  return m.fileJobId ? [...jobs, m.fileJobId] : jobs;
}

/**
 * Job id → index of the message whose card it is: the first message that names it, directly or through its offer
 * (`jobOfOffer` gives the job an offer started, once the offer is read).
 */
export function cardOwners(
  messages: ReadonlyArray<FileRefs>,
  jobOfOffer: (offerId: string) => string | null | undefined
): Map<string, number> {
  const owners = new Map<string, number>();
  messages.forEach((m, i) => {
    for (const jobId of jobsOf(m, jobOfOffer)) if (!owners.has(jobId)) owners.set(jobId, i);
  });
  return owners;
}

/** True when message `i` names jobs, and an earlier message already draws the card of each. */
export function isDuplicateCard(
  m: FileRefs,
  i: number,
  owners: ReadonlyMap<string, number>,
  jobOfOffer: (offerId: string) => string | null | undefined
): boolean {
  const jobs = jobsOf(m, jobOfOffer);
  return (
    jobs.length > 0 &&
    jobs.every((jobId) => {
      const owner = owners.get(jobId);
      return owner !== undefined && owner !== i;
    })
  );
}

/** The parts of a chat message that hold or point to offer cards. */
export interface OfferRefs {
  fileOfferIds?: readonly string[];
}

/**
 * Offer id → index of the answer that draws its card: an answer that holds it at or after the last answer holding a
 * card (an older one draws nothing, FileOfferView's `superseded`), and any answer holding a deck card kept apart (walk
 * 26 Nov: a second deck in the same chat), which stays drawn under its own answer while it is not replaced. A pointer
 * to a card drawn here is a link to it, never a second copy (message-offers.tsx).
 */
export function offerDrawnAt(
  messages: ReadonlyArray<OfferRefs>,
  keptApart: (offerId: string) => boolean
): Map<string, number> {
  let lastOfferAt = -1;
  messages.forEach((m, j) => {
    if (m.fileOfferIds?.length) lastOfferAt = j;
  });
  const drawnAt = new Map<string, number>();
  messages.forEach((m, j) => {
    for (const id of m.fileOfferIds ?? [])
      if (j >= lastOfferAt || keptApart(id)) drawnAt.set(id, j);
  });
  return drawnAt;
}
