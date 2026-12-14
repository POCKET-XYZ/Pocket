import type { Application, Job } from '@pocket/shared';

/**
 * What the startup changed of its job after this application was sent, while
 * it still waits for an answer: its content (which may include the dates),
 * only its dates, or nothing.
 */
export function changedSince(
  application: Pick<Application, 'status' | 'createdAt'>,
  job: Pick<Job, 'editedAt' | 'datesChangedAt'>,
): 'content' | 'dates' | null {
  if (application.status !== 'submitted') return null;
  const sent = new Date(application.createdAt).getTime();
  const after = (change: string | null) =>
    change !== null && new Date(change).getTime() > sent;
  if (after(job.editedAt)) return 'content';
  return after(job.datesChangedAt) ? 'dates' : null;
}
