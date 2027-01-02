import { useRef, useState, type DragEvent, type ClipboardEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Crop,
  ImagePlus,
  Loader2,
  RefreshCw,
  Trash2,
  Video,
} from 'lucide-react';
import {
  PLATFORM_CAPABILITIES,
  mediaRuleFor,
  formatRatio,
  type PlatformKey,
  type PostTypeKey,
} from '@kinsopa/shared';
import { InfoNote } from '../ui/Feedback';
import type { Composer, ComposerMediaItem } from './useComposer';

const ratioOf = ({ facts }: ComposerMediaItem): number | null =>
  facts.width && facts.height ? facts.width / facts.height : null;

/** True when this file's ratio falls outside what the platform accepts. */
function needsFit(platform: PlatformKey, postType: PostTypeKey, item: ComposerMediaItem): boolean {
  const rule = mediaRuleFor(platform, postType);
  const aspect = item.kind === 'video' ? rule.video?.aspect : rule.image?.aspect;
  const ratio = ratioOf(item);
  if (!aspect || ratio === null) return false;
  return ratio < aspect.min - 0.005 || ratio > aspect.max + 0.005;
}

/**
 * The media step: click, drag and drop, or paste. Files stay on the device: they can
 * be replaced, reordered or removed freely, and a file whose ratio does not fit is
 * offered a crop or a pad instead of being cropped silently. What has to be converted
 * when the post is sent is said here, before the user commits to it.
 */
