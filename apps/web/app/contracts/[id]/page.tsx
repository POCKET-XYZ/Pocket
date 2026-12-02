'use client';

import type { ContractDetail, User } from '@pocket/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLinkIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { IDENTITY_FOR_CONTRACT } from '@/components/activation';
import {
  ContractChat,
  ContractChatButton,
  useContractChat,
} from '@/components/contract/contract-chat';
import { ContractSteps } from '@/components/contract/contract-steps';
import { FeeBreakdown } from '@/components/contract/fee-breakdown';
import { ModeSwitchNotice } from '@/components/contract/mode-switch-notice';
import {
  ChangesNotice,
  EditDetailsDialog,
} from '@/components/contract/milestone-changes';
import { MilestoneCard } from '@/components/contract/milestone-card';
import { MoneyStepStatus, stageLabel } from '@/components/contract/money-step-status';
import { ResultsCard } from '@/components/contract/results';
import { sentStep } from '@/components/contract/sent-step';
import { WorkHistory } from '@/components/contract/work-history';
import { EmailText } from '@/components/email-text';
import { EditOfferDialog } from '@/components/hire-dialog';
import {
  Detail,
  ErrorAlert,
  Loading,
  PageHeader,
  isNotAvailable,
} from '@/components/page';
import { ReportTemplateButton } from '@/components/report-template';
import { RequireAuth } from '@/components/require-auth';
import { StatusBadge } from '@/components/status-badge';
import { UsdcStatus, useEnsureUsdc, useUsdcStatus } from '@/components/usdc-status';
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
import { ApiError, api, errorMessage } from '@/lib/api';
import { dateTime, explorerContract, usdc } from '@/lib/format';
import { ON_MAINNET } from '@/lib/network';
import { useContractAction } from '@/lib/use-contract-action';
import { useMoneyStep } from '@/lib/use-money-step';
import { useNow } from '@/lib/use-now';
import { useSigner } from '@/components/use-signer';
import { cn } from '@/lib/utils';
import { prepareSignSubmit } from '@/lib/wallet';

export default function ContractPage() {
  return (
    <RequireAuth roles={['startup', 'specialist', 'manager']}>
      {(user) => <Contract user={user} />}
    </RequireAuth>
  );
}

