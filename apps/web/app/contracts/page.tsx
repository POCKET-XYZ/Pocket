'use client';

import type { ChatUnread, ContractSummary, User } from '@pocket/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { EmptyState, ErrorAlert, Loading, PageHeader } from '@/components/page';
import { RequireAuth } from '@/components/require-auth';
import { StatusBadge } from '@/components/status-badge';
import { UsdcStatus } from '@/components/usdc-status';
import { api } from '@/lib/api';
import { nextStep } from '@/lib/contract-next-step';
import { CATEGORY_LABELS, date, usdc } from '@/lib/format';

export default function ContractsPage() {
  return (
    <RequireAuth roles={['startup', 'specialist']}>
      {(user) => <Contracts user={user} />}
    </RequireAuth>
  );
}

function Contracts({ user }: { user: User }) {
  const contracts = useQuery({
    queryKey: ['contracts', 'mine'],
    queryFn: () => api<ContractSummary[]>('/contracts/mine'),
  });
  // Shared with the menu badge, so both count the same messages.
  const unread = useQuery({
    queryKey: ['chat', 'unread'],
    queryFn: () => api<ChatUnread>('/chat/unread'),
    refetchInterval: 30_000,
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Contratos"
        description="El pago de cada contrato queda guardado aparte en Stellar y se libera hito por hito."
      />
      <UsdcStatus user={user} />
      {contracts.isLoading ? (
        <Loading />
      ) : contracts.error ? (
        <ErrorAlert error={contracts.error} onRetry={() => contracts.refetch()} />
      ) : contracts.data && contracts.data.length > 0 ? (
        <div className="space-y-3">
          {contracts.data.map((contract) => {
            const paid = contract.milestones.filter(
              (m) => m.status === 'paid' || m.status === 'resolved',
            ).length;
            const step = nextStep(contract, user);
            return (
              <Link
                key={contract.id}
                href={`/contracts/${contract.id}`}
                className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5 transition hover:border-celeste md:flex-row md:items-center md:justify-between"
              >
                <div className="min-w-0">
                  <p className="font-heading text-lg font-bold text-navy">
                    {contract.job.title}
                    {unread.data?.byContract[contract.id] ? (
                      <span className="ml-2 rounded-full bg-mandarina px-2 py-0.5 align-middle text-xs font-semibold text-white">
                        {unread.data.byContract[contract.id] === 1
                          ? '1 mensaje nuevo'
                          : `${unread.data.byContract[contract.id]} mensajes nuevos`}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {CATEGORY_LABELS[contract.job.category]} · {usdc(contract.amount)} ·
                    iniciado el {date(contract.createdAt)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {step ? (
                    <span className="rounded-full bg-mandarina px-3 py-1 text-xs font-semibold text-navy">
                      {step}
                    </span>
                  ) : null}
                  <span className="text-sm text-muted-foreground">
                    {paid}/{contract.milestones.length} hitos completados
                  </span>
                  <StatusBadge status={contract.status} />
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <EmptyState title="Todavía no tienes contratos">
          {user.role === 'startup'
            ? 'Contrata a un postulante desde uno de tus trabajos.'
            : 'Postúlate a trabajos; cuando una empresa te contrate, el contrato aparecerá aquí.'}
        </EmptyState>
      )}
    </div>
  );
}
