import type { ReactNode } from 'react';
import { Bookmark, Heart, MessageCircle, Repeat2, Send, Share2, ThumbsUp } from 'lucide-react';
import type { PlatformKey } from '@kinsopa/shared';
import type { PostTypeKey } from '@kinsopa/shared';
import { PlatformMark } from '../PlatformMark';

export interface PreviewMedia {
  kind: 'image' | 'video';
  /** Signed preview URL, or null while the file is still uploading. */
  url: string | null;
}

export interface PreviewProps {
  platform: PlatformKey;
  name: string;
  avatarUrl?: string | null;
  text: string;
  media?: PreviewMedia[];
  /** Which carousel item the user is looking at. */
  mediaIndex?: number;
  postType?: PostTypeKey;
}

/**
 * An approximation of how each network lays a post out. It shows the real media
 * the user attached, the account that will post, and a story frame when the post
 * is a story — a story is never drawn as a feed card.
 */
export function PostPreview(props: PreviewProps) {
  const { platform, postType } = props;
  if (postType === 'story') return <StoryFrame {...props} />;
  const Layout = LAYOUTS[platform] ?? LAYOUTS.facebook!;
  return (
    <article className="overflow-hidden rounded-card border border-line bg-surface text-left shadow-[0_20px_50px_-30px_rgba(16,19,18,0.35)]">
      <Layout {...props} />
    </article>
  );
}

function Avatar({ name, avatarUrl, size = 36 }: { name: string; avatarUrl?: string | null; size?: number }) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt=""
        style={{ width: size, height: size }}
        className="shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full bg-[#c9a48a] text-[13px] font-semibold text-white"
      aria-hidden="true"
    >
      {name.trim().slice(0, 1).toUpperCase() || 'K'}
    </span>
  );
}

function Header({
  platform,
  name,
  avatarUrl,
  detail,
}: {
  platform: PlatformKey;
  name: string;
  avatarUrl?: string | null;
  detail: string;
}) {
  return (
    <header className="flex items-center gap-2.5 px-4 py-3">
      <Avatar name={name} avatarUrl={avatarUrl} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold text-ink">{name}</span>
        <span className="block truncate text-[11.5px] text-muted">{detail}</span>
      </span>
      <PlatformMark platform={platform} size={18} />
    </header>
  );
}

function Text({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p className={`whitespace-pre-wrap break-words px-4 pb-3 text-[13.5px] leading-[1.55] text-ink ${className}`}>
      {children}
    </p>
  );
}

function currentMedia(props: PreviewProps): PreviewMedia | undefined {
  const list = props.media ?? [];
  if (list.length === 0) return undefined;
  return list[Math.min(props.mediaIndex ?? 0, list.length - 1)];
}

/** Real media when there is some, a neutral placeholder while it uploads. */
function Media({ item, shape, rounded = '' }: { item?: PreviewMedia; shape: string; rounded?: string }) {
  if (!item) {
    return (
      <div className={`flex items-center justify-center bg-soft text-[12px] text-muted ${shape} ${rounded}`}>
        No media yet
      </div>
    );
  }
  if (!item.url) {
    return (
      <div className={`flex items-center justify-center bg-soft text-[12px] text-muted ${shape} ${rounded}`}>
        Uploading…
      </div>
    );
  }
  if (item.kind === 'video') {
    return (
      <video
        src={item.url}
        className={`w-full bg-black object-cover ${shape} ${rounded}`}
        muted
        playsInline
        loop
        autoPlay
      />
    );
  }
  return <img src={item.url} alt="" className={`w-full object-cover ${shape} ${rounded}`} />;
}

function Actions({ items }: { items: [typeof Heart, string][] }) {
  return (
    <footer className="flex justify-around border-t border-line px-3 py-2.5 text-[12px] text-muted">
      {items.map(([Icon, label]) => (
        <span key={label} className="flex items-center gap-1.5">
          <Icon className="size-4" aria-hidden="true" />
          {label}
        </span>
      ))}
    </footer>
  );
}

function Instagram(props: PreviewProps) {
  return (
    <>
      <Header platform="instagram" name={props.name} avatarUrl={props.avatarUrl} detail="Now" />
      <Media item={currentMedia(props)} shape="aspect-square" />
      <div className="flex items-center gap-3 px-4 py-2.5 text-ink" aria-hidden="true">
        <Heart className="size-5" />
        <MessageCircle className="size-5" />
        <Send className="size-5" />
        <Bookmark className="ml-auto size-5" />
      </div>
      {props.text.trim() ? (
        <Text className="line-clamp-3">
          <strong className="font-semibold">{props.name}</strong> {props.text}
        </Text>
      ) : null}
    </>
  );
}

