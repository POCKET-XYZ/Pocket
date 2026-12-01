import type { Metadata } from 'next';
import {
  PREVIEW_IMAGE,
  previewDescription,
  previewImagePath,
  publicJob,
} from '@/lib/job-share';
import { siteOrigin } from '@/lib/site-origin';

/** The line of the card a draft or a broken link gets, the same as its picture. */
const GENERIC = 'Expertos en growth, ventas y marketing para tu empresa, con cada pago protegido por hito.';

/**
 * What X, LinkedIn, WhatsApp and the rest show when a job link is shared.
 * The picture is ./preview.png/route.tsx, at an address versioned by what it
 * shows. A draft or an unknown id gets Pocket's own preview, so nothing
 * private leaks into a link card.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const [job, origin] = await Promise.all([publicJob(id), siteOrigin()]);
  const base = { metadataBase: new URL(origin) };
  const images = [{ url: previewImagePath(id, job), ...PREVIEW_IMAGE }];
  if (!job) {
    return {
      ...base,
      title: 'Trabajo',
      description: GENERIC,
      openGraph: {
        type: 'website',
        siteName: 'Pocket',
        locale: 'es_BO',
        description: GENERIC,
        images,
      },
      twitter: { card: 'summary_large_image', description: GENERIC, images },
      robots: { index: false, follow: false },
    };
  }
  const title = job.startup ? `${job.title} · ${job.startup.companyName}` : job.title;
  const description = previewDescription(job);
  return {
    ...base,
    title,
    description,
    alternates: { canonical: `/jobs/${job.id}` },
    openGraph: {
      type: 'website',
      siteName: 'Pocket',
      locale: 'es_BO',
      url: `/jobs/${job.id}`,
      title,
      description,
      images,
    },
    twitter: { card: 'summary_large_image', title, description, images },
  };
}

export default function JobLayout({ children }: { children: React.ReactNode }) {
  return children;
}
