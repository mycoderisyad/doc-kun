import { expect, it } from 'vitest';
import { Timeline } from '@doc-kun/contracts';

it('rejects an invalid parent hash', () => {
  expect(
    Timeline.safeParse({
      activity: [],
      commits: [{ sha: 'a'.repeat(40), parents: ['not-a-sha'], date: '', title: '', labels: [], position: 0 }],
    }).success,
  ).toBe(false);
});