export function MediaDropZone({ composer, postType }: { composer: Composer; postType: PostTypeKey }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const { media, limits, selectedAccounts, addFiles, removeMedia, replaceMedia, moveMedia, setFit } =
    composer;

  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);

  const accept = [
    limits.acceptsImage ? 'image/*,.heic,.heif' : '',
    limits.acceptsVideo ? 'video/*,.mkv,.ts,.mts,.m2ts' : '',
  ]
    .filter(Boolean)
    .join(',');

  const hint =
    postType === 'story'
      ? 'Exactly one image or video, 9:16. Stories have no caption.'
      : postType === 'video'
        ? 'One video with its caption.'
        : postType === 'image'
          ? `Up to ${limits.maxImages} images.`
          : 'Text only — no files.';

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    addFiles(Array.from(event.dataTransfer.files ?? []));
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length > 0) {
      event.preventDefault();
      addFiles(files);
    }
  };

  if (postType === 'text') {
    return (
      <div className="rounded-card border border-dashed border-line bg-canvas px-4 py-4 text-[12.5px] text-muted">
        A text post has no files. Pick an image, video or story to attach media.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onPaste={handlePaste}
        tabIndex={0}
        role="button"
        aria-label="Add media"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') inputRef.current?.click();
        }}
        className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-card border-2 border-dashed px-4 py-6 text-center transition-colors ${
          dragging ? 'border-rose bg-accent-soft' : 'border-line bg-canvas hover:border-rose/50'
        }`}
      >
        <span className="flex size-9 items-center justify-center rounded-full bg-surface text-rose">
          {limits.acceptsVideo && !limits.acceptsImage ? (
            <Video className="size-4" aria-hidden="true" />
          ) : (
            <ImagePlus className="size-4" aria-hidden="true" />
          )}
        </span>
        <p className="text-[13px] font-semibold text-ink">
          {media.length === 0 ? 'Click to choose files or drag and drop' : 'Add more files'}
        </p>
        <p className="text-[11.5px] text-muted">or paste from clipboard</p>
        <p className="text-[11px] text-muted">
          {hint} Files stay on your device until you post.
        </p>
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={!limits.single}
          className="hidden"
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
      </div>

      {composer.missingFiles.length > 0 ? (
        <InfoNote tone="warning">
          {composer.missingFiles.map((file) => file.fileName).join(', ')}{' '}
          {composer.missingFiles.length === 1 ? 'is' : 'are'} not on this device. Drafts keep their
          files in the browser where they were saved. Add{' '}
          {composer.missingFiles.length === 1 ? 'it' : 'them'} again to post from here.
        </InfoNote>
      ) : null}

      {media.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {media.map((item, index) => {
            const fitPlatforms = selectedAccounts
              .map((account) => account.platform as PlatformKey)
              .filter((platform) => needsFit(platform, postType, item));
            return (
              <li
                key={item.id}
                className="w-[128px] rounded-row border border-line bg-surface p-1.5"
                draggable
                onDragStart={(event) => event.dataTransfer.setData('text/plain', String(index))}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const from = Number(event.dataTransfer.getData('text/plain'));
                  if (Number.isInteger(from) && from !== index) {
                    const step = from < index ? 1 : -1;
                    for (let i = from; i !== index; i += step) {
                      moveMedia(media[i]!.id, step === 1 ? 1 : -1);
                    }
                  }
                }}
              >
                <div className="relative aspect-square overflow-hidden rounded-row bg-canvas">
                  {item.previewUrl && item.kind === 'image' ? (
                    <img src={item.previewUrl} alt="" className="size-full object-cover" />
                  ) : item.previewUrl && item.kind === 'video' ? (
                    <video src={item.previewUrl} className="size-full object-cover" muted playsInline />
                  ) : (
                    <div className="flex size-full items-center justify-center text-muted">
                      {item.kind === 'video' ? <Video className="size-5" /> : <ImagePlus className="size-5" />}
                    </div>
                  )}

                  {item.status === 'reading' ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-ink/40 text-white">
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                      <span className="sr-only">Reading {item.fileName}</span>
                    </div>
                  ) : null}

                  {item.status === 'failed' ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[#7d1c19]/85 px-1 text-center text-white">
                      <AlertCircle className="size-4" aria-hidden="true" />
                      <span className="text-[10px] leading-tight">{item.error}</span>
                    </div>
                  ) : null}

                  <div className="absolute inset-x-0 top-0 flex justify-between p-1">
                    <span className="rounded-full bg-ink/60 px-1.5 text-[10px] font-semibold text-white">
                      {index + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeMedia(item.id)}
                      aria-label={`Remove ${item.fileName}`}
                      className="rounded-full bg-ink/60 p-1 text-white hover:bg-ink"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="mt-1 flex items-center justify-between gap-0.5">
                  <button
                    type="button"
                    onClick={() => moveMedia(item.id, -1)}
                    disabled={index === 0}
                    aria-label="Move earlier"
                    className="rounded p-1 text-muted hover:text-ink disabled:opacity-30"
                  >
                    <ArrowLeft className="size-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      replaceTarget.current = item.id;
                      replaceInput.current?.click();
                    }}
                    className="rounded p-1 text-muted hover:text-ink"
                    aria-label={`Replace ${item.fileName}`}
                  >
                    <RefreshCw className="size-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveMedia(item.id, 1)}
                    disabled={index === media.length - 1}
                    aria-label="Move later"
                    className="rounded p-1 text-muted hover:text-ink disabled:opacity-30"
                  >
                    <ArrowRight className="size-3" aria-hidden="true" />
                  </button>
                </div>

                {fitPlatforms.length > 0 ? (
                  <div className="mt-1 rounded-row bg-[#fdf8ed] p-1.5 text-[10.5px] leading-tight text-[#6b5320]">
                    <p className="mb-1 flex items-center gap-1">
                      <Crop className="size-3 shrink-0" aria-hidden="true" />
                      {formatRatio(ratioOf(item)!)}{' '}
                      does not fit{' '}
                      {fitPlatforms.length === 1
                        ? PLATFORM_CAPABILITIES[fitPlatforms[0]!].shortLabel
                        : 'every platform'}.
                    </p>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => setFit(item.id, 'pad')}
                        className={`rounded-full px-1.5 py-0.5 font-semibold ${item.fit === 'pad' ? 'bg-[#6b5320] text-white' : 'bg-white'}`}
                      >
                        Pad
                      </button>
                      <button
                        type="button"
                        onClick={() => setFit(item.id, 'crop')}
                        className={`rounded-full px-1.5 py-0.5 font-semibold ${item.fit === 'crop' ? 'bg-[#6b5320] text-white' : 'bg-white'}`}
                      >
                        Crop
                      </button>
                    </div>
                  </div>
                ) : null}

                {(composer.conversions.get(item.id) ?? []).map((note) => (
                  <p key={note} className="mt-1 text-[10.5px] leading-tight text-muted">
                    {note}
                  </p>
                ))}
              </li>
            );
          })}
        </ul>
      ) : null}

      <input
        ref={replaceInput}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          const id = replaceTarget.current;
          if (file && id) replaceMedia(id, file);
          replaceTarget.current = null;
          event.target.value = '';
        }}
      />
    </div>
  );
}
