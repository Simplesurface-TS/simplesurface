export function makeMoeUsageIdempotencyKey(args: {
  runId: string;
  turnSequenceNum: number;
  eventSequence: number;
  operation: string;
  /** Set on a retry of a failed turn, which re-runs the same stored question. */
  attempt?: string;
}): string {
  const turn = args.attempt
    ? `turn-${args.turnSequenceNum}-${args.attempt}`
    : `turn-${args.turnSequenceNum}`;
  return `${args.runId}:${turn}:${args.eventSequence}:${args.operation}`;
}
