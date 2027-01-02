/**
 * Bringing a stored file back to this device, because it has to be converted and only the
 * browser does that. The bytes go straight to a temporary file, not into memory.
 */
import { removeTempFile, tempFileName, temporaryDirectory } from './tempFiles';

export interface StoredDownload {
  file: File;
  /** Frees the temporary file. The file cannot be read afterwards. */
  dispose: () => Promise<void>;
}

async function createTarget(name: string): Promise<FileSystemFileHandle | null> {
  try {
    const handle = await (await temporaryDirectory()).getFileHandle(name, { create: true });
    return 'createWritable' in handle ? handle : null;
  } catch {
    return null;
  }
}

export async function downloadStored(input: {
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  signal: AbortSignal;
  onProgress: (receivedBytes: number) => void;
}): Promise<StoredDownload> {
  const { signal, onProgress } = input;
  const failed = (cause?: unknown) =>
    new Error(`${input.fileName} could not be fetched from storage. Try again.`, { cause });

  const tempName = tempFileName();
  const dispose = () => removeTempFile(tempName);
  try {
    // The link is its own permission: no cookie, and nothing to leak into it.
    const response = await fetch(input.url, { signal, credentials: 'omit' }).catch((error) => {
      signal.throwIfAborted();
      throw failed(error);
    });
    if (!response.ok || !response.body) throw failed(response.status);

    const target = await createTarget(tempName);
    let received = 0;
    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
          received += chunk.byteLength;
          onProgress(received);
          controller.enqueue(chunk);
        },
      }),
    );
    let content: Blob;
    if (target) {
      await counted.pipeTo(await target.createWritable(), { signal });
      content = await target.getFile();
    } else {
      // Without a private file system the browser itself decides where to keep it.
      content = await new Response(counted).blob();
      signal.throwIfAborted();
    }
    if (content.size !== input.sizeBytes) throw failed('incomplete');
    return { file: new File([content], input.fileName, { type: input.mimeType }), dispose };
  } catch (error) {
    await dispose();
    signal.throwIfAborted();
    throw error;
  }
}