function Feed(props: PreviewProps) {
  const linkedin = props.platform === 'linkedin';
  return (
    <>
      <Header
        platform={props.platform}
        name={props.name}
        avatarUrl={props.avatarUrl}
        detail={linkedin ? 'Ceramics studio · Now' : 'Just now'}
      />
      {props.text.trim() ? (
        <Text className={linkedin ? 'line-clamp-4' : ''}>{props.text}</Text>
      ) : null}
      <Media item={currentMedia(props)} shape={props.platform === 'x' ? 'aspect-video' : 'aspect-[4/3]'} />
      <Actions
        items={[
          [ThumbsUp, 'Like'],
          [MessageCircle, 'Comment'],
          [props.platform === 'x' ? Repeat2 : Share2, props.platform === 'x' ? 'Repost' : 'Share'],
        ]}
      />
    </>
  );
}

function Thread(props: PreviewProps) {
  return (
    <>
      <Header platform={props.platform} name={props.name} avatarUrl={props.avatarUrl} detail="Now" />
      <div className="pb-3 pl-[46px]">
        {props.text.trim() ? <Text>{props.text}</Text> : null}
        {currentMedia(props) ? (
          <div className="px-4">
            <Media item={currentMedia(props)} shape="aspect-[4/5] w-3/5" rounded="rounded-input" />
          </div>
        ) : null}
        <div className="flex gap-4 px-4 pt-3 text-muted" aria-hidden="true">
          <Heart className="size-4" />
          <MessageCircle className="size-4" />
          <Repeat2 className="size-4" />
          <Send className="size-4" />
        </div>
      </div>
    </>
  );
}

function Tall(props: PreviewProps) {
  const tiktok = props.platform === 'tiktok';
  return (
    <>
      <Header
        platform={props.platform}
        name={props.name}
        avatarUrl={props.avatarUrl}
        detail={tiktok ? 'For You' : 'Pin'}
      />
      <div className={`relative ${tiktok ? 'aspect-[9/13] bg-ink' : 'aspect-[2/3] bg-soft'}`}>
        <div className="absolute inset-0">
          <Media item={currentMedia(props)} shape="h-full" />
        </div>
        {tiktok ? (
          props.text.trim() ? (
            <p className="absolute inset-x-0 bottom-0 line-clamp-3 bg-gradient-to-t from-black/80 to-transparent px-4 pb-4 pt-10 text-[12.5px] leading-5 text-white">
              {props.text}
            </p>
          ) : null
        ) : (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-white/95 to-transparent px-4 pb-3 pt-8">
            {props.text.trim() ? (
              <p className="line-clamp-2 text-[12.5px] leading-5 text-ink">{props.text}</p>
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}

/** 9:16 frame, progress bars, no caption — a story is not a feed post. */
function StoryFrame(props: PreviewProps) {
  return (
    <article className="overflow-hidden rounded-card border border-line bg-ink text-left shadow-[0_20px_50px_-30px_rgba(16,19,18,0.35)]">
      <div className="relative aspect-[9/16] w-full bg-ink">
        <div className="absolute inset-0">
          <Media item={currentMedia(props)} shape="h-full" />
        </div>
        <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-black/55 to-transparent px-3 pb-6 pt-2.5">
          <div className="mb-2 flex gap-1" aria-hidden="true">
            {[0, 1, 2].map((index) => (
              <span
                key={index}
                className={`h-0.5 flex-1 rounded-full ${index === 0 ? 'bg-white' : 'bg-white/40'}`}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Avatar name={props.name} avatarUrl={props.avatarUrl} size={28} />
            <span className="truncate text-[12px] font-semibold text-white">{props.name}</span>
            <PlatformMark platform={props.platform} size={14} className="ml-auto" />
          </div>
        </div>
        <div className="absolute inset-x-0 bottom-3 flex justify-center" aria-hidden="true">
          <span className="rounded-full bg-black/45 px-3 py-1 text-[11px] text-white/90">Story · 24 h</span>
        </div>
      </div>
    </article>
  );
}

const LAYOUTS: Partial<Record<PlatformKey, (props: PreviewProps) => ReactNode>> = {
  instagram: Instagram,
  facebook: Feed,
  linkedin: Feed,
  x: Feed,
  threads: Thread,
  tiktok: Tall,
  pinterest: Tall,
};
