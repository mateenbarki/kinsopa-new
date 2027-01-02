/**
 * Puts an MP4's index (`moov`) in front of its media data.
 *
 * Phones write the index last; Instagram wants it first. Nothing is decoded or
 * copied: the new file is a list of references to ranges of the old one with the
 * index moved, so a 300 MB video takes as much memory as its index — and needs
 * neither a codec nor a media library.
 */
import { listMp4Boxes, type ByteReader, type Mp4Box } from '@kinsopa/shared';
import { blobReader } from '../files';
import { UnsupportedConversionError } from './messages';

const MAX_INDEX_BYTES = 64 * 1024 * 1024;

async function findAll(read: ByteReader, box: Mp4Box, path: string[]): Promise<Mp4Box[]> {
  const [type, ...rest] = path;
  const children = (
    await listMp4Boxes(read, box.start + box.header, box.start + box.size)
  ).filter((child) => child.type === type);
  if (rest.length === 0) return children;
  return (await Promise.all(children.map((child) => findAll(read, child, rest)))).flat();
}

/** Rewrites where each chunk of media data is, in place. */
async function shiftOffsets(index: Uint8Array, move: (offset: number) => number): Promise<void> {
  const read: ByteReader = async (from, length) => index.subarray(from, from + length);
  const [moov] = await listMp4Boxes(read, 0, index.length);
  if (!moov) throw new UnsupportedConversionError('This video’s index could not be read.');
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength);

  for (const type of ['stco', 'co64']) {
    for (const table of await findAll(read, moov, ['trak', 'mdia', 'minf', 'stbl', type])) {
      const start = table.start + table.header;
      const count = view.getUint32(start + 4);
      for (let entry = 0; entry < count; entry += 1) {
        if (type === 'co64') {
          const at = start + 8 + entry * 8;
          view.setBigUint64(at, BigInt(move(Number(view.getBigUint64(at)))));
        } else {
          const at = start + 8 + entry * 4;
          const moved = move(view.getUint32(at));
          if (moved > 0xffffffff) {
            throw new UnsupportedConversionError('This video is too large to repackage here.');
          }
          view.setUint32(at, moved);
        }
      }
    }
  }
}

/** The same video with its index first. Returns the input when it already is. */
export async function moveIndexFirst(file: Blob, mimeType: string): Promise<Blob> {
  const boxes = await listMp4Boxes(blobReader(file), 0, file.size);
  const moov = boxes.find((box) => box.type === 'moov');
  const mdat = boxes.find((box) => box.type === 'mdat');
  if (!moov || !mdat || moov.size > MAX_INDEX_BYTES) {
    throw new UnsupportedConversionError('This video’s index could not be read.');
  }
  if (moov.start < mdat.start) return file;

  const insertAt = mdat.start;
  const index = new Uint8Array(
    await file.slice(moov.start, moov.start + moov.size).arrayBuffer(),
  );
  // Data after the new position moves back by the index's size; data that was behind
  // the old one also loses it in front, so it stays where it was.
  await shiftOffsets(index, (offset) =>
    offset >= insertAt && offset < moov.start ? offset + moov.size : offset,
  );
  return new Blob(
    [
      file.slice(0, insertAt),
      index,
      file.slice(insertAt, moov.start),
      file.slice(moov.start + moov.size),
    ],
    { type: mimeType },
  );
}
