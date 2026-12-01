import type { JobListing } from '@pocket/shared';
import { API_URL } from './api';
import { CATEGORY_LABELS, usdc } from './format';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A job as a visitor without a session sees it, read on the server for link
 * previews. Null for a draft, an unknown id or an API that does not answer:
 * the preview then falls back to Pocket's own. Never cached, so a draft that
 * was just posted previews right away.
 */
export async function publicJob(id: string): Promise<JobListing | null> {
  if (!UUID.test(id)) return null;
  try {
    const response = await fetch(`${API_URL}/jobs/${id}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    return (await response.json()) as JobListing;
  } catch {
    return null;
  }
}

/** The link preview picture, and what the tags that announce it say. */
export const PREVIEW_IMAGE = {
  width: 1200,
  height: 630,
  alt: 'Un trabajo publicado en Pocket',
  type: 'image/png',
} as const;

/**
 * Where a job's link preview picture is served. Its version changes with
 * everything the picture shows, so caches can keep it for long and it still
 * never goes out of date. A draft or an unknown id gets Pocket's own picture.
 */
export function previewImagePath(id: string, job?: JobListing | null): string {
  const path = `/jobs/${encodeURIComponent(id)}/preview.png`;
  if (!job) return path;
  const shown = [
    job.title,
    job.category,
    job.status,
    job.budget,
    job.deadline,
    job.startup?.companyName,
    job.startup?.logoUrl,
  ].join('\u0000');
  return `${path}?v=${fingerprint(shown)}`;
}

/** A short, stable fingerprint of a text (FNV-1a), to version a URL. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Who posted it, for sentences: the company, or a neutral word. */
export function hirer(job: JobListing): string {
  return job.startup?.companyName ?? 'Una empresa';
}

/** The category as it reads inside a sentence ("un experto en growth"). */
export function categoryInSentence(job: Pick<JobListing, 'category'>): string {
  return CATEGORY_LABELS[job.category].toLowerCase();
}

/** What sharing a job needs, from a job page or from a row of the admin list. */
export interface ShareTarget {
  id: string;
  title: string;
  category: JobListing['category'];
  /** The company that posted it, when it has a name. */
  company: string | null;
  /** Its link preview picture, to have it ready before the link is pasted. */
  previewImage?: string;
}

export function shareTarget(job: JobListing): ShareTarget {
  return {
    id: job.id,
    title: job.title,
    category: job.category,
    company: job.startup?.companyName ?? null,
    previewImage: previewImagePath(job.id, job),
  };
}

/**
 * Who speaks in the post: the company that posted the job ("buscamos"), or
 * Pocket sharing it from its own accounts ("Trustless Work busca").
 */
export type ShareVoice = 'company' | 'pocket';

/** The line under the title in a link preview. */
export function previewDescription(job: JobListing): string {
  const opening = `${hirer(job)} busca un experto en ${categoryInSentence(job)}. Presupuesto: ${usdc(job.budget)}.`;
  const scope = job.description.replace(/\s+/g, ' ').trim();
  const room = 200 - opening.length - 1;
  if (room < 40 || !scope) return opening;
  return `${opening} ${scope.length > room ? `${scope.slice(0, room - 1).trimEnd()}…` : scope}`;
}

/** What the post says before the link. */
export function shareText(job: ShareTarget, voice: ShareVoice = 'company'): string {
  const who =
    voice === 'pocket'
      ? `${job.company ?? 'Una empresa'} busca`
      : job.company
        ? `En ${job.company} buscamos`
        : 'Buscamos';
  return `${who} un experto en ${categoryInSentence(job)}: ${job.title}. Postúlate en Pocket.`;
}
