'use client';

import type { JobListing, User } from '@pocket/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { JobForm } from '@/components/job-form';
import {
  EmptyState,
  ErrorAlert,
  Loading,
  NotAvailable,
  PageHeader,
} from '@/components/page';
import { RequireAuth } from '@/components/require-auth';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

export default function EditJobPage() {
  return (
    <RequireAuth roles={['startup']} verified>
      {(user) => <EditJob user={user} />}
    </RequireAuth>
  );
}

/** A job changes as a whole until someone is hired; from then on the contract rules. */
function EditJob({ user }: { user: User }) {
  const { id } = useParams<{ id: string }>();
  const job = useQuery({
    queryKey: ['jobs', id],
    queryFn: () => api<JobListing>(`/jobs/${id}`),
  });

  if (job.isLoading) return <Loading />;
  if (job.error || !job.data) {
    return (
      <ErrorAlert
        error={job.error}
        onRetry={() => job.refetch()}
        title="No se encontró el trabajo"
      />
    );
  }
  // Another startup's job looks like one that does not exist.
  if (job.data.startupId !== user.id) return <NotAvailable />;
  const draft = job.data.status === 'draft';
  if (!draft && job.data.status !== 'open') {
    return (
      <EmptyState title="Este trabajo ya no se puede editar">
        Un trabajo se edita mientras sigue recibiendo postulaciones. Si ya contrataste a
        alguien, los cambios se hacen en el contrato.
        <div>
          <Button asChild className="mt-4">
            <Link href={`/jobs/${id}`}>Ver el trabajo</Link>
          </Button>
        </div>
      </EmptyState>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title={draft ? 'Editar borrador' : 'Editar trabajo'}
        description={
          draft
            ? 'Revisa cada parte, ajusta lo que haga falta y publícalo cuando esté listo. Solo tú lo ves hasta entonces.'
            : 'Cambia lo que haga falta. Puedes hacerlo hasta que contrates a alguien.'
        }
        actions={
          <Button asChild variant="outline">
            <Link href={`/jobs/${id}`}>
              {draft ? 'Volver al borrador' : 'Volver al trabajo'}
            </Link>
          </Button>
        }
      />
      <JobForm key={job.data.updatedAt} job={job.data} />
    </div>
  );
}