function Contract({ user }: { user: User }) {
  const { id } = useParams<{ id: string }>();
  const now = useNow(30_000);
  const contract = useQuery({
    queryKey: ['contracts', id],
    queryFn: () => api<ContractDetail>(`/contracts/${id}`),
    // While it waits for the other party, keep looking.
    refetchInterval: (query) => (waitsForOtherParty(query.state.data) ? 15_000 : false),
  });

  // A manager sees the chat only during a dispute: otherwise no side column.
  const chat = useContractChat(id);
  const hasChat = !isNotAvailable(chat.error);

  if (contract.isLoading) return <Loading />;
  if (contract.error || !contract.data)
    return (
      <ErrorAlert
        error={contract.error}
        onRetry={() => contract.refetch()}
        title="No se encontró el contrato"
      />
    );
  const data = contract.data;
  const isParty = user.id === data.startupId || user.id === data.specialistId;
  const startupName = data.startup.startupProfile?.companyName ?? 'Empresa';
  const specialistName = data.specialist.specialistProfile?.displayName ?? 'Experto';
  const contactPending =
    data.status === 'awaiting_specialist'
      ? 'Se comparte cuando se aceptan los términos'
      : data.status === 'awaiting_funding'
        ? 'Se comparte cuando se deposita el pago'
        : 'No indicado';

  const side =
    user.id === data.startupId
      ? ('startup' as const)
      : user.id === data.specialistId
        ? ('specialist' as const)
        : undefined;
  const names = { startupName, specialistName, side };
  return (
    <div
      className={cn(
        hasChat &&
          'lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-6 xl:grid-cols-[minmax(0,1fr)_25rem]',
      )}
    >
      <div className="min-w-0 space-y-6">
        <PageHeader
          title={data.job.title}
          description={
            <>
              <Link
                href={`/empresas/${data.startupProfileId ?? data.startupId}`}
                className="underline"
              >
                {startupName}
              </Link>{' '}
              contrató a{' '}
              <Link href={`/specialists/${data.specialistId}`} className="underline">
                {specialistName}
              </Link>
            </>
          }
          actions={
            <StatusBadge status={headerStatus(data, now)} className="px-3 py-1 text-sm" />
          }
        />

        <ContractSteps contract={data} user={user} />

        {isParty && data.status !== 'completed' && data.status !== 'cancelled' ? (
          <UsdcStatus user={user} />
        ) : null}

        <Card>
          {/* One row on a computer. The total takes only what it needs, so
              the two emails get the most room, and they wrap at their dots
              and before the @ instead of running into each other. */}
          <CardContent className="grid gap-4 pt-6 sm:grid-cols-2 lg:grid-cols-[auto_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.2fr)]">
            <Detail label="Total">{usdc(data.amount)}</Detail>
            <Detail label="Pago protegido">
              {protectionText(data, now)}
              {data.escrowId ? (
                <a
                  href={explorerContract(data.escrowId)}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 flex w-fit items-center gap-1 text-xs text-muted-foreground underline"
                >
                  Ver comprobante <ExternalLinkIcon className="size-3" />
                </a>
              ) : null}
            </Detail>
            {/* Contacts are shared once the hire is final: the deposit is in. */}
            <Detail label={`Contacto de ${startupName}`}>
              {data.contacts.startup ? (
                <EmailText email={data.contacts.startup} />
              ) : (
                contactPending
              )}
            </Detail>
            <Detail label={`Contacto de ${specialistName}`}>
              {data.contacts.specialist ? (
                <EmailText email={data.contacts.specialist} />
              ) : (
                contactPending
              )}
            </Detail>
          </CardContent>
        </Card>

        {side && user.role !== 'manager' && user.role !== side ? (
          <ModeSwitchNotice contract={data} side={side} startupName={startupName} />
        ) : (
          <NextStep contract={data} user={user} specialistName={specialistName} />
        )}
        {user.id === data.specialistId ? <ChangesNotice contract={data} /> : null}

        {data.status === 'active' || data.status === 'completed' ? (
          <ResultsCard contractId={data.id} />
        ) : null}

        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-bold text-navy">Hitos</h2>
            {data.status === 'active' && user.id === data.startupId ? (
              <EditDetailsDialog contract={data} />
            ) : null}
          </div>
          {data.job.reportTemplate ? (
            <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                {user.id === data.specialistId
                  ? 'Completa la plantilla de reporte de la empresa y adjúntala a cada entrega.'
                  : 'El experto completa esta plantilla de reporte y la adjunta a cada entrega.'}
              </p>
              <ReportTemplateButton
                jobId={data.job.id}
                template={data.job.reportTemplate}
              />
            </div>
          ) : null}
          {data.milestones.map((milestone) => (
            <MilestoneCard
              key={milestone.id}
              contract={data}
              milestone={milestone}
              user={user}
            />
          ))}
        </section>

        <WorkHistory
          contract={data}
          startupName={startupName}
          specialistName={specialistName}
        />

        <FinePrint />
      </div>

      {/* The chat stays in view beside the contract; on a phone, behind a button. */}
      {hasChat ? (
        <>
          <aside className="hidden lg:sticky lg:top-24 lg:block">
            <ContractChat
              contractId={data.id}
              user={user}
              variant="panel"
              className="h-[calc(100vh-8rem)] min-h-[28rem]"
              {...names}
            />
          </aside>
          <ContractChatButton contractId={data.id} user={user} {...names} />
        </>
      ) : null}
    </div>
  );
}

