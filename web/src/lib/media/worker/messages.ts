import type { MediaFacts, OutputProfile } from '@kinsopa/shared';

export type WorkerRequest =
  | {
      task: 'convert';
      file: File;
      facts: MediaFacts;
      profile: OutputProfile;
      /** Name of the temporary file, chosen by the page so it can always delete it. */
      tempName: string;
    }
  /** Opens a picture the browser cannot, and makes a small version it can show. */
  | { task: 'picture'; file: File }
  /** Reads a container the page's own header reader does not know. */
  | { task: 'video'; file: File };

export type WorkerResult =
  | { type: 'done'; blob: Blob }
  | { type: 'picture'; width: number; height: number; preview: Blob }
  | { type: 'video'; facts: MediaFacts };

export type WorkerResponse =
  | WorkerResult
  /** Null while the work has no measurable progress. */
  | { type: 'progress'; value: number | null }
  | { type: 'error'; unsupported: boolean; message: string };

/** This browser lacks something the work needs. The message says what. */
export class UnsupportedConversionError extends Error {
  override name = 'UnsupportedConversionError';
}
