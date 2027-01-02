/**
 * What a video file really is, read from its container header.
 *
 * Deciding whether a video can be published unchanged needs its codecs, size,
 * frame rate and layout — not a media library. This reads just those few hundred
 * bytes, wherever they are in the file, so a compatible video never loads the
 * conversion code and a 2 GB file is never read into memory.
 *
 * MP4 and MOV (ISO-BMFF) and WebM/Matroska (EBML) are understood. Anything the
 * header does not say stays null, and the planner treats null as "unknown".
 */

/** Reads `length` bytes at `offset`; may return fewer at the end of the file. */
export type ByteReader = (offset: number, length: number) => Promise<Uint8Array>;

export interface VideoHeader {
  mimeType: 'video/mp4' | 'video/quicktime' | 'video/webm' | 'video/x-matroska';
  /** As displayed, with the rotation applied. */
  width: number | null;
  height: number | null;
  durationSec: number | null;
  /** ffprobe's names: `h264`, `hevc`, `vp9`, `aac`, `opus`, … */
  videoCodec: string | null;
  audioCodec: string | null;
  fps: number | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  /** MP4/MOV only: the index sits before the media data. */
  moovFirst: boolean | null;
  /** MP4 only: written in fragments, as browsers record it. */
  fragmented: boolean;
}

export interface Mp4Box {
  type: string;
  start: number;
  /** Bytes of the box header: the payload begins at `start + header`. */
  header: number;
  size: number;
}

const ascii = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + length));

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const MAX_BOXES = 4096;

/** The boxes between two offsets, without reading their contents. */
export async function listMp4Boxes(read: ByteReader, from: number, to: number): Promise<Mp4Box[]> {
  const boxes: Mp4Box[] = [];
  let offset = from;
  while (offset + 8 <= to && boxes.length < MAX_BOXES) {
    const head = await read(offset, 16);
    if (head.length < 8) break;
    const view = viewOf(head);
    let size = view.getUint32(0);
    let header = 8;
    if (size === 1 && head.length >= 16) {
      size = Number(view.getBigUint64(8));
      header = 16;
    } else if (size === 0) {
      size = to - offset;
    }
    if (size < header) break;
    boxes.push({ type: ascii(head, 4, 4), start: offset, header, size });
    offset += size;
  }
  return boxes;
}

const VIDEO_FOURCC: Record<string, string> = {
  avc1: 'h264',
  avc3: 'h264',
  hvc1: 'hevc',
  hev1: 'hevc',
  dvh1: 'hevc',
  dvhe: 'hevc',
  vp08: 'vp8',
  vp09: 'vp9',
  av01: 'av1',
  mp4v: 'mpeg4',
  jpeg: 'mjpeg',
  apch: 'prores',
  apcn: 'prores',
  apcs: 'prores',
  apco: 'prores',
  ap4h: 'prores',
};

const AUDIO_FOURCC: Record<string, string> = {
  mp4a: 'aac',
  Opus: 'opus',
  'ac-3': 'ac3',
  'ec-3': 'eac3',
  fLaC: 'flac',
  alac: 'alac',
  '.mp3': 'mp3',
  sowt: 'pcm',
  twos: 'pcm',
  lpcm: 'pcm',
  in24: 'pcm',
  fl32: 'pcm',
  ipcm: 'pcm',
};

/**
 * What an `mp4a` track really holds, from its decoder descriptor. The sample entry
 * itself cannot be trusted: it says "two channels" for mono and for surround, and
 * `mp4a` also carries MP3.
 */
