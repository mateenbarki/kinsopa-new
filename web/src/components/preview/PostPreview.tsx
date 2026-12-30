import type { ReactNode } from 'react';
import { Bookmark, Heart, MessageCircle, Repeat2, Send, Share2, ThumbsUp } from 'lucide-react';
import { PLATFORM_CAPABILITIES, type PlatformKey } from '@kinsopa/shared';
import { PlatformMark } from '../PlatformMark';

export interface PreviewProps {
  platform: PlatformKey;
  name: string;
  text: string;
  image?: string;
}

/** An approximation of how each network lays a post out. */
export function PostPreview(props: PreviewProps) {
  const Layout = LAYOUTS[props.platform];
  return (
    <article className="overflow-hidden rounded-card border border-line bg-surface text-left shadow-[0_20px_50px_-30px_rgba(16,19,18,0.35)]">
      <Layout {...props} />
    </article>
  );
}

function Header({ platform, name, detail }: { platform: PlatformKey; name: string; detail: string }) {
  return (
    <header className="flex items-center gap-2.5 px-4 py-3">
      <span className="size-9 shrink-0 rounded-full bg-[#c9a48a]" aria-hidden="true" />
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

function Photo({ src, shape }: { src?: string; shape: string }) {
  return src ? <img src={src} alt="" className={`w-full object-cover ${shape}`} /> : null;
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

function Instagram({ platform, name, text, image }: PreviewProps) {
  return (
    <>
      <Header platform={platform} name={name} detail="Now" />
      <Photo src={image} shape="aspect-square" />
      <div className="flex items-center gap-3 px-4 py-2.5 text-ink" aria-hidden="true">
        <Heart className="size-5" />
        <MessageCircle className="size-5" />
        <Send className="size-5" />
        <Bookmark className="ml-auto size-5" />
      </div>
      <Text className="line-clamp-3">
        <strong className="font-semibold">{name}</strong> {text}
      </Text>
    </>
  );
}

function Feed({ platform, name, text, image }: PreviewProps) {
  const linkedin = platform === 'linkedin';
  return (
    <>
      <Header platform={platform} name={name} detail={linkedin ? 'Ceramics studio · Now' : 'Just now'} />
      <Text className={linkedin ? 'line-clamp-4' : ''}>{text}</Text>
      <Photo src={image} shape={platform === 'x' ? 'aspect-video' : 'aspect-[4/3]'} />
      <Actions
        items={[
          [ThumbsUp, 'Like'],
          [MessageCircle, 'Comment'],
          [platform === 'x' ? Repeat2 : Share2, platform === 'x' ? 'Repost' : 'Share'],
        ]}
      />
    </>
  );
}

function Thread({ platform, name, text, image }: PreviewProps) {
  return (
    <>
      <Header platform={platform} name={name} detail="Now" />
      <div className="pb-3 pl-[46px]">
        <Text>{text}</Text>
        {image ? <img src={image} alt="" className="ml-4 aspect-[4/5] w-3/5 rounded-input object-cover" /> : null}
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

function Tall({ platform, name, text, image }: PreviewProps) {
  const tiktok = platform === 'tiktok';
  return (
    <>
      <Header platform={platform} name={name} detail={tiktok ? 'For You' : 'Pin'} />
      <div className={`relative ${tiktok ? 'aspect-[9/13] bg-ink' : 'aspect-[2/3] bg-soft'}`}>
        <Photo src={image} shape="h-full" />
        {tiktok ? (
          <p className="absolute inset-x-0 bottom-0 line-clamp-3 bg-gradient-to-t from-black/80 to-transparent px-4 pb-4 pt-10 text-[13px] text-white">
            {text}
          </p>
        ) : null}
      </div>
      {tiktok ? null : <Text className="line-clamp-3 pt-3 font-semibold">{text}</Text>}
    </>
  );
}

function Video({ platform, name, text, image }: PreviewProps) {
  return (
    <>
      <Photo src={image} shape="aspect-video" />
      <Text className="line-clamp-2 pt-3 font-semibold">{text || PLATFORM_CAPABILITIES.youtube.label}</Text>
      <Header platform={platform} name={name} detail="Now" />
    </>
  );
}

const LAYOUTS: Record<PlatformKey, (props: PreviewProps) => ReactNode> = {
  instagram: Instagram,
  facebook: Feed,
  linkedin: Feed,
  x: Feed,
  threads: Thread,
  tiktok: Tall,
  pinterest: Tall,
  youtube: Video,
};
