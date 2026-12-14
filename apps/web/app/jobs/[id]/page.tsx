'use client';

import {
  isAccountActive,
  type ContractSummary,
  type JobListing,
  type MyApplication,
  type User,
} from '@pocket/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PencilIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  IDENTITY_FOR_JOB,
  activationAction,
  activationHint,
  useKycEnabled,
} from '@/components/activation';
import { useAuth } from '@/components/auth-provider';
import { FeeBreakdown } from '@/components/contract/fee-breakdown';
import { Avatar } from '@/components/avatar';
import { KpiList } from '@/components/contract/kpi-report';
import { canEditContract } from '@/components/contract/milestone-changes';
import {
  ReportTemplateButton,
  ReportTemplateManager,
} from '@/components/report-template';
import { Field, formValues } from '@/components/form';
import { Detail, ErrorAlert, Loading, PageHeader } from '@/components/page';
import { StatusBadge } from '@/components/status-badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/confirm-dialog';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage } from '@/lib/api';
import { useMyProfile } from '@/lib/use-my-profile';
import { CATEGORY_LABELS, date, day, isoInDays, usdc } from '@/lib/format';
import { ChangeDatesButton, hasPastDates } from '@/components/job-dates';
import { UrlInput } from '@/components/url-input';
import { useEnsureUsdc } from '@/components/usdc-status';
import {
  PREVIEW_NOTE,
  SharePostedJobDialog,
  ShareJobButtons,
} from '@/components/share-job';
import { changedSince } from '@/lib/job-changes';
import { shareTarget } from '@/lib/job-share';
import { editContractPath } from '@/lib/use-edit-link';

