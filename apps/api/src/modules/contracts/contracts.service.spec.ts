import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth';
import type { PrismaService } from '../../prisma/prisma.service';
import type { StellarService } from '../stellar/stellar.service';
import { JobsService } from '../jobs/jobs.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { PollarWalletsService } from '../pollar/pollar-wallets.service';
import { ContractsService, mergeChanges } from './contracts.service';
import type { CreateContractDto } from './dto/create-contract.dto';
import type { EscrowService } from './escrow.service';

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

function future(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

const dto: CreateContractDto = {
  applicationId: 'app-1',
  milestones: [
    {
      title: 'Lead list',
      description: 'A list of leads',
      amount: 100,
      dueDate: future(10),
    },
    {
      title: 'Report',
      description: 'A final report',
      amount: 350.5,
      dueDate: future(20),
    },
  ],
};

describe('ContractsService', () => {
  let prisma: {
    application: {
      findUnique: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      findMany: jest.Mock;
    };
    job: { findUnique: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
    contract: {
      create: jest.Mock;
      findUnique: jest.Mock;
      findUniqueOrThrow: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
    };
    milestone: {
      deleteMany: jest.Mock;
      createMany: jest.Mock;
      findMany: jest.Mock;
      updateMany: jest.Mock;
    };
    verificationRequest: { findMany: jest.Mock };
    chainOperation: { findUnique: jest.Mock; updateMany: jest.Mock };
    user: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  let wallets: { activate: jest.Mock };
  let escrow: {
    deploy: jest.Mock;
    isFunded: jest.Mock;
    holdsUsdc: jest.Mock;
    prepareFund: jest.Mock;
  };
  let stellar: { usdcReadiness: jest.Mock; spendableUsdc: jest.Mock };
  let notifications: { notifyUsers: jest.Mock };
  let service: ContractsService;

  beforeEach(() => {
    prisma = {
      application: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'app-1',
          jobId: 'job-1',
          specialistId: 'specialist-1',
          status: 'submitted',
          price: new Prisma.Decimal('450.5'),
        }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ specialistId: 'specialist-2' }]),
      },
      job: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'job-1',
          startupId: 'startup-1',
          title: 'Growth plan',
          status: 'open',
        }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      contract: {
        create: jest
          .fn()
          .mockReturnValue({ id: 'contract-1', specialistId: 'specialist-1' }),
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(async ({ data }: { data: object }) => ({
          id: 'contract-1',
          ...data,
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      milestone: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      chainOperation: {
        findUnique: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ walletCustody: 'pollar' }) },
      verificationRequest: {
        // Two different people: each account verified with its own email.
        findMany: jest.fn().mockResolvedValue([
          { userId: 'startup-1', contactEmail: 'startup@example.com' },
          { userId: 'specialist-1', contactEmail: 'specialist@example.com' },
        ]),
      },
      // A batch runs its operations; an interactive one runs with the client.
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (tx: unknown) => unknown)(prisma)
          : Promise.all(arg as unknown[]),
      ),
    };
    escrow = {
      deploy: jest.fn().mockResolvedValue('CESCROW'),
      isFunded: jest.fn(),
      holdsUsdc: jest.fn().mockResolvedValue(false),
      prepareFund: jest.fn().mockResolvedValue({ operationId: 'op-1' }),
    };
    stellar = {
      usdcReadiness: jest.fn().mockResolvedValue('ready'),
      spendableUsdc: jest.fn(),
    };
    notifications = { notifyUsers: jest.fn() };
    wallets = { activate: jest.fn().mockResolvedValue(false) };
    const client = prisma as unknown as PrismaService;
    service = new ContractsService(
      client,
      new JobsService(client),
      escrow as unknown as EscrowService,
      stellar as unknown as StellarService,
      notifications as unknown as NotificationsService,
      wallets as unknown as PollarWalletsService,
    );
  });

  describe('create', () => {
    // The amount the contract was written with.
    function createdAmount(): string {
      const [args] = prisma.contract.create.mock.calls[0] as [
        { data: { amount: Prisma.Decimal } },
      ];
      return args.data.amount.toString();
    }

    it('hires the applicant with milestones in order and puts the job in progress', async () => {
      await service.create(startup, dto);

      // No price sent: the applicant's own.
      expect(createdAmount()).toBe('450.5');
      expect(prisma.contract.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            jobId: 'job-1',
            startupId: 'startup-1',
            specialistId: 'specialist-1',
            milestones: {
              create: [
                expect.objectContaining({ title: 'Lead list', position: 0 }),
                expect.objectContaining({ title: 'Report', position: 1 }),
              ],
            },
          }),
        }),
      );
      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { id: 'app-1', status: 'submitted' },
        data: expect.objectContaining({ status: 'accepted' }),
      });
      expect(prisma.job.updateMany).toHaveBeenCalledWith({
        where: { id: 'job-1', status: 'open' },
        data: { status: 'in_progress' },
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        ['specialist-1'],
        expect.objectContaining({
          type: 'hired',
          contractId: 'contract-1',
          jobTitle: 'Growth plan',
        }),
      );
    });

    describe('at once, with nothing for the specialist to accept', () => {
      const hire = {
        id: 'contract-1',
        jobId: 'job-1',
        startupId: 'startup-1',
        specialistId: 'specialist-1',
        status: 'awaiting_funding',
        escrowId: null,
        amount: new Prisma.Decimal('450.5'),
        job: { title: 'Growth plan', description: 'Scope' },
        startup: { stellarAddress: 'GSTARTUP' },
        specialist: { stellarAddress: 'GSPECIALIST' },
        milestones: [
          { position: 0, title: 'Lead list', amount: new Prisma.Decimal(100) },
          { position: 1, title: 'Report', amount: new Prisma.Decimal('350.5') },
        ],
      };

      beforeEach(() => {
        prisma.contract.findUniqueOrThrow.mockResolvedValue(hire);
        prisma.milestone.findMany.mockResolvedValue(hire.milestones);
      });

      it('waits for the deposit, not for the specialist', async () => {
        await service.create(startup, dto);
        expect(prisma.contract.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'awaiting_funding' }) as object,
          }),
        );
        // The others stay on hold until the deposit: only the chosen one moves.
        expect(prisma.application.updateMany).toHaveBeenCalledTimes(1);
      });

      it('creates the escrow right away, between both wallets', async () => {
        await service.create(startup, dto);
        expect(escrow.deploy).toHaveBeenCalledWith(
          expect.objectContaining({
            startupAddress: 'GSTARTUP',
            specialistAddress: 'GSPECIALIST',
          }),
        );
        expect(prisma.contract.updateMany).toHaveBeenCalledWith({
          where: {
            id: 'contract-1',
            status: 'awaiting_funding',
            escrowId: null,
            amount: hire.amount,
          },
          data: { escrowId: 'CESCROW', platformFeeBps: 100 },
        });
      });

      it('tells the specialist, with nothing more to open, once the escrow is there', async () => {
        prisma.contract.findUniqueOrThrow
          .mockResolvedValueOnce(hire)
          .mockResolvedValue({ ...hire, escrowId: 'CESCROW' });
        await service.create(startup, dto);
        expect(notifications.notifyUsers).toHaveBeenCalledWith(['specialist-1'], {
          type: 'hired',
          contractId: 'contract-1',
          jobTitle: 'Growth plan',
        });
      });

      it('waits for a wallet that cannot take USDC yet, and asks its owner to open the contract', async () => {
        // Trustless Work would refuse it: only the specialist can enable USDC.
        stellar.usdcReadiness.mockResolvedValue('no_trustline');
        await expect(service.create(startup, dto)).resolves.toBeDefined();
        expect(escrow.deploy).not.toHaveBeenCalled();
        expect(notifications.notifyUsers).toHaveBeenCalledWith(
          ['specialist-1'],
          expect.objectContaining({ type: 'hired', escrowPending: true }),
        );
      });

      it('keeps the hire when the network fails: the deposit creates the escrow', async () => {
        escrow.deploy.mockRejectedValue(new ServiceUnavailableException('down'));
        await expect(service.create(startup, dto)).resolves.toBeDefined();
        expect(prisma.contract.create).toHaveBeenCalled();
        expect(notifications.notifyUsers).toHaveBeenCalledWith(
          ['specialist-1'],
          expect.objectContaining({ type: 'hired' }),
        );
      });

      it('does not keep an escrow made for terms changed meanwhile', async () => {
        prisma.milestone.findMany.mockResolvedValue([
          { position: 0, title: 'Lead list', amount: new Prisma.Decimal(150) },
          { position: 1, title: 'Report', amount: new Prisma.Decimal('300.5') },
        ]);
        await service.create(startup, dto);
        expect(escrow.deploy).toHaveBeenCalled();
        expect(prisma.contract.updateMany).not.toHaveBeenCalled();
      });

      it('waits for a deploy already on its way instead of starting another', async () => {
        prisma.chainOperation.findUnique.mockResolvedValue({
          id: 'op-1',
          createdAt: new Date(),
        });
        await service.create(startup, dto);
        expect(escrow.deploy).not.toHaveBeenCalled();
      });

      it('lets go of a deploy that never got its escrow written', async () => {
        prisma.chainOperation.findUnique.mockResolvedValue({
          id: 'op-1',
          createdAt: new Date(Date.now() - 10 * 60_000),
        });
        await service.create(startup, dto);
        expect(prisma.chainOperation.updateMany).toHaveBeenCalledWith({
          where: { id: 'op-1', stepKey: 'deploy:contract-1' },
          data: { stepKey: null },
        });
        expect(escrow.deploy).toHaveBeenCalled();
      });
    });

    it('hires once when two offers for the same job arrive together', async () => {
      // The other offer took the job between the read and the write.
      prisma.job.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.create(startup, dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.contract.create).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('requires the milestones to add up to the agreed price exactly', async () => {
      await expect(
        service.create(startup, {
          ...dto,
          milestones: [{ ...dto.milestones[0], amount: 450.4 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.contract.create).not.toHaveBeenCalled();
    });

    it("sends a counteroffer at the startup's own price, and tells the applicant", async () => {
      await service.create(startup, {
        ...dto,
        price: 105,
        milestones: [
          { ...dto.milestones[0], amount: 55 },
          { ...dto.milestones[1], amount: 50 },
        ],
      });

      expect(createdAmount()).toBe('105');
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        ['specialist-1'],
        expect.objectContaining({
          type: 'hired',
          counteroffer: { offered: '105', asked: '450.5' },
        }),
      );
    });

    it('requires the milestones to add up to the price offered', async () => {
      await expect(
        service.create(startup, { ...dto, price: 105 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.contract.create).not.toHaveBeenCalled();
    });

    it('refuses a hire between two accounts verified with the same email', async () => {
      prisma.verificationRequest.findMany.mockResolvedValue([
        { userId: 'startup-1', contactEmail: 'same@example.com' },
        { userId: 'specialist-1', contactEmail: 'SAME@example.com' },
      ]);
      await expect(service.create(startup, dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.contract.create).not.toHaveBeenCalled();
    });

    it('refuses a milestone due in the past', async () => {
      await expect(
        service.create(startup, {
          ...dto,
          milestones: [
            { ...dto.milestones[0], dueDate: '2020-01-01' },
            dto.milestones[1],
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("refuses to hire on another startup's job", async () => {
      prisma.job.findUnique.mockResolvedValue({
        id: 'job-1',
        startupId: 'startup-2',
        status: 'open',
      });
      await expect(service.create(startup, dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('refuses an application that was withdrawn', async () => {
      prisma.application.findUnique.mockResolvedValue({
        id: 'app-1',
        jobId: 'job-1',
        status: 'withdrawn',
        price: new Prisma.Decimal(450.5),
      });
      await expect(service.create(startup, dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('decline', () => {
    const hire = {
      id: 'contract-1',
      jobId: 'job-1',
      applicationId: 'app-1',
      startupId: 'startup-1',
      specialistId: 'specialist-1',
      status: 'awaiting_funding',
      escrowId: 'CESCROW',
    };

    it('turns down a hire before the deposit, and the job opens again', async () => {
      prisma.contract.findUnique.mockResolvedValue(hire);
      await service.decline(specialist, 'contract-1');
      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: 'awaiting_funding', fundedAt: null },
        data: expect.objectContaining({ status: 'cancelled' }) as object,
      });
      expect(prisma.job.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { status: 'open' },
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        ['startup-1'],
        expect.objectContaining({ type: 'offer_declined' }),
      );
    });

    it('is refused once the deposit is in', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...hire, status: 'active' });
      await expect(service.decline(specialist, 'contract-1')).rejects.toThrow(
        'antes de que la empresa deposite',
      );
      expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it('is refused while a deposit is on its way', async () => {
      prisma.contract.findUnique.mockResolvedValue(hire);
      prisma.chainOperation.findUnique.mockResolvedValue({ stepKey: 'fund:contract-1' });
      await expect(service.decline(specialist, 'contract-1')).rejects.toThrow(
        'depósito en camino',
      );
      expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it('cancels an offer from before hires were made at once', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        id: 'contract-1',
        jobId: 'job-1',
        applicationId: 'app-1',
        specialistId: 'specialist-1',
        status: 'awaiting_specialist',
      });

      await service.decline(specialist, 'contract-1');

      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: 'awaiting_specialist', acceptedAt: null },
        data: expect.objectContaining({ status: 'cancelled' }),
      });
      expect(prisma.job.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { status: 'open' },
      });
      expect(prisma.application.update).toHaveBeenCalledWith({
        where: { id: 'app-1' },
        data: expect.objectContaining({ status: 'withdrawn' }),
      });
    });
  });

  describe('withdrawOffer', () => {
    const offer = {
      id: 'contract-1',
      jobId: 'job-1',
      applicationId: 'app-1',
      startupId: 'startup-1',
      specialistId: 'specialist-1',
      status: 'awaiting_specialist',
    };

    it('removes the offer, and the application and the job wait again', async () => {
      prisma.contract.findUnique.mockResolvedValue(offer);
      prisma.contract.deleteMany.mockResolvedValue({ count: 1 });
      await expect(service.withdrawOffer(startup, 'contract-1')).resolves.toEqual({
        jobId: 'job-1',
      });
      expect(prisma.contract.deleteMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: 'awaiting_specialist', acceptedAt: null },
      });
      expect(prisma.application.update).toHaveBeenCalledWith({
        where: { id: 'app-1' },
        data: { status: 'submitted', decidedAt: null },
      });
      expect(prisma.job.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { status: 'open' },
      });
    });

    it('undoes a hire before the deposit: the application and the job wait again', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        status: 'awaiting_funding',
        escrowId: 'CESCROW',
      });
      await expect(service.withdrawOffer(startup, 'contract-1')).resolves.toEqual({
        jobId: 'job-1',
      });
      expect(prisma.contract.deleteMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: 'awaiting_funding', fundedAt: null },
      });
      expect(prisma.application.update).toHaveBeenCalledWith({
        where: { id: 'app-1' },
        data: { status: 'submitted', decidedAt: null },
      });
    });

    it('is refused once the deposit is in', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...offer, status: 'active' });
      await expect(service.withdrawOffer(startup, 'contract-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('is refused when the escrow already holds money', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        status: 'awaiting_funding',
        escrowId: 'CESCROW',
      });
      escrow.holdsUsdc.mockResolvedValue(true);
      await expect(service.withdrawOffer(startup, 'contract-1')).rejects.toThrow(
        'ya tiene fondos',
      );
      expect(prisma.contract.deleteMany).not.toHaveBeenCalled();
    });

    it('is refused while the escrow is being deployed', async () => {
      prisma.contract.findUnique.mockResolvedValue(offer);
      prisma.contract.deleteMany.mockResolvedValue({ count: 0 });
      await expect(service.withdrawOffer(startup, 'contract-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.job.update).not.toHaveBeenCalled();
    });

    it('is only for the startup that made it', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        startupId: 'someone-else',
      });
      await expect(service.withdrawOffer(startup, 'contract-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('updateTerms', () => {
    const offer = {
      id: 'contract-1',
      jobId: 'job-1',
      applicationId: 'app-1',
      startupId: 'startup-1',
      specialistId: 'specialist-1',
      status: 'awaiting_specialist',
    };
    const terms = { price: 450.5, milestones: dto.milestones };

    beforeEach(() => {
      prisma.contract.findUnique.mockResolvedValue(offer);
      prisma.contract.findUniqueOrThrow.mockResolvedValue({ ...offer, milestones: [] });
    });

    it('replaces the price and the milestones, and tells the specialist', async () => {
      await service.updateTerms(startup, 'contract-1', terms);
      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: 'awaiting_specialist', acceptedAt: null },
        data: { amount: new Prisma.Decimal('450.5') },
      });
      expect(prisma.milestone.deleteMany).toHaveBeenCalledWith({
        where: { contractId: 'contract-1' },
      });
      expect(prisma.milestone.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            contractId: 'contract-1',
            position: 0,
            title: 'Lead list',
            dueDate: new Date(dto.milestones[0].dueDate),
          }),
          expect.objectContaining({
            contractId: 'contract-1',
            position: 1,
            amount: 350.5,
          }),
        ],
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['specialist-1'], {
        type: 'offer_updated',
        contractId: 'contract-1',
        jobTitle: 'Growth plan',
      });
      // Nothing is on chain before acceptance.
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('needs milestones that add up to the price', async () => {
      await expect(
        service.updateTerms(startup, 'contract-1', { ...terms, price: 400 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a due date in the past', async () => {
      const past = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
      await expect(
        service.updateTerms(startup, 'contract-1', {
          price: 100,
          milestones: [
            { title: 'Late', description: 'Already late', amount: 100, dueDate: past },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('is refused once the deposit is in, for anything but details', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        status: 'active',
      });
      await expect(
        service.updateTerms(startup, 'contract-1', terms),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('is refused while the escrow is being deployed, and changes nothing', async () => {
      prisma.contract.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.updateTerms(startup, 'contract-1', terms),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.milestone.deleteMany).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('is only for the startup that made it', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        startupId: 'someone-else',
      });
      await expect(
        service.updateTerms(startup, 'contract-1', terms),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('editing once the specialist accepted', () => {
    const accepted = {
      id: 'contract-1',
      jobId: 'job-1',
      applicationId: 'app-1',
      startupId: 'startup-1',
      specialistId: 'specialist-1',
      status: 'awaiting_funding',
      escrowId: 'CESCROW',
      amount: new Prisma.Decimal('450.5'),
    };
    const milestones = [
      {
        id: 'm-1',
        position: 0,
        title: 'Lead list',
        description: 'A list of leads',
        acceptanceCriteria: null,
        amount: new Prisma.Decimal(100),
        dueDate: new Date(dto.milestones[0].dueDate),
        status: 'pending',
      },
      {
        id: 'm-2',
        position: 1,
        title: 'Report',
        description: 'A final report',
        acceptanceCriteria: null,
        amount: new Prisma.Decimal('350.5'),
        dueDate: new Date(dto.milestones[1].dueDate),
        status: 'pending',
      },
    ];
    const later = future(30);

    beforeEach(() => {
      prisma.contract.findUnique.mockResolvedValue(accepted);
      prisma.contract.findUniqueOrThrow.mockResolvedValue({ ...accepted, milestones });
      prisma.milestone.findMany.mockResolvedValue(milestones);
    });

    it('keeps the escrow when only a date changes before the deposit, with no email', async () => {
      await service.updateTerms(startup, 'contract-1', {
        price: 450.5,
        milestones: [dto.milestones[0], { ...dto.milestones[1], dueDate: later }],
      });
      expect(prisma.milestone.updateMany).toHaveBeenCalledWith({
        where: { id: 'm-2', status: { in: ['pending', 'changes_requested'] } },
        data: expect.objectContaining({ dueDate: new Date(later) }) as object,
      });
      const pending = prisma.contract.updateMany.mock.calls[0][0].data.pendingChanges;
      expect(pending).toEqual([
        expect.objectContaining({
          position: 1,
          field: 'dueDate',
          before: dto.milestones[1].dueDate,
          after: later,
        }),
      ]);
      expect(prisma.milestone.deleteMany).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('gets a new escrow when an amount changes before the deposit, with nothing to accept again', async () => {
      await service.updateTerms(startup, 'contract-1', {
        price: 450.5,
        milestones: [
          { ...dto.milestones[0], amount: 150 },
          { ...dto.milestones[1], amount: 300.5 },
        ],
      });
      const [claim] = prisma.contract.updateMany.mock.calls[0] as [
        { where: object; data: Record<string, unknown> },
      ];
      expect(claim.where).toEqual({
        id: 'contract-1',
        status: 'awaiting_funding',
        fundedAt: null,
      });
      expect(claim.data).toEqual(expect.objectContaining({ escrowId: null }));
      // Still a hire waiting for the deposit: it does not go back to the specialist.
      expect(claim.data).not.toHaveProperty('status');
      expect(claim.data).not.toHaveProperty('acceptedAt');
      // What changed, for the notice the specialist sees on the contract.
      expect(claim.data.pendingChanges).toEqual([
        expect.objectContaining({ position: 0, field: 'amount', before: '100', after: '150' }),
        expect.objectContaining({
          position: 1,
          field: 'amount',
          before: '350.5',
          after: '300.5',
        }),
      ]);
      // The empty escrow's deploy no longer blocks a new one.
      expect(prisma.chainOperation.updateMany).toHaveBeenCalledWith({
        where: { stepKey: 'deploy:contract-1' },
        data: { stepKey: null },
      });
      expect(prisma.milestone.createMany).toHaveBeenCalled();
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        ['specialist-1'],
        expect.objectContaining({ type: 'offer_updated' }),
      );
    });

    it('never leaves behind an escrow that holds money', async () => {
      escrow.holdsUsdc.mockResolvedValue(true);
      await expect(
        service.updateTerms(startup, 'contract-1', {
          price: 500,
          milestones: [
            { ...dto.milestones[0], amount: 150 },
            { ...dto.milestones[1], amount: 350 },
          ],
        }),
      ).rejects.toThrow('ya tiene fondos');
      expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it('waits for a deposit on its way', async () => {
      prisma.chainOperation.findUnique.mockResolvedValue({ stepKey: 'fund:contract-1' });
      await expect(
        service.updateTerms(startup, 'contract-1', {
          price: 500,
          milestones: [
            { ...dto.milestones[0], amount: 150 },
            { ...dto.milestones[1], amount: 350 },
          ],
        }),
      ).rejects.toThrow('depósito en camino');
      expect(prisma.contract.updateMany).not.toHaveBeenCalled();
    });

    it('once funded, refuses amounts and moves dates only later', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...accepted, status: 'active' });
      await expect(
        service.updateTerms(startup, 'contract-1', {
          price: 450.5,
          milestones: dto.milestones,
        }),
      ).rejects.toThrow('solo puedes cambiar fechas');
      const earlier = future(5);
      await expect(
        service.updateDetails(startup, 'contract-1', {
          milestones: [{ position: 1, dueDate: earlier, description: 'A final report' }],
        }),
      ).rejects.toThrow('solo puede moverse para más tarde');
      await service.updateDetails(startup, 'contract-1', {
        milestones: [{ position: 1, dueDate: later, description: 'A final report' }],
      });
      expect(prisma.milestone.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'm-2' }) as object,
        }),
      );
    });

    it('leaves a delivered milestone as it is', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...accepted, status: 'active' });
      prisma.milestone.findMany.mockResolvedValue([
        { ...milestones[0], status: 'delivered' },
        milestones[1],
      ]);
      await expect(
        service.updateDetails(startup, 'contract-1', {
          milestones: [{ position: 0, dueDate: later, description: 'A list of leads' }],
        }),
      ).rejects.toThrow('ya se entregó');
    });

    it('lets the specialist clear the notice, and nobody else', async () => {
      await service.markChangesSeen(specialist, 'contract-1');
      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', specialistId: 'specialist-1' },
        data: { pendingChanges: Prisma.DbNull },
      });
      await expect(service.markChangesSeen(startup, 'contract-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('mergeChanges', () => {
    const change = (field: 'dueDate' | 'description', before: string, after: string) => ({
      position: 0,
      title: 'Lead list',
      field,
      before,
      after,
      at: '2026-11-22T00:00:00.000Z',
    });

    it('keeps the first value and the last of a field changed twice', () => {
      expect(
        mergeChanges(
          [change('dueDate', '2026-12-01', '2026-12-05')],
          [change('dueDate', '2026-12-05', '2026-12-09')],
        ),
      ).toEqual([change('dueDate', '2026-12-01', '2026-12-09')]);
    });

    it('drops a field changed back to where it was', () => {
      expect(
        mergeChanges(
          [change('dueDate', '2026-12-01', '2026-12-05')],
          [change('dueDate', '2026-12-05', '2026-12-01')],
        ),
      ).toEqual([]);
    });
  });

  describe('detail', () => {
    const offer = {
      id: 'contract-1',
      startupId: 'startup-1',
      specialistId: 'specialist-1',
      job: {
        id: 'job-1',
        startupProfile: { id: 'acme-2', companyName: 'Acme Two', logoUrl: null },
      },
      startup: {
        id: 'startup-1',
        startupProfile: { id: 'acme-1', companyName: 'Acme One', logoUrl: null },
      },
    };

    it("names the job's own startup, not the account's active one", async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...offer, status: 'active' });
      const detail = await service.detail(startup, 'contract-1');
      expect(detail.startup.startupProfile).toEqual({
        id: 'acme-2',
        companyName: 'Acme Two',
        logoUrl: null,
      });
      expect(detail.startupProfileId).toBe('acme-2');
      expect(detail.job).toEqual({ id: 'job-1' });
    });

    it('hides the contact emails while the terms are only an offer', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        status: 'awaiting_specialist',
      });
      const detail = await service.detail(startup, 'contract-1');
      expect(detail.contacts).toEqual({ startup: null, specialist: null });
      expect(prisma.verificationRequest.findMany).not.toHaveBeenCalled();
    });

    it('hides them on a hire with no deposit yet', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        status: 'awaiting_funding',
        acceptedAt: null,
      });
      const detail = await service.detail(startup, 'contract-1');
      expect(detail.contacts).toEqual({ startup: null, specialist: null });
    });

    it('shows them once the deposit is in', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...offer, status: 'active' });
      const detail = await service.detail(startup, 'contract-1');
      expect(detail.contacts.specialist).toBe('specialist@example.com');
    });

    it('shows them on a contract the specialist accepted before hires were made at once', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...offer,
        status: 'awaiting_funding',
        acceptedAt: new Date(),
      });
      const detail = await service.detail(startup, 'contract-1');
      expect(detail.contacts.specialist).toBe('specialist@example.com');
    });

    it('hides them again on terms that were declined', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...offer, status: 'cancelled' });
      const detail = await service.detail(specialist, 'contract-1');
      expect(detail.contacts).toEqual({ startup: null, specialist: null });
    });
  });

  describe('declining while the escrow is being deployed', () => {
    it('is refused, so the job does not reopen under a live contract', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        id: 'contract-1',
        jobId: 'job-1',
        applicationId: 'app-1',
        specialistId: 'specialist-1',
        status: 'awaiting_specialist',
      });
      prisma.contract.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.decline(specialist, 'contract-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.job.update).not.toHaveBeenCalled();
    });
  });

  describe('accept', () => {
    const version = new Date('2026-11-22T15:04:05.123Z');
    const waiting = {
      id: 'contract-1',
      jobId: 'job-1',
      startupId: 'startup-1',
      specialistId: 'specialist-1',
      status: 'awaiting_specialist',
      updatedAt: version,
    };

    beforeEach(() => {
      prisma.contract.findUnique.mockResolvedValue(waiting);
      prisma.contract.findUniqueOrThrow
        .mockResolvedValueOnce({
          ...waiting,
          job: { title: 'A job', description: 'Scope' },
          startup: { stellarAddress: 'GSTARTUP' },
          milestones: [],
        })
        .mockResolvedValue({
          ...waiting,
          status: 'awaiting_funding',
          escrowId: 'CESCROW',
        });
    });

    it('deploys the escrow and turns down the applicants on hold', async () => {
      const accepted = await service.accept(specialist, 'contract-1');

      expect(escrow.deploy).toHaveBeenCalledWith(
        expect.objectContaining({
          startupAddress: 'GSTARTUP',
          specialistAddress: 'GSPECIALIST',
        }),
      );
      expect(accepted).toEqual(
        expect.objectContaining({ status: 'awaiting_funding', escrowId: 'CESCROW' }),
      );
      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: 'awaiting_specialist' },
        data: { status: 'awaiting_funding', escrowId: 'CESCROW', platformFeeBps: 100 },
      });
      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { jobId: 'job-1', status: 'submitted' },
        data: expect.objectContaining({ status: 'rejected' }),
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['startup-1'], {
        type: 'terms_accepted',
        contractId: 'contract-1',
        jobTitle: 'A job',
      });
      // The applicants on hold hear that someone else was chosen.
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['specialist-2'], {
        type: 'application_not_selected',
        jobTitle: 'A job',
      });
    });

    it('asks for a USDC trustline first, with a code the client can act on', async () => {
      stellar.usdcReadiness.mockResolvedValue('no_trustline');
      await expect(service.accept(specialist, 'contract-1')).rejects.toMatchObject({
        response: { code: 'USDC_TRUSTLINE_REQUIRED' },
      });
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('activates a Pollar wallet Pocket could not before, then accepts', async () => {
      stellar.usdcReadiness
        .mockResolvedValueOnce('no_account')
        .mockResolvedValue('ready');
      wallets.activate.mockResolvedValue(true);
      await service.accept(specialist, 'contract-1');
      expect(wallets.activate).toHaveBeenCalledWith(specialist.sub);
      expect(escrow.deploy).toHaveBeenCalled();
    });

    it('tells a Pollar user the wallet is on its way, never to add XLM', async () => {
      stellar.usdcReadiness.mockResolvedValue('no_account');
      await expect(service.accept(specialist, 'contract-1')).rejects.toMatchObject({
        response: {
          code: 'STELLAR_ACCOUNT_NOT_FOUND',
          message: 'Estamos activando tu billetera. Intenta de nuevo en un minuto',
        },
      });
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('tells the owner of their own wallet to add XLM', async () => {
      stellar.usdcReadiness.mockResolvedValue('no_account');
      prisma.user.findUnique.mockResolvedValue({ walletCustody: 'external' });
      await expect(service.accept(specialist, 'contract-1')).rejects.toMatchObject({
        response: { message: expect.stringContaining('agrégale algo de XLM') as string },
      });
    });

    it('does not deploy twice when two accepts race', async () => {
      prisma.contract.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.accept(specialist, 'contract-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('releases the claim when the deploy fails, so it can be retried', async () => {
      escrow.deploy.mockRejectedValue(new ServiceUnavailableException('down'));
      await expect(service.accept(specialist, 'contract-1')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(prisma.contract.update).toHaveBeenCalledWith({
        where: { id: 'contract-1' },
        // Back to the version the specialist read, so the retry matches it.
        data: { acceptedAt: null, updatedAt: version },
      });
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('accepts the version of the terms the specialist read', async () => {
      await service.accept(specialist, 'contract-1', version.toISOString());
      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'contract-1',
          status: 'awaiting_specialist',
          acceptedAt: null,
          updatedAt: version,
        },
        data: { acceptedAt: expect.any(Date) as Date },
      });
      expect(escrow.deploy).toHaveBeenCalled();
    });

    it('refuses terms the startup changed since the specialist read them', async () => {
      await expect(
        service.accept(specialist, 'contract-1', '2026-11-22T14:00:00.000Z'),
      ).rejects.toThrow('La empresa cambió los términos');
      expect(prisma.contract.updateMany).not.toHaveBeenCalled();
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('refuses them when the change lands while accepting', async () => {
      prisma.contract.updateMany.mockResolvedValue({ count: 0 });
      prisma.contract.findUnique
        .mockResolvedValueOnce(waiting)
        .mockResolvedValueOnce({ acceptedAt: null });
      await expect(
        service.accept(specialist, 'contract-1', version.toISOString()),
      ).rejects.toThrow('La empresa cambió los términos');
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('refuses the startup', async () => {
      await expect(service.accept(startup, 'contract-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('prepareFund', () => {
    const awaiting = {
      id: 'contract-1',
      startupId: 'startup-1',
      status: 'awaiting_funding',
      escrowId: 'CESCROW',
      amount: new Prisma.Decimal('450.5'),
    };

    beforeEach(() => {
      prisma.contract.findUnique.mockResolvedValue(awaiting);
      prisma.contract.findUniqueOrThrow.mockResolvedValue({
        ...awaiting,
        jobId: 'job-1',
        specialistId: 'specialist-1',
        status: 'active',
        job: { title: 'Growth plan' },
        specialist: { verificationStatus: 'approved' },
      });
    });

    it('creates the escrow first when the network failed at the hire', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...awaiting, escrowId: null });
      prisma.contract.findUniqueOrThrow
        .mockResolvedValueOnce({
          ...awaiting,
          escrowId: null,
          job: { title: 'Growth plan', description: 'Scope' },
          startup: { stellarAddress: 'GSTARTUP' },
          specialist: { stellarAddress: 'GSPECIALIST' },
          milestones: [],
        })
        .mockResolvedValue(awaiting);
      stellar.spendableUsdc.mockResolvedValue('450.5000000');
      await service.prepareFund(startup, 'contract-1');
      expect(escrow.deploy).toHaveBeenCalled();
      expect(escrow.prepareFund).toHaveBeenCalledWith(awaiting, 'startup-1', 'GSTARTUP');
    });

    it('gives the page the escrow to deposit into, creating it when the network failed', async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...awaiting, escrowId: null });
      prisma.contract.findUniqueOrThrow
        .mockResolvedValueOnce({
          ...awaiting,
          escrowId: null,
          job: { title: 'Growth plan', description: 'Scope' },
          startup: { stellarAddress: 'GSTARTUP' },
          specialist: { stellarAddress: 'GSPECIALIST' },
          milestones: [],
        })
        .mockResolvedValue(awaiting);
      await expect(service.prepareEscrow(startup, 'contract-1')).resolves.toEqual(
        expect.objectContaining({ escrowId: 'CESCROW' }),
      );
      expect(escrow.deploy).toHaveBeenCalled();
    });

    it("tells the startup the specialist's wallet is not ready, instead of trying", async () => {
      prisma.contract.findUnique.mockResolvedValue({ ...awaiting, escrowId: null });
      prisma.contract.findUniqueOrThrow.mockResolvedValue({
        ...awaiting,
        escrowId: null,
        job: { title: 'Growth plan', description: 'Scope' },
        startup: { stellarAddress: 'GSTARTUP' },
        specialist: {
          stellarAddress: 'GSPECIALIST',
          specialistProfile: { displayName: 'Valentina' },
        },
        milestones: [],
      });
      stellar.usdcReadiness.mockResolvedValue('no_trustline');
      await expect(service.prepareEscrow(startup, 'contract-1')).rejects.toMatchObject({
        response: {
          code: 'SPECIALIST_WALLET_NOT_READY',
          message: expect.stringContaining('Valentina todavía no tiene su billetera lista') as string,
        },
      });
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('lets the specialist create it on opening the contract, once their wallet takes USDC', async () => {
      const hire = { ...awaiting, escrowId: null, specialistId: 'specialist-1' };
      prisma.contract.findUnique.mockResolvedValue(hire);
      prisma.contract.findUniqueOrThrow
        .mockResolvedValueOnce({
          ...hire,
          job: { title: 'Growth plan', description: 'Scope' },
          startup: { stellarAddress: 'GSTARTUP' },
          specialist: { stellarAddress: 'GSPECIALIST' },
          milestones: [],
        })
        .mockResolvedValue({ ...hire, escrowId: 'CESCROW' });
      await expect(service.prepareEscrow(specialist, 'contract-1')).resolves.toEqual(
        expect.objectContaining({ escrowId: 'CESCROW' }),
      );
      expect(escrow.deploy).toHaveBeenCalled();
    });

    it("tells the specialist what their own wallet is missing", async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...awaiting,
        escrowId: null,
        specialistId: 'specialist-1',
      });
      stellar.usdcReadiness.mockResolvedValue('no_trustline');
      await expect(service.prepareEscrow(specialist, 'contract-1')).rejects.toMatchObject({
        response: { code: 'USDC_TRUSTLINE_REQUIRED' },
      });
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('does not create an escrow for someone else, or once the deposit is in', async () => {
      const stranger: AuthUser = { sub: 'someone', role: 'specialist', stellarAddress: 'GX' };
      await expect(service.prepareEscrow(stranger, 'contract-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      prisma.contract.findUnique.mockResolvedValue({ ...awaiting, status: 'active' });
      await expect(service.prepareEscrow(startup, 'contract-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(escrow.deploy).not.toHaveBeenCalled();
    });

    it('does not prepare a second deposit when the escrow already holds the money', async () => {
      escrow.isFunded.mockResolvedValue(true);
      await expect(service.prepareFund(startup, 'contract-1')).rejects.toThrow(
        'ya está depositado',
      );
      expect(prisma.contract.updateMany).toHaveBeenCalledWith({
        where: { id: 'contract-1', status: 'awaiting_funding' },
        data: expect.objectContaining({ status: 'active' }),
      });
      expect(escrow.prepareFund).not.toHaveBeenCalled();
    });

    it('does not prepare a second deposit while one is being confirmed', async () => {
      prisma.chainOperation.findUnique.mockResolvedValue({ txHash: 'pending' });
      await expect(service.prepareFund(startup, 'contract-1')).rejects.toThrow(
        'todavía está confirmando tu depósito',
      );
      expect(escrow.prepareFund).not.toHaveBeenCalled();
    });

    it('prepares the funding when the wallet can pay it', async () => {
      stellar.spendableUsdc.mockResolvedValue('450.5000000');
      await service.prepareFund(startup, 'contract-1');
      expect(escrow.prepareFund).toHaveBeenCalledWith(awaiting, 'startup-1', 'GSTARTUP');
    });

    it('says how much USDC is missing instead of preparing a transaction that fails', async () => {
      stellar.spendableUsdc.mockResolvedValue('400.0000000');
      await expect(service.prepareFund(startup, 'contract-1')).rejects.toMatchObject({
        response: {
          code: 'INSUFFICIENT_USDC',
          message: expect.stringContaining('Agrega 50.5 USDC'),
        },
      });
      expect(escrow.prepareFund).not.toHaveBeenCalled();
    });

    it('treats a wallet without USDC as holding none', async () => {
      stellar.spendableUsdc.mockResolvedValue(null);
      await expect(service.prepareFund(startup, 'contract-1')).rejects.toMatchObject({
        response: { code: 'INSUFFICIENT_USDC' },
      });
    });
  });

  describe('syncFunding', () => {
    const awaiting = {
      id: 'contract-1',
      startupId: 'startup-1',
      status: 'awaiting_funding',
      escrowId: 'CESCROW',
      amount: new Prisma.Decimal(450.5),
    };

    const funded = {
      ...awaiting,
      jobId: 'job-1',
      specialistId: 'specialist-1',
      status: 'active',
      job: { title: 'Growth plan' },
      specialist: { verificationStatus: 'approved' },
    };

    it('activates the contract once the escrow holds the full amount', async () => {
      prisma.contract.findUnique.mockResolvedValue(awaiting);
      prisma.contract.findUniqueOrThrow.mockResolvedValue(funded);
      escrow.isFunded.mockResolvedValue(true);

      const synced = await service.syncFunding(startup, 'contract-1');

      expect(synced).toEqual(expect.objectContaining({ status: 'active' }));
      expect(synced).not.toHaveProperty('job');
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['specialist-1'], {
        type: 'escrow_funded',
        contractId: 'contract-1',
        identityPending: false,
      });
    });

    it('turns down the applicants on hold once the deposit is in', async () => {
      prisma.contract.findUnique.mockResolvedValue(awaiting);
      prisma.contract.findUniqueOrThrow.mockResolvedValue(funded);
      escrow.isFunded.mockResolvedValue(true);

      await service.syncFunding(startup, 'contract-1');

      expect(prisma.application.updateMany).toHaveBeenCalledWith({
        where: { jobId: 'job-1', status: 'submitted' },
        data: expect.objectContaining({ status: 'rejected' }) as object,
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(['specialist-2'], {
        type: 'application_not_selected',
        jobTitle: 'Growth plan',
      });
    });

    it('reminds a specialist hired before verifying to do it before delivering', async () => {
      prisma.contract.findUnique.mockResolvedValue(awaiting);
      prisma.contract.findUniqueOrThrow.mockResolvedValue({
        ...funded,
        specialist: { verificationStatus: 'not_submitted' },
      });
      escrow.isFunded.mockResolvedValue(true);

      await service.syncFunding(startup, 'contract-1');

      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        ['specialist-1'],
        expect.objectContaining({ type: 'escrow_funded', identityPending: true }),
      );
    });

    it('tells the specialist once when two syncs activate it together', async () => {
      prisma.contract.findUnique.mockResolvedValue(awaiting);
      prisma.contract.findUniqueOrThrow.mockResolvedValue({
        ...awaiting,
        status: 'active',
      });
      // The other sync moved it out of awaiting_funding first.
      prisma.contract.updateMany.mockResolvedValue({ count: 0 });
      escrow.isFunded.mockResolvedValue(true);

      await service.syncFunding(startup, 'contract-1');

      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('waits while the chain does not show the deposit', async () => {
      prisma.contract.findUnique.mockResolvedValue(awaiting);
      escrow.isFunded.mockResolvedValue(false);
      await expect(service.syncFunding(startup, 'contract-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.contract.updateMany).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });
  });
});
