import { useState } from "react";

/**
 * Whether this page watched the run while it was running. A run that was already finished when the page
 * loaded is a recorded result, and must never read as one that just happened.
 */
export function useSeenRunning(running: boolean): boolean {
  const [seen, setSeen] = useState(running);
  if (running && !seen) setSeen(true);
  return seen;
}

export const finishedLabel = (seenRunning: boolean) =>
  seenRunning ? "Finished just now" : "Recorded run";