function mp4aDetails(entry: Uint8Array): { codec: string; channels: number | null } {
  const unknown = { codec: 'aac', channels: null };
  let at = -1;
  for (let index = 0; index + 4 <= entry.length; index += 1) {
    if (ascii(entry, index, 4) === 'esds') {
      at = index + 8;
      break;
    }
  }
  if (at < 0) return unknown;

  /** Steps over a descriptor's tag and its variable-length size. */
  const enter = (tag: number): boolean => {
    if (entry[at] !== tag) return false;
    at += 1;
    while (at < entry.length && entry[at]! & 0x80) at += 1;
    at += 1;
    return true;
  };
  if (!enter(0x03)) return unknown;
  const flags = entry[at + 2] ?? 0;
  at += 3 + (flags & 0x80 ? 2 : 0) + (flags & 0x20 ? 2 : 0);
  if (flags & 0x40) at += 1 + (entry[at] ?? 0);
  if (!enter(0x04)) return unknown;
  const objectType = entry[at];
  if (objectType === 0x6b || objectType === 0x69) return { codec: 'mp3', channels: null };
  at += 13;
  if (!enter(0x05) || at + 1 >= entry.length) return unknown;
  // AudioSpecificConfig: 5 bits object type, 4 bits rate index, 4 bits channels.
  const bits = (entry[at]! << 8) | entry[at + 1]!;
  const plain = bits >> 11 !== 31 && ((bits >> 7) & 0xf) !== 15;
  const layout = (bits >> 3) & 0xf;
  return { codec: 'aac', channels: plain && layout > 0 ? (layout === 7 ? 8 : layout) : null };
}

async function readMp4(read: ByteReader, size: number): Promise<VideoHeader | null> {
  const top = await listMp4Boxes(read, 0, size);
  const moov = top.find((box) => box.type === 'moov');
  const ftyp = top.find((box) => box.type === 'ftyp');
  const mdat = top.find((box) => box.type === 'mdat');
  if (!moov) return null;

  const brand = ftyp ? ascii(await read(ftyp.start + ftyp.header, 4), 0, 4) : 'qt  ';
  const header: VideoHeader = {
    mimeType: brand === 'qt  ' ? 'video/quicktime' : 'video/mp4',
    width: null,
    height: null,
    durationSec: null,
    videoCodec: null,
    audioCodec: null,
    fps: null,
    audioChannels: null,
    audioSampleRate: null,
    moovFirst: mdat ? moov.start < mdat.start : true,
    fragmented: top.some((box) => box.type === 'moof'),
  };

  const children = (box: Mp4Box) =>
    listMp4Boxes(read, box.start + box.header, box.start + box.size);
  const payload = (box: Mp4Box, length: number) =>
    read(box.start + box.header, Math.min(length, box.size - box.header));
  const find = async (box: Mp4Box, ...path: string[]): Promise<Mp4Box | null> => {
    let current: Mp4Box | undefined = box;
    for (const type of path) {
      if (!current) return null;
      current = (await children(current)).find((child) => child.type === type);
    }
    return current ?? null;
  };
  /** `mvhd` and `mdhd` share this layout: a version, two dates, scale, duration. */
  const timing = async (box: Mp4Box): Promise<{ seconds: number }> => {
    const data = await payload(box, 32);
    const view = viewOf(data);
    const wide = data[0] === 1;
    const scale = view.getUint32(wide ? 20 : 12);
    const duration = wide ? Number(view.getBigUint64(24)) : view.getUint32(16);
    return { seconds: scale > 0 ? duration / scale : 0 };
  };

  for (const box of await children(moov)) {
    if (box.type === 'mvex') header.fragmented = true;
    if (box.type === 'mvhd') {
      const { seconds } = await timing(box);
      if (seconds > 0) header.durationSec = seconds;
    }
    if (box.type !== 'trak') continue;

    const mdia = await find(box, 'mdia');
    const hdlr = mdia && (await find(mdia, 'hdlr'));
    const stbl = mdia && (await find(mdia, 'minf', 'stbl'));
    const stsd = stbl && (await find(stbl, 'stsd'));
    if (!mdia || !hdlr || !stbl || !stsd) continue;
    const handler = ascii(await payload(hdlr, 12), 8, 4);
    const entry = (await payload(stsd, 2048)).subarray(8);
    if (entry.length < 36) continue;
    const fourcc = ascii(entry, 4, 4);

    if (handler === 'vide' && header.videoCodec === null) {
      header.videoCodec = VIDEO_FOURCC[fourcc] ?? fourcc.trim().toLowerCase();
      const view = viewOf(entry);
      let width = view.getUint16(32);
      let height = view.getUint16(34);
      const tkhd = await find(box, 'tkhd');
      if (tkhd) {
        const data = await payload(tkhd, 96);
        const matrix = data[0] === 1 ? 52 : 40;
        if (data.length >= matrix + 8) {
          const track = viewOf(data);
          // A quarter turn swaps the axes: `a` is zero and `b` is not.
          const quarterTurn = track.getInt32(matrix) === 0 && track.getInt32(matrix + 4) !== 0;
          if (quarterTurn) [width, height] = [height, width];
        }
      }
      if (width > 0 && height > 0) {
        header.width = width;
        header.height = height;
      }
      const mdhd = await find(mdia, 'mdhd');
      const stsz = (await find(stbl, 'stsz')) ?? (await find(stbl, 'stz2'));
      if (mdhd && stsz) {
        const { seconds } = await timing(mdhd);
        const sizes = await payload(stsz, 12);
        const samples = sizes.length >= 12 ? viewOf(sizes).getUint32(8) : 0;
        if (seconds > 0 && samples > 1) header.fps = samples / seconds;
      }
    }

    if (handler === 'soun' && header.audioCodec === null) {
      const mp4a = fourcc === 'mp4a' ? mp4aDetails(entry) : null;
      header.audioCodec =
        mp4a?.codec ?? AUDIO_FOURCC[fourcc] ?? fourcc.trim().toLowerCase();
      const view = viewOf(entry);
      header.audioChannels = mp4a ? mp4a.channels : view.getUint16(24) || null;
      header.audioSampleRate = view.getUint16(32) || null;
    }
  }

  return header.videoCodec ? header : null;
}

