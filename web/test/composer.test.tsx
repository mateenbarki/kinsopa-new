/** Choosing, previewing and arranging files happens on the device, and only there. */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostDTO, PostTypeKey } from '@kinsopa/shared';
import { MediaDropZone } from '../src/components/composer/MediaDropZone';
import { useComposer } from '../src/components/composer/useComposer';
import { account, phoneVideo, pngFile, post, variant } from './helpers';
import { objectUrls } from './setup';

const accounts = [account('facebook'), account('instagram')];
const fetchSpy = vi.fn();
const xhrSpy = vi.fn();
const workerSpy = vi.fn();

beforeEach(() => {
  for (const spy of [fetchSpy, xhrSpy, workerSpy]) spy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('XMLHttpRequest', class { constructor() { xhrSpy(); } });
  vi.stubGlobal('Worker', class { constructor() { workerSpy(); } });
});

const nothingWasSent = () => {
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(xhrSpy).not.toHaveBeenCalled();
  expect(workerSpy).not.toHaveBeenCalled();
};

const compose = (postType: PostTypeKey, draft: PostDTO | null = null) =>
  renderHook(() => useComposer({ postType, accounts, draft, uploadLimitBytes: 250 * 1024 * 1024 }));

describe('selecting a file', () => {
  it.each([
    ['image' as const, pngFile, 1600],
    ['video' as const, phoneVideo, 96],
  ])('reads and previews an %s without sending it', async (type, file, width) => {
    const { result } = compose(type);
    act(() => result.current.addFiles([file()]));
    expect(result.current.media[0]!.previewUrl).toMatch(/^blob:/);
    await waitFor(() => expect(result.current.media[0]!.status).toBe('ready'));
    expect(result.current.media[0]!.facts.width).toBe(width);
    expect(result.current.media[0]!.assetId).toBeNull();
    nothingWasSent();
  });

  it('accepts files that are dropped or pasted, just as locally', async () => {
    function Zone() {
      const composer = useComposer({ postType: 'image', accounts, uploadLimitBytes: null });
      return <MediaDropZone composer={composer} postType="image" />;
    }
    render(<Zone />);
    const zone = screen.getByRole('button', { name: 'Add media' });
    fireEvent.drop(zone, { dataTransfer: { files: [pngFile('dropped.png')] } });
    fireEvent.paste(zone, { clipboardData: { files: [pngFile('pasted.png')] } });
    expect(await screen.findByRole('button', { name: 'Remove dropped.png' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove pasted.png' })).toBeTruthy();
    expect(await screen.findAllByText('JPEG for Instagram')).toHaveLength(2);
    nothingWasSent();
  });

  it('leaves nothing behind when a file is removed or replaced', async () => {
    const { result } = compose('image');
    act(() => result.current.addFiles([pngFile('one.png'), pngFile('two.png')]));
    await waitFor(() => expect(result.current.media.every((item) => item.status === 'ready')).toBe(true));
    expect(objectUrls.size).toBe(2);

    act(() => result.current.replaceMedia(result.current.media[0]!.id, pngFile('three.png')));
    await waitFor(() => expect(result.current.media[0]!.fileName).toBe('three.png'));
    act(() => result.current.removeMedia(result.current.media[1]!.id));
    await waitFor(() => expect(objectUrls.size).toBe(1));
    nothingWasSent();
  });

  it('says what is wrong with a file that is not what it claims', async () => {
    const { result } = compose('video');
    act(() => result.current.addFiles([new File(['%PDF-1.4 not a video'], 'clip.mp4', { type: 'video/mp4' })]));
    await waitFor(() => expect(result.current.media[0]!.status).toBe('failed'));
    expect(result.current.media[0]!.error).toContain('not a video');
    expect(result.current.blockReason).not.toBeNull();
  });
});

describe('files that are already stored', () => {
  const stored = (assetId: string) => ({
    id: assetId,
    assetId,
    kind: 'image' as const,
    mimeType: 'image/jpeg',
    sizeBytes: 1000,
    width: 1000,
    height: 1000,
    durationSec: null,
    previewUrl: `https://api.test/${assetId}`,
    fit: null,
  });

  it('are used as they are, each account keeping its own version', () => {
    const draft = post(
      [
        variant('facebook', { media: [stored('png')] }),
        variant('instagram', { media: [stored('jpeg')] }),
      ],
      { postType: 'image', status: 'draft' },
    );
    const { result } = compose('image', draft);
    const [item] = result.current.publishInput().media;
    if (item?.source !== 'asset') throw new Error('expected a stored file');
    expect(item.choiceFor('facebook-1').assetId).toBe('png');
    expect(item.choiceFor('instagram-1').assetId).toBe('jpeg');
    expect(result.current.media[0]!.previewUrl).toBe('https://api.test/png');
    nothingWasSent();
  });
});

describe('saving a draft', () => {
  it('keeps the files here and tells the server only their names', async () => {
    const { result } = compose('image');
    act(() => result.current.addFiles([pngFile('holiday.png')]));
    await waitFor(() => expect(result.current.media[0]!.status).toBe('ready'));
    const { payload, files } = result.current.draftInput();
    expect(payload.localMedia).toEqual([{ fileName: 'holiday.png', kind: 'image' }]);
    expect(payload.targets.every((target) => target.media.length === 0)).toBe(true);
    expect(files).toMatchObject([{ type: 'local', fileName: 'holiday.png' }]);
    nothingWasSent();
  });

  it('names the files that are on another device', async () => {
    const draft = post([variant('facebook')], {
      postType: 'image',
      status: 'draft',
      localMedia: [{ fileName: 'holiday.png', kind: 'image' }],
    });
    const { result } = compose('image', draft);
    await waitFor(() => expect(result.current.missingFiles).toEqual(draft.localMedia));
  });

  it('opens with the TikTok choices it was saved with', () => {
    const tiktok = { privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true, consent: true };
    const { result } = compose('video', post([variant('tiktok', { options: { tiktok } })]));
    expect(result.current.tiktok).toMatchObject({
      privacyLevel: 'SELF_ONLY',
      allowComment: true,
      allowDuet: false,
      consent: true,
    });
  });
});