export default function JobPage() {
  const { id } = useParams<{ id: string }>();
  const { user, status } = useAuth();
  const router = useRouter();
  // The job form lands here with ?publicado=1 right after posting.
  const justPosted = useSearchParams().get('publicado') === '1';
  const job = useQuery({
    queryKey: ['jobs', id],
    queryFn: () => api<JobListing>(`/jobs/${id}`),
  });

  if (job.isLoading) return <Loading />;
  if (job.error || !job.data)
    return (
      <ErrorAlert
        error={job.error}
        onRetry={() => job.refetch()}
        title="No se encontró el trabajo"
      />
    );
  const data = job.data;

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div>
        <PageHeader
          title={data.title}
          description={
            data.startup ? (
              <Link
                href={`/empresas/${data.startupProfileId ?? data.startupId}`}
                className="inline-flex items-center gap-2 underline"
              >
                <Avatar
                  name={data.startup.companyName}
                  url={data.startup.logoUrl}
                  size={24}
                />
                {data.startup.companyName}
              </Link>
            ) : (
              'Una empresa'
            )
          }
        />
        {data.status === 'draft' ? (
          <Alert className="mb-4 border-warning bg-warning/20">
            <AlertTitle>Borrador sin publicar</AlertTitle>
            <AlertDescription>
              {user?.id === data.startupId
                ? 'Solo tú lo ves. Los expertos no lo encuentran ni pueden postularse hasta que lo publiques.'
                : 'Solo la empresa y Pocket lo ven. Los expertos no lo encuentran hasta que la empresa lo publique.'}
            </AlertDescription>
          </Alert>
        ) : null}
        <Card>
          <CardContent className="space-y-6 pt-6">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Detail label="Presupuesto">{usdc(data.budget)}</Detail>
              <Detail label="Fecha límite">
                {date(data.deadline)}
                {data.datesChangedAt ? (
                  <span className="block text-xs font-normal text-muted-foreground">
                    Fechas cambiadas el {day(data.datesChangedAt)}
                  </span>
                ) : null}
              </Detail>
              <Detail label="Categoría">{CATEGORY_LABELS[data.category]}</Detail>
              <Detail label="Estado">
                <StatusBadge status={data.status} />
                {data.editedAt ? (
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    Editado el {day(data.editedAt)}
                  </span>
                ) : null}
              </Detail>
            </dl>
            <section>
              <h2 className="text-lg font-semibold text-navy">Alcance</h2>
              <p className="mt-2 whitespace-pre-line text-sm leading-relaxed">
                {data.description}
              </p>
            </section>
            <section>
              <h2 className="text-lg font-semibold text-navy">Entregas esperadas</h2>
              <p className="mt-2 whitespace-pre-line text-sm leading-relaxed">
                {data.deliverables}
              </p>
            </section>
            {data.channel || data.contentLanguage || data.startupProvides ? (
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                {data.channel ? <Detail label="Canal">{data.channel}</Detail> : null}
                {data.contentLanguage ? (
                  <Detail label="Idioma del contenido">{data.contentLanguage}</Detail>
                ) : null}
                <Detail label="Rondas de cambios">{data.revisionRounds}</Detail>
                {data.startupProvides ? (
                  <div className="col-span-2 sm:col-span-3">
                    <Detail label="La empresa aporta">{data.startupProvides}</Detail>
                  </div>
                ) : null}
              </dl>
            ) : null}
            {data.kpis.length > 0 ? (
              <section>
                <h2 className="text-lg font-semibold text-navy">
                  Cómo se mide el trabajo
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Cada entrega reporta un resultado para cada uno de estos KPIs.
                </p>
                <KpiList kpis={data.kpis} />
              </section>
            ) : null}
            {data.reportTemplate ? (
              <section>
                <h2 className="text-lg font-semibold text-navy">Plantilla de reporte</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  La empresa quiere que se complete y se adjunte a cada entrega.
                </p>
                <div className="mt-3">
                  {status === 'loading' ? null : user &&
                    (user.id === data.startupId ||
                      user.role === 'manager' ||
                      (user.role === 'specialist' && isAccountActive(user))) ? (
                    <ReportTemplateButton
                      jobId={data.id}
                      template={data.reportTemplate}
                    />
                  ) : (
                    <p className="break-all rounded-xl border border-border p-3 text-sm">
                      {data.reportTemplate.fileName}
                      <span className="block text-muted-foreground">
                        {user
                          ? 'Los expertos con su cuenta activa pueden descargarla.'
                          : 'Inicia sesión como experto para descargarla.'}
                      </span>
                    </p>
                  )}
                </div>
              </section>
            ) : null}
            {data.milestones.length > 0 ? (
              <section>
                <h2 className="text-lg font-semibold text-navy">Plan de pagos</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Cada hito se paga cuando la empresa lo aprueba.
                </p>
                <ol className="mt-3 space-y-3">
                  {data.milestones.map((milestone) => (
                    <li
                      key={milestone.id}
                      className="rounded-xl border border-border p-3 text-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-navy">{milestone.title}</p>
                        <p className="text-muted-foreground">
                          {usdc(milestone.amount)} · entrega el {date(milestone.dueDate)}
                        </p>
                      </div>
                      <p className="mt-1 whitespace-pre-line">{milestone.description}</p>
                      <p className="mt-2 whitespace-pre-line text-muted-foreground">
                        <span className="font-medium text-navy">Para aprobarse: </span>
                        {milestone.acceptanceCriteria}
                      </p>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <aside className="space-y-4">
        {/* Until the session is known, offer nothing rather than the wrong thing. */}
        {status === 'loading' ? null : !user ? (
          <Card>
            <CardHeader>
              <CardTitle>¿Te interesa este trabajo?</CardTitle>
              <CardDescription>
                Conecta tu wallet como experto para postularte.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild className="w-full">
                <Link href="/login">Inicia sesión para postularte</Link>
              </Button>
            </CardContent>
          </Card>
        ) : user.role === 'specialist' ? (
          <ApplyCard job={data} user={user} />
        ) : user.id === data.startupId ? (
          data.status === 'draft' ? (
            <DraftCard job={data} verified={user.verificationStatus === 'approved'} />
          ) : (
            <OwnerCard job={data} />
          )
        ) : user.role === 'manager' && data.status === 'open' ? (
          // Pocket shares open jobs from its own accounts, to bring in more experts.
          <Card>
            <CardHeader>
              <CardTitle>Compartir este trabajo</CardTitle>
              <CardDescription>
                Publícalo desde las redes de Pocket. {PREVIEW_NOTE}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ShareJobButtons job={shareTarget(data)} voice="pocket" />
            </CardContent>
          </Card>
        ) : null}
      </aside>
      {user?.id === data.startupId && data.status === 'open' ? (
        <SharePostedJobDialog
          job={shareTarget(data)}
          open={justPosted}
          onClose={() => router.replace(`/jobs/${data.id}`, { scroll: false })}
        />
      ) : null}
    </div>
  );
}

function ApplyCard({ job, user }: { job: JobListing; user: User }) {
  const active = isAccountActive(user);
  const kyc = useKycEnabled(!active);
  const [price, setPrice] = useState(String(Number(job.budget)));
  const [days, setDays] = useState('');
  const queryClient = useQueryClient();
  const mine = useQuery({
    queryKey: ['applications', 'mine'],
    queryFn: () => api<MyApplication[]>('/applications/mine'),
  });
  const existing = mine.data?.find((application) => application.jobId === job.id);
  const profile = useMyProfile();
  const ensureUsdc = useEnsureUsdc();

  const apply = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      // A hire creates the escrow that pays this wallet, and that needs it to
      // take USDC: a Pollar wallet gets it here, in the same click. Applying
      // never waits on it: opening the contract tries again.
      await ensureUsdc().catch(() => undefined);
      return api(`/jobs/${job.id}/applications`, { method: 'POST', body });
    },
    onSuccess: async () => {
      toast.success('Postulación enviada');
      await queryClient.invalidateQueries({ queryKey: ['applications', 'mine'] });
      await queryClient.invalidateQueries({ queryKey: ['jobs', job.id] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = formValues(event.currentTarget);
    apply.mutate({
      approach: values.approach,
      ...(values.similarWorkUrl ? { similarWorkUrl: values.similarWorkUrl } : {}),
      ...(values.needsFromStartup ? { needsFromStartup: values.needsFromStartup } : {}),
      price: Number(values.price),
      estimatedDays: Number(values.estimatedDays),
    });
  }

  if (existing) {
    const changed = changedSince(existing, job);
    return (
      <Card>
        <CardHeader>
          <CardTitle>Te postulaste</CardTitle>
          <CardDescription>
            {usdc(existing.price)} en {existing.estimatedDays}{' '}
            {existing.estimatedDays === 1 ? 'día' : 'días'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {changed === 'content' ? (
            <Alert className="border-warning bg-warning/20">
              <AlertTitle>La empresa cambió este trabajo</AlertTitle>
              <AlertDescription>
                Lo hizo el {day(job.editedAt)}, después de tu postulación. Revisa el
                alcance, el plan de pagos y las fechas. Si ya no te interesa, puedes
                retirar tu postulación.
              </AlertDescription>
            </Alert>
          ) : null}
          {changed === 'dates' ? (
            <Alert className="border-warning bg-warning/20">
              <AlertTitle>La empresa cambió las fechas</AlertTitle>
              <AlertDescription>
                Lo hizo el {day(job.datesChangedAt)}, después de tu postulación. Revisa
                la nueva fecha límite y el plan de pagos. Si ya no te dan los tiempos,
                puedes retirar tu postulación.
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex items-center justify-between">
            <StatusBadge feminine status={existing.status} />
            <Button asChild variant="link">
              <Link href="/applications">Mis postulaciones</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (job.status !== 'open') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Ya no recibe postulaciones</CardTitle>
        </CardHeader>
      </Card>
    );
  }

  if (!active) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Activa tu cuenta para postularte</CardTitle>
          <CardDescription>
            {kyc
              ? activationHint(kyc, user)
              : 'Un formulario corto, sin documentos. Al enviarlo ya puedes postularte.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild className="w-full">
            <Link href="/verification">{activationAction(kyc, user)}</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  // The startup reads the profile to choose: without one there is nothing to send.
  if (profile.isLoading) return null;
  if (!profile.data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Crea tu perfil para postularte</CardTitle>
          <CardDescription>
            Las empresas lo leen para elegir a quién contratar. Toma unos minutos.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild className="w-full">
            <Link href="/profile">Crear perfil</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Postúlate</CardTitle>
        <CardDescription>
          Puedes ofrecer un precio distinto al presupuesto.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} className="space-y-4">
          <Field
            label="¿Cómo lo harías?"
            htmlFor="approach"
            hint="Los pasos que seguirías en este trabajo, no tu historia de vida."
            required
          >
            <Textarea
              id="approach"
              name="approach"
              required
              minLength={50}
              maxLength={5000}
              rows={5}
            />
          </Field>
          <Field
            label="Un trabajo parecido"
            htmlFor="similarWorkUrl"
            hint="Un enlace a algo similar a este trabajo."
          >
            <UrlInput id="similarWorkUrl" name="similarWorkUrl" placeholder="https://" />
          </Field>
          <Field
            label="¿Qué necesitas de la empresa?"
            htmlFor="needsFromStartup"
            hint="Marca, accesos, un guion: todo lo que necesitas para empezar."
          >
            <Textarea
              id="needsFromStartup"
              name="needsFromStartup"
              maxLength={2000}
              rows={2}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Precio (USDC)" htmlFor="price" required>
              <Input
                id="price"
                name="price"
                type="number"
                required
                min={1}
                step="any"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
              />
            </Field>
            <Field
              label="Días"
              htmlFor="estimatedDays"
              hint="Se cuentan desde el día en que la empresa deposita el pago en el contrato."
              required
            >
              <Input
                id="estimatedDays"
                name="estimatedDays"
                type="number"
                required
                min={1}
                max={365}
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </Field>
          </div>

          <PriceNote price={price} budget={job.budget} />
          <DeadlineNote days={days} deadline={job.deadline} />

          <Button type="submit" className="w-full" disabled={apply.isPending}>
            {apply.isPending ? 'Enviando...' : 'Enviar postulación'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** How the offer compares to the budget, and what is left after the fees, line by line. */
function PriceNote({ price, budget }: { price: string; budget: string }) {
  const offered = Number(price);
  const posted = Number(budget);
  if (!Number.isFinite(offered) || offered <= 0) return null;
  const difference = offered - posted;
  return (
    <div className="space-y-2 rounded-xl bg-muted/50 p-3">
      <p className="text-sm text-muted-foreground">
        {difference === 0
          ? `Igual al presupuesto de la empresa, ${usdc(budget)}.`
          : `${usdc(Math.abs(difference))} ${
              difference > 0 ? 'por encima' : 'por debajo'
            } del presupuesto de la empresa, ${usdc(budget)}.`}
      </p>
      <FeeBreakdown
        amounts={[price]}
        totalLabel="Monto de tu propuesta"
        netLabel="Recibes en total"
      />
    </div>
  );
}

/** Warns when the work would end after the day the startup needs it. */
function DeadlineNote({ days, deadline }: { days: string; deadline: string }) {
  const estimate = Number(days);
  if (!Number.isFinite(estimate) || estimate <= 0) return null;
  const endsOn = isoInDays(estimate);
  if (endsOn <= deadline.slice(0, 10)) return null;
  return (
    <Alert variant="destructive">
      <AlertTitle>Terminarías después de la fecha límite</AlertTitle>
      <AlertDescription>
        Si empiezas hoy, con {estimate} {estimate === 1 ? 'día' : 'días'} terminas el{' '}
        {date(endsOn)}, después del {date(deadline)} que pidió la empresa. Igual puedes
        postularte, pero explica por qué en tu propuesta.
      </AlertDescription>
    </Alert>
  );
}

/**
 * What the startup does with its draft: check it, change it, post it or drop
 * it. Posting takes the identity check: until then, the button leads there.
 */
function DraftCard({ job, verified }: { job: JobListing; verified: boolean }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const publish = useMutation({
    mutationFn: () => api(`/jobs/${job.id}/publish`, { method: 'POST' }),
    onSuccess: async () => {
      toast.success('Trabajo publicado. Los expertos ya pueden postularse.');
      await queryClient.invalidateQueries({ queryKey: ['jobs'] });
      router.replace(`/jobs/${job.id}?publicado=1`, { scroll: false });
    },
    onError: (error) =>
      toast.error(errorMessage(error), {
        action: {
          label: 'Editar',
          onClick: () => router.push(`/jobs/${job.id}/edit`),
        },
      }),
  });
  const remove = useMutation({
    mutationFn: () => api(`/jobs/${job.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.success('Borrador eliminado');
      router.push('/dashboard');
      await queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const busy = publish.isPending || remove.isPending;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tu borrador</CardTitle>
        <CardDescription>
          Revisa el alcance, el plan de pagos y las fechas. Cuando lo publiques, los
          expertos lo verán en Trabajos. Puedes editarlo hasta que contrates a alguien.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {verified ? (
          <Button
            className="w-full"
            disabled={busy}
            onClick={async () => {
              const confirmed = await confirm({
                title: '¿Publicar este trabajo?',
                description:
                  'Los expertos lo verán en Trabajos y podrán postularse. Puedes editarlo hasta que contrates a alguien.',
                confirmText: 'Publicar',
              });
              if (confirmed) publish.mutate();
            }}
          >
            {publish.isPending ? 'Publicando...' : 'Publicar trabajo'}
          </Button>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{IDENTITY_FOR_JOB}</p>
            <Button asChild className="w-full">
              <Link
                href={`/verification?next=${encodeURIComponent(`/jobs/${job.id}`)}`}
              >
                Verificar identidad y publicar
              </Link>
            </Button>
          </>
        )}
        <Button asChild variant="outline" className="w-full">
          <Link href={`/jobs/${job.id}/edit`}>Editar borrador</Link>
        </Button>
        <div className="border-t border-border pt-3">
          <ReportTemplateManager jobId={job.id} template={job.reportTemplate} />
        </div>
        <Button
          variant="ghost"
          className="w-full text-destructive hover:text-destructive"
          disabled={busy}
          onClick={async () => {
            const confirmed = await confirm({
              title: '¿Eliminar este borrador?',
              description: 'Se borra para siempre. Nadie más lo vio.',
              confirmText: 'Eliminar borrador',
              destructive: true,
            });
            if (confirmed) remove.mutate();
          }}
        >
          Eliminar borrador
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * With someone hired the job no longer changes: its contract does. Leads there
 * with the edit dialog open, or to the contract when nothing is left to edit.
 */
function HiredCardPart({ jobId }: { jobId: string }) {
  const contracts = useQuery({
    queryKey: ['contracts', 'mine'],
    queryFn: () => api<ContractSummary[]>('/contracts/mine'),
  });
  const contract = contracts.data?.find(
    (each) => each.job.id === jobId && each.status !== 'cancelled',
  );
  if (contracts.isLoading) return null;
  const editable = contract !== undefined && canEditContract(contract);

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="text-sm text-muted-foreground">
        {contract && !editable
          ? 'Ya contrataste a alguien y no queda nada por editar.'
          : 'Ya contrataste a alguien: lo que quieras cambiar se edita en el contrato.'}
      </p>
      <Button asChild variant="outline" className="w-full">
        {!contract ? (
          <Link href="/contracts">Mis contratos</Link>
        ) : editable ? (
          <Link href={editContractPath(contract.id)}>
            <PencilIcon aria-hidden />
            Editar contrato
          </Link>
        ) : (
          <Link href={`/contracts/${contract.id}`}>Ver contrato</Link>
        )}
      </Button>
    </div>
  );
}

function OwnerCard({ job }: { job: JobListing }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const close = useMutation({
    mutationFn: () => api(`/jobs/${job.id}/close`, { method: 'POST' }),
    onSuccess: async () => {
      toast.success('Trabajo cerrado');
      await queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tu trabajo</CardTitle>
        <CardDescription>
          {job.applicationCount === 1
            ? '1 postulación hasta ahora.'
            : `${job.applicationCount} postulaciones hasta ahora.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <Button asChild className="w-full">
          <Link href={`/jobs/${job.id}/applicants`}>Revisar postulantes</Link>
        </Button>
        {job.status === 'open' ? (
          <div className="space-y-2 border-t border-border pt-3">
            {hasPastDates(job) ? (
              <Alert className="border-warning bg-warning/20">
                <AlertTitle>Una fecha de este trabajo ya pasó</AlertTitle>
                <AlertDescription>
                  Cámbiala para que los expertos vean fechas que todavía se pueden
                  cumplir.
                </AlertDescription>
              </Alert>
            ) : null}
            <Button asChild variant="outline" className="w-full">
              <Link href={`/jobs/${job.id}/edit`}>
                <PencilIcon aria-hidden />
                Editar trabajo
              </Link>
            </Button>
            <ChangeDatesButton job={job} />
          </div>
        ) : null}
        {job.status === 'in_progress' ? (
          <HiredCardPart jobId={job.id} />
        ) : null}
        {job.status === 'open' ? (
          <div className="space-y-2 border-t border-border pt-3">
            <p className="text-sm font-medium text-navy">Compartir</p>
            <ShareJobButtons job={shareTarget(job)} />
          </div>
        ) : null}
        {job.status === 'open' ? (
          <div className="border-t border-border pt-3">
            <ReportTemplateManager jobId={job.id} template={job.reportTemplate} />
          </div>
        ) : null}
        {job.status === 'open' ? (
          <Button
            variant="outline"
            className="w-full"
            disabled={close.isPending}
            onClick={async () => {
              const confirmed = await confirm({
                title: '¿Cerrar este trabajo?',
                description: 'Las postulaciones que siguen pendientes se rechazarán.',
                confirmText: 'Cerrar trabajo',
                destructive: true,
              });
              if (confirmed) close.mutate();
            }}
          >
            Cerrar trabajo
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