/** A step sent to the network shows in the badge before the contract moves on. */
function headerStatus(contract: ContractDetail, now: number): string {
  const sending = (kind: 'deploy' | 'fund') =>
    sentStep(contract, kind, null, now) === 'sending';
  if (contract.status === 'awaiting_specialist' && sending('deploy')) return 'preparing';
  if (contract.status === 'awaiting_funding' && sending('fund')) {
    return 'confirming_deposit';
  }
  if (escrowBeingCreated(contract, now)) return 'preparing';
  return contract.status;
}

/**
 * A hire whose escrow Pocket is still creating. The step stays held after the
 * escrow is written, so only a hire without one is waiting for it.
 */
function escrowBeingCreated(contract: ContractDetail, now: number): boolean {
  return (
    contract.status === 'awaiting_funding' &&
    !contract.escrowId &&
    sentStep(contract, 'deploy', null, now) === 'sending'
  );
}

/** What the specialist asked for, when the startup offered another price. */
function askedPrice(contract: ContractDetail): string | null {
  const asked = contract.application?.price;
  return asked && Number(asked) !== Number(contract.amount) ? asked : null;
}

/** Where the money stands, in words instead of a network address. */
function protectionText(contract: ContractDetail, now: number): string {
  switch (contract.status) {
    case 'awaiting_specialist':
      return sentStep(contract, 'deploy', null, now) === 'sending'
        ? 'Se está creando'
        : 'Se crea cuando el experto acepta';
    case 'awaiting_funding':
      if (contract.escrowId) return 'Creado, esperando el depósito';
      return escrowBeingCreated(contract, now) ? 'Se está creando' : 'Se crea antes del depósito';
    case 'active':
      return 'Activo: el pago está depositado';
    case 'completed':
      return 'Terminado';
    default:
      return 'No se creó';
  }
}