// ── WebM and Matroska ───────────────────────────────────────────────────────

const EBML = {
  root: 0x1a45dfa3,
  docType: 0x4282,
  segment: 0x18538067,
  info: 0x1549a966,
  timestampScale: 0x2ad7b1,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  codecId: 0x86,
  defaultDuration: 0x23e383,
  video: 0xe0,
  pixelWidth: 0xb0,
  pixelHeight: 0xba,
  audio: 0xe1,
  channels: 0x9f,
  sampleRate: 0xb5,
  cluster: 0x1f43b675,
} as const;

const MATROSKA_CODECS: [prefix: string, codec: string][] = [
  ['V_MPEG4/ISO/AVC', 'h264'],
  ['V_MPEGH/ISO/HEVC', 'hevc'],
  ['V_VP8', 'vp8'],
  ['V_VP9', 'vp9'],
  ['V_AV1', 'av1'],
  ['A_OPUS', 'opus'],
  ['A_VORBIS', 'vorbis'],
  ['A_AAC', 'aac'],
  ['A_MPEG/L3', 'mp3'],
  ['A_FLAC', 'flac'],
  ['A_AC3', 'ac3'],
  ['A_EAC3', 'eac3'],
  ['A_PCM', 'pcm'],
];

const matroskaCodec = (id: string): string =>
  MATROSKA_CODECS.find(([prefix]) => id.startsWith(prefix))?.[1] ??
  id.replace(/^[AV]_/, '').toLowerCase();

interface Element {
  id: number;
  start: number;
  end: number;
}

function* elements(bytes: Uint8Array, from: number, to: number): Generator<Element> {
  let offset = from;
  while (offset < to) {
    const first = bytes[offset];
    if (!first) return;
    const idLength = Math.clz32(first) - 23;
    if (idLength > 4 || offset + idLength >= to) return;
    let id = 0;
    for (let index = 0; index < idLength; index += 1) id = id * 256 + bytes[offset + index]!;
    offset += idLength;

    const sizeFirst = bytes[offset];
    if (!sizeFirst) return;
    const sizeLength = Math.clz32(sizeFirst) - 23;
    let size = sizeFirst & (0xff >> sizeLength);
    let unknown = size === 0xff >> sizeLength;
    for (let index = 1; index < sizeLength; index += 1) {
      const byte = bytes[offset + index] ?? 0;
      if (byte !== 0xff) unknown = false;
      size = size * 256 + byte;
    }
    offset += sizeLength;
    const end = unknown ? to : offset + size;
    yield { id, start: offset, end: Math.min(end, to) };
    offset = end;
  }
}

