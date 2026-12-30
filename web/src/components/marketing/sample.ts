import type { PlatformKey } from '@kinsopa/shared';

/** One invented post, adapted per platform. Always shown under an "Example" label. */
export const SAMPLE_IMAGE = '/example-post.jpg';
export const SAMPLE_NAME = 'Clay & Co.';
export const SAMPLE_TEXT = 'Fresh from the kiln: our spring mugs are here. Each one glazed by hand.';

export const SAMPLE_VERSIONS: Record<PlatformKey, string> = {
  x: 'Spring mugs are out of the kiln. Each one glazed by hand. Shop opens Friday.',
  instagram: 'Fresh from the kiln 🌿 Our spring mugs, each glazed by hand.\n#handmade #ceramics #studiolife',
  linkedin:
    'Our spring collection is ready.\n\nEvery mug is thrown and glazed by hand in our studio. It takes longer, and we think you can tell.',
  facebook: 'Our spring mugs are here! Come by the studio this Friday and pick your favourite.',
  tiktok: 'Opening the kiln is the best part of the week ✨ #pottery',
  youtube: 'Opening the kiln: our spring mug collection',
  threads: 'Opened the kiln this morning and the sage glaze came out better than we hoped. Which would you pick?',
  pinterest: 'Hand-glazed spring mugs in sage and terracotta',
};