/** The step the contract is waiting for, and who has to take it. */
function NextStep({
  contract,
  user,
  specialistName,
}: {
  contract: ContractDetail;
  user: User;
  specialistName: string;
}) {
  const isStartup = user.id === contract.startupId;
  const isSpecialist = user.id === contract.specialistId;
  const signer = useSigner();
  const confirm = useConfirm();
  const accepting = useMoneyStep();
  const funding = useMoneyStep();
  const ensureUsdc = useEnsureUsdc();
  const now = useNow(30_000);
  const amounts = contract.milestones.map((milestone) => milestone.amount);
  usePrepareEscrow(
    contract,
    isSpecialist &&
      contract.status === 'awaiting_funding' &&
      !contract.escrowId &&
      !escrowBeingCreated(contract, now),
  );

  const accept = useContractAction(
    contract.id,
    async () => {
      // The payments land in this wallet: it must take USDC first.
      await ensureUsdc();
      // Pocket creates the contract on the network now: guard the page meanwhile.
      accepting.onStage('sending');
      try {
        // The version read here: terms the startup changed since are refused.
        return await api(`/contracts/${contract.id}/accept`, {
          method: 'POST',
          body: { termsVersion: contract.updatedAt },
        });
      } finally {
        accepting.done();
      }
    },
    'Aceptaste. El pago protegido está listo y espera el depósito de la empresa.',
  );
  const decline = useContractAction(
    contract.id,
    () => api(`/contracts/${contract.id}/decline`, { method: 'POST' }),
    'Rechazaste el contrato. La empresa puede elegir a otra persona.',
  );
  const fund = useContractAction(
    contract.id,
    async () => {
      await ensureUsdc();
      funding.onStage('preparing');
      try {
        const escrowId = contract.escrowId ?? (await escrowFor(contract.id));
        return await prepareSignSubmit(
          signer.sign,
          { kind: 'fund', escrowId, amount: contract.amount },
          `/contracts/${contract.id}/fund/prepare`,
          `/contracts/${contract.id}/fund/submit`,
          {},
          funding.onStage,
        );
      } finally {
        funding.done();
      }
    },
    'Pago depositado. El experto ya puede empezar.',
  );
  const cancelHire = useWithdraw(contract, 'Contratación cancelada. El trabajo está abierto de nuevo.');
  const sync = useContractAction(
    contract.id,
    () => api(`/contracts/${contract.id}/fund/sync`, { method: 'POST' }),
    'Pago depositado. El experto ya puede empezar.',
  );

  // Sent before a reload, or by another tab: wait for it unless it is stuck.
  const deploying =
    sentStep(contract, 'deploy', null, now) === 'sending' && !accept.isPending;
  // A deposit already sent (this page, an error, or before a reload): the
  // network is confirming it, so a second deposit is not offered meanwhile.
  const fundingPending =
    sentStep(contract, 'fund', null, now) === 'sending' ||
    (fund.error instanceof ApiError && [409, 503].includes(fund.error.status));

  if (contract.status === 'awaiting_specialist') {
    if (isStartup) return <WithdrawOffer contract={contract} now={now} />;
    if (!isSpecialist) {
      return (
        <Waiting
          title="Esperando al experto"
          text="El experto revisa los hitos y acepta o rechaza los términos."
        />
      );
    }
    const preparing = accept.isPending || deploying;
    const identityChecked = user.verificationStatus === 'approved';
    const asked = askedPrice(contract);
    return (
      <Card className="border-warning">
        <CardHeader>
          <CardTitle>
            {preparing
              ? 'Preparando tu contrato'
              : asked
                ? 'Tu siguiente paso: revisa la contraoferta de la empresa'
                : 'Tu siguiente paso: revisa los hitos y acepta los términos'}
          </CardTitle>
          <CardDescription>
            {preparing
              ? 'Pocket está creando el pago protegido con estos hitos y con tu wallet como destino de los pagos. Toma unos segundos.'
              : 'Si aceptas, Pocket crea un pago protegido con estos hitos y con tu wallet como destino de los pagos. Después la empresa deposita el pago y empiezas a trabajar.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {asked && !preparing ? (
            <p className="rounded-lg bg-celeste-light/40 px-3 py-2 text-sm">
              Pediste <strong>{usdc(asked)}</strong> y la empresa te ofrece{' '}
              <strong>{usdc(contract.amount)}</strong>. Si quieres hablar el precio,
              escríbele por el chat del contrato antes de responder.
            </p>
          ) : null}
          <FeeBreakdown
            amounts={amounts}
            totalLabel="Monto del contrato"
            netLabel="Recibes en total"
          />
          {/* Accepting terms sent before hires were made at once takes the identity check. */}
          {!deploying && !identityChecked ? (
            <p className="text-sm text-muted-foreground">
              Para aceptar, Pocket verifica tu identidad con tu documento y una selfie. Toma
              unos minutos y se hace una sola vez.
            </p>
          ) : null}
          {deploying ? (
            <p className="text-sm text-muted-foreground">
              Esta página se actualiza sola cuando el contrato esté listo.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {identityChecked ? (
                <Button disabled={accept.isPending} onClick={() => accept.mutate()}>
                  {accept.isPending
                    ? 'Preparando tu contrato...'
                    : accept.isError
                      ? 'Reintentar'
                      : 'Aceptar términos'}
                </Button>
              ) : (
                <Button asChild>
                  <Link
                    href={`/verification?next=${encodeURIComponent(`/contracts/${contract.id}`)}`}
                  >
                    Verificar mi identidad
                  </Link>
                </Button>
              )}
              <Button
                variant="outline"
                disabled={decline.isPending || accept.isPending}
                onClick={async () => {
                  const confirmed = await confirm({
                    title: asked
                      ? '¿Rechazar la contraoferta?'
                      : '¿Rechazar estos términos?',
                    description: asked
                      ? 'Tu postulación a este trabajo se cierra y la empresa podrá elegir a otra persona. Si quieres proponer otro precio, escríbele antes por el chat.'
                      : 'La empresa podrá elegir a otra persona.',
                    confirmText: 'Rechazar',
                    destructive: true,
                  });
                  if (confirmed) decline.mutate();
                }}
              >
                Rechazar
              </Button>
            </div>
          )}
          <MoneyStepStatus
            stage={accepting.stage}
            slow={accepting.slow}
            sending="Pocket está creando el pago protegido."
          />
        </CardContent>
      </Card>
    );
  }

  if (contract.status === 'awaiting_funding') {
    if (isSpecialist) {
      const asked = askedPrice(contract);
      // A deposit on its way can no longer be turned down.
      const depositing = sentStep(contract, 'fund', null, now) === 'sending';
      return (
        <Card className="border-celeste">
          <CardHeader>
            <CardTitle>
              {depositing
                ? 'La empresa está depositando el pago'
                : 'Te contrataron: espera el depósito de la empresa'}
            </CardTitle>
            <CardDescription>
              No tienes que aceptar nada. No empieces el trabajo antes de que el pago esté
              depositado: esta página te avisa cuando pase.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {asked ? (
              <p className="rounded-lg bg-celeste-light/40 px-3 py-2 text-sm">
                Pediste <strong>{usdc(asked)}</strong> y la empresa te contrató por{' '}
                <strong>{usdc(contract.amount)}</strong>.
              </p>
            ) : null}
            <FeeBreakdown
              amounts={amounts}
              totalLabel="Monto del contrato"
              netLabel="Recibes en total"
            />
            {user.verificationStatus !== 'approved' ? (
              <p className="text-sm text-muted-foreground">{IDENTITY_FOR_CONTRACT}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {user.verificationStatus !== 'approved' ? (
                <Button asChild>
                  <Link
                    href={`/verification?next=${encodeURIComponent(`/contracts/${contract.id}`)}`}
                  >
                    Verificar mi identidad
                  </Link>
                </Button>
              ) : null}
              {depositing ? null : (
                <Button
                  variant="outline"
                  disabled={decline.isPending}
                  onClick={async () => {
                    const confirmed = await confirm({
                      title: '¿Rechazar este contrato?',
                      description:
                        'Tu postulación a este trabajo se cierra y la empresa podrá elegir a otra persona. Solo puedes rechazarlo antes de que la empresa deposite el pago.',
                      confirmText: 'Rechazar contrato',
                      destructive: true,
                    });
                    if (confirmed) decline.mutate();
                  }}
                >
                  {decline.isPending ? 'Rechazando...' : 'Rechazar contrato'}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      );
    }
    if (!isStartup) {
      return (
        <Waiting
          title="Esperando que la empresa deposite el pago"
          text="El contrato empieza cuando el pago está depositado."
        />
      );
    }
    const preparingEscrow = escrowBeingCreated(contract, now) && !fund.isPending;
    return (
      <Card className="border-warning">
        <CardHeader>
          <CardTitle>
            {fundingPending
              ? 'Tu depósito se está confirmando'
              : 'Tu siguiente paso: deposita el pago'}
          </CardTitle>
          <CardDescription>
            Firma una transacción para depositar {usdc(contract.amount)} en el pago
            protegido. Nadie puede mover ese dinero por su cuenta: cada hito se libera
            cuando lo apruebas.
            {ON_MAINNET
              ? ' Es USDC real: revisa el monto en tu wallet antes de firmar.'
              : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FeeBreakdown
            amounts={amounts}
            totalLabel="Depositas"
            netLabel="Recibe el experto"
          />
          {fundingPending ? (
            <p className="text-sm text-muted-foreground">
              La red está confirmando tu depósito. No deposites de nuevo: esta página se
              actualiza sola.
            </p>
          ) : preparingEscrow ? (
            <p className="text-sm text-muted-foreground">
              Pocket está creando el pago protegido. Toma unos segundos y esta página se
              actualiza sola.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {fundingPending || fund.isPending ? null : (
              <EditOfferDialog contract={contract} />
            )}
            {fundingPending ? null : (
              <Button
                disabled={fund.isPending || preparingEscrow}
                onClick={() => fund.mutate()}
              >
                {funding.stage
                  ? stageLabel(funding.stage, 'Depositando...')
                  : `Depositar ${usdc(contract.amount)}`}
              </Button>
            )}
            {fundingPending || fund.isPending ? null : (
              <Button
                variant="outline"
                disabled={cancelHire.isPending}
                onClick={async () => {
                  const confirmed = await confirm({
                    title: '¿Cancelar esta contratación?',
                    description: `El trabajo se vuelve a abrir y la postulación de ${specialistName} queda en espera otra vez. Puedes elegir a esta u otra persona.`,
                    confirmText: 'Cancelar contratación',
                    cancelText: 'Volver',
                    destructive: true,
                  });
                  if (confirmed) cancelHire.mutate();
                }}
              >
                {cancelHire.isPending ? 'Cancelando...' : 'Cancelar contratación'}
              </Button>
            )}
            {/* Always there: after a reload the error is gone, the deposit is not. */}
            <Button
              variant="outline"
              disabled={sync.isPending || fund.isPending}
              onClick={() => sync.mutate()}
            >
              {sync.isPending ? 'Revisando...' : '¿Ya depositaste? Revisar de nuevo'}
            </Button>
          </div>
          <MoneyStepStatus
            stage={funding.stage}
            slow={funding.slow}
            sending="Depositando el pago en el contrato."
          />
        </CardContent>
      </Card>
    );
  }

  if (contract.status === 'active') {
    const next =
      isSpecialist && user.verificationStatus !== 'approved'
        ? {
            title: 'Tu siguiente paso: verifica tu identidad',
            text: IDENTITY_FOR_CONTRACT,
          }
        : activeStep(contract, isStartup, isSpecialist, specialistName, now);
    return next ? <Waiting title={next.title} text={next.text} href={next.href} /> : null;
  }

  if (contract.status === 'completed') {
    return (
      <Alert>
        <AlertTitle>Contrato completado</AlertTitle>
        <AlertDescription>
          Todos los hitos se pagaron o se resolvieron el {dateTime(contract.completedAt)}.
        </AlertDescription>
      </Alert>
    );
  }

  if (contract.status === 'cancelled') {
    return (
      <Alert>
        <AlertTitle>Contrato cancelado</AlertTitle>
        <AlertDescription>
          <p>El experto rechazó el contrato, así que el trabajo se volvió a abrir.</p>
          {isStartup ? (
            <Button asChild size="sm" className="mt-3">
              <Link href={`/jobs/${contract.jobId}/applicants`}>
                Elegir a otro postulante
              </Link>
            </Button>
          ) : isSpecialist ? (
            <Button asChild size="sm" variant="outline" className="mt-3">
              <Link href="/jobs">Ver trabajos</Link>
            </Button>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }

  return null;
}

/** What an active contract waits for, and from whom, pointing at the milestone. */
function activeStep(
  contract: ContractDetail,
  isStartup: boolean,
  isSpecialist: boolean,
  specialistName: string,
  now: number,
): { title: string; text: string; href?: string } | null {
  const first = (...statuses: string[]) =>
    contract.milestones.find((milestone) => statuses.includes(milestone.status));
  const anchor = (milestone: { position: number }) => `#hito-${milestone.position + 1}`;

  const disputed = first('disputed');
  if (disputed) {
    return {
      title: `Hay una disputa abierta en el hito ${disputed.position + 1}`,
      text: 'Un manager de Pocket la revisa y decide cómo se reparte ese pago. El resto del contrato sigue.',
      href: anchor(disputed),
    };
  }
  // A delivery whose approval was already sent is being paid, not reviewed.
  const paying = contract.milestones.find(
    (milestone) =>
      milestone.status === 'approved' ||
      (milestone.status === 'delivered' &&
        sentStep(contract, 'approve', milestone.id, now) === 'sending'),
  );
  if (paying) {
    return {
      title: `El pago del hito ${paying.position + 1} se está liberando`,
      text: isSpecialist
        ? 'La empresa aprobó tu entrega. El pago llega a tu wallet en cuanto la red lo confirme.'
        : 'Tu aprobación ya se envió. El pago se libera solo: no hace falta aprobar de nuevo.',
      href: anchor(paying),
    };
  }
  const delivered = first('delivered');
  const toDeliver = first('changes_requested', 'pending');
  if (isStartup && delivered) {
    return {
      title: `Tu siguiente paso: revisa la entrega del hito ${delivered.position + 1}`,
      text: 'Apruébala para liberar el pago, o pide cambios si algo falta.',
      href: anchor(delivered),
    };
  }
  if (isSpecialist && toDeliver) {
    return {
      title:
        toDeliver.status === 'changes_requested'
          ? `Tu siguiente paso: entrega una nueva versión del hito ${toDeliver.position + 1}`
          : `Tu siguiente paso: entrega el hito ${toDeliver.position + 1}`,
      text:
        toDeliver.status === 'changes_requested'
          ? 'La empresa pidió cambios. Están arriba de tu última versión.'
          : 'Cuando lo tengas, compártelo con un enlace y reporta cómo van los KPIs.',
      href: anchor(toDeliver),
    };
  }
  if (isSpecialist && delivered) {
    return {
      title: `Esperando que la empresa revise tu entrega del hito ${delivered.position + 1}`,
      text: 'Cuando la apruebe, el pago llega a tu wallet.',
      href: anchor(delivered),
    };
  }
  if (isStartup && toDeliver) {
    return {
      title: `Esperando que ${specialistName} entregue el hito ${toDeliver.position + 1}`,
      text: 'Te avisamos cuando haya una entrega para revisar.',
      href: anchor(toDeliver),
    };
  }
  return null;
}

/**
 * A hire whose escrow waits for the specialist's wallet: opening the contract
 * enables USDC on a Pollar wallet and creates the escrow, with nothing to
 * press. A wallet the user holds gets it once they enable USDC with the notice
 * at the top of the page: this tries again when its status changes.
 */
function usePrepareEscrow(contract: ContractDetail, enabled: boolean) {
  const ensureUsdc = useEnsureUsdc();
  const signer = useSigner();
  const queryClient = useQueryClient();
  const wallet = useUsdcStatus(enabled).data?.usdc;
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || !signer.ready || !wallet) return;
    const attempt = `${contract.id}:${wallet}`;
    if (tried.current === attempt) return;
    tried.current = attempt;
    void (async () => {
      try {
        await ensureUsdc();
        await api(`/contracts/${contract.id}/escrow`, { method: 'POST' });
      } catch {
        // Nothing to show here: the USDC notice says what the wallet is missing.
      } finally {
        await queryClient.invalidateQueries({ queryKey: ['contracts', contract.id] });
      }
    })();
  }, [enabled, signer.ready, wallet, contract.id, ensureUsdc, queryClient]);
}

/**
 * The escrow the deposit goes to, created first when the network failed at
 * the hire. Asked before signing, so the page checks the transaction against
 * it. An error here sent nothing: it is not a deposit being confirmed.
 */
async function escrowFor(contractId: string): Promise<string> {
  let escrowId: string | null;
  try {
    ({ escrowId } = await api<{ escrowId: string | null }>(
      `/contracts/${contractId}/escrow`,
      { method: 'POST' },
    ));
  } catch (error) {
    throw new Error(errorMessage(error));
  }
  if (!escrowId) {
    throw new Error('Pocket está creando el pago protegido. Intenta de nuevo en unos segundos');
  }
  return escrowId;
}

/**
 * The startup takes back a hire with no deposit yet: the contract goes away,
 * the application waits again and the job reopens.
 */
function useWithdraw(contract: ContractDetail, success: string) {
  const router = useRouter();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{ jobId: string }>(`/contracts/${contract.id}/withdraw`, { method: 'POST' }),
    onSuccess: async ({ jobId }) => {
      toast.success(success);
      // The contract no longer exists: leave its page before anything reloads it.
      router.replace(`/jobs/${jobId}/applicants`);
      queryClient.removeQueries({ queryKey: ['contracts', contract.id] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['contracts', 'mine'] }),
        queryClient.invalidateQueries({ queryKey: ['jobs'] }),
        queryClient.invalidateQueries({ queryKey: ['applications'] }),
      ]);
    },
    onError: async (error) => {
      toast.error(errorMessage(error));
      await queryClient.invalidateQueries({ queryKey: ['contracts', contract.id] });
    },
  });
}

/**
 * How a contract works, in small print at the bottom: nothing to accept, it
 * is there to read.
 */
function FinePrint() {
  return (
    <p className="border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
      Cómo funciona este contrato: la empresa elige al experto y deposita el pago completo
      en un pago protegido. Nadie puede mover ese dinero por su cuenta: cada hito se le paga
      al experto cuando la empresa aprueba su entrega, menos las comisiones del desglose.
      Antes del depósito, el experto puede rechazar el contrato y la empresa puede
      cancelarlo. Después, si no se ponen de acuerdo sobre una entrega, cualquiera de los
      dos puede abrir una disputa y un manager de Pocket decide cómo se reparte ese pago.
      Aplican los{' '}
      <Link href="/terms" className="underline">
        Términos de Servicio
      </Link>{' '}
      de Pocket.
    </p>
  );
}

/**
 * The startup waits for the specialist, and can take the terms back to fix
 * them or to choose someone else while they are not accepted. Only terms sent
 * before hires were made at once.
 */
function WithdrawOffer({ contract, now }: { contract: ContractDetail; now: number }) {
  const confirm = useConfirm();
  const withdraw = useWithdraw(contract, 'Oferta retirada. El trabajo está abierto de nuevo.');

  // Once the specialist accepted, Pocket is creating the contract: nothing to take back.
  if (sentStep(contract, 'deploy', null, now) === 'sending') {
    return (
      <Waiting
        title="El experto aceptó"
        text="Pocket está creando el pago protegido. En cuanto esté listo, te toca depositar el pago."
      />
    );
  }

  const asked = askedPrice(contract);
  return (
    <Alert className="border-celeste bg-celeste-light/40">
      <AlertTitle>Esperando al experto</AlertTitle>
      <AlertDescription>
        {asked ? (
          <p>
            Le ofreciste {usdc(contract.amount)} y había pedido {usdc(asked)}. El experto
            acepta o rechaza tu contraoferta. Si acuerdan otro precio, fecha o hito por el
            chat, edita la oferta.
          </p>
        ) : (
          <p>
            El experto revisa los hitos y acepta o rechaza los términos. Si acuerdan otro
            precio, fecha o hito por el chat, edita la oferta.
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <EditOfferDialog contract={contract} />
          <Button
            size="sm"
            variant="outline"
            disabled={withdraw.isPending}
            onClick={async () => {
              const confirmed = await confirm({
                title: '¿Retirar estos términos?',
                description:
                  'El trabajo se vuelve a abrir y puedes enviar nuevos términos a este u otro postulante.',
                confirmText: 'Retirar',
                destructive: true,
              });
              if (confirmed) withdraw.mutate();
            }}
          >
            {withdraw.isPending ? 'Retirando...' : 'Retirar oferta'}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function Waiting({ title, text, href }: { title: string; text: string; href?: string }) {
  return (
    <Alert className="border-celeste bg-celeste-light/40">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>
          {text}
          {href ? (
            <>
              {' '}
              <a href={href} className="font-medium underline">
                Ir al hito
              </a>
            </>
          ) : null}
        </p>
      </AlertDescription>
    </Alert>
  );
}

/** Whether the contract is waiting on something the other party does. */
function waitsForOtherParty(contract: ContractDetail | undefined): boolean {
  if (!contract) return false;
  if (
    contract.status === 'awaiting_specialist' ||
    contract.status === 'awaiting_funding'
  ) {
    return true;
  }
  return (
    contract.status === 'active' &&
    contract.milestones.some((milestone) =>
      ['pending', 'delivered', 'changes_requested', 'approved', 'disputed'].includes(
        milestone.status,
      ),
    )
  );
}
