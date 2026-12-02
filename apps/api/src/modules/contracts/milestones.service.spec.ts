import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth';
import type { PrismaService } from '../../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { EscrowService } from './escrow.service';
import type { PayoutsService } from './payouts.service';
import type { PollarWalletsService } from '../pollar/pollar-wallets.service';
import type { StellarService } from '../stellar/stellar.service';
import { MilestonesService, NOT_MEASURABLE } from './milestones.service';

const startup: AuthUser = {
  sub: 'startup-1',
  role: 'startup',
  stellarAddress: 'GSTARTUP',
};
const specialist: AuthUser = {
  sub: 'specialist-1',
  role: 'specialist',
  stellarAddress: 'GSPECIALIST',
};

const activeContract = {
  id: 'contract-1',
  jobId: 'job-1',
  startupId: 'startup-1',
  specialistId: 'specialist-1',
  status: 'active',
  escrowId: 'CESCROW',
};

function milestone(status: string) {
  return {
    id: 'milestone-1',
    contractId: 'contract-1',
    title: 'Lead list',
    position: 0,
    amount: new Prisma.Decimal(100),
    status,
    revisionsUsed: 0,
    contract: activeContract,
  };
}

describe('MilestonesService', () => {
  let prisma: {
    milestone: {
      findUnique: jest.Mock;
      findUniqueOrThrow: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      count: jest.Mock;
    };
    deliverable: {
      count: jest.Mock;
      create: jest.Mock;
      findFirstOrThrow: jest.Mock;
      update: jest.Mock;
    };
    contract: { updateMany: jest.Mock; findUniqueOrThrow: jest.Mock };
    job: { update: jest.Mock; findUniqueOrThrow: jest.Mock };
    jobKpi: { findMany: jest.Mock };
    user: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  let escrow: {
    prepareApprove: jest.Mock;
    submitApprove: jest.Mock;
    milestoneHas: jest.Mock;
    discard: jest.Mock;
    milestoneFlags: jest.Mock;
    release: jest.Mock;
  };
  let notifications: { notifyUsers: jest.Mock };
  let payouts: { readMissing: jest.Mock };
  let stellar: { usdcReadiness: jest.Mock };
  let wallets: { activate: jest.Mock };
  let service: MilestonesService;

  beforeEach(() => {
    prisma = {
      milestone: {
        findUnique: jest.fn(),
        update: jest.fn(async ({ data }: { data: object }) => ({
          id: 'milestone-1',
          ...data,
        })),
        count: jest.fn().mockResolvedValue(1),
        findUniqueOrThrow: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      deliverable: {
        count: jest.fn().mockResolvedValue(1),
        create: jest.fn(async ({ data }: { data: object }) => data),
        findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'deliverable-2' }),
        update: jest.fn(),
      },
      contract: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          jobId: 'job-1',
          startupId: 'startup-1',
          specialistId: 'specialist-1',
        }),
      },
      job: {
        update: jest.fn().mockResolvedValue({ title: 'Outbound campaign' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ revisionRounds: 2 }),
      },
      // Jobs have no KPIs unless a test gives them some.
      jobKpi: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ walletCustody: 'pollar' }) },
      // A batch runs its operations; an interactive one runs with the client.
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (tx: unknown) => unknown)(prisma)
          : Promise.all(arg as unknown[]),
      ),
    };
    escrow = {
      prepareApprove: jest.fn().mockResolvedValue({ operationId: 'op-1' }),
      submitApprove: jest.fn().mockResolvedValue({ txHash: 'hash-1' }),
      milestoneHas: jest.fn(),
      discard: jest.fn(),
      // Nothing set on chain yet: the milestone can be approved.
      milestoneFlags: jest.fn().mockResolvedValue({}),
      release: jest.fn(),
    };
    notifications = { notifyUsers: jest.fn() };
    payouts = { readMissing: jest.fn().mockResolvedValue(undefined) };
    // The specialist's wallet takes USDC unless a test says otherwise.
    stellar = { usdcReadiness: jest.fn().mockResolvedValue('ready') };
    wallets = { activate: jest.fn().mockResolvedValue(false) };
    service = new MilestonesService(
      prisma as unknown as PrismaService,
      escrow as unknown as EscrowService,
      notifications as unknown as NotificationsService,
      payouts as unknown as PayoutsService,
      stellar as unknown as StellarService,
      wallets as unknown as PollarWalletsService,
    );
  });

  describe('deliver', () => {
    it('stores the next version and marks the milestone delivered', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('changes_requested'));

      const deliverable = await service.deliver(specialist, 'milestone-1', {
        url: 'https://example.com/v2',
      });

      expect(deliverable).toEqual(expect.objectContaining({ version: 2 }));
      expect(prisma.milestone.update).toHaveBeenCalledWith({
        where: { id: 'milestone-1' },
        data: { status: 'delivered' },
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['startup-1'], {
        type: 'milestone_delivered',
        contractId: 'contract-1',
        milestoneTitle: 'Lead list',
      });
    });

    it('refuses the startup', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('pending'));
      await expect(
        service.deliver(startup, 'milestone-1', { url: 'https://example.com' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses before the escrow is funded', async () => {
      prisma.milestone.findUnique.mockResolvedValue({
        ...milestone('pending'),
        contract: { ...activeContract, status: 'awaiting_funding' },
      });
      await expect(
        service.deliver(specialist, 'milestone-1', { url: 'https://example.com' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('needs a wallet that can be paid in USDC, since nobody accepted anything before', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('pending'));
      stellar.usdcReadiness.mockResolvedValue('no_trustline');
      await expect(
        service.deliver(specialist, 'milestone-1', { url: 'https://example.com' }),
      ).rejects.toMatchObject({ response: { code: 'USDC_TRUSTLINE_REQUIRED' } });
      expect(prisma.milestone.update).not.toHaveBeenCalled();
    });

    describe('results report', () => {
      // Tracked only: free text results.
      const LEADS = {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Qualified leads',
        targetValue: null,
      };
      const REPLIES = {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Reply rate',
        targetValue: null,
      };
      // With a numeric target: a number, or not measurable yet.
      const COST = {
        id: '44444444-4444-4444-8444-444444444444',
        name: 'Cost per lead',
        targetValue: new Prisma.Decimal(5),
      };
      const OTHER_JOB_KPI = '33333333-3333-4333-8333-333333333333';
      const url = 'https://example.com/report';

      beforeEach(() => {
        prisma.milestone.findUnique.mockResolvedValue(milestone('pending'));
        prisma.jobKpi.findMany.mockResolvedValue([LEADS, REPLIES]);
      });

      it("reads the KPIs of the contract's job", async () => {
        await service.deliver(specialist, 'milestone-1', {
          url,
          results: [
            { kpiId: LEADS.id, value: '48' },
            { kpiId: REPLIES.id, value: '12%' },
          ],
        });
        expect(prisma.jobKpi.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { jobId: 'job-1' } }),
        );
      });

      it('stores one result per KPI, in the order the startup listed them', async () => {
        await service.deliver(specialist, 'milestone-1', {
          url,
          results: [
            { kpiId: REPLIES.id, value: ' Not measurable yet ' },
            { kpiId: LEADS.id, value: '48 of 50', comment: ' One list bounced ' },
          ],
        });
        const { data } = prisma.deliverable.create.mock.calls[0][0];
        expect(data.kpiResults).toEqual({
          create: [
            { kpiId: LEADS.id, value: '48 of 50', comment: 'One list bounced' },
            { kpiId: REPLIES.id, value: 'Not measurable yet' },
          ],
        });
        expect(data).not.toHaveProperty('results');
      });

      it('asks for a result for every KPI of the job', async () => {
        await expect(
          service.deliver(specialist, 'milestone-1', {
            url,
            results: [{ kpiId: LEADS.id, value: '48' }],
          }),
        ).rejects.toThrow('Reporta un resultado para "Reply rate"');
        expect(prisma.deliverable.create).not.toHaveBeenCalled();
      });

      it('asks for the report when it is missing altogether', async () => {
        await expect(
          service.deliver(specialist, 'milestone-1', { url }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.deliverable.create).not.toHaveBeenCalled();
      });

      it('refuses a result that is only spaces', async () => {
        await expect(
          service.deliver(specialist, 'milestone-1', {
            url,
            results: [
              { kpiId: LEADS.id, value: '   ' },
              { kpiId: REPLIES.id, value: '12%' },
            ],
          }),
        ).rejects.toThrow('Qualified leads');
      });

      it('refuses a result for a KPI the job does not have', async () => {
        await expect(
          service.deliver(specialist, 'milestone-1', {
            url,
            results: [
              { kpiId: LEADS.id, value: '48' },
              { kpiId: REPLIES.id, value: '12%' },
              { kpiId: OTHER_JOB_KPI, value: '1000' },
            ],
          }),
        ).rejects.toThrow('un KPI que este trabajo no tiene');
        expect(prisma.deliverable.create).not.toHaveBeenCalled();
      });

      it('refuses two results for the same KPI', async () => {
        await expect(
          service.deliver(specialist, 'milestone-1', {
            url,
            results: [
              { kpiId: LEADS.id, value: '48' },
              { kpiId: LEADS.id, value: '50' },
              { kpiId: REPLIES.id, value: '12%' },
            ],
          }),
        ).rejects.toThrow('un solo resultado por KPI');
      });

      it('takes no report when the job has no KPIs', async () => {
        prisma.jobKpi.findMany.mockResolvedValue([]);
        await service.deliver(specialist, 'milestone-1', { url });
        const { data } = prisma.deliverable.create.mock.calls[0][0];
        expect(data).not.toHaveProperty('kpiResults');
      });

      it('refuses results when the job has no KPIs', async () => {
        prisma.jobKpi.findMany.mockResolvedValue([]);
        await expect(
          service.deliver(specialist, 'milestone-1', {
            url,
            results: [{ kpiId: LEADS.id, value: '48' }],
          }),
        ).rejects.toThrow('no tiene KPI');
      });

      describe('with a numeric target', () => {
        beforeEach(() => prisma.jobKpi.findMany.mockResolvedValue([COST]));

        it('stores the number, also as written', async () => {
          await service.deliver(specialist, 'milestone-1', {
            url,
            results: [{ kpiId: COST.id, number: 4.2, comment: ' Two ads paused ' }],
          });
          const { data } = prisma.deliverable.create.mock.calls[0][0];
          expect(data.kpiResults.create).toEqual([
            { kpiId: COST.id, value: '4.2', numericValue: 4.2, comment: 'Two ads paused' },
          ]);
        });

        it('takes that it cannot be measured yet, without a number', async () => {
          await service.deliver(specialist, 'milestone-1', {
            url,
            results: [{ kpiId: COST.id, notMeasurable: true }],
          });
          const { data } = prisma.deliverable.create.mock.calls[0][0];
          expect(data.kpiResults.create).toEqual([
            { kpiId: COST.id, value: NOT_MEASURABLE },
          ]);
        });

        it('asks for a number rather than free text', async () => {
          await expect(
            service.deliver(specialist, 'milestone-1', {
              url,
              results: [{ kpiId: COST.id, value: 'about 4' }],
            }),
          ).rejects.toThrow('Reporta un número para "Cost per lead"');
          expect(prisma.deliverable.create).not.toHaveBeenCalled();
        });

        it('refuses a number that also says it cannot be measured', async () => {
          await expect(
            service.deliver(specialist, 'milestone-1', {
              url,
              results: [{ kpiId: COST.id, number: 4, notMeasurable: true }],
            }),
          ).rejects.toThrow('no las dos cosas');
        });
      });

      it('writes a number or "not measurable" as the text of a tracked KPI', async () => {
        await service.deliver(specialist, 'milestone-1', {
          url,
          results: [
            { kpiId: LEADS.id, number: 48 },
            { kpiId: REPLIES.id, notMeasurable: true },
          ],
        });
        const { data } = prisma.deliverable.create.mock.calls[0][0];
        expect(data.kpiResults.create).toEqual([
          { kpiId: LEADS.id, value: '48' },
          { kpiId: REPLIES.id, value: NOT_MEASURABLE },
        ]);
      });
    });

    it('refuses a milestone that is already paid', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('paid'));
      await expect(
        service.deliver(specialist, 'milestone-1', { url: 'https://example.com' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('asks for changes with feedback on the latest version', async () => {
    prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));

    await service.requestChanges(startup, 'milestone-1', { feedback: 'Add sources' });

    expect(prisma.deliverable.update).toHaveBeenCalledWith({
      where: { id: 'deliverable-2' },
      // When it was asked, for the work history.
      data: { feedback: 'Add sources', feedbackAt: expect.any(Date) as Date },
    });
    expect(prisma.milestone.updateMany).toHaveBeenCalledWith({
      where: { id: 'milestone-1', status: 'delivered', revisionsUsed: { lt: 2 } },
      data: { status: 'changes_requested', revisionsUsed: { increment: 1 } },
    });
    expect(notifications.notifyUsers).toHaveBeenCalledWith(['specialist-1'], {
      type: 'changes_requested',
      contractId: 'contract-1',
      milestoneTitle: 'Lead list',
      feedback: 'Add sources',
    });
  });

  it('stops asking for changes once the agreed rounds are used', async () => {
    prisma.milestone.findUnique.mockResolvedValue({ ...milestone('delivered'), revisionsUsed: 2 });
    await expect(
      service.requestChanges(startup, 'milestone-1', { feedback: 'One more time please' }),
    ).rejects.toThrow('Ya se usaron las 2 rondas de cambios acordadas. Aprueba el trabajo o abre una disputa');
    expect(prisma.deliverable.update).not.toHaveBeenCalled();
  });

  it('spends one round when the same request arrives twice', async () => {
    prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));
    prisma.milestone.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.requestChanges(startup, 'milestone-1', { feedback: 'Add sources' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(notifications.notifyUsers).not.toHaveBeenCalled();
  });

  describe('prepareApprove', () => {
    it('prepares the approval when nothing is set on chain', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));
      await service.prepareApprove(startup, 'milestone-1');
      expect(escrow.prepareApprove).toHaveBeenCalled();
    });

    it.each([{ disputed: true }, { disputed: true, resolved: true }])(
      'refuses a milestone in dispute on chain (%o), which could never be released',
      async (flags) => {
        prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));
        escrow.milestoneFlags.mockResolvedValue(flags);
        await expect(
          service.prepareApprove(startup, 'milestone-1'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(escrow.prepareApprove).not.toHaveBeenCalled();
        expect(prisma.milestone.update).not.toHaveBeenCalled();
      },
    );

    it.each([{ approved: true }, { approved: true, released: true }])(
      'syncs a milestone already approved on chain (%o) instead of approving it again',
      async (flags) => {
        prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));
        escrow.milestoneFlags.mockResolvedValue(flags);
        await expect(
          service.prepareApprove(startup, 'milestone-1'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(escrow.prepareApprove).not.toHaveBeenCalled();
        expect(prisma.milestone.update).toHaveBeenCalledWith({
          where: { id: 'milestone-1' },
          data: expect.objectContaining({ status: 'approved' }),
        });
      },
    );
  });

  describe('submitApprove', () => {
    it('does not send an approval if the milestone was disputed since it was prepared', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));
      escrow.milestoneFlags.mockResolvedValue({ disputed: true });
      await expect(
        service.submitApprove(startup, 'milestone-1', 'signed'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(escrow.submitApprove).not.toHaveBeenCalled();
    });

    it('confirms the approval on chain, pays the milestone and completes the contract', async () => {
      prisma.milestone.findUnique
        .mockResolvedValueOnce(milestone('delivered'))
        .mockResolvedValue(milestone('approved'));
      escrow.milestoneHas
        .mockResolvedValueOnce(true) // approved
        .mockResolvedValueOnce(false) // not released yet
        .mockResolvedValueOnce(true); // released
      prisma.milestone.count.mockResolvedValue(0);

      const paid = await service.submitApprove(startup, 'milestone-1', 'signed');

      expect(escrow.release).toHaveBeenCalled();
      expect(paid).toEqual(expect.objectContaining({ status: 'paid' }));
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['specialist-1'], {
        type: 'milestone_paid',
        contractId: 'contract-1',
        milestoneTitle: 'Lead list',
        amount: '100',
      });
      expect(payouts.readMissing).toHaveBeenCalledWith('contract-1');
      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: { not: 'completed' } },
        data: expect.objectContaining({ status: 'completed' }),
      });
      expect(prisma.job.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'job-1' }, data: { status: 'completed' } }),
      );
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['startup-1', 'specialist-1'], {
        type: 'report_ready',
        contractId: 'contract-1',
        jobTitle: 'Outbound campaign',
      });
    });

    it('does not count an approval the chain does not show', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));
      escrow.milestoneHas.mockResolvedValue(false);

      await expect(
        service.submitApprove(startup, 'milestone-1', 'signed'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.milestone.update).not.toHaveBeenCalled();
      expect(escrow.release).not.toHaveBeenCalled();
      // The step is freed, or the startup could never approve again.
      expect(escrow.discard).toHaveBeenCalledWith('hash-1', expect.any(String));
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('refuses the specialist', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('delivered'));
      await expect(
        service.submitApprove(specialist, 'milestone-1', 'signed'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('retryRelease', () => {
    it('does not release twice when the first release already landed', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('approved'));
      escrow.milestoneHas.mockResolvedValue(true);

      await service.retryRelease(startup, 'milestone-1');

      expect(escrow.release).not.toHaveBeenCalled();
      expect(prisma.milestone.update).toHaveBeenCalledWith({
        where: { id: 'milestone-1' },
        data: expect.objectContaining({ status: 'paid' }),
      });
    });

    it('refuses the specialist', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('approved'));
      await expect(
        service.retryRelease(specialist, 'milestone-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('answers a milestone paid already with the payment, not an error', async () => {
      prisma.milestone.findUnique.mockResolvedValue(milestone('paid'));
      prisma.milestone.findUniqueOrThrow.mockResolvedValue({ id: 'milestone-1', status: 'paid' });

      await expect(service.retryRelease(startup, 'milestone-1')).resolves.toMatchObject({
        status: 'paid',
      });
      expect(escrow.release).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });
  });

  it('leaves the contract open while a milestone is still unpaid', async () => {
    prisma.milestone.count.mockResolvedValue(1);
    await service.completeIfDone('contract-1');
    expect(prisma.contract.updateMany).not.toHaveBeenCalled();
  });

  it('tells the parties about the report only the first time the contract completes', async () => {
    prisma.milestone.count.mockResolvedValue(0);
    prisma.contract.updateMany.mockResolvedValue({ count: 0 });
    await service.completeIfDone('contract-1');
    expect(prisma.job.update).not.toHaveBeenCalled();
    expect(notifications.notifyUsers).not.toHaveBeenCalled();
  });
});
