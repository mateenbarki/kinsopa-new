import type { MediaFacts, OutputProfile } from '@kinsopa/shared';

export interface ConvertRequest {
  file: File;
  facts: MediaFacts;
  profile: OutputProfile;
  /** Name of the temporary file, chosen by the page so it can always delete it. */
  tempName: string;
}

export type ConvertResponse =
  /** Null while the work has no measurable progress. */
  | { type: 'progress'; value: number | null }
  | { type: 'done'; blob: Blob }
  | { type: 'error'; unsupported: boolean; message: string };

/** The browser lacks something; another way of converting may still work. */
export class UnsupportedConversionError extends Error {
  override name = 'UnsupportedConversionError';
}
