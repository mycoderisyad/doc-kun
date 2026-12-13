import type { ClaimStatus } from '@doc-kun/contracts';

const CLAIM_TONE: Record<ClaimStatus, string> = {
  observed: 'ok',
  inferred: 'warn',
  unverified: 'pending',
  rejected: 'bad',
};

export function ClaimStatusBadge({ status }: { status: ClaimStatus }) {
  return (
    <span className={'status ' + CLAIM_TONE[status]} title={`Verification status: ${status}`}>
      {status[0]?.toUpperCase() + status.slice(1)}
    </span>
  );
}

const STATE_TONE: Record<string, string> = {
  verified: 'ok',
  published: 'ok',
  completed: 'ok',
  draft: 'warn',
  stale: 'warn',
  partial: 'warn',
  withheld: 'bad',
  rejected: 'bad',
  failed: 'bad',
  cancelled: 'pending',
  queued: 'info',
  scanning: 'info',
  analyzing: 'info',
  verifying: 'info',
  capturing: 'info',
  rendering: 'info',
  publishing: 'info',
};

export function StateBadge({ state }: { state: string }) {
  return <span className={'status ' + (STATE_TONE[state] ?? '')}>{state[0]?.toUpperCase() + state.slice(1)}</span>;
}
