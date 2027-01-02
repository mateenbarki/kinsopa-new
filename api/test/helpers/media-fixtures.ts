import path from 'node:path';

const directory = path.resolve(import.meta.dirname, '../fixtures/media');

/** The path of a small real file. What they are: `fixtures/media/README.md`. */
export const mediaFixture = (name: string): string => path.join(directory, name);