/** Live recordings put nothing useful further in than this. */
const MATROSKA_HEADER_BYTES = 256 * 1024;

async function readMatroska(read: ByteReader, size: number): Promise<VideoHeader | null> {
  const bytes = await read(0, Math.min(size, MATROSKA_HEADER_BYTES));
  const view = viewOf(bytes);
  const unsigned = (element: Element): number => {
    let value = 0;
    for (let at = element.start; at < element.end; at += 1) value = value * 256 + bytes[at]!;
    return value;
  };
  const float = (element: Element): number =>
    element.end - element.start === 8
      ? view.getFloat64(element.start)
      : element.end - element.start === 4
        ? view.getFloat32(element.start)
        : 0;
  const text = (element: Element): string =>
    ascii(bytes, element.start, element.end - element.start).replace(/\0+$/, '');

  const header: VideoHeader = {
    mimeType: 'video/x-matroska',
    width: null,
    height: null,
    durationSec: null,
    videoCodec: null,
    audioCodec: null,
    fps: null,
    audioChannels: null,
    audioSampleRate: null,
    moovFirst: null,
    fragmented: false,
  };

  for (const root of elements(bytes, 0, bytes.length)) {
    if (root.id === EBML.root) {
      for (const field of elements(bytes, root.start, root.end)) {
        if (field.id === EBML.docType && text(field) === 'webm') header.mimeType = 'video/webm';
      }
    }
    if (root.id !== EBML.segment) continue;
    for (const section of elements(bytes, root.start, root.end)) {
      if (section.id === EBML.cluster) break;
      if (section.id === EBML.info) {
        let scale = 1_000_000;
        let duration = 0;
        for (const field of elements(bytes, section.start, section.end)) {
          if (field.id === EBML.timestampScale) scale = unsigned(field);
          if (field.id === EBML.duration) duration = float(field);
        }
        if (duration > 0) header.durationSec = (duration * scale) / 1e9;
      }
      if (section.id !== EBML.tracks) continue;
      for (const track of elements(bytes, section.start, section.end)) {
        if (track.id !== EBML.trackEntry) continue;
        let codec = '';
        let frameNs = 0;
        let width = 0;
        let height = 0;
        let channels = 1;
        let sampleRate = 8000;
        for (const field of elements(bytes, track.start, track.end)) {
          if (field.id === EBML.codecId) codec = text(field);
          if (field.id === EBML.defaultDuration) frameNs = unsigned(field);
          if (field.id === EBML.video) {
            for (const detail of elements(bytes, field.start, field.end)) {
              if (detail.id === EBML.pixelWidth) width = unsigned(detail);
              if (detail.id === EBML.pixelHeight) height = unsigned(detail);
            }
          }
          if (field.id === EBML.audio) {
            for (const detail of elements(bytes, field.start, field.end)) {
              if (detail.id === EBML.channels) channels = unsigned(detail);
              if (detail.id === EBML.sampleRate) sampleRate = float(detail);
            }
          }
        }
        if (codec.startsWith('V_') && header.videoCodec === null) {
          header.videoCodec = matroskaCodec(codec);
          header.width = width || null;
          header.height = height || null;
          if (frameNs > 0) header.fps = 1e9 / frameNs;
        }
        if (codec.startsWith('A_') && header.audioCodec === null) {
          header.audioCodec = matroskaCodec(codec);
          header.audioChannels = channels;
          header.audioSampleRate = sampleRate || null;
        }
      }
    }
  }
  return header.videoCodec ? header : null;
}

/** Null when the file is not an MP4, MOV, WebM or Matroska video. */
export async function readVideoHeader(
  read: ByteReader,
  size: number,
): Promise<VideoHeader | null> {
  const head = await read(0, 12);
  if (head.length < 12) return null;
  try {
    if (viewOf(head).getUint32(0) === EBML.root) return await readMatroska(read, size);
    if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(ascii(head, 4, 4))) {
      return await readMp4(read, size);
    }
  } catch (error) {
    // A truncated or damaged header reads past its own end.
    if (error instanceof RangeError) return null;
    throw error;
  }
  return null;
}
