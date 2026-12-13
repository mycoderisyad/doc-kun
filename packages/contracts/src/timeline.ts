import { z } from 'zod';

const CommitSha = z.string().regex(/^[a-f0-9]{40}$/);
export const Timeline = z.strictObject({
  commits: z.array(
    z.strictObject({
      sha: CommitSha,
      parents: z.array(CommitSha),
      date: z.string(),
      title: z.string(),
      labels: z.array(z.string()),
      position: z.int().nonnegative(),
    }),
  ),
  activity: z.array(
    z.strictObject({
      kind: z.enum(['pr', 'issue']),
      title: z.string(),
      state: z.enum(['Merged', 'Closed without merge', 'Open', 'Closed', 'Unknown']),
      url: z.string().nullable(),
      at: z.string(),
      merge: CommitSha.nullable(),
    }),
  ),
});
export type Timeline = z.infer<typeof Timeline>;
