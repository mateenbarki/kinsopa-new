import { useRef, useState, type DragEvent, type ClipboardEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Crop,
  ImagePlus,
  RefreshCw,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import {
  PLATFORM_CAPABILITIES,
  mediaRuleFor,
  formatRatio,
  type PlatformKey,
  type PostTypeKey,
} from '@kinsopa/shared';
import type { Composer, ComposerMediaItem } from './useComposer';

/** True when this file's ratio falls outside what the platform accepts. */
function needsFit(platform: PlatformKey, postType: PostTypeKey, item: ComposerMediaItem): boolean {
  const rule = mediaRuleFor(platform, postType);
  const aspect = item.kind === 'video' ? rule.video?.aspect : rule.image?.aspect;
  if (!aspect || !item.width || !item.height) return false;
  const ratio = item.width / item.height;
  return ratio < aspect.min - 0.005 || ratio > aspect.max + 0.005;
}

/**
 * The media step: click, drag and drop, or paste. Each file shows its own
 * progress and can be retried, replaced, reordered or removed, and a file whose
 * ratio does not fit is offered a crop or a pad instead of being cropped silently.
 */
export function MediaDropZone({ composer, postType }: { composer: Composer; postType: PostTypeKey }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const { media, limits, selectedAccounts, addFiles, removeMedia, replaceMedia, retryMedia, moveMedia, setFit } =
    composer;

  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);

  const accept = [
    limits.acceptsImage ? 'image/*' : '',
    limits.acceptsVideo ? 'video/*' : '',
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
          {media.length === 0 ? 'Click to upload or drag and drop' : 'Add more files'}
        </p>
        <p className="text-[11.5px] text-muted">or paste from clipboard</p>
        <p className="text-[11px] text-muted">{hint}</p>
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

                  {item.status === 'uploading' ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-ink/70 text-white">
                      <span className="text-[11px] font-semibold">{item.progress}%</span>
                      <span className="h-1 w-16 overflow-hidden rounded-full bg-white/30">
                        <span
                          className="block h-full bg-white transition-all"
                          style={{ width: `${item.progress}%` }}
                        />
                      </span>
                    </div>
                  ) : null}

                  {item.status === 'failed' ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[#7d1c19]/85 px-1 text-center text-white">
                      <AlertCircle className="size-4" aria-hidden="true" />
                      <span className="text-[10px] leading-tight">{item.error ?? 'Upload failed'}</span>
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
                  {item.status === 'failed' ? (
                    <button
                      type="button"
                      onClick={() => retryMedia(item.id)}
                      className="rounded p-1 text-rose hover:text-rose-hover"
                      aria-label="Retry upload"
                    >
                      <Upload className="size-3" aria-hidden="true" />
                    </button>
                  ) : null}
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
                      {item.width && item.height ? `${formatRatio(item.width / item.height)} ` : ''}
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
