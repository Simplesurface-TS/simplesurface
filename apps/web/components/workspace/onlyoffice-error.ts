/**
 * What the analyst reads when the file viewer can't open a document. The editor's `error` state holds whatever came
 * back (an API code such as `onlyoffice_disabled`, a network message, the Document Server's own wording); none of it
 * is for the screen. Known codes get their own plain line, everything else the generic one, and a viewer that is off
 * gets no Retry (trying again cannot turn it on).
 */
export interface ViewerErrorWords {
  title: string;
  hint: string;
  /** Whether trying again can help. */
  retry: boolean;
}

export function viewerErrorWords(code: string | null): ViewerErrorWords {
  if (code === "onlyoffice_disabled") {
    return {
      title: "The file viewer is off here.",
      hint: "Download the file to open it.",
      retry: false,
    };
  }
  return {
    title: "This file couldn’t be opened here.",
    hint: "Try again, or download the file to open it.",
    retry: true,
  };
}
